/*
 * HTTP 服务装配 —— 起服务、挂中间件、分派到路由，外加服务启动入口。**只装配，不写业务**。
 *
 * 全项目只有这一个进程入口：HTTP 服务。一次性工具放 tools/，不算主程序。
 * 装配之外的东西都不该长在这里 —— 接口实现去 rest/，用例去 service/。
 *
 * 目录速查：
 *   server/      装配（createApp / startServer / 启动入口）+ URL 表（routes）+ 限流
 *   rest/        控制器：一个资源一个文件（account / character / meta，.rest.ts 后缀）+ reply.ts 响应原语
 *   service/     用例编排 + 组装器 + 传输 dto：account / character / simulator（.service.ts）+ dto/ + assembler/ + context.ts 契约
 *   config/      存储基建：constants（全局默认值）+ schema / db / store（表定义、连接、聚合读写）
 *   repository/  一张表一行（.repo.ts）+ dbo/ 数据库对象（Account / Character / Weapon / Artifact / Stat）
 *   gateway/     外部系统隔离：miao/ 引擎适配（materialize 实体→profile、damage 伤害）+ enka/ 抓取与翻译（原始响应→dbo）
 *   common/      i18n（多语言门面）、names（官方文案表）、stat（词条词汇表）、ui（界面文案）、util
 *
 * 装配顺序：cors 必须在限流前（预检不占配额），静态托管必须在路由后
 * （能命中接口的路径先被路由回掉，剩下的才当文件找）。
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import type { MiddlewareHandler } from 'hono'

/* miao 的元数据是「谁 import 谁登记」：这里必须引一次内核出口，
   漏掉的话 Weapon.get() 会莫名返回 false。别的模块虽然也会间接引到，显式写在这儿更保险。 */
import '../index.ts'
import { openDb } from '../config/db.ts'
import { accountView, countAccounts, createIngestService, deleteCharacterScores, listAccounts, uidStats } from '../service/account.service.ts'
import { createHealthService } from '../service/health.service.ts'
import type { FetchImpl } from '../service/account.service.ts'
import { characterDamage, weightFilterOptions, listRubrics, selectRubric } from '../service/character.service.ts'
import { characterYsin, accountYsinScores } from '../service/ysin.service.ts'
import { characterSim, simCatalogOf } from '../service/simulator.service.ts'
import { argValue, errMessage, parseArgs } from '../common/util.ts'
import { DEFAULT_DB_FILE, DEFAULT_HOST, DEFAULT_PORT, DEFAULT_YSIN_ENABLED, LOCAL_HOST } from '../config/constants.ts'
import { clientIp, createRateGate } from './rate-limit.ts'
import type { RateRules } from './rate-limit.ts'
import { mountRoutes } from './routes.ts'
import { fail } from '../rest/reply.ts'
import type { ApiContext } from '../service/context.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))

/** 前端静态目录（index.html / *.js / *.css / assets/）—— 即 web/ 子模块的检出 */
export const PUBLIC = path.resolve(HERE, '../../web')

/* ---------------- 应用 ---------------- */

/** createApp / startServer 的选项（后三个直接透传，加选项不用改两处签名） */
export interface AppOptions {
  /** SQLite 文件，默认 data/gs.db */
  dbFile?: string
  /** 允许替换 enka 抓取（测试用） */
  fetchImpl?: FetchImpl
  /** 认不认转发头（挂在反向代理后面时开），默认 false */
  trustProxy?: boolean
  /** 覆盖限流档位（{ fetch:{limit,windowMs}, … }）；传 false = 不限流 */
  rateLimit?: Partial<RateRules> | false
  /** 跨域白名单（来访的 Origin 一字不差地对上才给 CORS 头）；留空 = 不开跨域（默认）。
      写 `'*'` = 任何来源都放行（先跑通用的，正式上线建议对准具体域名）。
      前端单独托管（GitHub Pages 之类）+ 后端另放一台机器时才需要，见 docs/DEPLOY.md。 */
  corsOrigins?: string[]
  /** YSIN 总开关，默认取 config/constants.ts 的值。只影响前端默认展示，不影响接口是否挂载 */
  ysinEnabled?: boolean
}

/** 组装一个服务实例（不开监听），方便测试直接拿来做内存请求 */
export function createApp ({
  dbFile = path.join('data', 'gs.db'),
  fetchImpl,
  trustProxy = false,
  rateLimit,
  corsOrigins = [],
  ysinEnabled = DEFAULT_YSIN_ENABLED
}: AppOptions = {}) {
  const db = openDb(dbFile)
  /* 限流闸门。rateLimit 传 false 就没有闸门（本地调试用），guard 也就变成空中间件 */
  const gate = createRateGate({ rules: rateLimit })
  const ingest = createIngestService({ db, fetchImpl })
  /* 数据源健康度：周期拉 status.enka.network，结果缓存在内存，供 /api/health 读。
     createApp 里只建实例；真正起定时器在 startServer（测试用 createApp 不会起定时器）。 */
  const health = createHealthService()

  /* 控制器要的能力集 —— 实现都在 service 层，这里只是接起来 */
  const ctx: ApiContext = {
    meta: { weightOptions: weightFilterOptions, ysinEnabled },
    accounts: {
      list: () => listAccounts(db),
      count: () => countAccounts(db),
      view: (uid, locale) => accountView(db, uid, locale),
      ysinScores: (uid) => accountYsinScores(db, uid),
      deleteScores: (uid, avatarIds) => deleteCharacterScores(db, uid, avatarIds)
    },
    characters: {
      damage: (uid, avatarId) => characterDamage(db, uid, avatarId),
      simCatalog: (uid, avatarId, locale) => simCatalogOf(db, uid, avatarId, locale),
      simulate: (uid, avatarId, req, locale) => characterSim(db, uid, avatarId, req, locale),
      rubrics: (uid, avatarId, locale) => listRubrics(db, uid, avatarId, locale),
      selectRubric: (uid, avatarId, rubric) => selectRubric(db, uid, avatarId, rubric),
      ysin: (uid, avatarId, locale) => characterYsin(db, uid, avatarId, locale)
    },
    ingest: ingest.fetch,
    health: {
      live: () => true
    },
    region: {
      regions: () => health.get().regions,
      microggServers: () => health.get().microggServers
    },
    stats: {
      uidStats: () => uidStats(db)
    }
  }

  const app = new Hono()

  /* 跨域必须排在限流前面：浏览器发带自定义头的跨域请求时会先探一发 OPTIONS，
     这里不回 204 真正的请求根本发不出去；预检也不该占限流配额。
     没配白名单就压根不挂这个中间件 —— 少一层，也不给任何许可头。

     白名单里写 `*` 是「谁都行」：这里必须转成字符串 `'*'` 再交给 hono。
     因为 hono 收到**数组**时只做字面量比对（`includes(origin)`），`['*']` 对任何真实
     Origin 都匹配不上，等于没开跨域。 */
  if (corsOrigins.length) {
    const anyOrigin = corsOrigins.includes('*')
    app.use('*', cors({
      origin: anyOrigin ? '*' : corsOrigins,
      allowMethods: ['GET', 'POST', 'OPTIONS'],
      maxAge: 86400
    }))
  }

  /* 每条路由自己挂限流档位；闸门关掉时 guard 是空中间件，调用点不用分支 */
  const guard = (tier: 'read' | 'fetch'): MiddlewareHandler => async (c, next) => {
    if (!gate) return next()
    const wait = gate.check(clientIp(c, trustProxy), tier)
    if (!wait) return next()
    return fail(c, 429, 'rate_limited', '请求太频繁了，过一会儿再试', { 'Retry-After': String(wait) })
  }

  mountRoutes(app, ctx, guard)

  /* 同一个 web/ 目录既给本地服务、也给静态托管。这里把「部署用」的 env.js 覆盖成空配置：
     前端读到空值就回退同源 /api。静态托管（Pages）才是原样发仓库里那份带远端地址的。
     必须排在 serveStatic 前面，否则会被同名静态文件先抢走。 */
  app.get('/env.js', c => c.body("export const API_BASE = ''\n", 200, {
    'Content-Type': 'text/javascript; charset=utf-8',
    'Cache-Control': 'no-cache'
  }))

  /* 静态托管放在路由**之后**：能命中接口的路径已经被上面的路由回掉了，剩下的才当文件找。
     （顺序反过来会让 /api/xxx 有被同名文件抢走的风险。） */
  app.use('*', serveStatic({
    root: PUBLIC,
    rewriteRequestPath: p => (p === '/' ? '/index.html' : p),
    /* 素材缓存一天、页面每次现问 —— 页面改完刷新就能看到 */
    onFound: (file, c) => c.header('Cache-Control',
      file.startsWith(path.join(PUBLIC, 'assets')) ? 'public, max-age=86400' : 'no-cache')
  }))

  app.notFound(c => fail(c, 404, 'not_found', `没有这个接口：${c.req.method} ${c.req.path}`))
  app.onError((e, c) => fail(c, 500, 'internal', errMessage(e)))

  return { app, db, rules: gate?.rules ?? null, health }
}

/**
 * 起监听。其余选项原样转给 createApp。
 *
 * host 默认**回环**而不是对外：调用方有两类 —— 一类是已经想清楚要暴露到哪的（文件末尾的服务启动
 * 入口，显式传 DEFAULT_HOST），另一类是测试和脚本，后者不传 host 时不该在不知情的情况下
 * 开一个局域网端口。对外服务是正式入口的显式决定，不是库的默认。
 */
export function startServer ({ port = DEFAULT_PORT, host = LOCAL_HOST, ...appOpts }: { port?: number, host?: string } & AppOptions = {}) {
  const created = createApp(appOpts)
  /* 起定时器：周期同步数据源状态页。仅在真正监听时做 —— 测试走 createApp 不会触发，免得挂住进程退出。 */
  created.health.start()
  return new Promise<typeof created & { server: ReturnType<typeof serve>, port: number, url: string }>((resolve) => {
    /* port 传 0 = 让系统随便挑一个空闲端口，测试里就这么用 */
    const server = serve({ fetch: created.app.fetch, port, hostname: host }, (info) => {
      resolve({ ...created, server, port: info.port, url: `http://${host}:${info.port}` })
    })
  })
}

/* ---------------- 服务启动入口 ---------------- */

/* 只有被当成脚本跑时才起服务；被 import 时（测试）什么都不做。
   这里的参数只用来配服务本身（端口、库、代理、限流、跨域），没有第二种运行模式。 */
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2))
  /* 正式入口默认对外（局域网服务）。要只给本机用就 --host 127.0.0.1。 */
  const host = argValue(args.host) || DEFAULT_HOST
  const dbFile = argValue(args.db) || DEFAULT_DB_FILE
  /* 挂在反向代理后面（Cloudflare Tunnel、nginx）时必须开：那种拓扑下 TCP 对端永远是代理自己
     （走 Tunnel 时全是 127.0.0.1），不认转发头的话限流会把所有访客当成一个人。 */
  const trustProxy = args['trust-proxy'] === true || process.env.TRUST_PROXY === '1'
  /* 本地调试想完全不管限流就加 --no-rate-limit */
  const noLimit = args['no-rate-limit'] === true || process.env.NO_RATE_LIMIT === '1'
  /* 跨域白名单：只有「前端单独托管 + 后端另放一台机器」才用得上。
     逗号分隔，如 --cors-origin https://xxx.github.io 或 CORS_ORIGIN=https://a.com,https://b.com。
     留空 = 不开（默认；本地运行就是这样）。 */
  const corsOrigins = (argValue(args['cors-origin']) || process.env.CORS_ORIGIN || '')
    .split(',').map(s => s.trim()).filter(Boolean)

  const app = await startServer({
    port: Number(args.port || process.env.PORT || DEFAULT_PORT),
    host, dbFile, trustProxy, corsOrigins,
    rateLimit: noLimit ? false : undefined
  })

  /* 服务不往控制台打印业务内容；只留一行，让人知道起没起、在哪个地址 */
  console.log(`星天水镜 · 服务已启动 ${app.url}`)
}
