#!/usr/bin/env node
/**
 * 链覆盖闸：每个冒烟脚本都必须被某条 npm script 接到，否则红。
 *
 * ## 为什么需要它（Gitea #178 / #90）
 *
 * `test:smoke` 是一条手写的 `&&` 链。手写链的失败模式不是"跑不过"，而是**漏掉一段还全绿**：
 * #90 报过一次（`suggestion-language-regression-smoke.mjs` 直跑 rc=1，却不在任何链上），
 * #178 又报一次。2026-12-02 实测：链 72 段，而 `scripts/` 下有 4 个脚本没被接到——
 * 其中 2 个是真漏（`forget-smoke`、`pull-ack-smoke`，直跑 rc=0），另 2 个是**需要 `--home`
 * 的手动取证驱动**（`key-hint-geom-e2e`、`stream-frames-dom-e2e`），它们本来就不该进链，
 * 但"不该进链"和"没人知道它存不存在"是两件事，所以它们进白名单并各自带理由。
 *
 * 这道闸把"有没有漏"从人脑记忆变成判据。它自己也要能被证伪：见最后一组注入自证。
 *
 * 用法：`node scripts/chain-coverage-smoke.mjs`
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync, unlinkSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

/** 所有链上的脚本引用拼成一个字符串，判"接没接到"只看它。 */
const CHAINED = Object.values(pkg.scripts).join(' ');

/**
 * 白名单：**不进链**的驱动脚本，每项必须写理由。
 * 理由为空 = 给未来开的后门 ⇒ 下面有专门的断言把它拦下来。
 */
const MANUAL_DRIVERS = {
  'key-hint-geom-e2e.mjs': '需要 `--home <沙箱目录>`（约定前缀 xk-157-）：真宿主 + 真 Chromium 的键位提示几何取证驱动，缺参数即抛，不能进自动链',
  'stream-frames-dom-e2e.mjs': '需要 `--home <沙箱目录>`（约定前缀 xk-113-）：真宿主逐帧上屏的 DOM 取证驱动，同上',
};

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

const smokeScripts = readdirSync(join(root, 'scripts'))
  .filter((f) => f.endsWith('.mjs') && /smoke|e2e|probe|replay/.test(f))
  .sort();

console.log(`链覆盖：scripts/ 下 ${smokeScripts.length} 个判据/驱动脚本 vs test:smoke 的 ${CHAINED.split('&&').length - 1} 段链`);

run('① 每个脚本要么在链上，要么在白名单里（白名单必须给理由）', () => {
  const unexplained = smokeScripts.filter((f) => !CHAINED.includes(f) && MANUAL_DRIVERS[f] === undefined);
  assert.deepEqual(unexplained, [],
    `这些脚本既不在任何 npm script 里、也没在白名单里说明理由：\n        ${unexplained.join('\n        ')}`);
  for (const f of Object.keys(MANUAL_DRIVERS)) {
    assert.ok(smokeScripts.includes(f), `白名单里的 ${f} 已经不存在了（空转条目 = 给未来开的后门）`);
  }
});

run('② 白名单理由不许是空的或敷衍的', () => {
  for (const [f, why] of Object.entries(MANUAL_DRIVERS)) {
    assert.ok(why.length >= 20, `${f} 的理由太短，等于没写：${why}`);
    assert.ok(/--home|手动|人工|需要/.test(why), `${f} 的理由没说清"为什么不能进链"`);
  }
});

// 2026-12-03 实测到的自伤：合并冲突用脚本解时，把 `test:smoke` 写了两遍
// （ours 与 theirs 各一行），`JSON.parse` 只取最后一个 ⇒ 链照跑、文件却是畸形 JSON，
// esbuild 报 Duplicate key，严格解析器直接拒。这道闸把它钉成判据。
run('②b package.json 的 scripts 键不许重复（重复合并冲突解法的自伤）', () => {
  // 只扫 `scripts` 那一个对象：整份文件里别的块（如 sandbox）本来就有同名键，
  // 上一版这条判据就是因为范围写大了而误报 `url` 重复。
  const raw = readFileSync(join(root, 'package.json'), 'utf8').split('\n');
  const start = raw.findIndex((l) => /^\s{2}"scripts":\s*\{/.test(l));
  assert.ok(start >= 0, '找不到 scripts 块的起点');
  let end = start;
  while (end + 1 < raw.length && !/^\s{2}\}/.test(raw[end + 1])) end += 1;
  const block = raw.slice(start + 1, end + 1);
  const dupes = {};
  for (const m of block) {
    const k = /^\s{4}"([\w:-]+)":\s*"/.exec(m);
    if (k !== null) dupes[k[1]] = (dupes[k[1]] || 0) + 1;
  }
  const bad = Object.entries(dupes).filter(([, n]) => n > 1);
  assert.deepEqual(bad, [], `scripts 里有重复键：${JSON.stringify(bad)}`);
  assert.ok(Object.keys(dupes).length >= 8, `scripts 块只解析出 ${Object.keys(dupes).length} 个键，范围大概框错了`);
});

run('③ 链上没有指向不存在文件的段（断链比漏链更难发现）', () => {
  const refs = [...CHAINED.matchAll(/scripts\/([\w.-]+\.mjs)/g)].map((m) => m[1]);
  const missing = refs.filter((f) => {
    try {
      readFileSync(join(root, 'scripts', f));
      return false;
    } catch {
      return true;
    }
  });
  assert.deepEqual(missing, [], `链上引用了不存在的脚本：${missing.join(', ')}`);
  assert.ok(refs.length >= 60, `链上只解析出 ${refs.length} 段，与预期量级不符（链的写法变了？判据要跟着改）`);
});

run('④ 注入自证：新加一个不接线的脚本，本闸必须红', () => {
  const injected = join(root, 'scripts', 'zz-injected-coverage-probe-smoke.mjs');
  writeFileSync(injected, '#!/usr/bin/env node\n// 注入自证用；本文件必须被这道闸抓到\n');
  try {
    const now = readdirSync(join(root, 'scripts'))
      .filter((f) => f.endsWith('.mjs') && /smoke|e2e|probe|replay/.test(f));
    const caught = now.filter((f) => !CHAINED.includes(f) && MANUAL_DRIVERS[f] === undefined);
    assert.ok(caught.includes('zz-injected-coverage-probe-smoke.mjs'),
      '注入了一个未接线脚本，本闸却没报——判据是瞎的');
  } finally {
    unlinkSync(injected);
  }
});

console.log(failed === 0 ? '\n✅ chain-coverage-smoke: 没有孤儿脚本，链也没有断段' : `\n❌ chain-coverage-smoke: ${failed} 条不合格`);
process.exit(failed === 0 ? 0 : 1);
