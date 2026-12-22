#!/usr/bin/env node
/**
 * Multi-session visibility regressions.
 *
 * The host's `_push` cell is a single global broadcast. A client viewing A can
 * therefore receive a valid suggestion for B after it already received A's.
 * That must not erase A's suggestion. A detached/replaced overlay must also be
 * repainted even when the desired text key did not change.
 */
import assert from 'node:assert/strict';
import {
  canReusePaintedOverlay,
  retainedAfterPush,
  selectDisplayedSuggestion,
} from '../src/client/ghost-visibility.ts';

let failed = 0;
const run = (name, fn) => {
  try {
    fn();
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  ✗ ${name}\n      ${String(error?.message ?? error).split('\n')[0]}`);
  }
};

const A = 'session-a';
const B = 'session-b';
const sug = (text) => ({ turn: 1, baseSeq: 2, text, truncated: false, acceptKey: 'Tab' });
const frameA = { frame: 1, final: true };
const frameB = { frame: 4, final: true };
const legacy = { frame: 0, final: true };
const incoming = (over = {}) => ({
  activeSessionId: A,
  ownerSessionId: A,
  suggestion: sug('A 的建议'),
  frame: frameA,
  regenPending: false,
  ...over,
});

run('foreign push keeps the active session own retained suggestion', () => {
  let retained = null;
  retained = retainedAfterPush(retained, incoming());
  assert.equal(retained?.sessionId, A);
  retained = retainedAfterPush(retained, incoming({
    ownerSessionId: B, suggestion: sug('B 的建议'), frame: frameB,
  }));
  assert.equal(retained?.sessionId, A, 'B overwrote A');
  const shown = selectDisplayedSuggestion({
    currentId: A, globalSuggestion: sug('B 的建议'), globalOwner: B,
    globalFrame: frameB, globalPending: false, retained,
  });
  assert.equal(shown.suggestion?.text, 'A 的建议');
  assert.deepEqual(shown.frame, frameA);
  assert.equal(shown.foreignOwned, true);
  assert.equal(shown.fromRetained, true);
});

run('global null/error from another session does not erase retained suggestion', () => {
  const retained = retainedAfterPush(null, incoming());
  const shown = selectDisplayedSuggestion({
    currentId: A, globalSuggestion: null, globalOwner: null,
    globalFrame: legacy, globalPending: false, retained,
  });
  assert.equal(shown.suggestion?.text, 'A 的建议');
  assert.equal(shown.pending, false);
});

run('explicit null for the active session clears retention', () => {
  const retained = retainedAfterPush(incoming(), incoming({ suggestion: null }));
  assert.equal(retained, null);
  const shown = selectDisplayedSuggestion({
    currentId: A, globalSuggestion: null, globalOwner: null,
    globalFrame: legacy, globalPending: false, retained,
  });
  assert.equal(shown.suggestion, null);
});

run('retained pending flag and frame follow the cached own payload', () => {
  const retained = retainedAfterPush(null, incoming({ regenPending: true }));
  const shown = selectDisplayedSuggestion({
    currentId: A, globalSuggestion: sug('B 的建议'), globalOwner: B,
    globalFrame: frameB, globalPending: false, retained,
  });
  assert.equal(shown.pending, true);
  assert.deepEqual(shown.frame, frameA);
});

run('switching sessions ignores the old session cache until the new own push arrives', () => {
  const retainedA = retainedAfterPush(null, incoming());
  const prev = selectDisplayedSuggestion({
    currentId: B, globalSuggestion: sug('A 的建议'), globalOwner: A,
    globalFrame: frameA, globalPending: true, retained: retainedA,
  });
  assert.equal(prev.suggestion, null, 'A suggestion leaked into B');
  const retainedB = retainedAfterPush(null, incoming({
    activeSessionId: B, ownerSessionId: B, suggestion: sug('B 的建议'), frame: frameB, regenPending: false,
  }));
  const shown = selectDisplayedSuggestion({
    currentId: B, globalSuggestion: sug('B 的建议'), globalOwner: B,
    globalFrame: frameB, globalPending: false, retained: retainedB,
  });
  assert.equal(shown.suggestion?.text, 'B 的建议');
  assert.equal(shown.fromRetained, false);
  assert.equal(shown.frame, frameB);
});

run('detached overlay with an unchanged key must repaint', () => {
  assert.equal(canReusePaintedOverlay('llm:A', 'llm:A', true), true);
  assert.equal(canReusePaintedOverlay('llm:A', 'llm:A', false), false,
    'painted=false was skipped by stale shown-cache guard');
  assert.equal(canReusePaintedOverlay('llm:A', 'llm:B', true), false);
  assert.equal(canReusePaintedOverlay(null, 'llm:A', true), false);
});

if (failed > 0) {
  console.error(`\n❌ multi-session-ghost-smoke: ${failed} group(s) failed`);
  process.exit(1);
}
console.log('\n✅ multi-session-ghost-smoke: visible own suggestion survives foreign pushes and repaints after detach');
process.exit(0);
