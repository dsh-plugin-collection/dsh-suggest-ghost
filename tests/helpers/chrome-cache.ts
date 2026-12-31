/**
 * 假 playwright 浏览器缓存夹具（只给 `scripts/lib/chrome-bin.ts` 的解析口用）。
 *
 * `scanChromeCache()` 的输入就是「缓存根目录下的一堆 `chromium[-headless_shell]-<n>/`
 * 目录」，所以夹具只做一件事：在 mkdtemp 出来的临时目录里按声明摆出这些目录与
 * 可执行文件占位（`existsSync` + `statSync().isFile()` 都真，内容是空的没关系——
 * 解析口从不读它的内容）。
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** 一个候选 revision 的声明。 */
export interface ChromeCacheSpec {
  /** revision 数字（目录名后缀）。 */
  readonly revision: number;
  /** 是否建成 `chromium_headless_shell-<n>`（缺省 = 完整 `chromium-<n>`）。 */
  readonly headlessShell?: boolean;
  /** 可执行文件的相对布局（缺省 = `chrome-linux64/chrome`）。 */
  readonly layout?: 'chrome-linux64' | 'chrome-linux';
  /** 有目录但没有可执行文件占位（用来验「断链/占位不算候选」）。 */
  readonly noBinary?: boolean;
}

/** 夹具句柄：缓存根 + 清理函数。 */
export interface ChromeCacheFixture {
  readonly root: string;
  cleanup(): void;
}

/**
 * 摆出一个假缓存根。
 *
 * @param specs - 要建出来的候选（顺序无关，扫描口自己排序）。
 * @returns `{ root, cleanup }`；`after()` 里调 `cleanup()` 删临时目录。
 */
export function makeChromeCache(specs: readonly ChromeCacheSpec[]): ChromeCacheFixture {
  const root = mkdtempSync(join(tmpdir(), 'chrome-cache-'));
  for (const spec of specs) {
    const dirName = `${spec.headlessShell === true ? 'chromium_headless_shell' : 'chromium'}-${spec.revision}`;
    const dir = join(root, dirName);
    mkdirSync(dir, { recursive: true });
    if (spec.noBinary === true) continue;
    const layout = spec.layout ?? 'chrome-linux64';
    const bin = join(dir, layout, 'chrome');
    mkdirSync(join(dir, layout), { recursive: true });
    writeFileSync(bin, '');
  }
  return {
    root,
    cleanup(): void {
      rmSync(root, { recursive: true, force: true });
    },
  };
}