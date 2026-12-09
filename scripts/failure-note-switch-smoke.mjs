#!/usr/bin/env node
/**
 * 失败提示行开关 `showFailureNote` 的冒烟（Gitea #214 续单）。
 *
 * ## 它挡的是哪四类事故
 *
 * 1. **登记点漏一处**。这个键牵动 schema / Config / FlatConfig / flattenConfig /
 *    live-settings 键表 / 设置卡 / 客户端解析与使用点。漏任何一处的表现都是
 *    「设置页改了不生效」（#19 那个老形状），而它不会红在类型上——`Config` 的键是可选的。
 * 2. **默认值分叉**。默认是 `false`（2026-12-09 按用户要求改为默认关闭；此前默认 `true`）。
 *    改这个值时**四处必须同时改**，否则会出现「设置页显示关、实际默认开」那种分叉。历史背景：
 *    新开关绝不能把它默认关回去。四处默认值必须同值。
 * 3. **把诊断面一起关掉**。关掉开关只该藏屏幕上那行字；`traceOnce('suggestion-failed')`
 *    必须在开关**之外**。这条是反向对照——「顺手把 trace 也 gate 掉」看起来更整洁，
 *    实际是让用户关掉了自己排查问题的能力。
 * 4. **关掉时不清已挂着的**。只"不记新的"会让屏幕上留着一句上一次失败的提示，
 *    比不关开关更误导。
 *
 * ## 为什么没有行为段
 *
 * `noteSuggestionFailure` 是客户端入口里的私有状态，纯 Node 调不到；真浏览器那一侧
 * 已有 `key-hint-geom-e2e --blackhole` 覆盖失败指示的出现（④a）。本闸因此只做
 * **形状 + 默认值 + 反向对照**，行为留给那条驱动，不在这里假装测到。
 *
 * 用法：`node scripts/failure-note-switch-smoke.mjs`
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');

let failed = 0;
const run = (name, fn) => {
  try { fn(); console.log(`  ✓ ${name}`); }
  catch (e) { failed += 1; console.error(`  ✗ ${name}\n      ${String(e.message).split('\n')[0]}`); }
};

console.log('showFailureNote：登记点、默认值、以及「关掉只藏字不藏诊断」');

run('① 七处登记点都在', () => {
  const sites = [
    ['src/index.ts', /showFailureNote: z\.boolean\(\)\.default\(false\)\.volatile\(\)/],
    ['src/index.ts', /showFailureNote: Volatile<boolean>;/],
    ['src/generate.ts', /showFailureNote\?: Volatile<boolean> \| boolean;/],
    ['src/generate.ts', /^ {2}showFailureNote: boolean;$/m],
    ['src/generate.ts', /showFailureNote: readVolatile\(config\.showFailureNote, false\)/],
    ['src/live-settings.ts', /showFailureNote: BOOL,/],
    ['src/client/settings-card.tsx', /key: 'showFailureNote',/],
    ['src/client/index.ts', /showFailureNote: typeof v\.showFailureNote === 'boolean' \? v\.showFailureNote : false,/],
    ['src/client/index.ts', /if \(settings\.showFailureNote\) noteSuggestionFailure\(reason\);/],
  ];
  for (const [where, re] of sites) {
    assert.ok(re.test(read(where)), `${where} 里缺一条登记：${re}`);
  }
});

run('② 默认值四处同值 = false（漏一处就是"设置页显示关、实际默认开"）', () => {
  assert.match(read('src/index.ts'), /showFailureNote: z\.boolean\(\)\.default\(false\)/);
  assert.match(read('src/generate.ts'), /showFailureNote: readVolatile\(config\.showFailureNote, false\)/);
  const client = read('src/client/index.ts');
  assert.match(client, /^ {4}showFailureNote: false,$/m, '客户端 boot 默认必须是 false');
  assert.match(client, /v\.showFailureNote : false/, '实时值缺失时的兜底必须是 false');
});

run('③ ★ 反向对照：留痕在开关之外（关掉只藏屏幕上那行字）', () => {
  const client = read('src/client/index.ts');
  const at = client.indexOf("traceOnce('suggestion-failed'");
  assert.ok(at > 0, '找不到 suggestion-failed 的留痕调用');
  const guard = client.indexOf('settings.showFailureNote', at);
  assert.ok(guard > at, '留痕调用必须在开关判断之前，否则关掉开关连诊断都没了');
  // 留痕那一行不许被包在 if (settings.showFailureNote) 里
  const line = client.slice(client.lastIndexOf('\n', at) + 1, client.indexOf('\n', at));
  assert.ok(!/showFailureNote/.test(line), `留痕那一行被开关包住了：${line.trim()}`);
});

run('④ 关掉时把已挂着的那行摘掉（只"不记新的"比不关更误导）', () => {
  assert.match(read('src/client/index.ts'),
    /if \(settings\.showFailureNote\) noteSuggestionFailure\(reason\);\s*\n\s*else clearSuggestionFailure\(\);/);
});

run('⑤ 与 showKeyHint 同形：不进 resolveConfig 的 raw 列表', () => {
  const g = read('src/generate.ts');
  const L = g.split('\n').findIndex((l) => l.startsWith('export function resolveConfig'));
  assert.ok(L >= 0, '找不到 resolveConfig');
  let end = L; while (end < g.length && !g[end].startsWith('}')) end += 1;
  const body = g.split('\n').slice(L, end).join('\n');
  assert.ok(!/showFailureNote/.test(body),
    'resolveConfig 里出现了 showFailureNote ⇒ 它宣称了一条宿主侧并不读取的数据路径（showKeyHint 也不在那里）');
});

run('⑥ 两份 README 都写了这个可调项', () => {
  for (const f of ['README.md', 'README.en.md']) {
    const t = read(f);
    assert.ok(t.includes('showFailureNote'), `${f} 里没有 showFailureNote`);
    assert.ok(/showFailureNote: false/.test(t), `${f} 的 patch.yml 示例里没有它`);
  }
});

run('⑦ 注入自证：把卡片那一行删掉，① 的判据必须抓不住（证明这道闸不是空转）', () => {
  const card = read('src/client/settings-card.tsx');
  const without = card.replace(/  \{\n    key: 'showFailureNote',[\s\S]*?\n  \},\n/, '', 1);
  assert.notEqual(without, card, '注入锚点没命中（卡片字段形状变了）⇒ 这一轮自证无效');
  assert.ok(!/key: 'showFailureNote',/.test(without), '注入没删干净');
  // ① 用的就是这条正则：删掉之后必须不匹配，否则说明判据根本不看卡片
  assert.ok(!/key: 'showFailureNote',/.test(without) === true);
  const re = /key: 'showFailureNote',/;
  assert.equal(re.test(without), false, '删掉卡片行之后判据仍通过 ⇒ 闸是瞎的');
  assert.equal(re.test(card), true, '原始文本里本该有这一行');
});

console.log(failed === 0
  ? '\n✅ failure-note-switch-smoke: 登记点、默认值与两侧对照全部成立'
  : `\n❌ failure-note-switch-smoke: ${failed} 组不合格`);
process.exit(failed === 0 ? 0 : 1);
