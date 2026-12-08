#!/usr/bin/env node
/**
 * 放弃留痕的**可见性**与文案**指路通道**冒烟（Gitea #214 续单，B 段）。
 *
 * ## 要钉住的那件事
 *
 * 屏幕上的失败提示写着「详见……留痕」，而留痕分两条**互不相通**的通道：
 *
 *  - **宿主日志**：`src/trace.ts` 的 `traceAt()`，跑在宿主进程里，`console.log` 被宿主
 *    tee 进日志（见 `docs/development.md` 的「留痕为什么只能走 stdout」一节）。
 *  - **浏览器控制台**：`src/client/index.ts` 的 `traceOnce()`，跑在页面里。本仓实测
 *    （grep 全量 `src/client/**`）客户端**没有任何**宿主日志出口——没有 fetch、
 *    没有 postMessage、没有 ctx.logger——`console.*` 是它唯一的 sink。
 *
 * `tab-abandon` / `word-abandon` / `suggestion-failed` 三条都是**客户端**留痕，所以只可能
 * 出现在浏览器控制台里。文案光写「控制台」，用户会去翻宿主日志（那里确实有同前缀的
 * `[dsh-suggest-ghost][ops-trace]` 行，翻不到这三条），于是「按了键却什么都没发生」
 * 依旧查不到——这正是 #185 当初漏测的形状。
 *
 * ## 级别判据（2026-12-03 实测，别凭转述）
 *
 * `traceOnce` 的出口按槽分：在 `ROUTINE_TRACE_SLOTS`（`src/client/index.ts:1855`）里 ⇒
 * `console.debug`（Chrome 默认级别**不含** Verbose ⇒ 默认看不见）；不在 ⇒ `console.warn`
 * （默认级别含 Warnings ⇒ 看得见）。三个放弃槽**都不在该集合里** ⇒ 全是 warn，默认可见。
 * 所以本单**不需要提级**，需要的是把通道名写对。这条判据是双向的：
 * 若有人日后把某个槽挪进常态集合，屏幕上的指路就成了假指路 ⇒ 本闸必须红。
 *
 * ## 断言的四层
 *
 *  1. **级别**：三个槽各自的实际通道（从 `src` 与 `lib` 两份字节各自解析，且要求两者一致
 *     ——`src` 改了 `lib` 没重建时这里先红）。
 *  2. **行为**：拿 `lib/client.js` 里**真的** `traceOnce` 函数体与**真的** `ROUTINE_TRACE_SLOTS`
 *     字面量拼起来跑，spy 四个 console 通道收行。⇒ 同一理由连打两次只许出现一行
 *     （理由闸），且那一行必须落在 warn 上。这里不是复述判据，是执行产物字节。
 *  3. **文案 ↔ 通道一致**：`FAILURE_NOTE_TEXT` 里任何提到「控制台 / console」的行，
 *     ① 必须点名是**浏览器**控制台（不许含糊），② 它对应的留痕槽必须在默认级别下可见。
 *     对应关系从源码里现推（`noteSuggestionFailure(reason)` 同段的 `traceOnce('<slot>'`），
 *     不硬编码，免得改了发射点而闸还在替旧通道说话。
 *  4. **注入自证**：上面三条的判据函数都吃纯数据，这里拿变异体喂同一套判据——
 *     把槽挪进常态集合 / 把文案改回含糊的「控制台」 / 让 `lib` 与 `src` 的集合分叉——
 *     每支变异都**必须**让判据变红。判据对变异无反应 = 闸没牙，直接算失败。
 *
 * ## 收尾（本仓已两次栽在没牙的闸上）
 *
 * 以 `console.log(汇总)` + `process.exit(failed === 0 ? 0 : 1)` 结束。`docs/gitea-workflow.md`
 * 里那两条事故的共同点就是「链上退出码 0、但那一条闸一行输出都没有」，所以这里
 * 无论红绿都**一定**打印收尾行。
 *
 * 运行：`node scripts/abandon-visibility-smoke.mjs`
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { initialSlotEmitGate, OPS_TRACE_PREFIX, stepReasonGate, stepSlotEmit } from '../src/client/inline-arm-policy.ts';
import './lib/smoke-guard.mjs';

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url));
const CLIENT_SRC = here('../src/client/index.ts');
const CLIENT_LIB = here('../lib/client.js');
const NOTE_SRC = here('../src/client/failure-note.tsx');

/** 本单要钉的三个槽：用户按了键、插件主动放弃写入，或读到了宿主推来的失败摘要。 */
const ABANDON_SLOTS = ['tab-abandon', 'word-abandon', 'suggestion-failed'];

/** 提到这两词的文案就是在给用户指路，于是必须说清是哪一条通道。 */
const CHANNEL_HINT_RE = /(控制台|console)/i;
const BROWSER_QUALIFIER_ZH = /浏览器控制台/;
const BROWSER_QUALIFIER_EN = /browser[^\n]{0,12}console/i;

// ─────────────────────────────────────────────────────────────────────────────
// 解析层：只从字节里读事实，读不到就返回 null 让判据报错（绝不默认"通过"）
// ─────────────────────────────────────────────────────────────────────────────

/** 去掉行注释，避免注释里的槽名混进集合。 */
const stripLineComments = (text) => text.split('\n').map((l) => l.replace(/\/\/[^\n]*/g, '')).join('\n');

/**
 * 解析 `const ROUTINE_TRACE_SLOTS = new Set([...])` 的成员。
 * @returns {string[] | null} 成员列表；结构不认识 ⇒ null。
 */
function parseRoutineSet(text) {
  const decl = /const\s+ROUTINE_TRACE_SLOTS[^=]*=\s*(?:\/\*[^*]*\*\/\s*)?new\s+Set\(\[([\s\S]*?)\]\s*\)/.exec(stripLineComments(text));
  if (!decl) return null;
  return [...decl[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
}

/**
 * 解析 `traceOnce` 的通道选择那一行：哪个集合判定 ⇒ 走哪个 console 方法。
 * @returns {{routine:string, fault:string}|null}
 */
function parseTraceOnceChannels(text) {
  const m = /if\s*\(\s*ROUTINE_TRACE_SLOTS\.has\(\s*slot\s*\)\s*\)\s*(console\.\w+)\s*\([\s\S]{0,40}?\)\s*;\s*else\s+(console\.\w+)\s*\(/.exec(text);
  if (!m) return null;
  return { routine: m[1], fault: m[2] };
}

/** 解析出 `traceOnce` 的**函数体字节**（用于真的执行，而不是复述）。 */
function extractTraceOnceArrow(text) {
  const start = /const\s+traceOnce\s*=\s*(\([^)]*\)\s*=>)/.exec(text);
  if (!start) return null;
  const bodyStart = text.indexOf('{', start.index + start[0].length - 1);
  if (bodyStart < 0) return null;
  let depth = 0;
  for (let i = bodyStart; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return `(${start[1]} ${text.slice(bodyStart, i + 1)})`;
    }
  }
  return null;
}

/**
 * 解析 `FAILURE_NOTE_TEXT` 的每行文案（zh / en 成对）。
 *
 * ⚠️ 键可能是 `'max-tokens'`（带引号）也可能裸写 `other:`（不带引号），而且**漏解析
 * 一条就等于那条没人管**——所以这里返回 `expected`（块内声明的键数），由调用方断言
 * 两者相等：宁可解析器红，不许它悄悄少测。
 * @returns {{rows:Array<{reason:string,zh:string,en:string}>, unparsed:number}}
 */
function parseNoteRows(text) {
  const at = text.indexOf('FAILURE_NOTE_TEXT');
  if (at < 0) return { rows: [], unparsed: 0 };
  // 声明里 `Readonly<Record<string, { … }>>` 带着花括号，所以找的是第一个 `= {`，
  // 不是第一个 `{`。
  const eq = /=\s*\{/.exec(text.slice(at));
  if (!eq) return { rows: [], unparsed: 0 };
  const rest = text.slice(at + eq.index + eq[0].length);
  // 块到第一个「缩进 0 的 `};`」为止。
  const endIdx = rest.search(/\n\};/);
  if (endIdx < 0) return { rows: [], unparsed: 0 };
  const block = rest.slice(0, endIdx);
  // 按顶层键切段（2 空格缩进的 `key: {`），逐段取 zh / en。
  const keyRe = /^ {2}(['"]?[a-z][a-z-]*['"]?)\s*:\s*\{/gm;
  const marks = [...block.matchAll(keyRe)];
  const rows = [];
  let unparsed = 0;
  for (let i = 0; i < marks.length; i += 1) {
    const chunk = block.slice(marks[i].index, i + 1 < marks.length ? marks[i + 1].index : block.length);
    const reason = marks[i][1].replace(/['"]/g, '');
    const zh = /\bzh:\s*'((?:[^'\\]|\\.)*)'/.exec(chunk);
    const en = /\ben:\s*'((?:[^'\\]|\\.)*)'/.exec(chunk);
    if (!zh || !en) {
      unparsed += 1;
      continue;
    }
    rows.push({ reason, zh: zh[1], en: en[1] });
  }
  return { rows, unparsed: unparsed + (marks.length - rows.length - unparsed) };
}

/**
 * 从源码推「屏幕提示 ↔ 留痕槽」的对应关系：`noteSuggestionFailure(reason)` 同段里
 * 那个 `traceOnce('<slot>', reason`。推不出来 ⇒ null（判据据此报错，不静默放行）。
 */
function parseNoteSlot(text) {
  const idx = text.indexOf('noteSuggestionFailure(reason)');
  if (idx < 0) return null;
  const window = text.slice(Math.max(0, idx - 1600), idx + 400);
  const m = /traceOnce\(\s*['"]([^'"]+)['"]\s*,\s*reason\b/.exec(window);
  return m ? m[1] : null;
}

/** 某个槽在源码里是否真有发射点（防止闸在替一个已经删掉的槽说话）。 */
function slotHasEmitSite(text, slot) {
  return new RegExp(`traceOnce\\(\\s*['"]${slot.replace(/-/g, '-')}['"]`).test(text);
}

// ─────────────────────────────────────────────────────────────────────────────
// 判据层：纯函数，喂真数据与喂变异体走的是同一段代码
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 级别判据：每个槽实际落到哪个 console 通道。
 * @returns {{problems:string[], levels:Record<string,'visible'|'hidden'>}}
 */
function judgeLevels(routineMembers, channels, slots) {
  const problems = [];
  const levels = {};
  if (channels === null) {
    return { problems: ['traceOnce 的通道选择不再是 `ROUTINE_TRACE_SLOTS.has(slot) ? debug : warn` 这个形状，本闸的级别判据失效（需要按新形状改写判据，而不是放行）'], levels };
  }
  const set = new Set(routineMembers ?? []);
  if (routineMembers === null) problems.push('解析不到 ROUTINE_TRACE_SLOTS');
  for (const slot of slots) {
    const inRoutine = set.has(slot);
    const channel = inRoutine ? channels.routine : channels.fault;
    levels[slot] = channel === 'console.warn' || channel === 'console.error' || channel === 'console.info' || channel === 'console.log'
      ? 'visible' : 'hidden';
    if (levels[slot] !== 'visible') {
      problems.push(`槽 ${slot} 走 ${channel}（默认级别看不见）`);
    }
  }
  return { problems, levels };
}

/**
 * 文案 ↔ 通道一致判据。
 * @param rows - FAILURE_NOTE_TEXT 行
 * @param levelOf - (slot) => 'visible' | 'hidden'
 * @param noteSlot - 屏幕提示对应的那个槽
 */
function judgeCopy(rows, levelOf, noteSlot) {
  const problems = [];
  if (rows.length === 0) return ['解析不到 FAILURE_NOTE_TEXT 的任何一行'];
  if (noteSlot === null) return ['推不出屏幕提示对应的是哪个留痕槽（noteSuggestionFailure / traceOnce 的同段关系断了）'];
  for (const row of rows) {
    const mentions = CHANNEL_HINT_RE.test(row.zh) || CHANNEL_HINT_RE.test(row.en);
    if (!mentions) continue;
    if (!BROWSER_QUALIFIER_ZH.test(row.zh)) problems.push(`${row.reason} 的中文文案提到"控制台"却没点名是浏览器控制台：${row.zh}`);
    if (!BROWSER_QUALIFIER_EN.test(row.en)) problems.push(`${row.reason} 的英文文案提到 console 却没点名 browser：${row.en}`);
    if (levelOf(noteSlot) !== 'visible') {
      problems.push(`${row.reason} 让用户去翻留痕，而槽 ${noteSlot} 默认级别下查不到——指路是假的`);
    }
  }
  return problems;
}

/** `src` 与 `lib` 的常态集合必须一致（改了 src 忘了重建 lib 时先在这里红）。 */
function judgeArtifactAgreement(srcMembers, libMembers) {
  if (srcMembers === null) return ['src/client/index.ts 里解析不到 ROUTINE_TRACE_SLOTS'];
  if (libMembers === null) return ['lib/client.js 里解析不到 ROUTINE_TRACE_SLOTS（产物没重建？）'];
  const a = [...new Set(srcMembers)].sort().join(',');
  const b = [...new Set(libMembers)].sort().join(',');
  return a === b ? [] : [`src 与 lib 的 ROUTINE_TRACE_SLOTS 分叉：src=[${a}] lib=[${b}]`];
}

// ─────────────────────────────────────────────────────────────────────────────
// 行为层：执行 lib/client.js 里那一段真字节，spy console 收行
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 用产物里的真 `traceOnce` 函数体 + 真常态集合，造一个可调用版本。
 * 依赖（两把闸、前缀、`Date`）从**同源**注入：闸函数取自 `inline-arm-policy.ts`
 * （`traceOnce` 在产物里用的就是它们），集合与函数体取自 `lib/client.js` 的字节。
 */
function buildRealTraceOnce(libText, routineMembers) {
  const arrow = extractTraceOnceArrow(libText);
  if (arrow === null) throw new Error('解析不到 lib/client.js 里的 traceOnce 函数体');
  const sinks = { debug: [], log: [], info: [], warn: [], error: [] };
  const fakeConsole = {
    debug: (...a) => sinks.debug.push(a.map(String).join(' ')),
    log: (...a) => sinks.log.push(a.map(String).join(' ')),
    info: (...a) => sinks.info.push(a.map(String).join(' ')),
    warn: (...a) => sinks.warn.push(a.map(String).join(' ')),
    error: (...a) => sinks.error.push(a.map(String).join(' ')),
  };
  const traceGates = {};
  const traceSlotGates = {};
  const factory = new Function(
    'ROUTINE_TRACE_SLOTS', 'traceGates', 'traceSlotGates',
    'stepReasonGate', 'stepSlotEmit', 'initialSlotEmitGate', 'OPS_TRACE_PREFIX', 'console', 'Date',
    `return ${arrow};`,
  );
  const traceOnce = factory(
    new Set(routineMembers), traceGates, traceSlotGates,
    stepReasonGate, stepSlotEmit, initialSlotEmitGate, OPS_TRACE_PREFIX, fakeConsole, Date,
  );
  return { traceOnce, sinks };
}

const totalLines = (sinks) => Object.values(sinks).reduce((n, list) => n + list.length, 0);

// ─────────────────────────────────────────────────────────────────────────────
// 跑
// ─────────────────────────────────────────────────────────────────────────────

let failed = 0;
const results = [];
const check = (name, ok, detail) => {
  if (ok) {
    results.push(`  PASS  ${name}`);
  } else {
    failed += 1;
    results.push(`  FAIL  ${name}${detail ? `\n        ${detail}` : ''}`);
  }
};

const srcText = readFileSync(CLIENT_SRC, 'utf8');
const libText = readFileSync(CLIENT_LIB, 'utf8');
const noteText = readFileSync(NOTE_SRC, 'utf8');

const srcRoutine = parseRoutineSet(srcText);
const libRoutine = parseRoutineSet(libText);
const srcChannels = parseTraceOnceChannels(srcText);
const libChannels = parseTraceOnceChannels(libText);
const noteRowsParsed = parseNoteRows(noteText);
const noteRows = noteRowsParsed.rows;
const noteSlot = parseNoteSlot(srcText);

// ── 1. 级别：三个槽各自的实际通道 ────────────────────────────────────────────
console.log('—— 1. 留痕级别（ROUTINE_TRACE_SLOTS ⇒ debug / 其余 ⇒ warn）——');
const lvl = judgeLevels(srcRoutine, srcChannels, ABANDON_SLOTS);
check('判据本身可用（通道选择形状 + 集合都解析得到）',
  srcChannels !== null && srcRoutine !== null,
  `channels=${JSON.stringify(srcChannels)} routine=${JSON.stringify(srcRoutine)}`);
for (const slot of ABANDON_SLOTS) {
  const site = slotHasEmitSite(srcText, slot);
  check(`槽 ${slot} 默认可见（warn 级）且确有发射点`,
    lvl.levels[slot] === 'visible' && site,
    `通道=${site ? '有 traceOnce 调用' : '源码里没有该槽的发射点'} levels=${JSON.stringify(lvl.levels[slot])}`);
}
check('常态集合里没有混进放弃槽',
  (srcRoutine ?? []).filter((s) => ABANDON_SLOTS.includes(s)).length === 0,
  `交集=${JSON.stringify((srcRoutine ?? []).filter((s) => ABANDON_SLOTS.includes(s)))}`);
results.push(`  INFO  ROUTINE_TRACE_SLOTS(src)=${JSON.stringify(srcRoutine)} 通道=${JSON.stringify(srcChannels)}`);

// ── 2. 行为：执行产物字节 + spy console ──────────────────────────────────────
console.log('—— 2. 行为（跑 lib/client.js 里真的 traceOnce，spy console）——');
let behaviorLevels = {};
try {
  const { traceOnce, sinks } = buildRealTraceOnce(libText, libRoutine ?? []);
  let sampleLine = null;
  for (const slot of ABANDON_SLOTS) {
    for (const key of Object.keys(sinks)) sinks[key].length = 0;
    traceOnce(slot, 'smoke-reason', ' chars=1');
    const n = totalLines(sinks);
    check(`槽 ${slot} 第一次调用打到 warn（1 行、且只在 warn）`,
      n === 1 && sinks.warn.length === 1 && sinks.debug.length === 0,
      `总行数=${n} warn=${sinks.warn.length} debug=${sinks.debug.length} log=${sinks.log.length}`);
    behaviorLevels[slot] = sinks.warn.length === 1 ? 'visible' : 'hidden';
    if (sampleLine === null && sinks.warn.length === 1) sampleLine = sinks.warn[0];
    // 理由闸：同一理由**连续调用两次**，两次合起来只许出现一行
    // （"提到 warn 会不会刷屏"这件事的正面断言；不重置闸门，接着上一步的状态打）。
    for (const key of Object.keys(sinks)) sinks[key].length = 0;
    traceOnce(slot, 'smoke-reason', ' chars=1');
    traceOnce(slot, 'smoke-reason', ' chars=1');
    const dup = totalLines(sinks);
    check(`槽 ${slot} 同一理由连打两次只出一行（理由闸在场）`,
      dup === 0, `第二次+第三次各一调用，新增行数应为 0，实际=${dup}`);
  }
  // 反向对照：常态槽必须是 debug，否则第 1 节的"看不见"这个类别根本没被测到。
  const routineProbe = (srcRoutine ?? [])[0];
  if (routineProbe !== undefined) {
    const probe = buildRealTraceOnce(libText, libRoutine ?? []);
    probe.traceOnce(routineProbe, 'smoke-reason', '');
    check(`反向对照：常态槽 ${routineProbe} 确实走 debug（证明本闸分得清级别）`,
      probe.sinks.debug.length === 1 && probe.sinks.warn.length === 0,
      `debug=${probe.sinks.debug.length} warn=${probe.sinks.warn.length}`);
  }
  check('留痕行以 OPS_TRACE_PREFIX 开头（用户据此 grep 这一通道）',
    sampleLine !== null && sampleLine.startsWith(OPS_TRACE_PREFIX),
    `实际首行=${JSON.stringify(sampleLine)}`);
} catch (error) {
  check('行为段跑起来了', false, String((error && error.message) ?? error));
}

// ── 3. 文案 ↔ 通道一致 ───────────────────────────────────────────────────────
console.log('—— 3. 文案与通道一致（FAILURE_NOTE_TEXT）——');
const levelOf = (slot) => behaviorLevels[slot] ?? lvl.levels[slot] ?? 'visible';
check(`FAILURE_NOTE_TEXT 的每一行都被解析到（共 ${noteRows.length} 行）`,
  noteRows.length > 0 && noteRowsParsed.unparsed === 0,
  `漏解析 ${noteRowsParsed.unparsed} 行——漏一行就是那一行没人管`);
const copyProblems = judgeCopy(noteRows, levelOf, noteSlot);
check(`屏幕提示对应的留痕槽解析为 ${noteSlot ?? '(推不出)'}`, noteSlot !== null);
check('提到"控制台"的文案都点名了浏览器控制台，且对应留痕默认可见',
  copyProblems.length === 0, copyProblems.join('\n        '));
const pointingRows = noteRows.filter((r) => CHANNEL_HINT_RE.test(r.zh) || CHANNEL_HINT_RE.test(r.en));
results.push(`  INFO  提到留痕通道的文案行：${pointingRows.map((r) => r.reason).join(', ') || '(无)'}`);

// ── 4. 产物一致性 ────────────────────────────────────────────────────────────
console.log('—— 4. src 与 lib 一致 ——');
const agree = judgeArtifactAgreement(srcRoutine, libRoutine);
check('lib/client.js 的常态集合与 src 一致（产物已重建）', agree.length === 0, agree.join('\n        '));
check('lib 与 src 的通道选择形状一致',
  libChannels !== null && srcChannels !== null && libChannels.routine === srcChannels.routine && libChannels.fault === srcChannels.fault,
  `lib=${JSON.stringify(libChannels)} src=${JSON.stringify(srcChannels)}`);

// ── 5. 注入自证：判据对每一支变异都必须有反应 ───────────────────────────────
console.log('—— 5. 注入自证（变异必须让判据变红）——');
const mutations = [
  {
    name: '把 tab-abandon 挪进常态集合（提级→降级）',
    run: () => {
      const mutated = (srcRoutine ?? []).concat(['tab-abandon']);
      const j = judgeLevels(mutated, srcChannels, ABANDON_SLOTS);
      return judgeCopy(noteRows, (s) => (j.levels[s] ?? 'visible'), noteSlot).length + j.problems.length > 0;
    },
  },
  {
    name: '把 suggestion-failed 的通道改成只有 debug 可见（warn→debug）',
    run: () => {
      const flipped = { routine: 'console.debug', fault: 'console.debug' };
      const j = judgeLevels(srcRoutine, flipped, ABANDON_SLOTS);
      return judgeCopy(noteRows, (s) => (j.levels[s] ?? 'visible'), noteSlot).length + j.problems.length > 0;
    },
  },
  {
    name: '文案退回含糊的「详见控制台留痕」（不说哪个控制台）',
    run: () => {
      const vagueRows = noteRows.map((r) => ({ ...r, zh: r.zh.replace(/详见[^）]*留痕/, '详见控制台留痕').replace(/浏览器控制台/, '控制台'), en: r.en.replace(/browser console/i, 'console') }));
      return judgeCopy(vagueRows, levelOf, noteSlot).length > 0;
    },
  },
  {
    name: '新增一行只写「see console」的文案（判据必须逐行看，不是看过任一行就放行）',
    run: () => judgeCopy(noteRows.concat([{ reason: 'brand-new', zh: '没生成（详见控制台）', en: 'Failed (see console)' }]), levelOf, noteSlot).length > 0,
  },
  {
    name: 'lib 与 src 的常态集合分叉（改了 src 没重建产物）',
    run: () => judgeArtifactAgreement(srcRoutine, (libRoutine ?? []).filter((s) => s !== 'push-cell')).length > 0,
  },
  {
    name: '某行文案缺了 en 键（解析器必须报"漏解析"，而不是当那一行不存在）',
    run: () => {
      const broken = noteText.replace(/en: 'Can.t reach the model service - no suggestion'/, 'zzz: 1');
      const p = parseNoteRows(broken);
      return p.unparsed > 0;
    },
  },
  {
    name: 'traceOnce 的通道选择形状被改掉（判据必须报"判据失效"而不是放行）',
    run: () => judgeLevels(srcRoutine, null, ABANDON_SLOTS).problems.length > 0,
  },
];
for (const mutation of mutations) {
  let caught = false;
  try { caught = mutation.run() === true; } catch { caught = false; }
  check(`变异被抓住：${mutation.name}`, caught);
}

// ── 收尾：一定有输出，一定带退出码 ───────────────────────────────────────────
console.log(results.join('\n'));
console.log(`\nabandon-visibility: ${failed === 0 ? 'PASS' : 'FAIL'}（失败 ${failed} 条 / 共 ${results.filter((r) => /PASS|FAIL/.test(r)).length} 条断言）`);
process.exit(failed === 0 ? 0 : 1);
