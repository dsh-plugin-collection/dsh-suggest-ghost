#!/usr/bin/env node
/**
 * 停顿续写的**现场闸**冒烟（Gitea #214 R2）：页面不可见 / 输入框不是当前活动的那个，
 * 计时器到点也**不许**发出 `complete`。
 *
 * ## 今天的事实（本闸要改的就是它）
 *
 * `grep -rn "hasFocus|visibilitychange|document.hidden|visibilityState" src/` → **0 命中**。
 * 客户端唯一的自动续写出口是 `src/client/index.ts` 里 `scheduleInlineTrigger` 的 `setTimeout`
 * 回调（`op:'complete'` 在 client 侧只此一处），它到期只复核**草稿够不够长**，不复核现场。
 * 一次成功的续写实测 19–28 秒、带最多 12000 字上下文 ⇒ 用户早就切走了，这一发照样打出去。
 *
 * ## 业界形态（照抄，不自创）
 *
 * `github/copilot.vim` 与 `Exafunction/windsurf.vim` 都是**在计时器到点、真要发之前**再读一次
 * 现场：`if a:bufnr !=# bufnr('') || mode() !=# 'i' | return`。时点是「要发」而不是「armed」——
 * armed 之后用户切走、计时器到点，这一发同样必须被拦（P2 钉的正是这一刻）。
 * VS Code 同族判据是 `triggerKind === Automatic` 才去抖 ⇒ **显式触发豁免**（P6 钉住）。
 *
 * ## 四段判据
 *
 *  1. **§0 接线闸（纯文本，改实现之前必红）**：闸必须接在 `setTimeout` 回调里、写在
 *     `op:'complete'` **之前**；`src` 与 `lib` 两份字节都要有，且不许只存在于注释里。
 *     这一节不依赖新导出——红的时候打的是「判据没接线」，不是模块加载失败
 *     （`docs/gitea-workflow.md` §6：证据要能读，退出码非 0 不算证据）。
 *  2. **§1 纯判据**：`decideInlineSend` 真值表（可见+活动=**正控**必须放行）、
 *     `defaultPageVisible` / `defaultComposerActive` 的「读不到 ⇒ 放行」保守默认、
 *     `decideInlineArm` 在不可见时给 `cancel` + 同名理由。
 *  3. **§2 产物行为**：把 `lib/client.js` 里**真的** `scheduleInlineTrigger` /
 *     `inlineFireAllowed` / `requestRegen` 三段字节，**加上做决定的整条链**：
 *     `decide` / `changedDimension` / `firedMatch` / `initialInlineArmState` /
 *     `settleInlineTimer` / `decideInlineArm` / `decideInlineSend` / `isComposerElement` /
 *     `defaultPageVisible` / `defaultComposerActive` / `inlineSceneNow`——全部按顶层语句从产物
 *     文本抠出来求值，注入的只剩环境替身（假 document、假时钟、`writeOps` 记账）。
 *     **抠不到就红，不许退回 `src` 的 import**：上一版正是把 `decideInlineSend` 从 `src` 注进来的，
 *     于是把发布物里那句 `if (scene.pageVisible === false)` 短路成 `if (false)` 后 30 条全绿——
 *     那句「跑产物真字节」是假的（lead 实测打回，本闸的变异 C 从此专门钉这一条）。
 *      - P1 正控：可见+活动 ⇒ `complete` 真的发出去了（没有这条，「没发」不能当证据）
 *      - P2 armed 之后切走：到期**不发**，且留痕带 `reason=page-hidden`
 *      - P3 输入框不活动：不发，留痕带 `reason=composer-inactive`
 *      - P4 armed 那一刻就不可见：连计时器都不建
 *      - P5 拦下之后切回来：同一份草稿仍可重新计时并发出（不许把草稿永久锁死）
 *      - P6 显式触发（换一条 `Alt+G`）在不可见时**仍然发**
 *  4. **§3 注入自证**：变异全部打在**产物文本**上（与人工改 `lib/client.js` 同一条路）——
 *     短路 `scene.pageVisible === false`（C）/ 短路 `scene.composerActive === false`（C2）/
 *     去掉显式豁免那一句（D）/ 摘掉留痕再放回产物（E）/ 把 `defaultPageVisible` 写死成
 *     `return true`（G）/ 把闸摘空（A）/ 把闸挪到发出之后（B）/ src↔lib 分叉（F）。
 *     每支都**必须**让对应判据变红；判据对变异无反应 = 闸没牙 = 记 FAIL。
 *     本仓已四次栽在这里：#39 摘空、#178 漏链、#214 A 拿计数当级别证据、本单初版短路发布物却全绿。
 *  5. **§0-b 分支一一对应**：`decideInlineSend` 的三条分支（explicit 放行 / page-hidden /
 *     composer-inactive）必须在 `src/client/inline-arm-policy.ts` 与 `lib/client.js` 两边
 *     **逐条同序**存在，单边有、另一边没有 ⇒ 红（防的是"改了 src 忘了重建"与"只在一边加宽"）。
 *
 * ## 收尾与三态
 *
 * 无论红绿都以 `console.log(汇总) + process.exit(failed === 0 ? 0 : 1)` 结束。
 * 产物缺失或比源码旧 ⇒ §2 记 **NOT-COVERED**（打清缺哪个前置），不冒充通过。
 *
 * 运行：`node scripts/inline-fire-gate-smoke.mjs`
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('../src/client/index.ts', import.meta.url));
const POLICY_SRC = fileURLToPath(new URL('../src/client/inline-arm-policy.ts', import.meta.url));
const LIB = fileURLToPath(new URL('../lib/client.js', import.meta.url));
const srcText = readFileSync(SRC, 'utf8');
const libText = existsSync(LIB) ? readFileSync(LIB, 'utf8') : null;

let failed = 0;
let passed = 0;
const summary = [];
/** run() 必须认 Promise：不 await 的 async 用例红也会打 ✓（`llm-form-guard-smoke` 实测过的坑）。 */
async function run(name, fn) {
  try {
    await fn();
    passed += 1;
    summary.push(`  ✓ ${name}`);
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    const line = String(error?.message ?? error).split('\n')[0];
    summary.push(`  ✗ ${name}\n      ${line}`);
    console.error(`  ✗ ${name}\n      ${line}`);
  }
}

/** 去注释：判据只认代码——注释里写一句 `inlineFireAllowed` 不算接了线。 */
const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*$/gm, '');

/**
 * 从 `from` 起扫到**本条语句的末尾**：括号/花括号/方括号深度归 0 后遇到的第一个 `;`
 * （或函数声明收尾的那个 `}`）。跳字符串、模板与注释——esbuild 产物里保留了中文注释，
 * 注释里的括号必须不计。
 */
function scanStatementEnd(text, from) {
  let depth = 0;
  let quote = null;
  for (let i = from; i < text.length; i += 1) {
    const ch = text[i];
    if (quote !== null) {
      if (ch === quote && text[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') { i = text.indexOf('\n', i); if (i < 0) return -1; continue; }
    if (ch === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i); if (e < 0) return -1; i = e + 1; continue; }
    if (ch === '"' || ch === '\'' || ch === '`') { quote = ch; continue; }
    if (ch === '(' || ch === '{' || ch === '[') depth += 1;
    else if (ch === ')' || ch === '}' || ch === ']') {
      if (depth === 0) return -1;   // 深度本来就该 ≥1：从 `= (` 起扫，回到 0 之前不该见到闭合符
      depth -= 1;
      if (depth === 0) {
        let j = i + 1;
        while (j < text.length && /\s/.test(text[j])) j += 1;
        // 只有紧跟 `;` 才算语句结束。`var x = () => ({…})` 里第一个 `)` 后面是 `=`，
        // 那时返回会把语句截断成 `var x = ()` —— 产物文本变异就是这么炸的。
        if (text[j] === ';') return j;
        if (text[j] === undefined) return i;
      }
    } else if (ch === ';' && depth === 0) return i;
  }
  return -1;
}

/**
 * 抠出一条**完整的顶层语句**（原样，含 `var` / `function` 关键字与结尾分号）。
 * 支持 `var NAME = (a, b) => …;`（块体与表达式体都行）与 `function NAME(a, b) {…}`。
 * 抠不到 ⇒ null。§2 用它把**决定函数本体**从产物里搬出来执行，所以 null 必须让调用方红，
 * 不许退回去用 `src` 的 import——那正是上一版被打回的原因（"跑真字节"其实只跑了接线）。
 */
function extractDecl(text, name) {
  const varRe = new RegExp(`(?:^|\\n)\\s*(?:export\\s+)?(?:var|let|const)\\s+${name}\\s*=`, '');
  const vm = varRe.exec(text);
  if (vm !== null) {
    const valueStart = vm.index + vm[0].length;
    const end = scanStatementEnd(text, text.indexOf('=', valueStart - 1) + 1);
    if (end > 0) return text.slice(vm.index + (text[vm.index] === '\n' ? 1 : 0), end + 1).replace(/^\s*(export\s+)?/, '');
  }
  const fnRe = new RegExp(`(?:^|\\n)\\s*(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*\\(`);
  const fm = fnRe.exec(text);
  if (fm !== null) {
    const parenStart = text.indexOf('(', fm.index + fm[0].length - 1);
    const parenEnd = matchBrace(text, parenStart, '(', ')');
    const braceStart = text.indexOf('{', parenEnd + 1);
    if (parenEnd > 0 && braceStart > 0) {
      const end = matchBrace(text, braceStart, '{', '}');
      if (end > 0) return text.slice(fm.index + (text[fm.index] === '\n' ? 1 : 0), end + 1).replace(/^\s*(export\s+)?/, '');
    }
  }
  return null;
}

/** 从 `i` 处的 `(` / `{` 走到配对的那个闭合符（跳字符串、模板与注释）。 */
function matchBrace(text, from, open, close) {
  let depth = 0;
  let quote = null;
  for (let i = from; i < text.length; i += 1) {
    const ch = text[i];
    if (quote !== null) {
      if (ch === quote && text[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') { i = text.indexOf('\n', i); if (i < 0) return -1; continue; }
    if (ch === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i); if (e < 0) return -1; i = e + 1; continue; }
    if (ch === '"' || ch === '\'' || ch === '`') { quote = ch; continue; }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * 抠出一个箭头函数的**完整文本**：`{ params, body, arrow }`（`arrow` 可直接 `eval` 成函数）。
 * TS 侧允许参数表与 `=>` 之间有返回类型标注（`: void =>`）。锚点找不到 ⇒ null，调用方必须为此而红。
 */
function extractArrow(text, name) {
  const decl = new RegExp(`\\bconst\\s+${name}\\s*=\\s*\\(`).exec(text);
  if (!decl) return null;
  const parenStart = text.indexOf('(', decl.index);
  const parenEnd = matchBrace(text, parenStart, '(', ')');
  if (parenEnd < 0) return null;
  const after = text.slice(parenEnd + 1);
  const arrowAt = after.indexOf('=>');
  if (arrowAt < 0) return null;
  const braceStart = parenEnd + 1 + after.indexOf('{', arrowAt);
  const braceEnd = matchBrace(text, braceStart, '{', '}');
  if (braceStart < 0 || braceEnd < 0) return null;
  const params = text.slice(parenStart, parenEnd + 1);
  const body = text.slice(braceStart, braceEnd + 1);
  return { params, body, arrow: `${params} => ${body}` };
}

/** 自动发请求那段回调（`inlineTriggerTimer = setTimeout(` 之后到本函数收尾）。 */
function fireCallback(text) {
  const at = text.indexOf('inlineTriggerTimer = setTimeout(');
  if (at < 0) return null;
  return text.slice(at, at + 4000);
}

/** 回调片段内的顺序判定。 */
function judgeCallbackOrder(cb) {
  const gateAt = cb.search(/\binlineFireAllowed\s*\(/);
  const opAt = cb.indexOf('complete');
  if (opAt < 0) return 'RED:anchor';
  if (gateAt < 0) return 'RED:missing-gate';
  return gateAt < opAt ? 'GREEN' : 'RED:order';
}

/** 接线判据：闸在回调里、且在 `complete` 之前 ⇒ GREEN。 */
function judgeOrder(text) {
  const code = stripComments(text);
  const cb = fireCallback(code);
  return cb === null ? 'RED:anchor' : judgeCallbackOrder(cb);
}

/** 剪掉 `if (!inlineFireAllowed(...)) { ... }` 这一段，返回 [去掉后的文本, 那一段]。 */
function cutGateBlock(text, from) {
  const ifIdx = text.indexOf('if (!inlineFireAllowed(', from);
  if (ifIdx < 0) return null;
  const braceAt = text.indexOf('{', text.indexOf(')', ifIdx));
  const end = matchBrace(text, braceAt, '{', '}');
  if (braceAt < 0 || end < 0) return null;
  return [text.slice(0, ifIdx) + text.slice(end + 1), text.slice(ifIdx, end + 1)];
}

// ═══════════════════════════════════════════════════════════════════════════
// 0. 接线闸（纯文本；改实现之前必红）
// ═══════════════════════════════════════════════════════════════════════════
console.log('\n—— §0 接线闸：现场闸必须接在「到期要发」那一刻、写在 complete 之前 ——');

for (const [label, text] of [['src/client/index.ts', srcText], ['lib/client.js', libText]]) {
  if (text === null) {
    await run(`${label}：产物在场`, () => assert.fail(`缺 lib/client.js（先 ./node_modules/.bin/tsc -p tsconfig.json && node build.mjs）`));
    continue;
  }
  const code = stripComments(text);

  await run(`${label}：到期回调里有现场闸，且写在 op:'complete' 之前`, () => {
    const verdict = judgeOrder(text);
    assert.equal(verdict, 'GREEN',
      verdict === 'RED:missing-gate'
        ? '到期回调里没有 inlineFireAllowed ⇒ 页面不可见 / 输入框不活动时照样打 complete（#214 R2 未落地）'
        : verdict === 'RED:order' ? '现场闸写在发出 complete 之后 ⇒ 拦不住任何一发'
          : '锚点失效：抠不到 inlineTriggerTimer = setTimeout( 回调');
  });

  await run(`${label}：现场读的是此刻的 DOM（visibilityState + activeElement），不是 armed 时的缓存`, () => {
    // 读数分两处：index.ts 的 `inlineSceneNow` 现调 DOM，纯模块给「读不到 ⇒ 放行」的缺省。
    // 两处的存在各自都要在，缺任何一边都等于这条判据没有数据源。
    const sched = extractArrow(code, 'scheduleInlineTrigger');
    assert.ok(sched !== null, '锚点失效：抠不到 scheduleInlineTrigger');
    assert.match(sched.body, /\binlineSceneNow\s*\(\s*\)/,
      '调度侧没有现调 inlineSceneNow() ⇒ 现场要么是缓存的、要么根本没读');
    const gate = extractArrow(code, 'inlineFireAllowed');
    assert.ok(gate !== null, '锚点失效：抠不到 inlineFireAllowed');
    assert.match(gate.body, /\binlineSceneNow\s*\(\s*\)/,
      '现场闸不吃现调读数 ⇒ 拦的是 armed 时那一次的旧值（copilot.vim 反对的正是这个）');
    assert.match(gate.body, /\bdecideInlineSend\s*\(/, '现场闸没走纯模块判据 ⇒ 判据被抄成了第二份');
    const policyCode = stripComments(readFileSync(POLICY_SRC, 'utf8'));
    assert.match(policyCode, /\bvisibilityState\b/, '纯模块里没有 visibilityState 读数 ⇒ 可见性判据没有数据源');
    assert.match(policyCode, /\bactiveElement\b/, '纯模块里没有 activeElement 读数 ⇒ 活动性判据没有数据源');
  });

  await run(`${label}：armed 观察值里带现场两格（省掉一张注定发不出的计时器）`, () => {
    const sched = extractArrow(code, 'scheduleInlineTrigger');
    assert.ok(sched !== null, '锚点失效：抠不到 scheduleInlineTrigger');
    const head = sched.body.slice(0, sched.body.indexOf('setTimeout(') > 0 ? sched.body.indexOf('setTimeout(') : sched.body.length);
    assert.match(head, /pageVisible/, 'armed 观察值缺 pageVisible');
    assert.match(head, /composerActive/, 'armed 观察值缺 composerActive');
  });

  await run(`${label}：显式触发（换一条）走同一条闸、但带豁免位`, () => {
    const regen = extractArrow(code, 'requestRegen');
    assert.ok(regen !== null, '锚点失效：抠不到 requestRegen');
    const m = /inlineFireAllowed\s*\(\s*(true|!0|false|!1)/.exec(regen.body);
    assert.ok(m !== null, 'requestRegen 没过现场闸 ⇒ 「豁免」只是句注释，日后加闸会顺手把显式触发一起拦掉');
    assert.ok(m[1] === 'true' || m[1] === '!0', `requestRegen 的豁免位是 ${m[1]}：显式触发必须恒放行`);
  });
}

await run('§0-b 分支对应：src 的 decideInlineSend 与 lib 的必须一一对应（三条判据谁单边存在都红）', () => {
  if (libText === null) assert.fail('缺 lib/client.js');
  const branchSet = (text, fnName) => {
    const decl = extractDecl(text, fnName);
    assert.ok(decl !== null, `${fnName} 抠不出来（src↔lib 分支对照需要两边都能抠到）`);
    // 抠到却一条都不匹配 ⇒ 判据形状变了，对照不能静默通过
    assert.ok(/if\s*\(\s*scene\./.test(decl), `${fnName} 抠到了却没有 scene.* 分支 ⇒ 对照判据要跟着改`);
    const body = stripComments(decl);
    const out = [];
    const re = /if\s*\(\s*scene\.([A-Za-z]+)\s*===\s*(true|false)\s*\)\s*return\s*\{\s*send:\s*(true|false),\s*reason:\s*["']([\w-]+)["']/g;
    for (const m of body.matchAll(re)) out.push(`${m[1]}==${m[2]}->send:${m[3]}:${m[4]}`);
    return out;
  };
  const expected = [
    'explicit==true->send:true:send',
    'pageVisible==false->send:false:page-hidden',
    'composerActive==false->send:false:composer-inactive',
  ];
  const fromSrc = branchSet(readFileSync(POLICY_SRC, 'utf8'), 'decideInlineSend');
  const fromLib = branchSet(libText, 'decideInlineSend');
  assert.deepEqual(fromSrc, expected, 'src 侧判据分支与工单口径不一致');
  assert.deepEqual(fromLib, expected, `lib 侧判据分支与 src 分叉（产物没重建？或单边加了分支）\n        src=[${fromSrc}]\n        lib=[${fromLib}]`);
  // armed 侧那一路也必须真的调它（否则 lib 有判据也没人用）
  const armDecl = extractDecl(libText, 'decideInlineArm') ?? '';
  assert.match(armDecl, /decideInlineSend\(\{\s*pageVisible:/, 'lib 的 decideInlineArm 没把现场两格交给判据');
  const armSrc = extractDecl(readFileSync(POLICY_SRC, 'utf8'), 'decideInlineArm') ?? '';
  assert.ok(armSrc !== '', `src 侧 decideInlineArm 没抠到（extractDecl 对 export const + 类型标注失效）`);
  assert.match(armSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''), /decideInlineSend\(/,
    `src 的 decideInlineArm 没调现场判据；抠到的开头：${JSON.stringify(armSrc.slice(0, 80))}`);
});

// ═══════════════════════════════════════════════════════════════════════════
// 1. 纯判据
// ═══════════════════════════════════════════════════════════════════════════
console.log('\n—— §1 纯判据：decideInlineSend / 默认读数 / armed ——');

let policy = null;
let policyError = null;
try {
  policy = await import(POLICY_SRC);
} catch (error) {
  policyError = String(error?.message ?? error);
}
const has = (...names) => policy !== null && names.every((n) => typeof policy[n] === 'function');

await run('判据进纯模块：decideInlineSend / defaultPageVisible / defaultComposerActive 都在场', () => {
  if (policyError !== null) assert.fail(`inline-arm-policy.ts 加载失败：${policyError}`);
  assert.ok(has('decideInlineSend', 'defaultPageVisible', 'defaultComposerActive'),
    '判据没进纯模块（缺导出）⇒ 这条闸无法被 node 直接测，等价于没写');
});

const V = { pageVisible: true, composerActive: true };
const H = { pageVisible: false, composerActive: true };
const I = { pageVisible: true, composerActive: false };

if (has('decideInlineSend', 'defaultPageVisible', 'defaultComposerActive')) {
  const { decideInlineSend, defaultPageVisible, defaultComposerActive } = policy;

  await run('正控：可见 + 输入框活动 ⇒ 放行（{send:true, reason:"send"}）', () => {
    assert.deepEqual(decideInlineSend(V), { send: true, reason: 'send' });
  });
  await run('不可见 ⇒ 不发，reason=page-hidden', () => {
    assert.deepEqual(decideInlineSend(H), { send: false, reason: 'page-hidden' });
  });
  await run('输入框不活动 ⇒ 不发，reason=composer-inactive', () => {
    assert.deepEqual(decideInlineSend(I), { send: false, reason: 'composer-inactive' });
  });
  await run('两条同时成立时归因给 page-hidden（留痕只能有一个读法）', () => {
    assert.equal(decideInlineSend({ pageVisible: false, composerActive: false }).reason, 'page-hidden');
  });
  await run('显式触发豁免：不可见 + 不活动，explicit ⇒ 仍然放行', () => {
    assert.deepEqual(decideInlineSend({ ...H, ...I, explicit: true }), { send: true, reason: 'send' });
  });
  await run('defaultPageVisible：读不到 visibilityState ⇒ 视为可见（别误伤）', () => {
    assert.equal(defaultPageVisible(undefined), true);
    assert.equal(defaultPageVisible(null), true);
    assert.equal(defaultPageVisible({}), true);
    assert.equal(defaultPageVisible({ visibilityState: 'visible' }), true);
    assert.equal(defaultPageVisible({ visibilityState: 'hidden' }), false);
    assert.equal(defaultPageVisible({ visibilityState: 'prerender' }), false, '非 visible 一律不算可见');
  });
  await run('defaultComposerActive：activeElement 那一格读不到 ⇒ 视为活动；null/body ⇒ 不活动', () => {
    const isComposer = (el) => el === 'composer';
    assert.equal(defaultComposerActive(undefined, isComposer), true);
    assert.equal(defaultComposerActive(null, isComposer), true);
    assert.equal(defaultComposerActive({}, isComposer), true, 'activeElement 缺失 ⇒ 视为活动（别误伤）');
    assert.equal(defaultComposerActive({ activeElement: 'composer' }, isComposer), true);
    assert.equal(defaultComposerActive({ activeElement: 'body' }, isComposer), false);
    assert.equal(defaultComposerActive({ activeElement: null }, isComposer), false);
    assert.equal(defaultComposerActive({ activeElement: 'composer' }), true, '不给识别函数 ⇒ 视为活动');
    // 刻意**不**读 hasFocus：窗口被别的应用抢走焦点时 activeElement 仍是输入框，
    // 页面照样在用户眼前。这条边界写死在这里，免得哪天被顺手加宽成第三条判据。
    assert.equal(defaultComposerActive({ activeElement: 'composer', hasFocus: () => false }, isComposer), true);
  });
  if (has('decideInlineArm', 'initialInlineArmState')) {
    await run('armed 侧同名理由：不可见 / 不活动 ⇒ cancel，且现场齐全时照旧 arm（正控）', () => {
      const base = {
        now: 0, draft: 'npm run build', sessionId: 's1', ghostKind: null,
        enabled: true, minChars: 4, delayMs: 800, composing: false,
      };
      const hidden = policy.decideInlineArm(policy.initialInlineArmState(), { ...base, ...H });
      assert.equal(hidden.decision.action, 'cancel', `不可见时不该起表，实际 ${hidden.decision.action}`);
      assert.equal(hidden.decision.reason, 'page-hidden');
      const idle = policy.decideInlineArm(policy.initialInlineArmState(), { ...base, ...I });
      assert.equal(idle.decision.reason, 'composer-inactive');
      const ok = policy.decideInlineArm(policy.initialInlineArmState(), { ...base, ...V });
      assert.equal(ok.decision.action, 'arm', '可见 + 活动时不许被这条闸挡住');
    });
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 2. 产物行为：跑 lib/client.js 里的真字节
// ═══════════════════════════════════════════════════════════════════════════
console.log('\n—— §2 产物行为：lib/client.js 真字节的到期复核 ——');

function bundleFresh() {
  if (libText === null) return { ok: false, why: `缺前置：${LIB} 不存在（先 tsc -p tsconfig.json && node build.mjs）` };
  const libM = statSync(LIB).mtimeMs;
  const stale = [SRC, POLICY_SRC].filter((f) => existsSync(f) && statSync(f).mtimeMs > libM);
  if (stale.length > 0) {
    return { ok: false, why: `lib/client.js 比 ${stale.map((s) => s.split('/').pop()).join(', ')} 旧 ⇒ 测的是旧字节码（重建后再跑）` };
  }
  return { ok: true, why: '' };
}

/**
 * 在产物文本上搭一个最小作用域：**决定链全部来自 `lib/client.js` 的字节**。
 *
 * 上一版被打回就是因为这里只搬了接线（`scheduleInlineTrigger` / `inlineFireAllowed`），
 * 而真正做决定的 `decideInlineSend` 是从 `src` import 进来的——于是把产物里那句
 * `if (scene.pageVisible === false)` 短路掉，闸照样全绿。现在：
 *  - `decide` / `changedDimension` / `firedMatch` / `initialInlineArmState` /
 *    `settleInlineTimer` / `decideInlineArm` / `decideInlineSend`
 *  - `isComposerElement` / `defaultPageVisible` / `defaultComposerActive` / `inlineSceneNow`
 * 全部按顶层语句从产物里原样抠出来求值；**抠不到就返回 error**（调用方必须红，
 *  且绝不许退回 `policy.*`）。只有环境替身（宿主写面、假 document、假时钟）是注入的。
 *
 * `dom` 是可变的假 document：armed 之后改它，就复现了「起表时可见、到期时已切走」。
 */
const DECISION_DECLS = ['decide', 'changedDimension', 'firedMatch', 'initialInlineArmState', 'settleInlineTimer', 'decideInlineArm', 'decideInlineSend'];
const SCENE_DECLS = ['isComposerElement', 'defaultPageVisible', 'defaultComposerActive', 'inlineSceneNow'];

function buildScope(text, dom, opts = {}) {
  const sched = extractArrow(text, 'scheduleInlineTrigger');
  if (sched === null) return { error: '锚点失效：抠不到 scheduleInlineTrigger' };
  const gate = extractArrow(text, 'inlineFireAllowed');
  const regen = extractArrow(text, 'requestRegen');
  const partial = gate === null || regen === null;

  const decls = [];
  for (const name of DECISION_DECLS) {
    const decl = extractDecl(text, name);
    if (decl === null) return { error: `锚点失效：产物里抠不到决定函数 ${name}（本半边不许退回 src 的 import）` };
    decls.push(decl);
  }
  // 现场读数：只要产物里有现场闸，就必须一并搬出读 DOM 那一串（旧字节里没有 ⇒ 不要求）
  if (gate !== null) {
    for (const name of SCENE_DECLS) {
      const decl = extractDecl(text, name);
      if (decl === null) return { error: `锚点失效：产物里有 inlineFireAllowed 却抠不到 ${name} ⇒ 读数与判据分家了` };
      decls.push(decl);
    }
  }
  // 变异走**产物文本本身**（把 lib 里那一句删/改），不是往作用域里塞一个假函数——
  // 这样 §3 的自证与 lead 手工改 lib/client.js 走的是同一条路。
  const before = decls.join('\n');
  if (opts.mutateDecision) {
    for (let i = 0; i < decls.length; i += 1) decls[i] = opts.mutateDecision(decls[i]);
    if (decls.join('\n') === before && opts.requireMutation !== false) {
      return { error: '注入的变异没改变任何产物文本（锚点与产物不符 ⇒ 自证是空的）' };
    }
  }

  const gateText = gate === null
    ? '() => true'
    : gate.arrow;
  const regenText = regen === null
    ? '() => { void writeOps(JSON.stringify({ rev: 1, ops: [{ op: "regen" }] }), "regen"); }'
    : regen.arrow;
  const needsScene = gate !== null;

  const writes = [];
  const traces = [];
  const pending = [];
  const timers = [];
  let clock = 1000;
  let nextHandle = 1;

  const buildBody = `
    const { writeOps, lightLocalPending, traceOnce, traceClear,
            currentSessionIdOf, sessions, hashText32, document, Element, HTMLElement } = deps;
    const setTimeout = deps.fakeSetTimeout;
    const clearTimeout = deps.fakeClearTimeout;
    const Date = deps.FakeDate;
    let bound = deps.bound;
    let settings = deps.settings;
    ${decls.join('\n    ')}
    // 上面那批声明必须先落地：esbuild 把模块里的 const 导出编成了 var 变量，
    // 不像 function 那样提升——早先把它写在下面，armState 初始化当场就炸。
    let composing = false;
    let documentRevisionSeen = 7;
    let regenRev = 0;
    let armState = initialInlineArmState();
    let inlineTriggerTimer = null;
    const clearInlineTimer = () => {
      if (inlineTriggerTimer !== null) { clearTimeout(inlineTriggerTimer); inlineTriggerTimer = null; }
    };
    const scheduleInlineTrigger = ${sched.arrow};
    const inlineFireAllowed = ${gateText};
    const requestRegen = ${regenText};
    return {
      scheduleInlineTrigger, inlineFireAllowed, requestRegen,
      ${needsScene ? 'inlineSceneNow,\n      ' : ''}get armState() { return armState; },
      get hasTimer() { return inlineTriggerTimer !== null; },
    };
  `;
  let factory;
  try {
    factory = new Function('deps', buildBody);
  } catch (error) {
    const at = String(error?.message ?? '').match(/position (\d+)/);
    const around = at ? buildBody.slice(Math.max(0, Number(at[1]) - 220), Number(at[1]) + 120) : buildBody.slice(0, 400);
    return { error: `生成的作用域语法错：${String(error?.message ?? error).slice(0, 120)}\n----\n${around}` };
  }
  let api;
  try {
    api = factory({
      bound: { input: { state: { getSnapshot: () => ({ draft: dom.draft }) } } },
      settings: { inlineEnabled: true, inlineMinChars: 4, inlineDelayMs: 800 },
      document: dom,
      Element: dom.ElementClass,
      HTMLElement: dom.ElementClass,
      writeOps: (payload, kind) => { writes.push({ payload, kind }); return Promise.resolve(true); },
      lightLocalPending: (sessionId, draft) => { pending.push([sessionId, draft.length]); },
      traceOnce: (slot, reason, fields) => { traces.push(`${slot}: reason=${reason}${fields ?? ''}`); },
      traceClear: () => {},
      currentSessionIdOf: () => 's1',
      sessions: { list: { getSnapshot: () => ({ byId: {} }) } },
      hashText32: () => 12345,
      fakeSetTimeout: (fn, ms) => { const h = nextHandle++; timers.push({ h, at: clock + Math.max(0, Number(ms) || 0), fn }); return h; },
      fakeClearTimeout: (h) => { const i = timers.findIndex((t) => t.h === h); if (i >= 0) timers.splice(i, 1); },
      FakeDate: { now: () => clock },
    });
  } catch (error) {
    return { error: `作用域装配失败：${String(error?.message ?? error).slice(0, 200)}` };
  }

  const advance = (ms) => {
    const target = clock + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (next === undefined || next.at > target) break;
      timers.shift();
      clock = next.at;
      next.fn();
    }
    clock = target;
  };

  return { api, writes, traces, pending, advance, partial };
}

/**
 * 一个假 document：够 `inlineSceneNow` 走完它自己的两条读数。
 * ⚠️ 注意被喂进作用域的是**产物的** `inlineSceneNow` / `defaultPageVisible` /
 * `defaultComposerActive` / `isComposerElement` 四段字节，这里只提供 DOM 那一侧的形状。
 */
function makeDom(initial) {
  class FakeEl {
    constructor(tag, opts = {}) {
      this.tagName = tag;
      this.isContentEditable = opts.editable === true;
      this._scroller = opts.inComposer === true ? {} : null;
    }
    closest(sel) { return sel === '[data-input-scroll]' ? this._scroller : null; }
    matches(sel) { return sel === 'textarea' && this.tagName === 'TEXTAREA'; }
  }
  const composer = new FakeEl('DIV', { editable: true, inComposer: true });
  const body = new FakeEl('BODY');
  return {
    ElementClass: FakeEl,
    composer,
    body,
    draft: 'npm run build',
    visibilityState: initial.pageVisible === false ? 'hidden' : 'visible',
    activeElement: initial.composerActive === false ? body : composer,
    set(scene) {
      this.visibilityState = scene.pageVisible === false ? 'hidden' : 'visible';
      this.activeElement = scene.composerActive === false ? this.body : this.composer;
      return this;
    },
  };
}

/** 一个场景：armed 时现场 = at，到期时现场 = now（改的是**假 document**，不是判据）。 */
function scenario(at, now, opts) {
  const dom = makeDom(at);
  const scope = buildScope(libText, dom, opts);
  if (scope.error !== undefined) return scope;
  scope.api.scheduleInlineTrigger('s1', null);
  const armed = scope.api.hasTimer;
  dom.set(now);
  scope.advance(900);
  const complete = scope.writes.filter((w) => w.kind === 'complete');
  return { ...scope, armed, complete, dom };
}

const fresh = bundleFresh();
if (!fresh.ok) {
  console.log(`  ⚪ [NOT-COVERED] §2 行为半边跳过：${fresh.why}`);
  summary.push(`  ⚪ §2 NOT-COVERED：${fresh.why}`);
} else {
  // §2 **不依赖** `src` 的 import：决定链全部从产物文本抠出来。
  // 早先这里有一条 `policy === null ⇒ NOT-COVERED` 的退路，那正是漏洞本身——
  // 纯模块加载不出来的时候，"跑产物"这半边会被静默跳过而 §1 只是变红。
  if (policy === null) {
    console.log('  ℹ️ §1 的 src 模块没加载起来（上一条已红）；§2 照跑，因为它只吃 lib 的字节');
  }
  await run('锚点可用：三段真函数都抠得出来、作用域装得起来', () => {
    const r = scenario(V, V);
    assert.equal(r.error, undefined, r.error ?? '');
  });

  await run('P1 ★ 正控：armed 可见 → 到期仍可见 ⇒ complete 真的发出去了', () => {
    const r = scenario(V, V);
    assert.equal(r.error, undefined, r.error ?? '');
    assert.equal(r.armed, true, '可见 + 活动时压根没建计时器 ⇒ 量具是坏的，后面的「不发」不算证据');
    assert.equal(r.complete.length, 1, `应发出 1 次 complete，实际 ${r.complete.length}（写出：${JSON.stringify(r.writes.map((w) => w.kind))}）`);
    assert.ok(r.pending.length === 1, '发出时没点亮在途指示 ⇒ 顺带回归');
  });

  await run('P2 ★ armed 之后用户切走：到期不发 complete，且留痕带 reason=page-hidden', () => {
    const r = scenario(V, H);
    assert.equal(r.error, undefined, r.error ?? '');
    assert.equal(r.armed, true, 'armed 时可见 ⇒ 本该建表；不建表就测不到「到期复核」这一刻');
    assert.equal(r.complete.length, 0, `页面不可见时发出了 complete：${JSON.stringify(r.complete.map((w) => w.payload.slice(0, 70)))}`);
    assert.ok(r.traces.some((l) => l.includes('page-hidden')), `被拦却没留痕（#39 的摘空形状）：${JSON.stringify(r.traces.slice(0, 3))}`);
  });

  await run('P3 输入框不是当前活动的那个：到期不发，留痕 reason=composer-inactive', () => {
    const r = scenario(V, I);
    assert.equal(r.armed, true);
    assert.equal(r.complete.length, 0, 'composer 失焦时发出了 complete');
    assert.ok(r.traces.some((l) => l.includes('composer-inactive')), `没留痕：${JSON.stringify(r.traces.slice(0, 3))}`);
  });

  await run('P4 armed 那一刻就不可见 ⇒ 连计时器都不建（省一次注定发不出的到期）', () => {
    const r = scenario(H, H);
    assert.equal(r.armed, false, '不可见时仍建了计时器 ⇒ armed 观察值里那两格没接线');
    assert.equal(r.complete.length, 0);
  });

  await run('P5 拦下之后切回来：同一份草稿仍可重新计时并发出（不许把草稿锁死）', () => {
    const dom = makeDom(V);
    const scope = buildScope(libText, dom);
    assert.equal(scope.error, undefined, scope.error ?? '');
    scope.api.scheduleInlineTrigger('s1', null);
    dom.set(H);
    scope.advance(900);
    assert.equal(scope.writes.filter((w) => w.kind === 'complete').length, 0, '第一次就该被拦');
    assert.equal(scope.api.armState.firedDraft, null, '拦下却记了去重键 ⇒ 这一份草稿再也问不出来了');
    dom.set(V);
    scope.api.scheduleInlineTrigger('s1', null);
    scope.advance(900);
    assert.equal(scope.writes.filter((w) => w.kind === 'complete').length, 1,
      '切回页面后同一份草稿再也发不出续写 ⇒ 这条闸把用户的停顿永久锁死了');
  });

  await run('P6 ★ 显式触发（换一条）在不可见时仍然发', () => {
    const dom = makeDom(V);
    const scope = buildScope(libText, dom);
    assert.equal(scope.error, undefined, scope.error ?? '');
    dom.set(H);
    scope.api.requestRegen({ kind: 'llm', text: '帮我把构建产物重新部署一下', frame: 1 }, { draft: 'x' });
    const regens = scope.writes.filter((w) => w.kind === 'regen');
    assert.equal(regens.length, 1, `不可见时把显式「换一条」也拦了（写出：${JSON.stringify(scope.writes.map((w) => w.kind))}）`);
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// 3. 注入自证
// ═══════════════════════════════════════════════════════════════════════════
console.log('\n—— §3 注入自证：闸对变异必须有反应 ——');

await run('变异 A：把现场闸摘空 ⇒ §0 接线判据必须红', () => {
  assert.equal(judgeOrder(srcText), 'GREEN', '基线本身就不绿 ⇒ 下面这支自证是空话');
  const mutant = srcText.replace(/inlineFireAllowed\(/g, 'voidAllowed(');
  assert.equal(judgeOrder(mutant), 'RED:missing-gate', '摘空了闸，接线判据却还绿 ⇒ 没牙');
});

await run('变异 B：把现场闸整段挪到发出之后 ⇒ 顺序判据必须红', () => {
  const code = stripComments(srcText);
  const cb = fireCallback(code);
  assert.ok(cb !== null, '锚点失效：抠不到到期回调');
  assert.equal(judgeCallbackOrder(cb), 'GREEN', '基线回调本身顺序就不对，下面这支是空话');
  const cut = cutGateBlock(cb, 0);
  assert.ok(cut !== null, '锚点失效：抠不到 `if (!inlineFireAllowed(...)) { ... }` 那一段');
  const [without, block] = cut;
  // 挪到发出之后（追加在回调末尾即可，关键是它落在 `complete` 之后）
  const mutant = `${without}\n${block}\n`;
  assert.equal(judgeCallbackOrder(mutant), 'RED:order',
    '把闸挪到 complete 之后仍判绿 ⇒ 它没在管顺序');
});

const gateForMutations = extractArrow(stripComments(libText), 'inlineFireAllowed');
if (gateForMutations === null) {
  console.log('  ⚪ [NOT-COVERED] 变异 C/D/E：这份产物里没有 inlineFireAllowed（修复前的字节）'
    + ' ⇒ 变异判据无从注入，不计入绿（基线红由 §2 的 P2/P3/P4 给）');
} else {
  // 变异一律改**产物文本**——与 lead 手工改 lib/client.js 走同一条路。
  // 上一版这里注入的是一个从 src 拿来的 JS 函数，于是"跑真字节"其实只跑了接线：
  // 把 lib 里那句判据短路掉，30 条全绿。这个形状现在被 C 自己钉住。
  const shortCircuit = (line) => ({
    mutateDecision: (decl) => (decl.includes(line) ? decl.replace(line, `if (false) return { send: false, reason: "x" };`) : decl),
  });
  const PAGE_LINE = 'if (scene.pageVisible === false) return { send: false, reason: "page-hidden" };';
  const EXPLICIT_LINE = 'if (scene.explicit === true) return { send: true, reason: "send" };';
  const ACTIVE_LINE = 'if (scene.composerActive === false) return { send: false, reason: "composer-inactive" };';
  const declInLib = extractDecl(libText, 'decideInlineSend') ?? '';
  assert.ok(declInLib !== '', '产物里抠不到 decideInlineSend 的声明');

  await run('变异 C ★：把 lib 里 `scene.pageVisible === false` 短路成 `if (false)` ⇒ P2 必须红', () => {
    assert.ok(declInLib.includes(PAGE_LINE), `产物文本里没有那句判据（锚点漂了）：${declInLib}`);
    const r = scenario(V, H, shortCircuit(PAGE_LINE));
    assert.equal(r.error, undefined, r.error ?? '');
    assert.equal(r.complete.length, 1,
      '短路了产物里的可见性判据，complete 却没发出去 ⇒ P2 拦下它的是别的东西（上一版的病）');
    assert.equal(r.traces.filter((l) => l.includes('page-hidden')).length, 0,
      '判据被短路却还留痕 page-hidden ⇒ 留痕不是这条判据打的');
  });

  await run('变异 C2：把 composer 那条短路 ⇒ P3 必须红', () => {
    const r = scenario(V, I, shortCircuit(ACTIVE_LINE));
    assert.equal(r.error, undefined, r.error ?? '');
    assert.equal(r.complete.length, 1, '短路 composer 判据后 complete 仍不发 ⇒ P3 测的不是它');
  });

  await run('变异 D：去掉 lib 里的显式豁免那一句 ⇒ P6 必须红', () => {
    const dom = makeDom(V);
    const scope = buildScope(libText, dom, shortCircuit(EXPLICIT_LINE));
    assert.equal(scope.error, undefined, scope.error ?? '');
    dom.set(H);
    scope.api.requestRegen({ kind: 'llm', text: '帮我把构建产物重新部署一下', frame: 1 }, { draft: 'x' });
    assert.equal(scope.writes.filter((w) => w.kind === 'regen').length, 0,
      '去掉豁免那一句后 P6 却仍然发 ⇒ P6 是空断言');
  });

  await run('变异 E：把留痕摘空（放回产物文本）⇒ 拦还在但一行不出', () => {
    const gate = gateForMutations;
    const traceRe = /traceOnce\(\s*["\']inline-fire-blocked["\']\s*,\s*([A-Za-z_$.]+)/;
    const m = traceRe.exec(gate.body);
    assert.ok(m !== null, `现场闸没以 inline-fire-blocked + verdict.reason 留痕：${gate.body.slice(0, 200)}`);
    const silencedArrow = gate.arrow.replace(/traceOnce\(\s*["\']inline-fire-blocked["\'][^;]*;/, '');
    assert.notEqual(silencedArrow, gate.arrow, '注入的摘空没生效（锚点与产物不符）');
    const silencedLib = libText.replace(gate.arrow, silencedArrow);
    assert.equal(/traceOnce\(\s*["\']inline-fire-blocked["\']/.test(silencedLib), false, '还有别处写着这个发射点');
    const dom = makeDom(V);
    const mutant = buildScope(silencedLib, dom);
    assert.equal(mutant.error, undefined, `摘空留痕的产物跑不起来：${mutant.error}`);
    mutant.api.scheduleInlineTrigger('s1', null);
    dom.set(H);
    mutant.advance(900);
    assert.equal(mutant.writes.filter((w) => w.kind === 'complete').length, 0,
      '摘空 traceOnce 顺手把判据也弄坏了 ⇒ 两支不独立，P2 的留痕断言不算证据');
    assert.equal(mutant.traces.length, 0, '摘空后仍收得到留痕 ⇒ 那行是夹具自己造的');
  });

  await run('变异 G：读数侧短路（lib 里 defaultPageVisible 直接 return true）⇒ P2/P4 必须红', () => {
    const dom = makeDom(V);
    const scope = buildScope(libText, dom, {
      mutateDecision: (decl) => (decl.startsWith('function defaultPageVisible(source)')
        ? 'function defaultPageVisible(source) {\n  return true;\n}'
        : decl),
    });
    assert.equal(scope.error, undefined, scope.error ?? '');
    dom.set(H);
    scope.api.scheduleInlineTrigger('s1', null);
    scope.advance(900);
    assert.equal(scope.writes.filter((w) => w.kind === 'complete').length, 1,
      '把可见性读数写死成"永远可见"后仍不发 ⇒ P2/P4 依赖的不是这条读数');
  });
}

await run('变异 F：src 与 lib 的接线分叉 ⇒ 文本判据能分开两者', () => {
  assert.ok(libText !== null, 'lib 不在场');
  assert.equal(judgeOrder(srcText), 'GREEN', 'src 侧没接线');
  assert.equal(judgeOrder(libText), 'GREEN', 'lib 侧没接线（产物没重建？）');
  assert.notEqual(judgeOrder(libText.replace(/inlineFireAllowed/g, 'inlineFireGone')), 'GREEN',
    '文本判据对改名无反应 ⇒ 它匹配的是别的东西');
});

// ═══════════════════════════════════════════════════════════════════════════
console.log(`\n合计：✅ ${passed} / ❌ ${failed}${fresh.ok ? '' : ' / §2 NOT-COVERED'}`);
if (failed > 0) console.error('❌ inline-fire-gate-smoke: 有判据未通过（Gitea #214 R2）');
else console.log('✅ inline-fire-gate-smoke: 现场闸已接线、判据有牙、显式触发豁免在场（Gitea #214 R2）');
process.exit(failed === 0 ? 0 : 1);
