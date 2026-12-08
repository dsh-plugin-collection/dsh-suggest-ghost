#!/usr/bin/env node
/**
 * 热表条目上限做成可调项（`hotnessMaxEntries`）的冒烟。
 *
 * ## 它挡的是哪四类事故
 *
 * 1. **默认值分叉**。`2000` 这个数字原本散在四处：`hotness.ts` 的常量、三处淘汰判据、
 *    持久层的落盘截断、脏标记护栏（2×）。把它做成设置项之后又多了三处：schema 的
 *    `.default()`、`flattenConfig` 与 `mergeLiveConfig` 的 `readVolatile` 兜底。
 *    ⇒ 第 1 组核「都引符号、没人抄数字」，第 2 组核「区间三处同值」。
 * 2. **改了设置不生效**。这个上限决定的是**长驻对象**的界限，所以必须走求值器；
 *    构造时取一次值的写法要么让用户改完要重启，要么在读到一个过期数字。
 *    ⇒ 第 3 组用「同一个表实例，中途改注入值」钉住它。
 * 3. **调小之后不收敛**。记账路径只在**进新条目时**淘汰一次；用户调小上限正是想立刻
 *    看到「共 N 条」降下来，等下一次记账等于没响应。⇒ 第 4 组断言 `enforceCap()`。
 * 4. **把「固定」的语义弄丢**。淘汰只挑未被固定的条目；固定条目多于上限时表允许留在
 *    上限之上——那是用户显式说「这句我要留着」的必然结果，不是漏洞。⇒ 第 5 组。
 *
 * ## 为什么从 lib/ 导入
 * 与 `completion-context-smoke.mjs` 同一取舍：改完 `src/` 要先
 * `./node_modules/.bin/tsc -p tsconfig.json && node build.mjs`，否则测的是旧字节码
 * （`docs/gitea-workflow.md` §3）。
 *
 * 用法：`node scripts/hotness-cap-smoke.mjs`
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HOT_TABLE_MAX_ENTRIES,
  HOT_TABLE_MAX_ENTRIES_LIMIT,
  HOT_TABLE_MIN_ENTRIES,
  HotnessTable,
} from '../lib/hotness.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');

let failed = 0;
const run = (name, fn) => {
  try {
    const out = fn();
    return out instanceof Promise
      ? out.then(
        () => console.log(`  ✓ ${name}`),
        (error) => { failed += 1; console.error(`  ✗ ${name}\n      ${String(error.message).split('\n')[0]}`); },
      )
      : (console.log(`  ✓ ${name}`), Promise.resolve());
  } catch (error) {
    failed += 1;
    console.error(`  ✗ ${name}\n      ${String(error.message).split('\n')[0]}`);
    return Promise.resolve();
  }
};

console.log('热表上限可调项：登记点一致 + 求值器生效 + 调小收敛 + 固定豁免');

// ── 1. 登记点：一个键名必须同时出现在七处 ──────────────────────────────────
await run('① 七处登记点都在（少一处 = 设置页显示 A、实际生效 B）', () => {
  const sites = {
    'src/index.ts (EditableFields schema)': /hotnessMaxEntries: z\.natural\(\)\.min\(HOT_TABLE_MIN_ENTRIES\)\.max\(HOT_TABLE_MAX_ENTRIES_LIMIT\)\.default\(HOT_TABLE_MAX_ENTRIES\)\.volatile\(\)/,
    'src/generate.ts (Config)': /hotnessMaxEntries\?: Volatile<number> \| number;/,
    'src/generate.ts (FlatConfig)': /^ {2}hotnessMaxEntries: number;$/m,
    'src/generate.ts (flattenConfig)': /hotnessMaxEntries: readVolatile\(config\.hotnessMaxEntries, HOT_TABLE_MAX_ENTRIES\)/,
    'src/generate.ts (mergeLiveConfig)': /hotnessMaxEntries: readVolatile\(raw\.hotnessMaxEntries, HOT_TABLE_MAX_ENTRIES\)/,
    'src/live-settings.ts (SETTING_SPECS)': /hotnessMaxEntries: RANGE\(50, 10000\),/,
    'src/client/settings-card.tsx (卡片行)': /key: 'hotnessMaxEntries',/,
  };
  for (const [where, re] of Object.entries(sites)) {
    assert.ok(re.test(read(where.split(' (')[0])), `${where} 里没有登记`);
  }
});

await run('② 两份 README 都写了这个可调项', () => {
  for (const file of ['README.md', 'README.en.md']) {
    assert.ok(read(file).includes('hotnessMaxEntries'), `${file} 里没有 hotnessMaxEntries`);
  }
});

// ── 2. 数字不许被抄：schema 与兜底都引符号 ─────────────────────────────────
await run('③ 默认值与区间只有一处定义（引符号，不写字面量）', () => {
  assert.equal(HOT_TABLE_MAX_ENTRIES, 2000, '默认值被改动了？改了要同步两份 README 与卡片文案');
  assert.equal(HOT_TABLE_MIN_ENTRIES, 50, '下界 = 热度面板 top-K，动它要一起动面板文案');
  assert.equal(HOT_TABLE_MAX_ENTRIES_LIMIT, 10000, '上界受每回合全量重写的 I/O 约束，见 hotness.ts 那段实测');
  const hot = read('src/hotness.ts');
  // 三处记账判据必须统一走 trimToCap()，不许再各自写一遍比较式：
  // 各写一遍的结局就是「上限可调了、但踢一条的旧语义还在」，净变化 0。
  const sites = [...hot.matchAll(/^(\s*)this\.trimToCap\(\);$/gm)].length;
  assert.ok(sites >= 3, `记账路径上只有 ${sites} 处 trimToCap()，应有 3 处`);
  const strays = [...hot.matchAll(/this\.table\.size > (this\.cap\(\)|HOT_TABLE_MAX_ENTRIES)/g)];
  assert.equal(strays.length, 0, `还有 ${strays.length} 处散落的「size > 上限」比较式，淘汰语义会分叉`);
  const store = read('src/hotness-store.ts');
  assert.ok(!/HOT_TABLE_MAX_ENTRIES/.test(store.replace(/^\s*\/\/.*$/gm, '').replace(/`HOT_TABLE_MAX_ENTRIES`/g, '')),
    '持久层还在用常量而不是 hotness.cap() ⇒ 设置项与落盘截断会各说一套');
});

// ── 3. 求值器：中途改注入值，同一个实例立刻按新值走 ────────────────────────
await run('③b 区间三处同值：live-settings 收 50/10000、拒 49/10001（行为判据）', async () => {
  const { pickLiveSettings } = await import('../lib/live-settings.js');
  const pick = (v) => pickLiveSettings({ hotnessMaxEntries: v });
  for (const good of [HOT_TABLE_MIN_ENTRIES, HOT_TABLE_MAX_ENTRIES_LIMIT, 2000]) {
    assert.equal(pick(good).hotnessMaxEntries, good, `${good} 应当被读到`);
  }
  for (const bad of [HOT_TABLE_MIN_ENTRIES - 1, HOT_TABLE_MAX_ENTRIES_LIMIT + 1, 0, -5, 1.5, Number.NaN]) {
    assert.ok(!('hotnessMaxEntries' in pick(bad)), `${bad} 必须被拒；被读进 effective() 就等于绕过了 schema 的区间`);
  }
});

await run('④ 上限是求值器：改注入值后，下一次记账就按新值淘汰', () => {
  let cap = HOT_TABLE_MIN_ENTRIES + 10;
  const t = new HotnessTable(undefined, undefined, () => cap);
  for (let i = 0; i < 80; i++) t.recordUserText(`短语${i}`, i, 's1');
  assert.equal(t.size, HOT_TABLE_MIN_ENTRIES + 10, `注入 ${cap} 时表应停在 ${cap} 条，实际 ${t.size}`);
  cap = HOT_TABLE_MIN_ENTRIES;
  t.recordUserText('新来的', 500, 's1');
  assert.equal(t.size, HOT_TABLE_MIN_ENTRIES,
    `调小后一次记账应把表压回新上限，实际 ${t.size}（「进一条踢一条」的旧语义会卡在这里：净变化 0）`);
});

await run('⑤ 不注入 ⇒ 兜底是默认 2000（老调用点行为逐字不变）', () => {
  assert.equal(new HotnessTable().cap(), HOT_TABLE_MAX_ENTRIES);
});

await run('⑥ 非法取值退回默认，不静默变成 0 或 NaN', () => {
  for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, HOT_TABLE_MIN_ENTRIES - 1]) {
    assert.equal(new HotnessTable(undefined, undefined, () => bad).cap(), HOT_TABLE_MAX_ENTRIES,
      `取值 ${bad} 应当兜底到默认，实际不是`);
  }
  assert.equal(new HotnessTable(undefined, undefined, () => HOT_TABLE_MAX_ENTRIES_LIMIT).cap(), HOT_TABLE_MAX_ENTRIES_LIMIT);
});

// ── 4. 调小之后必须能当场收敛 ──────────────────────────────────────────────
await run('⑦ enforceCap 把表收敛到新上限，并返回淘汰条数', () => {
  let cap = HOT_TABLE_MIN_ENTRIES + 20;
  const t = new HotnessTable(undefined, undefined, () => cap);
  for (let i = 0; i < cap; i++) t.recordUserText(`q${i}`, i, 's1');
  assert.equal(t.size, cap);
  cap = HOT_TABLE_MIN_ENTRIES;
  const dropped = t.enforceCap();
  assert.equal(dropped, 20, `应淘汰 20 条，实际 ${dropped}`);
  assert.equal(t.size, HOT_TABLE_MIN_ENTRIES);
  assert.equal(t.enforceCap(), 0, '已在上限内时不该再淘汰，也不该死循环');
});

// ── 5. 「固定」的语义不能被上限吃掉 ────────────────────────────────────────
await run('⑧ 固定条目不参与淘汰；固定数多于上限时表留在上限之上（不是漏洞）', () => {
  const cap = HOT_TABLE_MIN_ENTRIES;
  const t = new HotnessTable(undefined, undefined, () => cap);
  for (let i = 0; i < 60; i++) t.recordUserText(`g${i}`, i, 's1');
  assert.equal(t.size, cap, '记账路径上就该压到上限');
  const pinned = ['g59', 'g58', 'g57', 'g56', 'g55', 'g54', 'g53', 'g52', 'g51', 'g50'];
  for (const text of pinned) t.setPinned(text, true);
  // 再塞 10 条新的：每次淘汰都不许动固定的那 10 条
  for (let i = 0; i < 10; i++) t.recordUserText(`h${i}`, 2000 + i, 's1');
  const dropped = t.enforceCap();
  const snap = t.snapshot(200).map((e) => e.text);
  for (const text of pinned) {
    assert.ok(snap.includes(text), `${text} 被固定了却遭淘汰 —— 「固定」的语义被上限吃掉了`);
  }
  assert.equal(t.size, cap, `已在上限内时 enforceCap 不该再动表（dropped=${dropped}）`);
});

await run('⑨ 淘汰先按「用没用过第二次」分层，层内才按最近性（卡片文案一致）', () => {
  const cap = HOT_TABLE_MIN_ENTRIES;
  const t = new HotnessTable(undefined, undefined, () => cap);
  // 老高频：跨会话出现 5 次（count=5 ⇒ 反复使用层），但 seq 很旧。
  // ⚠️ 必须跨会话：同会话相邻重复会被去重，count 停在 1，那样它自己也是「一次性短语」。
  for (let i = 0; i < 5; i++) t.recordUserText('老的高频', i, `s${i}`);
  assert.equal(t.snapshot(0).find((e) => e.text === '老的高频').count, 5, '跨会话重复应累计到 5');
  for (let i = 0; i < cap; i++) t.recordUserText(`新的第${i}条`, 1000 + i, 's1');
  const snap = t.snapshot(200).map((e) => e.text);
  // (a) 正面断言：count=5 的老高频必须活过一整轮一次性新话。
  // 修复前这里断言的是 `!snap.includes('老的高频')` —— 那把缺陷（seq 先行、count 只当
  // 同 seq 次级键）当成了预期钉着，重启后整张表就是这么被一份会话清空的（#152）。
  assert.ok(snap.includes('老的高频'),
    'count>=2 的条目必须先活过 count=1 的一次性新话（分层淘汰；这条红了 = 层序错了）');
  // (b) 层内最近性仍然有效：两条都在反复使用层，lastSeq 更旧的那条先走。
  // 这段不能删：删掉就等于「改判据让闸变绿」—— 分层若同时废掉最近性，表就再也不学新东西。
  const t2 = (() => {
    let c = HOT_TABLE_MIN_ENTRIES + 3; // 53，下限是 50 ⇒ 调到 50 才有 3 名纯层内竞争
    const table = new HotnessTable(undefined, undefined, () => c);
    for (let i = 0; i < c; i++) {
      table.recordUserText(`重复${i}`, i * 2, `a${i}`);
      table.recordUserText(`重复${i}`, i * 2 + 1, `b${i}`);
    }
    c = HOT_TABLE_MIN_ENTRIES;
    table.enforceCap();
    return table;
  })();
  const after = t2.snapshot(0).map((e) => e.text);
  for (let i = 0; i < 3; i++) {
    assert.ok(!after.includes(`重复${i}`), `层内 lastSeq 更旧的 重复${i} 应当先走（最近性被分层废掉了？）`);
  }
  for (let i = 3; i < HOT_TABLE_MIN_ENTRIES + 3; i++) {
    assert.ok(after.includes(`重复${i}`), `重复${i} 不该被淘汰`);
  }
});

console.log(failed === 0 ? '\n✅ hotness-cap-smoke: 全部通过' : `\n❌ hotness-cap-smoke: ${failed} 条不合格`);
process.exit(failed === 0 ? 0 : 1);
