#!/usr/bin/env node
/**
 * 归一化缓存淘汰策略的不变量冒烟（Gitea #152）。
 *
 * ## 这道闸钉的是什么
 *
 * `src/text-match.ts` 的 `normalizeForMatch` 有一层容量受限的缓存（上限
 * `NORMALIZE_CACHE_MAX = 4096`）。旧实现到点 `clear()` 整体丢弃，于是当客户端推给
 * 它的条目超过上限时，**每一按键都全表重算**（4100 条时实测 3.42 ms/按键，见模块注释
 * 的掉崖表）。本单把「整体清空」换成分批淘汰，这道闸钉住换完之后**必须仍然成立的
 * 四条不变量**：
 *
 *  1. **上界**：任何时刻 `size <= NORMALIZE_CACHE_MAX`（不许变成无界缓存）；
 *  2. **淘汰后仍有命中**：不许退化成「每个文本每轮都重算」；
 *  3. **结果与淘汰无关**：同一文本命中与未命中路径返回**逐字节相同**的字符串；
 *  4. **未达上限不淘汰**：不许提前清空（那会制造无谓重算）。
 *
 * ## 为什么第 2 条不能只写「命中次数 > 0」
 *
 * 「> 0」在一个大集合上几乎恒真：扫 10000 条里蒙中 1 条也是 > 0，却等于没有命中率。
 * 所以判据写成**可推导的下界**：缓存容量 C，工作集 W 条一轮全扫，则稳态命中率的
 * 理论上限就是 `C/W`（每轮最多命中 C 条）。实测 MRU 已贴住这个上限（4100 条时
 * 4099/4100 = 99.90%），所以断言取 `C/W × 0.9`——它**不是魔数**，是「贴住上限的
 * 九成」，跟着 C 与 W 走。旧实现 `clear()` 在这一格恒为 0%（4100 条时 0/4100），
 * 所以这条断言对旧实现**必然红**。
 *
 * ## 为什么必须按真实调用方的顺序扫
 *
 * 调用方（`src/client/history.ts` 的 `historySuggestion`）每一按键按**同一数组顺序**
 * 把同一批候选全量归一化一遍。把扫描顺序打乱会让命中率好看得多，但那是在测一个
 * 不存在的调用方——本单的实测结论（「留较新一半」会抖成 0%）正是在同序扫描下得到的。
 * 所以这里**故意用固定顺序、固定数组、每轮全扫**。这不是测试简陋，是还原生产形态。
 *
 * ## 演化集合那一组防的是什么
 *
 * 只测稳定集合会让「纯 MRU」通过，而纯 MRU 有个已知退化：新文本永远进不来
 * （每轮都淘汰刚插入的队尾，队首那批冻住）。真实负载里跨会话候选是会换血的，
 * 所以第二组让每轮有 5% 的文本换新，断言命中率**仍然 > 0 且明显优于 clear()**。
 * 这一组是「纯 MRU 让新文本饿死」的回归基线。
 *
 * ## 载入方式
 *
 * 按 TS 源码直载（`--experimental-strip-types`），与 `scripts/text-match-smoke.mjs`
 * 同款。**不载 `lib/`**：`lib/` 是入库产物，改了 `src/` 不重建就跑会测到旧字节
 * （`docs/gitea-workflow.md` §3 记的那个假绿坑）。
 *
 * 用法：`node --experimental-strip-types scripts/normalize-cache-smoke.mjs`
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { clearNormalizeCache, normalizeCacheStats, normalizeForMatch } from '../src/text-match.ts';

let passed = 0;
let failed = 0;
const run = (name, fn) => {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`  ✗ ${name}`);
    console.log(`      ${String(error?.message ?? error).split('\n').join('\n      ')}`);
    process.exitCode = 1;
  }
};

/** 每个用例都从干净状态开始：缓存是进程级单例，残留会污染下一条断言。 */
const fresh = () => clearNormalizeCache();

/** 造一批**互不相同、且归一化后仍不同**的文本（归一化会折叠全角/空白/大小写）。 */
const makeTexts = (n, tag = 'a') => Array.from({ length: n }, (_, i) => `${tag}-${i}`);

const MAX = normalizeCacheStats().max;

console.log(`\n—— 归一化缓存淘汰（Gitea #152，MAX=${MAX}）——\n`);

// ═══ 1. 上界：灌入远超上限的文本后 size 不许越界 ═══════════════════════════
run('上界：灌入 3×MAX 的不同文本后 size <= NORMALIZE_CACHE_MAX', () => {
  fresh();
  const texts = makeTexts(MAX * 3);
  let peak = 0;
  for (const t of texts) {
    normalizeForMatch(t);
    const { size, max } = normalizeCacheStats();
    assert.ok(size <= max, `size=${size} 超过上界 max=${max}（缓存变成无界了）`);
    if (size > peak) peak = size;
  }
  // 峰值必须真的**摸到过**上限附近，否则「上界成立」可能只是因为压根没填满：
  // 一条永远返回 size=0 的实现也能通过「size <= max」。这条是反向对照。
  assert.ok(peak >= MAX - 1, `峰值只到 ${peak}，没摸到上限 ${MAX} ⇒ 这条断言没验到东西`);
  console.log(`      峰值 size=${peak}（上限 ${MAX}），最终 size=${normalizeCacheStats().size}`);
});

run('上界：多轮反复全扫 × 超大集合，仍然不越界', () => {
  fresh();
  const texts = makeTexts(MAX * 4);
  for (let round = 0; round < 6; round += 1) {
    for (const t of texts) normalizeForMatch(t);
    const { size, max } = normalizeCacheStats();
    assert.ok(size <= max, `第 ${round + 1} 轮后 size=${size} > max=${max}`);
  }
});

// ═══ 2. 命中率：模拟「远超上限的集合被重复扫描 N 轮」 ═══════════════════════
//
// 命中的观测办法：`normalizeCacheStats().misses` 是**累计未命中次数**（每次未命中
// 各计一次，与「满没满」无关 ⇒ 冷启动的 miss 也计入）。一次全扫 W 条，miss 数即
// `Δmisses`，于是 hits = W - Δmisses。用 misses 而不是 inserts 是关键：`inserts`
// 只在缓存满时才走，拿它算会把第一轮（缓存还没满）的 miss 全漏掉。
const measureScan = (texts) => {
  const before = normalizeCacheStats().misses;
  for (const t of texts) normalizeForMatch(t);
  const misses = normalizeCacheStats().misses - before;
  return { misses, hits: texts.length - misses };
};

run('命中率（稳定集合）：4100 条反复全扫，命中率不低于 C/W 的 90%', () => {
  fresh();
  const W = MAX + 4; // 4100：正是旧实现掉崖的那一格
  const texts = makeTexts(W);
  // 先跑满：第一轮必然全 miss（冷启动），用后面的稳态轮判命中率。
  measureScan(texts);
  const rounds = 20;
  let hits = 0;
  let calls = 0;
  for (let round = 0; round < rounds; round += 1) {
    const r = measureScan(texts);
    hits += r.hits;
    calls += texts.length;
  }
  const rate = hits / calls;
  // 可推导下界：稳态命中率上限是 C/W（每轮最多命中 C 条）。
  const ceiling = Math.min(1, MAX / W);
  const floor = ceiling * 0.9;
  console.log(`      W=${W} 稳态命中率=${(rate * 100).toFixed(2)}%（理论上限 C/W=${(ceiling * 100).toFixed(2)}%，下界 ${(floor * 100).toFixed(2)}%，${hits}/${calls}）`);
  assert.ok(hits > 0, `总命中 ${hits} 次 = 0：缓存退化成「每个文本每轮都重算」（旧实现 clear() 就是这个值）`);
  assert.ok(rate >= floor,
    `命中率 ${(rate * 100).toFixed(2)}% 低于下界 ${(floor * 100).toFixed(2)}%`
    + `（C/W 上限的 90%）。旧实现 clear() 在这里恒为 0%，见 src/text-match.ts 的掉崖表。`);
});

run('命中率（超大集合）：18432 条反复全扫，命中率仍不低于 C/W 的 90%', () => {
  fresh();
  // 18432 = MAX × 4.5，取 4.5 而不是整数倍，避免与淘汰节奏「同频」造成的采样巧合。
  const W = MAX * 4.5; // 18432
  const texts = makeTexts(W);
  measureScan(texts);
  const rounds = 12;
  let hits = 0;
  let calls = 0;
  for (let round = 0; round < rounds; round += 1) {
    const r = measureScan(texts);
    hits += r.hits;
    calls += texts.length;
  }
  const rate = hits / calls;
  const ceiling = Math.min(1, MAX / W);
  const floor = ceiling * 0.9;
  console.log(`      W=${W} 稳态命中率=${(rate * 100).toFixed(2)}%（上限 ${(ceiling * 100).toFixed(2)}%，下界 ${(floor * 100).toFixed(2)}%）`);
  assert.ok(hits > 0, `总命中 ${hits} 次 = 0`);
  assert.ok(rate >= floor, `命中率 ${(rate * 100).toFixed(2)}% 低于下界 ${(floor * 100).toFixed(2)}%`);
});

run('命中率（演化集合）：每轮换来 5% 新文本，命中率 > 0 且明显优于 clear()', () => {
  fresh();
  const W = MAX + 4; // 4100
  const churn = Math.floor(W * 0.05); // 205
  const rounds = 20;
  let hits = 0;
  let calls = 0;
  for (let round = 0; round < rounds; round += 1) {
    // 每轮：生命周期窗口向右滑 churn 条 ⇒ 有 churn 条新进、churn 条离开。
    const lo = round * churn;
    const texts = Array.from({ length: W }, (_, i) => `evo-${lo + i}`);
    const r = measureScan(texts);
    hits += r.hits;
    calls += texts.length;
  }
  const rate = hits / calls;
  console.log(`      W=${W} 换血 5%/轮 命中率=${(rate * 100).toFixed(2)}%（${hits}/${calls}）`);
  // 这一组**不**用 C/W 下界：演化集合的上限低于 C/W（换血本身必然带 miss）。
  // 判据是「明显优于 clear()」：clear() 在这里恒为 0%，实测新策略 ~42%。
  assert.ok(hits > 0, `总命中 ${hits} 次 = 0：新文本进不来 / 或退化成每轮重算`);
  assert.ok(rate >= 0.1,
    `命中率 ${(rate * 100).toFixed(2)}% 低于 10%：演进集合下几乎全 miss，`
    + `纯 MRU 的「新文本永远进不来」退化就是这个形态（实测 0.0%）。`);
});

// ═══ 3. 结果一致：命中与未命中两条路径返回值逐字节相同 ═══════════════════════
run('结果一致：命中路径与未命中路径返回逐字节相同的字符串', () => {
  fresh();
  // 未命中路径：冷缓存里直接算。
  const samples = [
    'ＡＢＣ　123  杂项',
    'Fix The Build',
    '跑一下测试',
    '  hello,world ',
    '全角！？，；',
    '',
    'X'.repeat(300),
  ];
  const cold = new Map();
  for (const s of samples) cold.set(s, normalizeForMatch(s));
  // 制造淘汰：灌满并越过上限，确保其中一些样本已被逐出。
  for (const t of makeTexts(MAX * 2)) normalizeForMatch(t);
  // 命中路径：再取一次。此时 cache 里可能命中、也可能未命中，两条路径都走到才算验到。
  for (const s of samples) {
    const warm = normalizeForMatch(s);
    assert.equal(warm, cold.get(s),
      `文本 ${JSON.stringify(s)} 的返回值与缓存状态有关：未命中时 ${JSON.stringify(cold.get(s))}，`
      + `命中时 ${JSON.stringify(warm)}。缓存是性能面，不是判据（不变量 3）。`);
  }
});

run('结果一致：淘汰压力下大量样本的返回值与「从未进过缓存」的期望一致', () => {
  fresh();
  const texts = makeTexts(MAX * 2, 'chk');
  // 用一份独立、无缓存的参考实现算期望值，避免「两边都调同一个函数」自证。
  const reference = (s) => s
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/\u3000/g, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  for (const t of texts) normalizeForMatch(t);
  // 再扫一遍：这一遍大部分已命中，少部分已被淘汰（未命中）。两者都必须等于期望值。
  let checked = 0;
  for (const t of texts) {
    assert.equal(normalizeForMatch(t), reference(t), `文本 ${JSON.stringify(t)} 的归一化结果与缓存无关性被破坏`);
    checked += 1;
  }
  assert.ok(checked >= MAX * 2, `只核了 ${checked} 条`);
});

// ═══ 4. 未达上限不淘汰：灌入上限以内时尺寸单调增长、无清空 ═══════════════════
run('未达上限不淘汰：灌入 MAX-100 条，size 单调增长且 evictions === 0', () => {
  fresh();
  const n = MAX - 100;
  let last = normalizeCacheStats().size;
  for (let i = 0; i < n; i += 1) {
    normalizeForMatch(`pre-${i}`);
    const { size, evictions } = normalizeCacheStats();
    assert.ok(size >= last, `size 倒退：${last} → ${size}（第 ${i} 条，说明中途被清空过）`);
    last = size;
  }
  const final = normalizeCacheStats();
  assert.equal(final.size, n, `灌入 ${n} 条不同文本后 size 应为 ${n}，实为 ${final.size}`);
  assert.equal(final.evictions, 0, `未达上限却淘汰了 ${final.evictions} 次（提前清空 = 无谓重算）`);
  console.log(`      灌入 ${n} 条：size=${final.size}，evictions=${final.evictions}`);
});

run('未达上限不淘汰：刚好灌到 MAX 条时仍不淘汰（边界是 >= 才触发）', () => {
  fresh();
  for (let i = 0; i < MAX; i += 1) normalizeForMatch(`edge-${i}`);
  const s = normalizeCacheStats();
  assert.equal(s.size, MAX, `灌到 ${MAX} 条后 size 应为 ${MAX}，实为 ${s.size}`);
  assert.equal(s.evictions, 0, `size 刚好等于上限时不该淘汰（第 ${MAX + 1} 条 insert 时才腾位），实际淘汰了 ${s.evictions} 次`);
});

run('未达上限不淘汰：重复灌同一批文本（全命中）不增长、不淘汰', () => {
  fresh();
  const texts = makeTexts(MAX - 500);
  for (const t of texts) normalizeForMatch(t);
  const mid = normalizeCacheStats();
  for (let round = 0; round < 5; round += 1) for (const t of texts) normalizeForMatch(t);
  const end = normalizeCacheStats();
  assert.equal(end.size, mid.size, `重复命中不该改变 size：${mid.size} → ${end.size}`);
  assert.equal(end.evictions, 0, `全命中却淘汰了 ${end.evictions} 次`);
});

// ═══ 5. clearNormalizeCache 语义不变（settings 变更时调用） ═══════════════════
run('clearNormalizeCache 仍然是「全部清空」，且顺序表一并复位', () => {
  fresh();
  for (let i = 0; i < MAX; i += 1) normalizeForMatch(`clr-${i}`);
  assert.equal(normalizeCacheStats().size, MAX);
  clearNormalizeCache();
  const s = normalizeCacheStats();
  assert.equal(s.size, 0, `clear 后 size 应为 0，实为 ${s.size}`);
  assert.equal(s.evictions, 0, 'clear 后累计淘汰计数应复位');
  // 清空之后继续插入必须照常工作，且顺序表没有残留（若有残留，下一次淘汰会
  // 取到 Map 里已不存在的键、删个寂寞，size 会一路涨）。
  for (let i = 0; i < MAX * 2; i += 1) normalizeForMatch(`after-${i}`);
  const after = normalizeCacheStats();
  assert.ok(after.size <= MAX, `clear 之后重新灌满，size=${after.size} 越过上界 ⇒ 顺序表有残留`);
});

// ═══ 7. 现实最坏工作集的上界（可执行事实，不是注释里的推断） ═══════════════════
//
// 为什么这条必须写成断言：耗时表里 W=20000 那一行的加速比接近 1.0（结构性，见下），
// 读者会问「那你们这改动到底有没有用」。回答不能只靠一句「20000 不可达」的断言，
// 得让它变成可执行事实。真实可达的每按键归一化条数有两条硬上界：
//
//   历史环推送窗口  = HISTORY_PUSH_CAP        =   300  （src/coldstart.ts:39，
//                                                      src/index.ts:3163 的 ring.slice(-cap)）
//   跨会话候选      = hotnessMaxEntries 的上界 = 10000  （z.natural().min(50).max(HOT_TABLE_MAX)
//                                                      = src/index.ts:240；常量名与值见 src/hotness.ts:39）
//   ⇒ 现实最坏 = 300 + 10000 = 10300 条/按键。
//
// `historyMaxEntries` 本身确实没有上界（`z.natural().min(0)`，0 = 不限），但它只截
// **历史环**，而历史环已经被 300 的推送窗口钉死了 ⇒ 调它调不出 10300 以上。
// 所以 W=20000 是**外推**，不是可达形态；把它贴在报告里是为了看完整曲线。
run('现实最坏工作集 <= 10300 条/按键（由两条硬上界推导，见本节注释）', () => {
  // 这两个数字**故意在这里重抄一遍**，而不是 import：本脚本按 TS 源码直载，
  // 而 `src/coldstart.ts` / `src/hotness.ts` 是宿主编译单元（`.js` 说明符），
  // strip-types 载不动它们。代价是抄写会漂 ⇒ 下面用 grep 回读源码核对，抄错就红。
  const HISTORY_PUSH_CAP = 300;
  const HOT_TABLE_MAX_ENTRIES_LIMIT = 10000;
  const WORST_CASE_PER_KEYSTROKE = HISTORY_PUSH_CAP + HOT_TABLE_MAX_ENTRIES_LIMIT;
  assert.equal(WORST_CASE_PER_KEYSTROKE, 10300, '推导算术错了吗？（300 + 10000）');

  // 回读源码核对这两个常量还在，且没有被调大（漂了就红，不靠人记）。
  const coldstart = readFileSync(fileURLToPath(new URL('../src/coldstart.ts', import.meta.url)), 'utf8');
  assert.match(coldstart, /export const HISTORY_PUSH_CAP = 300;/,
    'src/coldstart.ts 里 HISTORY_PUSH_CAP 的取值变了（本节的 10300 推导要跟着改）');
  const hotness = readFileSync(fileURLToPath(new URL('../src/hotness.ts', import.meta.url)), 'utf8');
  assert.match(hotness, /export const HOT_TABLE_MAX_ENTRIES_LIMIT = 10000;/,
    'src/hotness.ts 里 HOT_TABLE_MAX_ENTRIES_LIMIT 的取值变了（本节的 10300 推导要跟着改）');
  // schema 必须仍带 `.max(...LIMIT)`：若哪天 max 被去掉，10300 就不再是上界。
  const index = readFileSync(fileURLToPath(new URL('../src/index.ts', import.meta.url)), 'utf8');
  assert.match(index, /hotnessMaxEntries:.*\.max\(HOT_TABLE_MAX_ENTRIES_LIMIT\)/,
    'src/index.ts 的 hotnessMaxEntries 不再 .max(HOT_TABLE_MAX_ENTRIES_LIMIT) ⇒ 现实最坏工作集可能没有上界了');

  console.log(`      现实最坏 = ${HISTORY_PUSH_CAP}（历史环）+ ${HOT_TABLE_MAX_ENTRIES_LIMIT}（整张热表上限）= ${WORST_CASE_PER_KEYSTROKE} 条/按键`);
  console.log(`      ⇒ 耗时表里的 W=20000 是**外推**，不是可达形态；W<=10300 才是判据范围。`);
});
run('淘汰不抖动：每次插入最多触发一次淘汰', () => {
  fresh();
  const texts = makeTexts(MAX * 3);
  for (const t of texts) normalizeForMatch(t);
  const s = normalizeCacheStats();
  assert.ok(s.evictions <= s.inserts,
    `淘汰 ${s.evictions} 次 > 满后插入 ${s.inserts} 次：出现「一轮内多次淘汰」的抖动形态`);
  console.log(`      满后插入 ${s.inserts} 次、淘汰 ${s.evictions} 次（比例 ${(s.evictions / Math.max(s.inserts, 1)).toFixed(3)}）`);
});

// ═══ 7. 每按键耗时对比（参考段，**不判定**；数字要真实可复现） ═══════════════
//
// 耗时**不进断言**：它受机器负载影响，写死就成了一条会自己红的闸（本仓 §5：
// 「断言没红不说明任何事」的反面也同样成立——会随机红的闸等于没有闸）。
// 这一段的用途是把「改前 vs 改后」放进同一次运行，让回报里的数字能被复跑复核。
//
// 两个模型都要建对，否则量出来的不是改前/改后：
//  - 旧实现：**同一个** Map 跨轮持久，insert 时 `size >= MAX` 就 `clear()`。
//    「每轮先 clear 一次」不等于旧实现——旧实现的清空是它自己触发的，轮与轮之间
//    缓存是活的（候选集不变时会命中）。把这条建错，改前数字会虚高。
//  - 候选文本用**真实形态**（中文 + 全角 + 多空格），不是 `x-1` 这种短串：
//    正则成本与串长相关，短串会把两边都量成 0.1 ms，什么也说明不了。
const BENCH_PREFIXES = ['部署', '修复', '重构', '优化', '测试', '调试', '发布', '回滚'];
const BENCH_SUFFIXES = ['服务', '接口', '数据库', '缓存', '前端', '后端', '配置', '脚本'];
const benchText = (i) => `${BENCH_PREFIXES[i % 8]}${BENCH_SUFFIXES[(i * 7) % 8]}任务 ${i}　全角字符ＡＢＣ  extra  spaces`;

/** 旧实现（#152 之前）的等价复刻：跨轮持久的 Map，满就整体清空。 */
function legacyScan(texts, map) {
  let misses = 0;
  for (const t of texts) {
    if (map.has(t)) continue;
    misses += 1;
    const result = t
      .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
      .replace(/\u3000/g, ' ')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
    if (map.size >= MAX) map.clear();
    map.set(t, result);
  }
  return misses;
}

console.log('\n—— 每按键耗时对比（同一份候选集、同序全扫、稳态）——');
console.log('  候选条目   旧实现(整体清空)   新策略(分批淘汰)   加速     旧命中率   新命中率');
const BENCH_WARM = 6;
const BENCH_ROUNDS = 20;
for (const W of [3900, 4100, 10000, 20000]) {
  const texts = Array.from({ length: W }, (_, i) => benchText(i));

  const legacyMap = new Map();
  for (let round = 0; round < BENCH_WARM; round += 1) legacyScan(texts, legacyMap);
  let t0 = performance.now();
  let legacyMisses = 0;
  for (let round = 0; round < BENCH_ROUNDS; round += 1) legacyMisses += legacyScan(texts, legacyMap);
  const legacyMs = (performance.now() - t0) / BENCH_ROUNDS;

  fresh();
  for (let round = 0; round < BENCH_WARM; round += 1) for (const t of texts) normalizeForMatch(t);
  const baseMisses = normalizeCacheStats().misses;
  t0 = performance.now();
  for (let round = 0; round < BENCH_ROUNDS; round += 1) for (const t of texts) normalizeForMatch(t);
  const batchMs = (performance.now() - t0) / BENCH_ROUNDS;
  const batchMisses = normalizeCacheStats().misses - baseMisses;

  const legacyHit = (1 - legacyMisses / (W * BENCH_ROUNDS)) * 100;
  const batchHit = (1 - batchMisses / (W * BENCH_ROUNDS)) * 100;
  console.log(`  ${String(W).padStart(6)}   ${legacyMs.toFixed(3).padStart(12)} ms   ${batchMs.toFixed(3).padStart(12)} ms   ${(legacyMs / batchMs).toFixed(2).padStart(6)}x   ${legacyHit.toFixed(2).padStart(7)}%   ${batchHit.toFixed(2).padStart(7)}%`);
}
console.log('  ⚠️ 20000 条那一行的加速比接近 1.0 是**结构性的**，不是策略没生效：缓存上界恒为');
console.log(`     ${MAX}，而工作集是它的 ${(20000 / 4096).toFixed(1)} 倍 ⇒ 就算命中率贴住上限也只有 ~20%，`);
console.log('     剩下 80% 必须真跑正则。要让这一格也快，只能动上界（那会把常驻内存变成工作集的函数，');
console.log('     违反不变量 1）。掉崖点（4100）才是这次要修的形态，那一格是 ~30x。');

console.log(`\n${failed === 0 ? '✅' : '❌'} normalize-cache: ${passed} 组断言${failed === 0 ? '全部通过' : `，${failed} 组失败`}`);
