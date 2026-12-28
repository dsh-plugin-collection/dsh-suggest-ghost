#!/usr/bin/env node
/**
 * 声明面与代次表**同源**的闸（Gitea #254；前身是 #246 的顶段闸）。
 *
 * ## 它守什么
 *
 * `package.json` 里与内核代次有关的声明有两处：`engines.dsh` 与 6 枚 kernel-scoped
 * `@deepseek-ai/dsh-*` peer。#254 之前这两处都是**手写**的，于是三条病一起长出来：
 *
 *   1. 上界停在 `<0.4.0-0`，把 `0.4.0-alpha.1` 关在门外（semver 里
 *      `0.4.0-alpha.1 > 0.4.0-0`）；
 *   2. peer 用 caret 并集，`^0.1.2-rc.1` 展开成 `>=0.1.2-rc.1 <0.2.0-0`，
 *      于是 `0.1.3` / `0.1.6` 这些从没跑过的代次被顺带放行；
 *   3. 两侧不同源：engines 写着 `>=0.3.0-rc.1 <0.4.0-0`，peer 链只到 `^0.3.0-rc.1`。
 *
 * 现在两处都由 `scripts/cross-kernel/generations.ts` 推导（`./cross-kernel/declaration.ts`），
 * 本闸钉的就是「推导出来的那句 == 写进 package.json 的那句」，外加两条方向判据。
 *
 * ## 为什么不是「把顶段钉死」
 *
 * 前身（#246）的做法是把 `<0.4.0-0` **钉住**，改动它必须先改闸——那是为了逼一次人走
 * 「换线动作清单」。同源之后那件事换了形态：**加一代内核就会改推导值**，于是
 * 「忘了同步 package.json」自动变红，不需要再钉一个常量。钉常量反而会挡掉本次要做的事。
 *
 * ## 四条断言
 *
 *  1. **同源**：`engines.dsh` 逐字等于 `enginesDshRange()`，6 枚 peer 逐字等于
 *     `peerRange()`。
 *  2. **枚数**：kernel-scoped 代次并集 peer 恰为已知的 6 枚（多一枚少一枚都说出来）。
 *  3. **台账全覆盖**：代次表每一代在 engines 与 peer 两侧都判真
 *     （`includePrerelease: true`，与内核门禁同口径）。
 *  4. **方向**：两组探针版本各自判对——
 *     - 必须放行：台账 16 代 + `0.4.0-rc.1` + `0.4.0`（0.4 段同 tuple 向后放行）；
 *     - 必须拦住：`0.1.1`（早于下界）、`0.1.3` / `0.1.6`（旧 caret 顺带放行、实际没跑过）、
 *       `0.2.2-alpha.1` / `0.3.0-alpha.1`（早于该 tuple 的下界）、`0.5.0`（新的拦截线）。
 *
 * 断言 4 的「必须拦住」那一组是 #254 第 2 条的正面判据：**收紧不是口头说的**，
 * 是钉在这里的。哪天有人把范围放宽回 caret 并集，这条立刻红。
 *
 * ## 自证（`--self-test`）
 *
 * 四条注入，各打一条断言；任何一条注入没能变红 ⇒ 当场红（「闸坏了」与「码坏了」分开）。
 * 另有反向对照：原样输入必须全绿。
 *
 * 用法：
 *   node --experimental-strip-types scripts/declaration-ceiling-smoke.ts
 *   node --experimental-strip-types scripts/declaration-ceiling-smoke.ts --self-test
 *
 * @module dsh-suggest-ghost/scripts/declaration-ceiling-smoke
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { KERNEL_GENERATIONS } from './cross-kernel/generations.ts';
import { KERNEL_PEER_PACKAGES, ceilingConflicts, enginesDshRange, peerRange } from './cross-kernel/declaration.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PKG = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

/** 本仓不直接依赖 semver；从插件仓或任一内核树里取**门禁自己用的那一份**，免得范围数学漂。 */
function loadSemver() {
  const candidates = [createRequire(join(ROOT, 'package.json'))];
  for (const generation of KERNEL_GENERATIONS) {
    candidates.push(createRequire(join(process.env.HOME ?? '/home/wujue', 'dsh-versions', generation.id, 'package.json')));
  }
  for (const require_ of candidates) {
    try {
      return require_('semver');
    } catch {
      /* 试下一个 */
    }
  }
  throw new Error('could not resolve a semver implementation from the plugin repo or any kernel tree');
}

/** kernel-scoped 的代次并集 peer：名字以 `@deepseek-ai/dsh-` 开头且范围里带 `||` 的条目。 */
function kernelPeers(pkg) {
  return Object.entries(pkg.peerDependencies ?? {})
    .filter(([name, range]) => name.startsWith('@deepseek-ai/dsh-') && String(range).includes('||'));
}

/**
 * 断言 4 的两组探针。写成常量而不是现算，因为它们承载的是**决定**：
 * 「这些版本我们说过放行 / 说过拦住」。
 */
const ADMITTED = [...KERNEL_GENERATIONS.map((generation) => generation.id), '0.4.0-rc.1', '0.4.0'];
const REJECTED = ['0.1.1', '0.1.3', '0.1.6', '0.2.2-alpha.1', '0.3.0-alpha.1', '0.5.0'];

/**
 * 四条断言。返回**问题列表**（空 = 全绿），自检靠它做注入对照。
 *
 * @param {object} args
 * @param {string} args.enginesDsh - `package.json` 的 `engines.dsh` 全文。
 * @param {Array<[string, string]>} args.peers - kernel-scoped peer 的 `[name, range]`。
 * @param {() => string} [args.deriveEngines] - 推导值（默认取真实推导，注入时可换）。
 * @param {() => string} [args.derivePeer] - 同上。
 * @returns {string[]} 问题列表。
 */
export function inspect({ enginesDsh, peers, deriveEngines = enginesDshRange, derivePeer = peerRange }) {
  const semver = loadSemver();
  const problems = [];

  const wantEngines = deriveEngines();
  const wantPeer = derivePeer();

  // ── 断言 1：同源。package.json 里的两句必须逐字等于推导值。
  if (enginesDsh !== wantEngines) {
    problems.push(
      `engines.dsh 与代次表推导不一致：\n        实际 ${enginesDsh}\n        应为 ${wantEngines}`
      + ' —— 跑 `node --experimental-strip-types scripts/sync-declaration.ts` 落盘。',
    );
  }
  for (const [name, range] of peers) {
    if (range !== wantPeer) {
      problems.push(
        `${name} 与代次表推导不一致：\n        实际 ${range}\n        应为 ${wantPeer}`
        + ' —— 跑 `scripts/sync-declaration.ts` 落盘。',
      );
    }
  }

  // ── 断言 2：枚数。
  const actual = peers.map(([name]) => name).sort();
  const expected = [...KERNEL_PEER_PACKAGES].sort();
  if (actual.join(',') !== expected.join(',')) {
    problems.push(
      `kernel-scoped 代次并集 peer 名单不符：\n        实际 ${actual.join(', ')}\n        应为 ${expected.join(', ')}`,
    );
  }

  // ── 断言 3：台账每一代在两侧都判真。
  for (const generation of KERNEL_GENERATIONS) {
    for (const [label, range] of [['engines.dsh', enginesDsh], ...peers.map(([name, r]) => [name, r])]) {
      if (!semver.satisfies(generation.id, range, { includePrerelease: true })) {
        problems.push(`代次表 ${generation.id} 在 ${label}（${range}）下判假 —— 声明没覆盖台账。`);
      }
    }
  }

  // ── 断言 4：方向。放行组必须真、拦住组必须假（两侧都查）。
  for (const version of ADMITTED) {
    if (!semver.satisfies(version, enginesDsh, { includePrerelease: true })) {
      problems.push(`${version} 该被放行，但 engines.dsh 判假。`);
    }
    for (const [name, range] of peers) {
      if (!semver.satisfies(version, range, { includePrerelease: true })) {
        problems.push(`${version} 该被放行，但 ${name} 判假。`);
      }
    }
  }
  for (const version of REJECTED) {
    if (semver.satisfies(version, enginesDsh, { includePrerelease: true })) {
      problems.push(`${version} 从没跑过，engines.dsh 却放行了 —— caret 式漏放回来了。`);
    }
    for (const [name, range] of peers) {
      if (semver.satisfies(version, range, { includePrerelease: true })) {
        problems.push(`${version} 从没跑过，${name} 却放行了 —— caret 式漏放回来了。`);
      }
    }
  }

  // ── 断言 5：同 tuple 的 ceiling 声明必须一致（不一致时 declaredSegmentCeiling 取第一处，
  //    等于替读者挑了一个，所以先在这里拦住）。
  for (const conflict of ceilingConflicts()) {
    problems.push(`tuple ${conflict.base} 的 ceiling 声明不一致：${conflict.values.join(' / ')}`);
  }

  return problems;
}

const liveInputs = () => ({
  enginesDsh: PKG.engines.dsh,
  peers: kernelPeers(PKG),
});

let failed = 0;
const run = (name, fn) => {
  try {
    fn();
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  ✗ ${name}\n      ${String(error.message).split('\n').slice(0, 8).join('\n      ')}`);
  }
};

// ── 正常判定 ────────────────────────────────────────────────────────────────
run('五条断言全绿（engines/peer 逐字等于推导值、6 枚、台账 16 代全覆盖、方向判对、ceiling 一致）', () => {
  const problems = inspect(liveInputs());
  assert.deepEqual(problems, [], problems.join('\n      '));
});

run('package.json 里再没有 caret 并集形态的代次声明（#254 第 2 条的正面判据）', () => {
  const ranged = Object.entries(PKG.peerDependencies ?? {})
    .filter(([name]) => name.startsWith('@deepseek-ai/dsh-'));
  for (const [name, range] of ranged) {
    assert.ok(!String(range).startsWith('^'), `${name} 仍是 caret 形态：${range}`);
  }
  assert.ok(!PKG.engines.dsh.includes('^'), `engines.dsh 里出现 caret：${PKG.engines.dsh}`);
});

// ── 注入自证 ────────────────────────────────────────────────────────────────
if (process.argv.includes('--self-test')) {
  const base = liveInputs();
  const OLD_ENGINES = '>=0.1.2-rc.1 <0.2.0-0 || >=0.2.0-rc.2 <0.2.2-0 || >=0.2.2-alpha.2 <0.2.3-0'
    + ' || >=0.2.3-alpha.4 <0.2.4-0 || >=0.3.0-rc.1 <0.4.0-0';
  const OLD_PEERS = '^0.1.2-rc.1 || ^0.1.5-rc.1 || ^0.1.7-rc.2 || ^0.2.0-rc.2'
    + ' || ^0.2.2-alpha.2 || ^0.2.3-alpha.4 || ^0.3.0-rc.1';

  const expectRed = (name, mutate, mustMention, restore) => {
    const input = structuredClone(base);
    mutate(input);
    const problems = inspect(input);
    if (restore !== undefined) restore();
    if (problems.length === 0) {
      console.error(`  ✗ 注入「${name}」没有变红 —— 对应断言没生效`);
      failed += 1;
      return;
    }
    if (mustMention !== undefined && !problems.some((problem) => problem.includes(mustMention))) {
      console.error(`  ✗ 注入「${name}」变红了但文案没提 ${JSON.stringify(mustMention)}：${problems[0]}`);
      failed += 1;
      return;
    }
    console.log(`  ✓ 注入「${name}」变红：${problems[0].slice(0, 120)}`);
  };

  // ① 同源：engines 退回 #254 之前那串手写值。
  expectRed('engines.dsh 退回手写旧串', (input) => { input.enginesDsh = OLD_ENGINES; }, '与代次表推导不一致');

  // ② 同源：一枚 peer 退回 caret 并集。
  expectRed('一枚 peer 退回 caret 并集', (input) => { input.peers[0] = [input.peers[0][0], OLD_PEERS]; }, '与代次表推导不一致');

  // ③ 方向：把 peer 换成旧的 caret 展开 ⇒ 0.1.3 / 0.1.6 又被放行。
  expectRed('peer 换成旧 caret 展开（0.1.3 重新被放行）', (input) => {
    input.peers = input.peers.map(([name]) => [name, OLD_PEERS]);
  }, 'caret 式漏放回来了');

  // ④ ceiling 一致性：把某一代的上界声明改歪。
  //    ⚠️ 这条改的是**模块里的代次表**（推导值的输入），不是 `input`，所以恢复必须放在
  //    `inspect` 之后 —— 第一版把断言写在 mutate 内部、恢复写在 finally 里，于是
  //    `expectRed` 再读一次时已经恢复原状，表现为「注入没变红」。
  const rc5 = KERNEL_GENERATIONS.find((generation) => generation.id === '0.3.0-rc.5');
  const rc5Ceiling = rc5.ceiling;
  expectRed(
    '0.3.0-rc.5 的 ceiling 改成 0.6.0-0',
    () => Object.defineProperty(rc5, 'ceiling', { value: '0.6.0-0', configurable: true }),
    'ceiling 声明不一致',
    () => Object.defineProperty(rc5, 'ceiling', { value: rc5Ceiling, configurable: true }),
  );

  // ⑤ 枚数：少一枚 peer。
  expectRed('抽掉一枚 peer', (input) => { input.peers = input.peers.slice(0, -1); }, '名单不符');

  // 反向对照：原样注入必须全绿（否则上面的红可能来自注入器本身）。
  const pristine = inspect(structuredClone(base));
  assert.deepEqual(pristine, [], `原样注入不该有红：${pristine.join(' / ')}`);
  console.log('  ✓ 反向对照：原样输入全绿');
}

console.log(`\n${failed === 0 ? '✅' : '❌'} declaration-ceiling-smoke: ${failed === 0 ? '全部通过' : `${failed} 条失败`}`);
process.exitCode = failed === 0 ? 0 : 1;