/*
 * 服务测试 —— 起一个真监听的服务，用真 HTTP 请求打它
 *
 * 不 mock http：这个文件的目的是证明「路由 / 静态文件 / 错误形状 / 本地化出口」
 * 这几件事在真网络栈上是通的。用内存库 + 一份真实 enka 响应播种，
 * 所以断言里可以直接出现「Diluc」「Crimson Witch of Flames」这种真数据。
 *
 * 与 pipeline.ts 的分工：pipeline 管「数据有没有被搞坏」，本文件管「接口给的东西对不对」。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/* 别叫 eq：本文件的 eq() 是断言助手（逐字段比 JSON） */
import { and, eq as sqlEq } from 'drizzle-orm'

import { startServer } from '../src/server/index.ts'
import { DEFAULT_YSIN_ENABLED } from '../src/config/constants.ts'
import { ArtifactSet } from '../src/index.ts'
import * as repo from '../src/config/store.ts'
import { character as characterT, fetchLog as fetchLogT } from '../src/config/schema.ts'
import { ingestPayload } from '../src/gateway/enka/enka.service.ts'
import { simCatalog } from '../src/gateway/miao/simulate.ts'
import { buildAdvice, ADVICE_RULES, ADVICE_SORTS } from '../src/service/advice.ts'
import { iconDir, charImgs } from '../src/service/assembler/character.assembler.ts'
import { assetSeg } from '../src/service/artifact.service.ts'
import type { EnkaPayload } from '../src/gateway/enka/enka.dto.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REAL = JSON.parse(fs.readFileSync(path.join(HERE, 'data', 'enka-real.json'), 'utf8'))

let failed = 0
let passed = 0
function ok (cond: unknown, label: string, extra = ''): void {
  console.log(`${cond ? '[PASS]' : '[FAIL]'} ${label}` + (cond || !extra ? '' : `\n        ${extra}`))
  cond ? passed++ : failed++
}
function eq (a: unknown, b: unknown, label: string): void {
  const same = JSON.stringify(a) === JSON.stringify(b)
  ok(same, label, same ? '' : `期望 ${JSON.stringify(b)} 实际 ${JSON.stringify(a)}`)
}

/* 播种：把真实响应过一遍 ingest 落进内存库 */
const summary = ingestPayload(REAL, { source: 'enka' })
/* 夹具是真实响应，uid 必然在（ingest 那边找不到就直接抛了）—— 后面到处拿它拼 URL / 查库。 */
const UID = summary.account.uid!

const app = await startServer({ port: 0, dbFile: ':memory:' })
repo.saveFetch(app.db, { ...summary, stamp: '2026-09-13T00:00:00.000Z' })

const get = (p: string): Promise<Response> => fetch(app.url + p)
/*
 * 接口返回的 JSON 体。`Response.json()` 在 Node 的类型里是 `Promise<unknown>`
 * （浏览器那套 lib.dom 才标 any），而本文件是按字段名断言的 —— 与其每行断言一次，
 * 不如在**这一处**把「接口给的 JSON」收回 any。
 */
const readJson = (r: Response): Promise<any> => r.json()
const json = async (p: string): Promise<any> => readJson(await get(p))

/* ---------------- 1. 元信息 ---------------- */

console.log('=== 1. 元信息与健康检查 ===')
{
  /* /api/health：纯存活探针，证明后端能响应；不含数据源 / uid 信息 */
  const h = await json('/api/health')
  eq(h.ok, true, '/api/health 返回 ok')
  eq(h.data.status, 'ok', '/api/health 后端存活（status=ok）')
  eq(h.data.regions, undefined, '/api/health 不含 regions（数据源状态已移到 /api/region）')
  eq(h.data.uids, undefined, '/api/health 不含 uids（uid 统计在 /api/stats）')

  /* /api/region：数据源在线状态（enka 官方区服 + MicroGG 镜像两服） */
  const rg = await json('/api/region')
  eq(rg.ok, true, '/api/region 返回 ok')
  eq(Array.isArray(rg.data.regions), true, '/api/region 含 regions 数组（各区分服明细）')
  eq(Array.isArray(rg.data.microggServers), true, '/api/region 含 microggServers 数组（镜像两服）')
  /* 状态页抓取是异步的，断言只查「有数据时字段形状对」，不依赖网络时序 */
  const shapeOk = (list: any) => Array.isArray(list) && list.every((r: any) =>
    typeof r.name === 'string' && ['up', 'down', 'unknown'].includes(r.status) && /^#[0-9a-fA-F]{3,8}$/.test(r.color))
  eq(shapeOk(rg.data.regions), true, '/api/region 各区服带合法状态与身份色')
  eq(shapeOk(rg.data.microggServers), true, '/api/region microgg 两服带合法状态与身份色')

  /* /api/stats：uid 使用统计（只读 fetch_log 现算，不改表）。
     夹具只种了 1 个 uid、1 次成功抓取（2026-09-13），故下面都是确定值。 */
  const s = await json('/api/stats')
  eq(s.ok, true, '/api/stats 返回 ok')
  eq(s.data.totalUids, 1, '/api/stats 当前已使用 1 个 uid')
  eq(Array.isArray(s.data.newUidsByDay) && s.data.newUidsByDay.length === 1, true, '/api/stats 新增按日分桶、共 1 天')
  eq(s.data.newUidsByDay[0].count, 1, '/api/stats 该天新增 1 个 uid')
  eq(Array.isArray(s.data.usageByDay) && s.data.usageByDay.length === 1, true, '/api/stats 使用情况按日分桶、共 1 天')
  eq(s.data.usageByDay[0].uids, 1, '/api/stats 该天活跃 1 个 uid')
  eq(s.data.usageByDay[0].fetches, 1, '/api/stats 该天成功抓取 1 次')
  eq(s.data.returningUids, 0, '/api/stats 无回头客（仅 1 次抓取）')
  eq(s.data.multiDayUids, 0, '/api/stats 无跨日留存')
  /* 播种时间 2026-09-13，离现在远超 30 天，近期活跃必为 0（断言与时点无关） */
  eq(s.data.activeLast7d, 0, '/api/stats 近 7 天活跃 0')
  eq(s.data.activeLast30d, 0, '/api/stats 近 30 天活跃 0')

  const m = await json('/api/meta')
  const codes = m.data.locales.map((l: any) => l.code)
  ok(codes.includes('chs'), '语言表里有 chs')
  ok(codes.length >= 1, `语言表共 ${codes.length} 种：${codes.join(', ')}`)
  eq(m.data.defaultLocale, 'chs', '默认语言是 chs')
  eq(m.data.ysinEnabled, DEFAULT_YSIN_ENABLED, '/api/meta 的 ysinEnabled 跟配置默认值一致')

  /* 界面文字：前端靠这一份把按钮/标题都换掉，所以每种语言都得给全 */
  ok(m.data.ui && typeof m.data.ui === 'object', '/api/meta 带 ui 文案表')
  eq(m.data.ui.panelSection, '面板属性', 'chs 的界面文字是中文')
  ok(m.data.ui.fetchDone.includes('{n}'), 'fetchDone 带 {n} 占位符')

  const en = await json('/api/meta?locale=en')
  eq(en.data.ui.panelSection, 'Stats', 'locale=en 时界面文字跟着变')
  ok(en.data.ui.fetchDone.includes('{n}'), '英文版的占位符还在')

  /* 首页「按属性权重筛选」的选项：命中判据是该项权重不为 0，所以**只收权重表里真会出现的键**。
     键序钉在测试里：大/小词条（atk/atkPlus…）成对出现，一条只挂一个键，挂俩就是两颗筛出来一样的 chip */
  eq(m.data.weightOptions.map((o: any) => o.key).join(','),
    'hp,atk,def,mastery,cpct,cdmg,recharge,dmg,phy,heal', '权重筛选十项：生/攻/防/精 + 双暴 + 充能 + 三种加成（治疗垫底）')
  eq(m.data.weightOptions[0].label, '生命值', '生命值排第一')
  eq(m.data.weightOptions[9].label, '治疗加成', '治疗加成排最后')
  eq(m.data.weightOptions[4].label, '暴击率', 'chs 的选项名是中文（含暴击率/暴击伤害）')
  eq(m.data.weightOptions[5].label, '暴击伤害', '暴击伤害也进了选项')
  /* 「元素伤害加成」用官方全称：miao 那张表里这条叫「伤害增加」（它出图时的简称），
     跟物伤/治疗并列时看不出是哪个加成。这条钉死，别被上游同步改回去 */
  eq(m.data.weightOptions[7].label, '元素伤害加成', 'dmg 那条叫「元素伤害加成」不是「伤害增加」')
  eq(en.data.weightOptions[4].label, 'CRIT Rate', '英文下选项名跟着变')
  eq(en.data.weightOptions[7].label, 'Elemental DMG Bonus', '英文下也是全称（不是 miao 的 “DMG Bonus”）')
  /* ⚠️ 别在这儿断言「每个选项都有人命中」：测试库只有三四个角色，def / phy 这类冷门键必然 0 人
     （真实 57 人库里 def 3 人、phy 1 人）。键表来自权重表本身，不是来自某份名单。 */

  /* 认不出的语言要落回默认语言，不能给个空表让页面全是 key */
  const bogus = await json('/api/meta?locale=xx')
  eq(bogus.data.ui.panelSection, '面板属性', '未知语言回落到默认语言')
}

/* ---------------- 2. uid 列表 ---------------- */

console.log('\n=== 2. uid 列表 ===')
{
  const r = await json('/api/accounts')
  eq(r.data.length, 1, '/api/accounts 有 1 条')
  eq(r.data[0].uid, UID, 'uid 对得上')
  eq(r.data[0].avatarCount, summary.characterCount, '角色数与 ingest 一致')

  /* 抓取时间在**出口**转成本地时区文本（库里存的仍是 ISO UTC，见 view.ts 的 fmtTime）。
     断言刻意写成与时区无关 —— 换台机器跑也得过，所以拆成两条：
       ① 格式：没有 T/Z，就是「YYYY-MM-DD HH:mm:ss」
       ② 换算：把结果按本地时间解析回去，应当与库里那个 UTC 时刻**同一毫秒**
          （② 才是真验证时区换算，而且不用把 +8 写死） */
  const ft = r.data[0].fetchedAt
  ok(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(ft),
    'fetchedAt 是本地时间文本、不含 T/Z', `实际 ${JSON.stringify(ft)}`)
  eq(new Date(String(ft).replace(' ', 'T')).getTime(),
    new Date('2026-09-13T00:00:00.000Z').getTime(),
    'fetchedAt 换算回去与库里时刻是同一时刻')
}

/* ---------------- 3. 视图：中文 ---------------- */

console.log('\n=== 3. 视图（locale=chs）===')
let chsView = null
{
  const r = await json(`/api/accounts/${UID}?locale=chs`)
  chsView = r.data
  eq(r.data.count, summary.characterCount, '角色数一致')
  eq(r.data.locale, 'chs', '回显语言')
  eq(r.data.skipped, [], '没有被跳过的角色')
  ok(!!r.data.account.nickname, `账号昵称拿得到（${r.data.account.nickname}）`)

  const diluc = r.data.avatars.find((a: any) => a.nameZh === '迪卢克')
  ok(!!diluc, '能找到迪卢克')
  if (diluc) {
    eq(diluc.artifacts.length, 5, '圣遗物 5 个位置都在')
    ok(diluc.artifacts.every((a: any) => a.posName), '每个位置都有部位名')
    ok(diluc.panel.length > 0, `面板属性 ${diluc.panel.length} 项`)
    ok(diluc.sets.length > 0, `套装 ${diluc.sets.map((s: any) => s.name + '×' + s.count).join(' ')}`)
    /* 套装代表图是预处理件 thumbs/<setId>/1.webp（1 号位花图裁边缩到 96px），不是原图。
       钉死路径形状：目录必须是数字 setId（不随官方译名变）、文件必须是 1.webp；
       卡片、筛选框、刷取建议三处都靠这个字段，写成 imgs/ 原图就白下十倍像素。
       同目录 2~5.webp 是建议面板的部位小图，advice.js 把 1.webp 末段换成部位号来推。 */
    ok(diluc.sets.every((s: any) => /^assets\/meta-gs\/artifact\/thumbs\/\d+\/1\.webp$/.test(s.icon || '')),
      '每个套装都带预处理代表图', JSON.stringify(diluc.sets.map((s: any) => s.icon)))
    /* 头像同理走预处理件 character/thumbs/<avatarId>/face.webp（196px，见 tools/gen_thumbs.py）。
       目录形状照圣遗物那套：id 当文件夹、文件名说清是哪张（以后要加圆框版/方卡版就收在同一目录）。
       头像只输出这一张预处理小图。 */
    ok(/^assets\/meta-gs\/character\/thumbs\/\d+\/face\.webp$/.test(diluc.imgs?.face || ''),
      '头像走预处理小图', diluc.imgs?.face)
    /* 拿不到 avatarId 时不输出字段，不拼指向不存在图片的路径 */
    ok(r.data.avatars.every((a: any) => !/\/imgs\/face\.webp$/.test(a.imgs?.face || '')),
      '头像不指向 imgs/face.webp')
    ok(!('card' in (diluc.imgs || {})) && !('banner' in (diluc.imgs || {})),
      'imgs 不含 card / banner')
    /* 主角（旅行者 / 空 / 荧）的命座、天赋图标在上游是**按元素分目录**的：
       旅行者/<七元素>/icons/cons-N.webp。空/ 和 荧/ 自己的目录里只有 imgs/splash.webp，
       按角色名拼 空/icons/cons-1.webp 必然 404。
       ⚠️ 主角的 char.elem 在 miao 静态表里是 'multi'，必须用运行时解析出的元素（profile.elem），
       拿 'multi' 去拼一样 404 —— 所以这条断言里特意用 cryo/pyro 而不是 char.elem。 */
    eq(iconDir({ name: '空' }, 'cryo'), 'assets/meta-gs/character/旅行者/cryo/', '主角图标走 旅行者/<元素>/')
    eq(iconDir({ name: '荧' }, 'pyro'), 'assets/meta-gs/character/旅行者/pyro/', '荧 同样按元素分目录')
    eq(iconDir({ name: '神里绫华' }, 'cryo'), `assets/meta-gs/character/${assetSeg('神里绫华')}/`,
      '普通角色图标仍走 <角色名>/')
    eq(iconDir({ name: '空' }, 'multi'), `assets/meta-gs/character/${assetSeg('空')}/`,
      '主角元素没解析出来时退回角色名（不造新路径）')
    /* 奇偶·男/女（10000117 / 10000118）是 4 星人偶，上游只给了 icons/talent-e.webp、
       talent-q.webp，**命座图和立绘都没有**。接口不能硬拼这 7 条必然 404 的路径，
       所以 splash / cons1~6 直接不输出；头像和天赋（e/q 是真图、a 是通用武器图）照旧。 */
    const manekin = charImgs({ name: '奇偶·男性', talentCons: { a: 0, e: 0, q: 0 } }, 10000117, 'pyro')
    ok(!('splash' in manekin) && !('cons1' in manekin) && !('cons6' in manekin),
      '没有命座图 / 立绘的角色不输出 splash 与 cons1~6', JSON.stringify(manekin))
    eq(manekin.face, 'assets/meta-gs/character/thumbs/10000117/face.webp', '没有命座图也照样给头像')
    eq(manekin.e, `assets/meta-gs/character/${assetSeg('奇偶·男性')}/icons/talent-e.webp`,
      '天赋 e 图标照旧给（上游确实有这张）')
    const normalImgs = charImgs({ name: '神里绫华', talentCons: { a: 0, e: 3, q: 5 } }, 10000002, 'cryo')
    ok(!!normalImgs.splash && !!normalImgs.cons1 && !!normalImgs.cons6,
      '普通角色立绘 / 命座照旧输出')
    const withSubs = diluc.artifacts.filter((a: any) => !a.empty && a.subs.length)
    ok(withSubs.length > 0, '圣遗物带副词条')
    ok(withSubs.every((a: any) => a.subs.every((s: any) => s.upNum >= 1)),
      '副词条都带强化次数（内核靠重复次数算的，不能丢）')
    ok(!!diluc.weapon.name, `武器名 ${diluc.weapon.name}`)
    /* 武器两张图按显示尺寸分开：icon 是上游 256px 原图（明细页 100px 武器卡），
       thumb 是 96px 预处理件（首页卡片 / 模拟器小格）。钉死两者形状，
       别让首页又去下 256px 原图；thumb 用 itemId 命名、不分武器类型。 */
    ok(/^assets\/meta-gs\/weapon\/[^/]+\/[^/]+\/icon\.webp$/.test(diluc.weapon.icon || ''),
      '武器 icon 是上游原图', String(diluc.weapon.icon))
    ok(/^assets\/meta-gs\/weapon\/thumbs\/\d+\.webp$/.test(diluc.weapon.thumb || ''),
      '武器 thumb 是按 itemId 命名的预处理件', String(diluc.weapon.thumb))
  }

  /* 全局刷圣遗物建议：铺在整包视图里（不让前端多打一次请求）。
     夹具里三个人都是 Lv79，所以这份建议不该是空的。 */
  const adv = r.data.advice
  ok(!!adv, '整包视图带 advice')
  eq(adv.minLevel, 71, '建议口径：Lv≥71')
  /* 两种口径一次下发：`sets`（不含 SS，页面默认）与 `withSS`（含）。页面那个开关就切这两份，
     切换不走网络 —— 所以这里两块的形状都得在。 */
  eq(adv.includeSS, false, '主份是默认口径：「不含 SS 件」')
  ok(!!adv.withSS, '同一次下发里带着「含 SS」那份')
  eq(adv.withSS?.includeSS, true, '另一份口径是「含 SS 件」')
  ok(adv.sets.every((s: any) => [...s.bad, ...s.mid, ...s.good]
    .every((p: any) => p.markClass !== 'SS')), '默认那份的明细里没有 SS 件')
  ok(Array.isArray(adv.sets) && adv.sets.length > 0, `建议里有权重靠前的套装（${adv.sets?.length} 套）`)

  for (const s of adv.sets) {
    const c = s.count
    eq(c.total, c.bad + c.mid + c.good, `${s.nameZh} 件数守恒`)
    eq(s.bad.length, c.bad, `${s.nameZh} bad 明细条数对得上`)
    ok(c.owners >= 1, `${s.nameZh} 至少有 1 个人在穿`)
    /* 三档跟着内核的档位字母走：D/C/B | A/S | SS。
       别拿分数线重写一遍 —— 内核的线是 7/14/21/28/35/42/49/56，写成 21/42 就会
       把 SS（35~42）算进 A-S、把 SSS+ 算进 SS，正是这里要钉死的东西。 */
    const TIER_CLS: Record<string, string[]> = { bad: ['D', 'C', 'B'], mid: ['A', 'S'], good: ['SS'] }
    for (const tier of ['bad', 'mid', 'good']) {
      ok(s[tier].every((p: any) => TIER_CLS[tier].includes(p.markClass)),
        `${s.nameZh} ${tier} 档只收 ${TIER_CLS[tier].join('/')}`,
        JSON.stringify(s[tier].map((p: any) => p.markClass)))
    }
    /* SSS 及以上不统计：不算「还要刷」的需求，也不该让 SS 的件数虚高 */
    ok([...s.bad, ...s.mid, ...s.good].every((p: any) => !['SSS', 'ACE', 'MAX'].includes(p.markClass)),
      `${s.nameZh} 明细里没有 SSS 及以上的件`)
    /* 2 件以上才进统计（1 件不激活套装效果，是散件） */
    ok([...s.bad, ...s.mid, ...s.good].every((p: any) => p.setCount >= 2),
      `${s.nameZh} 明细都是凑到 2 件以上的`)
    /* 框位（framePos）：这一行要画框的部位。本人身上凑够 2 件的套装都算（含本套），
       散件不算 —— 所以 4+1 与 2+2+1 都是四个框。页面靠它给「别的套装的格子」补框。 */
    const byAv = new Map<number, any[]>()
    for (const p of [...s.bad, ...s.mid, ...s.good]) {
      const list = byAv.get(p.avatarId) ?? []
      list.push(p)
      byAv.set(p.avatarId, list)
    }
    for (const [, list] of byAv) {
      const fp: number[] = list[0].framePos
      ok(Array.isArray(fp) && fp.every((n: any) => n >= 1 && n <= 5),
        `${s.nameZh} 框位都是 1~5 的部位号`, JSON.stringify(fp))
      ok(new Set(fp).size === fp.length, `${s.nameZh} 框位不重复`, JSON.stringify(fp))
      ok(list.every((p: any) => JSON.stringify(p.framePos) === JSON.stringify(fp)),
        `${s.nameZh} 同一个人的框位只算一份`)
      /* 补出来的占位不是「别套的件」，不在框位里；主套那行本来就补满 5 格，用不上框 */
      ok(list.filter((p: any) => !p.missing).every((p: any) => fp.includes(p.pos)),
        `${s.nameZh} 卡片里这几件真件自己在框里`, JSON.stringify({ pos: list.map(p => p.pos), fp }))
      ok(list.filter((p: any) => p.missing).every((p: any) => p.mark === 0 && p.markText === '---'),
        `${s.nameZh} 拼凑件是 0 分、显示 ---`)
    }
    ok([...s.bad, ...s.mid, ...s.good].every((p: any) => p.posName && p.name),
      `${s.nameZh} 明细都带角色名与部位名`)
    /* 初始词条条数：夹具是真 enka 响应，roll 与等级自洽，每件**真件**都该认得出 3 或 4；
       拼凑件没有词条这回事（initSubs 恒 null），也不能混进「初始三词条占比」 */
    const real = [...s.bad, ...s.mid, ...s.good].filter((p: any) => !p.missing)
    ok(real.every((p: any) => p.initSubs === 3 || p.initSubs === 4),
      `${s.nameZh} 每件真件都认得出初始 3/4 词条`,
      JSON.stringify(real.map((p: any) => p.initSubs)))
  }
  /* 刷不出来的（4★ 套）沉底，且不影响 5★ 之间的分数排序 */
  const farmable = adv.sets.filter((s: any) => s.farmable)
  ok(farmable.every((s: any, i: number) => i === 0 || farmable[i - 1].score >= s.score),
    '可刷套装按 score 降序')

  /* 口径单测：直接喂假数据，绕开夹具 —— 夹具里的套装件数各不相同，
     混在一起根本分不开是哪一项在起作用。
     注意 mkPiece 只认 markClass，分数标得对不对不影响档位：三档只看字母。 */
  const mkPiece = (setNameZh: string, markValue: number, markClass: string, pos: number,
    initSubs: number | null = null) => ({
    empty: false, setNameZh, pos, posName: '生之花', markValue,
    mark: markValue.toFixed(1), markClass, star: 5, initSubs
  })
  const mkAvatar = (id: number, pieces: any[]) => ({
    avatarId: id, name: `角色${id}`, nameZh: `角色${id}`, level: 90,
    artifacts: pieces,
    sets: [...new Set(pieces.map(p => p.setNameZh))]
      .map(n => ({ nameZh: n, name: n, icon: null }))
  })
  const one = (avatars: any[], set = '靶套') =>
    buildAdvice(avatars, 'chs').sets.find((s: any) => s.nameZh === set)!

  /* ① 稀烂程度就是 Σ(42 − 单件分)：6.9 分贡献 35.1、30 分贡献 12 */
  /* ① 稀烂程度 = Σ(42 − 单件分)，**缺件按满额算**：6.9 分贡献 35.1、30 分贡献 12，
     另外三个部位是主套拼凑的 0 分件（missing），每件再贡献 42 → 47.1 + 126 = 173.1 */
  const gapSet = one([mkAvatar(1, [mkPiece('靶套', 6.9, 'D', 1), mkPiece('靶套', 30, 'A', 2)])])
  ok(Math.abs(gapSet.gap - 173.1) < 1e-9, 'gap = Σ(42 − 单件分) + 缺件 × 42', String(gapSet.gap))
  eq(gapSet.bad.filter((p: any) => p.missing).length, 3, '只有 2 件就补 3 个 0 分占位（凑满 5 格）')
  /* ② 档位只管展示分档，不进得分：同样的分数标 D 还是标 A，gap 必须一模一样。
     「越烂越优先」由差值本身表达，再叠一张档位权重表就是同一件事算两遍。 */
  ok(Math.abs(
    one([mkAvatar(1, [mkPiece('靶套', 20, 'D', 1), mkPiece('靶套', 20, 'D', 2)])]).gap -
    one([mkAvatar(1, [mkPiece('靶套', 20, 'A', 1), mkPiece('靶套', 20, 'A', 2)])]).gap) < 1e-9,
    '档位不影响得分（只是展示分档）')
  /* ③ 均值落差 = 这人的五件均值 − 最差件：(6.9+30+45×3)/5 − 6.9 = 27.5 */
  const dropSet = one([mkAvatar(1, [
    mkPiece('靶套', 6.9, 'D', 1), mkPiece('靶套', 30, 'A', 2),
    mkPiece('陪套', 45, 'SS', 3), mkPiece('陪套', 45, 'SS', 4), mkPiece('陪套', 45, 'SS', 5)
  ])])
  ok(Math.abs(dropSet.drop - 27.48) < 0.01, 'drop = 覆盖角色的（五件均值 − 最差件）平均',
    String(dropSet.drop.toFixed(2)))

  /* ④ 核心：score 必须是**四项加权和**，不是连乘。
     这里用测试侧独立实现一遍归一化与求和，逐个比对 —— 一旦有人改回
     「缺口 × 弹性 × 人数」那种连乘，这些断言立刻红。
     夹具里特意给两套不同的初始词条配比（甲 1/3 三词条、乙 2/4），否则 rough 项恒 0，等于没测。 */
  const three = buildAdvice([
    mkAvatar(1, [mkPiece('甲套', 6.9, 'D', 1, 3), mkPiece('甲套', 30, 'A', 2, 4),
      mkPiece('x', 45, 'SS', 3), mkPiece('x', 45, 'SS', 4), mkPiece('x', 45, 'SS', 5)]),
    mkAvatar(2, [mkPiece('乙套', 20, 'D', 1, 3), mkPiece('乙套', 26, 'A', 2, 3),
      mkPiece('y', 30, 'A', 3), mkPiece('y', 30, 'A', 4), mkPiece('y', 30, 'A', 5)]),
    mkAvatar(3, [mkPiece('乙套', 18, 'D', 1, 4), mkPiece('乙套', 26, 'A', 2, 4),
      mkPiece('z', 35, 'S', 3), mkPiece('z', 35, 'S', 4), mkPiece('z', 35, 'S', 5)])
  ] as any, 'chs')
  const W = ADVICE_RULES.weight
  const maxOf = (f: (s: any) => number) => Math.max(...three.sets.map(f)) || 1
  const mGap = maxOf(s => s.gap)
  const mOwn = maxOf(s => s.count.owners)
  const mDrop = maxOf(s => s.drop)
  const mRough = maxOf(s => s.rough)
  for (const s of three.sets) {
    const want = W.gap * (s.gap / mGap) + W.owners * (s.count.owners / mOwn) +
      W.drop * (s.drop / mDrop) + W.rough * (s.rough / mRough)
    ok(Math.abs(s.score - want) < 1e-9,
      `score 是四项加权和（${s.nameZh}）`, `${s.score.toFixed(4)} vs ${want.toFixed(4)}`)
  }
  /* ⑤ 权重加起来必须是 1，否则 score 不再是「四项各占几成」 */
  ok(Math.abs(W.gap + W.owners + W.drop + W.rough - 1) < 1e-9, '四项权重之和为 1',
    String(W.gap + W.owners + W.drop + W.rough))

  /* ⑥ 初始三词条占比 = 三词条件的件数 ÷ 认得出的件数。
     认不出的件（initSubs 不是 3/4）两边都不算 —— 否则「不知道」会被当成「四词条」稀释掉。 */
  const roughSet = one([mkAvatar(1, [
    mkPiece('靶套', 20, 'D', 1, 3),
    mkPiece('靶套', 20, 'D', 2, 4),
    mkPiece('靶套', 20, 'D', 3, null),
    mkPiece('靶套', 20, 'D', 4, 3)
  ])])
  ok(Math.abs(roughSet.rough - 2 / 3) < 1e-9, 'rough = 三词条件 ÷ 认得出的件（未知不进分母）',
    `${roughSet.rough} vs ${(2 / 3).toFixed(4)}`)

  /* ⑦ 不含 SS 的口径：SS 件整件摘掉 —— 不进明细、不产生缺口、不算人头、不进初始词条。
     40 分那件 SS 含进去时贡献 42−40=2 的缺口，摘掉后 gap 只剩 A 那件的 12。 */
  const ssMix = [mkAvatar(1, [mkPiece('靶套', 40, 'SS', 1, 3), mkPiece('靶套', 30, 'A', 2, 4),
    mkPiece('陪套', 45, 'SS', 3), mkPiece('陪套', 45, 'SS', 4), mkPiece('陪套', 45, 'SS', 5)])]
  const ssIn = buildAdvice(ssMix as any, 'chs').sets.find((s: any) => s.nameZh === '靶套')!
  const ssOut = buildAdvice(ssMix as any, 'chs', { includeSS: false })
    .sets.find((s: any) => s.nameZh === '靶套')!
  ok(Math.abs(ssIn.gap - 14) < 1e-9, '含 SS 时 gap 把 SS 件也算进去', String(ssIn.gap))
  ok(Math.abs(ssOut.gap - 12) < 1e-9, '不含 SS 时 gap 只剩非 SS 件的缺口', String(ssOut.gap))
  ok(ssOut.bad.concat(ssOut.mid, ssOut.good).every((p: any) => p.markClass !== 'SS'),
    '不含 SS 时明细里没有 SS 件')
  /* 「凑齐 2 件」那道门仍按**身上实穿**的件数判：一件 SS + 一件 A 也算凑齐了，
     只是 SS 那件在后面各项统计里不算数（所以这里 total 是 1 而不是整条消失）。 */
  eq(ssOut.count.total, 1, '身上穿 2 件（1 SS + 1 A）→ 套装仍在，明细只剩 1 件')
  /* 两件都是 SS 的套装：SS 件摘掉后只剩主套拼出来的缺件位 ——
     这套仍在（他确实差 3 件），但明细里全是 `missing`，一件真实件都没有 */
  const allSS = [mkAvatar(1, [mkPiece('全SS套', 38, 'SS', 1), mkPiece('全SS套', 39, 'SS', 2)])]
  ok(buildAdvice(allSS as any, 'chs').sets.some((s: any) => s.nameZh === '全SS套'),
    '含 SS 时有「全SS套」')
  const allSSOut = buildAdvice(allSS as any, 'chs', { includeSS: false })
    .sets.find((s: any) => s.nameZh === '全SS套')
  ok(!!allSSOut, '不含 SS 时「全SS套」仍在（缺件要算），只是没有真实件')
  ok(!!allSSOut && [...allSSOut.bad, ...allSSOut.mid, ...allSSOut.good].every((p: any) => p.missing),
    '不含 SS 时「全SS套」的明细全是拼凑缺件')

  /* ⑧ 四种排序：名次全在后端算（`orders`），页面只按名字重画。
     每份都必须是「该维度降序」，而且要能排出**不同的第一名** ——
     四份永远一样就说明某个维度压根没接上（全在拿 score 兜底），那种错很隐蔽。 */
  const sortMix = [
    /* 甲：3 件 D 20 分 → 件数最少、也不够烂得能拉高落差。身上另两件 45 → 落差 (60+90)/5 − 20 = 10 */
    mkAvatar(1, [mkPiece('甲套', 20, 'D', 1), mkPiece('甲套', 20, 'D', 2),
      mkPiece('甲套', 20, 'D', 3), mkPiece('xa', 45, 'SS', 4), mkPiece('xa', 45, 'SS', 5)]),
    /* 乙：1 件 D 5 + 1 件 A 40 → 落差 31，弹性最大 */
    mkAvatar(2, [mkPiece('乙套', 5, 'D', 1), mkPiece('乙套', 40, 'A', 2),
      mkPiece('xb', 45, 'SS', 3), mkPiece('xb', 45, 'SS', 4), mkPiece('xb', 45, 'SS', 5)]),
    /* 再给乙套添一个人（两件都不烂）→ 乙套共 4 件、覆盖 2 人；落差被摊到 19 仍压过甲 */
    mkAvatar(3, [mkPiece('乙套', 40, 'A', 1), mkPiece('乙套', 35, 'S', 2),
      mkPiece('xc', 45, 'SS', 3), mkPiece('xc', 45, 'SS', 4), mkPiece('xc', 45, 'SS', 5)])
  ]
  const four = buildAdvice(sortMix as any, 'chs')
  const bySet = new Map(four.sets.map((s: any) => [s.nameZh, s]))
  for (const k of ADVICE_SORTS) {
    const seq = four.orders[k]
    ok(Array.isArray(seq) && seq.length > 0 && seq.length <= ADVICE_RULES.topN,
      `orders.${k} 是数组且不超过 topN`, String(seq?.length))
    ok(seq.every(n => bySet.has(n)), `orders.${k} 里的名字都能在 sets 里找到`)
  }
  /* sets 自身按「综合权衡」排 —— 没有 orders 时（老调用方、调试）它就是对的顺序 */
  eq(four.orders.balance, four.sets.slice(0, ADVICE_RULES.topN).map((s: any) => s.nameZh),
    'sets 本身按综合权衡排（与 orders.balance 同序）')
  /* 逐份验单调。夹具里全是 5★（farmable 全 true），所以只比主字段就该一路不升 */
  const mono: [keyof typeof four.orders, (s: any) => number][] = [
    ['junk', s => s.count.total],
    ['owners', s => s.count.owners],
    ['boost', s => s.drop]
  ]
  for (const [k, pick] of mono) {
    const seq = four.orders[k].map(n => bySet.get(n))
    ok(seq.every((s: any, i: number) => i === 0 || pick(seq[i - 1]) >= pick(s)),
      `orders.${k} 按该维度降序`, JSON.stringify(seq.map(pick)))
  }
  /* 两套在三个维度上的**相对位置**就是「维度真的在起作用」的证据：
     甲 3 件全烂、弹性小；乙 4 件、人多（2 人）、弹性大 —— 三个维度乙都在前（夹具都是穿满 5 件的，不涉及缺件）。 */
  const before = (seq: string[], x: string, y: string) =>
    seq.includes(x) && seq.includes(y) && seq.indexOf(x) < seq.indexOf(y)
  ok(before(four.orders.junk, '乙套', '甲套'), '次品数量：乙套排在甲套前（4 件 vs 3 件）',
    JSON.stringify(four.orders.junk))
  ok(before(four.orders.boost, '乙套', '甲套'), '提升弹性：乙套排在甲套前（19 vs 10）',
    JSON.stringify(four.orders.boost))
  ok(before(four.orders.owners, '乙套', '甲套'), '覆盖人数：乙套排在甲套前（2 人 vs 1 人）',
    JSON.stringify(four.orders.owners))

  /* 「次品数量」数的是**统计范围内的件数**（= 成色条上的格子数），不是 D/C/B 的件数。
     这里特意让「件多但一件都不烂」对上「件少但全烂」：
     旧算法（数 D/C/B）会让后者在前，正好和眼睛看到的条长反着来 —— 这条断言就是钉那个的。 */
  const junkMix = [
    mkAvatar(1, [mkPiece('多件套', 30, 'A', 1), mkPiece('多件套', 32, 'A', 2),
      mkPiece('多件套', 34, 'S', 3), mkPiece('多件套', 36, 'S', 4), mkPiece('zz', 45, 'SS', 5)]),
    mkAvatar(2, [mkPiece('多烂套', 20, 'D', 1), mkPiece('多烂套', 20, 'D', 2),
      mkPiece('zy', 45, 'SS', 3), mkPiece('zy', 45, 'SS', 4), mkPiece('zy', 45, 'SS', 5)])
  ]
  const jm = buildAdvice(junkMix as any, 'chs')
  const jmSet = new Map(jm.sets.map((s: any) => [s.nameZh, s]))
  /* 夹具里两人都穿满 5 件，没有缺件位 —— 4 件真件全是 A/S，一件次品都没有 */
  eq((jmSet.get('多件套') as any)?.count.bad, 0, '「多件套」一件次品都没有（4 件全是 A/S）')
  ok(before(jm.orders.junk, '多件套', '多烂套'),
    '次品数量按件数排：4 件全 A/S 的排在 2 件全 D 的前面（条块更长）',
    JSON.stringify(jm.orders.junk))

  /* ⑨ 缺件 = **身上没穿东西的空槽位**，只补到「五个位置都有东西」为止：
     · 补的是主套（件数最多；件数一样看已有件总分，得分高的先补）
     · 穿着散件的部位**不算缺件** —— 他穿了 5 件就没有缺件，只是这套没占满五个位置
     · 别的套装不补：他只是那套的 2 件用户，缺多少并不说明他想要那套 */
  const padMix = [
    /* 只穿 3 件（甲 2 + 乙 1）→ 主套甲，身上只剩部位 4、5 空着 → 补 2 格 */
    mkAvatar(1, [mkPiece('甲套', 20, 'D', 1), mkPiece('甲套', 20, 'D', 2), mkPiece('乙套', 40, 'A', 3)]),
    /* 穿满 5 件（丙 4 + 丁 1）→ 一个缺件都没有，散件那格不算缺 */
    mkAvatar(2, [mkPiece('丙套', 30, 'A', 1), mkPiece('丙套', 30, 'A', 2),
      mkPiece('丙套', 30, 'A', 3), mkPiece('丙套', 30, 'A', 4), mkPiece('丁套', 45, 'SS', 5)])
  ]
  const pad = buildAdvice(padMix as any, 'chs')
  const padOf = (name: string) => {
    const s = pad.sets.find((x: any) => x.nameZh === name)!
    const all = [...s.bad, ...s.mid, ...s.good]
    return { total: all.length, missing: all.filter((p: any) => p.missing).length }
  }
  eq(padOf('甲套').missing, 2, '只穿 3 件 → 主套补 2 个空槽位')
  eq(padOf('丙套').total, 4, '穿满 5 件 → 丙套就是 4 件（第 5 格是散件，不补）')
  eq(padOf('丙套').missing, 0, '穿满 5 件 → 一个缺件都没有')
  ok(!pad.sets.some((s: any) => s.nameZh === '乙套') && !pad.sets.some((s: any) => s.nameZh === '丁套'),
    '只穿 1 件的散件套不进统计（既不是主套，也不到 2 件）')

  /* 只穿 1 件：主套就是那套（分再高也只有它），补 4 个空槽位 */
  const solo = buildAdvice([mkAvatar(3, [mkPiece('高套', 45, 'SS', 2)])] as any, 'chs')
  const soloHigh = solo.sets.find((s: any) => s.nameZh === '高套')
  ok(!!soloHigh, '只穿 1 件的主套也会进统计')
  eq([...soloHigh!.bad, ...soloHigh!.mid, ...soloHigh!.good].filter((p: any) => p.missing).length, 4,
    '只穿 1 件 → 补 4 个缺件位')

  /* 角色级数据时间：明细页靠它说「这个角色什么时候同步的」，不能拿 UID 级时间冒充 ——
     展柜是分批攒的，角色之间能差好几天。这里把迪卢克的时间改成一个明显不同的时刻，
     再请求一次：角色级要跟着变，UID 级（来自 fetch_log）必须纹丝不动。
     注意夹具里所有角色共用同一个 stamp，所以「改了迪卢克、其它人不变」才算真证明。 */
  const seed = '2026-01-02T03:04:05.000Z'
  app.db.update(characterT).set({ fetchedAt: seed }).where(sqlEq(characterT.avatarId, diluc.avatarId)).run()
  const again = (await json(`/api/accounts/${UID}?locale=chs`)).data
  const d2 = again.avatars.find((a: any) => a.avatarId === diluc.avatarId)
  ok(!!d2?.fetchedAt, '角色视图带自己的数据时间')
  eq(new Date(String(d2?.fetchedAt).replace(' ', 'T')).getTime(), new Date(seed).getTime(),
    '角色时间是它自己那次同步的时刻（character.fetched_at）')
  ok(again.avatars.filter((a: any) => a.avatarId !== diluc.avatarId)
    .every((a: any) => a.fetchedAt !== d2?.fetchedAt),
    '同 UID 的其它角色不受影响（各是各的时间）')
  eq(again.fetchedAt, chsView.fetchedAt,
    'UID 级时间不变（它来自 fetch_log，与 character 表无关）')
}

/* ---------------- 4. 视图：其它语言（这一层是本次的重点）---------------- */

console.log('\n=== 4. 视图（en / ja / cht）===')
{
  const en = (await json(`/api/accounts/${UID}?locale=en`)).data
  const diluc = en.avatars.find((a: any) => a.nameZh === '迪卢克')
  if (chsView && en.locale === 'en') {
    ok(diluc && diluc.name !== diluc.nameZh,
      `英文名下不再是中文（${diluc?.name}）`, `得到 ${diluc?.name}`)
    ok(diluc.artifacts.every((a: any) => a.posName && !/[\u4e00-\u9fff]/.test(a.posName)),
      '英文下部位名不含汉字', JSON.stringify(diluc.artifacts.map((a: any) => a.posName)))
    const set = diluc.sets[0]
    ok(set && set.name !== set.nameZh, `英文套装名（${set?.name}）`)
    const subKeys = diluc.artifacts.flatMap((a: any) => a.subs.map((s: any) => s.label))
    ok(subKeys.length > 0 && subKeys.every((t: any) => !/[\u4e00-\u9fff]/.test(t)),
      '英文下词条名不含汉字', JSON.stringify(subKeys.slice(0, 4)))
  } else {
    console.log(`  （语言表里没有 en，跳过英文断言 —— 先跑 tools/sync_i18n.py）`)
  }

  const ja = (await json(`/api/accounts/${UID}?locale=ja`)).data
  ok(ja.locale === (ja.locale === 'ja' ? 'ja' : 'chs'), 'ja 认得出或退回 chs')

  const cht = (await json(`/api/accounts/${UID}?locale=CHT`)).data
  ok(cht.locale === 'cht' || cht.locale === 'chs', '大小写混写（CHT）也能认')
}

/* ---------------- 5. 语言退回与别名 ---------------- */

console.log('\n=== 5. 语言归一 ===')
{
  const alias = (await json(`/api/accounts/${UID}?locale=zh-cn`)).data
  eq(alias.locale, 'chs', 'zh-cn → chs')
  const weird = (await json(`/api/accounts/${UID}?locale=klingon`)).data
  eq(weird.locale, 'chs', '认不出的语言退回默认')
}

/* ---------------- 6. 错误形状 ---------------- */

console.log('\n=== 6. 错误形状 ===')
{
  /* 格式合法但库里没有 → 404。注意别用 999999 这种短号：位数不对会先被 bad_uid 拦在 400，
     测的就不是「查不到」了。UID 合法 = 9 位且首位非 0。 */
  const r404 = await get(`/api/accounts/999999999`)
  eq(r404.status, 404, '库里没有的 uid → 404')
  const b404 = await readJson(r404)
  eq(b404.ok, false, '失败响应带 ok:false')
  eq(b404.error.code, 'no_data', '错误码 no_data')
  ok(!!b404.error?.code && !!b404.error?.message, `错误体有 code/message（${b404.error?.code}）`)

  /* 两层拦截各管一段：
     - 非数字 → 路由正则 `[0-9]+` 匹配不上 → 404
     - 全是数字但位数/首位不对 → 匹配上了路由，控制器回 400 bad_uid */
  const rBad = await fetch(`${app.url}/api/accounts/not-a-number/refresh`, { method: 'POST' })
  eq(rBad.status, 404, 'uid 不是数字 → 404（路径匹配不上）')

  for (const bad of ['999999', '0123456789', '12345678901']) {
    const r = await get(`/api/accounts/${bad}`)
    eq(r.status, 400, `uid 位数不对（${bad}）→ 400`)
    eq((await readJson(r)).error.code, 'bad_uid', `uid 位数不对（${bad}）→ bad_uid`)
  }

  /* 方法对不上也没有路由：账号详情是只读的，POST 它不属于任何接口 */
  const rMethod = await fetch(`${app.url}/api/accounts/${UID}`, { method: 'POST' })
  eq(rMethod.status, 404, '方法对不上 → 404')

  const rNo = await get('/api/nope')
  eq(rNo.status, 404, '不存在的接口 → 404')
}

/* ---------------- 7. 抓取（注入假 enka，不联网）---------------- */

console.log('\n=== 7. POST /api/accounts/:uid/refresh（用假 enka，不联网）===')
{
  const app2 = await startServer({
    port: 0,
    dbFile: ':memory:',
    fetchImpl: async (uid) => ({ ...REAL, uid })
  })
  /* 刷新不要请求体：uid 在路径里、locale 在 query 里 */
  const res = await fetch(`${app2.url}/api/accounts/${UID}/refresh?locale=chs`, { method: 'POST' })
  const body = await readJson(res)
  eq(res.status, 200, '抓取成功')
  eq(body.meta.fetched, summary.characterCount, 'meta.fetched 是本轮抓到的角色数')
  eq(body.data.count, summary.characterCount, '抓完直接能返回视图')
  ok(repo.listUids(app2.db).includes(UID), '抓完数据确实落库了')

  /* 上游报错要变成 502 + 人话，而不是 500 堆栈 */
  /* app4：同一个实例先成功一次、再失败一次 —— 钉死两件事：
     ① 失败也要记流水（ok=0 + 错误原文），上游抖动才有得追溯；
     ② 「最后抓取」只认成功 —— 失败时刻不算数据变新，否则页面显示骗人的新鲜度。 */
  let calls = 0
  const app4 = await startServer({
    port: 0, dbFile: ':memory:',
    fetchImpl: async (uid) => {
      if (calls++ > 0) throw new Error('enka: 查不到这个 UID')
      return { ...REAL, uid }
    }
  })
  eq(repo.lastFetch(app4.db, UID), null, '没成功抓取过就没有最后抓取时间')
  const r4ok = await fetch(`${app4.url}/api/accounts/${UID}/refresh?locale=chs`, { method: 'POST' })
  eq(r4ok.status, 200, '同实例第一次抓取成功')
  const okStamp = repo.lastFetch(app4.db, UID)!.fetchedAt
  const r4 = await fetch(`${app4.url}/api/accounts/${UID}/refresh`, { method: 'POST' })
  eq(r4.status, 502, 'enka 业务错误 → 502')
  eq((await readJson(r4)).error.message, 'enka: 查不到这个 UID', '错误原文透传给人看')
  const failRows = app4.db.select({ uid: fetchLogT.uid, note: fetchLogT.note })
    .from(fetchLogT).where(sqlEq(fetchLogT.ok, 0)).all()
  eq(failRows.length, 1, '失败也记一行流水（ok=0）')
  eq(failRows[0].uid, UID, '失败流水记的是这个 uid')
  eq(failRows[0].note, 'enka: 查不到这个 UID', '失败流水带上错误原文')
  eq(repo.lastFetch(app4.db, UID)!.fetchedAt, okStamp, '最后抓取只认成功：失败不刷新数据新鲜度')
  app4.server.close()
  app2.server.close()
}

/* ---------------- 8. 静态页与目录穿越 ---------------- */

console.log('\n=== 8. 静态文件 ===')
{
  const r = await get('/')
  eq(r.status, 200, '/ 返回 200')
  ok((r.headers.get('content-type') || '').includes('text/html'), '内容是 html')
  const html = await r.text()
  ok(html.includes('星天水镜'), '页面里有标题')
  /* 引用写成**相对路径**（不是 /bootstrap.js）：GitHub Pages 的项目站挂在 /<repo>/ 下，
     写成根绝对路径会指到域名根去，页面直接白屏。这条钉住这个部署前提。 */
  ok(html.includes('src="bootstrap.js"') && html.includes('href="css/base.css"'), '页面引了脚本和样式（相对路径）')
  /* 样式拆成多个文件后，<link> 的顺序就是层叠顺序；这里钉住「全是相对路径 + 首尾模块没被调走」 */
  const cssHrefs = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(m => m[1])
  ok(cssHrefs.length > 0 && cssHrefs.every(h => !h.startsWith('/')), '样式引用全是相对路径')
  ok(cssHrefs[0] === 'css/base.css' && cssHrefs.at(-1) === 'css/damage.css', '样式按层叠契约顺序加载')
  /* YSIN 板块的样式必须排在 damage.css 前面：damage 是层叠契约里的最后一环 */
  ok(cssHrefs.includes('css/ysin.css') &&
    cssHrefs.indexOf('css/item-card.css') < cssHrefs.indexOf('css/ysin.css') &&
    cssHrefs.indexOf('css/ysin.css') < cssHrefs.indexOf('css/damage.css'), 'YSIN 样式夹在装备卡与伤害表之间')

  const js = await get('/bootstrap.js')
  ok((js.headers.get('content-type') || '').includes('javascript'), 'js 的 content-type 对')
  ok((await js.text()).length > 500, 'js 不是空文件')

  const css = await get('/css/base.css')
  ok((css.headers.get('content-type') || '').includes('text/css'), 'css 的 content-type 对')

  /* 越界（目录穿越）与不存在的文件一律 404 —— 顺带就没有目录穿越这回事 */
  for (const p of ['/../package.json', '/../../etc/passwd', '/public/app.js']) {
    eq((await get(p)).status, 404, `越界/不存在的 ${p} → 404`)
  }
}

/* ---------------- 9. 武器三态：认不出这把武器 ≠ 没装备武器 ---------------- */
/*
 * 真实案例：奥黛塔拿的 11438，miao 和 i18n 表都还没收录，但 enka 照样给了
 * level/promote/affix —— 说明**是装备着的**。名字查不到时不能拿 `name || '无武器'`
 * 兜底，否则明细页会因为 `if (weapon.name)` 整张武器卡消失。
 *
 * 夹具刻意用一个**不存在的 itemId**（11999），不用真实的 11438：那是真武器的 id，
 * 将来元数据一收录，这条测试就会莫名其妙变红。这里要的是「查不到」这个性质本身。
 */
console.log('\n=== 9. 武器三态 ===')
{
  /* 每个用例都拿一份**真响应**改一处。`raw` 用 EnkaPayload 标注：
     `REAL` 是 JSON.parse 出来的 any，标注之后改字段才有人管形状。 */
  interface WeaponCase {
    label: string
    expect: string
    edit: (raw: EnkaPayload) => void
  }
  const CASES: WeaponCase[] = [
    {
      label: '元数据不认识这把（itemId 换成查不到的）',
      expect: 'unknown',
      edit: (raw) => { weaponEntry(raw).itemId = 11999 }
    },
    {
      label: '角色压根没装备武器（把武器那条整个摘掉）',
      expect: 'none',
      edit: (raw) => {
        const a = raw.avatarInfoList!.find(x => x.avatarId === 10000016)!
        a.equipList = a.equipList!.filter(e => e.flat?.itemType !== 'ITEM_WEAPON')
      }
    },
    {
      label: '对照组（原样）',
      expect: 'ok',
      edit: () => {}
    }
  ]

  /* 迪卢克那条武器装备（夹具里必然有 —— 上面两个用例要改的就是它） */
  function weaponEntry (raw: EnkaPayload) {
    return raw.avatarInfoList!.find(x => x.avatarId === 10000016)!
      .equipList!.find(e => e.flat?.itemType === 'ITEM_WEAPON')!
  }

  for (const c of CASES) {
    const raw = structuredClone(REAL) as EnkaPayload
    c.edit(raw)
    const sum = ingestPayload(raw, { source: 'enka' })
    const a = await startServer({ port: 0, dbFile: ':memory:' })
    repo.saveFetch(a.db, { ...sum, stamp: '2026-09-13T00:00:00.000Z' })
    const view = await readJson(await fetch(a.url + `/api/accounts/${sum.account.uid}`))
    const w = view.data.avatars.find((x: any) => x.avatarId === 10000016).weapon
    a.server.close()

    eq(w.state, c.expect, `state = ${c.expect}（${c.label}）`)
    if (c.expect === 'ok') {
      eq(w.name, '狼的末路', '  对照组照旧拿到名字')
      continue
    }
    /* 名字是空串：文案由前端按 state 选（「未知武器」/「无武器」），后端不写死 */
    eq(w.name, '', '  名字留空，不写死文案')
    if (c.expect === 'unknown') {
      ok(/^assets\/common\/item\/atk-[a-z]+\.webp$/.test(w.icon || ''),
        `  退回**武器类型**通用图（${String(w.icon).split('/').pop()}）`)
      /* 关键：等级/精炼是 enka 给的，跟元数据认不认识无关，必须留 */
      eq(w.level, 90, '  等级留着（证明是「装备着」而不是「没装备」）')
      eq(w.affix, 1 + 1, '  精炼留着')
      /* attrs 是数组 `{key,label,value}`（名字由后端按 locale 给），空就是空数组 */
      eq(w.attrs, [], '  属性/描述为空（元数据里确实没有）')
      eq(w.desc, '', '')
    } else {
      eq(w.icon, null, '  真没装备时不给图（给张类型图反倒像有武器）')
      eq(w.level, 1, '  等级回落默认 1')
    }
  }
}

/* ---------------- 10. 限流 ---------------- */
/*
 * 公网一开放，POST /api/accounts/:uid/refresh 就是个「拿你的服务去打 enka」的口子，上游一限流全站 502，
 * 所以必须有闸。这里钉死三件事：
 *   ① 限的是**每个 IP**，不是一个 IP 超了就全站锁死；
 *   ② 还有一档**全局**的（换 IP 绕不过去），那是替 enka 上游挡的；
 *   ③ 默认**不认转发头** —— 那只是个请求头，谁都能伪造，认了等于没限。
 *
 * 测试一律注入假 enka（fetchImpl），不联网；档位用小数字，不真等一分钟。
 */
/* ---------------- 10. 伤害计算接口 ---------------- */

console.log('\n=== 10. 伤害计算接口（明细页下侧的伤害表）===')
{
  const r = await json(`/api/accounts/${UID}/characters/10000016/damage`)
  eq(r.ok, true, '接口 ok')
  ok(!!r.data, '迪卢克算得出伤害')
  if (r.data) {
    ok(r.data.rows.length > 0, `伤害 ${r.data.rows.length} 条`)
    eq(r.data.enemyLv, 103, '敌人等级 103（与上游默认一致）')
    eq(r.data.enemyName, '小宝', '默认敌人')
    eq(r.data.createdBy, '喵喵', 'calc.js 署名')
    eq(r.data.rows.map((x: any) => x.title), ['E三段伤害', 'E三段蒸发', 'Q爆发伤害', '开Q后单次重击'], '四条伤害的标题')
    /* 数值是 miao 出图口径 Format.comma(v, 0)（千分位、取整），真值由 .tmp/dmg-parity
       与原版 ProfileDmg 的对拍背书 —— 这里钉死防回归 */
    eq(r.data.rows[0], { title: 'E三段伤害', dmg: '9,303', avg: '6,838', unit: '' }, '第一条钉真值（暴击/期望）')
    /* 套装效果必须出现在 buff 列表里（内核靠 profile.artis 的「套装→件数」表判断，
       给错形状就整块消失，连带伤害少算——迪卢克这套魔女4 有 22.5% 火伤） */
    ok(r.data.buffs.some((b: any) => b.title === '炽烈的炎之魔女4'), 'buff 列表里有魔女4')
    ok(r.data.rows.every((x: any) => x.dmg === null || /^[\d,]+$/.test(x.dmg)), '暴击伤害是千分位整数串')
    ok(r.data.rows.every((x: any) => x.avg === '' || /^[\d,]+$/.test(x.avg)), '期望伤害同上')
    ok(r.data.rows.every((x: any) => typeof x.unit === 'string'), 'unit 恒为串（没有单位就是空串）')

    /* 迪奥娜：护盾量与治疗量不吃暴击 —— dmg 为 null，页面上期望值独占一行 */
    const diona = (await json(`/api/accounts/${UID}/characters/10000039/damage`)).data
    eq(diona.rows.map((x: any) => x.dmg), ['4,029', null, null], '护盾/治疗两条没有暴击伤害')
    /* buff 串按「来源：描述」拆成两列（内核给的是拼好的整串） */
    eq(diona.buffs[0], { title: '迪奥娜天赋', desc: '长按E获得75%护盾吸收量加成' }, 'buff 首条钉真值')
    ok(diona.buffs.every((b: any) => b.title && !b.title.includes('：')), 'buff 拆开后来源里不带冒号')
  }

  /* 两种 404 语义不同：uid 不存在 ≠ 角色不在这个 uid 下 */
  const noUid = await get(`/api/accounts/123456789/characters/10000016/damage`)
  eq(noUid.status, 404, '不存在的 uid → 404')
  eq((await readJson(noUid)).error.code, 'no_data', '错误码 no_data')
  const noChar = await get(`/api/accounts/${UID}/characters/999999/damage`)
  eq(noChar.status, 404, 'uid 下没有的角色 → 404')
  eq((await readJson(noChar)).error.code, 'no_character', '错误码 no_character')
}

console.log('\n=== 11. 限流 ===')
{
  const fakeFetch = async (uid: number | string): Promise<unknown> => ({ ...REAL, uid })
  const post = (url: string, uid: number, headers: Record<string, string> = {}): Promise<Response> =>
    fetch(`${url}/api/accounts/${uid}/refresh`, { method: 'POST', headers })

  /* ① 每 IP 一档 */
  {
    const a = await startServer({
      port: 0, dbFile: ':memory:', fetchImpl: fakeFetch, trustProxy: true,
      rateLimit: { fetch: { limit: 2, windowMs: 60_000 }, fetchAll: { limit: 100, windowMs: 60_000 } }
    })
    const ip1 = { 'X-Forwarded-For': '203.0.113.7' }
    eq((await post(a.url, UID, ip1)).status, 200, '  每 IP：第 1 次放行')
    eq((await post(a.url, UID, ip1)).status, 200, '  第 2 次放行')
    const r3 = await post(a.url, UID, ip1)
    eq(r3.status, 429, '  第 3 次被拦（上限 2）')
    eq((await readJson(r3)).error.code, 'rate_limited', '  错误码 rate_limited')
    ok(Number(r3.headers.get('retry-after')) >= 1,
      `  带 Retry-After 头（${r3.headers.get('retry-after')} 秒）`)
    eq((await post(a.url, UID, { 'X-Forwarded-For': '203.0.113.8' })).status, 200,
      '  换个 IP 不受牵连（不是一超全站锁死）')
    a.server.close()
  }

  /* ② 全局一档：换 IP 也绕不过去 */
  {
    const a = await startServer({
      port: 0, dbFile: ':memory:', fetchImpl: fakeFetch, trustProxy: true,
      rateLimit: { fetch: { limit: 10, windowMs: 60_000 }, fetchAll: { limit: 2, windowMs: 60_000 } }
    })
    eq((await post(a.url, UID, { 'X-Forwarded-For': '203.0.113.11' })).status, 200, '  全局：IP A 放行')
    eq((await post(a.url, UID, { 'X-Forwarded-For': '203.0.113.12' })).status, 200, '  IP B 放行')
    eq((await post(a.url, UID, { 'X-Forwarded-For': '203.0.113.13' })).status, 429,
      '  IP C 被拦（全局上限 2，换 IP 绕不开）')
    a.server.close()
  }

  /* ③ 默认不认转发头：伪造 IP 无效 */
  {
    const a = await startServer({
      port: 0, dbFile: ':memory:', fetchImpl: fakeFetch,
      rateLimit: { fetch: { limit: 1, windowMs: 60_000 }, fetchAll: { limit: 100, windowMs: 60_000 } }
    })
    eq((await post(a.url, UID, { 'X-Forwarded-For': '203.0.113.20' })).status, 200,
      '  不认转发头：第 1 次放行')
    eq((await post(a.url, UID, { 'X-Forwarded-For': '203.0.113.21' })).status, 429,
      '  换个伪造 IP 照样被拦（只认 TCP 对端）')
    a.server.close()
  }

  /* ④ 读接口另有一档；health 和静态页故意不限 */
  {
    const a = await startServer({
      port: 0, dbFile: ':memory:', trustProxy: true,
      rateLimit: { read: { limit: 2, windowMs: 60_000 } }
    })
    repo.saveFetch(a.db, { ...summary, stamp: '2026-09-13T00:00:00.000Z' })
    const g = (p: string): Promise<Response> => fetch(a.url + p, { headers: { 'X-Forwarded-For': '203.0.113.30' } })
    eq((await g(`/api/accounts/${UID}`)).status, 200, '  读接口：第 1 次放行')
    eq((await g(`/api/accounts/${UID}`)).status, 200, '  第 2 次放行')
    eq((await g(`/api/accounts/${UID}`)).status, 429, '  第 3 次被拦（读上限 2）')
    eq((await g(`/api/accounts/${UID}/characters/10000016/damage`)).status, 429,
      '  伤害接口也走读档（要跑内核，不设限能拿它打满 CPU）')
    eq((await g('/api/health')).status, 200, '  /api/health 不限（探活被拦会误报故障）')
    eq((await g('/')).status, 200, '  静态页不限')
    a.server.close()
  }

  /* ⑤ 窗口过了要能自己恢复 */
  {
    const a = await startServer({
      port: 0, dbFile: ':memory:', trustProxy: true,
      rateLimit: { read: { limit: 1, windowMs: 300 } }
    })
    repo.saveFetch(a.db, { ...summary, stamp: '2026-09-13T00:00:00.000Z' })
    const g = () => fetch(a.url + `/api/accounts/${UID}`, { headers: { 'X-Forwarded-For': '203.0.113.40' } })
    eq((await g()).status, 200, '  短窗口：第 1 次放行')
    eq((await g()).status, 429, '  紧接着再来 → 429')
    await new Promise(r => setTimeout(r, 400))
    eq((await g()).status, 200, '  等过窗口 → 恢复（令牌桶在补）')
    a.server.close()
  }

  /* ⑥ 配额用完**不必等整个窗口** —— 这条专门钉「令牌桶 vs 固定窗口」的语义差。
        桶里没令牌时，能刷新的时刻是「补回 1 个」而不是「窗口翻页」：
        窗口 1000ms 补 2 个 → 500ms 补 1 个。所以「等 700ms」必须已经能刷。
        若哪天换回 limiter 的 RateLimiter（令牌桶之上还有一层窗口计数），这里会红。 */
  {
    const a = await startServer({
      port: 0, dbFile: ':memory:', trustProxy: true,
      rateLimit: { read: { limit: 2, windowMs: 1000 } }
    })
    repo.saveFetch(a.db, { ...summary, stamp: '2026-09-13T00:00:00.000Z' })
    const g = () => fetch(a.url + `/api/accounts/${UID}`, { headers: { 'X-Forwarded-For': '203.0.113.50' } })
    eq((await g()).status, 200, '  打满前：第 1 次放行')
    eq((await g()).status, 200, '  第 2 次放行（配额刚好用尽）')
    const r3 = await g()
    eq(r3.status, 429, '  第 3 次被拦')
    ok(Number(r3.headers.get('retry-after')) <= 2,
      `  Retry-After 是「补 1 个」而不是整窗口（${r3.headers.get('retry-after')} 秒）`)
    await new Promise(r => setTimeout(r, 700))
    eq((await g()).status, 200, '  等 700ms（> 补充间隔、< 窗口）→ 已恢复，没被窗口锁死')
    a.server.close()
  }
}

/* ---------------- 12. 跨域（前端单独托管时才用得上）---------------- */
/*
 * 本地运行时用不着（一个进程既给页面又给接口，压根不触发跨域）—— 而且开了就是
 * 允许任意站点的脚本读走这里的数据，所以**必须显式配白名单才生效**。
 * 前端单独托管（比如丢到 GitHub Pages）+ 后端另放 VPS 时，页面域名和接口域名不是一回事，
 * 这时才需要：启动加 --cors-origin=https://xxx.github.io。
 * 调通阶段懒得对域名就写 --cors-origin='*'（**引号别省**，否则 shell 可能把 `*` 当通配符展开）。
 */
console.log('\n=== 12. 跨域 ===')
{
  /* ① 默认不开：没配白名单时，来访 Origin 一律拿不到许可头（请求本身照常通） */
  {
    const r = await fetch(app.url + '/api/health', { headers: { Origin: 'https://pages.example' } })
    eq(r.status, 200, '不配白名单：请求照样通（跨域拦不拦是浏览器的事，服务端照常回）')
    eq(r.headers.get('access-control-allow-origin'), null, '不配白名单：不给 CORS 头')
  }

  /* ② 白名单要**一字不差**对上；回的是来访的 Origin 本身，不是通配符 */
  {
    const a = await startServer({ port: 0, dbFile: ':memory:', corsOrigins: ['https://pages.example'] })
    const hit = await fetch(a.url + '/api/health', { headers: { Origin: 'https://pages.example' } })
    eq(hit.headers.get('access-control-allow-origin'), 'https://pages.example', '白名单内：回来访的 Origin')
    eq(hit.headers.get('vary'), 'Origin', '白名单内：带 Vary: Origin（免得缓存把给 A 的许可回给 B）')

    const miss = await fetch(a.url + '/api/health', { headers: { Origin: 'https://evil.example' } })
    eq(miss.status, 200, '白名单外：请求本身还是通的')
    eq(miss.headers.get('access-control-allow-origin'), null, '白名单外：不给 CORS 头')

    /* 同源请求不带 Origin，不需要许可头 */
    const same = await fetch(a.url + '/api/health')
    eq(same.headers.get('access-control-allow-origin'), null, '不带 Origin：不需要 CORS 头')
    a.server.close()
  }

  /* ③ 预检（OPTIONS）：跨域请求只要带了自定义头，浏览器就会先探一发，
        这里不回 204 真正的请求就发不出去；而且预检**不该占限流配额**。 */
  {
    const a = await startServer({
      port: 0, dbFile: ':memory:', corsOrigins: ['https://pages.example'],
      rateLimit: { read: { limit: 1, windowMs: 60000 } }   /* 一分钟只够一次正常请求 */
    })
    /* 新实例是空库，得自己播种 —— 不然账号接口是 404 不是 200，测的就不是限流了 */
    repo.saveFetch(a.db, { ...summary, stamp: '2026-09-13T00:00:00.000Z' })
    const pre = () => fetch(`${a.url}/api/accounts/${UID}/refresh`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://pages.example',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type'
      }
    })
    const p1 = await pre()
    eq(p1.status, 204, '预检：回 204（不是 404/405，否则刷新按钮直接哑火）')
    eq(p1.headers.get('access-control-allow-methods'), 'GET,POST,OPTIONS', '预检：放行的方法含 POST')
    ok((p1.headers.get('access-control-allow-headers') || '').toLowerCase().includes('content-type'),
      '预检：放行的头含 Content-Type（跨域带自定义头时靠它过预检）')

    /* 连刷预检不占配额：配额只有 1，刷完 5 发预检后正常 GET 仍要能过一次，第二次才 429 */
    for (let i = 0; i < 5; i++) eq((await pre()).status, 204, `预检连发 ${i + 1}/5 仍是 204（不计入限流）`)
    const g = () => fetch(a.url + `/api/accounts/${UID}`)
    eq((await g()).status, 200, '  预检刷完，正常请求照样放行')
    eq((await g()).status, 429, '  配额用尽后才 429')
    a.server.close()
  }

  /* ④ 白名单写 `*` = 谁都行。hono 收到**数组**只做字面量比对，
        `['*']` 对任何真实 Origin 都匹配不上，所以通配符要转成字符串。 */
  {
    const a = await startServer({ port: 0, dbFile: ':memory:', corsOrigins: ['*'] })
    for (const origin of ['https://any.example', 'https://another.example']) {
      const r = await fetch(a.url + '/api/health', { headers: { Origin: origin } })
      eq(r.headers.get('access-control-allow-origin'), '*', `通配 *：${origin} 也拿到许可头`)
    }
    const pre = await fetch(a.url + `/api/accounts/${UID}/refresh`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://any.example', 'Access-Control-Request-Method': 'POST' }
    })
    eq(pre.status, 204, '通配 *：预检同样回 204')
    a.server.close()
  }
}

/* ---------------- 13. 模拟比对：可换套装必须「这一部位真的有」 ---------------- */
/*
 * 起因是一次真实误判：把「花」的套装选成「祭雷之人」，再改副词条 —— 页面只把数值染成模拟色，
 * 一个数都没变。因为祭X之人那批 4★ 套只有理之冠，`artifactRefOf(套装, 1)` 返回 null，
 * `buildSimProfile` 就把**整件草稿**（主词条 + 副词条）跳过了。
 * 所以目录必须把「这套有哪些部位」交给前端去过滤；这里钉住「列出来的组合都真能换」。
 */
console.log('\n=== 13. 模拟比对目录 ===')
{
  const diluc = chsView.avatars.find((a: any) => a.nameZh === '迪卢克')
  const base = `/api/accounts/${UID}/characters/${diluc.avatarId}/simulator`
  const cat = (await json(base + '?locale=chs')).data

  /* 武器简介 = 模板 + 数值表：`$[0]` 是随精炼变的数值位，affixVals[i] 给它在精 1..5 的取值。
     必须留下占位符 —— 游戏里那几个数是高亮的，前端得知道哪几个字是数值。 */
  ok(cat.weapons.every((w: any) => typeof w.affixText === 'string' && Array.isArray(w.affixVals)),
    '每把武器都带简介模板与数值表')
  ok(cat.weapons.every((w: any) => !/[<>]/.test(w.affixText)),
    '简介模板里没有残留的 HTML 标记（miao 原文带 <nobr>）')
  {
    /* 占位符个数 == 数值表行数，且每行都满 5 档；否则前端渲染会缺字或直接空白 */
    const bad = cat.weapons.filter((w: any) => {
      const n = [...String(w.affixText).matchAll(/\$\[(\d+)\]/g)].length
      return n !== (w.affixVals || []).length || (w.affixVals || []).some((v: any) => v.length !== 5)
    })
    eq(bad.map((w: any) => w.name), [], '占位符与数值表一一对应、每档 5 个值')
  }
  /* ⚠️ 只断言 4★ 以上：1★/2★ 那批（无锋剑之类）本来就没有精炼效果，空模板是对的 */
  ok(cat.weapons.filter((w: any) => w.star >= 4).every((w: any) => w.affixText.length > 0 && w.affixVals.length > 0),
    '4★ 以上武器的简介非空')

  /* 主/副属性：按等级档位各给一份，否则「选 Lv.1 却显示 90 级的数值」。
     档位就取 main.values 的键 —— 前端下拉也是照它生成的，两边天然一致。
     ⚠️ 1★/2★ 满级只到 70，所以只有 1/20/40/60 四档（前端不能写死六档，否则能选到 Lv.90）。 */
  const LV = ['1', '20', '40', '60', '70', '80', '90']
  ok(cat.weapons.filter((w: any) => w.star >= 3).every((w: any) => LV.every(lv => w.main?.values?.[lv])),
    '3★ 以上武器带 7 个等级档位的主属性')
  /* 1★/2★ 满级 70 → 档位到 70 为止；70 这一档不能省，否则这类武器只能显示成 60 级 */
  ok(cat.weapons.filter((w: any) => w.star <= 2).every((w: any) =>
    ['1', '20', '40', '60', '70'].every(lv => w.main?.values?.[lv]) && !w.main.values['80'] && !w.main.values['90']),
  '1★/2★ 档位到 70 为止（没有 80/90）')
  ok(cat.weapons.every((w: any) => LV.every(lv => !w.main.values[lv] || !/\./.test(w.main.values[lv]))),
    '主属性是整数（游戏里武器面板没有小数点）')
  /* 3★ 以上都有副属性；1★/2★ 那批没有，sub 是 null */
  ok(cat.weapons.filter((w: any) => w.star >= 3).every((w: any) => w.sub && LV.every(lv => w.sub.values[lv])),
    '3★ 以上武器都带副属性（各档位齐全）')
  ok(cat.weapons.filter((w: any) => w.star <= 2).every((w: any) => w.sub === null),
    '1★/2★ 没有副属性（sub 是 null）')
  ok(cat.weapons.every((w: any) => !w.sub || /[%\d]/.test(w.sub.values['90'])), '副属性带单位或数值')
  ok(cat.weapons.every((w: any) => w.star >= 1), '每把武器都有星级（下拉要标 3★/4★/5★）')
  /* 下拉框不能有「看不出差别」的重复项：上游给「一心传」名刀留了 11419/11420/11421
     三个剧情阶段的 id，除 id 外全同。夹具里只有弓 / 大剑 / 法器三个角色，而目录按武器
     类型过滤，所以直接问单手剑那份目录；再顺手钉住接口给出的目录也没重复。 */
  {
    const yi = simCatalog('sword').weapons.filter(w => w.name.includes('一心传'))
    eq(yi.map(w => Number(w.itemId)), [11419], '剧情刀的三个 id 在目录里只留一条')
    eq(cat.weapons.length, new Set(cat.weapons.map((w: any) => JSON.stringify({ ...w, itemId: 0 }))).size,
      '接口返回的目录里没有「除 itemId 外完全相同」的两把武器')
  }
  {
    /* 阿莫斯之弓是迪卢克拿不了的（弓 vs 双手剑）—— 拿目录里真有的那把验数值 */
    const w = cat.weapons.find((x: any) => x.star === 5)
    const atks = LV.map(lv => Number(String(w.main.values[lv]).replace(/,/g, '')))
    ok(atks.every((v: number, i: number) => i === 0 || v > atks[i - 1]), '主属性随等级递增')
    ok(w.sub.values['90'] !== w.sub.values['1'], '副属性随等级递增（90 档 ≠ 1 档）')
  }

  ok(cat.sets.every((s: any) => Array.isArray(s.positions) && s.positions.length > 0),
    '每个套装都带「有哪些部位」')
  ok(cat.sets.every((s: any) => s.positions.every((p: number) => p >= 1 && p <= 5)),
    '部位序号都在 1..5')

  /* 关键不变量：目录里每个 (套装, 部位) 组合都必须真能换到部件 —— 取不到就是「能选但换不了」 */
  const bad = cat.sets.filter((s: any) => s.positions.some((p: number) => !ArtifactSet.get(s.key)?.getArtiName(p)))
  eq(bad.map((s: any) => s.key), [], '每个(套装,部位)组合都能取到部件名')
  ok(cat.sets.some((s: any) => s.positions.length < 5), '目录里确实有「只有部分部位」的套装（祭X之人）')

  /* 套装最高星级：上游 miao 的数据里没有这个字段，是我们手写的一张表（repository/dbo/artifact.ts）。
     它决定下拉里标 5★/4★/3★，也决定等级上限（4★ 满级 +16、3★ +12）。 */
  ok(cat.sets.every((s: any) => s.star >= 3 && s.star <= 5), '每个套装都带最高星级（3~5）')
  {
    const starOf = (name: string): number => cat.sets.find((s: any) => s.key === name)?.star
    eq(starOf('冰风迷途的勇士'), 5, '冰风迷途的勇士是 5★ 套')
    eq(starOf('行者之心'), 4, '行者之心最高 4★（没有五星版本）')
    eq(starOf('冒险家'), 3, '冒险家最高 3★')
  }

  /* 真换一套 + 改一条副词条：卡上的套装名和数值都得跟着草稿走 */
  const flower = diluc.artifacts.find((a: any) => a.pos === 1)
  const target = cat.sets.find((s: any) => s.positions.includes(1) && s.key !== flower.setNameZh)
  const post = async (body: unknown): Promise<any> => readJson(await fetch(app.url + base + '?locale=chs', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  }))
  const r = await post({
    weapon: null,
    artifacts: [{ set: target.key, pos: 1, star: 5, level: 21, mainKey: 'hpPlus', subs: [{ key: 'atk', value: 4.5 }] }]
  })
  const got = r.data.avatar.artifacts.find((a: any) => a.pos === 1)
  eq(got.setName, target.name, `换套装生效（${flower.setNameZh} → ${got.setName}）`)
  eq(got.subs.map((s: any) => s.key), ['atk'], '副词条是草稿里那条（不是原件剩下的）')
  eq(got.subs[0].value, '4.5%', '改副词条数值 4.5 生效（没被整件跳过）')

  /* 星级：4★ 满级 +16（levelRaw 17）、5★ +20（21）。档位表只此一份，由目录下发 */
  eq(cat.starLevels, [
    { star: 5, maxLevel: 21 }, { star: 4, maxLevel: 17 }, { star: 3, maxLevel: 13 },
    { star: 2, maxLevel: 9 }, { star: 1, maxLevel: 5 }
  ], '星级 → 满级档位')

  /* 4★ 硬填 +20：后端必须夹到 +16，否则主词条按 5★ 的档位算，凭空多一截 */
  const num = (text: string): number => Number(String(text).replace(/[%,]/g, ''))
  const four = (await post({
    weapon: null,
    artifacts: [{ set: target.key, pos: 1, star: 4, level: 21, mainKey: 'hpPlus', subs: [] }]
  })).data.avatar.artifacts.find((a: any) => a.pos === 1)
  const five = (await post({
    weapon: null,
    artifacts: [{ set: target.key, pos: 1, star: 5, level: 21, mainKey: 'hpPlus', subs: [] }]
  })).data.avatar.artifacts.find((a: any) => a.pos === 1)
  eq(four.level, 16, '4★ 传 levelRaw 21 被夹到 +16')
  eq(five.level, 20, '5★ 传 21 就是 +20')
  ok(num(four.main.value) < num(five.main.value),
    `4★ +16 的主词条比 5★ +20 低（${four.main.value} < ${five.main.value}）`)
}

/* ---------------- 14. YSIN 分数摘要（首页卡片用） ---------------- */
/*
 * 首页切到「YSIN 评分」时，每张卡只画两个数（左下词条分、右下数据分）。
 * 走角色那条接口要发几十次请求，所以账号级一次给齐 —— 这里钉住两件事：
 *   ① 形状：每个角色一行，没流派的两个分数是 null（前端画破折号）；
 *   ② 口径：摘要的数与明细页那条接口给的**第一个流派**逐字相同（两处不能各说各话）。
 */
console.log('\n=== 14. YSIN 分数摘要 ===')
{
  const r = await json(`/api/accounts/${UID}/ysin`)
  eq(r.ok, true, '账号级 YSIN 摘要返回 ok')
  const scores = r.data.scores as Array<{ avatarId: number, subScore: number | null, gearScore: number | null }>
  ok(Array.isArray(scores), 'data.scores 是数组')
  eq(scores.length, chsView.avatars.length, '每个角色一行（与账号视图里的角色数一致）')

  /* 没有适用流派的角色也在列表里，两个分数都是 null */
  const none = scores.find(s => s.avatarId === 10000043)
  ok(!!none, '没有流派的角色也在列表里')
  eq([none?.subScore, none?.gearScore], [null, null], '没有适用流派 → 两个分数都是 null')

  /* 有流派的角色：两个分数都得是数 */
  const dilucId = chsView.avatars.find((a: any) => a.nameZh === '迪卢克')!.avatarId
  const hit = scores.find(s => s.avatarId === dilucId)
  ok(typeof hit?.subScore === 'number' && typeof hit?.gearScore === 'number',
    '有流派的角色给出两个分数', JSON.stringify(hit))

  /* 与明细页那条接口对拍：两边都取第一个流派，数必须逐字相同 */
  const detail = (await json(`/api/accounts/${UID}/characters/${dilucId}/ysin?locale=chs`)).data
  ok(!!detail?.schools?.length, '明细页的 YSIN 板块有流派')
  eq(hit?.subScore, detail.schools[0].subScore, '摘要的词条分 = 明细页第一个流派的词条分')
  eq(hit?.gearScore, detail.schools[0].gearScore, '摘要的数据分 = 明细页第一个流派的数据分')

  /* 库里没有的 uid → 404 no_data */
  const r404 = await get('/api/accounts/999999999/ysin')
  eq(r404.status, 404, '库里没有的 uid → 404')
  eq((await readJson(r404)).error.code, 'no_data', '错误码 no_data')
}

/* ---------------- 15. YSIN 总开关 ---------------- */
/*
 * 开关只管「前端默认画不画、调不调」：关掉时 /api/meta 明说 ysinEnabled=false，
 * 但两条 YSIN 接口照常挂着、直接访问照样返回数据。
 * 这个实例照样把夹具种进库 —— 否则接口会因为「库里没数据」返回 404，分不清是哪头出问题。
 */
console.log('\n=== 15. YSIN 总开关 ===')
{
  const off = await startServer({ port: 0, dbFile: ':memory:', ysinEnabled: false })
  try {
    repo.saveFetch(off.db, { ...summary, stamp: '2026-09-13T00:00:00.000Z' })
    const offGet = (p: string): Promise<Response> => fetch(off.url + p)

    const meta = await readJson(await offGet('/api/meta'))
    eq(meta.data.ysinEnabled, false, '关掉后 /api/meta 的 ysinEnabled=false')
    eq(meta.data.ui.panelSection, '面板属性', '关掉 YSIN 不影响界面文案表')

    const acctRes = await offGet(`/api/accounts/${UID}/ysin`)
    const acct = await readJson(acctRes)
    eq(acctRes.status, 200, '关掉后账号级 YSIN 接口照常 200')
    eq(acct.ok, true, '关掉后账号级 YSIN 接口照常返回数据')

    const avatarId = chsView.avatars[0].avatarId
    const detailRes = await offGet(`/api/accounts/${UID}/characters/${avatarId}/ysin?locale=chs`)
    const detail = await readJson(detailRes)
    eq(detailRes.status, 200, '关掉后明细页 YSIN 接口照常 200')
    eq(detail.ok, true, '关掉后明细页 YSIN 接口照常返回数据')

    /* 别的功能照常 */
    const view = await offGet(`/api/accounts/${UID}?locale=chs`)
    eq(view.status, 200, '关掉 YSIN 后账号视图照样能读')
  } finally {
    off.server.close()
  }
}

/* ---------------- 16. 删除 7 天前的评分数据 ---------------- */
/*
 * 夹具整体是 2026-09-13 种的，天然全是过期数据；把其中一个角色改成「刚抓的」，
 * 就能同时验「只删过期的」和「服务端自己再筛一遍，前端点名也不越线」。
 */
console.log('\n=== 16. 删除过期的角色评分数据 ===')
{
  const view = (await json(`/api/accounts/${UID}?locale=chs`)).data
  const fresh = view.avatars[0].avatarId
  const stale = view.avatars[1].avatarId
  app.db.update(characterT).set({ fetchedAt: new Date().toISOString() })
    .where(and(sqlEq(characterT.uid, UID), sqlEq(characterT.avatarId, fresh))).run()

  const marked = (await json(`/api/accounts/${UID}?locale=chs`)).data
  eq(marked.avatars.find((a: any) => a.avatarId === fresh).deletable, false, '刚抓的角色不可删')
  eq(marked.avatars.find((a: any) => a.avatarId === stale).deletable, true, '7 天前的角色可删')

  const post = (p: string, body: unknown): Promise<Response> => fetch(app.url + p, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  })
  const delRes = await post(`/api/accounts/${UID}/characters/delete`, { avatarIds: [fresh, stale] })
  eq(delRes.status, 200, '删除接口返回 200')
  const del = await readJson(delRes)
  eq(del.data.deleted, [stale], '只删掉过期的那个')
  eq(del.data.skipped, [fresh], '新鲜的角色被跳过')

  const after = (await json(`/api/accounts/${UID}?locale=chs`)).data
  ok(after.avatars.some((a: any) => a.avatarId === fresh), '新鲜角色还在')
  ok(!after.avatars.some((a: any) => a.avatarId === stale), '过期角色已经不在')

  const again = await readJson(await post(`/api/accounts/${UID}/characters/delete`, { avatarIds: [stale] }))
  eq(again.data.deleted, [], '再删一次不会重复删')

  const bad1 = await post(`/api/accounts/${UID}/characters/delete`, { avatarIds: [] })
  eq(bad1.status, 400, '空名单 → 400')
  eq((await readJson(bad1)).error.code, 'bad_body', '错误码 bad_body')
  const bad2 = await post(`/api/accounts/${UID}/characters/delete`, { avatarIds: ['x'] })
  eq(bad2.status, 400, '名单里混字符串 → 400')

  const missing = await post('/api/accounts/999999999/characters/delete', { avatarIds: [fresh] })
  eq(missing.status, 404, '库里没有的 uid → 404')
  eq((await readJson(missing)).error.code, 'no_data', '错误码 no_data')
}

/* ---------------- 收尾 ---------------- */

app.server.close()

console.log(`\n结果：通过 ${passed} 项，失败 ${failed} 项`)
process.exit(failed > 0 ? 1 : 0)
