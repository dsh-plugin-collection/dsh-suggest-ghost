/**
 * dsh-suggest-ghost 领域类型：会话日志事件、投影与类型级模块扩展。
 * 事件/投影键通过 module augmentation 并入 DSH 官方类型图。
 * @module dsh-suggest-ghost/domain
 */

import type {} from '@deepseek-ai/dsh-session';
import type {} from '@deepseek-ai/dsh-session-projection/types';

/**
 * `suggest-ghost/suggested` 事件的载荷——一条可用的下一条建议（whole-value）。
 *
 * 帧语义（#39 的第一块地基，与客户端判定链同源）：
 *  - `frame` 是**同一个 `(会话, turn)` 桶内单调递增**的帧号，从 1 起。
 *    ⚠️ 这里曾经是「单次生成内」——**那句已经被 #127 推翻**，因为客户端的帧台账
 *    分桶键就是 `(会话, turn)`（`src/client/accept-guard.ts` 的 `frameBucketKey`），
 *    而「一次生成」在加入重生成（regen）之后**不再是桶**：同一个回合会产出第二条
 *    建议。若 regen 沿用 `frame: 1`，台账判成 `same`——此刻放行，但 ① 与对账重放
 *    同形、观测不可区分（`frameRuns` 答不出「这条是重出还是重放」），② 一旦 #108 的
 *    流式终帧把 `frame > 1` 写进 `_push`，同桶里的 regen 帧就判成 `older` ⇒ 整条静默
 *    丢弃。所以宿主现在**在桶内递增**：回合首帧仍是 1，每次 regen 取「同 turn 那条
 *    已有建议的 `frame + 1`」（不新建表，直接读 `suggestionBySession` 里那份）。
 *    把它写成字段而不是让客户端猜，是为了让「多帧化」这件后续改动只碰宿主一侧。
 *  - `final` 标记终帧：只有终帧上的文本才是可采纳的完整内容。
 *  - 两个字段**允许缺省**（`version` 仍是 1，不做破坏性升版）：缺省时客户端
 *    按 `frame=0 / final=true` 兜底，等于沿用旧行为。因此任何「重建载荷」的
 *    地方（重启对账、投影 fold）都必须把它们**原样带上**，凭空丢掉会让同一
 *    条建议在重启后看起来像旧载荷。
 */
export interface SuggestGhostSuggested {
  /** 载荷结构版本。 */
  readonly version: 1;
  /** 建议对应的已完成回合号（turn/end 的 turn）。 */
  readonly turn: number;
  /** 转录中最新一条消息的事件 seq（用于归因）。 */
  readonly baseSeq: number;
  /** 建议文本（已脱敏、净化、单行、截断）。 */
  readonly text: string;
  /** 是否因 maxSuggestionChars 被截断。 */
  readonly truncated: boolean;
  /** 采纳快捷键（默认 "Tab"）。 */
  readonly acceptKey: string;
  /**
   * 同 `(会话, turn)` 桶内单调递增的帧号（>=1；语义与推翻记录见本类型头部的「帧语义」）。
   * 缺省 = 旧载荷，客户端按 0 兜底。
   */
  readonly frame?: number;
  /** 是否终帧（终帧才可采纳）；缺省 = 旧载荷，客户端按 true 兜底。 */
  readonly final?: boolean;
}

/** `suggest-ghost/request` 事件的载荷——辅助 LLM 调用前的记录（模型可见 ⟺ 日志可重建）。 */
export interface SuggestGhostRequested {
  readonly version: 1;
  readonly turn: number;
  readonly sourceMessageSeqs: readonly number[];
  readonly provider: string;
  readonly model: string;
  readonly maxTokens: number;
}

/** 跨会话热度索引里的一条：去重后的用户消息 + 出现频次。 */
export interface SuggestGhostHotEntry {
  /** 用户消息原文（去空白、去相邻重复后的净文本）。 */
  readonly text: string;
  /** 跨会话累计出现频次。 */
  readonly count: number;
  /** 用户固定（管理面板置顶，不参与任何淘汰）；仅 true 时携带。 */
  readonly pinned?: boolean;
}

/**
 * 热度管理单条操作（client 管理面板经 settings `_ops` 通道送达 host）。
 * 除 `regen` 外所有操作幂等：重复执行无副作用（host 消费后立即清空 `_ops`，rev 仅用于
 * client 侧递增标识，host 不依赖它去重）。`pull` 不是热度变更：client 切换
 * 会话时请求 host 立即推送该会话的历史环（历史环只在事件到达时播种，
 * pull 关闭「切会话后无历史」的窗口）。
 *
 * ⚠️ **这个联合体早就不只是「热度」操作了**（`pull` / `complete` / `regen` 都不是热度变更，
 * 现在又多了 `forget` / `restore`）：名字停在历史上，实际语义是「client 经 `_ops` 发给 host
 * 的一条管理动作」。改名会连带动 schema 推导、消费方断言与本文件的类型名，属另一件事，
 * 本单不顺手改——只在这里说清，免得后来者按名字推断它只该装热度操作。
 *
 * ⚠️ **`regen` 打破上面那句「幂等」**：它的每一次执行都是一次真实的模型调用。
 * 挡着它的不是操作自身的幂等性，而是两道外部闸——宿主的载荷字节判重
 * （`_ops` 同一份字节只消费一次，`src/index.ts` 的 `lastOpsPayload`）与
 * **配额**（`sessionId + turn` 有界，见 `src/regen.ts` 的 `decideRegen`）。
 * 已知的漏网：被消费但没清干净的 `_ops` 会在宿主重启时再补消费一次（#22/#23 的现实），
 * 而配额表是内存态 ⇒ 代价是**每次重启至多多一次调用**，量级有界、写进 PR 的遗留风险。
 *
 * `regen` 的载荷**刻意不带被拒正文**：`_ops` 会落进 profile 文档，而「消费后清空」在
 * 事件回调里历史上 373 次里 372 次被 `HMR transactions cannot be nested` 拒 ⇒ 载荷长期
 * 留盘。把模型产出抄进这条通道等于新增一类长期留盘的生成内容。宿主内存里已有本会话那条
 * 建议（`suggestionBySession`，有界 16 会话）⇒ `shownHash`（正文的 32 位摘要）对齐就够；
 * 对不上走「无负向约束的盲重出」并留痕 `regen-no-basis`，**不静默 return**。
 * `basisRev` 是客户端此刻看到的 `_push.rev`，只用于归因（判据不读它——宿主重启后两侧
 * 计数器不可比），`shownHash` 才是对齐用的锚点。
 */
// ⚠️ 联合体里**不许插注释行**：`scripts/ops-schema-coverage-smoke.mjs` 逐行吃 `|` 开头
// 的成员、遇到第一个非 `|` 行即判联合体结束（本仓「两份真相互不约束」的老形状靠它钉住，
// #17）。实测踩过：在 `complete` 与 `regen` 之间插三行注释，schema 侧认得 `regen`、
// 而解析器把成员集合截断在 `complete`，断言报「schema 放行 [...] ≠ HotnessOp 声明 [...]」。
export type HotnessOp =
  | { readonly op: 'delete'; readonly text: string }
  | { readonly op: 'pin'; readonly text: string; readonly pinned: boolean }
  | { readonly op: 'add'; readonly text: string; readonly pinned?: boolean }
  | { readonly op: 'clear' }
  | { readonly op: 'pull'; readonly sessionId: string }
  | { readonly op: 'complete'; readonly sessionId: string; readonly draft: string; readonly explicit?: boolean }
  | { readonly op: 'regen'; readonly sessionId: string; readonly basisRev: number; readonly shownHash: number }
  | { readonly op: 'forget'; readonly text: string }
  | { readonly op: 'restore'; readonly text: string }
  | { readonly op: 'locate'; readonly sessionId: string };

/**
 * `suggest-ghost/hot-index` 事件的载荷——跨会话历史热度快照。
 * host 在当前会话某回合结束时 append，携带除本会话外的 top-K 高频用户消息，
 * client 端用于历史前缀补全（代替逐会话枚举）。whole-value，last-wins。
 */
export interface SuggestGhostHotIndex {
  readonly version: 1;
  /** 快照对应的已完成回合号（归因/过期判断）。 */
  readonly turn: number;
  /** 热度覆盖的会话总数（含本会话，用于说明数据范围）。 */
  readonly sessionCount: number;
  /** 按热度（频次降序、最近优先）排列的条目。 */
  readonly entries: readonly SuggestGhostHotEntry[];
}

/** `suggestGhost` 会话投影的取值：整条建议或 null（无建议）。 */
export interface SuggestGhostProjection {
  /** 最新一条 LLM 下一条建议；尚未生成时为 null。 */
  readonly suggestion: SuggestGhostSuggested | null;
  /** 跨会话历史热度快照；未启用或尚无数据时为 null。 */
  readonly hot: readonly SuggestGhostHotEntry[] | null;
}

/** 会话日志事件名。 */
export const SUGGEST_EVENT = 'suggest-ghost/suggested' as const;
export const REQUEST_EVENT = 'suggest-ghost/request' as const;
export const HOT_INDEX_EVENT = 'suggest-ghost/hot-index' as const;

/** 投影单元名（client 通过 useProjection / faceOf 读取）。 */
export const PROJECTION_KEY = 'suggestGhost' as const;

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /** 只写日志的派发前记录：一次 suggest-ghost 模型请求。 */
    'suggest-ghost/request': SuggestGhostRequested;
    /**
     * 只写日志的成功建议：`suggestGhost` 投影 fold 的 whole-value 来源。
     * 每个事件携带完整的变更后建议，fold 为 last-wins。
     */
    'suggest-ghost/suggested': SuggestGhostSuggested;
    /**
     * 跨会话历史热度快照（host 回合结束时写入）。client 历史前缀补全的
     * 数据源，代替逐会话枚举；last-wins。
     */
    'suggest-ghost/hot-index': SuggestGhostHotIndex;
  }
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /**
     * 会话的幽灵输入数据：最新 `suggest-ghost/suggested` 的下一条建议 +
     * 跨会话历史热度快照。client 幽灵文本读取它；过期建议按 `turn` 匹配。
     */
    suggestGhost: SuggestGhostProjection;
  }
}
