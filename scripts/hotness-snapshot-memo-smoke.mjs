#!/usr/bin/env node
/**
 * `HotnessTable.snapshot(limit)` 的记忆化判据（Gitea #231 C）。
 *
 * ## 它挡的是哪一类事故
 *
 * 本单把「每次都全表拷贝 + 两次 filter + sort」改成「同版本返回同一引用，拷贝只在表变了
 * 之后」。这类改动的失败模式**不是崩溃**，而是两种静默：
 *
 *  1. **静默陈旧**：某条变更路径漏了递增版本号 ⇒ 热表改了、推送还是旧快照。界面上
 *     表现为「用户的操作没生效」（#179 的同款症状），而日志里一声不响。本仓为此付过
 *     学费 ⇒ 本脚本第 ④ 组是**表驱动的逐个入口断言**，第 ⑤ 组是**源码级的接线扫描**
 *     （每个改 `table` 的语句后面必须紧跟 `this.touch()`），两层都拦。
 *  2. **静默串味**：只按「表版本」缓存、不按 `limit` 区分 ⇒ 推送用的
 *     `historySnapshotCap()` 与回合里的 `turnCfg.historyMaxEntries` 共用一份，两个 K
 *     一旦被设置改成不同值就会互相盖掉（第 ③ 组钉住，含「两格同时存活」）。
 *
 * 另外「返回同一引用」自带一个**新的**危险面：`readonly` 只在类型层，任何调用方 `.push()`
 * 都会就地污染这份被复用的数组。第 ② 组因此断言返回值是**冻结**的（数组与元素都冻），
 * 而不只是「现在没人改」。
 *
 * ## 加载方式
 *
 * 取**构建产物** `lib/hotness.js`（本脚本要测的正是宿主字节码，且第 ④ 组的 applyOps
 * 路径经 `lib/hotness-store.js`）。⚠️ 改完 `src/` 必须先
 * `./node_modules/.bin/tsc -p tsconfig.json && node build.mjs`，否则测的是上一次构建的
 * 字节 —— 那会让本闸**假绿**。第 ⓪ 组把这件事变成判据（产物比源旧就红）。
 *
 * 用法：`node scripts/hotness-snapshot-memo-smoke.mjs`
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Context } from '@deepseek-ai/cordis';
import { HotnessTable, SNAPSHOT_MEMO_SLOTS } from '../lib/hotness.js';
import { setupHotnessPersistence } from '../lib/hotness-store.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

let failed = 0;
const run = (name, fn) => {
  try {
    const out = fn();
    if (out instanceof Promise) {
      return out.then(
        () => console.log(`  ✓ ${name}`),
        (error) => { failed += 1; console.error(`  ✗ ${name}\n      ${String(error.message).split('\n').slice(0, 8).join('\n      ')}`); },
      );
    }
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  ✗ ${name}\n      ${String(error.message).split('\n').slice(0, 8).join('\n      ')}`);
  }
  return Promise.resolve();
};

/** 造一张 N 条、count 各异的表（无并列 ⇒ 排序稳定可比）。 */
const seed = (table, n) => {
  for (let i = 0; i < n; i += 1) table.recordUserText(`短语-${i}`, i + 1, `seed-${i}`);
  return table;
};

const CAP = 2000;

// ═══ 0. 产物新鲜度：闸不许对着旧字节码假绿 ══════════════════════════════════
await run('⓪ lib/hotness.js 里确实有本单的记忆化实现（否则测的是上一次构建）', () => {
  // 判据取**内容**而不是 mtime：git checkout / 合并之后两侧 mtime 近乎相同，
  // 拿毫秒差当「新旧」判据在本仓是已知的 flaky 形状（`forget-smoke` 那条只敢警告）。
  // 真正的信号是「产物里有没有本单的东西」—— 没有就说明 `node build.mjs` 没跑，
  // 此时本脚本剩下的每一组断言都在旧字节码上跑，「全绿」是假绿。
  const lib = readFileSync(join(root, 'lib/hotness.js'), 'utf8');
  assert.ok(lib.includes('SNAPSHOT_MEMO_SLOTS'),
    'lib/hotness.js 里没有 SNAPSHOT_MEMO_SLOTS —— 产物比 src 旧。先跑 '
    + '`./node_modules/.bin/tsc -p tsconfig.json && node build.mjs`，'
    + '否则本脚本断言的是上一次构建的字节（docs/gitea-workflow.md §3 的实测陷阱）');
  assert.ok(lib.includes('Object.freeze'),
    'lib/hotness.js 里没有 Object.freeze —— 产物比 src 旧（冻结是本单「复用引用」的安全前提）');
});

// ═══ 1. 同版本同引用（本单的核心读数；改前必红）═════════════════════════════
await run('① 同版本连续两次 snapshot(300) 返回 === 同一个数组', () => {
  const t = seed(new HotnessTable(), CAP);
  t.snapshot(300); // 建一次（这一格是被测的「已缓存」状态）
  const a = t.snapshot(300);
  const b = t.snapshot(300);
  assert.equal(a, b, '同版本两次调用返回了不同数组 —— 记忆化没生效（每次仍在全表拷贝）');
  // 也钉住「不止两次」：连取 5 次仍同一引用（缓存不是一次性命中）
  for (let i = 0; i < 5; i += 1) assert.equal(t.snapshot(300), a, `第 ${i + 3} 次调用换了引用`);
});

// ═══ 2. 返回值冻结（复用引用的安全前提，不是「现在没人改」）══════════════════
await run('② 返回值数组与元素都 Object.freeze，.push / 字段赋值必须抛', () => {
  const t = seed(new HotnessTable(), 50);
  const snap = t.snapshot(10);
  assert.equal(Object.isFrozen(snap), true, '返回的数组没冻结 —— 调用方一次 .push 就会污染缓存');
  assert.equal(Object.isFrozen(snap[0]), true, '元素没冻结 —— snap[0].count = 99 能写进缓存');
  assert.throws(() => snap.push({ text: '污染', count: 1 }), TypeError, '.push 没被拦住（严格模式下冻结数组必须抛 TypeError）');
  assert.throws(() => { snap[0].count = 99; }, TypeError, '元素字段赋值没被拦住');
  // 冻结之后内容必须**没变**（污染真的没发生，而不只是抛了个错）
  assert.equal(snap[0].count, 1);
  assert.equal(t.snapshot(10).length, 10);
});

// ═══ 3. 版本变化换引用 ═══════════════════════════════════════════════════════
await run('③ consume 一条新事件后 snapshot(300) 必须换引用（且内容真的变了）', () => {
  const t = seed(new HotnessTable(), CAP);
  const before = t.snapshot(300);
  const beforeLen = before.length;
  t.consume({ type: 'user/message', seq: 999_999, data: { content: [{ type: 'text', text: '刚说的新话' }], source: { kind: 'user' } } }, 's-new');
  const after = t.snapshot(300);
  assert.notEqual(after, before, 'consume 之后仍是同一个引用 —— 版本号没递增（本条是本单最重要的闸）');
  assert.equal(after.length, beforeLen, '（前置）300 仍是 300 条：命中不是靠「空表」蒙过去的');
  assert.equal(after.some((e) => e.text === '刚说的新话'), true, '断言样本不成立：新说的话没进表，等于没测缓存失效');
});

// ═══ 4. 不同 limit 不许串（含「两格同时存活」）═══════════════════════════════
await run('④ snapshot(300) 与 snapshot(2000) 内容各自正确、互不覆盖、各自同引用', () => {
  const t = seed(new HotnessTable(), CAP);
  // 与「同形状的另一张表」逐条比对：后者只按一个 K 取，不存在串味的机会。
  const ref = seed(new HotnessTable(), CAP);

  const s300 = t.snapshot(300);
  const s2000 = t.snapshot(2000);
  // ① K 各自正确
  assert.equal(s300.length, 300, `snapshot(300) 返回了 ${s300.length} 条`);
  assert.equal(s2000.length, 2000, `snapshot(2000) 返回了 ${s2000.length} 条`);
  // ② 2000 那次必须**包含** 300 之外的行（不是把 300 那份原样发出来）
  const beyond = s2000.slice(300);
  assert.equal(beyond.length, 1700, '2000 的前 300 条之外应为 1700 条');
  assert.ok(!s300.some((e) => beyond.some((b) => b.text === e.text)), '300 之外的行与 300 内的行重叠 —— 两份内容不是同一口径');
  // ③ 内容与「未串味」的参照表逐条相同（deepEqual 而不是只比长度）
  assert.deepEqual(
    s300.map((e) => `${e.text}×${e.count}`),
    ref.snapshot(300).map((e) => `${e.text}×${e.count}`),
    'snapshot(300) 的内容与参照表不同 —（缓存是否拿了别的 K 的结果？）',
  );
  assert.deepEqual(
    s2000.map((e) => `${e.text}×${e.count}`),
    ref.snapshot(2000).map((e) => `${e.text}×${e.count}`),
    'snapshot(2000) 的内容与参照表不同',
  );
  // ④ **两格同时存活**：交替各取一次，两次都必须仍是原引用 —— 这条正是「1 格不够」的判据
  assert.equal(t.snapshot(300), s300, '交替调用后 snapshot(300) 换了引用 ⇒ 300 那格被 2000 踢掉了（只留 1 格）');
  assert.equal(t.snapshot(2000), s2000, '交替调用后 snapshot(2000) 换了引用 ⇒ 2000 那格被 300 踢掉了（只留 1 格）');
});

// ═══ 5. 逐入口断言：每一个变更入口都必须让快照换引用 ═════════════════════════
await run('⑤ 表驱动：每个变更入口改完再 snapshot(300) 必须是新引用', () => {
  // 这张表是**判据本体**：漏一个入口 = 那条路径上「热表变了但推送还是旧的」。
  // 每条都在**自己的表**上跑（互不影响），且都先取一次快照把缓存建立起来。
  // 上限取 200（能让淘汰在样本量内真的发生），且**可变**：`enforceCap` 那一格要
  // 模拟「用户在设置页把它调小」——那正是 `enforceCap` 的唯一真实触发条件。
  // ⚠️ 目标值必须 ≥ `HOT_TABLE_MIN_ENTRIES`（50）：`cap()` 对小于下界的值**退回默认
  // 2000**（那是「不静默变成 0」的护栏），拿 10 当目标只会测到那次兜底，而不是淘汰。
  const SEEDED = 80; // 上限 200 → 调小到 50 淘汰 30 条；播种量必须多过 50 才测得到淘汰
  const build = () => {
    let cap = 200;
    const t = new HotnessTable(undefined, undefined, () => cap);
    seed(t, SEEDED);
    t.snapshot(300); // 建立缓存
    return { t, setCap: (n) => { cap = n; } };
  };
  const cases = [
    ['consume（事件入口）', (t) => t.consume({
      type: 'user/message', seq: 999_001, data: { content: [{ type: 'text', text: '新事件' }], source: { kind: 'user' } },
    }, 'sx')],
    ['recordUserText（新条目）', (t) => t.recordUserText('新条目', 999_002, 'sy')],
    ['recordUserText（既有条目 +1 频次）', (t) => t.recordUserText('短语-1', 999_003, 'sz')],
    ['restoreEntry（插入）', (t) => t.restoreEntry('恢复插入', 7)],
    ['restoreEntry（合并到既有条目）', (t) => t.restoreEntry('短语-2', 7)],
    ['setPinned（固定）', (t) => t.setPinned('短语-3', true)],
    ['setPinned（取消固定）', (t) => {
      t.setPinned('短语-4', true);  // 先固定（这一步自己也换引用，见上一行）
      t.snapshot(300);              // 重新建立缓存，让下面这一次成为唯一变更
      t.setPinned('短语-4', false);
      return true;
    }],
    ['deleteEntry', (t) => t.deleteEntry('短语-5')],
    ['addEntry（新增）', (t) => t.addEntry('手工新增', true)],
    ['clearAll（清空）', (t) => t.clearAll()],
  ];

  for (const [name, mutate] of cases) {
    const { t } = build();
    const before = t.snapshot(300);
    const ret = mutate(t);
    assert.ok(ret !== false, `（前置）${name} 返回 false＝这次操作是 no-op，样本不成立`);
    const after = t.snapshot(300);
    assert.notEqual(after, before,
      `${name}：改完之后 snapshot(300) 仍是同一个引用 ⇒ 这条变更路径漏了版本号递增，`
      + '界面上会表现为「热表已经变了，推送还是旧的那一份」且一声不响');
  }

  // enforceCap 单独一格：它只在**上限被调小**之后才真的淘汰，且淘汰是另一条改表路径
  // （`evictLeastRecent`），漏了递增同样会静默陈旧。
  {
    const { t, setCap } = build();
    const before = t.snapshot(300);
    assert.equal(before.length, SEEDED, `（前置）播种了 ${SEEDED} 条，快照却是 ${before.length} 条`);
    setCap(50); // = HOT_TABLE_MIN_ENTRIES：合法的最小上限，正好淘汰 30 条
    const dropped = t.enforceCap();
    assert.equal(t.size, 50, `（前置）enforceCap 没有把表收敛到 50（仍 ${t.size} 条，dropped=${dropped}）`);
    const after = t.snapshot(300);
    assert.notEqual(after, before, 'enforceCap 淘汰了 30 条，快照却没换引用 ⇒ evictLeastRecent 漏了 touch');
    assert.equal(after.length, 50, `收敛后快照应只剩 50 条（实际 ${after.length}）—— 内容也必须跟着变`);
  }

  // 反向（防过度失效）：**真的没变**的调用不许换引用，否则记忆化退化成「每次都重算」。
  {
    const { t } = build();
    const before = t.snapshot(300);
    t.recordUserText('短语-1', 1, 'seed-1'); // 同会话相邻重复 → 早退，不计频次
    t.setPinned('短语-6', false);            // 已经是 false → no-op
    t.deleteEntry('根本不存在的条目');        // no-op
    t.restoreEntry('', 1);                   // 非法入参 → 早退
    assert.equal(t.snapshot(300), before,
      '无变更的调用也顶了版本号 —— 记忆化会退化成「每次都重算」，性能收益归零');
  }
});

// ═══ 6. applyOps 路径（管理面板的 5 个分支都得换引用）═══════════════════════
await run('⑥ applyOps 的 delete / pin / add / clear 分支都必须让快照换引用', async () => {
  const ctx = new Context();
  if (ctx.logger === undefined) ctx.logger = console;
  const { hotness, persistence } = setupHotnessPersistence(ctx);
  try {
    seed(hotness, 40);
    const steps = [
      ['pin', [{ op: 'pin', text: '短语-1', pinned: true }]],
      ['add', [{ op: 'add', text: '手工候选', pinned: true }]],
      ['delete', [{ op: 'delete', text: '短语-2' }]],
      ['clear', [{ op: 'clear' }]],
    ];
    for (const [name, ops] of steps) {
      if (name !== 'clear') {
        // 清空之后表是空的，前面的分支要先重新播种才有样本
      } else {
        seed(hotness, 40);
      }
      const before = hotness.snapshot(300);
      const changed = persistence.applyOps(ops);
      assert.equal(changed > 0, true, `（前置）applyOps 的 ${name} 分支没产生变化，样本不成立`);
      assert.notEqual(hotness.snapshot(300), before,
        `applyOps 的 ${name} 分支改了热表却没换快照引用 ⇒ 管理面板「点了没反应」（#179 同款）`);
    }
  } finally {
    await persistence.close();
  }
});

// ═══ 7. 源码级接线扫描：每处改表之后、离开方法之前必须有 touch ═══════════════
await run('⑦ src/hotness.ts 里每一处改表的语句后面都必须跟 this.touch()', () => {
  // 判据是**控制流**而不是「同一行」：从每个改表语句往后扫，在遇到 `return` 或方法结束
  // （顶到 2 空格缩进的 `}` / 文件级 `}`）之前，必须见到 `this.touch()`。
  // 这样「一个方法里随便哪处 touch 蒙过去」不成立：分支里有 `return`，它自己得接上；
  // 而 `clearAll` 那种「循环里删、循环后 touch」是合法形状（中途没有 return）。
  const MUTATIONS = [
    /this\.table\.set\(/,
    /this\.table\.delete\(/,
    /prev\.count\s*\+=/,
    /prev\.pinned\s*=(?!=)/,
    /entry\.pinned\s*=(?!=)/,
  ];
  const isMutation = (line) => MUTATIONS.some((re) => re.test(line));
  /** 这一行是「离开本方法」的出口吗（return 语句 / 方法或类的结束括号）。 */
  const isExit = (line) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return false;
    if (/^  \}/.test(line) || /^\}/.test(line)) return true;
    return /\breturn\b/.test(line);
  };

  /** 返回违规行（行号 + 原文），与「逐处注入」的自证共用一个扫描器。 */
  const scan = (lines) => {
    const offenders = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (!isMutation(lines[i])) continue;
      let ok = false;
      for (let j = i; j < Math.min(lines.length, i + 40); j += 1) {
        if (j > i && lines[j].includes('this.touch()')) { ok = true; break; }
        if (j > i && isExit(lines[j])) break;
      }
      if (!ok) offenders.push(`${i + 1}: ${lines[i].trim()}`);
    }
    return offenders;
  };

  const src = readFileSync(join(root, 'src/hotness.ts'), 'utf8').split('\n');
  const offenders = scan(src);
  assert.deepEqual(offenders, [],
    `这些改表语句之后、离开方法之前没有 this.touch()，即漏了一处版本号递增（症状是「热表变了、推送还是旧的」）：\n        ${offenders.join('\n        ')}`);
  assert.ok(src.join('\n').includes('private touch(): void'), '找不到 touch() 本体 —— 判据锚点失效（是不是改名了？）');
  const mutationCount = src.filter(isMutation).length;
  assert.ok(mutationCount >= 9,
    `只扫到 ${mutationCount} 处改表语句 —— 判据的覆盖面缩水了（src/hotness.ts 至少 9 处）`);

  // 自证（闸必须可证伪）：把**每一处** touch 逐个抽掉，扫描器必须每次都报出来。
  // 逐个抽（而不是一次抽光）是关键：一次抽光只能证明「总数会少」，证明不了「逐条接线」。
  const touched = [];
  src.forEach((line, i) => { if (/this\.touch\(\)/.test(line) && !/private touch\(\)/.test(line)) touched.push(i); });
  assert.ok(touched.length >= 9, `只找到 ${touched.length} 处 touch() 调用 —— 覆盖率缩水`);
  for (const idx of touched) {
    const injected = src.map((l, k) => (k === idx ? l.replace(/this\.touch\(\);/g, '/*touch 被删掉了*/') : l));
    const caught = scan(injected);
    assert.ok(caught.length > 0,
      `抽掉第 ${idx + 1} 行的 this.touch() 之后扫描器没报 —— 「逐处接线」这条判据是瞎的：${src[idx].trim()}`);
  }
});

// ═══ 8. 缓存格数有界（按 limit 的缓存不许变成内存增长的新入口）═════════════
await run('⑧ 记忆化最多留 2 格：连取多个不同 limit 之后格数不涨', () => {
  assert.equal(SNAPSHOT_MEMO_SLOTS, 2, '格数常量变了 —— 先确认「推送 K 与回合 K 各一格」的推导仍然成立');
  const t = seed(new HotnessTable(), CAP);
  for (const k of [300, 2000, 50, 777, 1, 999]) t.snapshot(k);
  // `snapshots` 是 TS private，运行时仍是可读属性（本脚本读它只是为了证明「有界」）。
  const slots = t.snapshots;
  assert.ok(Array.isArray(slots), '读不到记忆化格（实现形状变了？判据要跟着改）');
  assert.ok(slots.length <= SNAPSHOT_MEMO_SLOTS, `缓存格数涨到了 ${slots.length}（上限 ${SNAPSHOT_MEMO_SLOTS}）`);
  // 且每个 K 的内容仍然正确（淘汰格不等于算错）
  assert.equal(t.snapshot(50).length, 50);
  assert.equal(t.snapshot(999).length, 999);
  assert.equal(t.snapshot(0).length, CAP, 'K<=0 表示不限，应返回全表');
});

// ═══ 9. 性能：同版本重复取快照必须比「每次重算」便宜一个量级 ══════════════
await run('⑨ 2000 条表、100 次同版本 snapshot(300)：数值上可分辨的加速比', () => {
  const t = seed(new HotnessTable(), CAP);
  const dump = t.snapshot(0); // 2000 条的权威内容（记忆化一次，作为基线算法的输入）
  // 「改前」的等价实现：与旧版 snapshot 同形的全表拷贝 + 两次 filter + sort + slice + map。
  const baseline = (limit) => {
    const entries = dump.map((e) => ({ text: e.text, count: e.count, lastSeq: 0, pinned: e.pinned === true }));
    const pinned = entries.filter((e) => e.pinned);
    const rest = entries.filter((e) => !e.pinned).sort((a, b) => b.count - a.count || b.lastSeq - a.lastSeq);
    const ranked = [...pinned, ...rest];
    const slice = limit > 0 ? ranked.slice(0, limit) : ranked;
    return slice.map(({ text, count, pinned: isPinned }) => (isPinned ? { text, count, pinned: true } : { text, count }));
  };
  const REP = 100;
  let sink = 0;
  // 预热两路，避免把 JIT 升温记到先跑的那一路头上
  for (let i = 0; i < 20; i += 1) { sink += baseline(300).length + t.snapshot(300).length; }
  const t0 = performance.now();
  for (let i = 0; i < REP; i += 1) sink += baseline(300).length;
  const baseMs = performance.now() - t0;
  const t1 = performance.now();
  for (let i = 0; i < REP; i += 1) sink += t.snapshot(300).length;
  const memoMs = performance.now() - t1;
  // 加速比按「显著量级」判（本仓口径：真实耗时 0~1ms 时不要拿翻转符号当变异）：
  // 基线实测 ≈20–25 ms，命中路径 ≈0.01 ms ⇒ 比值的量级是 10²–10³，阈值取 20 非常宽松。
  const ratio = baseMs / Math.max(memoMs, 1e-9);
  console.log(`      改前等价实现 100 次：${baseMs.toFixed(3)} ms（${(baseMs / REP).toFixed(4)} ms/次）`);
  console.log(`      记忆化     100 次：${memoMs.toFixed(3)} ms（${(memoMs / REP).toFixed(4)} ms/次）`);
  console.log(`      加速比 ≈ ${ratio.toFixed(1)}×（sink=${sink}）`);
  assert.ok(baseMs >= 2, `基线只花了 ${baseMs.toFixed(3)} ms —— 样本太小，比值的量级不可信（机器太快/表太小？）`);
  assert.ok(ratio >= 20,
    `加速比只有 ${ratio.toFixed(1)}×（<20×）—— 记忆化没有生效，或命中路径上引入了别的开销`);
});

console.log(failed === 0
  ? '\n✅ hotness-snapshot-memo-smoke: 全部通过（同引用 / 冻结 / 换引用 / 不串 K / 逐入口 / 接线 / 有界 / 性能）'
  : `\n❌ hotness-snapshot-memo-smoke: ${failed} 条不合格`);
process.exit(failed === 0 ? 0 : 1);
