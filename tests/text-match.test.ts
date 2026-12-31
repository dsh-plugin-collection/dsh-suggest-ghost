/**
 * `src/text-match.ts` 的单测：判同口径的唯一归一化实现 + FNV-1a 摘要。
 *
 * 冒烟链里 `text-match-smoke` / `normalize-cache-smoke` 钉的是「全仓只有一份实现」
 * 与缓存策略的负载形态；这里钉**判据本体**：五条正则的每一条、空串的字面全等支、
 * 黄金向量（换算法当场红）。
 */

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import {
  clearNormalizeCache,
  hashText32,
  isSameText,
  normalizeCacheStats,
  normalizeForMatch,
} from '../src/text-match.ts';

afterEach(() => {
  // 缓存是模块级单例：每条用例从干净状态出发，统计断言才互相独立。
  clearNormalizeCache();
});

describe('normalizeForMatch（五条正则即判同的全部）', () => {
  it('全角 ASCII → 半角', () => {
    assert.equal(normalizeForMatch('ＡＢＣ１２３'), 'abc123');
    assert.equal(normalizeForMatch('，？！'), ',?!');
  });

  it('表意空格 → 普通空格', () => {
    assert.equal(normalizeForMatch('你好\u3000世界'), '你好 世界');
  });

  it('小写化 + 连续空白折叠 + 去首尾', () => {
    assert.equal(normalizeForMatch('  Hello    WORLD  '), 'hello world');
    assert.equal(normalizeForMatch('\t a \n\n b \t'), 'a b');
  });

  it('只用于比较：大小写与空白之外一字不改', () => {
    assert.equal(normalizeForMatch(' Café·au·Lait '), 'café·au·lait');
  });
});

describe('isSameText', () => {
  it('归一化后等价即同文', () => {
    assert.equal(isSameText('Hello  World', 'hello world'), true);
    assert.equal(isSameText('ＡＢＣ', 'abc'), true);
  });

  it('空串走字面全等支：空串只与自己相等', () => {
    assert.equal(isSameText('', ''), true);
    assert.equal(isSameText('', '   '), false);
    assert.equal(isSameText('   ', ''), false);
  });

  it('内容不同即不同文', () => {
    assert.equal(isSameText('hello', 'helloo'), false);
  });
});

describe('hashText32（FNV-1a 黄金向量）', () => {
  it('空串 = 32 位 FNV 偏移基', () => {
    assert.equal(hashText32(''), 0x811c9dc5);
  });

  it("'foobar' = 0xbf9cf968（经典向量）", () => {
    assert.equal(hashText32('foobar'), 0xbf9cf968);
  });

  it("'a' = 3826002220", () => {
    assert.equal(hashText32('a'), 3826002220);
  });

  it('确定性且落在无符号 32 位内', () => {
    const a = hashText32('同一段中文文本');
    const b = hashText32('同一段中文文本');
    assert.equal(a, b);
    assert.ok(a >= 0 && a <= 0xffffffff);
  });
});

describe('归一化缓存（上界与淘汰可观察）', () => {
  it('容量常数对外可见：max 4096 / 轮换周期 16', () => {
    const stats = normalizeCacheStats();
    assert.equal(stats.max, 4096);
    assert.equal(stats.rotateEvery, 16);
    assert.equal(stats.size, 0);
    assert.equal(stats.evictions, 0);
  });

  it('满之前不淘汰；满之后单槽淘汰、整库不清空', () => {
    for (let i = 0; i < 4096; i += 1) normalizeForMatch(`text-${i}`);
    let stats = normalizeCacheStats();
    assert.equal(stats.size, 4096);
    assert.equal(stats.evictions, 0, '满而未超时不应有任何淘汰');

    normalizeForMatch('one-more');
    stats = normalizeCacheStats();
    assert.ok(stats.size <= 4096, `size ${stats.size} 越过上界`);
    assert.ok(stats.evictions >= 1, '越界插入必须触发淘汰');
    // 旧条目仍命中（#152 的掉崖形态：整体清空会让下一轮全部重算）。
    assert.equal(normalizeForMatch('text-0'), 'text-0');
  });

  it('命中不增加 misses；未命中才计数', () => {
    normalizeForMatch('dup');
    const before = normalizeCacheStats().misses;
    normalizeForMatch('dup');
    normalizeForMatch('dup');
    assert.equal(normalizeCacheStats().misses, before);
    normalizeForMatch('other');
    assert.equal(normalizeCacheStats().misses, before + 1);
  });

  it('clearNormalizeCache 连顺序表一起清（上界复位）', () => {
    for (let i = 0; i < 100; i += 1) normalizeForMatch(`t-${i}`);
    clearNormalizeCache();
    const stats = normalizeCacheStats();
    assert.equal(stats.size, 0);
    assert.equal(stats.evictions, 0);
    assert.equal(stats.misses, 0);
    assert.equal(stats.inserts, 0);
  });
});