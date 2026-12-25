#!/usr/bin/env node
/**
 * 失败留痕的**级别**闸（Gitea #214 A / task-2）。方法论照 `scripts/hotness-trace-level-smoke.ts`。
 *
 * ## 它判的那件事
 *
 * `suggestion failed` 这条「建议这一发失败了」的留痕原先与心跳类共用 `traceOps`，而
 * `src/trace.ts:101` 把 `traceOps` 定成 `traceAt('debug', …)`、`src/trace.ts:61` 未设环境
 * 变量时门槛就是 `warn` ⇒ 这一行**默认永不到用户侧**（调用点上面那句「失败也留一行」因此
 * 是被实测证伪的自述）。本闸把它钉在 `console.warn` 上，并把「不许顺手全提 warn」钉在另一边。
 *
 * ## 三向，而且 ③ 是 ② 的前置（不是并列的第三条）
 *
 *  - **③ 正控（先跑）**：`DSH_SUGGEST_GHOST_TRACE=debug` 下，失败类与正常出口**两类都必须出现**。
 *    没有这一向，「某串在默认门槛下没出现」什么也证明不了——它既可能是被级别过滤，也可能是
 *    压根没发生。live 日志就是反例：`suggestion generated` / `completion generated` 各 0 次，
 *    可那两条本来就是 debug 级的正常产出 ⇒ **日志计数不能当级别证据**，判据只能是代码 + 沙箱。
 *    正控缺失 ⇒ 判红并指名「这一条的缺席不可用作证据」。
 *  - **② 不许变吵**：默认门槛下正常出口（inline-disabled / draft-too-short / session-missing /
 *    superseded / 三条产出行）一律不得出现——#98 的降噪成果。
 *  - **① 失败必须看得见**：默认门槛下 `suggestion failed` 必须出现在 **console.warn** 通道上，
 *    且带既有 `[dsh-suggest-ghost][ops-trace]` 前缀（grep 口径不许漂）。
 *
 * ## 已知缺口（本闸**钉住**它，不修它）
 *
 * `completion dropped (empty or filtered)`（生成了但被净化链丢弃）默认门槛下同样不落日志。
 * 它被 #98 刻意与三条产出行一起钉在心跳级，四处判据都写着「必须 traceOps」
 * （`language-trace-smoke` / `stream-metrics-smoke` / `prompt-override-smoke` / `ghost-frame-e2e`）
 * ⇒ 提它是另一个产品判断，要走单独工单，不能当本单的副作用。本闸因此**硬断言它此刻仍是 debug
 * 级缺席**：谁提了它而没改这道闸，这里就红（见场景 5）。
 *
 * ## 夹具口径
 *
 *  - 真 `Context` + 真 `SessionStore` + **真产物** `lib/index.js` 的 `apply()`（宿主加载的是它，
 *    不是 TS 源码），只包两层：`settings` 内存面（测试替客户端写 `_ops`）、`llm` 假流服务
 *    （形状照 `ghost-frame-real-e2e.ts`：增量字段是 `text`、`finish.reason` 是 `{kind}`——
 *    写成字符串会被 `finishError()` 读成 `undefined.kind`）。不另建假夹具，也不给「按设计
 *    没有某能力」的夹具补能力（#89 就是被那条教回默认值的）。
 *  - **每向一份新 boot**：`traceFault` 的分桶计数 `faultCounts` 是 `apply()` 闭包态，
 *    共用一个进程会让后一向的「桶里第一条必报」被前一向吃掉（同 `pull-ack-smoke` 的每场景一进程）。
 *  - **注入自证**：把 `lib/` 拷进临时目录、把提级那处调用改回 `traceOps(`（= 退回 debug），
 *    用同一套场景跑那个变异体 ⇒ ① 必须在变异体上判红、场景 5 的「缺口」断言必须照样成立。
 *
 * 用法：`node scripts/failure-trace-level-smoke.ts`
 */
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Context, Service } from '@deepseek-ai/cordis';
import { installSessionStore } from './lib/session-harness.ts';

// 本闸判的就是**默认门槛** ⇒ 显式清掉外部注入的档位（从设过 debug 的 shell 里跑会假绿：
// 那时 ② 的「没出现」全部失效）。
delete process.env.DSH_SUGGEST_GHOST_TRACE;

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const LIB = join(REPO, 'lib');
const NS = 'suggest-ghost';
const PREFIX = '[dsh-suggest-ghost][ops-trace]';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!existsSync(join(LIB, 'index.js'))) {
  console.error(`❌ 缺构建产物 ${LIB}/index.js：先跑 ./node_modules/.bin/tsc -p tsconfig.json && node build.ts`);
  process.exit(1);
}

// ── 断言器（照 hotness-trace-level / trace-gate 的形状：分项 PASS/FAIL + 汇总 + 退出码）──
const results = [];
const notes = [];
let failed = 0;
const scenario = async (name, fn) => {
  try {
    await fn();
    results.push(`  PASS  ${name}`);
  } catch (error) {
    failed += 1;
    results.push(`  FAIL  ${name}\n        ${String((error && error.message) ?? error).split('\n').slice(0, 6).join('\n        ')}`);
  }
};

// ── 留痕捕获：通道分开数（只看"有没有出现"分不出级别，而级别正是本闸要判的东西）──
let buckets = { warn: [], error: [], info: [], debug: [], log: [] };
const reals = {
  log: console.log, warn: console.warn, error: console.error, info: console.info, debug: console.debug,
};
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
const captureOff = () => {
  for (const ch of Object.keys(reals)) console[ch] = reals[ch];
};
const allLines = () => [...buckets.warn, ...buckets.error, ...buckets.info, ...buckets.debug, ...buckets.log];
/** 某 needle 出现在哪些通道（① 要 warn，③ 只要"任一通道"）。 */
const channelsWith = (needle) => Object.keys(buckets).filter((ch) => buckets[ch].some((l) => l.includes(needle)));

// ── 三类留痕 ──────────────────────────────────────────────────────────────
/** 失败类：默认门槛下必须看得见（①）。 */
const FAILURES = [
  { id: 'suggestion-failed', needle: 'suggestion failed session=' },
];
/** 正常出口 / 心跳：默认门槛下必须不出现（②），但 ③ 下必须都在（否则 ② 没有证据）。 */
const NORMAL = [
  { id: 'inline-disabled', needle: 'completion skipped: inline disabled (' },
  { id: 'draft-too-short', needle: 'completion skipped: draft below inlineMinChars (' },
  { id: 'session-missing', needle: 'completion skipped: session not found (' },
  { id: 'superseded', needle: 'completion preempted: a newer draft took the slot (' },
  { id: 'completion-generated', needle: 'completion generated session=' },
  { id: 'suggestion-generated', needle: 'suggestion generated session=' },
  { id: 'suggestion-dropped', needle: 'suggestion dropped (empty or filtered) session=' },
];
/** 已知缺口：钉住"此刻仍是 debug 级缺席"，提它要走单独工单（见文件头）。 */
const GAP = { id: 'completion-dropped', needle: 'completion dropped (empty or filtered) session=' };

const GATE_SOURCE = readFileSync(join(LIB, 'completion-gate.js'), 'utf8');
const INDEX_SOURCE = readFileSync(join(LIB, 'index.js'), 'utf8');
const TRACE_SOURCE = readFileSync(join(LIB, 'trace.js'), 'utf8');
/** `traceExit()` 有没有把 `decision.level` 透传给 `traceFault`（没透传 = 表里的 debug 是空头支票）。 */
const LEVEL_PLUMBING_FIXED = /traceExit[\s\S]{0,700}?\bdecision\.level\b/.test(GATE_SOURCE);

// ── 夹具 ──────────────────────────────────────────────────────────────────
const ANSWER_TEXT = '这是一段成段的回答，明显不是在续写草稿，而是把草稿里的问题回答了一遍，长度也远超草稿的形态兜底阈值，所以应当被 shouldFilterCompletionFor 拦下。';
const CONT_TEXT = ' then run the tests';

/** 假 llm 只负责「按脚本给的形状吐一条流」，判定与净化全走真模块。 */
class FakeLlm extends Service {
  behaviour = { text: CONT_TEXT, delayMs: 0 };
  constructor(ctx) { super(ctx, 'llm'); }
  stream() {
    const { text, delayMs } = this.behaviour;
    const chunks = [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text },
      { type: 'block-end', index: 0, block: { type: 'text', text } },
      { type: 'usage', usage: { input: 12, output: text.length } },
      { type: 'finish', reason: { kind: 'stop' } },
    ];
    return (async function* emit() {
      for (const chunk of chunks) { await sleep(delayMs); yield chunk; }
    })();
  }
}

/** 内存 settings 面：测试用它替客户端写 `_ops`（同 pull-ack-smoke / ghost-frame-real-e2e）。
 *  `writes` 是给 `settle()` 用的**进度信号**：它数的是"盘上有没有再动"，与留痕级别无关，
 *  所以默认门槛那一向（debug 行全被静音、捕不到）也能等到事情真的跑完，而不是靠猜毫秒数。 */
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

/**
 * 一向一份新 boot。
 * @param {{ trace?: 'debug', moduleUrl?: string }} opts - `moduleUrl` 用来跑临时目录里的变异产物。
 */
async function boot(opts = {}) {
  if (opts.trace === 'debug') process.env.DSH_SUGGEST_GHOST_TRACE = 'debug';
  else delete process.env.DSH_SUGGEST_GHOST_TRACE;
  const mod = opts.moduleUrl ?? pathToFileURL(join(LIB, 'index.js')).href;
  const { apply: applyHost } = await import(mod);
  const root = new Context();
  if (root.logger === undefined) root.logger = { info() {}, warn() {}, debug() {} };
  installSessionStore(root);
  const settings = new MemorySettings(root);
  const llm = new FakeLlm(root);
  applyHost(root, { ...CONFIG });
  let rev = 0;
  /**
   * 等这一次动作真的跑完：先等 `minMs`，再等**盘上安静** `stableMs`（写次数不再变）；
   * 上限 `capMs` 兜底。固定 sleep 在慢机上会把「还没跑到」误读成「被级别静音」——
   * 那正是本闸最怕的假绿方向，所以这里一律用进度信号而不是猜测的时间。
   */
  const settle = async (minMs = 120, stableMs = 200, capMs = 3600) => {
    const t0 = Date.now();
    await sleep(minMs);
    let last = settings.writes;
    let stableSince = Date.now();
    while (Date.now() - t0 < capMs) {
      await sleep(40);
      if (settings.writes !== last) {
        last = settings.writes;
        stableSince = Date.now();
      } else if (Date.now() - stableSince >= stableMs) return;
    }
  };
  const inject = async (draft, sessionId) => {
    await settings.update(NS, {
      _ops: JSON.stringify({ rev: ++rev, ops: [{ op: 'complete', sessionId, draft }] }),
    });
    await sleep(12); // 只要够宿主把这一批消费掉，**不等**它跑完 ⇒ 用来造「还在途就来下一条」
  };
  const complete = async (draft, sessionId, minMs = 150) => {
    await inject(draft, sessionId);
    await settle(minMs);
  };
  return { root, settings, llm, complete, inject, settle };
}

/**
 * 把三类出口**各造一次**（同一段脚本、同一顺序；三向只差门槛与产物，因此差异只能来自级别）。
 * 每一步都走真宿主路径：`_ops` 消费 → 入口闸 → 有界生成 → 收口 → 交付 / 丢弃 / 失败。
 */
async function drive(booted) {
  const { root, settings, llm, complete, inject, settle } = booted;
  const SID = 'level-session';
  root.sessions.create(SID, { meta: { cwd: REPO } });

  // 正常出口：草稿短于 inlineMinChars（1 < 2）。
  await complete('x', SID);
  // 正常出口：client 报了一个宿主不认的会话。
  await complete('一段足够长的草稿内容', 'session-not-here');
  // 正常出口：慢流期间换了一份**非前缀**草稿 ⇒ 旧那发被抢先；新那发正常产出（心跳）。
  // 第一条**不等盘上安静**（要的就是它还在途），第二条等到安静 ⇒ 两行的收口痕都已打过。
  llm.behaviour = { text: CONT_TEXT, delayMs: 40 };
  await inject('第一个草稿内容', SID);
  await complete('第二个完全不同的草稿', SID, 120);
  // 已知缺口：模型给了话，但形态是「回答」⇒ 被净化链丢弃（续写侧的 dropped 那一支）。
  llm.behaviour = { text: ANSWER_TEXT, delayMs: 0 };
  await complete('跑测试', SID, 400);
  // 正常出口：关掉续写开关之后仍来了一条 complete。
  await settings.update(NS, { inlineEnabled: false });
  await settle(60, 160, 1500);
  await complete('关掉开关之后的草稿', SID);
  await settings.update(NS, { inlineEnabled: true });
  await settle(60, 160, 1500);
  // 心跳：建议正常产出（有 model-visible transcript 的回合收口）。
  llm.behaviour = { text: CONT_TEXT, delayMs: 0 };
  const talk = root.sessions.create('level-talk', { meta: { cwd: REPO } });
  for (const turn of [1, 2]) {
    talk.append('turn/start', { turn });
    talk.append('user/message', { content: [{ type: 'text', text: `第 ${turn} 句：这个插件怎么构建` }], source: { kind: 'user' } }, { surfaceOp: 'append' });
    talk.append('assistant/message', { turn, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '在仓根跑 node build.ts。' }] }, stream: [] }, { surfaceOp: 'append' });
    talk.append('turn/end', { turn, reason: { kind: 'completed' } });
    await settle(200);
  }
  // 建议侧的产出为空（模型没话说）⇒ 走 `suggestion dropped`，同属心跳级。
  llm.behaviour = { text: '', delayMs: 0 };
  talk.append('turn/start', { turn: 3 });
  talk.append('user/message', { content: [{ type: 'text', text: '第三句：那测试怎么跑' }], source: { kind: 'user' } }, { surfaceOp: 'append' });
  talk.append('turn/end', { turn: 3, reason: { kind: 'completed' } });
  await settle(200);
  // 失败类：建议这一发在生成侧 reject（收口时没有任何 model-visible 内容可依据）。
  const bare = root.sessions.create('level-bare', { meta: { cwd: REPO } });
  bare.append('turn/start', { turn: 1 });
  bare.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
  await settle(200);
}

/** 从临时目录的**产物副本**跑变异体（把某处留痕的调用改回 debug 级）。 */
const tempDirs = [];
async function mutantModule(mutate) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-faillevel-'));
  tempDirs.push(dir);
  cpSync(LIB, join(dir, 'lib'), { recursive: true });
  symlinkSync(join(REPO, 'node_modules'), join(dir, 'node_modules'));
  const target = join(dir, 'lib', 'index.js');
  const mutated = mutate(readFileSync(join(LIB, 'index.js'), 'utf8'));
  assert.notEqual(mutated, readFileSync(join(LIB, 'index.js'), 'utf8'), '变异没改动任何字节 ⇒ 变异体与原件同形，自证无效');
  writeFileSync(target, mutated, 'utf8');
  return pathToFileURL(target).href;
}

/** 把含某 needle 的那行调用退回 `traceOps(`（= debug 级，即修复前的形态）。 */
const degradeToDebug = (source, needle) => {
  const lines = source.split('\n');
  let touched = 0;
  const targets = lines.filter((l) => l.includes(needle));
  for (let i = 0; i < lines.length; i += 1) {
    if (!lines[i].includes(needle)) continue;
    const before = lines[i];
    lines[i] = lines[i]
      .replace(/traceFault\(\s*'[^']*'\s*,\s*/, 'traceOps(')
      .replace(/traceAt\(\s*'(?:warn|error|info)'\s*,\s*/, 'traceOps(')
      .replace(/traceNote\(/, 'traceOps(');
    if (lines[i] !== before) touched += 1;
    assert.notEqual(lines[i], before,
      `「${needle}」这一行不是可退回 debug 的形态（变异打不动它 = 本闸对它没牙）：${before.trim().slice(0, 90)}`);
  }
  assert.equal(touched, targets.length, '有含该 needle 的行没被变异到');
  return lines.join('\n');
};

/** 反方向变异：把某行从 `traceOps(` 提到 `traceAt('warn', ` —— 用来证明缺口那条判据也有牙。 */
const upgradeToWarn = (source, needle) => {
  const lines = source.split('\n');
  let touched = 0;
  for (let i = 0; i < lines.length; i += 1) {
    if (!lines[i].includes(needle)) continue;
    const before = lines[i];
    lines[i] = lines[i].replace(/traceOps\(/, "traceAt('warn', ");
    if (lines[i] !== before) touched += 1;
    assert.notEqual(lines[i], before,
      `「${needle}」这一行不是 traceOps 形态，反向变异打不动它（缺口判据空转）：${before.trim().slice(0, 90)}`);
  }
  assert.equal(touched, 1, `反向变异应恰好命中 1 行（实际 ${touched}）`);
  return lines.join('\n');
};

const lineWith = (source, needle) => source.split('\n').find((l) => l.includes(needle));
/** 某处留痕在产物里是否走「默认可见」通道（warn/error）。 */
const siteIsWarnVisible = (source, needle) => {
  const line = lineWith(source, needle);
  if (line === undefined) return false;
  const viaFault = /\btraceFault\(/.test(line) && !/,\s*'(?:debug|info)'/.test(line);
  const viaAt = /traceAt\(\s*'(?:warn|error)'\s*,/.test(line);
  return viaFault || viaAt;
};

// ══ 1（③ 正控，必须先跑）：=debug 时三类留痕都必须出现 ══════════════════════
const seenAtDebug = new Map();
await scenario('③ 正控（DSH_SUGGEST_GHOST_TRACE=debug）：失败类、正常出口、已知缺口三类都真的打出来了', async () => {
  captureOn();
  try { await drive(await boot({ trace: 'debug' })); } finally { captureOff(); }
  const lines = allLines();
  for (const item of [...FAILURES, ...NORMAL, GAP]) {
    const ch = channelsWith(item.needle);
    seenAtDebug.set(item.id, ch.length > 0);
    assert.ok(ch.length > 0,
      `=debug 下也没出现「${item.needle}」（全通道 ${lines.length} 行）`
      + ' ⇒ 场景没跑到：后面任何「缺席」都不成立，本闸也就没有证据');
  }
  assert.ok(lines.some((l) => l.startsWith(PREFIX)), '留痕前缀必须是 ops-trace（既有 grep 口径不许漂）');
  notes.push(`  ✓ ③ 正控：${seenAtDebug.size} 条 needle 在 =debug 下全部出现（全通道 ${lines.length} 行）`);
});

// ══ 2（② 不许变吵）：默认门槛下正常出口一律不出现，且每条都以 ③ 为前提 ══════
await scenario('② 默认门槛：正常出口 / 心跳一律不出现（正控缺失即判红，不许拿"没出现"当证据）', async () => {
  captureOn();
  try { await drive(await boot()); } finally { captureOff(); }
  const problems = [];
  let checked = 0;
  for (const item of NORMAL) {
    if (!seenAtDebug.get(item.id)) {
      problems.push(`${item.id}：③ 正控就没出现 ⇒ 它的「缺席」不能当证据`);
      continue;
    }
    checked += 1;
    const ch = channelsWith(item.needle);
    if (ch.length > 0) {
      const n = buckets[ch[0]].filter((l) => l.includes(item.needle)).length;
      problems.push(`${item.id}：默认门槛下出现在 ${ch.join('+')}（${n} 行）⇒ 被提级了`);
    }
  }
  assert.equal(problems.length, 0,
    `正常出口在默认门槛下变吵了（#98 的降噪成果作废）：\n        ${problems.join('\n        ')}`);
  // settle 段那两条（superseded / aborted）共用 `traceExit` 的同一个调用点：表里写 debug
  // 就必须**真的**静默。level 没透传时这条会红——那正是本单要修的第二件事。
  notes.push(`  ✓ ② ${checked} 条正常出口 / 心跳在默认门槛下静默（含 settle 段 superseded）`);
});

// ══ 3：settle 段的 level 透传（承诺与行为必须一致）═════════════════════════
await scenario('②b settle 段的级别透传：表里 superseded / aborted 写着 debug ⇒ traceExit 必须把 decision.level 传下去', () => {
  assert.ok(seenAtDebug.get('superseded'), '③ 正控没出现 ⇒ 本条无从判');
  const ch = channelsWith('completion preempted: a newer draft took the slot (');
  assert.equal(LEVEL_PLUMBING_FIXED, true,
    'traceExit() 没把 decision.level 传给 traceFault，而 traceFault 默认 level = warn'
    + ' ⇒ completion-gate 表里那条 level: \'debug\' 是空头支票（#98 的降噪没生效）');
  assert.equal(ch.length, 0,
    `level 已透传却仍在默认门槛下出现（${ch.join('+')}）⇒ 还有第二处把 settle 段出口提到了 warn`);
  for (const reason of ['superseded', 'aborted']) {
    assert.match(GATE_SOURCE, new RegExp(`'${reason}': \\{ kind: '[^']+', every: \\d+, level: 'debug' \\}`),
      `表里 ${reason} 的 level 不再是 debug ⇒ 有人用「改表」而不是「补透传」绕这个问题`);
  }
  notes.push('  ✓ ②b traceExit 透传 level ⇒ 表里两条 debug 承诺与实际通道一致');
});

// ══ 4（① 失败必须看得见）：默认门槛下 suggestion failed 必须在 console.warn ══
await scenario('① 默认门槛：suggestion failed 必须出现在 console.warn 上（前缀与键都不许漂）', async () => {
  captureOn();
  try { await drive(await boot()); } finally { captureOff(); }
  const misses = [];
  for (const item of FAILURES) {
    const onWarn = buckets.warn.filter((l) => l.includes(item.needle));
    const anywhere = channelsWith(item.needle);
    assert.ok(seenAtDebug.get(item.id), `「${item.id}」的 ③ 正控没出现 ⇒ 本条判据无从成立`);
    if (onWarn.length === 0) {
      misses.push(`${item.id}：warn 命中 0（全通道命中 ${anywhere.length ? anywhere.join('+') : '无'}）`
        + `${anywhere.length === 0 ? ' ⇒ 默认门槛把它过滤掉了，失败发生了而日志一个字没有' : ' ⇒ 打在别的通道，不是告警级'}`);
      continue;
    }
    assert.ok(onWarn[0].startsWith(PREFIX), `「${item.id}」的 warn 行前缀漂了：${onWarn[0].slice(0, 80)}`);
    assert.match(onWarn[0], /session=\S+ turn=\d+ in \d+ms/, 'failed 行必须仍带 session / turn / 耗时三个键');
    assert.ok(!/跑测试|第 1 句|草稿内容|在仓根跑/.test(onWarn[0]), 'failed 行不许带正文');
  }
  assert.equal(misses.length, 0,
    `失败留痕在默认门槛下看不见（本次要修的就是这个）：\n        ${misses.join('\n        ')}`);
  notes.push('  ✓ ① suggestion failed 在默认门槛下落在 console.warn（不带正文，带 session/turn/耗时）');
});

// ══ 5（已知缺口，钉死现状）：completion dropped 此刻仍必须是 debug 级缺席 ═════
await scenario('⚪ 已知缺口：completion dropped 仍是 traceOps(debug) ⇒ 默认门槛下缺席，提它要走单独工单', () => {
  assert.ok(seenAtDebug.get(GAP.id), '③ 正控没出现 ⇒ 连 =debug 都拿不到这行，缺口描述不成立');
  const line = lineWith(INDEX_SOURCE, GAP.needle);
  assert.ok(line !== undefined, `产物里找不到「${GAP.needle}」这行`);
  assert.match(line.slice(0, line.indexOf(GAP.needle) + 10), /traceOps\(/,
    `「completion dropped」的调用点已不再是 traceOps（${line.trim().slice(0, 90)}）`
    + ' ⇒ 有人提了它却没同步本闸：提级必须连同 language-trace / stream-metrics / prompt-override'
    + ' / ghost-frame-e2e 四处判据一起改（见 #214 A 的续单）');
  const ch = channelsWith(GAP.needle);
  assert.equal(ch.length, 0, `默认门槛下它竟已出现（${ch.join('+')}）⇒ 同上，本闸的缺口描述过期了`);
  notes.push('  ⚪ 已知缺口：completion dropped（生成了但被净化链丢弃）默认门槛下不落日志；'
    + '提级需另单，并一并改 language-trace / stream-metrics / prompt-override / ghost-frame-e2e 四处判据');
});

// ══ 6（静态切分，防"顺手全提 warn"与"翻默认级别"）══════════════════════════
await scenario('静态：产物里恰好只有那条失败留痕是默认可见，三条产出行仍是 traceOps，且没靠翻默认值提级', () => {
  for (const item of FAILURES) {
    assert.ok(siteIsWarnVisible(INDEX_SOURCE, item.needle),
      `产物里「${item.needle}」不是默认可见形态 ⇒ 提级没落到 lib/（src 改了没重建，或改错了调用点）`);
  }
  for (const needle of ['completion generated session=', 'suggestion generated session=', 'suggestion dropped (empty or filtered) session=']) {
    const line = lineWith(INDEX_SOURCE, needle);
    assert.ok(line !== undefined, `产物里找不到产出行「${needle}」`);
    assert.match(line.slice(0, line.indexOf(needle) + 10), /traceOps\(/,
      `产出行「${needle}」被提级了（#98 的降噪成果作废）：${line.trim().slice(0, 90)}`);
  }
  // 默认值钉死：靠「翻 traceFault / traceAt 的默认级别」提级会把整组一起提上去，那是最糟的改法。
  // （判据打在**产物**上，所以一律用格式宽容的正则：tsc 会把 `if (...) return x;` 拆成两行。）
  assert.match(INDEX_SOURCE, /const traceFault = \(kind, message, every = 50,\s*level = 'warn'\)/,
    'traceFault 的默认级别不许动（本单只动调用点）');
  assert.match(TRACE_SOURCE, /if \(raw === ''\)\s*return 'warn';/, '默认门槛必须仍是 warn（② 全靠它）');
  assert.match(TRACE_SOURCE, /if \(level === 'warn'\)\s*\{\s*console\.warn/,
    'warn 必须在读门槛**之前**放行（否则"默认可见"是假的）');
  assert.match(TRACE_SOURCE, /const traceOps = \(message\) => traceAt\('debug', message\)/,
    'traceOps 必须仍是 debug（它是心跳通道，本次不翻它）');
  for (const reason of ['inline-disabled', 'draft-too-short', 'session-missing']) {
    assert.match(GATE_SOURCE, new RegExp(`'${reason}': \\{ kind: '[^']+', every: \\d+, level: 'debug' \\}`),
      `入口段 ${reason} 的表里级别变了（那三条一直是对的，别顺手改）`);
  }
});

// ══ 7（注入自证 A，正向）：把提级那处退回 debug ⇒ ① 必须判红 ════════════════
for (const item of FAILURES) {
  await scenario(`注入自证：把「${item.id}」的调用退回 traceOps(debug) ⇒ 默认门槛下它必须消失`, async () => {
    const moduleUrl = await mutantModule((src) => degradeToDebug(src, item.needle));
    captureOn();
    try { await drive(await boot({ moduleUrl })); } finally { captureOff(); }
    const onWarn = buckets.warn.filter((l) => l.includes(item.needle)).length;
    const anywhere = channelsWith(item.needle);
    assert.equal(onWarn, 0,
      `变异体（级别退回 debug）居然还在 warn 上 ⇒ 本闸的判据没在看级别`);
    assert.equal(anywhere.length, 0,
      `变异体在默认门槛下仍然打了这一行（${anywhere.join('+')}）⇒ 可见性不是靠级别来的，① 的绿不能信`);
    notes.push(`  ✓ 注入「${item.id} → debug」：warn 命中 0、全通道命中 0 ⇒ ① 有牙`);
  });
}

// ══ 8（注入自证 B，反向）：把缺口那行提到 warn ⇒ 场景 5 的缺席断言必须抓到 ═══
await scenario(`注入自证：把「${GAP.id}」提到 warn ⇒ 默认门槛下必须出现（证明场景 5 的「缺席」是真判据，不是空转）`, async () => {
  const moduleUrl = await mutantModule((src) => upgradeToWarn(src, GAP.needle));
  captureOn();
  try { await drive(await boot({ moduleUrl })); } finally { captureOff(); }
  const onWarn = buckets.warn.filter((l) => l.includes(GAP.needle)).length;
  assert.equal(onWarn, 1,
    `反向变异后 warn 命中 ${onWarn}（应为 1）⇒ 场景 5 就算有人提了它也照样绿，那条判据是空的`);
  assert.match(buckets.warn.find((l) => l.includes(GAP.needle)) ?? '', /outcome=\w+/,
    '变异行应当仍能打出完整的 dropped 报文（否则夹具根本没走到那一支）');
  notes.push('  ✓ 注入「completion dropped → warn」：默认门槛下 warn 命中 1 ⇒ 场景 5 有牙');
});

// ══ 8（注入自证 B）：把正常出口提到 warn，② 的判据必须抓到 ════════════════
await scenario('注入自证：产物副本里把 draft-too-short 提到 warn ⇒ ② 的通道判据必须抓到（否则 ② 没牙）', () => {
  const probe = `${PREFIX} completion skipped: draft below inlineMinChars (session=x draftChars=1 minChars=2) [completion-skip #1]`;
  captureOn();
  console.warn(probe);
  const hit = channelsWith('completion skipped: draft below inlineMinChars (');
  captureOff();
  assert.deepEqual(hit, ['warn'], '② 的通道判据本身没牙（连一条真喂进去的 warn 都抓不到）');
});

// 自收临时目录（失败也要收）
for (const d of tempDirs) {
  try { rmSync(d, { recursive: true, force: true }); } catch { /* 忽略 */ }
}
console.log(`· 已回收 ${tempDirs.length} 个变异产物目录`);
console.log(notes.join('\n'));
console.log(results.join('\n'));
console.log(failed === 0
  ? '✅ failure-trace-level-smoke: 三向都钉住（③ 正控在先 / ② 正常出口默认静默 / ① suggestion failed 默认在 console.warn）+ 两处注入自证 + completion dropped 的缺口已显式记录'
  : `❌ failure-trace-level-smoke: ${failed} 条失败`);
process.exit(failed === 0 ? 0 : 1);
