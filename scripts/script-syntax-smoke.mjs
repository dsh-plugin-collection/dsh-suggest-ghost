#!/usr/bin/env node
/**
 * 链上脚本语法闸（Gitea #231 A 的副产物）—— 每个 `scripts/**.mjs` 都必须能按 ESM 解析。
 *
 * ## 它为什么存在（一次真实自伤）
 *
 * 给 15 个会加载 `lib/client.js` 的脚本批量插 `import './lib/smoke-guard.mjs'` 时，
 * 插入脚本按「最后一处 `import` 之后」定位 —— 而 `scripts/ghost-frame-e2e.mjs` 的
 * `import { … } from '../src/client/accept-guard.ts'` 是**多行**的，它的最后一行 `import {`
 * 被当成插入点，守卫 import 落进了花括号里：
 *
 * ```
 * import {
 * import './lib/smoke-guard.mjs';
 *   emptyFrameLedger,
 * ```
 *
 * 结果那个脚本 `SyntaxError: Unexpected reserved word`、直接退出 1（实测改前 exit 0、
 * 改后 exit 1）。它属于 `test:e2e` 而不在 `test:smoke` 链上 ⇒ **整条 smoke 链全绿而它坏了**。
 * 判据不能只看「链上跑得通」，要看「每个脚本单独都能被解析」。
 *
 * ## 判据
 *
 * 用 esbuild（本仓既有 devDependency，`build.mjs` 用它）**一次批量**把 `scripts/**.mjs` 全部
 * 按 ESM 解析：任何一处语法错都会让它抛错，且报出文件与行号。
 *
 * 为什么不用 `node --experimental-strip-types --check`：那是**每文件一个子进程**，
 * 103 个文件实测 3.0s —— 正好吃掉本项省下的预算（全链从 102.9 → 111.5s）。esbuild 在
 * 同进程里批量解析，实测毫秒级。判据强度不变：两者都只做「能不能解析」。
 *
 * 同时要求被检查的文件数 ≥ 一个量级（防「一个文件都没扫到也算绿」）。
 *
 * 注入自证见 `②`：现场写一个语法坏掉的 `.mjs`，本闸必须红。
 *
 * 用法：`node scripts/script-syntax-smoke.mjs`
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT_DIR = join(ROOT, 'scripts');

let failed = 0;
const results = [];
const run = (name, fn) => {
  try {
    fn();
    results.push(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    results.push(`  ✗ ${name}\n      ${String(error?.message ?? error).split('\n').slice(0, 12).join('\n      ')}`);
  }
};

/** `scripts/` 下全部 `.mjs`（含子目录）。 */
const allScripts = () => readdirSync(SCRIPT_DIR, { recursive: true })
  .filter((f) => typeof f === 'string' && f.endsWith('.mjs'))
  .sort();

/**
 * 按 ESM 解析一段源码。返回 `{ ok, reason }`。
 *
 * `format: 'esm'` 是关键：默认 `format: 'cjs'` 会把 ESM 的 `import` 当成语法错，
 * 而 `esm` 才与 Node 跑这些脚本时的解析口径一致。
 */
const parsesAsEsm = (source, filename) => {
  try {
    transformSync(source, { format: 'esm', loader: 'js', sourcefile: filename });
    return { ok: true, reason: '' };
  } catch (error) {
    const text = String(error?.message ?? error);
    return { ok: false, reason: text.split('\n').slice(0, 3).join(' | ') };
  }
};

console.log('\n—— 链上脚本语法闸（Gitea #231 A）——');

run('① scripts/ 下每个 .mjs 都能按 ESM 解析', () => {
  const files = allScripts();
  assert.ok(files.length >= 80, `只扫到 ${files.length} 个脚本，与预期量级不符（扫描范围写错了？）`);
  const broken = [];
  for (const rel of files) {
    const r = parsesAsEsm(readFileSync(join(SCRIPT_DIR, rel), 'utf8'), rel);
    if (!r.ok) broken.push({ file: rel, reason: r.reason });
  }
  assert.deepEqual(broken, [], `这些脚本解析不了（插错位置 / 括号不配 / 半个 import）：\n      `
    + broken.map((b) => `${b.file}: ${b.reason}`).join('\n      '));
  console.log(`  （扫到 ${files.length} 个 .mjs，全部通过）`);
});

run('② 注入自证：现场造一个语法坏掉的 .mjs，本闸必须红', () => {
  const injected = join(SCRIPT_DIR, 'zz-injected-syntax-broken.mjs');
  // 复刻那次真实自伤的形状：`import {` 后面又跟一行 import。
  writeFileSync(injected, "import {\nimport './lib/smoke-guard.mjs';\n  fakeMember,\n} from './nothing.mjs';\n");
  try {
    const r = parsesAsEsm(readFileSync(injected, 'utf8'), 'zz-injected-syntax-broken.mjs');
    assert.equal(r.ok, false, '注入的坏脚本竟然通过了语法检查 —— 判据是瞎的');
    assert.match(r.reason, /Unexpected|Expected|error|ERROR/i, `解析失败但报错不是语法类：${r.reason}`);
  } finally {
    rmSync(injected, { force: true });
  }
});

run('③ 反向对照：守卫模块自己也能解析（它挂了链上 15 个脚本全伤）', () => {
  const r = parsesAsEsm(readFileSync(join(SCRIPT_DIR, 'lib', 'smoke-guard.mjs'), 'utf8'), 'lib/smoke-guard.mjs');
  assert.equal(r.ok, true, `守卫自己解析不了：${r.reason}`);
});

console.log(`\n${results.join('\n')}`);
console.log(failed === 0
  ? '✅ script-syntax-smoke: scripts/ 下每个 .mjs 都能按 ESM 解析'
  : `❌ script-syntax-smoke: ${failed} 条不合格`);
process.exit(failed === 0 ? 0 : 1);
