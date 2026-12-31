/**
 * `src/completion-gate.ts` 的单测：入口/抢占/settle 三张判定表 + 报文 + 墙钟上界。
 *
 * 重点是 `armCompletionDeadline` 的**归属**：超时权威（timer signal）与交付面
 * （`AbortSignal.any` 融合 signal）分成两个之后，「上游先中止」「上游 arm 时已中止」
 * 「到点判死」三条路各自落在哪一侧。冒烟链的 completion-pipeline / completion-backoff
 * 驱动整条链；这里只钉纯函数与融合语义本身。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  armCompletionDeadline,
  completionExitTrace,
  completionFaultMessage,
  decideCompletionEntry,
  decideCompletionSettle,
  decideInflightPreemption,
} from '../src/completion-gate.ts';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('decideCompletionEntry（出口 1/2/3，顺序即语义）', () => {
  const base = { inlineEnabled: true, trimmedChars: 10, inlineMinChars: 3, sessionExists: true };

  it('全过 ⇒ proceed', () => {
    assert.deepEqual(decideCompletionEntry(base), { action: 'proceed', reason: 'generate' });
  });

  it('开关关着 ⇒ inline-disabled，且**先于**短草稿判（顺序不可换）', () => {
    const verdict = decideCompletionEntry({ ...base, inlineEnabled: false, trimmedChars: 0 });
    assert.equal(verdict.action, 'trace');
    assert.equal(verdict.action === 'trace' && verdict.reason, 'inline-disabled');
  });

  it('短于阈值 ⇒ draft-too-short', () => {
    const verdict = decideCompletionEntry({ ...base, trimmedChars: 2 });
    assert.equal(verdict.action === 'trace' && verdict.reason, 'draft-too-short');
  });

  it('会话不存在 ⇒ session-missing', () => {
    const verdict = decideCompletionEntry({ ...base, sessionExists: false });
    assert.equal(verdict.action === 'trace' && verdict.reason, 'session-missing');
  });
});

describe('decideInflightPreemption（抢占判据）', () => {
  it('新草稿只是在追加（startsWith）⇒ keep', () => {
    assert.equal(decideInflightPreemption('hello', 'hello world'), 'keep');
    assert.equal(decideInflightPreemption('hello', 'hello'), 'keep');
  });

  it('删字/改字/整段替换 ⇒ preempt', () => {
    assert.equal(decideInflightPreemption('hello world', 'hello'), 'preempt');
    assert.equal(decideInflightPreemption('abc', 'xyz'), 'preempt');
  });

  it('在途草稿读不到 ⇒ preempt（宁可多中止，不让「判不了」变成「永远 keep」）', () => {
    assert.equal(decideInflightPreemption(undefined, 'anything'), 'preempt');
  });
});

describe('decideCompletionSettle（出口 4/5 + 超时 + failed 的优先级）', () => {
  const base = { phase: 'resolve' as const, ownsSlot: true, aborted: false, timedOut: false, reported: undefined };

  it('已报过 ⇒ skip 且指名先前那条（不重复留痕）', () => {
    const verdict = decideCompletionSettle({ ...base, reported: 'timeout', timedOut: false });
    assert.deepEqual(verdict, { action: 'skip', reason: 'already-reported', reportedAs: 'timeout' });
  });

  it('超时优先于槽位归属（先报 timeout）', () => {
    const verdict = decideCompletionSettle({ ...base, timedOut: true, ownsSlot: false });
    assert.equal(verdict.action === 'trace' && verdict.reason, 'timeout');
  });

  it('槽位不属于本次 ⇒ superseded', () => {
    const verdict = decideCompletionSettle({ ...base, ownsSlot: false });
    assert.equal(verdict.action === 'trace' && verdict.reason, 'superseded');
  });

  it('reject 且被中止 ⇒ aborted（历史上这条永久静默）', () => {
    const verdict = decideCompletionSettle({ ...base, phase: 'reject', aborted: true });
    assert.equal(verdict.action === 'trace' && verdict.reason, 'aborted');
  });

  it('reject 其余 ⇒ failed；resolve 且占槽 ⇒ deliver', () => {
    assert.equal(decideCompletionSettle({ ...base, phase: 'reject' }).action === 'trace'
      && (decideCompletionSettle({ ...base, phase: 'reject' }) as { reason: string }).reason, 'failed');
    assert.deepEqual(decideCompletionSettle(base), { action: 'proceed', reason: 'deliver' });
  });
});

describe('completionExitTrace（留痕参数表）', () => {
  it('timeout 逐次必报（every 1 / warn）；failed 沿用 50 / warn', () => {
    assert.deepEqual(completionExitTrace('timeout'), { kind: 'completion-timeout', every: 1, level: 'warn' });
    assert.deepEqual(completionExitTrace('failed'), { kind: 'completion-failed', every: 50, level: 'warn' });
    assert.equal(completionExitTrace('superseded').level, 'debug');
  });
});

describe('completionFaultMessage（报文只许有字符数，没有正文）', () => {
  const ctx = { sessionId: 's1', draftChars: 7, inlineMinChars: 3, elapsedMs: 12, deadlineMs: 45_000, errorText: 'boom' };

  it('failed 沿用旧串（fault-signature-smoke 与现场 grep 依赖它）', () => {
    assert.equal(
      completionFaultMessage('failed', ctx),
      'completion failed for session s1 after 12ms: boom',
    );
  });

  it('timeout 带墙钟上界；各出口都只带 session/chars 不带草稿正文', () => {
    assert.match(completionFaultMessage('timeout', ctx), /no settle within 45000ms/);
    const msg = completionFaultMessage('draft-too-short', ctx);
    assert.match(msg, /draftChars=7/);
    assert.match(msg, /minChars=3/);
    assert.ok(!msg.includes('the draft body')); // 类型里根本没有 draft 键，这条是哨兵
  });
});

describe('armCompletionDeadline（融合信号的归属）', () => {
  it('到点判死：onTimeout 恰好一次，融合信号中止，dispose 幂等', async () => {
    const upstream = new AbortController();
    let fired = 0;
    const wall = armCompletionDeadline(upstream.signal, 20, () => { fired += 1; });
    assert.equal(fired, 0);
    await sleep(60);
    assert.equal(fired, 1);
    assert.ok(wall.signal.aborted);
    wall.dispose();
    wall.dispose(); // 幂等：第二次不抛也不重复回调
    assert.equal(fired, 1);
    upstream.abort(); // 事后再中止上游也不该再触发判死
    assert.equal(fired, 1);
  });

  it('上游 arm 时**已经**中止：timer 照样到点（旧实现会顺手把界撤掉）', async () => {
    const upstream = new AbortController();
    upstream.abort();
    let fired = 0;
    const wall = armCompletionDeadline(upstream.signal, 20, () => { fired += 1; });
    await sleep(60);
    assert.equal(fired, 1, '融合信号一出生就 aborted 也不许吃掉超时权威');
    wall.dispose();
  });

  it('上游先到点中止：融合信号中止，但 onTimeout 不响（归属不分错误报）', async () => {
    const upstream = new AbortController();
    let fired = 0;
    const wall = armCompletionDeadline(upstream.signal, 200, () => { fired += 1; });
    upstream.abort();
    assert.ok(wall.signal.aborted);
    await sleep(40);
    assert.equal(fired, 0, '到点之前上游中止 ⇒ 这不是超时');
    wall.dispose();
  });

  it('dispose 提前清掉 timer：之后到点也不回调', async () => {
    const upstream = new AbortController();
    let fired = 0;
    const wall = armCompletionDeadline(upstream.signal, 20, () => { fired += 1; });
    wall.dispose();
    await sleep(50);
    assert.equal(fired, 0);
    assert.ok(!wall.signal.aborted || upstream.signal.aborted);
  });
});