#!/usr/bin/env node
/**
 * 自动续写的网络失败冷却闸（Gitea #214 R4 / task-4）。
 *
 * ## 这条闸钉住的那五件事
 *
 *  1. **判据本体**（`src/completion-backoff.ts`，纯函数 + 注入时钟）：0 / 1 / 2 次失败、
 *     窗口两侧边界（差 1ms 仍挡、整点放行）、显式豁免、任何一次成功清零、
 *     非网络类失败**既不计入也不清零**、到期后计数保留（出窗一次探针，再失败立刻重新冷却）、
 *     跨会话隔离。时钟一律注入——不注入就只能 sleep 30 秒，或者**根本测不到边界**，
 *     而边界恰恰是这类闸最容易写错、写错了还全线绿的地方。
 *  2. **真宿主行为**（真 cordis + 真产物 `lib/index.js` + 假 llm **数 `stream()` 调用**）：
 *     先跑**正控**——不冷却时同一份草稿必须真的又发出过请求（那正是本单要修的缺陷：
 *     失败不写缓存 ⇒ 每次停顿都真的再发一发 19~28 秒的请求）。没有正控，
 *     「第三条没发」既可能是被拦了，也可能是夹具压根没跑起来。
 *  3. **留痕级别**：挡下那一行必须存在、必须是 debug 级（默认门槛下不出声——#98 的降噪），
 *     且带 `remainingSec=` 与失败计数；豁免走没走必须与「压根没冷却」分得开。
 *     静默 return 是 #17 的病，不是风格问题。
 *  4. **两份传输层判据同源**：宿主侧 `src/network-failure.ts`（临时副本）与客户端
 *     `src/client/failure-reason.ts` 的 `NETWORK_FAILURE_RE` **逐字一致**（`.source` + `.flags`）
 *     **且行为一致**（真实报文逐串喂两份）。只比字符串会误红「写法不同、行为相同」，
 *     只比行为会放过「flag 漏了」这种字面看得见的漂移——两个方向都要拦。
 *     收口路径写在 `src/network-failure.ts` 文件头。
 *  5. **`explicit` 真能到宿主**：`parseHotnessOps` 必须把这个键带出来。zod 对未声明的键
 *     是**静默剥掉**（实测 `rejected` 仍是 undefined、日志一切正常），不测就是死代码；
 *     不带键 = 自动；传非布尔 = 整批拒绝并留痕（#17 的另一半教训）。
 *
 * ## 注入自证（四个方向，每个都跑真产物变异体）
 *
 *  A 冷却从不拦 / B 忽略显式标志 / C 非网络类失败也计数 / D 成功不清零。
 * 每个变异先断言「字节确实改了」（锚点写错的替换是空操作 ⇒ 门禁静默不红，
 * `docs/gitea-workflow.md` §6 记过的坑），再断言**对应那条观测在变异体上翻转**；
 * 翻不了转就报「这条判据是空的，绿来自夹具」。
 *
 * ## 时序与假时钟
 *
 * 宿主侧读的是 `Date.now()`，所以本文件在模块顶层把它改成 `realNow() + clockOffset`
 * （**只加不减**，与各处 `now - startedAt` 的单调假设相容）。一次整体前移只在**没有请求
 * 在途时**发生（每个 step 都等到收口才前进），不会把在途那发的墙钟上界搅乱。
 * 边界本身（29.999s vs 30.000s）在第 ① 组用注入时钟逐格钉；这里只需要证明
 * 「接线真的按到期放行」，所以不必真等 30 秒，也不必把 30 秒的两夹都搬进产物。
 *
 * 用法：`node --experimental-strip-types scripts/completion-backoff-smoke.ts`
 * （纯模块按 TS 源码直载，同 `failure-reason-smoke` 的口径：src 改了没重建时本文件会红，
 * 而不是跟着 `lib/` 假绿。）
 */
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Context, Service } from '@deepseek-ai/cordis';
import { installSessionStore } from './lib/session-harness.ts';

import {
  BACKOFF_NETWORK_FAILURES,
  BACKOFF_WINDOW_MS,
  backoffBypassTrace,
  backoffSkipTrace,
  createBackoffState,
  decideBackoff,
  isBackoffIdle,
  noteFailure,
  noteSuccess,
} from '../src/completion-backoff.ts';
import { NETWORK_FAILURE_RE as HOST_RE, isNetworkFailureText } from '../src/network-failure.ts';
import { NETWORK_FAILURE_RE as CLIENT_RE } from '../src/client/failure-reason.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const LIB = join(REPO, 'lib');
const NS = 'suggest-ghost';
const PREFIX = '[dsh-suggest-ghost][ops-trace]';
const realNow = Date.now.bind(Date);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 本文件的假时钟（只加不减；见文件头「时序与假时钟」）。 */
let clockOffset = 0;
Date.now = () => realNow() + clockOffset;

const T0 = 1_700_000_000_000;   // 纯函数那一段用的注入时钟起点

// ── 断言器（分项 PASS/FAIL + 汇总 + 退出码；本仓几条闸同口径）─────────────────
const results = [];
const notes = [];
let failed = 0;
const run = async (name, fn) => {
  try {
    await fn();
    results.push(`  PASS  ${name}`);
  } catch (error) {
    failed += 1;
    results.push(`  FAIL  ${name}\n        ${String((error && error.message) ?? error).split('\n').slice(0, 7).join('\n        ')}`);
  }
};

if (!existsSync(join(LIB, 'index.js'))) {
  console.error(`❌ 缺构建产物 ${LIB}/index.js：先跑 ./node_modules/.bin/tsc -p tsconfig.json && node build.ts`);
  process.exit(1);
}
if (statSync(join(LIB, 'index.js')).mtimeMs < statSync(join(REPO, 'src', 'completion-backoff.ts')).mtimeMs) {
  process.stderr.write('⚠️  lib/ 比 src/completion-backoff.ts 旧：② 之后跑的是旧产物，先构建再看结论\n');
}

// ══ ① 纯判据穷尽 ═════════════════════════════════════════════════════════════
await run('①a 阈值 2 次 / 窗口 30s，且窗口必须盖得住一次真实往返', () => {
  assert.equal(BACKOFF_NETWORK_FAILURES, 2, '连续网络类失败阈值');
  assert.equal(BACKOFF_WINDOW_MS, 30_000, '冷却窗口');
  // 「为什么不抄 Zed 的 10s」那条判据的机器形式：窗口小于单次实测上界(28s)就等于没熔断。
  assert.ok(BACKOFF_WINDOW_MS > 28_000,
    `窗口 ${BACKOFF_WINDOW_MS}ms 盖不住实测单次最慢往返 28s ⇒ 抄来的数字，不是照自己的时长定的`);
});

await run('①b 0 / 1 次网络类失败放行，第 2 次进冷却（窗口从第 2 次那一刻起算）', () => {
  for (let n = 0; n < BACKOFF_NETWORK_FAILURES; n += 1) {
    let s = createBackoffState();
    for (let i = 0; i < n; i += 1) s = noteFailure(s, 'network', T0 + i * 1000);
    assert.deepEqual(
      decideBackoff(s, { now: T0 + n * 1000, explicit: false }),
      { fire: true, reason: 'ok', remainingMs: 0, networkFailures: n, bypassed: false },
      `${n} 次网络类失败之后的自动请求必须放行`,
    );
  }
  const twice = noteFailure(noteFailure(createBackoffState(), 'network', T0), 'network', T0 + 1000);
  assert.equal(twice.networkFailures, 2, '计数没累计');
  assert.equal(twice.until, T0 + 1000 + BACKOFF_WINDOW_MS, '窗口必须从**第 2 次失败落定那一刻**起算');
  assert.equal(decideBackoff(twice, { now: T0 + 1000, explicit: false }).fire, false,
    '第 2 次失败落定的同一时刻就该挡下（不是下一次才生效）');
});

await run('①c 窗口两侧边界（差 1ms 仍挡 / 整点放行 / 过期很久放行）', () => {
  const armed = noteFailure(noteFailure(createBackoffState(), 'network', T0), 'network', T0);
  const cases = [
    [T0, false, '刚进冷却'],
    [T0 + BACKOFF_WINDOW_MS - 1, false, '差 1ms 到点'],
    [T0 + BACKOFF_WINDOW_MS - 1000, false, '还剩 1 秒（工单点名的 29.9s 侧）'],
    [T0 + BACKOFF_WINDOW_MS, true, '整点放行（判据是 >= 不是 >）'],
    [T0 + BACKOFF_WINDOW_MS + 1, true, '出窗 1ms'],
    [T0 + BACKOFF_WINDOW_MS + 60_000, true, '出窗很久'],
  ];
  for (const [now, wantFire, why] of cases) {
    const d = decideBackoff(armed, { now, explicit: false });
    assert.equal(d.fire, wantFire, `${why}：now=+${now - T0}ms 应${wantFire ? '放行' : '挡下'}`);
    if (!wantFire) {
      assert.equal(d.reason, 'backing-off', `${why}：reason 必须是 backing-off`);
      assert.equal(d.remainingMs, armed.until - now, `${why}：remainingMs 要等于窗口余量`);
    } else {
      assert.equal(d.remainingMs, 0, `${why}：放行时 remainingMs 必须是 0，否则留痕会报一个不存在的余量`);
    }
  }
});

await run('①d 显式触发在窗口内必须放行，且 bypassed 与「压根没冷却」分得开', () => {
  const armed = noteFailure(noteFailure(createBackoffState(), 'network', T0), 'network', T0);
  assert.deepEqual(decideBackoff(armed, { now: T0 + 1000, explicit: true }),
    { fire: true, reason: 'ok', remainingMs: BACKOFF_WINDOW_MS - 1000, networkFailures: 2, bypassed: true },
    '窗口内显式触发：放行，但 remainingMs / bypassed 要如实报（留痕靠它们把两种放行分开）');
  assert.equal(decideBackoff(createBackoffState(), { now: T0, explicit: true }).bypassed, false,
    '压根没冷却时不许把 explicit 报成「豁免过」');
  assert.equal(decideBackoff(armed, { now: T0 + BACKOFF_WINDOW_MS + 5, explicit: true }).bypassed, false,
    '已出窗的显式触发不是豁免，两件事别记成一件');
});

await run('①e 非网络类失败不计入也不清零（400 / 配置错 / 超时；20 次也不熔）', () => {
  for (const msg of ['completion failed: Error: HTTP 400: invalid request body',
    'model returned no model-visible transcript', 'dsh-suggest-ghost: llm service unavailable', undefined, '']) {
    assert.equal(isNetworkFailureText(msg), false, `「${msg}」不许判成网络类`);
  }
  const one = noteFailure(createBackoffState(), 'network', T0);
  assert.deepEqual(noteFailure(one, 'other', T0 + 500), one, "'other' 必须原样返回");
  assert.equal(decideBackoff(noteFailure(one, 'other', T0 + 500), { now: T0 + 500 }).fire, true,
    '一次 ETIMEDOUT + 一次 400 不该进冷却');
  const armed = noteFailure(noteFailure(createBackoffState(), 'network', T0), 'network', T0);
  assert.deepEqual(noteFailure(armed, 'other', T0 + 2000), armed, '400 不许把冷却洗掉');
  assert.equal(decideBackoff(noteFailure(armed, 'other', T0 + 2000), { now: T0 + 2000 }).fire, false,
    '400 夹在中间不能解除冷却');
  let neverArmed = createBackoffState();
  for (let i = 0; i < 20; i += 1) neverArmed = noteFailure(neverArmed, 'other', T0 + i * 100);
  assert.equal(decideBackoff(neverArmed, { now: T0 + 2000 }).fire, true,
    '连续 20 次非网络类失败也不许进冷却（配置问题熔掉自动续写只会更难查）');
});

await run('①f 成功清零；到期**不**清零（出窗一次探针，探针再失败立刻重新冷却）', () => {
  const armed = noteFailure(noteFailure(createBackoffState(), 'network', T0), 'network', T0);
  assert.deepEqual(noteSuccess(armed), createBackoffState(), '成功必须把计数与窗口一起清干净');
  assert.equal(isBackoffIdle(noteSuccess(armed)), true, 'noteSuccess 的结果必须判得为 idle（宿主靠它删表项）');
  assert.equal(isBackoffIdle(armed), false, '冷却中不许被判成 idle');
  assert.equal(isBackoffIdle({ networkFailures: 1, until: 0 }), false, '记过一次失败就不是 idle');
  const expired = { ...armed, until: 0 };
  assert.equal(decideBackoff(expired, { now: T0 + BACKOFF_WINDOW_MS + 1 }).fire, true, '出窗必须放行一次探针');
  const reArmed = noteFailure(expired, 'network', T0 + BACKOFF_WINDOW_MS + 10);
  assert.equal(reArmed.networkFailures, 3, '出窗不许偷偷清零（否则每扇窗口要白等两次才重新熔）');
  assert.equal(reArmed.until, T0 + BACKOFF_WINDOW_MS + 10 + BACKOFF_WINDOW_MS, '探针失败 ⇒ 窗口重新起算');
  assert.equal(decideBackoff(reArmed, { now: T0 + BACKOFF_WINDOW_MS + 11 }).fire, false, '立刻回到冷却');
});

await run('①g 跨会话隔离：每会话一份状态，A 冷却不挡 B', () => {
  const a = noteFailure(noteFailure(createBackoffState(), 'network', T0), 'network', T0);
  const b = createBackoffState();
  assert.equal(decideBackoff(a, { now: T0 + 1000 }).fire, false, 'A 在冷却中');
  assert.equal(decideBackoff(b, { now: T0 + 1000 }).fire, true, 'B 不受 A 影响');
  const bAfter = noteFailure(b, 'network', T0 + 2000);
  assert.equal(a.networkFailures, 2, 'B 的失败不许动 A 的计数');
  assert.equal(bAfter.networkFailures, 1, 'A 的计数不许渗给 B');
});

await run('①h 留痕报文：既有前缀 + 剩余秒数 + 失败计数 + 只报长度；豁免行与挡下行不同串', () => {
  const armed = noteFailure(noteFailure(createBackoffState(), 'network', T0), 'network', T0);
  const blocked = decideBackoff(armed, { now: T0 + 1000, explicit: false });
  const skip = backoffSkipTrace('session-abc', 17, blocked);
  assert.match(skip, /^completion skipped: /, '既有 grep 前缀不许漂（sandbox.greps 与 failure-trace-level 都抓它）');
  assert.match(skip, /after 2 network failures/, '必须带失败计数');
  assert.match(skip, /remainingSec=\d+/, '必须带剩余秒数');
  assert.match(skip, /session=session-abc draftChars=17/, '只许报会话与长度');
  assert.doesNotMatch(skip, /正文/, '草稿正文一律不许进日志');
  const sec = Number(/remainingSec=(\d+)/.exec(skip)?.[1] ?? '-1');
  assert.ok(sec >= 28 && sec <= Math.ceil(BACKOFF_WINDOW_MS / 1000), `剩余秒数量级不对：${sec}`);
  const bypass = backoffBypassTrace('session-abc', 17, decideBackoff(armed, { now: T0 + 1000, explicit: true }));
  assert.notEqual(bypass.split(':')[0], skip.split(':')[0], '豁免与挡下不许同形（同形就答不出豁免走没走）');
  assert.equal(bypass.slice(bypass.indexOf('after')), skip.slice(skip.indexOf('after')),
    '两条留痕的键段必须逐字同源（各拼一份必然漂，漂了 grep 只命中其中一条）');
});

// ══ 真宿主夹具 ════════════════════════════════════════════════════════════════
const NETWORK_FAIL_MSG = 'OpenDesign transport failure: fetch failed: AggregateError [connect ETIMEDOUT 104.21.45.58:443]';
const MODEL_400_MSG = 'Error: HTTP 400: invalid request body';
const CONT_TEXT = ' then run the tests';

class FakeLlm extends Service {
  behaviour = { mode: 'fail', text: NETWORK_FAIL_MSG };
  calls = 0;
  constructor(ctx) { super(ctx, 'llm'); }
  stream() {
    this.calls += 1;
    const { mode, text } = this.behaviour;
    if (mode === 'fail') {
      return (async function* emit() { throw new Error(text); })();
    }
    const chunks = [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text },
      { type: 'block-end', index: 0, block: { type: 'text', text } },
      { type: 'usage', usage: { input: 12, output: text.length } },
      { type: 'finish', reason: { kind: 'stop' } },
    ];
    return (async function* emit() {
      for (const c of chunks) yield c;
    })();
  }
}

class MemorySettings extends Service {
  revision = 0;
  writes = 0;
  document = { [NS]: { _ops: 'null', _push: 'null', _hot: 'null', _residual: 'null' } };
  constructor(ctx) { super(ctx, 'settings'); }
  describe() { return [{ ns: NS, revision: this.revision, value: structuredClone(this.document[NS] ?? {}) }]; }
  update(ns, patch) {
    this.document = { ...this.document, [ns]: { ...this.document[ns], ...structuredClone(patch) } };
    this.revision += 1;
    this.writes += 1;
    this.ctx.emit('settings/document-updated', ns, this.revision);
    return Promise.resolve();
  }
}

const CONFIG = {
  provider: 'fake-provider', model: 'fake-model',
  maxInputBytes: 4096, maxOutputTokens: 256, timeoutMs: 8000,
  maxTranscriptChars: 4000, maxSuggestionChars: 120,
  inlineDelayMs: 50, inlineMinChars: 2, inlineMaxChars: 120,
  llmEnabled: true, historyEnabled: true, inlineEnabled: true,
};

// 留痕捕获：通道分开数（「没出现」必须能区分是被级别静音了还是压根没打）。
let buckets = { warn: [], error: [], info: [], debug: [], log: [] };
const reals = { log: console.log, warn: console.warn, error: console.error, info: console.info, debug: console.debug };
const captureOn = () => {
  buckets = { warn: [], error: [], info: [], debug: [], log: [] };
  for (const ch of Object.keys(buckets)) {
    console[ch] = (...args) => {
      const line = args.map(String).join(' ');
      if (line.includes(PREFIX) || line.includes('dsh-suggest-ghost:')) buckets[ch].push(line);
      else if (ch === 'log') reals.log(line);
    };
  }
};
const captureOff = () => { for (const ch of Object.keys(reals)) console[ch] = reals[ch]; };
const allLines = () => [...buckets.warn, ...buckets.error, ...buckets.info, ...buckets.debug, ...buckets.log];

const tempDirs = [];
/** 把 lib/ 拷进临时目录并变异指定文件（注入自证用；锚点打不中当场红）。 */
function mutantModule(file, mutate) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-backoff-'));
  tempDirs.push(dir);
  cpSync(LIB, join(dir, 'lib'), { recursive: true });
  symlinkSync(join(REPO, 'node_modules'), join(dir, 'node_modules'));
  const target = join(dir, 'lib', file);
  const before = readFileSync(target, 'utf8');
  const after = mutate(before);
  assert.notEqual(after, before, `变异 ${file} 没改动任何字节 ⇒ 锚点写错了，自证无效`);
  writeFileSync(target, after, 'utf8');
  return pathToFileURL(join(dir, 'lib', 'index.js')).href;
}

/**
 * 跑一段脚本化的 complete 序列，返回**每一步的观测**（新增 stream 调用数 + 新增留痕行）。
 * 断言只读这份观测；注入自证复用同一个函数，所以变异体与原件跑的是**同一套步骤**。
 *
 * @param {string} [moduleUrl] - 变异产物入口；缺省用仓内 lib。
 * @param {Array<{draft: string, sid?: string, explicit?: boolean, mode?: 'fail'|'ok', text?: string, advanceMs?: number}>} steps
 */
async function drive(moduleUrl, steps, opts = {}) {
  // 留痕档位由调用方给：本闸的 debug 组要看得见留痕，「默认门槛下不许出声」那一组必须把它关掉。
  if (opts.trace === 'default') delete process.env.DSH_SUGGEST_GHOST_TRACE;
  else process.env.DSH_SUGGEST_GHOST_TRACE = 'debug';
  const host = await import(moduleUrl ?? pathToFileURL(join(LIB, 'index.js')).href);
  const root = new Context();
  if (root.logger === undefined) root.logger = { info() {}, warn() {}, debug() {} };
  installSessionStore(root);
  const settings = new MemorySettings(root);
  const llm = new FakeLlm(root);
  host.apply(root, { ...CONFIG });
  for (let i = 0; i < 300 && root.settings === undefined; i += 1) await sleep(10);
  // **夹具自检**：以「什么都没发生」为判据的测试，夹具坏了照样全绿（本仓实测过的坑）。
  assert.ok(root.settings !== undefined, 'settings 服务没就位 ⇒ _ops 消费器根本没注册，全部观测都是假的');
  /**
   * 造一个**只打过一句用户消息**的会话。
   *
   * 刻意**不** append `turn/end`：那一发会另起一次「回合收尾建议」生成，走的也是
   * `llm.stream` ⇒ 本文件的核心信号（「这一发 complete 有没有真发出去」= 假 llm 的调用增量）
   * 会被那条不相干的链污染，等收口的循环因此提前返回，后面每一步都发生在
   * 「上一条还在途」的时刻——既有的 keep 分支同样产出 0 增量，于是「被冷却挡下」与
   * 「被 keep 吃掉」在观测上同形，全线绿而什么都没测（本轮实测踩过，故写死在这里）。
   * 续写只要求会话存在，不需要回合边界。
   */
  const mk = (id) => {
    const session = root.sessions.create(id, { meta: { cwd: REPO } });
    session.append('turn/start', { turn: 1 });
    session.append('user/message', { content: [{ type: 'text', text: '这个插件怎么构建' }], source: { kind: 'user' } }, { surfaceOp: 'append' });
  };
  const seen = new Set();
  for (const s of steps) {
    const id = s.sid ?? 'backoff-a';
    if (!seen.has(id)) { mk(id); seen.add(id); }
  }
  let rev = 0;
  const out = [];
  for (const s of steps) {
    if (s.advanceMs !== undefined) clockOffset += s.advanceMs;   // 只在无在途时前进（见文件头）
    const mode = s.mode ?? 'fail';
    llm.behaviour = { mode, text: s.text ?? NETWORK_FAIL_MSG };
    const ops = { op: 'complete', sessionId: s.sid ?? 'backoff-a', draft: s.draft };
    if (s.explicit !== undefined) ops.explicit = s.explicit;
    const callsBefore = llm.calls;
    const linesBefore = allLines().length;
    const pushBefore = settings.document[NS]?._push;
    await root.settings.update(NS, { _ops: JSON.stringify({ rev: ++rev, ops: [ops] }) });
    /**
     * 等这一发**收口**，等的是进度信号而不是猜测的时间。
     *
     * 信号为什么只能取「假 llm 被调了几次」：失败那一支在 `generateCompletion` 里会重试一次
     * （`maxAttempts = 2` + `backoff(signal, 800 * attempt)`），所以一次真请求 = **2 次调用**，
     * 第 2 次抛出之后 `settle` 才跑。用盘上写次数当信号不行：`_ops` 消费本身要写一次
     * （清空）、开跑写一次、收口写一次 ⇒ 「有新写」根本不等于「已收口」。
     * 上一版正是拿写次数当信号，于是第 2 条同草稿的 complete 是在**上一条还在途**时发出的
     * ⇒ 走的是既有的 keep 分支（0 次调用），被本闸误读成「被冷却挡下」——
     * 假绿的方向恰好是这条闸最不该错的那个。
     */
    const expectedCalls = mode === 'ok' ? 1 : 2;
    const deadline = realNow() + 2600;
    while (realNow() < deadline && llm.calls - callsBefore < expectedCalls) await sleep(25);
    await sleep(180);   // 让 settle 里的计数、推送与留痕跑完（它们都在同一个 tick 之后）
    const lines = allLines().slice(linesBefore);
    out.push({
      draft: s.draft,
      newCalls: llm.calls - callsBefore,
      // 载荷判重的直接观测：这一发有没有真的写进 `_push`（写两次同内容 = 第二次被吃掉）
      pushChanged: settings.document[NS]?._push !== pushBefore,
      pushPayload: settings.document[NS]?._push ?? 'null',
      skipped: lines.filter((l) => /completion skipped: after \d+ network failures/.test(l)),
      bypassed: lines.filter((l) => /completion explicit during backoff:/.test(l)),
      generated: lines.filter((l) => /completion generated session=/.test(l)),
      failedLines: lines.filter((l) => /completion failed for session/.test(l)),
      lines,
    });
  }
  return out;
}

// 主线脚本：正控 → 攒够阈值 → 挡下 → 跨会话 → 豁免 → 出窗探针 → 成功清零 → 三次 400
const MAIN_STEPS = [
  { draft: '这个插件怎么构建一版新的' },                                   // 0 正控 1（必发）
  { draft: '这个插件怎么构建一版新的' },                                   // 1 正控 2（同草稿仍必发 = 缺陷）
  { draft: '这个插件怎么构建一版新的' },                                   // 2 已攒够 2 次 ⇒ 必挡
  { draft: '另一个会话里的足够长草稿', sid: 'backoff-b' },                  // 3 B 会话不受 A 影响
  { draft: '这个插件怎么构建一版新的', explicit: true },                    // 4 窗口内显式 ⇒ 必发
  { draft: '这个插件怎么构建一版新的' },                                   // 5 显式也失败 ⇒ 仍挡
  { draft: '这个插件怎么构建一版新的', advanceMs: BACKOFF_WINDOW_MS + 2000 },// 6 出窗 ⇒ 探针放行（又失败 ⇒ 重新熔）
  { draft: '换一份足够长的草稿让它成功收口', mode: 'ok', text: CONT_TEXT, advanceMs: BACKOFF_WINDOW_MS + 2000 }, // 7 再出窗 ⇒ 成功 ⇒ 清零
  { draft: '再来一份足够长的草稿吃第一次 400', mode: 'fail', text: MODEL_400_MSG },
  { draft: '再来一份足够长的草稿吃第二次 400', mode: 'fail', text: MODEL_400_MSG },
  { draft: '再来一份足够长的草稿吃第三次 400', mode: 'fail', text: MODEL_400_MSG },
];

let m = null;
await run('② 正控（先跑）：不冷却时同一份草稿必须真的反复发出请求', async () => {
  captureOn();
  try { m = await drive(undefined, MAIN_STEPS); } finally { /* 留到断言完再关，注入组另开 */ }
  assert.ok(m[0].newCalls > 0, '第 1 条 complete 就没发出请求 ⇒ 夹具没跑起来，后面每条「没发」都不能当证据');
  // 信号形状自检：一次失败的 complete = **2 次** `llm.stream`（`generateCompletion` 里
  // `maxAttempts = 2` 重试一次）。等收口的循环就是按这个数收的；形状一变（建议路径混进来、
  // 重试数改了、宿主换了链路），循环就会提前返回，把「还在途」读成「被挡下」。
  assert.equal(m[0].newCalls, 2,
    `一次网络类失败的 complete 应打 2 次 llm.stream（含一次重试），实得 ${m[0].newCalls} ⇒ 本闸的收口信号不再可信`);
  notes.push('  · 收口信号形状：失败一发 = 2 次 stream，成功一发 = 1 次（上面那条断言钉着）');
  assert.ok(m[1].newCalls > 0,
    `同一份草稿的第 2 条 complete 只发了 ${m[1].newCalls} 次请求 ⇒ 「失败不写缓存 ⇒ 反复真发」这条缺陷现场没复现（它就是本单要修的东西），后续「被挡」无从谈起`);
  assert.deepEqual(m[1].skipped, [], '第 2 条就被挡下 ⇒ 阈值不是 2 次');
});

await run('③ 真宿主：攒够 2 次网络类失败之后自动请求真的不再发，且留痕在 debug 上', async () => {
  assert.equal(m[2].newCalls, 0, `第 3 条自动 complete 仍发了 ${m[2].newCalls} 次 ⇒ 冷却没接上`);
  assert.equal(m[2].skipped.length, 1, '挡下必须留下一行');
  assert.match(m[2].skipped[0], /completion skipped: after 2 network failures \(session=backoff-a draftChars=\d+ remainingSec=\d+\)/,
    `留痕内容不合契约：${m[2].skipped[0]}`);
  captureOff();
  // 级别：默认门槛（warn）下这行**不许**到用户侧，但行为本身不许变（级别只管可见性）。
  captureOn();
  const quiet = await drive(undefined, [MAIN_STEPS[0], MAIN_STEPS[1], MAIN_STEPS[2]], { trace: 'default' });
  captureOff();
  assert.equal(quiet[2].newCalls, 0, '关掉 debug 之后冷却行为变了 ⇒ 判据把级别当成了开关（级别只该管可见性）');
  const viaWarn = buckets.warn.filter((l) => /completion skipped: after/.test(l));
  assert.deepEqual(viaWarn, [], '冷却留痕不许是 warn 级：窗口内每次停顿都命中，提上去就把 #98 的降噪成果抵消了');
  process.env.DSH_SUGGEST_GHOST_TRACE = 'debug';
});

await run('④ 真宿主：窗口内显式触发真的发出去了，并单独留下一行豁免痕', () => {
  assert.ok(m[4].newCalls > 0, `冷却期内显式 complete 只发了 ${m[4].newCalls} 次 ⇒ 豁免没生效，用户按了键等于没按`);
  assert.equal(m[4].bypassed.length, 1, '豁免必须与「压根没冷却」分行（同形就是又造一条静默出口）');
  assert.match(m[4].bypassed[0], /remainingSec=\d+/, '豁免行也要报余量');
  assert.deepEqual(m[4].skipped, [], '同一发既被挡又算豁免 ⇒ 两条出口接反了');
});

await run('⑤ 真宿主：显式那发再失败仍顺延窗口；出窗之后自动探针放行', () => {
  assert.equal(m[5].newCalls, 0, '显式探针失败之后自动请求不该立刻又发');
  assert.ok(m[6].newCalls > 0, `出窗后的自动探针没发出（${m[6].newCalls}）⇒ 到期没恢复，冷却变成了永久关闭`);
});

await run('⑥ 真宿主：成功清零；模型 400 连吃三次也不熔', () => {
  assert.ok(m[7].newCalls > 0, `成功那一发没真发（增量 ${m[7].newCalls}）⇒ 清零那支没被喂到`);
  assert.equal(m[7].generated.length, 1, `成功那一发没走到交付留痕（${m[7].generated.length} 行）⇒ 清零判据没跑成真路径`);
  assert.deepEqual(m[7].skipped, [], '成功那一发不许同时被记成挡下');
  for (const i of [8, 9, 10]) {
    assert.ok(m[i].newCalls > 0, `第 ${i - 7} 次模型 400 之后自动请求被挡（增量 ${m[i].newCalls}）⇒ 非网络类失败被算进了冷却`);
    assert.deepEqual(m[i].skipped, [], '非网络类失败之后不许出现冷却留痕');
  }
});

await run('⑦ 真宿主：A 会话的冷却不挡 B 会话', () => {
  assert.ok(m[3].newCalls > 0, `B 会话的自动 complete 被 A 的冷却挡了（增量 ${m[3].newCalls}）⇒ 状态串了会话`);
  captureOff();
});

// ══ ⑧ 两份传输层判据同源 ═════════════════════════════════════════════════════
await run('⑧a 宿主副本与客户端逐字一致（.source + .flags）', () => {
  assert.equal(HOST_RE.source, CLIENT_RE.source,
    `两份 NETWORK_FAILURE_RE 不一致：\n      宿主 ${HOST_RE.source}\n      客户端 ${CLIENT_RE.source}`);
  assert.equal(HOST_RE.flags, CLIENT_RE.flags,
    `flag 不一致（宿主 "${HOST_RE.flags}" / 客户端 "${CLIENT_RE.flags}"）：漏 i 会让小写错误码判不出来`);
  for (const code of ['ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH',
    'transport failure', 'fetch failed']) {
    assert.ok(HOST_RE.source.includes(code), `传输层错误码族少了 ${code}`);
  }
  assert.ok(!/OpenDesign|opendesign/.test(HOST_RE.source),
    '判据里不许出现某个 provider 的名字（换 provider 就瞎；同 failure-reason-smoke 第 ③ 组）');
});

await run('⑧b 真实报文逐串比对两份正则的**行为**（字符串相等 ≠ 行为相等）', () => {
  const MESSAGES = [
    [NETWORK_FAIL_MSG, true],
    ['connect ETIMEDOUT 172.67.210.105:443', true],
    ['getaddrinfo ENOTFOUND api.example.com', true],
    ['read ECONNRESET', true],
    ['connect ECONNREFUSED 127.0.0.1:443', true],
    ['connect ENETUNREACH 0.0.0.0:443', true],
    ['EHOSTUNREACH host unreachable', true],
    ['OpenDesign transport failure: fetch failed', true],
    ['fetch failed: socket hang up', true],
    ['connect etimedout 1.2.3.4:443', true],
    ['Error: HTTP 400: invalid request body', false],
    ['model returned no model-visible transcript', false],
    ['dsh-suggest-ghost: completion output must contain text only', false],
    ['the model requested a tool call', false],
    ['request aborted by deadline', false],
    ['完全没见过的形状', false],
    ['', false],
  ];
  for (const [msg, want] of MESSAGES) {
    const host = HOST_RE.test(msg);
    const client = CLIENT_RE.test(msg);
    assert.equal(host, client, `两份正则行为分叉：「${msg}」宿主 ${host} / 客户端 ${client}`);
    assert.equal(host, want, `分类不符：「${msg}」应为 ${want}`);
    assert.equal(isNetworkFailureText(msg), want, `isNetworkFailureText 与正则本体结论不一致：「${msg}」`);
  }
  assert.equal(isNetworkFailureText(undefined), false,
    '墙钟超时那一支没有出口报文 ⇒ 必须判非网络类（这是「超时不计入」那条边界的本体）');
});

// ══ ⑨ explicit 穿过 ops 通道 ═════════════════════════════════════════════════
await run('⑨ explicit 穿过 parseHotnessOps；不带 = 自动；非布尔整批拒绝并留痕', async () => {
  const { parseHotnessOps } = await import(pathToFileURL(join(LIB, 'hotness-store.js')).href);
  const withFlag = parseHotnessOps(JSON.stringify({
    rev: 1, ops: [{ op: 'complete', sessionId: 's', draft: '足够长的草稿', explicit: true }],
  }));
  assert.equal(withFlag.rejected, undefined, `带 explicit 的载荷被整批拒了：${withFlag.rejected?.summary ?? ''}`);
  assert.equal(withFlag.ops[0].explicit, true,
    'explicit 被剥掉了 ⇒ 显式豁免是死代码（zod 对未声明键是**静默剥掉**，rejected 仍是 undefined，日志什么都不会说）');
  const legacy = parseHotnessOps(JSON.stringify({ rev: 1, ops: [{ op: 'complete', sessionId: 's', draft: '足够长的草稿' }] }));
  assert.equal(legacy.rejected, undefined, '旧客户端不发这个键必须照旧放行');
  assert.equal(legacy.ops[0].explicit, undefined, '缺省就是「没这个键」⇒ 宿主按自动处理，不许造出假默认值');
  const junk = parseHotnessOps(JSON.stringify({
    rev: 1, ops: [{ op: 'complete', sessionId: 's', draft: '足够长的草稿', explicit: 'yes' }],
  }));
  assert.notEqual(junk.rejected, undefined, 'explicit 传非布尔必须整批拒绝**且留痕**（#17 的另一半教训）');
  assert.equal(junk.rejected.kind, 'schema');
});

// ══ ⑩ 注入自证 ═══════════════════════════════════════════════════════════════
const MUTANTS = [
  {
    id: 'A 冷却从不拦',
    file: 'completion-backoff.js',
    mutate: (src) => src.replace('if (remainingMs <= 0) {', 'if (false) {'),
    steps: [MAIN_STEPS[0], MAIN_STEPS[1], MAIN_STEPS[2]],
    // 原件上这一步的观测：newCalls === 0 且留下一行 skipped
    flips: (o) => !(o[2].newCalls === 0 && o[2].skipped.length === 1),
    property: '攒够 2 次之后第 3 条自动请求被挡下并留痕',
  },
  {
    id: 'B 忽略显式标志（永远按自动判）',
    file: 'index.js',
    mutate: (src) => src.replace('{ now: Date.now(), explicit }', '{ now: Date.now(), explicit: false }'),
    steps: [MAIN_STEPS[0], MAIN_STEPS[1], MAIN_STEPS[4]],
    flips: (o) => !(o[2].newCalls > 0 && o[2].bypassed.length === 1),
    property: '窗口内显式触发真发并单独留一行豁免痕',
  },
  {
    id: 'C 非网络类失败也计数',
    file: 'index.js',
    mutate: (src) => src.replace("isNetworkFailureText(info.errorText) ? 'network' : 'other'", "'network'"),
    steps: [
      { draft: '吃第一次 400 的足够长草稿', mode: 'fail', text: MODEL_400_MSG },
      { draft: '吃第二次 400 的足够长草稿', mode: 'fail', text: MODEL_400_MSG },
      { draft: '吃第三次 400 的足够长草稿', mode: 'fail', text: MODEL_400_MSG },
    ],
    flips: (o) => !(o[2].newCalls > 0 && o[2].skipped.length === 0),
    property: '连吃三次模型 400 之后自动续写照常发（配置问题不许熔成网络问题）',
  },
  {
    id: 'D 成功不清零',
    file: 'index.js',
    mutate: (src) => src.replace('backoffSet(sessionId, noteSuccess(backoffStateOf(sessionId)))', 'void 0'),
    steps: [
      MAIN_STEPS[0], MAIN_STEPS[1],
      { draft: '这个插件怎么构建一版新的', explicit: true, mode: 'ok', text: CONT_TEXT },  // 显式那一发成功 ⇒ 清零
      { draft: '这个插件怎么构建一版新的' },                                              // 之后自动必须照发
    ],
    flips: (o) => !(o[2].newCalls > 0 && o[3].newCalls > 0),
    property: '一次成功之后自动续写立刻恢复',
  },
];

for (const mutant of MUTANTS) {
  await run(`⑩ 注入自证：变异「${mutant.id}」⇒「${mutant.property}」这条观测必须翻转`, async () => {
    const url = mutantModule(mutant.file, mutant.mutate);
    process.env.DSH_SUGGEST_GHOST_TRACE = 'debug';
    captureOn();
    let obs;
    try { obs = await drive(url, mutant.steps); } finally { captureOff(); }
    assert.equal(mutant.flips(obs), true,
      `变异体「${mutant.id}」上「${mutant.property}」依然成立 ⇒ 这条判据是空的，绿来自夹具而不是判据`);
    notes.push(`  ✓ 注入「${mutant.id}」当场抓到（观测翻转）⇒ 对应判据有牙`);
  });
}

for (const d of tempDirs) {
  try { rmSync(d, { recursive: true, force: true }); } catch { /* 忽略 */ }
}
delete process.env.DSH_SUGGEST_GHOST_TRACE;
Date.now = realNow;

console.log(notes.join('\n'));
await run('⑪ 冷却挡下的熄灭信号：连续两次挡下必须**各写一次**（序号进指纹）', async () => {
  // 这条钉的是我差点给自己埋的坑，而且坑比预想深：把 completionSkipSeq 摘出指纹之后，
  // 红的第一句是「第一次挡下没写 _push」——因为挡下那一次的载荷与**上一次失败收口**那次
  // 内容完全相同（建议格/续写格没变、error 还粘着、在途位都是无），判重连第一次都吃掉。
  // 也就是说：没有序号，这个熄灭信号一次都发不出去，而日志里两次挡下都有痕——
  // 观测上「都处理了」，行为上什么都没送到。
  const D = '这份草稿足够长用来触发续写并且两次都该被挡';
  captureOn();
  const mm = await drive(undefined, [{ draft: D }, { draft: D }, { draft: D }, { draft: D }]);
  assert.ok(mm[0].newCalls > 0 && mm[1].newCalls > 0, '前置：前两次必须真的失败（否则没攒够计数）');
  assert.equal(mm[2].newCalls, 0, '前置：第 3 发确实被冷却挡下');
  assert.equal(mm[3].newCalls, 0, '前置：第 4 发也被挡下');
  assert.equal(mm[2].skipped.length, 1, '第 3 发要留下一行挡下痕');
  // 第 4 发**故意不**再留一行：`traceFault(..., 20, 'debug')` 的理由闸每 20 次放行一行，
  // 那是 #98 的降噪成果，不许为了这条判据去摘。要紧的不变量是熄灭信号——它走
  // `_push`，与留痕节流无关。下面三条（pushChanged / 载荷不同 / 序号递增）才是本组的靶心。
  assert.ok(mm[3].skipped.length <= 1, '挡下痕的条数不该被本组当成判据');
  const hostSrc = readFileSync(join(REPO, 'src/index.ts'), 'utf8');
  assert.match(hostSrc, /traceFault\('completion-backoff',[^\n]*,\s*20,\s*'debug'\)/,
    '留痕节流被改动 ⇒ 上面那句"故意不再留一行"的前提没了，本组要一起重读');
  assert.ok(mm[2].pushChanged, '第一次挡下没写 `_push` ⇒ 客户端那盏乐观点亮的灯要亮满 60s 兜底');
  assert.ok(mm[3].pushChanged,
    '第二次挡下被载荷判重吃掉 ⇒ completionSkipSeq 没进指纹，这正是本组存在的理由');
  assert.notEqual(String(mm[2].pushPayload), String(mm[3].pushPayload), '两次挡下的载荷相同 ⇒ 判重必然发生');
  for (const pay of [mm[2].pushPayload, mm[3].pushPayload]) {
    assert.ok(/completionSkipSeq/.test(String(pay)), '载荷里没有 completionSkipSeq 这个键');
  }
  const seqOf = (t) => Number(/"completionSkipSeq":(\d+)/.exec(String(t))?.[1] ?? -1);
  assert.ok(seqOf(mm[3].pushPayload) > seqOf(mm[2].pushPayload),
    `序号没递增（${seqOf(mm[2].pushPayload)} → ${seqOf(mm[3].pushPayload)}）⇒ 第二次仍会被判重`);
  // 熄灭侧的观测：宿主推的是「不在途」，客户端要能据此灭灯（判据本体在 pending-clock-smoke）
  assert.ok(!/"completionPending":true/.test(String(mm[3].pushPayload)),
    '挡下那一发不该带在途位 ⇒ 客户端会认为还在生成');
  captureOff();
});

await run('⑫ 接线两端都在：宿主写该键、客户端读它并越过 #174 那条不采信', () => {
  // 只有纯函数改对而宿主/客户端没接上 = 死代码；只有接上而纯函数没改 = 永不熄灭。
  const host = readFileSync(join(REPO, 'src/index.ts'), 'utf8');
  const client = readFileSync(join(REPO, 'src/client/index.ts'), 'utf8');
  const clock = readFileSync(join(REPO, 'src/client/pending-clock.ts'), 'utf8');
  assert.match(host, /\$\{sug\}<CPL>.*<PND>\$\{pendingKey\}<SKP>\$\{skipKey\}/,
    '宿主指纹里没拼上 skipKey ⇒ 第二次挡下必然被判重');
  assert.match(host, /completionSkipSeq: skipSeq/, '宿主挡下那一支没把序号推出去');
  assert.match(client, /shouldFollowHostFalse\(localPending, next\.completionPending, [^)]*\)/,
    '客户端调用没传第三个参数 ⇒ 纯函数改了也没人用');
  assert.match(clock, /if \(hostSkipped\) return true;/, '纯函数那支被删了');
  const lib = readFileSync(join(LIB, 'client.js'), 'utf8');
  assert.ok(lib.includes('completionSkipSeq'), '入库产物里没有这个键（src 与 lib 分叉）');
});


console.log(results.join('\n'));
console.log(failed === 0
  ? `\n✅ completion-backoff-smoke: ${results.length} 组全过（判据穷尽含两侧边界 / 正控在拦下之前 / 真宿主 挡-豁免-出窗-清零-跨会话 / 两份传输层判据逐字+行为同源 / explicit 穿过 ops 通道 / ${MUTANTS.length} 个变异体全部翻转）；回收 ${tempDirs.length} 个变异产物目录`
  : `\n❌ completion-backoff-smoke: ${failed} 组失败 / 共 ${results.length} 组`);
process.exit(failed === 0 ? 0 : 1);
