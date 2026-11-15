/*
 * 账号用例 —— 「一个请求要办成什么事」都写在这里，控制器只管把结果翻成 HTTP。
 *
 * 它做四件事：列表摘要、账号整包视图（buildAccountView）、探活计数、抓取落库
 * （createIngestService，refresh 路由的用例）。角色相关的用例与角色视图在 character.service.ts。
 *
 * 这里**不出现状态码** —— 判空就返回 null，由 rest 层决定回什么。
 */
import type { Db } from '../config/db.ts'
import * as repo from '../config/store.ts'
import { ArtisMark } from '../index.ts'
import { i18n } from '../index.ts'
import { toMiaoProfile } from '../gateway/miao/materialize.ts'
import { scoreWithWeights, findRubricWeights } from '../gateway/miao/rubric.ts'
import type { AccountDbo } from '../repository/dbo/account.ts'
import type { EnkaPayload } from '../gateway/enka/enka.dto.ts'
import { fetchEnka } from '../gateway/enka/enka.fetch.ts'
import type { FetchEnkaOpts } from '../gateway/enka/enka.fetch.ts'
import { ingestPayload } from '../gateway/enka/enka.service.ts'
import type { IngestResult } from '../gateway/enka/enka.dto.ts'
import { errMessage, fmtTime } from '../common/util.ts'
import { buildAdvice } from './advice.ts'
import type { AdviceBundle } from './advice.ts'
import { shapeCharacter } from './assembler/character.assembler.ts'
import type { MarkDetail } from './dto/character.dto.ts'
import type { AccountSummary, AccountView } from './dto/account.dto.ts'
import type { UidStats } from './dto/stats.dto.ts'

export type { AccountSummary, AccountView }

/* 只有 7 天前的评分数据能删。前端画 × 和后端真删都认这一条线，别在两处各算一遍 */
const STALE_MS = 7 * 24 * 60 * 60 * 1000

/** 删除分界线，ISO UTC 串。now 可传固定时间，方便测试卡 7 天边界 */
export function staleCutoff (now: Date = new Date()): string {
  return new Date(now.getTime() - STALE_MS).toISOString()
}

export function listAccounts (db: Db): AccountSummary[] {
  return repo.listUids(db).map(uid => {
    const acc = repo.loadAccount(db, uid)
    return {
      uid,
      nickname: acc?.nickname ?? null,
      level: acc?.level ?? null,
      worldLevel: acc?.worldLevel ?? null,
      avatarCount: repo.listCharacterIds(db, uid).length,
      /* ISO UTC → 本地时区文本（出口就转，库里和接口外都不留时区问题） */
      fetchedAt: fmtTime(repo.lastFetch(db, uid)?.fetchedAt)
    }
  })
}

/** 库里有多少个账号 —— 探活用，不拼整包视图 */
export function countAccounts (db: Db): number {
  return repo.listUids(db).length
}

/**
 * uid 使用统计 —— 只读 fetch_log 现算，不改表结构。
 * 把仓储给的原始聚合（UidUsageRaw）补上「人均抓取次数」整成对外 DTO。
 * 人均 = 成功抓取总次数 / 去重 uid 数，两位小数（纯展示指标，这里做一次舍入）。
 */
export function uidStats (db: Db): UidStats {
  const raw = repo.uidUsageRaw(db)
  const avg = raw.totalUids > 0 ? Math.round((raw.okFetchTotal / raw.totalUids) * 100) / 100 : 0
  return {
    totalUids: raw.totalUids,
    earliestFetch: raw.earliestFetch,
    newUidsByDay: raw.newUidsByDay,
    returningUids: raw.returningUids,
    multiDayUids: raw.multiDayUids,
    activeLast7d: raw.activeLast7d,
    activeLast30d: raw.activeLast30d,
    avgFetchesPerUid: avg
  }
}

/** 一整包 → 视图对象（页面/接口的最终形状），内部把 materialize + 打分 + 本地化串起来。
 *  不认识的角色（miao 元数据里没有该 avatarId）收进 `skipped` 而不是整包失败 —— 新角色先于 miao 更新是常态。
 *  fetchedAt 是 UID 级（= 上次同步 enka，通常取 fetch_log 最新一条）；角色各自的在 shapeCharacter 里出。 */
export function buildAccountView ({ account, locale = i18n.DEFAULT_LOCALE, fetchedAt = null, rubricByAvatar = {}, now = new Date() }: {
  account: AccountDbo | null
  locale?: string
  fetchedAt?: string | null
  /** 每个头像选中的评分规则名（按 avatarId 索引）；没出现的角色 = 用 miao 自动选 */
  rubricByAvatar?: Record<number, string | null>
  /** 算「7 天前」用的当前时刻；不传就取系统时间 */
  now?: Date
}): AccountView {
  const loc = i18n.resolveLocale(locale)
  const cutoff = staleCutoff(now)
  const avatars: Array<ReturnType<typeof shapeCharacter>> = []
  const skipped: Array<number | null> = []
  for (const ch of account?.characters || []) {
    const avatarId = ch.avatarId!
    const profile = toMiaoProfile(ch)
    if (!profile) { skipped.push(avatarId); continue }
    /* 这个角色若存了用户选的规则，就用那套权重算分（覆盖 miao 自动选）；否则走 miao 默认 */
    const sel = rubricByAvatar[avatarId] ?? null
    const weights = sel ? findRubricWeights(avatarId, sel) : null
    const mark = weights
      ? scoreWithWeights(profile, weights, sel) as MarkDetail
      : ArtisMark.getMarkDetail(profile, true) as MarkDetail
    /* 库里的时间是 ISO UTC，字典序比就够了。没有时间的角色一律当不可删 */
    avatars.push(shapeCharacter(ch, profile, mark, loc,
      Boolean(ch.fetchedAt && ch.fetchedAt < cutoff)))
  }
  return {
    locale: loc,
    fetchedAt: fmtTime(fetchedAt),
    account: account
      ? {
          uid: account.uid,
          nickname: account.nickname,
          level: account.level,
          worldLevel: account.worldLevel,
          signature: account.signature
        }
      : null,
    count: avatars.length,
    skipped,
    avatars,
    /* 全局刷圣遗物建议：由 avatars 再聚合一次，不额外跑评分内核。
       放在整包视图里而不是单开一个接口 —— 数据就在手边，前端也不该为此多打一次请求。
       两种口径（含 SS / 不含 SS）一起给：页面上是个开关，切换不该走网络。
       主份是**不含 SS**（页面默认口径，见 buildAdvice 的 includeSS），含 SS 的挂在 `withSS`。 */
    advice: {
      ...buildAdvice(avatars, loc, { includeSS: false }),
      withSS: buildAdvice(avatars, loc, { includeSS: true })
    } as AdviceBundle
  }
}

/** 一整包视图（账号 + 角色 + 评分 + 本地化）。库里没有 → null，上层回 404 */
export function accountView (db: Db, uid: number, locale: string): AccountView | null {
  const account = repo.loadAccountWithCharacters(db, uid)
  if (!account) return null
  /* 这个账号名下每个角色选了哪个评分规则，一次性读出来塞进视图 —— 评分时按角色取，不每个角色打一次库 */
  const rubricByAvatar: Record<number, string | null> = {}
  for (const ch of account.characters || []) {
    const avatarId = ch.avatarId!
    rubricByAvatar[avatarId] = repo.getRubric(db, uid, avatarId)
  }
  return buildAccountView({
    account,
    locale,
    fetchedAt: repo.lastFetch(db, uid)?.fetchedAt || null,
    rubricByAvatar
  })
}

/* ───────────────────────── 删除过期的角色评分数据 ───────────────────────── */

/** 实际删掉的 id，和「点了但没删」的 id */
export interface DeleteScoresResult {
  deleted: number[]
  skipped: number[]
}

/**
 * 只删 7 天前的评分数据。判据在服务端算，前端给什么名单都不能越线 —— 绕开页面直接调接口也一样。
 * 删的是本地这份评分缓存，游戏里的角色不受影响；想再看把角色放回展柜刷新即可。
 * 库里没这个账号 → null，由控制器回 404。
 */
export function deleteCharacterScores (db: Db, uid: number, avatarIds: number[], now: Date = new Date()): DeleteScoresResult | null {
  if (!repo.loadAccount(db, uid)) return null
  const deleted = repo.deleteStaleCharacters(db, uid, avatarIds, staleCutoff(now))
  const gone = new Set(deleted)
  return { deleted, skipped: [...new Set(avatarIds)].filter(id => !gone.has(id)) }
}

/* ───────────────────────── 抓取用例（refresh 路由） ───────────────────────── */

/** 抓取实现（测试可替换成假数据） */
export type FetchImpl = (uid: number | string, opts?: FetchEnkaOpts) => Promise<unknown>

export interface IngestService {
  fetch: (uid: number) => Promise<IngestResult>
}

/**
 * 抓取用例工厂 —— 一次刷新请求从头到尾该做的事：打上游 → 校验形状 → 落库 → 失败留痕。
 *
 * 它是有状态的（同一个 uid 的并发请求要合成一次），所以做成工厂：装配时建一个，
 * 之后每次请求调 `fetch(uid)`。控制器不碰 inflight，也不需要知道上游是谁。
 *
 * ⚠️ 失败也记 fetch_log（ok=0）：上游抖过多少次、为什么抖，只留痕在这里。
 */
export function createIngestService ({ db, fetchImpl = fetchEnka }: {
  db: Db
  fetchImpl?: FetchImpl
}): IngestService {
  /* 同一个 uid 同时来两次抓取请求时共用一个 promise，别把 enka 打两遍 */
  const inflight = new Map<number, Promise<IngestResult>>()

  async function run (uid: number): Promise<IngestResult> {
    try {
      const payload = await fetchImpl(uid)
      /* 抓回来的就是 enka 原始响应；形状由 ingestPayload 校验（缺 playerInfo 会抛） */
      const summary = ingestPayload(payload as EnkaPayload, { source: 'enka' })
      repo.saveFetch(db, { ...summary, stamp: new Date().toISOString() })
      return summary
    } catch (e) {
      repo.logFailure(db, { uid, note: errMessage(e) })
      throw e
    }
  }

  return {
    fetch (uid) {
      let p = inflight.get(uid)
      if (!p) {
        p = run(uid).finally(() => inflight.delete(uid))
        inflight.set(uid, p)
      }
      return p
    }
  }
}
