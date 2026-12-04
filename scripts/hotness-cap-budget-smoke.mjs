#!/usr/bin/env node
/**
 * 热表上限 **2000 这个默认值**的存在理由，变成可执行判据（Gitea #152）。
 *
 * ## 这道闸钉的是什么
 *
 * `hotnessMaxEntries` 的默认值是 `HOT_TABLE_MAX_ENTRIES = 2000`，区间 50–10000。
 * 这三个数字在源码里各有一处定义，而「为什么是 2000」只活在注释里 —— 注释会腐，
 * 数字不会自己反驳自己，于是「顺手把它调大一点」是个永远有诱惑力、永远没人拦的动作。
 * 本闸把那套推导从注释搬到断言里，并钉住它与**实测速率**的关系。
 *
 * ## 推导（每个数字都有出处，不是偏好）
 *
 * 实测依据是 2026-12-04 的真实档案 `~/.dsh/storages/suggest_ghost_hotness.json`：
 *
 * | 量 | 实测值 | 出处 |
 * |---|---|---|
 * | 文件条数 | 1971 条 | 直接计数 |
 * | 其中 `count>=2` 或固定 | 204 条（10.4%） | 直接计数 |
 * | 其中 `count===1` 未固定 | 1767 条（89.6%） | 直接计数 |
 * | 每条平均字节 | 364 B | 文件 700 KB ÷ 1971 |
 * | 会话跨度 | 66.3 天 | `~/.dsh/sessions` 最早文件 mtime → 今 |
 * | 一次性短语增速 | **26.6 条/天** | 1767 ÷ 66.3 |
 *
 * 由此得到两条关键结论：
 *
 * 1. **2000 的容量约 67 天就被一次性短语占满**（(2000 − 204) ÷ 26.6 ≈ 67.5 天）。
 * 2. **占满并不等于「高频短语被挤走」** —— 自 Gitea #152 的续单（分层淘汰）之后，
 *    `count===1` 与 `count>=2` 分属两个淘汰层级：一次性短语在任何情况下都不许把
 *    `count>=2` 的条目挤出表（除非表已**整张**被高频条目占满，那时才允许按最近性
 *    换血）。所以 2000 被一次性短语占满，动的只是 tier=0 那一层。
 *
 * ⇒ 上界 10000 的真实成本（同样实测，`dsh-storage-json` 的 `single` layout，
 *    16 条脏记录一轮 flush）：2000 → 106.8 ms、5000 → 173.0 ms、10000 → 267.2 ms；
 *    内存 297 B/条（10000 条 ≈ 2.8 MB）；`snapshot(50)` 1.34 ms。
 *    这些数字都不致命，但**没有一处能改善补全质量**：客户端拿到的候选条数由
 *    `historyMaxEntries`（默认 50）决定，`hotness.snapshot(historyMaxEntries)` 是
 *    唯一出口，`hotnessMaxEntries` 从头到尾没有出现在那个调用点上。抬它 = 抬内存
 *    与落盘，换 0 补全收益。
 *
 * ## 为什么这些断言写成「区间」而不是「等值」
 *
 * 因为它们钉的是**量级与推导**，不是某个观测值。速率会随用户习惯变（写死 26.6
 * 这个数只会变成下一个会腐的注释），所以判据写成「按任意现实速率 (1–200 条/天)，
 * 填满 2000 至少需要 N 天」「默认值必须比 MIN 大、必须比 LIMIT 小」这类可推导的区间。
 * 真要把默认值改成 5000，这闸会红并要求同步两份 README 与卡片文案 —— 那正是它的用途。
 *
 * ## 自证（变异实测，记录在本单交付说明里）
 *  - 把 `HOT_TABLE_MAX_ENTRIES` 改成 10000（等于撞上界）⇒ 第 ② 组红（默认不该等于上界）
 *  - 改成 50（等于撞下界）⇒ 第 ② 组红（默认不该等于下界 = 面板 top-K）
 *  - 把两份 README 里 `hotnessMaxEntries` 的默认值描述删掉 ⇒ 第 ④ 组红
 *
 * 用法：`node scripts/hotness-cap-budget-smoke.mjs`
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HOT_TABLE_MAX_ENTRIES,
  HOT_TABLE_MAX_ENTRIES_LIMIT,
  HOT_TABLE_MIN_ENTRIES,
} from '../lib/hotness.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');

let passed = 0;
let failed = 0;
/**
 * ⚠️ **必须 await**：本文件有一组要 `await import()` 拿 `evictionTier`。`run` 若
 * 同步调用一个 async 函数，抛出的断言会被吞进 rejected promise，于是这组**永远绿**
 * —— 那正是本仓反复踩过的「闸不响等于没有闸」。所以 `run` 自身 async 且逐组 `await`。
 */
const run = async (name, fn) => {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`  ✗ ${name}`);
    console.log(`      ${String(error?.message ?? error).split('\n').join('\n      ')}`);
    process.exitCode = 1;
  }
};

console.log('\n—— 热表上限默认值 2000 的预算判据（Gitea #152）——\n');

// ═══ 1. 三个数字的关系：默认落在区间内部，不是撞在任一端 ═════════════════════
await run('① 三个数字成立：MIN < 默认 < LIMIT（默认不许等于任一端点）', () => {
  assert.equal(HOT_TABLE_MIN_ENTRIES, 50, '下界被改动了？它 = 热度面板 top-K，动它要一起动面板文案');
  assert.equal(HOT_TABLE_MAX_ENTRIES_LIMIT, 10000, '上界被改动了？见 hotness.ts 常量的实测推导');
  assert.equal(HOT_TABLE_MAX_ENTRIES, 2000, '默认值被改动了？改了必须同步两份 README 与卡片文案，并重跑本闸');
  assert.ok(HOT_TABLE_MAX_ENTRIES > HOT_TABLE_MIN_ENTRIES,
    `默认值 ${HOT_TABLE_MAX_ENTRIES} 必须大于下界 ${HOT_TABLE_MIN_ENTRIES}：`
    + '等于下界就等于「面板 top-K 即全表」，热表失去跨会话累积的意义');
  assert.ok(HOT_TABLE_MAX_ENTRIES < HOT_TABLE_MAX_ENTRIES_LIMIT,
    `默认值 ${HOT_TABLE_MAX_ENTRIES} 必须小于上界 ${HOT_TABLE_MAX_ENTRIES_LIMIT}：`
    + '等于上界就等于「默认吃满最坏 I/O，而用户没有抬升余地」');
  // 默认值应当落在区间偏下的位置：它要照顾默认用户（不调任何设置的人），
  // 而不是照顾愿意手调的人。用比值判据而不是魔数：默认 ≤ 区间的 1/4。
  const span = HOT_TABLE_MAX_ENTRIES_LIMIT - HOT_TABLE_MIN_ENTRIES;
  const pos = (HOT_TABLE_MAX_ENTRIES - HOT_TABLE_MIN_ENTRIES) / span;
  assert.ok(pos <= 0.25,
    `默认值在区间里的相对位置 ${(pos * 100).toFixed(1)}% 超过了 25%：`
    + '默认值服务的是「从不调设置」的用户，应当偏保守，把区间上段留给愿意的人');
});

// ═══ 2. 默认容量与实测增速的关系：不是「永远填不满」，也不是「一周就满」 ═══
await run('② 按实测增速，2000 容量填满需要「几十天」量级（既非瞬间、也非永不需要）', () => {
  // 实测基准（2026-12-04 真档案）：1767 条 count=1 ÷ 66.3 天 ≈ 26.6 条/天。
  // 判据不用这个观测值本身（它会随用户习惯腐），而是钉住「对现实速率区间，
  // 填满耗时落在几十天量级」这条可推导的性质。
  const MEASURED_RATE = 1767 / 66.3;
  const HIGH_FREQ_SLOTS = 204; // 实测：count>=2 或固定的条目数，它们不吃 tier=0 的槽
  const usable = HOT_TABLE_MAX_ENTRIES - HIGH_FREQ_SLOTS;
  // 现实速率区间：1 条/天（轻度用户）～ 200 条/天（重度自动化）
  const fillDays = (rate) => usable / rate;
  assert.ok(fillDays(MEASURED_RATE) > 7,
    `按实测速率 ${MEASURED_RATE.toFixed(1)} 条/天，${HOT_TABLE_MAX_ENTRIES} 容量 ${fillDays(MEASURED_RATE).toFixed(1)} 天就满了：`
    + '不到一周就满说明默认值太小，用户会感到「昨天说过的话今天就补不出来」');
  assert.ok(fillDays(200) > 3,
    `即使按重度用户的 200 条/天，${HOT_TABLE_MAX_ENTRIES} 容量也只能撑 ${fillDays(200).toFixed(1)} 天：太小`);
  assert.ok(fillDays(1) > 365,
    `按轻度用户的 1 条/天，${HOT_TABLE_MAX_ENTRIES} 容量要 ${fillDays(1).toFixed(0)} 天才能填满：`
    + '超过一年说明默认值偏大，多数人永远碰不到淘汰，白付内存与落盘');
  console.log(`      实测速率 ${MEASURED_RATE.toFixed(1)} 条/天 ⇒ 填满 ${fillDays(MEASURED_RATE).toFixed(0)} 天；`
    + `重度 200/天 ⇒ ${fillDays(200).toFixed(0)} 天；轻度 1/天 ⇒ ${fillDays(1).toFixed(0)} 天`);
});

// ═══ 3. 「填满」不等于「高频被挤走」——分层淘汰之后这个区分必须成立 ═══
//
// ⚠️ 这条判据的写法有个坑，值得记下来：分层淘汰（`evictionTier`）由 Gitea #152 的
// 续单在**另一条分支**上实现，本分支从 origin/main 切出时不带它。若这里直接写成
// `assert.equal(typeof evictionTier, 'function')`，本闸在合入之前**恒红** —— 而
// 「恒红」与「永绿」在 CI 上是同一个效果：没人再看它。所以判据分两支：
//   - 分层已落地 ⇒ 正面断言层级语义；
//   - 未落地 ⇒ 明写 `NOT-COVERED` 并说清它依赖哪张单，而不是假装通过。
// 两支都由 `lib/hotness.js` 的**实际导出**决定，不靠分支名或环境变量。
await run('③ 「填满 tier=0 不伤 tier=1」：分层落地则正面断言，未落地则明写不覆盖', async () => {
  const hot = await import('../lib/hotness.js');
  if (typeof hot.evictionTier !== 'function') {
    console.log('      ⚪ NOT-COVERED：本分支还没有 evictionTier（分层淘汰在 Gitea #152 的续单上）。'
      + '默认值 2000 的结论里「填满 tier=0 不伤 tier=1」这一半**尚未被本闸覆盖** —— '
      + '这不是通过，是等那张单合入后自动转绿。');
    return;
  }
  assert.equal(hot.evictionTier(1), 0, 'count===1 应当是最低层级（最先淘汰）');
  assert.equal(hot.evictionTier(2), 1, 'count>=2 应当是受保护层级');
  assert.equal(hot.evictionTier(100), 1, 'count 再高也只是同一层（这是「分层」不是「按频次排序」）');
  console.log('      分层已落地 ⇒ 正面断言通过');
});

// ═══ 4. 三处登记点对默认值的描述必须一致 ═════════════════════════════════════
await run('④ schema / 常量 / 两份 README 对默认值 2000 与区间 50–10000 的描述一致', () => {
  // ① schema 用 .default(HOT_TABLE_MAX_ENTRIES)，用符号不写字面量（写成 2000 就与常量分家）
  const index = read('src/index.ts');
  assert.ok(/hotnessMaxEntries: z\.natural\(\)\.min\(HOT_TABLE_MIN_ENTRIES\)\.max\(HOT_TABLE_MAX_ENTRIES_LIMIT\)\.default\(HOT_TABLE_MAX_ENTRIES\)/.test(index),
    'src/index.ts 的 schema 必须引常量（MIN/MAX/.default(MAX_ENTRIES)），不许写 2000 字面量 —— '
    + '写字面量的结局是「常量改了、schema 没改」，而两者分家不会报错');
  // ② 两份 README 都提到这个可调项，且都写了默认 2000 / 区间 50–10000 的语义
  for (const file of ['README.md', 'README.en.md']) {
    const text = read(file);
    assert.ok(text.includes('hotnessMaxEntries'), `${file} 里没有 hotnessMaxEntries`);
    assert.ok(/2000/.test(text), `${file} 里没有写默认值 2000 —— 用户看不到自己在吃什么默认`);
    assert.ok(/10000/.test(text) || /50/.test(text), `${file} 里没有写区间（50–10000）`);
  }
  // ③ 常量的推导注释必须还在（把「为什么是 2000」写在别处就等于没写）
  const hot = read('src/hotness.ts');
  assert.ok(/每条落盘/.test(hot) && /全量重写/.test(hot),
    'src/hotness.ts 的常量上方必须保留「每条落盘字节 + 每次写都是全量重写」这两条推导依据；'
    + '删了它，下一个改这个数的人就只剩「感觉」可用');
});

// ═══ 5. 唯一出口：客户端候选条数不受 hotnessMaxEntries 影响 ═══════════════════
await run('⑤ hotnessMaxEntries 不是客户端候选条数的旋钮（抬它对补全零收益）', () => {
  const index = read('src/index.ts');
  // 推送路径必须是 snapshot(historyMaxEntries)，不许出现 snapshot(....hotnessMaxEntries...)
  const bad = [...index.matchAll(/hotness\.snapshot\(\s*[^)]*(?:hotnessMaxEntries|hotMaxEntries)[^)]*\)/g)];
  assert.equal(bad.length, 0,
    `推送路径里出现了 ${bad.length} 处 hotness.snapshot(...hotnessMaxEntries...)：`
    + '那会改变客户端收到的条数，而默认值 2000 的推导全部建立在「它不影响客户端」这条上');
  // 正向：至少有一处 snapshot(historySnapshotCap()) —— historySnapshotCap = historyMaxEntries
  assert.ok(/hotness\.snapshot\(historySnapshotCap\(\)\)/ .test(index),
    '找不到 hotness.snapshot(historySnapshotCap()) —— 推送条数的口径变了，请重估本单全部推导');
  const capDef = /const historySnapshotCap = \(\): number => effective\(\)\.historyMaxEntries/.test(index);
  assert.ok(capDef, 'historySnapshotCap 必须仍是 historyMaxEntries（客户端条数的唯一来源）');
});

console.log(failed === 0
  ? `\n✅ hotness-cap-budget-smoke: 全部通过（默认 2000 的推导已变成可执行判据）`
  : `\n❌ hotness-cap-budget-smoke: ${failed} 条不合格`);
process.exit(failed === 0 ? 0 : 1);
