#!/usr/bin/env node
/**
 * README 徽章的事实看守：两份 README 里的 version 与 DSH 兼容徽章必须与真相源对上。
 *
 * ## 为什么需要它
 *
 * 2026-12-29 实测发现两枚徽章同时漂移，而且**都没有任何东西在看**：
 *
 *   - version 徽章停在 `0.12.0`，`package.json` 已是 `0.17.0-beta.0` —— 中间隔了
 *     `0.13 / 0.14 / 0.15 / 0.16` 整个序列，两个 minor 版本；
 *   - DSH 徽章停在 `0.1.2-0.2.2-rc.5`，而 `engines.dsh` 已覆盖 9 段、末代是
 *     `0.4.0-alpha.1`。
 *
 * 后者不是排版问题：一个徽章上界写着 0.2.2 的插件，会让跑 0.3.x / 0.4.x 的人**直接跳过它**。
 * 这类漂移靠人记不住 —— 发版改 `package.json` 时没人会顺手回头看 README 第 9 行。
 *
 * ## 判据（两条，各自能单独红）
 *
 * 1. **version 徽章** == `package.json` 的 `version`。
 * 2. **DSH 徽章** 的范围 == 代次台账（`scripts/cross-kernel/generations.ts`）的**首末代次**。
 *
 * ## 为什么 DSH 那条不比对 `engines.dsh`
 *
 * `engines.dsh` 的末条款下界是「**声明放行**」的起点（`>=0.4.0-alpha.1 <0.5.0-0` 放行到
 * 0.5 之前的所有代），而徽章要表达的是「**验到哪一代为止**」。两个数不一定相等：
 * 本仓末条款下界是 `0.4.0-alpha.1`，台账末验代次也是它 —— 今天恰好相等，但把判据绑在
 * engines 上就等于假设「声明上界 == 验证上界」，而这个假设在别的仓已经不成立
 * （dsh-later 的末条款下界是 alpha.1、末验代次是 rc.1）。判据取台账，语义才对。
 *
 * ## 三条 shields 转义（判据必须还原，否则自己先踩坑）
 *
 * shields 的静态徽章路径段里，`-` 是**字段分隔符**，所以：
 *   - semver 的连字符要写成 `--`；
 *   - 箭头 `→` 要写成 URL 编码 `%E2%86%92`（路径段不吃裸 UTF-8）；
 *   - 空格要写成 `_`。
 * 本脚本实测踩过：直接比对未还原的串，会把「徽章写对了」判成红，然后诱使人去改徽章。
 *
 * ## 判据为什么是 `export` 的（Gitea #271）
 *
 * `scripts/check-release.ts` 也要看同一件事（台账一致性聚合里的一条），但**不该再写
 * 一份**：转义还原那三行是最容易写错、也最不容易被肉眼发现的部分。所以判据抽成
 * {@link readmeBadgeVerdicts}，本文件与 check-release 共用；直接跑本文件时它照旧打印
 * 逐条 ✓/✗ 并以退出码表态。
 *
 * 用法：node --experimental-strip-types scripts/readme-badge-smoke.ts
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { KERNEL_GENERATIONS } from './cross-kernel/generations.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');

/**
 * 从徽章 URL 段还原出人眼看得到的文本。
 *
 * 顺序不能反：先 `decodeURIComponent`（还原 `%E2%86%92`），再 `_` → 空格，
 * 最后 `--` → `-`。若先把 `--` 换成 `-`，`decodeURIComponent` 就再也分不清
 * 「原本的 `--`」与「编码后的 `_`」，判定会漂。
 */
export const decodeBadge = (raw) => decodeURIComponent(raw).replace(/_/g, ' ').replace(/--/g, '-');

/** 两份语言必须同判：改中文忘英文等于只修一半。 */
export const READMES = ['README.md', 'README.en.md'];

/** 一条判定结果。`ok` 为假时 `message` 是给人看的那句话。 */
export interface BadgeVerdict {
  /** 哪份文件的哪枚徽章。 */
  name: string;
  ok: boolean;
  message: string;
}

/**
 * 两枚徽章 × 两份 README = 四条判定。纯函数式的收集：不抛、不打印、不 `process.exit`，
 * 由调用方决定怎么呈现（本文件打印 ✓/✗；check-release 汇总成一张表）。
 */
export function readmeBadgeVerdicts(): BadgeVerdict[] {
  const out: BadgeVerdict[] = [];
  const pkg = JSON.parse(read('package.json'));

  const ids = KERNEL_GENERATIONS.map((generation) => generation.id);
  const lower = ids[0];
  const upper = ids[ids.length - 1];

  for (const file of READMES) {
    if (!existsSync(join(root, file))) {
      out.push({ name: `${file} 存在`, ok: false, message: `${file} 不存在，本项看守找不到对象` });
      continue;
    }
    const text = read(file);

    // ① version 徽章
    const versionHit = /badge\/version-(.+?)-[0-9A-Fa-f]{6}\)/.exec(text);
    if (versionHit === null) {
      out.push({
        name: `${file} version 徽章`,
        ok: false,
        message: `${file} 里没有 version 徽章：读者据此判断新旧，删掉要一并说明去向`,
      });
    } else {
      const actual = decodeBadge(versionHit[1]);
      out.push({
        name: `${file} version 徽章`,
        ok: actual === pkg.version,
        message: `${file} 的版本徽章停在 ${actual}，package.json 已是 ${pkg.version}`,
      });
    }

    // ② DSH 徽章的代次范围
    const harnessHit = /Harness-(.+?)-[0-9A-Fa-f]{6}\)/.exec(text);
    if (harnessHit === null) {
      out.push({
        name: `${file} DSH 徽章`,
        ok: false,
        message: `${file} 里没有 DSH 徽章：它曾是唯一能一眼看出兼容范围的字段`,
      });
    } else {
      const actual = decodeBadge(harnessHit[1]);
      const expected = `${lower} → ${upper}`;
      out.push({
        name: `${file} DSH 徽章`,
        ok: actual === expected,
        message: `${file} 的 DSH 徽章写的是 ${actual}，代次台账的实到范围是 ${expected}`,
      });
    }
  }

  return out;
}

// ---------------------------------------------------------------------------
// CLI：直接跑本文件时的形态（test:smoke 链尾那一段）
// ---------------------------------------------------------------------------

const invokedDirectly = process.argv[1] !== undefined
  && import.meta.url === `file://${process.argv[1]}`;

if (invokedDirectly) {
  let failed = 0;
  for (const verdict of readmeBadgeVerdicts()) {
    if (verdict.ok) {
      console.log(`  ✓ ${verdict.name}`);
    } else {
      failed += 1;
      console.error(`  ✗ ${verdict.name}\n      ${verdict.message}`);
    }
  }
  process.exitCode = failed === 0 ? 0 : 1;
}