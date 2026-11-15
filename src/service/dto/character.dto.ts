/*
 * 角色域的传输对象（DTO）—— 给前端的角色整卡形状，纯类型、零逻辑。
 *
 * 与 repository/dbo/（数据库对象）对照：dbo 是库里/内存里的原文（数字 id、enka prop、无语言），
 * 这里是组装器（assembler/）翻译 + miao 算分后的结果（已本地化、已格式化）。
 *
 * 这里不 import 任何实现，只有类型；`MarkedArtifact` 借自 artifact.service.ts 的显示口径叶子。
 */
import type { MarkedArtifact } from '../artifact.service.ts'

/** 面板属性表的一行 */
export interface AttrRow {
  key: string
  /** 图标 key：dmg 行换成具体元素（pyro/dendro…），拿不到元素时留 'dmg'（CSS 里不画） */
  iconKey: string
  label: string
  value: string
  base: string
  baseZero: boolean
  plus: string
  weight: number
}

/** 配装适配的一条权重改动：武器或套装把某个属性权重从多少改到多少 */
export interface AdaptItem {
  kind: 'weapon' | 'set'
  attr: string
  /** 属性名已按当前语言给好，前端不用再查表 */
  label: string
  from: number
  to: number
  delta: number
}

/** 内核的整包评分结果（`ArtisMark.getMarkDetail(profile, true)`）；形状按我们真正读的字段声明 */
export interface MarkDetail {
  mark?: string
  _mark?: number
  markClass?: string
  classTitle?: string
  isDefaultWeight?: boolean
  isCustomWeight?: boolean
  charWeight?: Record<string, number>
  sets?: Record<string, number>
  artis?: Record<number, MarkedArtifact>
}

/** 角色整卡视图 —— shapeCharacter 的产物，给前端 */
export interface CharacterDto {
  uid: number | null
  avatarId: number
  fetchedAt: string | null
  /** 这份评分数据是不是 7 天前的。前端据此画 ×，后端删除时也只认它 */
  deletable: boolean
  name: string
  nameZh: string
  star: number
  level: number | null
  cons: number
  fetter: number | null
  elem: string
  elemText: string
  elemBg: string
  rarityBg: string
  elemIcon: string
  /**
   * 明细页立绘（上游 1400px 原图）。上游没给立绘的角色（奇偶·男/女）不输出这个字段 ——
   * 前端 setBg 拿到空值就不铺图，会露出元素底色，不要拼必然 404 的路径。
   */
  splash?: string
  imgs: Record<string, string>
  talent: Record<string, { level: number; original: number; plus: boolean; crown: boolean }>
  weapon: {
    state: 'none' | 'unknown' | 'ok'
    itemId: number
    name: string
    nameZh: string
    sName: string
    level: number | null
    affix: number | null
    promote: number | null
    star: number
    /** 明细页 100px 武器卡用的上游原图 */
    icon: string | null
    /** 首页卡片 / 模拟器 40px 小格用的 96px 预处理件 */
    thumb: string | null
    attrs: Array<{ key: string; label: string; value: string }>
    desc: string
  }
  score: {
    mark: string | undefined
    markValue: number | undefined
    markClass: string
    /** miao 给的规则标题（「角色名-规则名」，中文原文；诊断/对拍用） */
    classTitle: string
    /** 同一件事的**当前语言**版本（「Furina-General」）：页面显示这个，别直接显示 classTitle */
    rubricLabel: string
    isDefaultWeight: boolean
    isCustomWeight: boolean
    /** 有效词条数：右侧各副词条 eff（左边数值）之和，只加金色 great + 白色 useful */
    effValid: number
    /** 无效词条数：右侧各副词条 eff 之和，只加灰色 nouse（权重=0），表示浪费掉的有效率 */
    effInvalid: number
  }
  charWeight: Record<string, number>
  /** 配装带来的权重微调；为空时前端整块不画 */
  adaptations: AdaptItem[]
  sets: Array<{ name: string; nameZh: string; setId: number | null; count: number; icon: string | null }>
  panel: Array<{ key: string; label: string; value: number; text: string; kind: string; weight: number }>
  attrTable: AttrRow[]
  allAttr: Array<Record<string, unknown>>
  consList: boolean[]
  artifacts: Array<ReturnType<typeof import('../artifact.service.ts').artifactOf>>
}
