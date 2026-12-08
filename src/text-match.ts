/**
 * 文本比较的**唯一**归一化实现。
 *
 * ## 为什么必须有且只有一份
 *
 * 「这两条文本算不算同一条」这件事现在有**两个**读者，它们在两个不同的运行时里：
 *
 *  - **客户端**的历史前缀补全：草稿与历史条目比较前先归一化
 *    （`src/client/history.ts`，逐次按键都会跑，所以它自带缓存）；
 *  - **宿主**的重出判同：`regen` 产出的那条与「本回合已产出/已被拒的」那几条比，
 *    内容相同就丢弃并留痕 `regen-duplicate`（`src/index.ts` 的 `handleRegen`）。
 *
 * 两份实现的后果不是「重复代码」这么轻，是**判同口径分叉**，而且分叉在界面上长成
 * 最难查的那一族：宿主那份少折叠一次空白，用户就会看见一条「只差一个空格」的重出
 * 真的换了上去（客户端认定它没变）；宿主那份多做一次小写化，模型换一种大小写就被
 * 误判成复读而丢弃（用户看见「按了没反应」）。⇒ 这里钉的是**一条实现、两个引用**，
 * 由 `scripts/regen-smoke.mjs` 断言「全仓只有这一份归一化实现」。
 *
 * ## 说明符的坑（改引用方之前先读）
 *
 * 客户端侧的引用者（`src/client/history.ts`）必须写 `'../text-match.ts'`——**带 `.ts`**，
 * 不是宿主侧惯例的 `.js`：本仓有 8 条离线冒烟用 `--experimental-strip-types` 按 TS 源码
 * 直载 `history.ts`，而 Node 的 type-stripping **不做 `.js → .ts` 回退解析**（实测
 * `ERR_MODULE_NOT_FOUND`）。先例是 `src/client/accept-guard.ts` 的 `'./history.ts'`；
 * 白名单钉在 `scripts/client-import-surface-smoke.mjs`。代价是客户端诊断面多一条
 * `TS5097`（7 → 8），那是**授权的变化**：宁可多一条口径产物，也不留第二份实现。
 *
 * ## 依赖
 *
 * 零 import、零 DOM、零 I/O ⇒ 宿主图与客户端图都能引，离线冒烟能直载。
 *
 * @module dsh-suggest-ghost/text-match
 */

/**
 * 归一化缓存的容量上限。
 *
 * **必须有上限**：这个函数以前只在客户端跑，而客户端每次 settings 变更都
 * `clearNormalizeCache()` 把它清干净。现在宿主也调它（每回合至多 3 次判同比对），
 * 而宿主侧**没有**那个清理时机——一个长期运行的 headless 进程里，缓存会随会话里
 * 出现过的文本条数单调增长。取 4096 的理由不是「够用」，是它把上界钉成常数。
 *
 * ## 适用域：这个数字默认**不在**生效路径上
 *
 * 真实工作集是「历史环 ≤ 300 条 + 跨会话热度候选 ≤ `historyMaxEntries`（默认 50）」。
 * 默认配置下客户端一轮只归一化 350 条左右，离 4096 很远 ⇒ 淘汰分支**几乎不走**。
 * 只有用户把「最大历史条目」调大（或设 0 不限）**并且**开了跨会话搜索时，一轮的
 * 归一化条目才会超过 4096，那时这条淘汰策略才是热路径。别把 4096 读成「随时在生效」。
 *
 * ## 为什么不能「到点整体丢弃」（#152 的实测）
 *
 * 旧实现在 `size >= 4096` 时 `clear()` ⇒ 整库失效。调用方是**每一按键**把同一批
 * 候选全量归一化一遍（`src/client/history.ts` 的 `historySuggestion`，调用点
 * `src/client/index.ts` 约 2300 行），所以候选一旦超过 4096，**每轮都被清空，等于
 * 每按键全表重算**。同一份候选集（本机 Node 24）实测每按键耗时：
 *
 * | 候选条目 | 旧实现（整体清空） | 把上限放开后 |
 * |---|---|---|
 * | 3900 | 0.54 ms | 0.44 ms |
 * | **4100** | **3.42 ms** | 0.41 ms |
 * | 10000 | 8.98 ms | 1.26 ms |
 * | 20000 | — | 2.67 ms |
 *
 * 4100 那一行就是「掉崖」：不是平滑退化，是**一到 4096 就整库失效**。3.42 ms 是
 * 单次按键的净增量，落在打字高频事件里就是肉眼可见的卡顿（这个量级比磁盘 I/O 陡）。
 *
 * ## 为什么是「分批淘汰」而不是「留较新的一半」（这条有实测反驳，别改回去）
 *
 * 最自然的想法是「淘汰 Map 插入序里较旧的一半」，它确实保住了上界，也符合「新数据
 * 更该留」的直觉。**但对本调用方它是错的**：`historySuggestion` 每轮按**同一数组顺序**
 * 遍历同一批候选，缓存插入序 ≈ 扫描序。淘汰较旧一半删掉的正是下一轮**最先扫到**的
 * 那批；它们的 miss 又插到队尾，于是再挤掉你刚要扫的后半段 ⇒ 教科书式的循环扫描抖动。
 * 同一场景矩阵实测（MAX=4096，每轮全扫、40 轮取稳态）：
 *
 * | 策略 | 4100 条 | 10000 条 | 20000 条 |
 * |---|---|---|---|
 * | 旧实现 `clear()` | 0.00% | 0.00% | 0.00% |
 * | 淘汰最旧一半（直觉方案） | **0.00%** | **0.00%** | **0.00%** |
 * | 淘汰最新一半 | 49.95% | 20.48% | 10.24% |
 * | 淘汰最新 1 条（MRU） | **99.90%** | **40.90%** | **19.96%** |
 *
 * 「淘汰最旧一半」的命中率与 `clear()` 一样是 0 —— 等于换了写法没有换结果。MRU 则贴住
 * 理论上限 `NORMALIZE_CACHE_MAX / W`（4100 条时 4096/4100 ≈ 99.9%）。
 *
 * ## 那为什么不是纯 MRU：周期性「驱逐队首」
 *
 * 纯 MRU 有个已知退化：**新文本永远进不来**（每轮都淘汰刚插入的队尾，队首那批冻住）。
 * 实测它在一轮里有新文本加入、旧文本离开的「演化集合」下崩得很难看：
 * 每轮换 5% 时 0.0%（4100 条）、换 2% 时 13.9%——比 clear() 也就好一点。
 * 所以每插入 {@link NORMALIZE_CACHE_ROTATE_EVERY} 次，把一次淘汰从「队尾」改成「队首」，
 * 让冷数据有机会被换出去。K 值的实测取舍（演化场景 5% 换血 / 2% 换血，对纯 MRU）：
 *
 * | K | 换 5% 每轮 | 换 2% 每轮 | 稳定 10000 | 稳定 20000 |
 * |---|---|---|---|---|
 * | 纯 MRU（K=∞） | 0.0% | 13.9% | 40.9% | 20.5% |
 * | 8 | 62.7% | 84.1% | 38.5% | 11.1% |
 * | **16** | **42.0%** | **70.2%** | **38.5%** | **15.8%** |
 * | 32 | 24.8% | 52.7% | 39.6% | 20.0% |
 * | 64 | 13.5% | 37.4% | 40.4% | 20.0% |
 *
 * 取 16 是**两头都不难看**的那一格：演化场景拿到 42%/70%（相对 clear() 是真命中），
 * 同时把稳定大集合的代价压在 15.8%（vs 纯 MRU 的 20.5%）。K=8 会更偏向演化场景，但
 * 稳定 20000 掉到 11.1%——那是把常见形态换成了不常见形态，不划算。
 *
 * ⚠️ **这套策略的前提是「插入序 ≈ 扫描序」**。哪天调用方改成乱序/随机序遍历候选
 * （或并行分片），MRU 的前提就没了，届时应重新实测再定，别照着这里的数字调参。
 */
const NORMALIZE_CACHE_MAX = 4096;

/**
 * 轮换周期：每插入这么多次，把**一次**淘汰从「队尾（最新）」改成「队首（最旧）」。
 *
 * 取值理由与实测表见 {@link NORMALIZE_CACHE_MAX} 的注释（16 是演化/稳定两头的折中）。
 * 写成常量而不是魔数散在函数里，是因为它和生产负载形态绑定；调它之前先看那张表。
 */
const NORMALIZE_CACHE_ROTATE_EVERY = 16;

/**
 * 归一化缓存：同一文本只跑一次 5 条正则。
 * 由调用方在 settings 变更时通过 {@link clearNormalizeCache} 清空，
 * 避免跨推送的旧条目泄漏内存；{@link NORMALIZE_CACHE_MAX} 是容量兜底。
 */
const normalizeCache = new Map<string, string>();

/**
 * 插入序（`order` 是**双端**使用的数组：`head` 之前的槽位已作废）。
 *
 * 为什么不另建链表：`Map` 本身有序，但这里需要**两端**都能 O(1) 取键（队尾淘汰 + 队首轮换），
 * 而 `Map` 只便宜地给了队首（`keys().next()`）与「全部键」。`Array` + 一个 `head` 游标
 * 就能同时拿到两端，且不用给每个条目挂 `prev/next` 指针（4096 条 × 2 个字段的常驻开销）。
 * `head` 只在轮换时前进，真正超一半时才 `splice` 压缩一次 ⇒ 摊销 O(1)。
 */
const normalizeCacheOrder: string[] = [];
/** `normalizeCacheOrder` 中第一个**仍有效**的下标（其左侧是已淘汰的作废槽）。 */
let normalizeCacheHead = 0;
/** 缓存满之后的插入计数，只用来判轮换时机（`% NORMALIZE_CACHE_ROTATE_EVERY`）。 */
let normalizeCacheInserts = 0;
/** 累计**未命中插入**次数（每一次都算，不受「满没满」影响）。 */
let normalizeCacheMisses = 0;
/** 累计淘汰次数（诊断与冒烟用，见 {@link normalizeCacheStats}）。 */
let normalizeCacheEvictions = 0;

/**
 * 缓存满时腾出一个槽位。
 *
 * 默认淘汰**队尾（最新插入）**，每 {@link NORMALIZE_CACHE_ROTATE_EVERY} 次改成淘汰
 * **队首（最旧）**。理由与实测见 {@link NORMALIZE_CACHE_MAX}：本调用方按插入序回扫，
 * 淘汰最旧会造成循环抖动（命中率直接归零），而纯淘汰最新会让新文本永远进不来，
 * 所以需要低频轮换。**任何时刻不整体清空**——那正是 #152 要修的东西。
 */
function evictNormalizeCacheEntry(): void {
  normalizeCacheInserts += 1;
  if (normalizeCacheHead >= normalizeCacheOrder.length) return; // 空表：无事可做
  normalizeCacheEvictions += 1;

  const rotate = (normalizeCacheInserts % NORMALIZE_CACHE_ROTATE_EVERY) === 0;
  if (!rotate) {
    // 队尾：最新插入的那条。它最可能是「本轮的草稿 / 刚推来的新条目」——
    // 让它走是刻意的：下一轮它们大概率变了，留着也命不中。
    const key = normalizeCacheOrder.pop();
    if (key !== undefined) normalizeCache.delete(key);
  } else {
    // 队首：最旧的那条。低频做一次，给新文本腾出长期位置。
    const key = normalizeCacheOrder[normalizeCacheHead];
    normalizeCacheHead += 1;
    if (key !== undefined) normalizeCache.delete(key);
    // 作废槽超过一半才压缩一次：摊销 O(1)，避免每轮 `splice` 把 4096 条整体搬一遍。
    if (normalizeCacheHead > 1024 && normalizeCacheHead * 2 > normalizeCacheOrder.length) {
      normalizeCacheOrder.splice(0, normalizeCacheHead);
      normalizeCacheHead = 0;
    }
  }
}

/** 清空归一化缓存（settings 变更时调用）。 */
export function clearNormalizeCache(): void {
  normalizeCache.clear();
  // 顺序表必须一起清：只清 Map 会让 order 里的键指向已不存在的条目，
  // 之后 `evictNormalizeCacheEntry` 取到的键在 Map 里查不到、删了个寂寞，
  // 而且 order 会一路涨（上界失守）。这是「两处状态」的经典漏法。
  normalizeCacheOrder.length = 0;
  normalizeCacheHead = 0;
  normalizeCacheInserts = 0;
  normalizeCacheMisses = 0;
  normalizeCacheEvictions = 0;
}

/**
 * 归一化缓存的**只读快照**（诊断与冒烟用；不暴露句柄内部）。
 *
 * 为什么需要这个出口：缓存是性能面，它的三个不变量（上界 / 淘汰后仍有命中 /
 * 不提前淘汰）**没有一个能靠函数返回值观察**——`normalizeForMatch` 对同一文本
 * 命中与否都返回同一个字符串（这正是不变量 3 的要求）。所以冒烟必须能看到
 * `size`、插入计数与淘汰计数，否则那三条断言只能靠猜。
 *
 * `evictions` 是**累计淘汰次数**，`inserts` 是**缓存满之后的累计插入次数**（也就是
 * 轮换时钟，只在满时才走），`misses` 是**累计未命中次数**（含满之前，与「满没满」无关
 * ⇒ 冒烟可以用它算命中率，而不会把冷启动的 miss 漏掉）。冒烟用它们判定「满之前不淘汰」
 * （`evictions === 0`）与「没有一轮内多次淘汰的抖动」。`size` 是硬上界的见证：任何时刻
 * 都不该大于 `max`。
 */
export function normalizeCacheStats(): {
  readonly size: number;
  readonly max: number;
  readonly rotateEvery: number;
  readonly inserts: number;
  readonly misses: number;
  readonly evictions: number;
} {
  return {
    size: normalizeCache.size,
    max: NORMALIZE_CACHE_MAX,
    rotateEvery: NORMALIZE_CACHE_ROTATE_EVERY,
    inserts: normalizeCacheInserts,
    misses: normalizeCacheMisses,
    evictions: normalizeCacheEvictions,
  };
}

/**
 * 归一化本体：全角 ASCII（U+FF01–U+FF5E，含 ，？！等）→ 半角、表意空格 →
 * 空格、小写化、连续空白折叠、去首尾。**只用于比较与打分，不改动展示文本。**
 *
 * 这五行正则是判同口径的**全部内容**。改它就等于改判同，两个运行时同时受影响，
 * 而 `scripts/regen-smoke.mjs` 的归一化向量表会当场红——这是刻意的：本函数是
 * 客户端补全命中率的回归基线，不该被顺手改。
 */
function normalizeCore(text: string): string {
  return text
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/\u3000/g, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** 匹配用归一化（带缓存的那一层；缓存是性能面，不是判据）。 */
export function normalizeForMatch(text: string): string {
  const cached = normalizeCache.get(text);
  if (cached !== undefined) return cached;
  const result = normalizeCore(text);
  normalizeCacheMisses += 1;
  // 容量已满 ⇒ 先腾一个槽位。**不清空**：整体清空会把本轮刚算出的前 4096 条也扔掉，
  // 而那批正是下一次按键最先要用的（#152 的掉崖就是这个形态）。
  if (normalizeCache.size >= NORMALIZE_CACHE_MAX) evictNormalizeCacheEntry();
  normalizeCache.set(text, result);
  // 只有**新插入**才进顺序表；命中路径不重排（MRU 不需要把命中项挪到队尾）。
  normalizeCacheOrder.push(text);
  return result;
}

/**
 * 两条文本按判同口径是否等价——认的是**内容**，不是回合归属。
 *
 * 「内容而不是归属」这一句是判据，不是修辞。宿主侧的推送判据（`pushSigOf`）里
 * 建议段是 `turn:text:truncated:acceptKey`：**`rev` 与 `baseSeq` 都不进指纹**。
 * 于是「只换 rev」与「只换 baseSeq」的重出在这条通道上都是**零外部效果**
 * （一次写都不发），界面就是「按了没反应」。判同若把归属字段算进去，就会出现
 * 「宿主以为换了、客户端一个字节都没收到」的错位；只认文本才与写面口径一致。
 *
 * 空串走**字面全等**这一支不是兜底，是判据的一部分：归一化把 `''` 与 `'   '` 折成
 * 同一个值，而两侧对「空」的含义完全不同（空 = 槽里没有可比对的正文）。
 * 空串在两个运行时里都只该与自己相等。
 */
export function isSameText(a: string, b: string): boolean {
  if (a.length === 0 || b.length === 0) return a === b;
  return normalizeForMatch(a) === normalizeForMatch(b);
}

/**
 * 32 位摘要（FNV-1a，按 UTF-16 码元），`regen` 载荷里 `shownHash` 的算法。
 *
 * **为什么是摘要而不是正文**：`_ops` 会落进 profile 文档，而「消费后清空 `_ops`」在
 * 事件回调里历史上 373 次里 372 次被 `HMR transactions cannot be nested` 拒（现场记录
 * `src/index.ts`）⇒ 载荷长期留盘。把被拒的模型产出抄进这条通道，等于新增一类长期
 * 留在 profile 里的生成内容。宿主的内存里本来就有本会话那条建议（`suggestionBySession`，
 * 有界 16 会话）⇒ 摘要对齐就够，对不上走盲重出并留痕 `regen-no-basis`。
 *
 * **为什么不引 `node:crypto`**：这个函数必须在两个运行时里**逐字同值**（客户端算一个、
 * 宿主算一个，然后比）。`crypto` 在浏览器侧不存在，要么引 polyfill 要么在客户端另写一份
 * ——两种都把它变成两份真相。纯整数运算没有这个风险：同一段源码在 V8 的两侧算出同一个数。
 * 冒烟钉了一组**黄金向量**（固定输入 → 固定摘要），换算法当场红。
 *
 * 它**不是**安全原语，也不承担去重职责；唯一用途是「客户端看见的那条，是不是宿主内存里
 * 这一条」。32 位空间在「同一会话相邻几条建议」的量级上碰撞概率可忽略（生日界要百万级
 * 条目才到 1%，这里每会话上限 16 条）。
 */
export function hashText32(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}
