/*
 * 全局默认值 —— 换机器、换部署要动的值集中在这儿：语言、库路径、监听地址、上游源、超时、限流。
 *
 * 这里的值一律只是**默认值**：服务启动参数与环境变量优先，覆盖逻辑分别在
 * `server/index.ts`、`gateway/enka/enka.fetch.ts`、`server/rate-limit.ts` 里。
 * 唯一的例外是 YSIN 开关（见文件末尾）——它只认这个值，不提供启动参数覆盖。
 */
import path from 'node:path'

/* ---------------- 语言 ---------------- */

/** 默认语言：简体中文。与 miao 自带的中文名口径一致，也是 vendor/i18n 里的主语言。 */
export const DEFAULT_LOCALE = 'chs'

/* ---------------- 存储 ---------------- */

/** 没传 `--db` 时用哪个库文件。相对当前工作目录；父目录不存在时 `openDb` 会自己建。 */
export const DEFAULT_DB_FILE = path.join('data', 'gs.db')

/* ---------------- HTTP 服务 ---------------- */

/** 没传 `--port` / `PORT` 时的监听端口。 */
export const DEFAULT_PORT = 8787

/** 服务启动入口的默认监听地址：**对外**（局域网可访问）。本服务没有登录鉴权，
 *  只在可信网络里这么开；要只给本机用就 `--host 127.0.0.1`（即下面的 LOCAL_HOST）。 */
export const DEFAULT_HOST = '0.0.0.0'

/** `startServer()` 的默认监听地址：**回环**。测试/脚本不传 host 时，
 *  不该在不知情的情况下开一个局域网端口。 */
export const LOCAL_HOST = '127.0.0.1'

/* ---------------- 上游数据源 ---------------- */

/** 抓取源。并行打，谁先成功用谁。
 *  microgg：国内镜像，热缓存最快，但会回源、会限流；
 *  enka：官方源，稳定 2~4.5s，并行里的保底一票。 */
export const SOURCES: Array<{ name: string; base: string }> = [
  { name: 'microgg', base: 'https://profile.microgg.cn/api/uid/' },
  { name: 'enka', base: 'https://enka.network/api/uid/' }
]

/** 抓取超时（毫秒）。并行下这是「最坏等多久」—— 谁先回来用谁，慢的没人等。
 *  15s 的依据：microgg 冷回源实测约 11s、enka 抖动上限约 4.5s；留余量让没缓存过的冷号也能赢一次，
 *  不被 8s 一刀切判超时。正常情况 enka 先回（2~4.5s），不会真等到 15s。 */
export const DEFAULT_TIMEOUT_MS = 15000

/** 请求上游时带的 UA：纯标识，别伪装浏览器。发版改版本号时顺手改。 */
export const DEFAULT_UA = 'seiten-suikyou/0.1 (artifact score viewer)'

/** 数据源状态同步间隔（毫秒）：后端周期拉一次 status.enka.network，结果缓存在内存，前端进页面读一次。
 *  5 分钟的依据：status.enka.network 自己约每分钟才更新一次，再密也只是重复旧值；
 *  「一眼看见」的状态不需要秒级精度，5 分钟对主页指示灯完全够用，也更省上游。 */
export const HEALTH_CHECK_INTERVAL_MS = 5 * 60_000

/** 拉取 status.enka.network 的超时（毫秒）：页面挂了就别干等，超时当 unknown。8s 足够——页面本身几 KB 文本。 */
export const HEALTH_FETCH_TIMEOUT_MS = 8000

/* ---------------- 限流 ---------------- */

/** 三档默认额度（每分钟）。可用 `RATE_FETCH` / `RATE_FETCH_ALL` / `RATE_READ` 覆盖，
 *  `--no-rate-limit` 整个关掉。
 *  read 比 fetch 宽十倍：read 只读本地库、代价低，但仍要挡住脚本把 uid 扫一遍；
 *  fetch 会联网打上游，打爆了就是全站 502。 */
export const RATE_DEFAULTS = {
  fetch: { limit: 20, windowMs: 60_000 },
  fetchAll: { limit: 30, windowMs: 60_000 },
  read: { limit: 300, windowMs: 60_000 }
}

/* ---------------- 功能开关 ---------------- */

/** YSIN 独立评分默认开。想关掉就把这个值改成 false，重启服务即可（开关只放这一处）。
 *  关掉后接口返回的元信息里 `ysinEnabled` 是 false，前端首页和明细页默认都不画 YSIN、
 *  也不去调那两条 YSIN 接口；接口本身照常挂着，直接访问照样能拿到分数。 */
export const DEFAULT_YSIN_ENABLED = false
