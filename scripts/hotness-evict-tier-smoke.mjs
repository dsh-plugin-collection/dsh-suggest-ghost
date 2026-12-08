#!/usr/bin/env node
/**
 * 分层淘汰的判据（Gitea #152）：`count===1` 的一次性短语先于 `count>=2` 的条目出局，
 * 层内仍按 `lastSeq`（最久没再出现先走）；固定条目永不淘汰。
 *
 * ## 它挡的是哪个生产事故
 * 修复前 `MinSeqHeap.compare` 是 `(seq, count)` 字典序 —— **seq 先行**，count 只在同 seq
 * 时当次级键。而 `restoreEntry` 把所有恢复条目的 lastSeq 设为 `-∞`，于是重启后
 * **全部存量条目同处 -∞**，任何 live 条目（seq ≥ 0）在比较里都比它们「新」：每句新话
 * （哪怕 count=1）都优先吃掉存量条目，而且是从最老的那条存量开始吃。
 * 真档案实测（202 条 count>=2 的非固定条目）：
 *
 * | 说完 N 句一次性新话 | 修复前幸存 | 分层后 |
 * |---|---|---|
 * | 1800 | 198 | 202 |
 * | 3000 | **0** | 202 |
 * | 10000 | **0** | 202 |
 *
 * 第 ④ 组就是这条的最小复现（数组比真档案小，判据等价）；把 tier 改回常量 0 它必红。
 *
 * ## 五条判据各挡什么
 * 1. ① 一次性 `count=1` 先于 `count>=2` 出局 —— 分层本身。把 tier 恒为 1（或顺序反了）红。
 * 2. ② 同层内按 `lastSeq` —— 证明分层没有把**最近性**整个废掉（否则「分层」会退化成
 *    「count 大的永久霸榜，表再也不学新东西」）。这条靠 `enforceCap()` 把上限从 55 调到 50
 *    制造纯 tier=1 的内部竞争（上限下界是 50，不能再低）。
 * 3. ③ 固定条目任何情况下都不被淘汰；固定数 > 上限时表合法超过上限（既有语义，一字不动）。
 * 4. ④ **重启场景**：`restoreEntry` 灌入 N 条（全 `-∞`），再 `recordUserText` 若干 live
 *    一次性条目，断言 `count>=2` 的存量条目**全部**存活。
 * 5. ⑤ **跨 tier 边界**：`count` 从 1 涨到 2 之后立刻升级为受保护层，不再被一次性浪潮
 *    带走。含两条：`lastSeq` 前进的常规路径，以及**跨会话 `seq` 不前进**（B 会话 seq=3
 *    打到 A 会话 seq=5 的条目上）—— 后者是 lead 实测出来的坑：`count` 无条件 +1，
 *    而堆只在 `seq > lastSeq` 时 push，于是「表里 count=2、堆里还是 count=1」成为常态；
 *    若 validator 只看 `lastSeq`，这条已受保护的条目会被当成一次性短语淘汰。
 *
 * ## 自证（变异实测，原始输出见本单的交付说明）
 * - tier 改回常量 `0`（= 回到修复前的行为）⇒ ④ 红，③ 里 pinned 之外的存活断言也会红；
 * - tier 恒为 `1`（层顺序反了）⇒ ① 红。
 *
 * ## 为什么从 lib/ 导入
 * 与 `hotness-cap-smoke.mjs` 同一口径：`src/hotness.ts` 用 `.js` 说明符（NodeNext），
 * `--experimental-strip-types` 直载它会在断 import 时 ERR_MODULE_NOT_FOUND。改完 src 先
 * `./node_modules/.bin/tsc -p tsconfig.json && node build.mjs`，否则测的是旧字节码。
 *
 * 用法：`node scripts/hotness-evict-tier-smoke.mjs`
 */
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOT_TABLE_MIN_ENTRIES, HotnessTable, evictionTier } from '../lib/hotness.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// —— 0. 产物新鲜度（只警告，不算失败）——
{
  const stale = ['hotness']
    .filter((name) => {
      try {
        return statSync(join(root, `src/${name}.ts`)).mtimeMs > statSync(join(root, `lib/${name}.js`)).mtimeMs;
      } catch {
        return true;
      }
    });
  if (stale.length > 0) {
    process.stderr.write(`⚠️  lib/ 比 src 旧（${stale.join(', ')}），先跑 \`node build.mjs\` 再看本脚本结论\n`);
  }
}

let failed = 0;
const run = (name, fn) => {
  try {
    fn();
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  ✗ ${name}\n      ${String(error.message).split('\n')[0]}`);
  }
};

const texts = (table) => table.snapshot(0).map((e) => e.text);
const has = (table, text) => texts(table).includes(text);

console.log('分层淘汰：一次性短语先出局 / 层内按最近性 / 固定豁免 / 重启后存量存活 / 跨 tier 边界');

// ── 1. tier 是 count 的函数，且只有两层 ─────────────────────────────────
await run('① tier 定义：count<2 → 0（一次性），count>=2 → 1（反复使用）', () => {
  assert.equal(evictionTier(1), 0, 'count=1 必须是一次性短语层');
  assert.equal(evictionTier(2), 1, 'count=2 必须已升进受保护层');
  assert.equal(evictionTier(21), 1, '高 count 也只有一层，不许按 count 排更多层（会破坏层内最近性）');
  for (const bad of [0, -1]) assert.equal(evictionTier(bad), 0, `非法 count=${bad} 也不该被当成受保护层`);
});

await run('② 一次性短语先于反复使用的出局（哪怕它的 seq 更旧）', () => {
  const cap = HOT_TABLE_MIN_ENTRIES;
  const victims = [];
  const t = new HotnessTable((text, entry) => { if (entry === null) victims.push(text); }, undefined, () => cap);
  // 反复使用的条目：lastSeq=2，比下面每一条一次性短语都旧 —— 修复前它是最先被吃的。
  // ⚠️ 必须**跨会话**打两次：同会话相邻重复被 `lastTextBySession` 去重，count 停在 1。
  t.recordUserText('反复用过', 1, 'sA');
  t.recordUserText('反复用过', 2, 'sB');
  assert.equal(t.snapshot(0).find((e) => e.text === '反复用过').count, 2, '跨会话重复应累计到 2');
  for (let i = 0; i < cap - 1; i++) t.recordUserText(`一次性${i}`, 1000 + i, 's1');
  assert.equal(t.size, cap, '刚好填满');
  // 再来一条全新的一次性短语：被踢的应当是同层里 lastSeq 最旧的那条一次性，而不是高频条目。
  t.recordUserText('最新一次性', 5000, 's1');
  assert.equal(t.size, cap, '一次插入只淘汰一条');
  assert.deepEqual(victims, ['一次性0'], '同层内 lastSeq 最小的那条一次性应当被踢');
  assert.ok(has(t, '反复用过'), 'count>=2 的条目被一次性短语挤掉了 —— 分层没生效');
  assert.ok(has(t, '一次性48'), '同层内较新的应当活着');
  // 继续灌：一次性层被逐个消耗，高频条目一条都不许少。
  for (let i = 0; i < 200; i++) t.recordUserText(`浪潮${i}`, 6000 + i, 's1');
  assert.ok(has(t, '反复用过'), '200 句一次性新话之后，count>=2 的条目仍应存活');
  assert.ok(!has(t, '一次性48'), '一次性层已被消耗干净');
  assert.ok(!has(t, '浪潮0'), '一次性层内部继续按 lastSeq 淘汰');
  assert.ok(has(t, '浪潮199'), '最新的一句一次性短语应当还在表里');
});

// ── 2. 层内最近性：纯 tier=1 的内部竞争 ────────────────────────────────────
await run('③ 同一层内按 lastSeq 淘汰（分层没有把最近性废掉）', () => {
  let cap = HOT_TABLE_MIN_ENTRIES + 5; // 55，下限是 50 ⇒ 先 55 再调到 50 才有 5 名内部竞争
  const t = new HotnessTable(undefined, undefined, () => cap);
  for (let i = 0; i < cap; i++) {
    // 每条都跨会话出现两次 ⇒ 全在 tier=1；lastSeq 递增，i=0 最久没再出现。
    t.recordUserText(`重复${i}`, i * 2, `a${i}`);
    t.recordUserText(`重复${i}`, i * 2 + 1, `b${i}`);
  }
  assert.equal(t.size, cap);
  cap = HOT_TABLE_MIN_ENTRIES;
  const dropped = t.enforceCap();
  assert.equal(dropped, 5, `应淘汰 5 条，实际 ${dropped}`);
  for (let i = 0; i < 5; i++) {
    assert.ok(!has(t, `重复${i}`), `重复${i} 的 lastSeq 最小，应当先走（层内最近性失效了？）`);
  }
  for (let i = 5; i < 55; i++) assert.ok(has(t, `重复${i}`), `重复${i} 不该被淘汰`);
});

// ── 3. 固定：既有语义一字不动 ─────────────────────────────────────────────
await run('④ 固定条目永不淘汰；固定数多于上限时表合法超过上限', () => {
  const cap = HOT_TABLE_MIN_ENTRIES;
  const t = new HotnessTable(undefined, undefined, () => cap);
  // 固定的 count=1 条目，且是表里最久没再出现的一条（分层与最近性都想先踢它）。
  t.recordUserText('老固定', 0, 's1');
  t.setPinned('老固定', true);
  for (let i = 1; i < cap; i++) t.recordUserText(`垫${i}`, 100 + i, 's1');
  assert.equal(t.size, cap);
  for (let i = 0; i < 300; i++) t.recordUserText(`浪潮${i}`, 5000 + i, 's1');
  assert.ok(has(t, '老固定'), '固定条目被淘汰了 —— 「固定 = 不参与淘汰」的语义被分层改坏了');
});

await run('⑤ 固定数 > 上限：表合法留在上限之上，且 enforceCap 不会死循环', () => {
  let cap = HOT_TABLE_MIN_ENTRIES + 10; // 60
  const t = new HotnessTable(undefined, undefined, () => cap);
  for (let i = 0; i < cap; i++) t.recordUserText(`固${i}`, i, 's1');
  for (let i = 0; i < cap; i++) t.setPinned(`固${i}`, true);
  cap = HOT_TABLE_MIN_ENTRIES; // 调到 50，但 60 条全是固定的
  const dropped = t.enforceCap();
  assert.equal(dropped, 0, '固定条目不参与淘汰，dropped 必须是 0（非 0 说明固定被分层绕过了）');
  assert.equal(t.size, 60, `固定数(60) > 上限(${cap}) ⇒ 表合法留在上限之上，实际 ${t.size}`);
  // 再记一条新的：`trimToCap` 的 while 会把「无进展」当成退出条件 —— 但新来的
  // **非固定**条目自己是可以被踢的，所以它在这一次记账里就被淘汰掉，表仍是 60 条。
  // 这是「固定 = 不参与淘汰」+「上限是硬界限」两条语义的既有结果，本单不动它；
  // 判据只钉「固定一条都不许少，且不会死循环」。
  t.recordUserText('新来的', 9000, 's1');
  assert.equal(t.size, 60, `固定 60 条 + 新 1 条立刻被踢 = 60（固定数 > 上限时新条目没有立足之地），实际 ${t.size}`);
  for (let i = 0; i < 60; i++) assert.ok(has(t, `固${i}`), `固${i} 被淘汰了`);
  assert.ok(!has(t, '新来的'), '固定数 > 上限时非固定新条目仍按最旧先走的规则立即出局（既有语义）');
});

// ── 4. 重启场景（本单核心：直接复现生产事故）──────────────────────────────
await run('⑥ 重启后：真实档案规模（cap=2000、202 条 count>=2 存量）全部活过 live 一次性浪潮', () => {
  // 这一格**照真档案的构成造**：默认上限 2000，重启恢复 202 条 count>=2 的存量
  // （`~/.dsh/storages/suggest_ghost_hotness.json` 实测：204 条 count>=2/pinned，
  // 这里取 202 条非固定），然后灌 3000 / 10000 句一次性新话——与规格里的实测表同口径。
  // ⚠️ 不要把它写成「灌满到 cap 再说话」：那是**饱和**形态，按设计会走饱和回退
  // （见 ⑪⑫⑬ 与 `evictLeastRecent` 的注释），能证的不是这条。
  const STOCK = 202;
  for (const waves of [3000, 10000]) {
    const t = new HotnessTable(undefined, undefined, () => 2000);
    // 重启：持久层回放 count>=2 的条目，lastSeq 一律 -∞（比任何 live 事件都旧）。
    for (let i = 0; i < STOCK; i++) t.restoreEntry(`存量短语${i}`, 7);
    assert.equal(t.size, STOCK);
    for (let i = 0; i < waves; i++) t.recordUserText(`重启后的第${i}句`, i, 's1');
    // 修复前：任何 live 条目在 (seq, count) 比较里都「更新」，堆顶永远是 -∞ 的存量条目
    // ⇒ 一句一次性新话吃掉一条存量，3000 句就能清空全部存量（真档案实测 0 条）。
    for (let i = 0; i < STOCK; i++) {
      assert.ok(has(t, `存量短语${i}`),
        `N=${waves}：存量短语${i}（count=7，lastSeq=-∞）被一次性短语吃掉了 —— 重启后热表被一份会话清空`);
    }
    assert.equal(t.size, 2000, `N=${waves}：表应停在上限 2000，实际 ${t.size}`);
    assert.ok(t.snapshot(0).filter((e) => e.text.startsWith('存量短语')).length === STOCK,
      `N=${waves}：存量条目数不对`);
  }
});

await run('⑦ 重启后只有 count>=2 的存量能活：一次性存量（自己也是 tier=0）照常出局', () => {
  const cap = HOT_TABLE_MIN_ENTRIES;
  const victims = [];
  const t = new HotnessTable((text, entry) => { if (entry === null) victims.push(text); }, undefined, () => cap);
  for (let i = 0; i < cap; i++) t.restoreEntry(`一次性存量${i}`, 1); // 全 tier=0、全 -∞
  assert.equal(t.size, cap);
  for (let i = 0; i < 30; i++) t.recordUserText(`重启后的第${i}句`, i, 's1');
  // 一次性存量与 live 新话同层；层内的 seq 是 -∞ vs 0..29 ⇒ 恢复的那批全部更旧，先走。
  assert.equal(t.size, cap, '表应停在上限');
  assert.equal(victims.length, 30, `应淘汰 30 条，实际 ${victims.length}`);
  assert.ok(victims.every((text) => text.startsWith('一次性存量')),
    `被淘汰的不全是一次性存量：${victims.filter((x) => !x.startsWith('一次性存量')).join(',')}`);
  const survivingRestored = texts(t).filter((text) => text.startsWith('一次性存量')).length;
  const survivingLive = texts(t).filter((text) => text.startsWith('重启后')).length;
  assert.equal(survivingRestored, cap - 30, `一次性存量应剩 ${cap - 30} 条，实际 ${survivingRestored}`);
  assert.equal(survivingLive, 30, `live 新话应全数在场（30 条），实际 ${survivingLive}`);
});

// ── 5. 跨 tier 边界：count 1 → 2 立刻升层 ─────────────────────────────────
await run('⑧ count 从 1 涨到 2 后立刻受保护（同层最近性路径）', () => {
  const cap = HOT_TABLE_MIN_ENTRIES;
  const t = new HotnessTable(undefined, undefined, () => cap);
  for (let i = 0; i < cap - 1; i++) t.recordUserText(`填充${i}`, i, 's1');
  t.recordUserText('临时短语', 100, 's1'); // count=1，tier=0
  t.recordUserText('临时短语', 200, 's2'); // count=2，tier=1（seq 前进）
  assert.equal(t.size, cap, '插入没有导致淘汰（刚好满）');
  assert.ok(has(t, '临时短语'));
  for (let i = 0; i < 300; i++) t.recordUserText(`一次性浪潮${i}`, 1000 + i, 's1');
  assert.ok(has(t, '临时短语'), 'count 涨到 2 之后仍被当成一次性短语淘汰了 —— tier 没在跨界时更新');
});

await run('⑨ 跨会话 seq 不前进时 count 1→2 也必须升层（lead 实测过的坑）', () => {
  // 构造：表 200 时先造 51 条，再把上限调到 50 —— 只有调小才会出现「没有 tier=0 可踢、
  // 必须踢 tier=1」的局面，而这正是检验「它到底在不在 tier=1 堆里」的唯一办法。
  let cap = 200;
  const t = new HotnessTable(undefined, undefined, () => cap);
  // A 会话：seq=5 → count=1，lastSeq=5，tier=0
  t.recordUserText('跨会话短语', 5, 'sA');
  // B 会话：seq=3 < 5 ⇒ live 但 seq 不前进。count 仍无条件 +1 ⇒ 表里 count=2、tier=1。
  t.recordUserText('跨会话短语', 3, 'sB');
  const entry = t.snapshot(0).find((e) => e.text === '跨会话短语');
  assert.equal(entry.count, 2, '跨会话重复应累计频次');
  // 其余 50 条都是 count>=2 且 lastSeq 远大于 5 ⇒ 跨会话短语是 tier=1 里最久没出现的
  // ⚠️ 每条要跨会话打两次（同会话相邻重复会被 `lastTextBySession` 去重，count 停在 1）。
  for (let i = 0; i < 50; i++) {
    t.recordUserText(`别的重复${i}`, 1000 + i * 2, `a${i}`);
    t.recordUserText(`别的重复${i}`, 1001 + i * 2, `b${i}`);
  }
  assert.equal(t.size, 51);
  assert.equal(t.snapshot(0).find((e) => e.text === '别的重复0').count, 2, '其它条目也都得真在 tier=1');
  cap = HOT_TABLE_MIN_ENTRIES;
  const dropped = t.enforceCap();
  assert.equal(dropped, 1, `应淘汰 1 条，实际 ${dropped}（0 = 它在堆里根本没有 tier=1 的有效项，永远轮不到）`);
  assert.ok(!has(t, '跨会话短语'),
    'tier=1 中最久没出现的应当先走；它还活着说明堆里只剩 tier=0 的陈旧版本（'
    + 'count 1→2 而 seq 没前进时漏了 push，validator 也只看 lastSeq）');
});

await run('⑩ 跨会话升层后不会被一次性浪潮带走（用户可见的那一面）', () => {
  const cap = HOT_TABLE_MIN_ENTRIES;
  const t = new HotnessTable(undefined, undefined, () => cap);
  t.recordUserText('跨会话短语', 5, 'sA'); // count=1，tier=0
  for (let i = 0; i < cap - 1; i++) t.recordUserText(`垫${i}`, 1000 + i, 's1');
  assert.equal(t.size, cap);
  t.recordUserText('跨会话短语', 3, 'sB'); // count=2，lastSeq 仍 5，tier=1
  // 这一条此刻既不在 heap 的前沿、也不该被一次性浪潮带走。
  for (let i = 0; i < 300; i++) t.recordUserText(`浪潮${i}`, 5000 + i, 's1');
  assert.ok(has(t, '跨会话短语'), '跨会话升层后被一次性短语吃掉了 —— count 到位了但 tier 没跟上');
});

// ── 6. 饱和回退：tier=1 占满整张表时不许冻结 ───────────────────────────────
// 为什么要这三格：只做「一次性短语先出局」时，一张全被 count>=2 占满的表会**冻结**
// ——新短语以 count=1 进来，而它是表里唯一的 tier=0 候选，于是被自己挤掉，count 永远
// 停在 1，永远升不了层。真档案 count>=2 或 pinned 有 204 条，而 `hotnessMaxEntries`
// 的下界是 50 ⇒ 「用户把上限调到 50/100/200」时死锁**可达**（默认 2000 不触发）。
await run('⑪ 饱和时不冻结：cap=50、表内 50 条全 tier=1，说一句新话必须留住（不许自己踢自己）', () => {
  const cap = HOT_TABLE_MIN_ENTRIES;
  const victims = [];
  const t = new HotnessTable((text, entry) => { if (entry === null) victims.push(text); }, undefined, () => cap);
  // 表里 50 条**全**是 count>=2（重建后回放了一层高频短语，用户又把上限调到了最小值）
  for (let i = 0; i < cap; i++) t.restoreEntry(`存量高频${i}`, 5);
  assert.equal(t.size, cap, '恰好占满');
  assert.equal(texts(t).filter((text) => text.startsWith('存量高频')).length, cap);
  // 新话一次：表已满且没有 tier=0 可踢 ⇒ 必须走饱和回退踢 tier=1 最旧的那条，新话留下。
  t.recordUserText('新话', 9000, 's1');
  assert.equal(t.size, cap, `表应仍为 ${cap} 条，实际 ${t.size}`);
  assert.ok(has(t, '新话'), '新短语被自己挤掉了 —— 饱和回退没生效，表会永久冻结（再也学不进新短语）');
  assert.equal(victims.length, 1, `应恰好淘汰 1 条，实际 ${victims.length}：${victims.join(',')}`);
  assert.ok(victims[0].startsWith('存量高频'), `淘汰的应是一条 tier=1 存量，实际 ${victims[0]}`);
});

await run('⑫ 饱和后仍能学习：该新话跨会话再说一次 ⇒ count=2、升进 tier=1', () => {
  const cap = HOT_TABLE_MIN_ENTRIES;
  const t = new HotnessTable(undefined, undefined, () => cap);
  for (let i = 0; i < cap; i++) t.restoreEntry(`存量高频${i}`, 5);
  t.recordUserText('新话', 9000, 'sA'); // count=1，靠饱和回退占位
  assert.ok(has(t, '新话'));
  t.recordUserText('新话', 9001, 'sB'); // 跨会话再一次 ⇒ count=2 ⇒ tier=1
  const entry = t.snapshot(0).find((e) => e.text === '新话');
  assert.equal(entry.count, 2, `count 应为 2，实际 ${entry?.count} —— 升层没发生`);
  // ⚠️ 「升层之后受保护」不能在**饱和**表里验：表已经满了，每一句新话都会踢掉 tier=1
  // 里最旧的那条 —— 「新话」自己在饱和后就是最旧的候选之一，被踢是**层内最近性**的正确
  // 结果，不是缺陷。所以把上限放宽、让表回到非饱和，再来一次性浪潮：
  // 这时唯一该被消耗的是 tier=0，tier=1 的「新话」一条都不许掉。
  const loose = new HotnessTable(undefined, undefined, () => 2000);
  for (let i = 0; i < cap; i++) loose.restoreEntry(`存量高频${i}`, 5);
  loose.recordUserText('新话', 9000, 'sA');
  loose.recordUserText('新话', 9001, 'sB');
  assert.equal(loose.snapshot(0).find((e) => e.text === '新话').count, 2);
  for (let i = 0; i < 300; i++) loose.recordUserText(`浪潮${i}`, 10_000 + i, 's1');
  assert.ok(has(loose, '新话'), '升层之后又被一次性浪潮带走了 —— tier 边界没跟上');
});

await run('⑬ 反向对照（安全绳）：非饱和时一次性短语必须是受害者，tier=1 一条都不许少', () => {
  // 这一格证明「饱和回退只在第一轮没有候选时发生」。如果把回退写成无条件的
  // （不管有没有 tier=0 都踢 tier=1），#152 的事故就会原样回来 —— 这一格必红。
  // 造法用真档案口径：cap=2000（还有大量空位）、表内 202 条 tier=1。
  const STOCK = 202;
  const victims = [];
  const t = new HotnessTable((text, entry) => { if (entry === null) victims.push(text); }, undefined, () => 2000);
  for (let i = 0; i < STOCK; i++) t.restoreEntry(`存量高频${i}`, 5);
  t.recordUserText('一次性新话', 9000, 's1');
  assert.equal(t.size, STOCK + 1, '非饱和时新条目直接进表，不该有淘汰');
  assert.equal(victims.length, 0, `非饱和且有怀位时不该淘汰任何条目，实际淘汰了 ${victims.length} 条`);
  // 继续灌到「刚好超出 1 条」：唯一能踢的就是 tier=0 的那条（tier=1 一律不许动）。
  for (let i = 0; i < 2000 - STOCK - 1; i++) t.recordUserText(`填充${i}`, 10_000 + i, 's1');
  assert.equal(t.size, 2000);
  t.recordUserText('越界的那条', 20_000, 's1');
  assert.equal(t.size, 2000);
  assert.equal(victims.length, 1, `超出上限 1 条 ⇒ 应恰好淘汰 1 条，实际 ${victims.length}`);
  assert.ok(!victims[0].startsWith('存量高频'),
    `tier=1 的 存量高频 被一次性短语吃掉了（${victims[0]}）—— 饱和回退被写成了无条件，事故回来了`);
  for (let i = 0; i < STOCK; i++) assert.ok(has(t, `存量高频${i}`), `存量高频${i} 被一次性短语挤掉了`);
});

await run('⑭ lazy 堆膨胀闸：表**没满**时也压缩（既有内存泄漏的回归判据）', () => {
  // 这条钉的是一个与分层淘汰无关的**既有泄漏**（Gitea #152 续单里查出来的）：
  // `compactHeap()` 原先只在 `evictLeastRecent()` 末尾判，而那个方法**只有表超上限时**
  // 才被调用（`trimToCap` 的 while 循环）。表一旦跌到上限以下，堆就永久失去压缩机会。
  // 记账路径每次 seq 前进都 push 一个新版本（lazy 删除靠 pop 时判过期），所以
  // 「表不大、同一批短语被反复说」是长驻进程常态 ⇒ 堆线性膨胀。
  // main 分支同款代码实测：500 条短语 × 150 万次记账 ⇒ 堆 150 万节点、内存 +148.9 MB。
  const cap = 2000; // 故意远大于下面的条数：表始终**不满**，走不到淘汰路径
  const PHRASES = 10;
  const ROUNDS = 5000;
  const t = new HotnessTable(undefined, undefined, () => cap);
  let seq = 0;
  for (let round = 0; round < ROUNDS; round += 1) {
    for (let k = 0; k < PHRASES; k += 1) t.recordUserText(`短语${k}`, seq++, `s${round % 50}`);
  }
  const heaps = Reflect.get(t, 'heaps');
  const heapSize = heaps[0].size + heaps[1].size;
  const tableSize = t.size;
  // 判据用**可推导的上界**：阈值是 tableSize × 4 + 64（常数项留给小表），
  // 压缩是懒的（每次 push 后判一次），所以实际会略高于阈值 —— 允许一次重建的余量。
  const bound = tableSize * 4 + 64;
  assert.ok(heapSize <= bound * 2,
    `表 ${tableSize} 条（上限 ${cap}，从未触发淘汰）却堆了 ${heapSize} 个节点，上界约 ${bound}：`
    + '膨胀闸没在「表没满」的路径上生效 —— 长驻进程会持续吃内存（修复前这一格是 '
    + `${PHRASES * ROUNDS} 个节点）`);
  assert.equal(tableSize, PHRASES, `表应稳定在 ${PHRASES} 条（上限 ${cap} 没到），实际 ${tableSize}`);
  console.log(`      表 ${tableSize} 条 / 上限 ${cap}（从未淘汰）⇒ 堆 ${heapSize} 节点，上界约 ${bound}`);
});

console.log(failed === 0 ? '\n✅ hotness-evict-tier-smoke: 全部通过' : `\n❌ hotness-evict-tier-smoke: ${failed} 条不合格`);
process.exit(failed === 0 ? 0 : 1);
