#!/usr/bin/env node
/**
 * 「无人在场的闸」在**真接线层**里的行为取证（Gitea #227）。
 *
 * ## 为什么必须有这条，而 `audience-scope-smoke.ts` 不够
 *
 * `audience-scope-smoke` 断言的是**判据语义**与**登记点**——它读源码，能证明「那个纯函数
 * 算得对」，但证明不了「接线层真的在调用之前就拦住了」。两者之间的缺口正是本仓反复踩过
 * 的那一类：#54 的教训是「留痕行打了但值是错的」与「根本没跑到接线层」在旧脚本里同形。
 *
 * 所以这条用**真 `Context` + 真 `dsh-session` + 假 llm 服务 + 真 `turn/end` 事件**
 * （照 `ghost-frame-real-e2e.ts` 的装配，那套已经证明能跑到接线层），断言四件事：
 *
 * | # | 场景 | 期望 |
 * |---|---|---|
 * | A | 普通会话、目录不在排除表 | **调了**模型（`llmRequests.length` +1） |
 * | B | 普通会话、目录命中排除表 | **没调**模型，且打出 `audience=cwd-excluded rule=1` |
 * | C | 子代理会话、目录**也在**排除表 | **没调**模型，且归因是 `audience=subagent`（**不是** rule） |
 * | C2 | 侧边会话（`origin: 'side'`）、目录也命中 | **没调**模型，且归因是 `audience=side`；本代 dev 线拒绝该值时记 NOT-COVERED |
 * | D | 普通会话，`llmExcludeCwd` 清空 | **调了**模型（清空 = 不排除，不是排除一切） |
 *
 * C 那条是**顺序判据的行为面**：`audience-scope-smoke` 的 R2 只断言纯函数的归因顺序，
 * 这里断言接线层拿到的结论也是那个顺序。两者缺一，那个顺序就只在离线层成立。
 * C2 是 #239 的行为面：内核 0.2.3 给 `SessionOrigin` 加了 `'side'`，而本仓 dev 线
 * 钉在 0.2.0-rc.2（那一代的会话头校验只认 `'subagent'`）⇒ 换 dev 线之前它判不了，
 * 按三态口径记 NOT-COVERED 并写明缺哪个前置。
 *
 * ## 假 llm 为什么是「必要条件」而不是偷懒
 *
 * 真调一次模型要 19~28 秒且要真凭据。本条件的判据是「**有没有发起调用**」——那是
 * `llm.stream()` 被不被调用这件事，一次假服务就能给出确定答案，而真模型只会让
 * 「没调用」与「调用失败」更难分开。
 *
 * 用法：`node scripts/audience-scope-e2e.ts [--repo <dir>]`
 */
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Context, Service } from '@deepseek-ai/cordis';
import { installSessionStore } from './lib/session-harness.ts';

// 测试自己开档（默认门槛是 warn ⇒ 本单的 debug 级留痕一行都看不到）。不改生产默认。
process.env.DSH_SUGGEST_GHOST_TRACE ??= 'debug';

const argv = process.argv.slice(2);
const i = argv.indexOf('--repo');
const repo = resolve(i >= 0 && argv[i + 1] !== undefined
  ? argv[i + 1]
  : dirname(dirname(fileURLToPath(import.meta.url))));
const libDir = join(repo, 'lib');
const NS = 'suggest-ghost';

const STATUS = { PASS: 'PASS', FAIL: 'FAIL', NC: 'NOT-COVERED' };
const results = [];
function record(name, status, detail) {
  results.push({ name, status, detail });
  const mark = status === STATUS.PASS ? '✅' : status === STATUS.FAIL ? '❌' : '⚪';
  console.log(`${mark} [${status}] ${name}${detail ? `\n     ${detail.replace(/\n/g, '\n     ')}` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 排除表里那条规则：与真实例子同用一个形状（判定只依赖字符串，不依赖它真存在）。 */
const EXCLUDED_DIR = '/home/someone/workspace/automation-project';
/** 普通会话的目录：故意做成排除目录的**兄弟**（`-other` 后缀），顺带钉住「边界不是裸前缀」。 */
const SIBLING_DIR = `${EXCLUDED_DIR}-other`;

console.log(`audience-scope-e2e：产物来源 ${repo}`);

// ── 0. 产物缺失 ⇒ NOT-COVERED（不谈行为）─────────────────────────────────────
if (!existsSync(join(libDir, 'index.js'))) {
  record('宿主产物就位（lib/index.js）', STATUS.NC,
    `缺前置：${libDir} 里没有编译产物。先跑 ./node_modules/.bin/tsc -p tsconfig.json && node build.ts`);
  finish();
  process.exit(0);
}

// ── 1. 留痕捕获（与 ghost-frame-real-e2e 同一套：debug 也是留痕通道）───────────
const traceLines = [];
const realLog = console.log.bind(console);
const realWarn = console.warn.bind(console);
const realDebug = console.debug.bind(console);
const realInfo = console.info.bind(console);
const swallow = (line) => line.includes('[ops-trace]') || line.includes('[suggest-ghost]');
console.log = (...a) => { const l = a.map(String).join(' '); if (swallow(l)) traceLines.push(l); else realLog(l); };
console.warn = (...a) => { const l = a.map(String).join(' '); if (swallow(l)) traceLines.push(l); else realWarn(l); };
console.debug = (...a) => { const l = a.map(String).join(' '); if (swallow(l)) traceLines.push(l); else realDebug(l); };
console.info = (...a) => { const l = a.map(String).join(' '); if (swallow(l)) traceLines.push(l); else realInfo(l); };
const lastLineWith = (needle) => traceLines.filter((l) => l.includes(needle)).pop() ?? null;

// ── 2. 内存 settings 面（照 coldstart-e2e 的 0.2.x 口径）───────────────────────
function makeMedium(initial = {}) {
  let document = structuredClone(initial);
  return {
    read: (ns) => structuredClone(document[ns] ?? {}),
    merge: (ns, patch) => {
      // 探针：把每次写入的键打出来（'null' 是 EMPTY_PUSH，代表消费后的清空）。
      if (process.env.E2E_MERGE_TRACE === '1') {
        console.log('     [merge]', ns, Object.keys(patch).join(','));
      }
      document = { ...document, [ns]: { ...document[ns], ...structuredClone(patch) } };
    },
  };
}
function installSettingsService(root, medium) {
  class MemorySettings extends Service {
    revision = 0;
    constructor(ctx) { super(ctx, 'settings'); }
    describe() { return [{ ns: NS, revision: this.revision, value: medium.read(NS) }]; }
    update(ns, patch) {
      medium.merge(ns, patch);
      this.revision += 1;
      this.ctx.emit('settings/document-updated', ns, this.revision);
      return Promise.resolve();
    }
  }
  return new MemorySettings(root);
}

// ── 3. 假 llm 作为服务注入（注册名必须是 `llm`，插件 inject 的就是它）──────────
function installFakeLlm(root) {
  const requests = [];
  class FakeLlm extends Service {
    constructor(ctx) { super(ctx, 'llm'); }
    stream(options) {
      requests.push(options);
      const chunks = [
        { type: 'block-start', index: 0, blockType: 'text' },
        { type: 'text-delta', index: 0, text: '继续写下半句' },
        { type: 'block-end', index: 0, block: { type: 'text', text: '继续写下半句' } },
        { type: 'finish', reason: { kind: 'stop' } },
      ];
      return (async function* emit() {
        for (const chunk of chunks) { await sleep(2); yield chunk; }
      })();
    }
  }
  const service = new FakeLlm(root);
  return { service, requests };
}

// ── 4. 装配 ────────────────────────────────────────────────────────────────────
const medium = makeMedium();
const root = new Context();
if (root.logger === undefined) root.logger = { info() {}, warn() {}, debug() {} };
installSessionStore(root);
const settings = installSettingsService(root, medium);
const { requests: llmRequests } = installFakeLlm(root);

const { apply: applyHost } = await import(pathToFileURL(join(libDir, 'index.js')).href);

const BASE_CONFIG = {
  provider: 'fake-provider',
  model: 'fake-model',
  maxInputBytes: 4096,
  maxOutputTokens: 256,
  timeoutMs: 8000,
  maxTranscriptChars: 4000,
  maxSuggestionChars: 120,
  inlineDelayMs: 50,
  inlineMinChars: 2,
  inlineMaxChars: 120,
  llmEnabled: true,
  historyEnabled: true,
  inlineEnabled: true,
  // 本条要测的东西：初始为空（= 不排除任何人），由各场景各自覆写。
  llmExcludeCwd: '',
};
applyHost(root, BASE_CONFIG);

/**
 * 跑一轮真回合：`turn/start → user/message → assistant/message → turn/end(completed)`。
 *
 * 返回本次回合**新发起**的 llm 请求数（用「调用前后的计数差」，不是累计数——
 * 四个场景共用一个进程，累计数会让后一个场景永远读到前面那个的答案）。
 */
async function runTurn(sessionId, { cwd, origin }) {
  const meta = {};
  if (cwd !== undefined) meta.cwd = cwd;
  if (origin !== undefined) meta.origin = origin;
  // 每个场景一个独立会话：同会话的第二回合会被 `lastSuggestedTurn` 幂等锁挡掉
  // （那是既有护甲，不在本条要测的范围内）。
  const session = root.sessions.create(sessionId, { meta });
  const before = llmRequests.length;
  session.append('turn/start', { turn: 1 });
  session.append('user/message', {
    content: [{ type: 'text', text: '把构建脚本改一下' }],
    source: { kind: 'user' },
  }, { surfaceOp: 'append' });
  session.append('assistant/message', {
    turn: 1, step: 1,
    message: { role: 'assistant', content: [{ type: 'text', text: '好的。' }] },
    stream: [],
  }, { surfaceOp: 'append' });
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
  // 等到「要么发起了调用、要么打出一条跳过留痕」，再留一小段给异步收口。
  for (let t = 0; t < 200; t += 1) {
    if (llmRequests.length > before) break;
    if (lastLineWith('audience absent') !== null) break;
    await sleep(10);
  }
  await sleep(40);
  return llmRequests.length - before;
}

/** 把 `llmExcludeCwd` 写成新值（走真 settings 面 ⇒ 走真 `describe()` 路径）。 */
async function setExclude(text) {
  await settings.update(NS, { llmExcludeCwd: text });
  await sleep(20);
}

// ── 5. 四个场景 ────────────────────────────────────────────────────────────────
const CASES = [];

/** 场景 A：普通会话、目录不在排除表 ⇒ 必须发起调用。 */
{
  await setExclude('');
  const calls = await runTurn('case-a-open', { cwd: '/home/someone/workspace/normal-project' });
  CASES.push({
    name: 'A 普通会话 · 目录不在排除表 ⇒ 照旧发起模型调用',
    ok: calls === 1,
    detail: `新发起请求 ${calls} 次（期望 1）。这一格证明闸没有误伤正常会话——`
      + '单方面收紧的闸会是这个方向先坏。',
  });
}

/** 场景 B：目录命中排除表 ⇒ 一次都不许发起，且留痕写出规则号。 */
{
  await setExclude(`${EXCLUDED_DIR}\n`);
  const calls = await runTurn('case-b-excluded', { cwd: EXCLUDED_DIR });
  const line = lastLineWith('audience absent');
  CASES.push({
    name: 'B 普通会话 · 目录命中排除表 ⇒ 不发起调用，留痕带 rule=1',
    ok: calls === 0 && line !== null && line.includes('audience=cwd-excluded') && line.includes('rule=1'),
    detail: `新发起请求 ${calls} 次（期望 0）；留痕：${line === null ? '（没有）' : line.slice(0, 160)}`,
  });
}

/** 场景 B2：**兄弟目录**不许命中（`/x-app` vs `/x`）——边界判据的行为面。 */
{
  await setExclude(EXCLUDED_DIR);
  const calls = await runTurn('case-b2-sibling', { cwd: SIBLING_DIR });
  CASES.push({
    name: 'B2 兄弟目录 ⇏ 命中（边界不是裸前缀）',
    ok: calls === 1,
    detail: `新发起请求 ${calls} 次（期望 1）。若这里是 0，说明匹配退化成了裸前缀——` +
      '用户「只排除了 app，app2 也不出建议」的那个形态。',
  });
}

/** 场景 C：子代理会话，且**目录也在**排除表 ⇒ 归因必须是 subagent。 */
{
  await setExclude(EXCLUDED_DIR);
  const calls = await runTurn('case-c-subagent', { cwd: EXCLUDED_DIR, origin: 'subagent' });
  const line = lastLineWith('audience absent');
  CASES.push({
    name: 'C 子代理会话（目录也命中）⇒ 不发起调用，且归因是 subagent 而非 rule',
    ok: calls === 0 && line !== null && line.includes('audience=subagent') && !line.includes('rule='),
    detail: `新发起请求 ${calls} 次（期望 0）；留痕：${line === null ? '（没有）' : line.slice(0, 160)}`,
  });
}

/** 场景 C2：侧边会话（内核 0.2.3 的 `origin: 'side'`），目录也命中 ⇒ 归因必须是 side。 */
{
  await setExclude(EXCLUDED_DIR);
  let calls = null;
  let line = null;
  let refused = null;
  try {
    calls = await runTurn('case-c2-side', { cwd: EXCLUDED_DIR, origin: 'side' });
    line = lastLineWith('audience absent');
  } catch (error) {
    // 本仓 devDependencies 钉的是 0.2.0-rc.2，那一代的会话头校验只认 `'subagent'`
    // （`dsh-session/lib/index.js:1050`：`session header origin must be "subagent"`）
    // ⇒ 这一格在换 dev 线之前**判不了**。按本仓口径记 NOT-COVERED，不记绿也不记红。
    refused = (error instanceof Error ? error.message : String(error)).split('\n')[0];
  }
  CASES.push({
    name: 'C2 侧边会话（目录也命中）⇒ 不发起调用，且归因是 side 而非 rule',
    status: calls === null ? STATUS.NC : undefined,
    ok: calls === 0 && line !== null && line.includes('audience=side') && !line.includes('rule='),
    detail: refused !== null
      ? `NOT-COVERED 缺前置：本代 SessionStore 拒绝 origin='side'（${refused}）。`
        + '判据本体在 audience-scope-smoke ① 里已离线钉住；这一格要等 dev 线升到 0.2.3 才测得到。'
      : `新发起请求 ${calls} 次（期望 0）；留痕：${line === null ? '（没有）' : line.slice(0, 160)}`,
  });
}

/** 场景 D：清空排除表 ⇒ 普通会话恢复发起调用（「清空 = 不排除」的行为面）。 */
{
  await setExclude('');
  const calls = await runTurn('case-d-cleared', { cwd: EXCLUDED_DIR });
  CASES.push({
    name: 'D 清空排除表 ⇒ 同一目录恢复发起调用',
    ok: calls === 1,
    detail: `新发起请求 ${calls} 次（期望 1）。与 B 同一 cwd、只差配置 ⇒ 结论只能来自那道闸。` +
      '这一格防的是「清空写不进去、生效值停在旧值」那个 #19 老形状。',
  });
}

// ── 5e. `locate` op：设置页问「这个会话的目录是多少」，应答必须带真 cwd ────────────
//
// 这条判据的另一面（卡片真的画出按钮）只能靠真界面，本 harness 不做 DOM；
// 但「宿主能不能答出 cwd」是整条按钮链的地基，答不出就一切白搭，所以在这里钉。
{
  const CWD = '/home/someone/workspace/locate-case';
  const ses = root.sessions.create('case-locate', { meta: { cwd: CWD } });
  // 读**热格** `_hot`：`sessionCwd` 的指纹在热格里（建议格在 `locate` 时根本没变，
  // 放进建议格会因「不脏」而一次都写不出去——这正是本条判据要钉的形状）。
  const readHot = () => {
    const raw = medium.read(NS)._hot;
    if (typeof raw !== 'string' || raw === '' || raw === 'null') return null;
    try { return JSON.parse(raw); } catch { return null; }
  };
  const before = readHot();
  await settings.update(NS, {
    _ops: JSON.stringify({ rev: 9001, ops: [{ op: 'locate', sessionId: ses.id }] }),
  });
  let after = null;
  for (let t = 0; t < 300; t += 1) {
    after = readHot();
    if (after !== null && typeof after.sessionCwd === 'string') break;
    await sleep(10);
  }

  CASES.push({
    name: 'E locate op ⇒ 应答载荷带 sessionCwd（设置页按钮的地基）',
    ok: after !== null && after.sessionCwd === CWD,
    detail: `应答 sessionCwd=${JSON.stringify(after?.sessionCwd ?? null)}（期望 ${JSON.stringify(CWD)}）；`
      + `操作前那一格=${JSON.stringify(before?.sessionCwd ?? null)}`,
  });
  // 反面：会话不存在时必须答 null（不是沉默）——沉默会让卡片一直等、按钮永不出现。
  await settings.update(NS, {
    _ops: JSON.stringify({ rev: 9002, ops: [{ op: 'locate', sessionId: 'no-such-session' }] }),
  });
  const revBefore2 = readHot()?.rev ?? -1;
  let after2 = null;
  for (let t = 0; t < 300; t += 1) {
    after2 = readHot();
    if (after2 !== null && after2.rev > revBefore2 && 'sessionCwd' in after2) break;
    await sleep(10);
  }
  CASES.push({
    name: 'E2 locate 一个不存在的会话 ⇒ 显式答 null（不是沉默）',
    ok: after2 !== null && after2.sessionCwd === null,
    detail: `应答 sessionCwd=${JSON.stringify(after2?.sessionCwd ?? '键缺失')}（期望 null）`,
  });
}

// ── 6. 收口 ────────────────────────────────────────────────────────────────────
for (const c of CASES) {
  record(c.name, c.status ?? (c.ok ? STATUS.PASS : STATUS.FAIL), c.detail);
}

/**
 * 收尾：拆掉真 Context，再显式 `process.exit`。
 *
 * **为什么必须显式 exit**（本机实测）：插件在 apply 里挂了持久化域与排水定时器，
 * 只置 `exitCode` 的话进程跑完最后一个场景仍不退出（第一次跑就在 180s 后被挪进后台）。
 * `ghost-frame-real-e2e.ts` 收在同一处，这里照它的形态。
 *
 * 次序也重要：先 `asyncDispose` 再 `exit`，否则悬挂的 fiber 会在退出路上继续打留痕，
 * 让「本次跑了什么」的日志变成夹着下一轮噪声的一团。
 */
try { await root[Symbol.asyncDispose]?.(); } catch { /* 尽力而为 */ }
{
  const fail = results.filter((r) => r.status === STATUS.FAIL).length;
  const nc = results.filter((r) => r.status === STATUS.NC).length;
  const pass = results.length - fail - nc;
  console.log(`\n汇总：PASS ${pass} / FAIL ${fail} / NOT-COVERED ${nc}`);
  for (const r of results) console.log(`  ${r.status.padEnd(11)} ${r.name}`);
  if (fail > 0) console.log('❌ 有失败项：闸的行为面与语义面不一致');
  process.exit(fail > 0 ? 1 : 0);
}

/**
 * ## 反向验证（每条都是「改坏必红、改回必绿」）
 *
 *  R1 把 `src/index.ts` 的 `handleTurnEnd` 里那段闸删掉 → C/B 两格会红（calls=1），
 *     A/D 仍然绿 ⇒ 红的位置正好指出「闸没了」，而不是「整条链坏了」。
 *
 *  R2 把 `decideAudience` 的两条判据换个顺序（先目录、后子代理）→ **C 格红**：
 *     留痕会变成 `audience=cwd-excluded rule=1`。A/B/D 不受影响。
 *
 *  R3 把 `cwdMatchesRule` 改成裸 `startsWith` → **B2 格红**（calls=0）。
 *
 *  R4 把 `audienceTraceFields` 的 `ruleIndex + 1` 改成 `ruleIndex` → **B 格红**
 *     （留痕是 `rule=0`）。
 *
 * ## 与另外两条判据的分工
 *  - `audience-scope-smoke.ts`：纯函数语义 + 五处登记点 + 三条接线（读源码，离线）；
 *  - 本脚本：接线层在真回合里的行为（真 Context / 真 session / 真假 llm 服务）；
 *  - 真宿主：`~/.dsh/dsh-web.log` 里 `suggestion skipped: audience absent …` 那一行
 *    （需要真实会话，本脚本不冒充）。
 */
