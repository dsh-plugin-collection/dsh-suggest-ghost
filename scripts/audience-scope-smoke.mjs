#!/usr/bin/env node
/**
 * 「无人在场的会话不该调模型」这道闸的判据（Gitea #227）。
 *
 * ## 它钉的两件事
 *
 * ① `src/audience-scope.ts` 的**判定语义**（纯函数，逐格断言）：
 *    - 目录排除的解析规则（空行 / `#` 注释 / 尾部斜杠）；
 *    - **目录边界**匹配（`/app` 不许命中 `/app2`）——裸 `startsWith` 是这个功能最容易
 *      长成的错形态，用户看到的是「我只排除了 app，app2 也不出建议了」；
 *    - 子代理先于目录被归因（顺序换了留痕就在说谎）；
 *    - 留痕里**没有路径正文**，规则号对外 1 起。
 *
 * ② **五处登记点 + 三条接线**（集合比对，理由同 `keybinding-registration-smoke.mjs`：
 *    每一处单独看都合法，只有集合比对能发现漏登记）。漏登记的后果是那个老形状
 *    「设置页显示 A、实际生效 B」。
 *
 * ## 本脚本的读法
 * 前半段可以离线跑（纯函数）；后半段读源码，只比**集合与接线**，不比行为——
 * 行为由 `completion-pipeline-smoke` 与真宿主侧留痕负责（见文件末尾的验证分工）。
 *
 * 用法：node --experimental-strip-types scripts/audience-scope-smoke.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  audienceTraceFields,
  cwdMatchesRule,
  decideAudience,
  matchExcludeRule,
  parseExcludeRules,
} from '../src/audience-scope.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');

let failed = 0;
const run = (name, fn) => {
  try {
    fn();
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  ✗ ${name}\n      ${String(error.message).split('\n').slice(0, 6).join('\n      ')}`);
  }
};

/** 真机上那个例子（只读实测：`~/.dsh/sessions/--home-wujue-workspace-apbot-broadcast--` 的 header.cwd）。 */
const BROADCAST = '/home/wujue/workspace/apbot-broadcast';

// ── ① 解析规则 ───────────────────────────────────────────────────────────────
run('空输入 = 零条规则（空 = 不排除任何人，不是「排除一切」）', () => {
  for (const raw of ['', '   ', '\n\n', undefined, null, 0, {}]) {
    assert.deepEqual(parseExcludeRules(raw), [], `输入 ${JSON.stringify(raw)} 不该产出规则`);
  }
});

run('一行一条：空白剥掉、空行丢掉', () => {
  assert.deepEqual(parseExcludeRules(`  ${BROADCAST}  \n\n`), [BROADCAST]);
  assert.deepEqual(parseExcludeRules(`a\nb\n`), ['a', 'b']);
});

run('CRLF 与 LF 同构（用户在 Windows 上编辑配置不该产生一条带 \\r 的死规则）', () => {
  assert.deepEqual(parseExcludeRules(`a\r\nb`), ['a', 'b']);
});

run('`#` 开头的行是注释（多行配置总要能记一句这是干什么的）', () => {
  assert.deepEqual(parseExcludeRules(`# 自动化项目\n${BROADCAST}`), [BROADCAST]);
  // 行内 `#` 不是注释：路径里真有 `#` 时不该被截断。
  assert.deepEqual(parseExcludeRules('a#b'), ['a#b']);
});

run('尾部斜杠剥掉（`x/` 与 `x` 必须同一条规则，否则前缀匹配下行为分叉）', () => {
  assert.deepEqual(parseExcludeRules(`${BROADCAST}/`), [BROADCAST]);
  assert.deepEqual(parseExcludeRules(`${BROADCAST}///`), [BROADCAST]);
  // 只剥尾部；绝对路径的**首**斜杠必须还在。
  assert.equal(parseExcludeRules(`/${BROADCAST}/`.slice(1))[0], BROADCAST);
});

run('只写一行 `/` 不构成「排除一切」', () => {
  assert.deepEqual(parseExcludeRules('/'), []);
});

// ── ② 目录边界匹配（本功能最容易长错的地方）────────────────────────────────────
run('同目录命中；子目录命中', () => {
  assert.equal(cwdMatchesRule(BROADCAST, BROADCAST), true, '规则等于 cwd 时必须命中');
  assert.equal(cwdMatchesRule(`${BROADCAST}/sub`, BROADCAST), true, '子目录必须命中');
  assert.equal(cwdMatchesRule(`${BROADCAST}/a/b`, BROADCAST), true);
});

run('兄弟目录**不许**命中（裸 startsWith 的错形态：排除 app 顺带排除 app2）', () => {
  assert.equal(cwdMatchesRule(`${BROADCAST}2`, BROADCAST), false, 'app2 不是 app 的子目录');
  assert.equal(cwdMatchesRule(`${BROADCAST}-backup`, BROADCAST), false);
  assert.equal(cwdMatchesRule('/home/wujue/workspace/apbot', BROADCAST), false);
});

run('父目录不命中子目录规则', () => {
  assert.equal(cwdMatchesRule(BROADCAST, `${BROADCAST}/sub`), false);
});

run('规则本身带尾斜杠也照样按目录边界判（解析与匹配两处都归一，双保险）', () => {
  assert.equal(cwdMatchesRule(`${BROADCAST}/sub`, `${BROADCAST}/`), true);
  assert.equal(cwdMatchesRule(`${BROADCAST}2`, `${BROADCAST}/`), false);
});

run('大小写不归一（Linux 上 /A 与 /a 是两个目录）', () => {
  assert.equal(cwdMatchesRule('/home/me/App', '/home/me/app'), false);
});

// ── ③ 命中查询 ────────────────────────────────────────────────────────────────
run('多规则取**第一条**命中（留痕里的序号要能被用户对照到自己的配置）', () => {
  const rules = parseExcludeRules(`/home/wujue\n${BROADCAST}\n/home`);
  assert.equal(matchExcludeRule(BROADCAST, rules), 0, '顺序敏感：先写的先命中');
  assert.equal(matchExcludeRule('/home/wujue/other', rules), 0);
  assert.equal(matchExcludeRule('/srv/x', rules), -1);
  assert.equal(matchExcludeRule(undefined, rules), -1, 'cwd 缺席 = 判不了目录');
  assert.equal(matchExcludeRule('', rules), -1);
});

// ── ④ 判定顺序 ────────────────────────────────────────────────────────────────
run('子代理会话无条件跳过（没有开关，也不是目录规则的事）', () => {
  const verdict = decideAudience({ origin: 'subagent', cwd: BROADCAST, rules: [] });
  assert.equal(verdict.action, 'skip');
  assert.equal(verdict.reason, 'subagent');
});

run('**顺序**：既在排除目录里、又是子代理 ⇒ 归因到 subagent', () => {
  // 这一条是顺序判据本身：反过来先判目录，用户会照着日志去改配置，改完发现还是不出东西。
  const verdict = decideAudience({
    origin: 'subagent',
    cwd: BROADCAST,
    rules: parseExcludeRules(BROADCAST),
  });
  assert.equal(verdict.reason, 'subagent', '子代理必须优先归因');
});

run('普通会话命中排除目录 ⇒ skip 且带规则序号', () => {
  const verdict = decideAudience({ origin: undefined, cwd: BROADCAST, rules: parseExcludeRules(BROADCAST) });
  assert.equal(verdict.action, 'skip');
  assert.equal(verdict.reason, 'cwd-excluded');
  assert.equal(verdict.ruleIndex, 0);
});

run('普通会话、目录不在表里 ⇒ 放行（默认行为逐字节不变）', () => {
  assert.deepEqual(decideAudience({ origin: undefined, cwd: '/srv/x', rules: [] }), {
    action: 'proceed', reason: 'audience-open',
  });
  assert.deepEqual(decideAudience({ origin: 'subagent-other', cwd: '/srv/x', rules: [] }).action, 'proceed',
    '只有 `subagent` 这个值算子代理，别的 origin 不许被误判');
});

run('cwd 缺席时不因目录被跳过（判不了就不跳，宁可多花一次也不静默失效）', () => {
  const verdict = decideAudience({ origin: undefined, cwd: undefined, rules: parseExcludeRules(BROADCAST) });
  assert.equal(verdict.action, 'proceed');
});

// ── ⑤ 留痕口径 ────────────────────────────────────────────────────────────────
run('留痕里**没有路径正文**（日志落盘，不放本机路径）', () => {
  const fields = audienceTraceFields(decideAudience({ origin: undefined, cwd: BROADCAST, rules: parseExcludeRules(BROADCAST) }));
  assert.ok(!fields.includes('apbot'), `留痕泄露了路径片段：${fields}`);
  assert.ok(!fields.includes('/home'), `留痕泄露了路径片段：${fields}`);
  assert.match(fields, /audience=cwd-excluded/);
});

run('规则号对外 1 起（用户在编辑器里数的是第几行）', () => {
  const rules = parseExcludeRules(`/srv\n${BROADCAST}`);
  const verdict = decideAudience({ origin: undefined, cwd: BROADCAST, rules });
  assert.equal(verdict.ruleIndex, 1);
  assert.match(audienceTraceFields(verdict), /rule=2/, '内部 1（0 起）必须报成 rule=2');
});

run('三条结论的留痕字段互不相同（否则节流桶会把它们压成一条）', () => {
  const sub = audienceTraceFields(decideAudience({ origin: 'subagent', cwd: BROADCAST, rules: [] }));
  const cwd = audienceTraceFields(decideAudience({ origin: undefined, cwd: BROADCAST, rules: parseExcludeRules(BROADCAST) }));
  const open = audienceTraceFields(decideAudience({ origin: undefined, cwd: BROADCAST, rules: [] }));
  assert.notEqual(sub, cwd);
  assert.equal(open, '', '放行不该追加任何字段（否则每条正常生成都被打上标记）');
});

// ── ⑥ 五处登记点 + 三条接线（读源码，集合比对）─────────────────────────────────
const FIELD = 'llmExcludeCwd';

run(`① schema（src/index.ts 的 EditableFields）：${FIELD} 是字符串、默认空串、标 volatile`, () => {
  const host = read('src/index.ts');
  const re = new RegExp(`${FIELD}\\s*:\\s*z\\.string\\(\\)[^,\\n]*\\.default\\(''\\)[^\\n]*\\.volatile\\(\\)`);
  assert.match(host, re, `schema 里找不到 ${FIELD} 的「字符串 + 默认空串 + volatile」声明`);
});

run(`② generate.ts 两处 readVolatile 都登记了 ${FIELD}`, () => {
  const src = read('src/generate.ts');
  const hits = [...src.matchAll(new RegExp(`readVolatile\\([^)]*${FIELD}[^)]*\\)`, 'g'))];
  assert.equal(hits.length, 2, `readVolatile 应有两处（flattenConfig + resolveConfig），实得 ${hits.length}`);
  for (const hit of hits) {
    assert.match(hit[0], /,\s*''\)/, '默认值必须是空串（与 schema 的 .default(\'\') 逐字同值）');
  }
});

run(`③ live-settings.ts 的 SETTING_SPECS 登记了 ${FIELD}（且允许空串）`, () => {
  const src = read('src/live-settings.ts');
  assert.match(src,
    new RegExp(`${FIELD}\\s*:\\s*STR\\(true\\)`),
    `SETTING_SPECS 里 ${FIELD} 必须是 STR(true)：空串合法，用 STR(false) 会让「清空回不排除」写不进去`);
});

run(`④ 设置卡片 GHOST_FIELDS 有 ${FIELD}（多行文本形态）`, () => {
  const card = read('src/client/settings-card.tsx');
  const start = card.indexOf('export const GHOST_FIELDS');
  const region = card.slice(start, start + 40000);
  assert.match(region, new RegExp(`key:\\s*'${FIELD}'`), `卡片里没有 ${FIELD}`);
  // 目录列表是「一行一条」⇒ 必须是 textarea，不是单行 input。
  const block = region.slice(region.indexOf(`key: '${FIELD}'`), region.indexOf(`key: '${FIELD}'`) + 2000);
  assert.match(block, /kind:\s*'textarea'/, '一行一条的列表用 `<input>` 装不下（也看不出自己写了多少行）');
  assert.match(block, /section:\s*'llm'/, '它管的是 LLM 路径，必须放在 LLM 分区');
  assert.match(block, /writable:\s*true/);
});

run(`④b 目录字段有自己的超限话术，**不复用**提示词那句（真宿主实测过的缺陷）`, () => {
  const card = read('src/client/settings-card.tsx');
  const region = card.slice(card.indexOf(`key: '${FIELD}'`), card.indexOf(`key: '${FIELD}'`) + 3000);
  // 缺陷形态：目录框超限时弹出「提示词最长 6000 字」——一个与字段无关的约束 + 说错对象。
  // ⚠️ 这条断言钉的是一个**真崩过的形态**：`tooLong: (max, cur) => t.excludeCwdTooLong(max, cur)`
  // 会把 `t` 捕获进一个**模块级常量**（`GHOST_FIELDS` 在模块求值时就构造，那时 `t` 不存在），
  // 真宿主报 `ReferenceError: t is not defined`，整个 `plugins.bundle.config` 槽崩溃
  // （插件详情页一片空白）。⇒ 字段只能声明**类别**，文案在渲染时按 lang 现取。
  assert.match(region, /tooLong:\s*'excludeCwd'/,
    '超限话术要以「类别」声明（tooLong: \'excludeCwd\'）；写成闭包会在模块求值时引用不存在的 `t` 并崩掉整张卡片');
  assert.ok(!/tooLong:|\bst\.excludeCwdTooLong/.test(region.replace(/tooLong:\s*'excludeCwd'/, ''))
    || !/tooLong:[^,]*=>/.test(region),
    '`tooLong` 不能写成箭头函数（那会捕获组件作用域的 `t`）');
  assert.match(region, /maxChars:\s*EXCLUDE_CWD_MAX_CHARS/,
    '目录字段的上限必须是共享常量，不能是字面量（字面量会与 schema 分叉）');
});

run(`④c 上限同源：schema 的 .max() 与卡片引的是**同一个**常量`, () => {
  const host = read('src/index.ts');
  assert.match(host, new RegExp(`^\\s*${FIELD}: z\\.string\\(\\)\\.max\\(EXCLUDE_CWD_MAX_CHARS\\)`, 'm'),
    'schema 没设上限，或用了另一个数字 ⇒ 「界面放过、内核静默拒绝」那个老形状');
  const scope = read('src/audience-scope.ts');
  assert.match(scope, /export const EXCLUDE_CWD_MAX_CHARS = 10_000;/,
    '常量的唯一定义不在 audience-scope.ts（卡片与 schema 都要从那里引）');
  // 不许在客户端本地再写一份数字：抄来的上限守不住真正的门。
  const card = read('src/client/settings-card.tsx');
  assert.ok(!/const EXCLUDE_CWD_MAX_CHARS =/.test(card), '客户端又写了一份本地常量（两份数字迟早分叉）');
});

run(`④d 两条提示词字段的上限与话术逐字未变（本次改动不许动它们）`, () => {
  const card = read('src/client/settings-card.tsx');
  const region = card.slice(card.indexOf("key: 'suggestionPrompt'"), card.indexOf("key: 'completionPrompt'") + 3000);
  // 两条提示词都显式声明 `PROMPT_MAX_CHARS`，且**没有**自己的 tooLong ⇒ 走缺省的
  // `promptTooLong`，界面文字与改动前逐字相同。
  const hits = [...region.matchAll(/maxChars: PROMPT_MAX_CHARS/g)];
  assert.equal(hits.length, 2, `两条提示词字段都要显式声明 PROMPT_MAX_CHARS，实得 ${hits.length}`);
  assert.ok(!/tooLong:/ .test(region), '提示词字段不该有自定义 tooLong（文案要保持不变）');
});

run('④e 目录框是 2 行、且不再被提示词的 min-height 撑回 5 行高（用户反馈的形态）', () => {
  const card = read('src/client/settings-card.tsx');
  const region = card.slice(card.indexOf(`key: '${FIELD}'`), card.indexOf(`key: '${FIELD}'`) + 2000);
  assert.match(region, /rows:\s*2/, '目录框必须声明 rows:2（5 行是提示词的缺省，会画出一大块空白）');
  // 光有 rows 不够：`.sgc-textarea` 的 min-height:120px 会把它撑回去。
  const styles = read('src/client/styles.ts');
  assert.ok(styles.includes('.sgc-dirField .sgc-textarea{min-height:0}'),
    '样式没覆盖 min-height:120px ⇒ rows:2 会被抬回 5 行高（真宿主实测过这个组合）');
});

run('④f 「加入当前项目」按钮在两条链上都接得到 cwd（宿主 → 载荷 → 卡片）', () => {
  const host = read('src/index.ts');
  // ① 宿主把 header.cwd 放进载荷。取 `session.header.cwd` 是唯一合法来源
  //    （docs/scaffold-input-face.md §1 的七代次同轴台账）。
  assert.match(host, /sessionCwd:\s*sessionId === null/, '宿主没把会话目录放进载荷');
  assert.match(host, /\.header\.cwd/, 'cwd 必须取自 session.header.cwd');
  // ② 载荷出口要带上它，否则上面那一行白写（`buildPushPayload` 是唯一出口）。
  assert.ok(/p\.sessionCwd !== undefined/.test(host),
    '载荷出口没带 sessionCwd ⇒ 卡片永远拿不到');
  // ③ 指纹不许包含它：它是配置面辅助信息，进指纹会把建议格判脏。
  // 只切 `pushSigOf` 这一个函数体：上一版切到 `fingerprintOfPush`，把中间的
  // `buildPushPayload` 一并包了进来 ⇒ 那里**应该**有 sessionCwd，断言反而必红。
  // 按「函数声明 → 它自己的 `};`」取，别用下一个不相干的名字当右边界。
  const sigStart = host.indexOf('const pushSigOf =');
  const sigEnd = host.indexOf('\n  };', sigStart);
  assert.ok(sigStart >= 0 && sigEnd > sigStart, 'pushSigOf 的边界定位失败');
  const sig = host.slice(sigStart, sigEnd);
  assert.ok(!sig.includes('sessionCwd'), 'sessionCwd 进了指纹 ⇒ 任何目录变化都会重写建议格');
  // ④ 客户端解析成三态（缺省保留 / null 隐按钮 / 字符串记下）。
  const client = read('src/client/index.ts');
  // 从**热格**解析（`_push` 里没有这个键）：`locate` 时建议格内容没变，放进建议格
  // 会因指纹不变而写不出去（e2e 的 E/E2 两条就是这么钉的）。
  assert.match(client, /sessionCwd: hotSource === null/, '客户端没从热格解析 sessionCwd 的三态');
  // ⑤ 两个入口（详情页 / 设置对话框）都要传，否则一个入口有按钮、另一个没有。
  const cwds = [...client.matchAll(/currentSessionCwd: \(\) =>/g)];
  assert.equal(cwds.length, 2, `两个卡片入口都要传 currentSessionCwd，实得 ${cwds.length} 处`);
});

run('④h 目录字段自己那一支排在 `kind === textarea` **之前**（否则永远轮不到）', () => {
  const card = read('src/client/settings-card.tsx');
  // 目录字段的 kind 也是 'textarea'，所以它那一支**必须**先判。实测形态：
  // 排在后面时按钮与 2 行高都不出现，而 `rows:2` 照样生效 ⇒ 看着像样式没生效，
  // 实际是分支根本没走（盒子实例上真踩过一次）。
  const dirAt = card.indexOf(`f.key === '${FIELD}' && currentSessionCwd !== undefined`);
  const taAt = card.indexOf("f.kind === 'textarea' ? (");
  assert.ok(dirAt >= 0, '目录专用分支不存在（按钮那一整支丢了）');
  assert.ok(taAt >= 0, '找不到普通 textarea 分支');
  assert.ok(dirAt < taAt,
    `目录分支必须排在普通 textarea 分支之前（现在 ${dirAt} > ${taAt}）`);
});

run('④g 没有 cwd 时不画按钮（画一个点了没反应的比没有更糟）', () => {
  const card = read('src/client/settings-card.tsx');
  // 判据是「按钮所在那一支要求 currentSessionCwd 存在」，且按钮自身在 cwd===null 时
  // 直接 return null。两条一起才成立：少了前者，卡片会在没有 cwd 的宿主上渲染空壳。
  assert.match(card, /f\.key === 'llmExcludeCwd' \&\& currentSessionCwd !== undefined/,
    '目录分支没要求 currentSessionCwd 存在 ⇒ 老宿主上会渲染一个没有按钮的空壳');
  assert.ok(card.includes('if (cwd === null) return null'),
    'cwd 为 null 时没有早退 ⇒ 会画出点了没反应的按钮');
});

run(`⑤ 两份 README 都写了 ${FIELD}`, () => {
  for (const file of ['README.md', 'README.en.md']) {
    assert.ok(read(file).includes(FIELD), `${file} 没有提 ${FIELD}：用户文档漏一项就是「我不知道有这个」`);
  }
});

/**
 * 剥掉 `//` 行注释与 `/* … *\/` 块注释（保留换行，行号不漂）。
 *
 * 为什么判据必须先剥注释：`handleComplete` 里有一句注释写着「全部在 `startBoundedCompletion`
 * 里」，而真正那次调用在同一函数末尾。上一版直接 `indexOf('startBoundedCompletion')`
 * 命中注释（偏移 893）⇒ 判成「闸在生成之后」，而实际闸在偏移 2299。**判据自己踩的
 * 正是它要防的那类坑**：在文本里找一个名字，却不知道找到的是哪一处。
 */
const stripComments = (source) => source
  .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  .replace(/\/\/[^\n]*/g, (m) => ' '.repeat(m.length));

/**
 * 取一个函数的**函数体区间**（从它的定义到下一个 `const handle*` 定义），并剥掉注释。
 *
 * 为什么不写死行号或第三个锚点：三个函数在源码里的**声明顺序**是
 * `handleComplete` → `handleRegen` → `handleTurnEnd`，与阅读顺序相反。上一版按
 * 「TurnEnd 到 Regen」切片，切出一段空的——断言在空串上恒真，正是本仓反复踩过的
 * 「假闸」。这里按「下一个 `const handle` 定义」作为右边界，顺序怎么变都对。
 *
 * 返回的是**代码**视图：调用点与注释里的同一个名字在这里不会互相冒充。
 */
const bodyOf = (source, name) => {
  const start = source.indexOf(`const ${name} =`);
  if (start < 0) throw new Error(`源码里找不到 ${name} 的定义`);
  const nexts = [...source.matchAll(/^  const handle\w+ = /gm)].map((m) => m.index).filter((i) => i > start);
  const end = nexts.length > 0 ? Math.min(...nexts) : source.length;
  return stripComments(source.slice(start, end));
};

run('接线①：handleTurnEnd 走这道闸，且**在**发起生成之前', () => {
  const source = read('src/index.ts');
  const body = bodyOf(source, 'handleTurnEnd');
  assert.ok(body.includes('audienceVerdictOf('), 'handleTurnEnd 没有接这道闸（建议路径照旧烧 token）');
  // 顺序判据：闸必须在 `generateSuggestion` 之前，否则闸只是「生成完再丢掉」= 白花 token。
  assert.ok(body.indexOf('audienceVerdictOf(') < body.indexOf('generateSuggestion('),
    '闸在生成之后才判 ⇒ token 已经花掉了，这道闸等于没做');
  // 顺序：全局开关 `llmEnabled` 在前，本闸在后。反过来排的后果是「省了 token、留下写入」——
  // 一个既被排除、又全局关掉的环境里，每回合仍会走一遍 trackSuggestion + pushToClient。
  assert.ok(body.indexOf('turnCfg.llmEnabled === false') < body.indexOf('audienceVerdictOf('),
    '本闸排到了全局 llmEnabled 之前 ⇒ 全局关掉时每回合仍在推一份没人要的状态');
});

run('接线②：handleComplete 走这道闸，且在 `startBoundedCompletion` 之前', () => {
  const source = read('src/index.ts');
  const body = bodyOf(source, 'handleComplete');
  assert.ok(body.includes('audienceVerdictOf('), 'handleComplete 没有接这道闸（停顿续写照旧烧 token）');
  // 不收括号：调用点写的是 `startBoundedCompletion<CompletionValue>(`（带泛型参数）。
  // 注释已被 `bodyOf` 剥掉，所以这里命中的一定是那次**调用**。
  assert.ok(body.indexOf('audienceVerdictOf(') < body.indexOf('startBoundedCompletion'),
    '闸在生成之后才判 ⇒ token 已经花掉了');
});

run('接线③：handleRegen 也走（换一条同样是一次模型调用）', () => {
  const source = read('src/index.ts');
  const body = bodyOf(source, 'handleRegen');
  assert.ok(body.includes('audienceVerdictOf('), '换一条没接这道闸 ⇒ 一个被排除的会话仍能被按出模型调用');
  // 顺序：先判有没有人看，再判配额。反过来会让被排除的会话连打 regen-refused reason=quota，
  // 用户照着去等配额，回来发现仍然没东西。
  assert.ok(body.indexOf('audienceVerdictOf(') < body.indexOf('decideRegen('),
    '闸在配额判定之后 ⇒ 归因错到另一件事上');
});

run('闸的输入取自 **会话头**（origin + cwd），不是别处的猜测', () => {
  const host = read('src/index.ts');
  assert.match(host, /\.header\.cwd/, 'cwd 必须取自 session.header.cwd（七代次同构，见 docs/scaffold-input-face.md）');
  assert.match(host, /\.header\.origin/, 'origin 必须取自 session.header.origin');
});

run('跳过时必须留痕（否则「为什么没建议」又回到不可观测）', () => {
  const host = read('src/index.ts');
  assert.ok(host.includes('audienceTraceFields('), '跳过分支没接留痕构造器');
  for (const reason of ['subagent', 'cwd-excluded']) {
    assert.ok(read('src/audience-scope.ts').includes(reason), `留痕 reason 缺 ${reason}`);
  }
});

console.log(`\n${failed === 0 ? '✅' : '❌'} audience-scope-smoke: ${failed === 0 ? '全部通过' : `${failed} 条失败`}`);
process.exitCode = failed === 0 ? 0 : 1;

/**
 * ## 反向验证（本机照做，每条都是「改坏必红、改回必绿」）
 *
 *  R1 把 `cwdMatchesRule` 改成裸 `cwd.startsWith(rule)` →
 *      红在「兄弟目录**不许**命中」。这是本功能最可能长成的错形态。
 *
 *  R2 把 `decideAudience` 的两条判据换个顺序（先目录、后子代理）→
 *      红在「**顺序**：既在排除目录里、又是子代理 ⇒ 归因到 subagent」。
 *
 *  R3 把 `audienceTraceFields` 的 `ruleIndex + 1` 改成 `ruleIndex` →
 *      红在「规则号对外 1 起」。
 *
 *  R4 往 `audienceTraceFields` 里拼进 cwd 原文 → 红在「留痕里**没有路径正文**」。
 *
 *  R5 从 `live-settings.ts` 的 `SETTING_SPECS` 删掉 `llmExcludeCwd` →
 *      红在 ③（这正是「设置页改了不生效」那个老形状 #19）。
 *
 *  R6 把 `src/index.ts` 里 `handleTurnEnd` 那段闸挪到 `generateSuggestion` 之后 →
 *      红在「接线①」的顺序断言：token 已经花掉了。
 *
 * ## 验证分工（哪条判据负责哪一面）
 *  - **判定语义**：本脚本 ①–⑤（纯函数，离线可跑）；
 *  - **登记点**：本脚本 ⑥ + `completion-pipeline-smoke` 的字段基线 + `chain-coverage`；
 *  - **线上行为**：真宿主侧 `suggestion skipped: audience=subagent` 那一行（本脚本不冒充，
 *    与 `ghost-frame-e2e` 同口径：拿不到真会话就不写「已验证」）。
 */
