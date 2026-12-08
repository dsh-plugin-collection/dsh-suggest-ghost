/**
 * 热度表持久化：经宿主 `ctx.storageDomain`（dsh-storage-domain）把 HotnessTable
 * 的跨会话频次落到 storage backend（随宿主 json backend 落在 `~/.dsh/storages/`），
 * 重启后恢复，频次信号（打分公式里的 hotFreq）不再从零累积。
 *
 * 设计（与宿主 `dsh-session-projection-cache` 同一模式）：
 *  - 域声明 `suggest_ghost_hotness`，单表 `entries`，一条记录一个去重文本的频次；
 *  - 写路径 fail-soft：写失败只告警，热表照常工作（损失的是重启后的频次）；
 *  - 写合并在内存标脏（HotnessChangeHook），flush 时机：回合结束 + 卸载兜底，
 *    不逐条 user/message 写盘；恢复合并在 domain open 后一次性完成；
 *  - 恢复条目的 lastSeq 取 -∞（seq 是会话内单调号，跨会话不可比——恢复条目
 *    排到**自己 tier 的**最末，真实再次出现时自然被 live seq 推进并可能升层），
 *    只持久化 count。
 *
 * 装配是可选的：宿主未挂 `storageDomain`（如极简 headless 组合）时回调不触发，
 * 热表行为与纯内存版完全一致（与 settings 注入同一防御模式）。
 * @module dsh-suggest-ghost/hotness-store
 */

import type { Context } from '@deepseek-ai/cordis';
import {
  defineDomain,
  domainTable,
  type Domain,
  type DomainFacility,
  type KvTable,
} from '@deepseek-ai/dsh-storage-domain';
import z from 'zod';
import { traceAt } from './trace.js';
import type { TraceLevel } from './trace.js';
import type { HotnessChangeHook, HotnessOp } from './hotness.js';
import { HotnessTable } from './hotness.js';
import { FORGET_MAX_ENTRIES, ForgetTable } from './forget.js';
import { acquireDomain, type DomainLease } from './hotness-domain-pool.js';

/**
 * 持久层一条记录：一个去重用户文本的累计频次（lastSeq 不持久化，见模块注释）。
 *
 * `text` 是**可选**的：新写侧不再把正文塞进 value（键就是文本，见下面
 * {@link PERSIST_RECORD_WITH_TEXT} 的理由），旧介质带 `text` 照常能读
 * （读侧一律回落 `record.text ?? key`）。**v1 双向兼容，不 bump 版本**：
 * bump 会让旧盘 version-mismatch 直接拒开，等于丢掉用户几个月的热表。
 * `pinned` 仅在 true 时携带（同一类可选字段）。
 */
interface HotEntryRecord {
  text?: string;
  count: number;
  pinned?: boolean;
}

/**
 * 落盘（与 flush 的写次数守卫）的**裁剪门槛**：只有 `count >= 2` 或 `pinned === true`
 * 的记录才进介质。
 *
 * 为什么是 2 而不是 1（实测，不是偏好）：
 *  - 真档案 2000 条 / 705 KB 里 **1796 条是 count=1（90%）**，而 **count=1 的条目
 *    在 top-50 里一条都没有**（top-50 的最低 count 是 5）；把这 1796 条全删掉再取
 *    top-50，与删前**逐条相同**。⇒ 只存 count>=2 后：2000 条 → 204 条 / 88 KB，
 *    一次回合结束的 flush（16 条脏）从 91 ms 降到 14 ms；
 *  - 语义上 count=1 就是「只说过一次、再没重复过」：它排不进任何 top-K，而它的
 *    正文仍然在会话历史里、仍然能被历史前缀补全用到 —— 裁剪掉的只是**频次累加器**
 *    这一份副本，不是「这句话还能不能被补全」。
 *  - **`pinned` 不受门槛约束**：固定是用户显式说「这句我要留着」（管理面板的
 *    pin/手工新增），管理面板读的是它，与它有没有被重复说过无关。被裁掉就等于
 *    吞掉用户的显式操作。
 *
 * ⚠️ 恢复侧**不需要**再过滤：介质里本来就只有这些。但旧介质（升级前写下的）里
 * 仍有 count=1 的存量，那是**读取**兼容问题，不是本常量管的 —— 见模块末尾的遗留说明。
 */
const PERSIST_MIN_COUNT = 2;

/**
 * 写侧是否把正文塞进 value。
 *
 * v1 介质里 key 就是文本，value 里再存一份 `text` ⇒ 真档案实测 **46% 的字节是重复的**。
 * 设为 false 只影响**新写**；读侧回落 `record.text ?? key`，所以旧文件照常能读。
 *
 * ⚠️ **不许 bump 版本**（推翻它的唯一方式就是接受「旧盘拒开 = 丢掉用户热表」）：
 * `dsh-storage-json` 的 `parse` 只比对 `unit.version`，而 zod schema 里 `text` 已改为
 * 可选 ⇒ 带 text 的旧记录与不带 text 的新记录**都**能通过校验，同一个 v1 域装下两代
 * 记录形态。这条由 `scripts/hotness-persist-slim-smoke.mjs` 的两个方向钉住。
 */
const PERSIST_RECORD_WITH_TEXT = false;

/** 恢复时防御性截断：与 recordUserText 的上限一致，异常大记录直接跳过。 */
const RECORD_TEXT_MAX_CHARS = 2000;

/**
 * 热表恢复流程的**正面留痕**通道（#88）。
 *
 * 为什么走 console 而不是 `ctx.logger`：#88 的诊断里，「日志里没有那行 warn」被当成过
 * 证据两次，而两次都错 —— 单一 exporter 会丢 info/debug，而错误消息里含
 * `dsh-suggest-ghost:` 子串会造成假阳性。⇒ **拿"某字符串没出现"当证据是不可靠的**，
 * 所以这里给恢复流程配上必然出现的正向锚点：缺哪一行，就直接看出卡在哪一步。
 * 前缀与 `ops-trace` 一致 ⇒ 现有的 grep 口径不用改。
 *
 * **级别是分开的，不是一律 `info`**（#97）：#98（`a608e4f`「留痕默认静默」）把
 * 「只有告警到达用户侧」确立成设计目标，默认阈值 `warn`（`src/trace.ts:61`）。
 * 按那个定义，`restore FAILED` 与 `domain unavailable` **本身就是告警**（恢复没发生 /
 * 根本没有持久层，用户看到的「共 0 条」就是它们的后果），却和四条状态迁移共用 `info`
 * ⇒ 在把健康进程刷成 0 行的同时，把不健康的那两行也静音了。⇒ 失败类走 `warn`
 * （`traceAt` 对 warn **不读阈值**，必然到达用户侧），状态类保持 `info`
 * （默认静默、`=info` 可见）。**一行都不许变吵**：判据见
 * `scripts/hotness-trace-level-smoke.mjs` 的两个方向。
 */
const hotnessTraceLine = (message: string, level: TraceLevel = 'info'): void => {
  traceAt(level, message);
};

/**
 * **fiber 序号**：每次 `setupHotnessPersistence()` 调用（= 每次 `apply()` 挂载）取一个。
 *
 * 为什么需要：live 日志里 42 行 `apply called` 长得一模一样，而恢复流程的每一行也只写
 * 「domain busy / opened / closed」——**分不清是谁在开、谁在关、谁卡住了**。没有身份就没有
 * 因果：`hotness domain close requested` 到底对应哪一次 `opened`，只能靠猜。这次调查要回答的
 * 正是「持有者到底有没有释放」，所以先把 fiber 身份补上。
 * ⚠️ 计数在**模块顶层**，而 partialReload 会重新求值本模块（实测：每次重载的
 * `artifact mtime=` 都变）⇒ 序号是「每个模块实例内递增」，不是全进程唯一。跨重载配对要靠
 * `mtime` + 序号一起看，别把两段的 `fiber=1` 当成同一个持有者。
 */
let FIBER_SEQ = 0;

/**
 * 域名被前一个句柄占着时 `open()` 会**同步拒绝**（`dsh-storage-domain/lib/index.js:356`
 * 的 `already-open`）。⇒ 被拒是**常态**，不是配置错误 ⇒ 有界重试：等到旧句柄释放。
 *
 * 时序口径已在沙箱重测（2026-10-23，`--watch` + 真改 `lib/index.js` 内容触发 partialReload）：
 * 正常路径上一笔重载的顺序是 `… ready → hotness domain closed → apply called（新 mtime）→
 * opened attempt=1`，也就是**旧 fiber 的 disposer 跑在新 fiber 重试之前**，重载后一次就开上。
 * 旧注释写的「新 fiber 先 apply、旧 fiber 的 dispose 后跑」是更早一次探针的读数，当时
 * `close()` 这侧一个字都不落（本行留痕 `hotness domain closed` 就是补上的那块表），
 * 所以那个先后关系**测不准**，不该继续当依据引用。
 * ⚠️ 这条只证明「无流量的沙箱里 disposer 会跑」，**不**证明 live 进程里那个卡住的持有者
 * 是被同一条路径放开的——live 的 6 次重载 0 次 open 成功，与新加的 `closed` 留痕对一下
 * 才知道差在哪（要么持有者的 disposer 根本没跑，要么它 `await flush()` 挂住了）。
 * 上限见下（不能无限，更不能 tight-loop）。
 */
const HOTNESS_OPEN_RETRY_MS = 150;
const HOTNESS_OPEN_MAX_ATTEMPTS = 40;

/**
 * 「没有持久层会来」的宽限期（#88）。
 *
 * 为什么需要它：`ctx.inject(['storageDomain'])` 在**没挂这个服务的组合**里永远不触发
 * （`payload-split-smoke` 的夹具就是这种，且注释明说「夹具里没有 storageDomain 可恢复热表」）。
 * 若 `pending` 没有出口，那种组合下热度格会被永久扣住 ⇒ 卡片停在空表、盘上那一格再也不更新
 * —— 比原 bug 更糟。⇒ 宽限期内没人来要句柄，就判定 `unavailable`（内存态即权威，格子照常说话）。
 * 用 timer 而不是同步检查：服务可能在插件之后才挂载。
 */
const HOTNESS_RESTORE_GRACE_MS = 5000;

/** 域声明：名字须匹配 UNIT_NAME_RE（小写字母开头的 [a-z0-9_]）。
 * `pinned` 与 `text` 都是可选字段（v1 内演进，**不 bump 版本**——旧介质照常打开）。
 *
 * ⚠️ **`text` 改成 optional 也是同一条纪律的延伸**：新写侧不再带正文（键就是文本，
 * 见 `PERSIST_RECORD_WITH_TEXT`），旧介质带着正文。同一个 v1 schema 必须**双向**
 * 都收：带 text 的旧记录、不带 text 的新记录。若把 `text` 改必填，新介质自己的
 * 下一次启动就会 `invalid-record` 拒开 —— 那比 bump 版本更阴（文件是自己写的）。
 * `count`（正整数）与 `pinned`（可选布尔）的约束**一字未动**。
 *
 * ⚠️ **`ignored` 这张表是本单新增的，而版本号仍是 1**——这不是遗漏，是实测过的结论：
 *  `openSingleUnit` 读盘时按 `descriptor.tables` **逐个查**、查不到就当空表
 *  （`node_modules/@deepseek-ai/dsh-storage-json/lib/index.js` 的 `parse`），
 *  而 `parse` 只比对 `unit.version`。所以「给 v1 加一张表」对旧盘是**无损**的：
 *  旧文件没有这个键 ⇒ 空表 ⇒ 用户看到「没有忽略条目」，正是正确语义。
 *  反过来 bump 到 2 会让旧盘直接 `version-mismatch` 拒开 —— 而那等于**丢掉热表**
 *  （用户几千条频次），是本单绝对不能付的代价。 */
const hotnessDomainSpec = defineDomain({
  name: 'suggest_ghost_hotness',
  version: 1,
  tables: {
    entries: domainTable(
      z.object({
        // 可选：新介质不带它（键即文本），旧介质带它。读侧回落 `record.text ?? key`。
        text: z.string().min(1).max(RECORD_TEXT_MAX_CHARS).optional(),
        count: z.number().int().positive(),
        pinned: z.boolean().optional(),
      }),
    ),
    /** 忽略表：一条 = 一个「别再补这句」的原文（键是归一化文本，见 `src/forget.ts`）。 */
    ignored: domainTable(
      z.object({
        text: z.string().min(1).max(RECORD_TEXT_MAX_CHARS),
      }),
    ),
  },
});

type HotnessDomain = Domain<typeof hotnessDomainSpec>;
/**
 * 域名的池键：与 storageDomain spec 的 name 对齐。
 *
 * 用常量而不是内联字符串 —— 池是按名字共享的，两处写歪一个字就会变成两个域
 * （看起来"恢复了"其实是空表），这种错查起来极贵。
 */
const HOTNESS_DOMAIN_KEY = 'suggest_ghost_hotness';
type EntriesTable = KvTable<string, HotEntryRecord>;
/** 忽略表的介质记录：只存原文（键就是归一化文本，`ForgetTable` 的内存形态一致）。 */
interface IgnoredRecord {
  text: string;
}
type IgnoredTable = KvTable<string, IgnoredRecord>;

/** `_ops` 反向通道载荷（client 管理面板写入 settings 的 JSON）。 */
export interface HotnessOpsPayload {
  readonly rev: number;
  readonly ops: readonly HotnessOp[];
  /** client 的 UI 语言（'zh' | 'en'）；捎带在每次 _ops 写入中，host 据此做语言先验。 */
  readonly locale?: string;
}

/** 持久化句柄：index.ts 在回合结束时调用 flush，卸载时 close 兜底。 */
export interface HotnessPersistence {
  /** 持久域是否已就绪（open + 恢复合并完成）；未就绪时 flush 只保留脏标记。 */
  readonly ready: boolean;
  /**
   * 历史频次**是否真的灌回来了**（#88）。
   *
   * 与 `ready` 的区别就是要害：`ready` 表示「恢复阶段结束了」（open 失败降级也算结束），
   * `restored` 只在恢复合并真的跑过时为 true。消费方（`src/index.ts` 的热度格）必须看后者
   * —— 否则热重载后的恢复窗口里会把「还没恢复」当「真的空」发给客户端与盘上，
   * 用户看到的「共 0 条」就是这么来的（盘上 2000 条其实一条没少）。
   */
  readonly restored: boolean;
  /** 见 `restoreStatus` 的三态注释：消费方按 `pending` 与否决定这一格说还是不说。 */
  readonly status: 'pending' | 'restored' | 'unavailable';
  /** `!ready` 期间被脏上限护栏丢掉的累积（次数 / 总条数）。护栏本身保留，但不再静默。 */
  readonly dirtyCapCleared: { readonly clears: number; readonly dropped: number };
  /**
   * 恢复阶段结束的信号：domain open + 恢复合并完成时兑现，open 失败（降级为
   * 纯内存）时同样兑现——两种结局都意味着「热度表已不会再被异步改写」。宿主
   * 未挂 storageDomain 时永不兑现：那种组合下没有异步恢复可等，启动瞬间的
   * 内存态即权威，消费方无需补推。
   */
  readonly whenReady: Promise<void>;
  /** 合并把脏条目落盘（fail-soft；domain 未就绪时只保留脏标记，恢复后补写）。 */
  flush(): Promise<void>;
  /** 卸载兜底：最终 flush（排空脏标记）再关闭 domain（排空在途写）。 */
  close(): Promise<void>;
  /**
   * 管理面板操作（`_ops` 通道）应用：同步改热表并标脏；调用方随后 flush
   * （index.ts 消费 `_ops` 后统一 flush + 回推 `_push`）。
   * @returns 实际产生变化的条数（0 = 全部为 no-op）。
   */
  applyOps(ops: readonly HotnessOp[]): number;
}

/**
 * 装配热度表 + 持久化：构造带脏标记回调的热表，并（可选地）经 storageDomain
 * 打开持久域、恢复历史频次、注册卸载兜底。
 * @returns hotness 供 index.ts 消费事件 / 取快照；persistence 供回合结束 flush。
 */
export function setupHotnessPersistence(
  ctx: Context,
  /**
   * 热表条目数上限的**求值器**（设置项 `hotnessMaxEntries`）。
   * 省略时热表退回 `HOT_TABLE_MAX_ENTRIES`，落盘截断与脏标记护栏也按同一个数走。
   */
  limits?: { readonly maxEntries?: () => number },
): {
  hotness: HotnessTable;
  /** 忽略表（「别再给我补这句」）；`index.ts` 用它推载荷与回推忽略列表。 */
  forget: ForgetTable;
  persistence: HotnessPersistence;
} {
  /** 当前生效的热表上限：与热表同一个来源，避免落盘截断与内存上限各说一套。 */
  const capOf = (): number => hotness.cap();
  // 本 fiber 的留痕通道：每条自动带 `fiber=<序号>`，让「谁开的、谁关的、谁卡住的」可对得上。
  const fiberId = FIBER_SEQ + 1;
  FIBER_SEQ = fiberId;
  const hotnessTrace = (message: string, level: TraceLevel = 'info'): void => {
    hotnessTraceLine(`fiber=${fiberId} ${message}`, level);
  };
  /** 脏标记：text → 最新记账值（null = 待删除）。flush 前累积，flush 取快照清空。 */
  const dirty = new Map<string, Readonly<{ count: number; lastSeq: number; pinned: boolean }> | null>();
  let entries: EntriesTable | null = null;
  /**
   * 忽略表的持久化状态（本单新增，与热表共用同一个域、**不同的表**）。
   *
   * 为什么和热表挤在一个域里而不是新开一个 `suggest_ghost_forget`：
   *  - 域是**进程级独占**资源，多开一个域就多一份「already-open 重试 6s」的风险面
   *    （见 `hotness-domain-pool.ts` 的模块注释，那是本仓花过两天查的故障）；
   *  - 两者同生命周期（都由本 fiber 的 `ctx.effect` 释放），没有独立回收的需求；
   *  - 域内多一张表在介质上是**无损的**（见 `hotnessDomainSpec` 上方那段实测）。
   *
   * 脏标记与热表分开：一次忽略只该重写那个小表，不该把 2000 条热度一起重写。
   */
  let ignoredTable: IgnoredTable | null = null;
  /** 忽略表的脏标记：归一化键 -> 原文（null = 待删除）。与 `dirty` 同款语义。 */
  const dirtyIgnored = new Map<string, string | null>();
  /**
   * 忽略表本体（host 唯一一份）。
   *
   * `onChange` 在这里只负责标脏：它跑在 `ForgetTable` 的同步路径上（用户按键 → `_ops`
   * → `applyOps`），而落盘要等 `flush()`（与热表同一节奏：回合结束 + 卸载兜底）。
   * 逐条写盘会让「按一次忽略键」直接变成一次文件重写。
   */
  const forget = new ForgetTable((entry, norm) => {
    dirtyIgnored.set(norm, entry === null ? null : entry.text);
    if (!ready && dirtyIgnored.size >= FORGET_MAX_ENTRIES * 2) {
      // 与热表同一条护栏：持久层未就绪时脏标记永远不被消费，超硬上限就清空并留痕。
      // 清空不丢正确性（忽略表以内存态为准），最多损失 open 之前的几条落盘意图。
      hotnessTrace(`forget dirty cap cleared: n=${dirtyIgnored.size} limit=${FORGET_MAX_ENTRIES * 2}`, 'warn');
      dirtyIgnored.clear();
    }
  });
  let domain: HotnessDomain | null = null;
  /** 域租约：`close()` 时归还（只减引用，见池的模块注释）。 */
  let domainLease: DomainLease<HotnessDomain> | null = null;
  /** 恢复合并完成前的脏标记先攒着（否则 live 计数会以「缺历史频次」的值抢先落盘）。 */
  let ready = false;
  /**
   * **是否真的把历史频次灌回来了**（#88 的核心区分）。
   *
   * `ready` 只表示「恢复阶段结束了」——降级（open 失败、无 storageDomain）同样会结束它，
   * 于是 `size === 0` 既可能是「还没恢复」也可能是「用户真的没有热表」，消费方分不出来，
   * 卡片就在热重载后显示「共 0 条」（盘上 2000 条一条没少）。
   * ⇒ `restored` 只在恢复合并真的跑过时为 true；`snapshot()`/`size` 交给消费方之前必须看它。
   */
  let restored = false;
  /**
   * 恢复阶段的状态（#88）—— **三态**，两态不够：
   *  - `pending`：还在等句柄（重试中）⇒ 消费方**不许**把 `snapshot()`/`size` 当权威发出去，
   *    那正是「共 0 条」症状的成因；
   *  - `restored`：历史频次真的灌回来了；
   *  - `unavailable`：环境没有持久层，或重试到上限仍拿不到句柄 ⇒ **内存态就是全部真相**，
   *    此时照常发布才是正确行为（极简 headless 组合下不发热度格会把卡片永久钉在空表）。
   */
  // 默认 **unavailable**：没有人在恢复 ⇒ 内存态就是权威，热度格照常发布（今天的行为）。
  // 只有当注入回调真的拿到 facility、开始要句柄时，才转成 `pending` —— 那一刻起
  // `snapshot()` 的空表才「不代表用户没有热表」。反过来默认 pending 会把
  // 没挂 storageDomain 的组合（极简 headless、以及 `payload-split-smoke` 的夹具）
  // 永久扣住格子，比原 bug 更糟。
  let restoreStatus: 'pending' | 'restored' | 'unavailable' = 'unavailable';
  /** 是否已经真的向 facility 要过句柄（宽限期判据用）。 */
  let openAttempted = false;
  /**
   * 注入回调**有没有跑过**（#88 未闭合那半的关键）。
   *
   * `ctx.inject(['storageDomain'])` 的回调只在有人提供该服务时才跑 ⇒ 「这组宿主根本没有
   * 持久层」这件事在回调里永远说不出来（那句 `domain unavailable` 就是这么变成死码的）。
   * ⇒ 把判定挪到回调**外**：宽限期到点且回调一次没跑过，就是"没有持久层可等"。
   */
  let injectFired = false;
  /** `!ready` 期间脏标记撞到硬上限被清空的次数与条数（那条护栏本来静默丢弃，#88 要求留痕）。 */
  let dirtyCapClears = 0;
  let dirtyCapDropped = 0;
  /** whenReady 的兑现柄：恢复阶段（成功或降级）结束时调用一次。 */
  let settleReady: () => void = () => {};
  const whenReady = new Promise<void>((resolve) => {
    settleReady = resolve;
  });

  const onChange: HotnessChangeHook = (text, entry) => {
    // 护栏：持久层未就绪（宿主无 storageDomain / open 失败）时脏标记永远不会被
    // flush 消费——超硬上限直接清空，防长驻进程内存泄漏。已就绪后 flush 每回合
    // 都会消费，到不了这个量级。即使 open 稍后成功，恢复合并（restoreEntry 的
    // merge 分支）会重新标记脏值，清空不丢正确性；最多损失 open 前的删除标记
    // （已淘汰条目下次重启多活一轮，有界churn，无害）。
    if (!ready && dirty.size >= capOf() * 2) {
      // 这条护栏把「长期不就绪」变成**静默丢弃累积**（#88）：清空照旧，但必须留痕 + 计数，
      // 否则症状只会以「热表莫名变空」的形式浮出来，查不到丢在哪一步。
      dirtyCapClears += 1;
      dirtyCapDropped += dirty.size;
      // 提到 warn（#88 续）：这条护栏丢的是**真实累积**，静默丢过一次就够查一整天。
      // 计数三个数都带上，便于现场判断是"偶尔一次"还是"长期不就绪"。
      hotnessTrace(`hotness dirty cap cleared: n=${dirty.size} limit=${capOf() * 2}`
        + ` clears=${dirtyCapClears} droppedTotal=${dirtyCapDropped}`, 'warn');
      dirty.clear();
    }
    dirty.set(text, entry);
  };
  // 记账闸：忽略表命中 ⇒ `recordUserText` 直接不计账（见 `hotness.ts` 的 `isIgnored` 字段）。
  // 传**谓词**而不是快照：忽略表在进程内可变，快照会让「刚按下的忽略」在下一句
  // 输入前不生效 —— 而那个窗口正好是最容易被用户观察到的（删完立刻再打一次）。
  // 判据本体仍在 `forget.ts`（`ForgetTable.has` 转发 `isForgotten`），这里只接线。
  const hotness = new HotnessTable(onChange, (text) => forget.has(text), limits?.maxEntries);
  // 兜底：若某个组合里回调拿到了 facility 却卡在别处（永远没走到 open），也别把格子扣死。
  const grace = setTimeout(() => {
    // 两支都要开口（#88）：原来只覆盖 `pending`，而「服务不存在」这一支的初始状态是
    // `unavailable` ⇒ 恰好把最需要说的一句话挡在门外。
    if (restoreStatus === 'pending') {
      restoreStatus = 'unavailable';
      hotnessTrace(`hotness restore grace elapsed ms=${HOTNESS_RESTORE_GRACE_MS} openAttempted=0`
        + ' ⇒ 卡住了，内存态即权威，热度格照常发布', 'warn');
      settleReady();
      return;
    }
    if (!injectFired && restoreStatus === 'unavailable') {
      // 告警级：这是「本次进程内的热表累积**永远不会**落盘」的唯一通知点。
      // 不提级的话，#98 之后默认阈值下它等于没说。
      hotnessTrace(`hotness persistence absent: no storageDomain service after ${HOTNESS_RESTORE_GRACE_MS}ms`
        + ' ⇒ 热表仅内存（本 fiber 的累积不会落盘），重启即丢；热度格照常发布（无恢复可等）', 'warn');
      // ⚠️ **故意不兑现 whenReady**（这里被 #102/#88 的讨论混用过，实测代价就在下面）。
      //  - `ready` 的语义是「持久层可用且恢复跑完」⇒ 没有服务时本该是 false；
      //    `flush()` 的第一道门是 `table === null`（压根没介质可写），所以「!ready 一直 return」
      //    在这个分支上不造成任何额外损失。
      //  - 而**兑现它会立刻触发一次 `hotNow` 补推**（`src/index.ts` 的 whenReady 消费点）
      //    ⇒ 在没有任何恢复的宿主上，等于宽限期一到就凭空多写一次热度格。
      //    实测：兑现版本把 `hot-throttle-smoke` 场景 5「窗口未到期的 pull 立刻写一次热度格」
      //    打乱了（那次写根本没发生，因为 5s 后的补推先把它消费掉了）。
      //  ⇒ 这条分支只**开口**（warn 一行），不改写时序；接口的文档注释本来就是这么写的：
      //    「宿主未挂 storageDomain 时永不兑现：那种组合下没有异步恢复可等」。
    }
  }, HOTNESS_RESTORE_GRACE_MS);
  // 不让它把进程/事件循环钉住（冒烟与单测里 context 是手搓的，没有正常的卸载路径）。
  grace.unref?.();

  /**
   * 一条脏值**应不应该进介质**：`count >= PERSIST_MIN_COUNT` 或 `pinned`。
   * 删除（entry === null）不走这里 —— 那个判据是「介质里有没有」，见 flush。
   */
  const shouldPersist = (entry: Readonly<{ count: number; pinned: boolean }>): boolean =>
    entry.pinned || entry.count >= PERSIST_MIN_COUNT;

  /**
   * 介质里的**权威读数**——判断「这条还需不需要写」的唯一依据。
   *
   * ⚠️ **这里读的是内存介质表，不是盘上文件**（别混）：
   *  - `KvTable` 的表在 domain `open()` 时已被 `loadAll()` **整表灌满**，而
   *    `KvTableImpl.get()` 是**同步**读那张内存 `Map`（`dsh-storage-domain` 的
   *    `domain.js`：`get(key) { return this.records.get(key) }`）⇒ 它同步、权威、
   *    拿到的就是「介质当前状态」；
   *  - **写入是异步的**：`put/delete` 排在 domain 的单条写链上，链路是
   *    「先等后端落盘 → 再改内存 records → 再 emit」。⇒ `await flush()` 返回时，
   *    本次写的内存更新**已经**完成（所以在同一个 flush 里连写同一条也是安全的），
   *    但**盘上**可能还有在途写 / 上一次写的失败回滚。
   *  - 由此得到一条纪律：守卫只能问「介质里是什么」，**不能**问「盘上是什么」；
   *    也**不能**用它判断「用户是不是刚刚又打了一遍这句话」——那要等下一次 flush 时
   *    内存与介质重新对齐之后才看得见（见下面那条 `count` 不等的分支）。
   *
   * ⚠️ 第二个坑（**必须是比内容，不能比存在**）：
   * `PERSIST_RECORD_WITH_TEXT = false` 之后，介质里的 value 只有 `{count, pinned?}`，
   * 拿它跟内存条目比「等价」只能靠这两个字段。守卫若写成「介质里有这条就不写」，
   * **count 的增长就永远不落盘**（第一次写完之后介质里恒有这条）。
   * ⇒ 三个条件里满足任一才写：① 介质里没有；② `count` 不等；③ `pinned` 变了。
   * 这三条一起也覆盖「pinned 由 true 改 false」——介质里残留的 `pinned: true`
   * 必须被覆盖掉，否则重启后它会莫名其妙变回固定。
   */
  const mediumNeedsWrite = (table: EntriesTable, text: string, entry: Readonly<{ count: number; pinned: boolean }>): boolean => {
    const stored = table.get(text);
    if (stored === undefined) return true;
    if (stored.count !== entry.count) return true;
    return (stored.pinned === true) !== entry.pinned;
  };

  /**
   * 新写侧的值：**不带 `text`**（键就是文本，省掉 v1 介质里 46% 的重复字节）。
   * `pinned` 只在 true 时携带（可选字段；false 省略，与旧介质同形）。
   * 需要把正文带回去时（只存在于**读取**兼容那一侧）改 `PERSIST_RECORD_WITH_TEXT`。
   */
  const recordOf = (text: string, entry: Readonly<{ count: number; pinned: boolean }>): HotEntryRecord => {
    const base = { count: entry.count, ...entry.pinned ? { pinned: true } : {} };
    return PERSIST_RECORD_WITH_TEXT ? { text, ...base } : base;
  };

  const flush = async (): Promise<void> => {
    const table = entries;
    if (table === null || !ready) return;
    // ⚠️ 两个脏标记各自判空，**不能**在最外层写 `dirty.size === 0` 的早退：
    // 忽略表与热表是两张独立的表，一次「只忽略了一句」的 flush 里 `dirty`（热表）可能
    // 一条都没有——那样用户按下忽略键后永远看不到落盘（重启即复活，正是本单要修的形态）。
    const hotBatch = dirty.size === 0 ? [] : [...dirty];
    const ignoredBatch = dirtyIgnored.size === 0 ? [] : [...dirtyIgnored];
    if (hotBatch.length === 0 && ignoredBatch.length === 0) return;
    dirty.clear();
    dirtyIgnored.clear();
    const ignored = ignoredTable;
    const writes: Promise<unknown>[] = [];
    for (const [text, entry] of hotBatch) {
      if (entry === null) {
        // 删除**只发给介质里真的有这条的时候**：一条被淘汰的 count=1 条目本来就没落过盘，
        // 对它发 delete 就是一次白白的整档重写（`single` layout 每次写都是
        // 临时文件 + fsync + rename + 目录 fsync）。满表后每进一条淘汰一条 ⇒ 这类
        // 「介质里根本没有」的删除在稳态下是**绝大多数**。
        //
        // ⚠️ 这里**不**用 `KvTable.delete()` 的返回值兜底：那需要在写链上排队、等一次
        // 后端往返才知道结果，而「介质里有没有」这个判据同步就有（`get`）。
        // 守卫偏假（内存说没有、盘上其实有）的后果是：那条僵尸记录留在介质里，
        // 下次 open 会被恢复进内存表 —— 也就是「删掉的条目重启后复活」。所以宁可
        // 多写一笔，**判据只用同步、权威的那一个**。
        if (table.get(text) !== undefined) writes.push(table.delete(text));
        continue;
      }
      // 裁剪：count=1 且未固定的条目**不进介质**（理由见 PERSIST_MIN_COUNT 上方实测）。
      // 已经在旧介质里的存量 count=1 记录不在这里处理 —— 它们照常被恢复（见 open 侧），
      // 这次改动只封住**新写**，存量随淘汰自然消失（不做一次性清理：那等于 N 次整档重写）。
      if (!shouldPersist(entry)) continue;
      // 写次数守卫：介质里已经是同样的 (count, pinned) 就不写（判据见 mediumNeedsWrite）。
      if (!mediumNeedsWrite(table, text, entry)) continue;
      writes.push(table.put(text, recordOf(text, entry)));
    }
    if (ignored !== null) {
      for (const [norm, text] of ignoredBatch) {
        writes.push(text === null
          ? ignored.delete(norm)
          : ignored.put(norm, { text }));
      }
    } else if (ignoredBatch.length > 0) {
      // 介质这张表没拿到（open 走的是旧代码路径 / 极端降级）：不能假装写了。
      hotnessTrace(`forget flush skipped: n=${ignoredBatch.length} (ignored table unavailable)`, 'warn');
    }
    const results = await Promise.allSettled(writes);
    for (const result of results) {
      if (result.status === 'rejected') {
        ctx.logger.warn(`dsh-suggest-ghost: hotness persist write failed: ${String(result.reason)}`);
      }
    }
  };

  const close = async (): Promise<void> => {
    // **进入即留痕**：上一行 `closed` 是在 `finally` 里打的，所以「一次都没出现」有两种
    // 完全相反的含义——① disposer 根本没跑（宿主 reload 路径不回收旧 fiber 的 effect，#17
    // 的僵尸同族）；② 跑了但**卡在 `await flush()` / `runClose()` 的写链上**，于是
    // `onClosed()` 里的 `reserved.delete` 永远轮不到 ⇒ 域名被一个"还在关闭中"的句柄永久占住。
    // 现场 live 进程 08:44 那笔重载**只有** ①/② 里的某一种会发生（沙箱里 `closed` 正常打出），
    // 两者修法不同，所以这两行是分叉判据，不是啰嗦。
    hotnessTrace(`hotness domain close requested owned=${domain ? 1 : 0} ready=${ready} status=${restoreStatus}`);
    try {
      await flush();
    } finally {
      const closing = domain;
      const lease = domainLease;
      domain = null;
      domainLease = null;
      entries = null;
      ignoredTable = null;
      ready = false;
      // ⚠️ **只归还租约，不直接关域**（见 hotness-domain-pool.ts）：
      // 域是进程级资源，池里还可能有别的 fiber 在用；关它是池的职责（引用归零
      // + 空闲期之后）。这里若直接 close，就会把别的 fiber 的句柄一夜抽走 ——
      // 那正是旧的「各自 open / 各自 close」互相踩的形态。
      try {
        lease?.release();
      } catch (error) {
        ctx.logger.warn(`dsh-suggest-ghost: hotness domain release failed: ${String(error)}`);
      }
      // **这行是 #88 的续查工具，不是装饰**：现场 6 次热重载里 `hotness domain opened`
      // 出现 **0** 次、`restore FAILED` 10 次、`domain busy` 重试 28 次 —— 也就是新 fiber
      // 重试满 40×150ms≈6s 也没拿到域名。三种可能只靠那侧的留痕**分不开**：
      //  (i) 旧 fiber 的 `ctx.effect` disposer 在 partialReload 路径上根本不跑（与 #17 的
      //      僵尸 root 监听同族）；
      //  (ii) 跑了但没释放名字（`dsh-storage-domain` 的 `onClosed` 挂钩失效）；
      //  (iii) 跑了但跑得比 6s 预算晚。
      // 宿主侧 `close()` **确实**会把名字从 `reserved` 里摘掉（`dsh-storage-domain/lib/index.js:385-386`
      // 构造 Domain 时传 `onClosed = () => { domains.delete; reserved.delete }`），所以 (ii)
      // 的先验最低——但没有这行留痕，先验就不是证据。
      hotnessTrace(`hotness domain closed released=${closing ? 1 : 0} pooled=1 size=${hotness.size} status=${restoreStatus}`);
    }
  };

  ctx.inject(['storageDomain'], (sctx) => {
    injectFired = true; // 有服务在提供 ⇒ 「没有持久层」那句话就不该说（反向不许变吵）
    void (async () => {
      try {
        // 注入回调的 ctx 类型来自 dsh-storage-domain 的 Context augmentation；
        // 与 settings 注入一致地防御式取用，未挂载则静默降级为纯内存。
        const facility = (sctx as { storageDomain?: DomainFacility }).storageDomain;
        // 服务在但域不可用：同样是「不会再被异步改写」的终局，兑现信号。
        if (facility === undefined) {
          // 没有持久层：内存态即权威。但必须说一声，且 `restored` 保持 false ——
          // 消费方要能把「环境没持久层」与「重载竞态没等到释放」分开呈现。
          hotnessTrace('hotness domain unavailable: no storageDomain facility', 'warn');
          restoreStatus = 'unavailable';
          settleReady();
          return;
        }
        // ⚠️ #88：同名域是**独占**的（`dsh-storage-domain/lib/index.js:356` 抛 `already-open`），
        // 热重载期间被拒是**常态**，不是配置错误 ⇒ 有界重试：每 150ms 一次，最多 40 次（≈6s）。
        // 原实现一把抓住就降级为纯内存，于是 `ready=true` 而 `size=0`，与「用户真的没有热表」
        // 完全同形（卡片「共 0 条」就是这么来的）。
        // ⚠️ 时序口径已在沙箱重测（见本文件顶部 `HOTNESS_OPEN_RETRY_MS` 上方那段）：干净重载里
        // 旧 fiber 的 `close()` 跑在**新 fiber 重试之前**，一次就 open 上；旧注释引用的
        // 「新 apply 先、旧 dispose 后」当时 `close()` 那侧没有任何留痕，测不准，别再当依据。
        // 为什么必须**有界**且每轮都 await 一个 timer：本仓被「失败→立刻重试」的微任务紧循环
        // 烧过 23 GB 日志（`scripts/hmr-write-loop-smoke.mjs` 就是那次的事后护栏）。
        openAttempted = true;
        clearTimeout(grace);
        // 从这里开始才叫「恢复在飞行中」：此时表里还没有历史频次，发出去就是盖掉用户的数据。
        restoreStatus = 'pending';
        // ── 域改成**进程级共享**（见 hotness-domain-pool.ts 的模块注释）──
        //
        // 原来这里是「本 fiber 自己 open、失败重试 40×150ms、仍失败就降级内存」。
        // 实测那条路会永久性失去持久化：宿主把同名域做成进程内独占，而本插件的释放
        // 依赖 `ctx.effect` 的 disposer —— HMR 时旧 fiber 的 disposer 不跑
        // （现场 `cannot create effect on inactive context`），域被占住，继任者 6s 内
        // 拿不到 ⇒ 磁盘 2000 条完好但内存表从 0 起算。
        //
        // 现在：池里有就复用，没有才 open。旧 fiber 的租约不归还也无害（计数停在 1，
        // 域一直可用），归零后还有 IDLE_CLOSE_MS 的空闲期专门覆盖 HMR 的重启窗口。
        const lease = await acquireDomain<HotnessDomain>(
          HOTNESS_DOMAIN_KEY,
          () => facility.open(hotnessDomainSpec) as Promise<HotnessDomain>,
          // 池命中的那一路**不消耗**这个预算；只有真要新开才等（外部占用场景）。
          {
            attempts: HOTNESS_OPEN_MAX_ATTEMPTS,
            delayMs: HOTNESS_OPEN_RETRY_MS,
            onRetry: (attempt, reason) => {
              if (attempt === 1 || attempt % 10 === 0) {
                hotnessTrace(`hotness domain busy, retrying attempt=${attempt} reason=${reason}`);
              }
            },
          },
        );
        const opened = lease.domain;
        domainLease = lease;
        hotnessTrace(`hotness domain opened pooled=${lease ? 1 : 0}`);
        // ⚠️ **顺序就是修复本体**（2026-10-23 现场：42 次 `apply called`、`opened` 0 次、
        // `close requested` / `closed` 也 0 次。⚠️ 那个持有者产生于这两行留痕装上**之前**，
        // 所以「它没注册钩子」与「注册了但 disposer 没跑」已经无法区分；本仓能确定的只有
        // 「这段顺序确实留了一个『拿到名字却没挂钩子』的窗口，一旦被踩就是永久占用」。
        // 沙箱对照证明 disposer 本身正常：一笔干净重载是
        // `ready → closed released=1 → apply(新 mtime) → opened attempt=1`）。
        // 旧写法在 `open()` 成功之后才读表、解析、合并，**最后**才 `ctx.effect(...)`；而
        // `open()` 一返回名字就归本 fiber 所有 ⇒ 从那一刻到注册钩子之间任何一步抛
        // （`opened.table()`、record 解析、`restoreEntry`）都会被外层 catch 接住、降级成
        // 「staying in-memory」，域名于是被一个无人认领的句柄**永久占住**——与 live 现象一致。
        // ⇒ 先认领、先挂释放钩子，再做任何可能抛的事。**其余判据一字未动**：状态机
        // （`pending`/`restored`/`unavailable`）、发布口径、`ready` 时机全部保持原样，
        // 这条修复只改「谁在什么时候负责 close」。
        domain = opened;
        // 卸载兜底挂在注入派生 fiber 上：storageDomain 卸载或插件卸载都会触发。
        // 带名字注册：cordis 的 effect 名会出现在诊断面上，测试也据此**只挑自己那一个**
        // （同一个 root 上还有 `ctx.plugin()` 之类的别人家的钩子，一起跑会把 fiber 也拆了）。
        ctx.effect(() => () => void close(), 'hotness domain close');
        const table = opened.table('entries');
        // 忽略表：与热表**并列**的一张表（同一个域、同一个打开时机），
        // 所以它的恢复也必须在同一个 try 里 —— 单独再 open 一次域会撞 already-open。
        const ignoredTab = opened.table('ignored') as IgnoredTable;
        // 恢复：count 降序截断到容量上限（防御历史超限 / 未来上限调小），合并进活表。
        //
        // ⚠️ **正文读键，不读 value**（`record.text ?? key`）：新介质里根本不存 text
        // （见 `PERSIST_RECORD_WITH_TEXT`），旧介质里存了一份。两种介质都靠这一条回落
        // 读到同一句话 ⇒ v1 双向兼容的读取半边。
        //
        // ⚠️ **恢复侧故意不过 `PERSIST_MIN_COUNT` 的裁剪**（本单的一个明确取舍）：
        // 旧介质里已经躺着 1796 条 count=1，若在这里跳过它们，用户升级后第一次重启
        // 就会看到「共 N 条」凭空掉一半——那是个需要解释、而且对补全毫无收益的惊吓
        // （count=1 本来就排不进任何 top-K）。保留它们则：内存表数字不变、补全候选不变
        // （本来也不会被选中），只有**新写**不再产出 count=1；存量随正常淘汰自然消失。
        // 代价是介质文件在升级后不会立刻缩小（那需要 1796 次整档重写 = 几十秒阻塞，
        // 比现状更糟，所以**不做一次性清理**）。要做清理应当是「下一次 flush 顺带做」，
        // 那属于另一个单子，不在本单范围。
        const records = [...table.entries()]
          .map(([key, record]) => ({ key, record }))
          .sort((a, b) => b.record.count - a.record.count)
          .slice(0, capOf());
        for (const { key, record } of records) {
          hotness.restoreEntry(record.text ?? key, record.count, record.pinned === true);
        }
        entries = table;
        // 忽略表恢复：键即归一化文本（写入时就是这个键），防御性截断到容量上限。
        const ignoredRecords = [...ignoredTab.entries()].map(([norm, record]) => ({ norm, record })).slice(0, FORGET_MAX_ENTRIES);
        for (const { norm, record } of ignoredRecords) forget.restoreEntry(record.text ?? norm, norm);
        ignoredTable = ignoredTab;
        if (ignoredRecords.length > 0) {
          hotnessTrace(`forget restored n=${ignoredRecords.length} tableSize=${forget.size}`);
        }
        // 恢复条数必须打出来：#88 的「共 0 条」到底是没恢复、还是恢复了却被当空发出去，靠这行分。
        hotnessTrace(`hotness restored n=${records.length} tableSize=${hotness.size}`);
        restored = true;
        restoreStatus = 'restored';
        ready = true;
        hotnessTrace(`hotness ready dirty=${dirty.size} restored=${restored}`);
        void flush(); // 补写 open 窗口期累积的 live 记账与恢复合并值
        settleReady(); // 恢复合并已完成：消费方（index.ts）据此补推完整快照
      } catch (error) {
        // 重试也没拿到句柄 ⇒ 仍然降级，但留一行正面痕：这是 #88 里唯一能把「放弃」与
        // 「根本没持久层」「恢复成功」三者分开的锚点。
        // ⚠️ 走 `warn` 而不是 `info`（#97）：这行按 #98 自己的定义就是告警，而默认阈值
        // 是 `warn` ⇒ 挂在 `info` 上等于把「恢复失败」这件事静音；#88 的现场验证（以及
        // #93 的修复效果）只能靠这两行判断，静音就让 #88 收不了口。
        // 下面那条 `ctx.logger.warn` **不算数**：健康进程里 logger 不落地（见 trace.ts 顶部）。
        hotnessTrace(`hotness restore FAILED, staying in-memory: ${String((error as Error)?.message ?? error).slice(0, 90)}`, 'warn');
        restoreStatus = 'unavailable'; // 放弃之后内存态即权威，格子要照常说话
        ctx.logger.warn(`dsh-suggest-ghost: hotness persistence unavailable, staying in-memory: ${String(error)}`);
        settleReady(); // 降级同样终结恢复阶段：内存态即权威，消费方无需再等
      }
    })();
  });

  return {
    hotness,
    forget,
    persistence: {
      get ready(): boolean {
        return ready;
      },
      // #88：这两个是消费方唯一能区分「还没恢复」与「真的空」的口子。
      get restored(): boolean {
        return restored;
      },
      get status(): 'pending' | 'restored' | 'unavailable' {
        return restoreStatus;
      },
      get dirtyCapCleared(): { clears: number; dropped: number } {
        return { clears: dirtyCapClears, dropped: dirtyCapDropped };
      },
      whenReady,
      flush,
      close,
      applyOps(ops: readonly HotnessOp[]): number {
        let changed = 0;
        for (const op of ops) {
          switch (op.op) {
            case 'delete':
              if (hotness.deleteEntry(op.text)) changed += 1;
              break;
            case 'pin':
              if (hotness.setPinned(op.text, op.pinned === true)) changed += 1;
              break;
            case 'add':
              if (hotness.addEntry(op.text, op.pinned === true)) changed += 1;
              break;
            case 'clear':
              changed += hotness.clearAll();
              break;
            case 'forget':
              // 忽略一条：先记进忽略表（候选过滤 + 记账闸都读它），再把热表里那条清掉。
              // 两笔都要：只记忽略表 ⇒ 设置页的热门短语列表里它还在（用户会以为没删掉）；
              // 只删热表 ⇒ 本会话的幽灵照旧出现（环是另一张表，见 `src/forget.ts`）。
              if (forget.add(op.text)) changed += 1;
              if (hotness.deleteEntry(op.text)) changed += 1;
              break;
            case 'restore':
              // 恢复一条：只动忽略表，**不**把频次写回热表 —— 频次是观测值，凭空补一条
              // 等于伪造历史；被忽略期间它本来就没再记过账。
              if (forget.remove(op.text)) changed += 1;
              break;
            default:
              // 未知操作忽略（前后版本协议差异下保持宽容）。
              // ⚠️ #127 的 `regen` **落在这一支是刻意的**，不是漏接线：它不是热度变更，
              // 一次重出不许动热表（被拒的建议从不进热表与历史环 ⇒ regen 不污染打分）。
              // 它的消费方在 `src/index.ts` 的 `consumeOps` 分发循环里，与本函数**并行**；
              // 所以「加了变体忘了分发」不会在这里报错，只会静默无事发生——那条风险由
              // `scripts/ops-schema-coverage-smoke.mjs` 的「每个变体都得有消费方」断言兜住。
              break;
          }
        }
        return changed;
      },
    },
  };
}

/** `_ops` 载荷的单条操作校验 schema（与 HotnessOp 对齐；非法载荷整体拒绝）。 */
const opsPayloadSchema = z.object({
  rev: z.number(),
  ops: z.array(
    z.discriminatedUnion('op', [
      z.object({ op: z.literal('delete'), text: z.string().min(1).max(RECORD_TEXT_MAX_CHARS) }),
      z.object({ op: z.literal('pin'), text: z.string().min(1).max(RECORD_TEXT_MAX_CHARS), pinned: z.boolean() }),
      z.object({ op: z.literal('add'), text: z.string().min(1).max(RECORD_TEXT_MAX_CHARS), pinned: z.boolean().optional() }),
      z.object({ op: z.literal('clear') }),
      // 本单（「别再给我补这句」）：`forget` 记进忽略表并清掉热表那条；
      // `restore` 只从忽略表里摘掉。两者都幂等（重复按同一个键不产生第二次写）。
      z.object({ op: z.literal('forget'), text: z.string().min(1).max(RECORD_TEXT_MAX_CHARS) }),
      z.object({ op: z.literal('restore'), text: z.string().min(1).max(RECORD_TEXT_MAX_CHARS) }),
      z.object({ op: z.literal('locate'), sessionId: z.string().min(1) }),
      z.object({ op: z.literal('pull'), sessionId: z.string().min(1) }),
      // `explicit`（#214 R4）：**这一发是用户手动触发的吗**。缺省（不带这个键）= 自动，
      // 受网络失败冷却约束；`true` 豁免冷却。客户端只需在手动那条路径上带上这一个键，
      // 自动路径一个字不用改（所以它是 optional，且**不加** `.default(false)`——
      // 加了会让旧载荷在 `parseHotnessOps` 的输出里凭空多出一个键，属无谓的载荷形状变化）。
      // ⚠️ zod 的 `z.object` 默认**剥掉未声明的键**（实测：不带这行时
      // `{op:'complete',…,explicit:true}` 解析出来只剩三个键），所以这个键必须登记在这里，
      // 否则客户端改了也到不了宿主——`ops-schema-coverage-smoke` 的键级判据盯的就是这种漂移。
      z.object({ op: z.literal('complete'), sessionId: z.string().min(1), draft: z.string().min(1), explicit: z.boolean().optional() }),
      // #127 重出。载荷**不带被拒正文**（只带它的 32 位摘要）：`_ops` 会落进 profile 文档，
      // 而「消费后清空」在事件回调里 373 次里 372 次被 `HMR transactions cannot be nested` 拒
      // ⇒ 抄一份模型产出进去，等于新增一类长期留盘的生成内容。对齐不上时宿主走盲重出
      // 并留痕 `regen-no-basis`，不静默 return（判据本体见 `src/regen.ts` 与 `src/index.ts`）。
      //
      // 两个 number 字段**刻意不加** `.int()` / `.min(0)` 这类值域约束：这一批的判据是
      // 「非法载荷整批拒绝」（#17：一个变体不合法 ⇒ 整批静默丢弃，用户侧就是「按了没反应」）。
      // `basisRev` 只用于归因、`shownHash` 只用于**比对**（宿主拿它跟自己内存里那条的摘要比，
      // 从不解析它），收窄取值范围换来的只有「将来换更宽的摘要时把整批打死」。
      z.object({
        op: z.literal('regen'),
        sessionId: z.string().min(1),
        basisRev: z.number(),
        shownHash: z.number(),
      }),
    ]),
  ),
  /** client UI 语言（'zh' | 'en'）；可选，捎带在每次 _ops 写入中。 */
  locale: z.string().optional(),
});

/**
 * `_ops` 载荷被丢弃的原因（`parseHotnessOps` 的留痕载荷）。
 *
 * **为什么用返回值而不是日志回调**：`parseHotnessOps` 是纯函数（无 ctx、无 I/O），
 * 它跑在 host 的 settings 事件回调里，也在 smoke 里被直接驱动。留痕走两条完全不同的
 * 通道（host 要 `ctx.logger.warn`、smoke 要断言「未知 op 被拒且有留痕」），所以这里
 * 把**原因作为数据返回**，由调用方决定怎么落地：
 *  - `index.ts` 的 `consumeOps` 统一打印（两个调用点共用同一个消费者，漏打印的可能
 *    性只存在于一个函数里，新增第三个调用点也自动带上留痕）；
 *  - `scripts/ops-schema-coverage-smoke.mjs` 直接断言这个字段。
 * 传回调（`onReject`）也能work，但它把「打什么级别」这个决策塞进了纯函数，且 smoke
 * 要造假 ctx 才能观察；返回数据两者都不付。
 */
export interface OpsRejectInfo {
  /** `json` = 载荷不是合法 JSON；`schema` = JSON 合法但被 `opsPayloadSchema` 整批拒绝。 */
  readonly kind: 'json' | 'schema';
  /** 可直接进日志的单行摘要（已截断，含 zod issues——#17 的直接教训）。 */
  readonly summary: string;
  /** 载荷字节数（判断是不是被截断/塞了巨载荷；不含正文，避免把用户草稿抄进日志）。 */
  readonly bytes: number;
}

/**
 * schema 侧实际放行的 op 变体清单（`hotnessSchemaVariants` 的返回元素）。
 */
export interface OpsSchemaVariant {
  /** 判别式字面量（`op` 的取值）。 */
  readonly op: string;
  /** 必填的其余字段名（不含 `op`）。 */
  readonly required: readonly string[];
  /** 可选的其余字段名。 */
  readonly optional: readonly string[];
}

/**
 * 从 `opsPayloadSchema` **现推导**「schema 这一侧认得哪些 op 变体、各自要求哪些字段」。
 *
 * 存在的唯一理由：#17 是「`domain.ts` 的 TS 类型有 `complete`、schema 没有」这种
 * 两份真相互不约束的漂移，而编译器不会报错。漂移断言（`scripts/ops-schema-coverage-smoke.mjs`）
 * 要拿这一侧的清单去和 TS 那一侧比，所以这份清单**必须**从真正在跑的 schema 推导，
 * 不能手抄——手抄的名单自己就会变成第三份会漂移的真相。
 *
 * 推导失败（zod 换大版本、`discriminatedUnion` 内部形状变了）时**直接抛**：
 * 静默返回空数组会让漂移断言「全都对」，那比没有断言更坏。
 */
export function hotnessSchemaVariants(): readonly OpsSchemaVariant[] {
  const opsNode = (opsPayloadSchema.shape as Record<string, unknown>).ops as
    | { element?: { options?: unknown } }
    | undefined;
  const options = opsNode?.element?.options;
  if (!Array.isArray(options)) {
    throw new Error('dsh-suggest-ghost: cannot introspect opsPayloadSchema (zod internal shape changed?)');
  }
  return options.map((option) => {
    const shape = (option as { shape?: Record<string, unknown> }).shape;
    if (shape === undefined) {
      throw new Error('dsh-suggest-ghost: opsPayloadSchema option has no .shape (zod internal shape changed?)');
    }
    // zod v4：`z.literal('x')` 的判别值在公开访问器 `.value` 上，内部 `def.values` 是数组。
    // 两种都认，是为了让这个「推导」本身不因 zod 小版本换内部形状而静默给出错的名单。
    const opNode = shape.op as { value?: unknown; def?: { type?: string; values?: readonly unknown[] } } | undefined;
    const kind = opNode?.def?.type;
    const op = kind === 'literal'
      ? (typeof opNode?.value === 'string' ? opNode.value : opNode?.def?.values?.[0])
      : undefined;
    if (typeof op !== 'string') {
      throw new Error('dsh-suggest-ghost: opsPayloadSchema option has no literal `op` discriminator');
    }
    const required: string[] = [];
    const optional: string[] = [];
    for (const [key, child] of Object.entries(shape)) {
      if (key === 'op') continue;
      const kind = (child as { def?: { type?: string } }).def?.type;
      if (kind === 'optional' || kind === 'default') optional.push(key);
      else required.push(key);
    }
    return { op, required, optional };
  });
}

/** `_ops` 解析结果：操作批 + 可选的 UI 语言 + 可选的丢弃原因。 */
export interface ParsedOpsResult {
  readonly ops: readonly HotnessOp[];
  readonly locale?: string;
  /** 有值 = 这份载荷被整批丢弃了，**调用方必须留痕**（空载荷不算，见下）。 */
  readonly rejected?: OpsRejectInfo;
}

/** 日志摘要里保留的 zod issues 条数上限（再多也没法看）。 */
const ISSUE_SUMMARY_MAX = 4;

/** 把 zod issues 收成一行摘要：`path:code(message)`。 */
function summarizeIssues(issues: readonly { path: readonly (string | number | symbol)[]; code: string; message: string }[]): string {
  return issues
    .slice(0, ISSUE_SUMMARY_MAX)
    .map((issue) => `${issue.path.map(String).join('.') || '<root>'}: ${issue.code} (${issue.message})`)
    .join('; ')
    + (issues.length > ISSUE_SUMMARY_MAX ? `; …${issues.length - ISSUE_SUMMARY_MAX} more` : '');
}

/** 截断成单行日志片段（压掉换行，避免多行载荷污染日志）。 */
function headOf(raw: string, limit: number): string {
  const flat = raw.replace(/\s+/g, ' ').trim();
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}

/**
 * 解析 client 写入 `_ops` 的 JSON 载荷：非法/空载荷返回空结果（调用方据此
 * 跳过消费）。上限防御：单批操作数最多 1000（防畸形巨载荷拖住写链）。
 *
 * **三条返回空 ops 的路径语义不同，留痕也不同**（Gitea #17 的教训：载荷被整批
 * 拒了却毫无线索）：
 *  1. 空载荷（`undefined` / `''` / `'null'`）：**正常态**，不是丢弃。host 每次消费
 *     完都把 `_ops` 写回空值，`document-updated` 必然再读到它，所以这里不打日志
 *     （打了就是每次推送一条噪声）。
 *  2. JSON 解析失败 → `rejected.kind = 'json'`，必须留痕。
 *  3. zod 拒绝 → `rejected.kind = 'schema'`，必须留痕并带 issues 摘要（整批丢弃的
 *     原因只有 issues 能说清）。
 * 2/3 由调用方（`index.ts` 的 `consumeOps`）经 `ctx.logger.warn` 打印——不用
 * console.log：main 的 `6dfcd78`（chore: remove all debug console.log statements）
 * 正是把 console 当调试噪声清掉的那次；走 logger 的留痕不会被下一轮清理顺手删。
 */
export function parseHotnessOps(raw: string | undefined): ParsedOpsResult {
  if (typeof raw !== 'string' || raw === '' || raw === EMPTY_OPS) return { ops: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return {
      ops: [],
      rejected: {
        kind: 'json',
        summary: `JSON.parse failed: ${String(error instanceof Error ? error.message : error)}; head=${headOf(raw, 120)}`,
        bytes: raw.length,
      },
    };
  }
  const result = opsPayloadSchema.safeParse(parsed);
  if (!result.success) {
    // 静默丢弃会让「客户端写了、宿主没动」彻底不可诊断——必须留痕（见上面第 3 条）。
    return {
      ops: [],
      rejected: {
        kind: 'schema',
        summary: `opsPayloadSchema rejected the batch: ${summarizeIssues(result.error.issues)}`,
        bytes: raw.length,
      },
    };
  }
  return {
    ops: result.data.ops.slice(0, 1000),
    locale: result.data.locale,
  };
}

/** `_ops` 的空载荷（JSON 字符串的 null 表示；与 settings.EMPTY_PUSH 同值）。 */
const EMPTY_OPS = 'null';
