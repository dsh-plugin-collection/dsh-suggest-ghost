#!/usr/bin/env node
/**
 * 链级注入自证闸（Gitea #231 A）—— 证明 `test:smoke` 链头那个 `NODE_OPTIONS` **真的生效**。
 *
 * ## 它为什么必须存在（一次真实事故）
 *
 * 守卫（`scripts/lib/smoke-guard.mjs`）要靠链头 `export NODE_OPTIONS="…--import=$PWD/…"` 才能
 * 覆盖到链上全部脚本。第一版链头写成了**单引号**：
 *
 * ```json
 * "export NODE_OPTIONS='${NODE_OPTIONS:+$NODE_OPTIONS }--import=$PWD/scripts/lib/smoke-guard.mjs' && …"
 * ```
 *
 * 单引号阻止展开 ⇒ `$PWD` 与 `${NODE_OPTIONS:+…}` 以**字面量**传给 Node ⇒ 每个子进程一启动就
 * `ERR_MODULE_NOT_FOUND: Cannot find package '$PWD'` ⇒ 链头第一段就断。
 *
 * 更坏的是**当时的自证没发现它**：`smoke-guard-selftest.mjs` 自己拼 `--import=file://<绝对路径>`，
 * 绕过了链头注入，所以全绿。这正是本仓反复吃过的那类坑 ——「闸自己骗自己」
 * （`scripts/commit-msg-gate.mjs` 头部那条「只查末条的实现会判绿」同源）。
 *
 * ## 判据（都读真子进程，不读包内字符串算成功）
 *
 * 1. **链头里有这条注入**，且用**双引号**（单引号 = 字面量，直接红）；
 * 2. **真跑**：`bash -c "<链头>"` 起一个 `node` 子进程，读它自己的 `NODE_OPTIONS`
 *    ⇒ 必须包含一条 `--import=<绝对路径>`，且该路径**存在**；
 * 3. **该路径真的可解析**：让子进程 `import()` 它 —— 能加载才说明 Node 认这条 specifier
 *    （路径含空格、写错扩展名、软链断了都在这一步红）；
 * 4. **不含未展开的字面量**：子进程的环境里不许出现 `$PWD` / `${…}` 这类残留。
 *
 * 用法：`node scripts/chain-inject-smoke.mjs`
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PKG = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const CHAIN = PKG.scripts['test:smoke'] ?? '';
/** 守卫模块相对仓库根的路径（链头与脚本内 import 都指向它）。 */
const GUARD_REL = 'scripts/lib/smoke-guard.mjs';

let failed = 0;
const results = [];
const run = (name, fn) => {
  try {
    fn();
    results.push(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    results.push(`  ✗ ${name}\n      ${String(error?.message ?? error).split('\n').slice(0, 8).join('\n      ')}`);
  }
};

/**
 * 链头那段注入原文（`export NODE_OPTIONS=…` 起到它自己的 `&&` 为止，不含分隔符）。
 *
 * ⚠️ **必须从 `export` 起算**，不能从 `NODE_OPTIONS=` 起算：少了 `export`，赋值只落在
 * `bash` 自己的变量里、不进环境 ⇒ 子进程读到的 `NODE_OPTIONS` 是空的。第一版就是这么
 * 截的，于是「修好双引号」之后 ②③④⑤ 仍然全红、读数自相矛盾（① 说链头对了，② 说没传）。
 * 这条判据的价值就在这里：它逼着实现去复现**真实的整条赋值语句**，而不是自己拼一段近似的。
 */
const headOf = () => {
  const at = CHAIN.indexOf('NODE_OPTIONS=');
  if (at < 0) return '';
  // 从 `NODE_OPTIONS=` 往前吃掉紧邻的 `export `（如果存在）。
  const prefix = CHAIN.slice(0, at);
  const exportAt = /\bexport\s+$/.exec(prefix);
  const from = exportAt === null ? at : at - exportAt[0].length;
  const rest = CHAIN.slice(from);
  const sep = rest.indexOf('&&');
  return (sep < 0 ? rest : rest.slice(0, sep)).trim();
};

/** 起一个子进程，用**链头那段注入**跑 `node -e`，返回它的环境与输出。 */
const runWithChainHead = (expr) => {
  const head = headOf();
  const script = head === '' ? `node -e ${JSON.stringify(expr)}` : `${head} && node -e ${JSON.stringify(expr)}`;
  const started = process.hrtime.bigint();
  const r = spawnSync('bash', ['-c', script], { cwd: ROOT, encoding: 'utf8' });
  return {
    script, stdout: r.stdout ?? '', stderr: r.stderr ?? '', code: r.status,
    ms: Number((process.hrtime.bigint() - started) / 1_000_000n),
  };
};

console.log('\n—— 链级注入自证（Gitea #231 A：NODE_OPTIONS 真的传到了子进程）——');

run('① 链头有守卫注入，且用双引号（单引号 = 字面量，链头第一段就断）', () => {
  assert.ok(CHAIN.includes(GUARD_REL), `test:smoke 链头没有注入 ${GUARD_REL}（守卫只覆盖到自带 import 的脚本，链上新脚本漏掉）`);
  const head = headOf();
  assert.ok(head !== '', '找不到链头的 NODE_OPTIONS 注入段');
  assert.match(head, /NODE_OPTIONS="/, `链头必须用双引号让 $PWD / \${…} 展开；单引号会把它们当字面量。实得：${head}`);
  assert.doesNotMatch(head, /NODE_OPTIONS='/, '链头用了单引号 —— 展开会被阻止（这是实测断过链的形态）');
});

run('② 真跑链头：子进程的 NODE_OPTIONS 必须含一条可存在的 --import 绝对路径', () => {
  const r = runWithChainHead('console.log(JSON.stringify(process.env.NODE_OPTIONS ?? ""))');
  assert.equal(r.code, 0, `链头那段自己就跑不通：${JSON.stringify(r.stderr.slice(0, 400))}`);
  const value = JSON.parse(r.stdout.trim() || '""');
  assert.ok(value !== '', '子进程里 NODE_OPTIONS 是空的 —— 注入没生效（链上新脚本仍然不会被守卫覆盖）');
  const imports = [...String(value).matchAll(/--import=([^\s]+)/g)].map((m) => m[1]);
  assert.ok(imports.length > 0, `NODE_OPTIONS 里没有 --import=：${value}`);
  for (const spec of imports) {
    const abs = spec.replace(/^file:\/\//, '');
    assert.ok(abs.startsWith('/'), `--import 不是绝对路径：${spec}（相对路径会按子进程 cwd 解析，链上有的脚本会 chdir）`);
    assert.ok(existsSync(abs), `--import 指向的文件不存在：${abs}`);
  }
});

run('③ 该路径真的可解析：让子进程 import() 它（路径写错/软链断/扩展名错都在这步红）', () => {
  const r = runWithChainHead(
    'const v = process.env.NODE_OPTIONS ?? "";'
    + 'const m = /--import=([^\\s]+)/.exec(v);'
    + 'if (m === null) { console.error("no --import"); process.exit(3); }'
    + 'const spec = m[1].startsWith("file://") ? m[1] : "file://" + m[1];'
    + 'await import(spec);'
    + 'console.log("imported", spec);',
  );
  assert.equal(r.code, 0, `链头注入的模块 import 失败：${JSON.stringify(r.stderr.slice(0, 400))}`);
  assert.match(r.stdout, /imported /, `没打印 imported：${JSON.stringify(r.stdout)}`);
});

run('④ 子进程环境里不许残留未展开的字面量（$PWD / ${…}）', () => {
  const r = runWithChainHead('console.log(JSON.stringify(process.env.NODE_OPTIONS ?? ""))');
  assert.equal(r.code, 0, `链头那段自己就跑不通：${JSON.stringify(r.stderr.slice(0, 300))}`);
  const value = r.stdout.trim();
  // 先要求非空：空了就是「注入根本没传播」，此时「没有字面量残留」只是真空通过 ——
  // 第一版少了这一条，坏链头下 ④ 反而是绿的（② 红、④ 绿，读数自相矛盾）。
  assert.ok(value !== '""' && value !== '', `NODE_OPTIONS 是空的 ⇒ 没有可残留的东西，这条判据是真空绿：${value}`);
  assert.doesNotMatch(value, /\$PWD|\$\{NODE_OPTIONS/, `NODE_OPTIONS 里残留了未展开的变量 —— 引号用错了：${value}`);
});

run('⑤ 守卫模块确实在被这一条拉起：导入后全局标记已置位', () => {
  const r = runWithChainHead(
    'const v = process.env.NODE_OPTIONS ?? "";'
    + 'const m = /--import=([^\\s]+)/.exec(v);'
    + 'if (m === null) { console.error("no --import"); process.exit(3); }'
    + 'await import(m[1].startsWith("file://") ? m[1] : "file://" + m[1]);'
    + 'const mark = Symbol.for("dsh-suggest-ghost.smoke-guard.v1");'
    + 'console.log("installed:", globalThis[mark] === true);',
  );
  assert.equal(r.code, 0, `子进程失败：${JSON.stringify(r.stderr.slice(0, 300))}`);
  assert.match(r.stdout, /installed: true/, `模块被 import 了但没装上守卫：${JSON.stringify(r.stdout)}`);
});

console.log(`\n${results.join('\n')}`);
console.log(failed === 0
  ? '✅ chain-inject-smoke: 链头 NODE_OPTIONS 展开正确、路径存在、真被 Node 解析、守卫真的装上'
  : `❌ chain-inject-smoke: ${failed} 条不合格`);
process.exit(failed === 0 ? 0 : 1);
