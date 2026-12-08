/**
 * 跨会话历史热度表：增量统计所有会话 `user/message` 的去重文本频次。
 * host 端全局一份，供历史补全打分取 top-K 快照（经 settings `_push` 送达 client）。
 * 纯内存、无持久化；重启后从零累积。条目数有上限（最久未用者淘汰），长驻内存有界。
 *
 * 淘汰用 lazy-deletion 最小堆（按 `(tier, lastSeq, count)`）：新条目入堆，条目 lastSeq
 * 更新时旧堆项自然过期，evict 时从堆顶跳过过期项——O(log n) 淘汰，替代全表线性扫描。
 * 第一优先级是 **count 分层**（见 {@link evictionTier}）：`count===1` 的一次性短语先于
 * `count>=2` 的条目出局；分层内部才按 lastSeq 最旧先走。
 *
 * 持久化（可选）：构造时传入 {@link HotnessChangeHook}，表在每次记账/淘汰时
 * 上报变更，由 `hotness-store` 合并落盘；重启后经 {@link restoreEntry} 恢复频次。
 * @module dsh-suggest-ghost/hotness
 */

import type { SessionEvent } from '@deepseek-ai/dsh-session';
import type { SuggestGhostHotEntry } from './domain.js';

/** 单条候选文本最大长度：超过视为系统注入/超大粘贴，不进热表。 */
export const HOT_TEXT_MAX_CHARS = 2000;

/**
 * 热表条目数上限的**默认值**：超过后按 {@link evictionTier} 分层淘汰（先一次性短语、
 * 再分层内最久没出现的；固定条目不参与），
 * 防的是长驻进程内存与落盘规模无限增长。真实可调项是 `hotnessMaxEntries`
 * （设置卡片「历史前缀补全」分区），本常量只是它的默认值与取不到配置时的兜底。
 *
 * 区间与默认值的依据是实测，不是整数偏好：
 *  - **每条落盘 ≈362 B**（真档案 `~/.dsh/storages/suggest_ghost_hotness.json`
 *    2000 条 / 707 KB 实测；早期注释里的「≈230 B / 2000 条 461,344 B」是另一台
 *    机器上一份更短的档案，不具代表性——中位文本 17 字符、均值 91 字符）。
 *  - 存储域每次写都是 **全量重写 + fsync + 目录 fsync**
 *    （`dsh-storage-json` 的 `writeAtomic`），flush 时机是回合结束。
 *  - **#152 之后单条与整档都便宜了**：只落盘 `count>=2` 或固定的条目（真档案
 *    204 条 / 12 KB），value 也不再重复一份正文 ⇒ 同一份档案的每回合 I/O 约降 5 倍。
 *    ⇒ 下面那条「上界 10000」的推导基于**改动前**的代价，现在这个数偏保守；
 *    要不要抬它是**另一个单子**（且客户端侧 4096 的归一化缓存会是下一个瓶颈），
 *    本单不改区间。
 *  - 下界取 50 = 热度面板的 top-K，再小面板就会显示得比表还多；
 *  - 上界取 10000 是为了把「每回合 I/O」压在个位数 MB 内，而不是为了留得住更多短语
 *    —— 调大上限只是让**更久以前**的说法留在表里，不改变「什么会被计进热度」。
 */
export const HOT_TABLE_MAX_ENTRIES = 2000;

/** `hotnessMaxEntries` 的下界：等于热度面板的 top-K（50）。 */
export const HOT_TABLE_MIN_ENTRIES = 50;

/** `hotnessMaxEntries` 的上界：受每回合全量重写的 I/O 约束，见上面那段。 */
export const HOT_TABLE_MAX_ENTRIES_LIMIT = 10000;

/** 单条用户文本的热度记账。 */
interface HotEntry {
  /** 累计跨会话出现频次。 */
  count: number;
  /** 最近一次出现的事件 seq（跨会话越大越新）。 */
  lastSeq: number;
  /** 用户固定：不参与任何淘汰，snapshot 恒置顶（热度管理 UI 可切换）。 */
  pinned: boolean;
}

/**
 * 热度变更回调（持久化的脏标记来源）：entry 非空为记账/频次更新（携带最新
 * 记账值），null 为淘汰删除。恢复路径（restoreEntry 的插入）不上报——数据本
 * 就来自持久层，回写是纯浪费。
 */
export type HotnessChangeHook = (
  text: string,
  entry: Readonly<{ count: number; lastSeq: number; pinned: boolean }> | null,
) => void;

/** 单条热度管理操作（管理面板经 `_ops` 反向通道送达 host）；定义在 domain.ts（client 共享）。 */
export type { HotnessOp } from './domain.js';

/**
 * 条目的**淘汰层级**：`0` = 只出现过一次的一次性短语，`1` = 出现过两次以上的
 * 反复使用条目。越小越先被淘汰。
 *
 * 这是淘汰的**第一优先级**，也是 #152 那个生产事故的修复点：修复前比较键是
 * `(seq, count)` —— seq 先行、count 只在其上做同 seq 的次级排序，于是
 * `restoreEntry` 把所有恢复条目的 lastSeq 统一设为 `-∞` 之后，任何 live 条目
 * （seq ≥ 0）都比全部存量条目「新」，每句一次性新话都优先吃掉存量条目。
 * 真档案实测：说完 3000 句一次性新话，202 条 count>=2 的存量条目幸存 **0** 条；
 * 分层后 202 条全数 Survivor。
 *
 * ⚠️ 这是 **count 分层**，不是「全局 count 优先」：`count>=2` 内部仍然纯按
 * lastSeq 淘汰，最近性在层内必须继续有效。
 */
export function evictionTier(count: number): 0 | 1 {
  return count >= 2 ? 1 : 0;
}

/**
 * 按 `(seq, count)` 字典序升序的最小堆（lazy-deletion），**只装一个 tier 的条目**。
 *  - 第一优先级：`seq` 升序（同层内老的先淘汰）
 *  - 第二优先级：`count` 升序（同 `seq` 时低频次先淘汰）
 *
 * 为什么按 tier 分成两个堆而不是一个 `(tier, seq, count)` 堆：
 * 淘汰的候选选择是**两轮**的（先 tier=0，只在无候选时才退到 tier=1，见
 * {@link // TABLE.evictLeastRecent}）。一个堆只能弹「全局最小」那条；当它是 tier=1
 * 时，tier=0 的候选已经用尽——但堆顶下面还压着别的 tier=1 条目，且那些 tier=0 的
 * 陈旧堆项（已升层）也会被一并丢弃。分成两个堆之后，每个堆的堆顶就是**该层的**最旧者，
 * 两轮的语义与「第一轮没有候选」这个条件都能直接表达，不需要靠「先弹出一条 tier=1
 * 再塞回去」（lazy 堆塞回去会再脏一次，且塞回去的那条必须重算 tier）。
 *
 * 恢复条目全部 `seq = -∞`，但它们在自己的层里排队——所以高层的存量条目不会被 live
 * 的一次性短语直接冲掉（判据见 `hotness-evict-tier-smoke.mjs` 第 ⑥ 组与第 ⑬ 组）。
 * pop 时由调用方校验条目是否仍是当前值（seq 与 tier 都一致），过期的旧版本堆项被
 * 丢弃后继续弹。仅用于找「淘汰优先级最高」的候选，不需要 decrease-key。
 */
export class MinSeqHeap {
  private readonly heap: Array<{ readonly text: string; readonly seq: number; readonly tier: number; readonly count: number }> = [];

  /** 压入一条（可重复压入同 text 的新版本；旧版本在 pop 时惰性跳过）。 */
  push(text: string, seq: number, tier: number, count: number): void {
    const node = { text, seq, tier, count };
    this.heap.push(node);
    let i = this.heap.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.compare(this.heap[parent]!, node) <= 0) break;
      const parentNode = this.heap[parent]!;
      const childNode = this.heap[i]!;
      this.heap[parent] = childNode;
      this.heap[i] = parentNode;
      i = parent;
    }
  }

  /**
   * 弹出本堆里淘汰优先级最高（(seq, count) 最小）的堆项；跳过已被 {@link validator}
   * 判为过期的项。
   * @param validator - (text, seq, tier) => boolean；返回 false 的堆项视为陈旧版本，
   * 直接丢弃（它对应的条目要么已删除、要么 lastSeq 已推进、要么 **count 跨过了 tier
   * 边界**——最后这条不能用堆里的 count 反推，必须拿表内当前值重新算）。
   */
  popValid(
    validator: (text: string, seq: number, tier: number) => boolean,
  ): { readonly text: string; readonly seq: number } | undefined {
    while (this.heap.length > 0) {
      const top = this.heap[0]!;
      const last = this.heap.pop()!;
      if (this.heap.length > 0) {
        this.heap[0] = last;
        let i = 0;
        const n = this.heap.length;
        for (;;) {
          const l = 2 * i + 1;
          const r = l + 1;
          let smallest = i;
          if (l < n && this.compare(this.heap[l]!, this.heap[smallest]!) < 0) smallest = l;
          if (r < n && this.compare(this.heap[r]!, this.heap[smallest]!) < 0) smallest = r;
          if (smallest === i) break;
          const smallestNode = this.heap[smallest]!;
          const node = this.heap[i]!;
          this.heap[smallest] = node;
          this.heap[i] = smallestNode;
          i = smallest;
        }
      }
      if (validator(top.text, top.seq, top.tier)) return top;
    }
    return undefined;
  }

  /**
   * 复合比较：`seq` 升序，同 `seq` 按 `count` 升序（堆内只有同一 tier 的条目，
   * 所以不需要也比不了 tier）。
   *
   * ⚠️ 逐字段用 `<` / `>` 比较，**不要写成 `a.seq - b.seq`**：恢复条目的 seq 是
   * `-∞`，而 `-∞ - (-∞)` 是 `NaN`，`NaN <= 0` 为假 ⇒ 上浮循环不会提前 break，
   * 同 seq 的堆项会互相越位，堆序被破坏（实测表现为恢复条目被淘汰的顺序完全随机）。
   * 恢复条目在同一层里是大量并列 -∞ 的，这条错法直接毁掉「层内按 lastSeq 最旧先走」。
   */
  private compare(
    a: { readonly seq: number; readonly count: number },
    b: { readonly seq: number; readonly count: number },
  ): number {
    if (a.seq !== b.seq) return a.seq < b.seq ? -1 : 1;
    if (a.count !== b.count) return a.count < b.count ? -1 : 1;
    return 0;
  }

  get size(): number {
    return this.heap.length;
  }
}

/**
 * 一份被记忆化的 `snapshot(limit)` 结果。
 *
 * 判据是**两个**字段而不是一个：`limit`（同一个表、两个不同的 K 各自要一份，见
 * {@link HotnessTable.snapshot}）与 `rev`（表内容版本，见 {@link HotnessTable.touch}）。
 * 两者任一不同就重算——这正是「拷贝只发生在表真的变了之后」这句话的可执行形态。
 */
interface SnapshotMemo {
  readonly limit: number;
  readonly rev: number;
  readonly value: readonly SuggestGhostHotEntry[];
}

/**
 * 记忆化格数上限。**1 格不够**：推送路径用 `historySnapshotCap()`（= `historyMaxEntries`），
 * 回合里用 `turnCfg.historyMaxEntries`，两者默认同值但**可被设置改成不同值**；只留 1 格
 * 时它们会互相踢掉，等于每次调用都重算（缓存形同不存在）。**不设更多**：格数无限增长
 * 就是「按 limit 的记忆化表」变成内存泄漏的新入口，而真实调用点的 K 只有两个量级。
 */
export const SNAPSHOT_MEMO_SLOTS = 2;

/** 跨会话频次与最近性都保留（按 count 降序、lastSeq 降序取 top-K）。 */
export class HotnessTable {
  private readonly table = new Map<string, HotEntry>();
  /**
   * 表内容的**版本号**：每一次让 `snapshot()` 结果可能不同的改动都 +1（{@link touch}）。
   *
   * ## 为什么必须有它（不写就是静默陈旧，比性能退化糟得多）
   * `snapshot()` 现在按 `(limit, rev)` 记忆化 ⇒ 只要有一条改动路径**漏了**递增，
   * 表现就是「热表已经变了，推送还是旧的那一份」，而且**一声不响**：没有异常、
   * 没有日志，界面上像是用户的操作没生效。这类静默 bug 是本仓反复付学费的形状
   * （#179 的「点了没反应」就是）⇒ 判据不能只写「有缓存」，必须**逐个入口**断言
   * 「改完再取快照必须是新引用」，见 `scripts/hotness-snapshot-memo-smoke.mjs` 第 ⑤ 组
   * （逐入口）与第 ⑦ 组（源码级接线扫描）。
   *
   * ## 为什么是「每次写表都 +1」而不是「只在这几个公开方法末尾 +1」
   * 表的唯一真源是 `table`（Map）与条目里的 `count/lastSeq/pinned`。**所有**改动它们的
   * 语句收在少数几处（`recordUserText` / `restoreEntry` / `setPinned` / `deleteEntry` /
   * `clearAll` / `evictLeastRecent`），每一处紧跟一次 `touch()`。于是不变量是
   * 「Map 变了 ⇒ rev 变了」，而不是「我记得的那几个入口都 +1 了」——后者漏一个新的
   * 淘汰分支（比如给 `trimToCap` 加第三条退出路径）就会静默失效，前者漏不掉。
   */
  private rev = 0;
  /**
   * 最近两份 `snapshot(limit)` 的结果（LRU，格数上限见 {@link SNAPSHOT_MEMO_SLOTS}）。
   *
   * `rev` 一变，两格全部作废（不必逐个清：命中判据里带 `rev` 比较，
   * 旧格的 `rev` 自然对不上）。**故意不按 rev 清空**：清空要遍历，而命中判据
   * 里那一次整数比较更便宜，且不会漏掉任何一格。
   */
  private readonly snapshots: SnapshotMemo[] = [];
  /** 每个会话最近一条已入表文本（trim 后）：同会话相邻重复不再计入频次。 */
  private readonly lastTextBySession = new Map<string, string>();
  /**
   * 两个按 `lastSeq` 的最小堆，**各自只装一个 tier**（lazy-deletion）：
   * `heaps[0]` = 一次性短语（`count===1`），`heaps[1]` = 反复使用的条目（`count>=2`）。
   * 淘汰先弹 `heaps[0]`，只有在它没有有效候选时才弹 `heaps[1]`（见 {@link evictLeastRecent}）。
   */
  private heaps: [MinSeqHeap, MinSeqHeap] = [new MinSeqHeap(), new MinSeqHeap()];

  /**
   * 「本次插入暂时豁免」：饱和回退里，第一轮（tier=0）要**排除刚插入的那条**。
   *
   * 为什么必须有这个字段（不做就会死锁，实测过）：表被 `count>=2` 占满时，新插入的
   * 一次性短语是表里**唯一**的 tier=0 候选 —— 如果不排除它，`trimToCap()` 第一轮就会
   * 把它自己踢掉，于是它 count 永远停在 1、永远升不了层、下一句同样进不来。
   * 排除之后第一轮无候选，回退到第二轮踢 tier=1 里最旧的那条，新短语才真正占到位置。
   *
   * 只在**当前这一次** `trimToCap()` 内有效（插入路径置位、finally 里立刻清空），
   * 所以它不是一个持久的「保护名单」，不会让条目长期免于淘汰。
   */
  private pendingNewcomer: string | undefined;


  /** 变更回调（持久化脏标记来源）；缺省为纯内存用法。 */
  private readonly onChange: HotnessChangeHook | undefined;
  /**
   * 「这条文本是否被忽略」的**判定钩子**（缺省 = 没有忽略表）。
   *
   * **为什么闸必须开在记账这一侧**（本单的核心判据）：删掉热表条目之后，
   * 用户只要**再打一次那句话**，`recordUserText` 就会把它以 `×1` 重新收进表里
   * （实测：同会话隔一句、或换个会话，都是 `×1` 回来）。于是「删掉」变成一个
   * 只在下次输入前有效的临时状态，而用户的理解是永久的。
   * 这一侧不设闸，另外两处（候选过滤、热表删除）都会在下一次输入后失效。
   *
   * 传**钩子**而不是构造时拷一份快照：忽略表在进程内可变，快照会让「刚按下的忽略」
   * 在下一句输入前不生效 —— 而那个窗口正好是最容易被观察到的（删完立刻再打一次）。
   *
   * ⚠️ 形状是**谓词**而不是 `ReadonlySet<string>`：判据本体（含归一化比对）住在
   * `forget.ts`，本文件是宿主编译单元（`tsconfig.json` 的 NodeNext 只认 `.js`
   * 说明符），而 `forget.ts` 依赖 `text-match.js`。若这里 `import` 它，那么
   * `scripts/hotness-consume-smoke.mjs` / `hotness-persist-smoke.mjs` 这类
   * **用 `--experimental-strip-types` 直载 `src/hotness.ts`** 的冒烟会当场
   * `ERR_MODULE_NOT_FOUND`（Node 的 strip-only 模式不做 `.js → .ts` 回退，本仓
   * 已在 `src/client/history.ts` 上踩过同一条）。注入谓词让本文件继续保持**零宿主依赖**，
   * 而「什么算被忽略」仍然只有 `forget.ts` 一份实现。
   */
  private readonly isIgnored: ((text: string) => boolean) | undefined;

  /**
   * 条目数上限：构造时注入的**求值器**，或省略后用 `HOT_TABLE_MAX_ENTRIES`。
   *
   * 传函数而不是数值，是因为这个上限是设置项：用户在设置页改完就该生效，
   * 而热表是长驻对象。传数值的写法要么在每次改配置时重建热表（丢掉 `lastTextBySession`
   * 的相邻去重状态，后果是同一句重发被计两次），要么读到一个过期的数。
   */
  private readonly maxEntries: (() => number) | undefined;

  constructor(
    onChange?: HotnessChangeHook,
    isIgnored?: (text: string) => boolean,
    maxEntries?: () => number,
  ) {
    this.onChange = onChange;
    this.isIgnored = isIgnored;
    this.maxEntries = maxEntries;
  }

  /** 当前生效的条目数上限。取到非法值（NaN / 小于下界）时退回默认值，不静默变成 0。 */
  cap(): number {
    const n = this.maxEntries?.();
    return Number.isFinite(n) && (n as number) >= HOT_TABLE_MIN_ENTRIES
      ? Math.floor(n as number)
      : HOT_TABLE_MAX_ENTRIES;
  }

  /**
   * 把表收敛到当前上限（用户**调小**时调用；记账路径上不需要，那里每进一条就淘汰一次）。
   *
   * 淘汰顺序与记账时一致：先一次性短语（`count===1`），层内最久没再出现的先走；
   * 层内用尽的才动 `count>=2` 的条目。固定条目多于上限时
   * 表会**留在上限之上**——这是「固定 = 不参与淘汰」这条语义的必然结果，
   * 不是漏洞；卡片上的「固定」就是用户显式说"这句我要留着"。
   *
   * @returns 本次淘汰的条目数
   */
  enforceCap(): number {
    return this.trimToCap();
  }

  /**
   * 把表内容收敛到当前上限，返回淘汰条数。
   *
   * 为什么是 **while** 而不是原来那句「进一条踢一条」：上限变成可调项之后，
   * 用户从 2000 调到 50 时表里可能有 2000 条，踢一条等于什么都没做——
   * 表会永远停在新上限之上（每进一条踢一条，净变化 0）。这条判据由
   * `scripts/hotness-cap-smoke.mjs` 第 ④ 组钉住。
   *
   * 「无进展即停」是必需的退出条件：固定条目不参与淘汰，所以固定数 ≥ 上限时
   * 表会合法地留在上限之上（那是「固定」语义的必然结果，不是漏洞）。
   *
   * ⚠️ **版本号在这里不动**：本方法只做淘汰判定，真正删条目发生在
   * {@link evictLeastRecent}，那里已经 `touch()`。在这里再加一次不会错，
   * 但会变成「同一笔改动 +2」，让版本号与改动条数失去对应关系（排障时无益）。
   */
  private trimToCap(): number {
    const limit = this.cap();
    let dropped = 0;
    while (this.table.size > limit) {
      const before = this.table.size;
      this.evictLeastRecent();
      if (this.table.size === before) break;
      dropped += before - this.table.size;
    }
    return dropped;
  }

  /**
   * 标一次「表内容变了」：`snapshot()` 的结果缓存随之作废（见 {@link rev}）。
   *
   * 调用点必须是**真的改了** `table` 的地方。判据（本仓的「无声陈旧」预防）：
   * 一次 `touch()` 漏掉的后果是推送永远停在旧快照上，因此每处加完都要能在
   * `hotness-snapshot-memo-smoke.mjs` 的 ④ 组里找到对应的一行断言。
   */
  private touch(): void {
    this.rev += 1;
  }

  /**
   * 记账一次出现：同一会话内与上一条相邻重复的文本不再累计频次
   * （同一时刻重发 / 回放重复派发不应虚增热度）；跨会话的再次出现正常累计。
   *
   * ⚠️ **忽略表命中时直接不计账**（见 `ignored` 字段的注释）：这条闸是「删掉之后
   * 不会再复活」的唯一保证。位置在**去重判据之后、写表之前**——
   *   - 放在去重之前：`lastTextBySession` 不会更新 ⇒ 同一通话再说一次仍会被视作
   *     「没说过」，与真实语义相反；
   *   - 放在写表之后：已经 `set` 进去了，只能再删一次，等于每次都要多一次变更上报。
   * 现在这个位置让「相邻去重」保持原样、被忽略的文本连一次 `onChange` 都不产生。
   */
  recordUserText(text: string, seq: number, sessionId?: string): void {
    const clean = text.trim();
    if (clean === '') return;
    const sessionKey = sessionId ?? '';
    // 同会话相邻重复（同一时刻重发）只计一次频次，也不推进最近性。
    if (this.lastTextBySession.get(sessionKey) === clean) return;
    if (this.isIgnored !== undefined && this.isIgnored(clean)) {
      // 仍要推进「本会话最后一句」：否则被忽略的这句会被下一句的相邻去重反复比对，
      // 而它的语义就是「用户确实说过这句」——只是不该再被补全。
      this.lastTextBySession.set(sessionKey, clean);
      return;
    }
    this.lastTextBySession.set(sessionKey, clean);
    const prev = this.table.get(clean);
    if (prev === undefined) {
      const entry: HotEntry = { count: 1, lastSeq: seq, pinned: false };
      this.table.set(clean, entry);
      this.touch(); // 表内容变了：让 snapshot 缓存作废（见 rev / touch 的注释）
      // 内存界限：按淘汰优先级踢掉一条（长驻进程不至于无限增长）。
      // ⚠️ **先收敛、再入堆**，且收敛期间这条新条目**不在任何堆里**：
      // 否则表已满且全被 `count>=2` 占住时，它是表里唯一的 tier=0 候选，会被自己踢掉
      // ⇒ count 永远停在 1 ⇒ 永远升不了层 ⇒ 表永久冻结（实测过，见 `evictLeastRecent`）。
      // 不能改成「入堆 + 在候选选择里排除它」：`popValid` 对排除项的处理是**丢弃**，
      // 它的堆项会被当成陈旧项扔掉，之后这条条目就再也不在堆里了（永远轮不到被淘汰，
      // 等于漏出一次内存）。先收敛再入堆，两个问题一起没有。
      this.pendingNewcomer = clean;
      try {
        this.trimToCap();
      } finally {
        this.pendingNewcomer = undefined;
      }
      this.pushHeap(0, clean, entry.lastSeq, 1);
      this.onChange?.(clean, entry);
      return;
    }
    // ⚠️ 这个分支有两个**互相独立**的入堆条件，别把它们合并：
    //   (1) `lastSeq` 前进 —— 最近性变了，旧堆项的 seq 已不代表它；
    //   (2) **`tier` 跨过边界**（count 从 1 涨到 2）—— 此时它从「一次性短语」升进
    //       受保护的层，堆里那条 tier=0 的旧版本会把它按一次性短语淘汰掉。
    //   (2) 与 seq 无因果关系：跨会话的 seq 不可比，B 会话 seq=3 打到 A 会话的
    //   seq=5 条目上时 count 涨到 2 但 seq 不前进。只判 (1) 是错的（lead 实测过）。
    const tierBefore = evictionTier(prev.count);
    prev.count += 1;
    const tierAfter = evictionTier(prev.count);
    const seqAdvanced = seq > prev.lastSeq;
    if (seqAdvanced) prev.lastSeq = seq;
    // lazy 更新：新版本入堆；旧版本在 evict 时经 validator 判过期
    // 惰性丢弃（只保留「seq 与表内当前 lastSeq 一致、且 tier 与表内当前 count 一致」的版本）。
    if (seqAdvanced || tierBefore !== tierAfter) {
      this.pushHeap(tierAfter, clean, prev.lastSeq, prev.count);
    }
    this.touch(); // count 与 lastSeq 都是排序键：改完再取快照必须是新引用
    this.onChange?.(clean, prev);
  }

  /**
   * 恢复一条持久化条目（重启后由 `hotness-store` 回放持久层记录时调用）：
   *  - 表内尚无该文本 → 以恢复频次插入；lastSeq 取 -∞（「比任何活事件都旧」）：
   *    seq 是会话内单调号，跨会话本就不可比；恢复条目排到**自己 tier 的**最末，
   *    下一次真实出现（live seq > -∞）自然把 lastSeq 推进到正常轨道。
   *    ⚠️ 它们同处 `-∞` 但**不同 tier**：`count>=2` 的存量条目不会被 live 的
   *    一次性短语挤掉——这是 #152 生产事故的修复点（修复前它们全部并列在
   *    同一个 seq 维度上，被每句新话逐个吃掉）。
   *  - 表内已有（open 异步窗口内 live 事件先到）→ 频次合并（live + 持久），
   *    lastSeq 保持 live 值，并上报变更（合并值待落盘）。合并可能让 count 跨过
   *    tier 边界（1 → ≥2），此时也必须补一条新堆项，否则合并后的条目在堆里
   *    还挂着 tier=0 的旧版本，会被当成一次性短语淘汰。
   * 插入不触发 onChange（数据来自持久层，回写纯浪费）；容量溢出走常规淘汰。
   */
  restoreEntry(text: string, count: number, pinned = false): void {
    const clean = text.trim();
    if (clean === '' || !Number.isInteger(count) || count < 1 || clean.length > HOT_TEXT_MAX_CHARS) return;
    const prev = this.table.get(clean);
    if (prev === undefined) {
      const entry: HotEntry = { count, lastSeq: Number.NEGATIVE_INFINITY, pinned };
      this.table.set(clean, entry);
      this.touch();
      // ⚠️ 恢复路径**不给**「不自己踢自己」的豁免（与 `recordUserText` 有意不同）：
      // 回放是批量重建，条目来自持久层、数量由盘上决定；某条 count=1 的存量条目在
      // 表已满时排不上位置（它是 -∞，本就最旧），就地退回是既有语义，也保留了
      // 「满了就踢最旧的那条」的可预测性。豁免存在的唯一理由是防**死锁**
      // （新短语把自己踢掉 ⇒ count 永远停在 1 ⇒ 表冻结），而恢复条目下一句真实
      // 出现时会走 `recordUserText`，那条路径上有豁免。
      this.pushHeap(evictionTier(count), clean, entry.lastSeq, count);
      this.trimToCap();
      return;
    }
    const tierBefore = evictionTier(prev.count);
    prev.count += count;
    const tierAfter = evictionTier(prev.count);
    // 持久层的固定标记以「或」合并：任一侧固定即保持固定（用户显式操作不因合并丢失）。
    if (pinned && !prev.pinned) prev.pinned = true;
    if (tierBefore !== tierAfter) {
      this.pushHeap(tierAfter, clean, prev.lastSeq, prev.count);
    }
    this.touch(); // 合并改了 count（排序键）与可能改了 pinned：快照必须换引用
    this.onChange?.(clean, prev);
  }

  /**
   * 管理操作：设置固定标记。仅固定状态变化时上报变更并返回 true；
   * 文本不在表内为 no-op（固定的对象必须是已存在的热度条目）。
   */
  setPinned(text: string, pinned: boolean): boolean {
    const entry = this.table.get(text.trim());
    if (entry === undefined || entry.pinned === pinned) return false;
    entry.pinned = pinned;
    this.touch(); // 固定标记进快照（恒置顶），变了就必须是新快照
    this.onChange?.(text.trim(), entry);
    return true;
  }

  /** 管理操作：删除条目（含持久层经 onChange(null) 同步）。文本不在表内为 no-op。 */
  deleteEntry(text: string): boolean {
    const clean = text.trim();
    if (!this.table.delete(clean)) return false;
    this.touch();
    this.onChange?.(clean, null);
    return true;
  }

  /**
   * 管理操作：手工新增一条候选。表内已有该文本时只按需补固定标记（频次
   * 不虚增——它统计的是真实输入）；新条目 count=1、lastSeq=-∞（排到**一次性
   * 短语这一层**的最末，真实再出现时被 live seq 推进并升层），命中常规容量
   * 淘汰（除非调用方传了 pinned —— 手工新增默认就是固定的）。
   */
  addEntry(text: string, pinned = false): boolean {
    const clean = text.trim();
    if (clean === '' || clean.length > HOT_TEXT_MAX_CHARS) return false;
    const prev = this.table.get(clean);
    if (prev === undefined) {
      const entry: HotEntry = { count: 1, lastSeq: Number.NEGATIVE_INFINITY, pinned };
      this.table.set(clean, entry);
      this.touch();
      // 与 `recordUserText` 的新条目分支同一顺序（先收敛、再入堆），理由见那段注释。
      this.pendingNewcomer = clean;
      try {
        this.trimToCap();
      } finally {
        this.pendingNewcomer = undefined;
      }
      this.pushHeap(0, clean, entry.lastSeq, 1);
      this.onChange?.(clean, entry);
      return true;
    }
    return this.setPinned(clean, pinned || prev.pinned);
  }

  /** 管理操作：清空全表（持久层经 onChange(null) 同步删除）。返回删除条数。 */
  clearAll(): number {
    const texts = [...this.table.keys()];
    for (const text of texts) {
      this.table.delete(text);
      this.onChange?.(text, null);
    }
    if (texts.length > 0) this.touch(); // 空表清空是 no-op，不顶版本号（否则记忆化会被无变化的调用打散）
    return texts.length;
  }

  /**
   * 淘汰**一个**条目，候选选择是**两轮**的：
   *
   * 1. **第一轮**：`count===1` 且未固定的一次性短语，按 `lastSeq` 最旧先走。
   *    这正是 #152 的核心语义：一次性短语先于反复使用的条目出局。
   *    这一轮里**排除刚插入的那条**（{@link pendingNewcomer}）——否则表已满且
   *    全被 `count>=2` 占住时，新短语会「自己踢自己」，永远进不来。
   * 2. **第二轮**（**仅当第一轮没有任何候选**）：`count>=2` 且未固定，同样 `lastSeq`
   *    最旧先走。这轮是**饱和回退**，见下。
   *
   * ## 为什么需要第二轮（死锁实测）
   * 只做第一轮时，一张全部被 `count>=2` 占满的表（`size` 已到 cap）会**冻结**：
   * 新短语只能以 `count=1` 进来，而它在 tier=0 里是唯一的候选 ⇒ 被自己挤掉 ⇒
   * count 永远停在 1 ⇒ 第二次出现时走同一条路径 ⇒ **永远升不了层**。实测 cap=50、
   * 表内 50 条 tier=1 时，连说 5 句新话，5 句全被自己淘汰，表内一条都没变。
   *
   * 可达性（真档案 `count>=2 或 pinned` 有 **204 条**）：cap ≥ 300 时永远有空位、
   * 死锁不可达；cap ≤ 204 时可达。而 `hotnessMaxEntries` 的区间下界正是 50，
   * 「用户把上限调小到 50/100/200」是设置卡片上的常规操作，不是边角。
   *
   * ## 为什么这样安全（反向对照判据是安全绳）
   * 第二轮只在**第一轮完全没有候选**时才发生。非饱和时（表里还有任何一条未固定的
   * 一次性短语），tier=1 永远轮不到被踢 ⇒ #152 修复的那条性质（202/202 存活）
   * 原样保留。这条边界由 `scripts/hotness-evict-tier-smoke.mjs` 的 ⑬ 组反向对照
   * 钉住：一旦把回退写成「无条件」（不管有没有 tier=0 都踢 tier=1），那格必红。
   *
   * 固定条目不参与任何一轮（用户显式说「这句我要留着」）。
   */
  private evictLeastRecent(): void {
    // 三轮，顺序是判据本身：
    //  1. tier=0 且**不是刚插入的那条** —— 正常的一次性短语淘汰；
    //  2. tier=1 —— 饱和回退（表里除刚插入这条之外没有 tier=0 可踢时才走到这里）；
    //  3. **刚插入的那条自己** —— 连 tier=1 也没有可踢的（例如固定数已超过上限）时，
    //     新短语本来就没有立足之地，宁可把它退回去，也不让表越过「固定数 + 1」继续长。
    //     这一步是**既有行为**（「进一条踢一条」的旧语义在固定数 > 上限时就是这个
    //     结果，见 `hotness-cap-smoke` 第 ⑧ 组），少了它表会在每次记账时多留一条新人。
    //     ⚠️ 按**身份**判而不是再从堆里弹：第一轮已经把这个新人的堆项当陈旧项弹掉并
    //     丢弃了（堆里不会再留它），从堆里找是找不到的。
    const victim = this.pickVictim(0) ?? this.pickVictim(1) ?? this.pendingNewcomerVictim();
    if (victim !== undefined) {
      this.table.delete(victim.text);
      this.touch(); // 淘汰也是「表变了」：snapshot 必须换引用
      this.onChange?.(victim.text, null); // 淘汰 → 持久层同步删除
    }
    // lazy 堆会随每次 lastSeq 更新累积陈旧版本；远超过表内条目数时压缩一次，
    // 防止同文本反复出现导致堆无限膨胀（长期驻留进程的内存保护）。
    // 堆被**整轮弹空**时也要重建：`popValid` 会把被判陈旧的项直接丢掉，所以
    // 「表里全是固定条目」这种一轮零进展的局面会把堆清空 —— 之后再 push 只有新条目，
    // 堆里就再也没有可竞争的项了（固定豁免的另一面，必须靠重建把其余条目放回去）。
    this.maybeCompactHeaps();
  }

  /** 第三轮的唯一候选：刚插入的那条（若还在表内且未固定）。见 {@link evictLeastRecent}。 */
  private pendingNewcomerVictim(): { readonly text: string; readonly seq: number } | undefined {
    const text = this.pendingNewcomer;
    if (text === undefined) return undefined;
    const entry = this.table.get(text);
    if (entry === undefined || entry.pinned) return undefined;
    return { text, seq: entry.lastSeq };
  }

  /**
   * 从某个层的堆里取一个有效候选；没有则返回 undefined。
   *
   * validator 的三条判据都必需：
   *  - `lastSeq` 与堆项一致（否则是这条条目更早版本留下的陈旧项）；
   *  - `tier` 与表内当前 `count` 重算的一致（不能相信堆项里那份快照：`count` 无条件
   *    +1，而 push 只在 seq 前进或 tier 跨边界时发生，于是跨会话合并会留下
   *    「表内 tier=1、堆里 tier=0」的项 —— 只比 seq 就会把已升层的条目当成一次性短语淘汰）；
   *  - `!pinned`（固定条目不参与淘汰）。
   * 第一轮额外排除 {@link pendingNewcomer}。
   */
  private pickVictim(
    tier: 0 | 1,
    includeNewcomer = false,
  ): { readonly text: string; readonly seq: number } | undefined {
    return this.heaps[tier].popValid((text, seq, nodeTier) => {
      const entry = this.table.get(text);
      if (entry === undefined || entry.lastSeq !== seq || entry.pinned) return false;
      if (evictionTier(entry.count) !== nodeTier) return false;
      if (tier === 0 && !includeNewcomer && text === this.pendingNewcomer) return false;
      return true;
    });
  }

  /**
   * lazy 堆的**膨胀闸**：陈旧版本累积到远超过表内条目数时就重建一次。
   *
   * ⚠️ 这里是**既有内存泄漏的修复点**（Gitea #152 续单里查出来的，与分层淘汰无关）：
   * 之前这段判据只在 {@link evictLeastRecent} 的末尾执行，而那个方法**只在表已超上限时**
   * 才被调用（`trimToCap` 的 while 循环）。于是表一装满、之后又被删到上限以下时，
   * 堆会永久失去压缩机会。实测（main 分支同款代码）：
   *
   *   cap=2000，10 条短语 × 5 万轮记账 ⇒ 表里 10 条、**堆里 50 万个节点**；
   *   500 条短语 × 150 万次记账 ⇒ **堆 150 万节点、内存 +148.9 MB**。
   *
   * 记账路径每次 `seq` 前进都会 push 一个新版本（lazy 更新，旧版本靠 pop 时判过期），
   * 所以「表不大、但同一批短语被反复说」是**长驻进程的常态**，不是边角形态。
   * 现在改由 {@link pushHeap} 每次入堆后都判一次 —— 判据本身没变，只是不再依赖
   * 「恰好发生了一次淘汰」这个前置条件。
   */
  private maybeCompactHeaps(): void {
    const heapSize = this.heaps[0].size + this.heaps[1].size;
    // 阈值：表条目数的 4 倍 + 64（常数项留给小表，避免 O(n) 重建过于频繁）。
    // 「堆被整轮弹空但表非空」也要重建：popValid 会把判为陈旧的项直接丢掉，所以
    // 「表里全是固定条目」这种一轮零进展的局面会把堆清空 —— 之后再 push 只有新条目，
    // 堆里就再也没有可竞争的项了（固定豁免的另一面，必须靠重建把其余条目放回去）。
    if ((heapSize === 0 && this.table.size > 0) || heapSize > this.table.size * 4 + 64) this.compactHeap();
  }

  /** 往指定层的堆里压一条，并顺手判一次膨胀闸（见 {@link maybeCompactHeaps}）。 */
  private pushHeap(tier: 0 | 1, text: string, seq: number, count: number): void {
    this.heaps[tier].push(text, seq, tier, count);
    this.maybeCompactHeaps();
  }

  /** 重建两个堆，只保留与表内当前 `(lastSeq, tier)` 一致的有效版本（O(表大小)）。 */
  private compactHeap(): void {
    for (const tier of [0, 1] as const) {
      const compact = new MinSeqHeap();
      for (const [text, entry] of this.table) {
        if (evictionTier(entry.count) !== tier) continue;
        compact.push(text, entry.lastSeq, tier, entry.count);
      }
      this.heaps[tier] = compact;
    }
  }

  /** 消费一条会话事件（仅处理真实用户发出的 user/message）；其余事件为空操作。
   * @param sessionId - 当前会话 id；传入以启用「同会话相邻去重」。 */
  consume(event: SessionEvent, sessionId?: string): void {
    if (event.type !== 'user/message') return;
    // `user/message` 事件是真 discriminated union：收窄后 event.data 即
    // UserMessage（content/source 必填）。只统计 source.kind === 'user' 的
    // 消息：系统注入（runtime 快照、system-reminder 等）虽以 user 角色入日志，
    // 但 source.kind 为 'plugin'，作为补全候选毫无意义，且巨型文本会挤占
    // top-K、撑大推送载荷。source 缺失的畸形载荷（旧日志/手写回放）直接跳过。
    const { source, content } = event.data;
    if (source === undefined || source.kind !== 'user') return;
    // 防御性长度上限：正常提示词远小于此；超长文本无法成为有效补全。
    const text = extractText(content);
    if (text === '' || text.length > HOT_TEXT_MAX_CHARS) return;
    this.recordUserText(text, event.seq, sessionId);
  }

  /**
   * 取 top-K（固定条目恒置顶，其余按频次降序、最近优先；K<=0 表示不限）。
   * 固定条目不计入排序竞争——管理面板与跨会话候选都保证先看到它们。
   *
   * ## 记忆化（Gitea #231 C）
   *
   * 这是热路径上**唯一**的全表操作：2000 条表实测 0.204–0.241 ms/次（全表拷贝 +
   * 两次 filter + sort），而调用点有 6 处，其中 `statePushOf` 那条是「每次推送」
   * （14 个调用点）。默认配置下推送载荷 22.9 KB、最坏 172 KB ⇒ 这份快照在长驻进程里
   * 被反复重算，而**表没变时它的内容一字不差**。
   *
   * 所以按 `(limit, rev)` 记忆化：表内容未变且 K 相同 ⇒ 返回**同一个引用**（实测
   * 100 次连续调用从 24.1 ms 降到 ≈0.01 ms）。`rev` 的维护口径见 {@link rev} 与
   * {@link touch}。
   *
   * ## 为什么返回值是冻结的（不是只靠 `readonly` 类型）
   *
   * 返回类型是 `readonly SuggestGhostHotEntry[]`，而 `readonly` 只在类型层：任何一处
   * `Array.prototype.push` / 元素字段赋值都会**就地污染**这份被复用的数组，下一次
   * 调用就把污点分发给所有人，且没有任何局部症状。
   * 现有调用点都是只读的（`src/index.ts:2158` 是 `[...p.hot]` 拷贝、`:2094` 的
   * `map` 只读、`projection.ts:62` 只持有引用、client 端只读），但「现在没人改」
   * 不是契约——本仓的价值就在于把这件事变成判据。
   * - 实测代价：2000 条 / 300 条返回值的 `Object.freeze` 是 **0.086–0.158 ms**，
   *   只在**重建**那一次付，命中缓存时**一分不付**；重建本来就比它贵（0.204 ms 起）。
   * - 因此冻结**不产生额外退化**：它是「拷贝只发生在表真的变了之后」那条收益的对价，
   *   且只在变更后第一次取快照时付一次。
   * - 元素也冻结（`pinned` 在元素上）：只冻数组挡不住 `snap[0].count = 99`。
   */
  snapshot(limit: number): readonly SuggestGhostHotEntry[] {
    // 命中判据只比两个整数，不做任何表遍历 —— 命中路径必须是「免费」的。
    for (const memo of this.snapshots) {
      if (memo.limit === limit && memo.rev === this.rev) return memo.value;
    }
    const entries = [...this.table.entries()]
      .map(([text, entry]) => ({ text, count: entry.count, lastSeq: entry.lastSeq, pinned: entry.pinned }));
    const pinned = entries.filter((e) => e.pinned);
    const rest = entries.filter((e) => !e.pinned)
      .sort((a, b) => b.count - a.count || b.lastSeq - a.lastSeq);
    const ranked = [...pinned, ...rest];
    const slice = limit > 0 ? ranked.slice(0, limit) : ranked;
    const value: readonly SuggestGhostHotEntry[] = Object.freeze(slice.map(({ text, count, pinned: isPinned }) =>
      Object.freeze(isPinned ? { text, count, pinned: true as const } : { text, count })));
    // 记忆化只留 `SNAPSHOT_MEMO_SLOTS` 格：满了就淘汰最旧插入的那一格（LRU 口径取
    // 「插入顺序」而不是「命中顺序」是够的 —— 真实调用点的 K 只有两个量级，
    // 而多记一次「最近用到」的簿记会在这条路径上引入可变状态，得不偿失）。
    if (this.snapshots.length >= SNAPSHOT_MEMO_SLOTS) this.snapshots.shift();
    this.snapshots.push({ limit, rev: this.rev, value });
    return value;
  }

  /** 当前跟踪的去重会话数（即不同用户消息数）。 */
  get size(): number {
    return this.table.size;
  }
}

/** 从内容块数组提取纯文本（与 client `textOf` 语义一致）。 */
function extractText(blocks: unknown): string {
  if (!Array.isArray(blocks)) return '';
  let out = '';
  for (const block of blocks) {
    if (typeof block !== 'object' || block === null) continue;
    const record = block as { type?: unknown; text?: unknown };
    if (record.type === 'text' && typeof record.text === 'string') out += record.text;
  }
  return out.trim();
}
