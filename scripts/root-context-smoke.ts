#!/usr/bin/env node
/**
 * Regression: a host fiber must use the root Context, not a `.root` property.
 *
 * Cordis 4 exposes the root through `Context.root` (a symbol). A plugin fiber has
 * no `.root` property, so `ctx.root ?? ctx` silently stays on the child context.
 * `settings/document-updated` is emitted by the settings service on the root and
 * does not reach that child listener -> `_ops` pulls are never consumed.
 *
 * This uses the production bundle on a real child fiber, with a settings service
 * mounted on the root (the same shape as the real host).
 */
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Context, Service } from '@deepseek-ai/cordis';
import { installSessionStore } from './lib/session-harness.ts';
import { apply as applyHost } from '../lib/index.js';

const NS = 'suggest-ghost';
const SESSION = 'session-root-context';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const trace = [];
process.env.DSH_SUGGEST_GHOST_TRACE = 'debug';
const realLog = console.log.bind(console);
console.log = (...args) => trace.push(args.map(String).join(' '));
console.debug = console.log;
console.info = console.log;
console.warn = console.log;

let failed = 0;
async function run(name, fn) {
  try {
    await fn();
    realLog(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    realLog(`  ✗ ${name}`);
    realLog(`      ${String(error?.message ?? error).split('\n')[0]}`);
  }
}

const config = {
  maxInputBytes: 4096,
  maxOutputTokens: 512,
  timeoutMs: 1000,
  maxTranscriptChars: 12000,
  maxSuggestionChars: 240,
  llmEnabled: false,
};

async function fixture(insideHmr) {
  const als = new AsyncLocalStorage();
  let document = {};
  let revision = 0;
  class MemorySettings extends Service {
    constructor(ctx) {
      super(ctx, 'settings');
    }
    describe() {
      return [{ ns: NS, revision, value: structuredClone(document) }];
    }
    update(ns, patch) {
      if (als.getStore()) return Promise.reject(new Error('HMR transactions cannot be nested'));
      document = { ...document, ...structuredClone(patch) };
      revision += 1;
      als.run(true, () => this.ctx.emit('settings/document-updated', ns, revision));
      return Promise.resolve();
    }
  }
  class FakeHmr extends Service {
    constructor(ctx) {
      super(ctx, 'hmr');
      this.executing = als;
    }
  }
  const root = new Context();
  if (root.logger === undefined) root.logger = { info() {}, warn() {}, debug() {} };
  installSessionStore(root);
  const settings = new MemorySettings(root);
  new FakeHmr(root);
  const session = root.sessions.create(SESSION, { meta: { cwd: process.cwd() } });
  session.append('turn/start', { turn: 1 });
  session.append('user/message', { content: [{ type: 'text', text: '第一句' }], source: { kind: 'user' } }, { surfaceOp: 'append' });
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
  const mount = () => {
    // Do not pass the host's hard `inject` here: the fixture mounts the session
    // and settings services on root directly, without an LLM adapter.
    root.plugin({ name: 'root-context-smoke-host', apply: (child) => applyHost(child, config) });
  };
  if (insideHmr) als.run(true, mount);
  else mount();
  await sleep(80);
  return { als, settings, getDocument: () => document };
}

await run('child fiber receives settings updates on root and consumes pull', async () => {
  const { settings, getDocument } = await fixture(false);
  const before = trace.length;
  await settings.update(NS, { _ops: JSON.stringify({ rev: 1, ops: [{ op: 'pull', sessionId: SESSION }] }) });
  await sleep(1600);
  const window = trace.slice(before);
  assert.ok(window.some((line) => line.includes('ops consumed: pull')), 'pull was not consumed by the child host fiber');
  assert.equal(String(getDocument()._ops), 'null', '_ops was not cleared');
  assert.equal(typeof getDocument()._hot, 'string', '_hot was not pushed');
});

await run('child fiber mounted inside HMR transaction escapes it when creating the pump', async () => {
  const { settings, getDocument } = await fixture(true);
  const before = trace.length;
  await settings.update(NS, { _ops: JSON.stringify({ rev: 1, ops: [{ op: 'pull', sessionId: SESSION }] }) });
  await sleep(1600);
  const window = trace.slice(before);
  assert.ok(window.some((line) => line.includes('deferred push landed')), 'first pull did not land; child host could not reach root hmr service');
  assert.equal(String(getDocument()._ops), 'null', '_ops was not cleared after HMR boot');
});

console.log = realLog;
if (failed > 0) {
  realLog(`\n❌ root-context-smoke: ${failed} failure(s)`);
  process.exit(1);
}
realLog('\n✅ root-context-smoke: child fiber uses root settings/hmr');
process.exit(0);
