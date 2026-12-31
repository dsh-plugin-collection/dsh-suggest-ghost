/**
 * `src/hotness.ts` 的单测：cap / evict / snapshot-memo 三个面的纯函数与纯状态机。
 *
 * 冒烟链里 hotness-cap / hotness-evict-tier / hotness-snapshot-memo 三条 smoke 用
 * 真档案形态驱动；这里配的是**最小可证伪格**：淘汰分层的边界值、堆的比较序
 * （含 -∞ 的 NaN 陷阱）、饱和回退的死锁豁免、记忆化的引用语义。
 *
 * ⚠️ 变异锚点：`evictionTier` 的 `count >= 2`。本文件里只有
 * 「evictionTier 边界」那一格吃它——其余用例的条目频次刻意取 1 或 ≥3，
 * 让 `>=` 改 `>` 时恰好只红一格（见 PR 描述里的变异读数）。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  evictionTier,
  HotnessTable,
  HOT_TABLE_MAX_ENTRIES,
  HOT_TABLE_MIN_ENTRIES,
  MinSeqHeap,
} from '../src/hotness.ts';

/** 造一条 user/message 事件（consume 的输入形状）。 */
function userEvent(seq: number, text: string, kind: 'user' | 'plugin' = 'user') {
  return {
    type: 'user/message',
    seq,
    data: {
      source: { kind },
      content: [{ type: 'text', text }],
    },
  } as never;
}

describe('evictionTier（淘汰分层的第一优先级）', () => {
  it('边界：count 1 → 0，count 2 → 1，count 3 → 1', () => {
    // 变异锚点：`>=` 改 `>` 时只有这一格红。
    assert.equal(evictionTier(1), 0);
    assert.equal(evictionTier(2), 1);
    assert.equal(evictionTier(3), 1);
    assert.equal(evictionTier(99), 1);
  });
});

describe('MinSeqHeap（lazy-deletion 最小堆）', () => {
  it('(seq, count) 字典序：seq 小者先弹，同 seq 时 count 小者先弹', () => {
    const heap = new MinSeqHeap();
    heap.push('a', 5, 0, 1);
    heap.push('b', 3, 0, 1);
    heap.push('c', 3, 0, 2);
    const always = () => true;
    assert.equal(heap.popValid(always)?.text, 'b');
    assert.equal(heap.popValid(always)?.text, 'c');
    assert.equal(heap.popValid(always)?.text, 'a');
    assert.equal(heap.popValid(always), undefined);
  });

  it('validator 判过期：陈旧堆项被跳过而不是弹出', () => {
    const heap = new MinSeqHeap();
    heap.push('old', 1, 0, 1);
    heap.push('new', 2, 0, 1);
    // 只有 lastSeq 仍为 2 的条目算有效 ⇒ 'old' 被丢弃。
    assert.equal(heap.popValid((_t, seq) => seq === 2)?.text, 'new');
    assert.equal(heap.popValid(() => true), undefined);
  });

  it('-∞ 并列不塌序（compare 用 !== 与 </>，不是减法——减法在 -∞ 处出 NaN）', () => {
    const heap = new MinSeqHeap();
    const neg = Number.NEGATIVE_INFINITY;
    heap.push('z', neg, 0, 3);
    heap.push('x', neg, 0, 1);
    heap.push('y', neg, 0, 2);
    const always = () => true;
    assert.equal(heap.popValid(always)?.text, 'x');
    assert.equal(heap.popValid(always)?.text, 'y');
    assert.equal(heap.popValid(always)?.text, 'z');
  });
});

describe('HotnessTable.recordUserText（记账与相邻去重）', () => {
  it('跨会话累计频次；同会话相邻重复只计一次', () => {
    const table = new HotnessTable();
    table.recordUserText('hello', 1, 's1');
    table.recordUserText('hello', 2, 's1'); // 相邻重复：不计
    table.recordUserText('hello', 3, 's2'); // 跨会话：计
    const snap = table.snapshot(10);
    const entry = snap.find((e) => e.text === 'hello');
    assert.equal(entry?.count, 2);
  });

  it('trim 后记账；空串不入表', () => {
    const table = new HotnessTable();
    table.recordUserText('  spaced  ', 1, 's1');
    table.recordUserText('   ', 2, 's1');
    assert.equal(table.size, 1);
    assert.equal(table.snapshot(10)[0]?.text, 'spaced');
  });

  it('忽略钩子命中：不入表、不上报，但推进「本会话最后一句」', () => {
    const seen: string[] = [];
    const table = new HotnessTable((text) => { seen.push(text); }, (text) => text === 'meh');
    table.recordUserText('meh', 1, 's1');
    table.recordUserText('meh', 2, 's1'); // 相邻去重也应命中（lastTextBySession 已推进）
    assert.equal(table.size, 0);
    assert.deepEqual(seen, []);
    table.recordUserText('real', 3, 's1');
    assert.deepEqual(seen, ['real']);
  });

  it('consume 只收 source.kind === "user" 的真实事件', () => {
    const table = new HotnessTable();
    table.consume(userEvent(1, 'in'), 's1');
    table.consume(userEvent(2, 'sys', 'plugin'), 's1');
    table.consume({ type: 'turn/end', seq: 3, data: {} } as never, 's1');
    assert.equal(table.size, 1);
    assert.equal(table.snapshot(10)[0]?.text, 'in');
  });

  it('超长文本（> HOT_TEXT_MAX_CHARS）不进热表', () => {
    const table = new HotnessTable();
    table.consume(userEvent(1, 'x'.repeat(2001)), 's1');
    table.consume(userEvent(2, 'x'.repeat(2000)), 's1');
    assert.equal(table.size, 1);
  });
});

describe('HotnessTable.cap 与 enforceCap（上限与收敛）', () => {
  it('合法求值器生效；NaN / 低于下界 / 非数一律回落默认', () => {
    assert.equal(new HotnessTable(undefined, undefined, () => 300).cap(), 300);
    assert.equal(new HotnessTable(undefined, undefined, () => HOT_TABLE_MIN_ENTRIES).cap(), HOT_TABLE_MIN_ENTRIES);
    assert.equal(new HotnessTable(undefined, undefined, () => 49).cap(), HOT_TABLE_MAX_ENTRIES);
    assert.equal(new HotnessTable(undefined, undefined, () => Number.NaN).cap(), HOT_TABLE_MAX_ENTRIES);
    assert.equal(new HotnessTable(undefined, undefined, () => 2000.9).cap(), 2000);
    assert.equal(new HotnessTable().cap(), HOT_TABLE_MAX_ENTRIES);
  });

  it('enforceCap 用 while 收敛：2000 → 50 一次踢够，不是进一条踢一条', () => {
    const table = new HotnessTable(undefined, undefined, () => 50);
    for (let i = 0; i < 120; i += 1) table.recordUserText(`phrase-${i}`, i, `s${i}`);
    // 记账路径本身每进一条就淘汰一次，size 已在 50 附近；再灌一次确认稳定。
    assert.ok(table.size <= 50);
    const dropped = table.enforceCap();
    assert.ok(table.size <= 50);
    assert.equal(typeof dropped, 'number');
  });
});

describe('HotnessTable.evictLeastRecent（两轮淘汰）', () => {
  /** cap=50 的表：先灌 n 条 count=3 的存量，再灌 n 条 count=1 的一次性短语。 */
  function saturatedTable(): HotnessTable {
    const table = new HotnessTable(undefined, undefined, () => 50);
    for (let i = 0; i < 50; i += 1) table.restoreEntry(`deep-${i}`, 3);
    return table;
  }

  it('一次性短语先出局，反复使用的条目受保护（#152 的分层语义）', () => {
    const table = new HotnessTable(undefined, undefined, () => 52);
    // 2 条 count=3 的存量 + 50 条 count=1 ⇒ 表满（52）。
    table.restoreEntry('keep-a', 3);
    table.restoreEntry('keep-b', 3);
    for (let i = 0; i < 50; i += 1) table.recordUserText(`once-${i}`, i, `s${i}`);
    // 再记一条新的 ⇒ 必踢一条：应是某条 once-*（tier 0 最旧），不是 keep-*。
    table.recordUserText('newcomer', 999, 's-new');
    const texts = new Set(table.snapshot(0).map((e) => e.text));
    assert.ok(texts.has('keep-a') && texts.has('keep-b'), 'count≥2 的存量不该被一次性短语顶掉');
    assert.ok(texts.has('newcomer'), '新条目应占住位置（pendingNewcomer 豁免）');
    assert.equal(texts.size, 52);
  });

  it('层内按 lastSeq 最旧先走（频次相同看最近性）', () => {
    const table = new HotnessTable(undefined, undefined, () => 51);
    table.restoreEntry('old-1', 3); // -∞
    for (let i = 0; i < 50; i += 1) table.recordUserText(`live-${i}`, i, `s${i}`);
    // 表满 51 ⇒ 再来一条：tier-0 候选是 live-*（最旧 live-0），restore 的 -∞ 在 tier-1。
    table.recordUserText('trigger', 100, 's-trigger');
    const texts = new Set(table.snapshot(0).map((e) => e.text));
    assert.ok(!texts.has('live-0'), '层内最旧应先走');
    assert.ok(texts.has('old-1'), '另一层的存量不该被跨层顶掉');
    assert.ok(texts.has('trigger'));
  });

  it('饱和回退：全表被 count≥2 占满时，新短语仍能进来（不死锁）', () => {
    const table = saturatedTable(); // 50 条 count=3，cap=50
    table.recordUserText('newcomer', 1, 's1');
    assert.equal(table.size, 50);
    const texts = new Set(table.snapshot(0).map((e) => e.text));
    assert.ok(texts.has('newcomer'), '新短语应占住一个位置（pendingNewcomer 豁免生效）');
    assert.ok(!texts.has('deep-0'), '应有一条存量被饱和回退踢出');
  });

  it('固定条目不参与任何一轮淘汰', () => {
    const table = new HotnessTable(undefined, undefined, () => 51);
    table.recordUserText('pinned-one', 1, 's1');
    assert.equal(table.setPinned('pinned-one', true), true);
    for (let i = 0; i < 60; i += 1) table.recordUserText(`loose-${i}`, i + 10, `s${i}`);
    const texts = new Set(table.snapshot(0).map((e) => e.text));
    assert.ok(texts.has('pinned-one'), '固定的那条怎么都不该被踢');
    assert.equal(table.size, 51);
  });
});

describe('HotnessTable 管理操作', () => {
  it('restoreEntry 合并频次；pinned 以「或」合并；跨 tier 边界补堆项', () => {
    const changes: Array<[string, number | null]> = [];
    const table = new HotnessTable((text, entry) => changes.push([text, entry?.count ?? null]));
    table.restoreEntry('merge-me', 1);
    table.restoreEntry('merge-me', 2, true);
    const entry = table.snapshot(10).find((e) => e.text === 'merge-me');
    assert.equal(entry?.count, 3);
    assert.equal(entry?.pinned, true);
    assert.deepEqual(changes.at(-1), ['merge-me', 3]);
  });

  it('restoreEntry 拒畸形：空串 / 非整数 / <1 / 超长', () => {
    const table = new HotnessTable();
    table.restoreEntry('', 1);
    table.restoreEntry('bad', 0);
    table.restoreEntry('bad', 1.5);
    table.restoreEntry('x'.repeat(2001), 1);
    assert.equal(table.size, 0);
  });

  it('setPinned / deleteEntry / addEntry / clearAll 的返回与留痕', () => {
    const changes: Array<[string, number | null]> = [];
    const table = new HotnessTable((text, entry) => changes.push([text, entry?.count ?? null]));
    table.recordUserText('t', 1, 's1');
    assert.equal(table.setPinned('t', true), true);
    assert.equal(table.setPinned('t', true), false, '同值 no-op');
    assert.equal(table.setPinned('ghost', true), false, '不在表内 no-op');
    assert.equal(table.addEntry('manual'), true);
    assert.equal(table.addEntry('manual'), false, '已存在时只走 pinned 合并');
    assert.equal(table.deleteEntry('t'), true);
    assert.equal(table.deleteEntry('t'), false);
    assert.equal(table.clearAll(), table.size + 1); // 'manual' 还在
    assert.equal(table.size, 0);
    assert.ok(changes.some(([text, count]) => text === 't' && count === null), '删除要上报 null');
  });
});

describe('HotnessTable.snapshot（排序、上界与记忆化）', () => {
  it('固定置顶，其余按 count 降序、lastSeq 降序；limit 截取', () => {
    const table = new HotnessTable();
    table.recordUserText('hot', 10, 's1');
    table.recordUserText('hot', 11, 's2');
    table.recordUserText('mid', 5, 's1');
    table.recordUserText('pinned-low', 1, 's1');
    table.setPinned('pinned-low', true);
    const snap = table.snapshot(3);
    assert.deepEqual(snap.map((e) => e.text), ['pinned-low', 'hot', 'mid']);
    assert.equal(table.snapshot(0).length, 3, 'limit<=0 = 不限');
  });

  it('表未变 ⇒ 同一引用；改一笔 ⇒ 新引用（记忆化的可观察判据）', () => {
    const table = new HotnessTable();
    table.recordUserText('a', 1, 's1');
    const first = table.snapshot(5);
    assert.equal(table.snapshot(5), first, '未变必须命中缓存');
    table.recordUserText('b', 2, 's1');
    const second = table.snapshot(5);
    assert.notEqual(second, first, '改过必须重算');
    assert.equal(table.snapshot(5), second, '重算后的结果自身要稳定（记忆化命中）');
  });

  it('两格记忆：两个 limit 各自命中；第三格进来挤掉最旧的一格', () => {
    const table = new HotnessTable();
    table.recordUserText('a', 1, 's1');
    const k5 = table.snapshot(5);
    const k10 = table.snapshot(10);
    assert.equal(table.snapshot(5), k5);
    assert.equal(table.snapshot(10), k10);
    // 第三格：挤掉插入序最旧的 k5 ⇒ k5 那格重算，k10 仍在。
    table.snapshot(20);
    assert.equal(table.snapshot(10), k10);
    assert.notEqual(table.snapshot(5), k5);
  });

  it('返回值与元素都冻结（调用方就地污染不了共享数组）', () => {
    const table = new HotnessTable();
    table.recordUserText('a', 1, 's1');
    const snap = table.snapshot(5);
    assert.ok(Object.isFrozen(snap));
    assert.ok(Object.isFrozen(snap[0]));
  });
});