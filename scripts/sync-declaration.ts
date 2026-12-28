#!/usr/bin/env node
/**
 * 由代次表重写 `package.json` 的声明面（Gitea #254）。
 *
 * ## 它替代的是什么
 *
 * 此前 `engines.dsh` 与 6 枚 kernel-scoped peer 都是**手写**的，于是加一代内核要改两处、
 * 且两处会漂（#254 记的三条病都从这里来）。现在两个值都由
 * `scripts/cross-kernel/generations.ts` 推导（见 `./cross-kernel/declaration.ts`），
 * 本脚本只负责把推导结果落进 `package.json`。
 *
 * ## 用法
 *
 * ```bash
 * node --experimental-strip-types scripts/sync-declaration.ts           # 写盘
 * node --experimental-strip-types scripts/sync-declaration.ts --check   # 只核对，不写
 * ```
 *
 * `--check` 是 `test:smoke` 链上那条闸用的形态：声明面与代次表不一致就退非 0。
 * 幂等：重复运行结果不变；没有差异时一个字都不写。
 *
 * ## 它**不**碰什么
 *
 * - `devDependencies`：那里钉的是「本地编译/测试跑在哪一代」，与「声明支持到哪一代」
 *   是两件事（跨内核技能 §4）。本仓当前钉 `0.2.0-rc.2`，落后于代次表末代
 *   `0.4.0-alpha.1`——这是一条**已知**的落后，记在 PR 的遗留风险里，不由本脚本偷偷改。
 * - 非代次并集的 4 枚 peer（`cordis` / `cosmokit` / `schemastery` / `zod`）：
 *   它们走自己的版本线，不在 `KERNEL_PEER_PACKAGES` 里。
 *
 * @module dsh-suggest-ghost/scripts/sync-declaration
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { KERNEL_PEER_PACKAGES, declaredSurface } from './cross-kernel/declaration.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PKG_PATH = join(ROOT, 'package.json');
const CHECK = process.argv.includes('--check');

const raw = readFileSync(PKG_PATH, 'utf8');
const pkg = JSON.parse(raw);
const surface = declaredSurface();

/** 待改的条目：`[说明, 旧值, 新值]`。 */
const changes: Array<[string, string, string]> = [];

const put = (label: string, container: Record<string, string>, key: string, next: string): void => {
  const prev = container[key];
  if (prev === next) return;
  changes.push([label, String(prev), next]);
  container[key] = next;
};

put('engines.dsh', pkg.engines, 'dsh', surface.enginesDsh);
for (const { name, range } of surface.peers) {
  put(`peerDependencies.${name}`, pkg.peerDependencies, name, range);
}

if (changes.length === 0) {
  console.log(`✅ sync-declaration: 声明面与代次表一致（${KERNEL_PEER_PACKAGES.length} 枚 peer + engines.dsh）`);
  process.exit(0);
}

console.log(`${CHECK ? '❌ 声明面落后于代次表' : '更新 package.json 声明面'}（${changes.length} 处）：`);
for (const [label, prev, next] of changes) {
  console.log(`  ${label}\n    旧 ${prev}\n    新 ${next}`);
}

if (CHECK) {
  console.log('\n跑一次 `node --experimental-strip-types scripts/sync-declaration.ts` 落盘。');
  process.exit(1);
}

writeFileSync(PKG_PATH, `${JSON.stringify(pkg, null, 2)}\n`);
console.log('\n已写盘。');