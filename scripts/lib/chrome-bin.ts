/**
 * CHROME 可执行文件的解析口 —— 取代散在 19 处的 `chromium-1248` 硬编码。
 *
 * ## 为什么需要它
 *
 * 仓里所有要起无头 Chromium 的脚本（DOM 段、gui-round、stream 录制、regen 轮次…）
 * 此前都写死 `~/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome`。
 * playwright 的浏览器缓存按 revision 命名，**升级/清理缓存就会把旧 revision 删掉**：
 * 2026-12-30 实测缓存里只剩 1208 / 1232 / 1259，于是 1248 那条路变成 ENOENT——
 * `gui-round` 零截图退出 1、`test:smoke` 的 regen-pending 段报红，两者都**长得像
 * "被测代次坏了"**，实际是驱动器自己的环境断了（FINDINGS §32.4 第 2 条）。
 *
 * CI 早就做过同一件事的 shell 版（`.gitea/workflows/ci.yml` 第 2.5 步：
 * `ls -d "$HOME"/.cache/ms-playwright/chromium-<n>/chrome-linux64/chrome | sort -V | tail -1`），
 * 本模块是它的 Node 侧等价物，口径对齐：
 *
 *   ① `CHROME_BIN` 设了就用（CI 的 ① 也是这个优先序）；
 *   ② 否则扫缓存，取 **revision 最高** 的 `chromium-<n>`；
 *   ③ 完整 chromium 优先，`chromium_headless_shell-*` 兜底；
 *   ④ 都没有 ⇒ `resolveChromeBin()` 抛带指引的错，`chromeBinOrNull()` 返回 null。
 *
 * revision 比较按数字段逐段比（与 `sort -V` 同序），不做字符串比较——
 * `chromium-999` 字符串序会排在 `chromium-1248` 后面，数字序不会。
 *
 * ## 硬约束：零运行时依赖
 *
 * 与 `generations.ts` / `kernel-compat.ts` 同一条理由（会被 `--experimental-strip-types`
 * 直载）：只许 `node:fs` / `node:os` / `node:path`，不引 semver、不引 playwright。
 *
 * @module dsh-suggest-ghost/scripts/lib/chrome-bin
 */

import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** 缓存目录名：`chromium-<revision>`（完整 chromium）与 `chromium_headless_shell-<revision>`。 */
const DIR_RE = /^chromium(_headless_shell)?-(\d+)$/;

/** 可执行文件的两种常见相对路径（playwright 各 revision 的布局差异）。 */
const BIN_RELS = ['chrome-linux64/chrome', 'chrome-linux/chrome'] as const;

/** 缓存根：`PLAYWRIGHT_BROWSERS_PATH` 优先，其次 `~/.cache/ms-playwright`。 */
export function chromeCacheRoot(): string {
  return process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), '.cache', 'ms-playwright');
}

/** revision 数字段序列；与 `sort -V` 同序（逐段比数字，缺位补 0）。 */
function revisionKey(revision: string): number[] {
  return revision.split('.').map((part) => Number.parseInt(part, 10) || 0);
}

/** 两个数字段序列比大小：a > b 返回正数。 */
function compareKeys(a: number[], b: number[]): number {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export interface ChromeCandidate {
  readonly path: string;
  readonly revision: string;
  /** `chromium_headless_shell-*` 为 true：能跑 headless，但不带完整 chromium 的 UI 能力。 */
  readonly headlessShell: boolean;
}

/**
 * 扫缓存列出所有可用候选，**排好序**：revision 高者优先，同 revision 完整 chromium 优先。
 * 只列 `statSync().isFile()` 为真的路径（断链/目录占位不算）。
 */
export function scanChromeCache(): ChromeCandidate[] {
  const root = chromeCacheRoot();
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return [];
  }
  const found: ChromeCandidate[] = [];
  for (const name of names) {
    const m = DIR_RE.exec(name);
    if (m === null) continue;
    const headlessShell = m[1] !== undefined;
    for (const rel of BIN_RELS) {
      const path = join(root, name, rel);
      if (existsSync(path) && statSync(path).isFile()) {
        found.push({ path, revision: m[2], headlessShell });
        break;
      }
    }
  }
  found.sort((a, b) => {
    const byRev = compareKeys(revisionKey(b.revision), revisionKey(a.revision));
    if (byRev !== 0) return byRev;
    return Number(a.headlessShell) - Number(b.headlessShell);
  });
  return found;
}

/** 只取路径：排序后的第一个候选；一个都没有返回 `null`（不抛）。 */
export function findChromeInCache(): string | null {
  return scanChromeCache()[0]?.path ?? null;
}

/**
 * 解析口（不抛版）：`CHROME_BIN` → 缓存扫描 → `null`。
 * 给"浏览器缺失要报红/报 NOT-COVERED 而不是炸"的脚本用（regen-pending / regen-key）。
 */
export function chromeBinOrNull(): string | null {
  const env = process.env.CHROME_BIN;
  if (env !== undefined && env !== '') return env;
  return findChromeInCache();
}

/**
 * 解析口（抛版）：`CHROME_BIN` → 缓存扫描 → 抛带指引的错。
 * 给"没有浏览器就无事可做"的脚本用。`CHROME_BIN` 设了但指到不存在的路径也抛——
 * 早抛比 spawn 深处的 ENOENT 好读。
 */
export function resolveChromeBin(): string {
  const env = process.env.CHROME_BIN;
  if (env !== undefined && env !== '') {
    if (!existsSync(env)) throw new Error(`CHROME_BIN 指到一个不存在的路径：${env}`);
    return env;
  }
  const found = findChromeInCache();
  if (found !== null) return found;
  throw new Error(
    `找不到 Chromium 可执行文件：${chromeCacheRoot()} 下没有 chromium-*/{chrome-linux64,chrome-linux}/chrome。`
    + '设 CHROME_BIN，或装一个（playwright install chromium）。',
  );
}