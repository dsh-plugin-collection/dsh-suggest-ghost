/**
 * `scripts/lib/chrome-bin.ts` 的单测：三个出口 + revision 的**数字段序**。
 *
 * 这一格的来历：仓里 19 处硬编码 `chromium-1248`，缓存升级后集体 ENOENT
 * （FINDINGS §32.4）。解析口的两条硬判据在这里钉死：
 *  ① revision 比较是数字序不是字符串序——`chromium-999` 字符串序排在
 *    `chromium-1248` 后面，数字序不会（999 < 1248）；
 *  ② 三出口优先序：`CHROME_BIN` → 缓存扫描 → 抛 / null。
 */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import {
  chromeBinOrNull,
  chromeCacheRoot,
  findChromeInCache,
  resolveChromeBin,
  scanChromeCache,
} from '../scripts/lib/chrome-bin.ts';
import { makeChromeCache, type ChromeCacheFixture } from './helpers/chrome-cache.ts';

let fixture: ChromeCacheFixture | null = null;
const savedEnv = { ...process.env };

beforeEach(() => {
  delete process.env.CHROME_BIN;
  delete process.env.PLAYWRIGHT_BROWSERS_PATH;
});

afterEach(() => {
  fixture?.cleanup();
  fixture = null;
  for (const key of ['CHROME_BIN', 'PLAYWRIGHT_BROWSERS_PATH'] as const) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

describe('scanChromeCache（revision 数字段序）', () => {
  it('999 不得排在 1248 后面：数字序，不是字符串序', () => {
    fixture = makeChromeCache([{ revision: 999 }, { revision: 1248 }]);
    process.env.PLAYWRIGHT_BROWSERS_PATH = fixture.root;
    const found = scanChromeCache();
    assert.deepEqual(found.map((c) => c.revision), ['1248', '999']);
    // 字符串序会把 '9' 排在 '1' 后面 ⇒ 999 先；这里钉的是相反的方向。
    assert.ok(found[0]!.path.includes('chromium-1248'));
  });

  it('多候选按 revision 降序，完整 chromium 优先于同 revision 的 headless shell', () => {
    fixture = makeChromeCache([
      { revision: 1208 },
      { revision: 1259, headlessShell: true },
      { revision: 1259 },
      { revision: 1232, headlessShell: true },
    ]);
    process.env.PLAYWRIGHT_BROWSERS_PATH = fixture.root;
    const found = scanChromeCache();
    assert.deepEqual(found.map((c) => `${c.revision}${c.headlessShell ? '(shell)' : ''}`), [
      '1259', '1259(shell)', '1232(shell)', '1208',
    ]);
  });

  it('headless shell  revision 更高时照样排前面（revision 是第一优先级）', () => {
    fixture = makeChromeCache([
      { revision: 1259 },
      { revision: 1300, headlessShell: true },
    ]);
    process.env.PLAYWRIGHT_BROWSERS_PATH = fixture.root;
    const found = scanChromeCache();
    assert.equal(found[0]!.revision, '1300');
    assert.equal(found[0]!.headlessShell, true);
  });

  it('目录在但可执行文件不在（断链/占位）⇒ 不是候选', () => {
    fixture = makeChromeCache([{ revision: 1248, noBinary: true }, { revision: 1208 }]);
    process.env.PLAYWRIGHT_BROWSERS_PATH = fixture.root;
    const found = scanChromeCache();
    assert.deepEqual(found.map((c) => c.revision), ['1208']);
  });

  it('第二种布局 chrome-linux/chrome 也收', () => {
    fixture = makeChromeCache([{ revision: 1248, layout: 'chrome-linux' }]);
    process.env.PLAYWRIGHT_BROWSERS_PATH = fixture.root;
    assert.equal(scanChromeCache().length, 1);
  });

  it('缓存根不存在 ⇒ 空数组（不抛）', () => {
    process.env.PLAYWRIGHT_BROWSERS_PATH = '/nonexistent/playwright/root';
    assert.deepEqual(scanChromeCache(), []);
    assert.equal(findChromeInCache(), null);
  });
});

describe('chromeCacheRoot（PLAYWRIGHT_BROWSERS_PATH 优先）', () => {
  it('env 设了用 env；没设回 ~/.cache/ms-playwright', () => {
    process.env.PLAYWRIGHT_BROWSERS_PATH = '/tmp/x';
    assert.equal(chromeCacheRoot(), '/tmp/x');
    delete process.env.PLAYWRIGHT_BROWSERS_PATH;
    assert.match(chromeCacheRoot(), /\.cache\/ms-playwright$/);
  });
});

describe('三出口（CHROME_BIN → 缓存扫描 → 抛 / null）', () => {
  it('出口①：CHROME_BIN 设了就赢（存在即收；指到不存在的路径抛版才抛）', () => {
    fixture = makeChromeCache([{ revision: 1259 }]);
    process.env.PLAYWRIGHT_BROWSERS_PATH = fixture.root;
    const real = `${fixture.root}/chromium-1259/chrome-linux64/chrome`;
    process.env.CHROME_BIN = real;
    assert.equal(resolveChromeBin(), real);
    assert.equal(chromeBinOrNull(), real);
    // 指到不存在的路径：抛版抛（早抛比 spawn 深处的 ENOENT 好读），OrNull 版照收。
    process.env.CHROME_BIN = '/no/such/chrome';
    assert.throws(() => resolveChromeBin(), /不存在的路径/);
    assert.equal(chromeBinOrNull(), '/no/such/chrome');
  });

  it('出口②：CHROME_BIN 空 ⇒ 扫缓存取 revision 最高', () => {
    fixture = makeChromeCache([{ revision: 1208 }, { revision: 1259 }]);
    process.env.PLAYWRIGHT_BROWSERS_PATH = fixture.root;
    assert.equal(resolveChromeBin(), `${fixture.root}/chromium-1259/chrome-linux64/chrome`);
    assert.equal(chromeBinOrNull(), `${fixture.root}/chromium-1259/chrome-linux64/chrome`);
    assert.equal(findChromeInCache(), `${fixture.root}/chromium-1259/chrome-linux64/chrome`);
  });

  it('出口③：都没有 ⇒ 抛版带指引（设 CHROME_BIN / playwright install），OrNull 版给 null', () => {
    fixture = makeChromeCache([]);
    process.env.PLAYWRIGHT_BROWSERS_PATH = fixture.root;
    assert.throws(() => resolveChromeBin(), /找不到 Chromium 可执行文件/);
    assert.throws(() => resolveChromeBin(), /playwright install chromium/);
    assert.equal(chromeBinOrNull(), null);
    assert.equal(findChromeInCache(), null);
  });

  it('CHROME_BIN 空串视为没设（走缓存）', () => {
    fixture = makeChromeCache([{ revision: 1248 }]);
    process.env.PLAYWRIGHT_BROWSERS_PATH = fixture.root;
    process.env.CHROME_BIN = '';
    assert.equal(resolveChromeBin(), `${fixture.root}/chromium-1248/chrome-linux64/chrome`);
  });
});