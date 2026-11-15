# miao 内核同步报告

- 同步时间：2026-11-15 21:43:51
- 上游来源：`E:/Workspace-Private/workspace-javascript/miao-plugin`（miao-plugin v2.3.3）
- 搬运文件：664 个 / 4215.5 KB
- 处置方式：**原样搬运 654 个**　|　定点改写 10 个　|　本地生成 0 个
- 增量基准：最后一个动过 `vendor/miao` 的 git 提交
- 相对上一版（提交 `8c01436`）：新增 7 个　|　移除 0 个　|　内容变化 14 个　|　未动 643 个

搬运范围：components（6）、models（25）、resources（632）、tools（1）

---

## 一、同步了哪些数据

**结论先行：664 个文件里 654 个是逐字节原样搬运的，一行没改。**
被改写的只有 10 个「和云崽机器人运行时绑定」的代码文件（第三节），
另有 0 个文件是本项目手写的（第四节）。

### 1.1 清单（按类别）

| 类别 | 数量 | 内容 |
|---|---|---|
| miao 入口与组件 | 6 | `#miao` 入口、`Data`（路径与 JSON 读取）、`Meta`（元数据注册）、`Format`（数值格式化）、`MiaoError`、`common/Elem`（元素表） |
| 评分算法 | 5 | `Artis` / `ArtisAttr` / `ArtisMark` / `ArtisMarkCfg` / `ArtisSet` —— 评分内核本体 |
| 面板属性计算 | 2 | `Attr`（面板计算）＋ `AttrData`（属性基准表）—— 角色评分规则要读 `profile.attr` |
| 伤害计算引擎 | 6 | `DmgCalc`（各区乘算的伤害公式）＋ `DmgAttr`（属性计算与 buff 施加）＋ `DmgBuffs`（武器/圣遗物/角色 buff 汇总）＋ `DmgMastery`（元素反应系数）＋ `DmgCalcMeta`（等级与反应基础表）＋ `AttrItem` |
| 伤害计算编排 | 1 | `ProfileDmg` —— 加载角色 `calc.js`、组装属性与 buff、逐条算伤害的入口（只取它的 `calcData`，云崽那套模板渲染不要） |
| 角色元数据 | 4 | `CharCfg`（读角色评分规则）、`CharId`、`CharMeta`、`CharTalent` |
| 领域模型 | 7 | `Base`、`Character`、`Weapon`、`Artifact`、`ArtifactSet`、`Material` ＋ `models/index.js` 入口 |
| 路径工具 | 1 | `path.js` —— `#miao.path` 别名的目标 |
| 角色数据 | 349 | 每个角色一个目录：`data.json`（等级/突破/天赋等基础数据）＋ `artis.js`（该角色的评分规则）＋ `calc.js`（该角色的伤害计算脚本，旅行者按元素分开放 `旅行者/<元素>/`）；另有 4 个索引文件（`index` / `alias` / `extra` / `data.json`） |
| 武器数据 | 273 | 每把武器一个目录的详情 `data.json`（按单手剑/弓/法器/双手剑/长柄武器 5 类分目录）＋ 每类的 `calc.js`（武器特效数值换算）＋ 4 个索引文件 |
| 圣遗物数据 | 6 | 部位与套装数据、副词条基准、评分权重表（`artis-mark.js`） |
| 素材数据 | 4 | 突破素材（`CharMeta` 引用了 `Material` 模型）、素材缩写、每日材料 |

### 1.2 资源数据的构成

- **角色数据 349 个** = 129 个角色的 `data.json`（等级 / 突破 / 天赋等基础数据）＋ 77 个角色的 `artis.js`（该角色专属的评分规则，并非每个角色都有）＋ 131 个角色的 `calc.js`（该角色专属的伤害计算脚本，并非每个角色都有；旅行者按元素分 7 份）＋ 4 个索引文件（`index` / `alias` / `extra` / `data.json`）
- **武器数据 273 个** = 259 把武器的详情 `data.json`（单手剑 60、法器 57、弓 52、双手剑 47、长柄武器 43）＋ 5 类各 1 个 `calc.js`（武器特效数值换算）与 1 个类型级 `data.json` ＋ 4 个索引文件（`index` / `alias` / `desc` / `extra`）
- **圣遗物数据 6 个** = 部位与套装数据（`data.json`）、副词条基准（`calc.js`）、评分权重表（`artis-mark.js`）、别名、`extra`、`index`
- **素材数据 4 个** = 突破素材（角色元数据引用了 `Material` 模型）、素材缩写（`abbr.js`）、每日材料（`daily.js`）、`index`

只搬原神（`meta-gs`）。星穹铁道（`meta-sr`）不搬；图片资源（`icon` / `gacha` / `awaken.webp`，约 21 MB）也不搬 ——
评分是纯计算，用不到图。

### 1.3 生成物

上游没有这 0 个文件，是同步脚本写的；另有一份来源记录 `VENDOR.md` 一并写出（不计入「生成文件」数）。

| 文件 | 说明 |
|---|---|
| `VENDOR.md` | 来源记录：上游路径 / 版本 / 同步时间 / 文件数 / 别名映射 |

---

## 二、相对上一版差在哪

基准是提交 `8c01436`（2026-11-03 12:19:03 +0800）—— 也就是上一版同步的产物。

差异由 git 给出：`git diff` 负责已跟踪文件的变化，`git status` 补上未跟踪的新文件
（同步新搬进来的目录在 `git diff` 里是看不见的）。`VENDOR.md` 每次重写，一律排除。

- 新增 **7** 个　- 移除 **0** 个　- 内容变化 **14** 个　- 未动 **643** 个

### 新增（7 个）

- **角色数据**（5 个）—— 每个角色一个目录：`data.json`（等级/突破/天赋等基础数据）＋ `artis.js`（该角色的评分规则）＋ `calc.js`（该角色的伤害计算脚本，旅行者按元素分开放 `旅行者/<元素>/`）；另有 4 个索引文件（`index` / `alias` / `extra` / `data.json`）
- **武器数据**（2 个）—— 每把武器一个目录的详情 `data.json`（按单手剑/弓/法器/双手剑/长柄武器 5 类分目录）＋ 每类的 `calc.js`（武器特效数值换算）＋ 4 个索引文件

<details><summary>逐个文件（数量多的做省略，完整清单见 git diff）</summary>

- `resources/meta-gs/character/安娜丝塔夏/data.json`
- `resources/meta-gs/character/瓦列里/calc.js`
- `resources/meta-gs/character/米提亚/artis.js`
- `resources/meta-gs/character/米提亚/calc.js`
- `resources/meta-gs/character/达妮卡/data.json`
- `resources/meta-gs/weapon/bow/银昼/data.json`
- `resources/meta-gs/weapon/claymore/春潮/data.json`

</details>

### 移除（0 个）

（无）

### 内容变化（14 个）

- **面板属性计算**（1 个）—— `Attr`（面板计算）＋ `AttrData`（属性基准表）—— 角色评分规则要读 `profile.attr`
- **角色数据**（6 个）—— 每个角色一个目录：`data.json`（等级/突破/天赋等基础数据）＋ `artis.js`（该角色的评分规则）＋ `calc.js`（该角色的伤害计算脚本，旅行者按元素分开放 `旅行者/<元素>/`）；另有 4 个索引文件（`index` / `alias` / `extra` / `data.json`）
- **武器数据**（5 个）—— 每把武器一个目录的详情 `data.json`（按单手剑/弓/法器/双手剑/长柄武器 5 类分目录）＋ 每类的 `calc.js`（武器特效数值换算）＋ 4 个索引文件
- **圣遗物数据**（1 个）—— 部位与套装数据、副词条基准、评分权重表（`artis-mark.js`）
- **素材数据**（1 个）—— 突破素材（`CharMeta` 引用了 `Material` 模型）、素材缩写、每日材料

<details><summary>逐个文件（数量多的做省略，完整清单见 git diff）</summary>

- `models/attr/Attr.js`
- `resources/meta-gs/character/alias.js`
- `resources/meta-gs/character/data.json`
- `resources/meta-gs/character/extra.js`
- `resources/meta-gs/character/奥黛塔/artis.js`
- `resources/meta-gs/character/奥黛塔/calc.js`
- `resources/meta-gs/character/米提亚/data.json`
- `resources/meta-gs/weapon/alias.js`
- `resources/meta-gs/weapon/bow/data.json`
- `resources/meta-gs/weapon/catalyst/calc.js`
- `resources/meta-gs/weapon/claymore/calc.js`
- `resources/meta-gs/weapon/claymore/data.json`
- `resources/meta-gs/artifact/artis-mark.js`
- `resources/meta-gs/material/data.json`

</details>

---

## 三、定点改写：10 个

改写原则：**评分算法与资源数据一律不动**。被处理的只有和「云崽机器人运行时」绑定的部分 ——
云崽注入的全局变量（`redis` / `logger`）、渲染组件、云崽专属模型。
别名 `#miao` / `#miao.models` / `#miao.path` 一概不改写，由 `package.json` 的 `imports`
字段映射到 `vendor/miao` 下的真实文件；所以 import 层面的变化只出现在下面这些入口文件里。

### `components/index.js`

摘掉云崽专属组件（Common / App 渲染）；Cfg / Version 两个替身已整体删除，不再生成也不导出

- import：移除 `./Common.js`、`./Cfg.js`、`./Version.js`、`./App.js`

### `components/Data.js`

getRoot 的 miao 分支改为直接指 miao 根；4 个 redis 缓存方法退化为空实现；logger 改 console

- import：改写 `import { rootPath } from '#miao.path'` → `import { rootPath, miaoPath } from '#miao.path'`

### `models/index.js`

摘掉云崽专属模型（User / MysApi / Player / Avatar / Abyss…）与其导致的顶层副作用

- import：移除 `node:fs`、`./Abyss.js`、`./RoleCombat.js`、`./HardChallenge.js`、`./Player.js`、`./Avatar.js`、`./ProfileDmg.js`、`./ProfileRank.js`、`./User.js`、`./MysApi.js`、`./Button.js`、`#miao.path`

### `tools/path.js`

rootPath 由「miao 的上两级」改为 miao 根（本项目没有云崽宿主）

### `models/character/CharCfg.js`

移除星穹铁道（sr）初始化与分支

### `models/artis/ArtisMarkCfg.js`

def/getCfg 透出 isDefaultWeight（表里没这个角色、走通用兜底）与 isCustomWeight（专属规则默认分支手写了权重）

### `models/Character.js`

本工程评分/面板计算用不到角色立绘，且不用云崽配置替身：
① 删 import 的 CharImg 与 Cfg；② 删整套图片 getter（face/side/gacha/qFace/imgs）及 getCardImg/getImgs 方法；
③ isRelease 删掉恒 falsy 的 notReleasedData 分支（Cfg 在本项目永远回落到 def=''）。
效果：Character.js 不再引用 CharImg / Cfg；Cfg.js / Version.js / CharImg.js 三个替身全部移出同步。

- import：移除 `./character/CharImg.js`；改写 `import { Data, Format, Cfg, Meta } from '#miao'` → `import { Data, Format, Meta } from '#miao'`

### `components/Format.js`

Cfg 已删除：commaGroup 在本项目永远回落到调用点给的 def（3），等价于常量 3，直接写死并去掉 Cfg import

- import：移除 `#miao`

### `models/Base.js`

缓存定时器加 unref（原版 10 分钟 setTimeout 会把一次性脚本拖住）

### `models/ProfileDmg.js`

摘掉云崽专属依赖 Common（组团伤害的 teamCalc 配置项，云崽聊天层才有）；calc_auto 分支随之一并移除

- import：改写 `import { MiaoError, Meta, Common } from '#miao'` → `import { MiaoError, Meta } from '#miao'`

> 这里只讲「改了什么」，不贴 diff。要逐行核对：`git log -p -- vendor/miao/<文件>`。
> 资源数据（632 个）在本节没有任何条目 —— 因为它们一个字都没改。

---

## 四、本地生成：0 个

这两个文件不是上游内容，由同步脚本生成（内容写死在 `tools/sync_miao.py` 里，要改得改脚本）。

---

## 五、没有改动的部分：654 个

除上面「改写的 + 生成的」以外，其余文件全部逐字节复制，同步脚本对它们零编辑：

| 目录 | 总数 | 未改动 | 改过的（见第三节） |
|---|---|---|---|
| `components/` | 6 | 3 | `Data.js`、`Format.js`、`index.js` |
| `models/` | 25 | 19 | `Base.js`、`Character.js`、`ProfileDmg.js`、`artis/ArtisMarkCfg.js`、`character/CharCfg.js`、`index.js` |
| `resources/` | 632 | 632 | —— 全部原样 |
| `tools/` | 1 | 0 | `path.js` |

资源数据是最能说明问题的一块：角色基础数据、角色评分规则、武器数据、圣遗物权重表、素材数据
全部属于「数据」而非「逻辑」，本项目一个字节都不碰。想确认有没有被悄悄改过，
`git log -p -- vendor/miao/resources` 一卷就到底了。

---

## 六、校验

每次同步都跑这四道守卫，任何一道不过就整体报错退出（报告照样生成，下面如实记录本次结果）：

- ✓ 通过 —— 相对 import 全部指向已搬运的文件
- ✓ 通过 —— `#miao*` 别名全部能在 `package.json` 的 `imports` 中解析
- ✓ 通过 —— 无云崽注入的全局变量残留（redis / logger / Bot / segment / Renderer / Yunzai）
- ✓ 通过 —— 无未知外部依赖（只允许 `lodash` 与 Node 内置模块）

## 附：怎么自己核对

搬运落地的每个文件都在 `vendor/miao/` 下、由 git 跟踪，所以核对不需要额外的清单文件：

```bash
git log -p -- vendor/miao                     # 逐行看改了什么
git diff --name-status <基准提交> -- vendor/miao   # 只看增删改的文件名
```

哪个文件属于「原样搬运」还是「定点改写」，第五节的表已经列全。
