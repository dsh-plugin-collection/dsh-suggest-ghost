/**
 * `src/live-settings.ts` 的单测：`pickNamespaceRow` / `pickNamespaceValue` /
 * `pickLiveSettings` 三个纯读函数。
 *
 * 形状闸（kernel-compat-shape-smoke 的 F 组）钉的是 `namespaceRowsOf` 与
 * `pickNamespaceRow` 两份实现不许漂；这里钉各自的判据本体：容忍的形状、
 * volatile 展开、白名单外的键落不进来、spec 校验的丢弃语义。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  pickLiveSettings,
  pickNamespaceRow,
  pickNamespaceValue,
  SETTING_KEYS,
  TRANSPORT_KEYS,
} from '../src/live-settings.ts';

const NS = 'suggest-ghost';

describe('pickNamespaceRow（describe() 返回信封的容忍面）', () => {
  it('直接数组：命中 ns 的行原样返回（含 revision）', () => {
    const described = [
      { ns: 'other', value: { a: 1 } },
      { ns: NS, value: { llmEnabled: true }, revision: 7 },
    ];
    assert.deepEqual(pickNamespaceRow(described, NS), { ns: NS, value: { llmEnabled: true }, revision: 7 });
  });

  it('{ namespaces: [...] } 包装（远端 / 代理层信封）', () => {
    const described = { namespaces: [{ ns: NS, value: { inlineEnabled: false }, revision: 3 }] };
    assert.equal(pickNamespaceValue(described, NS) !== undefined, true);
    assert.deepEqual(pickNamespaceRow(described, NS)?.value, { inlineEnabled: false });
  });

  it('行本身还是 volatile { get() } 引用 ⇒ 展开后再比 ns', () => {
    const described = [{ get: () => ({ ns: NS, value: { provider: 'x' }, revision: 1 }) }];
    assert.deepEqual(pickNamespaceRow(described, NS), { ns: NS, value: { provider: 'x' }, revision: 1 });
  });

  it('整个 describe 结果是 volatile 引用 ⇒ 也展开', () => {
    const described = { get: () => [{ ns: NS, value: 1, revision: 2 }] };
    assert.equal(pickNamespaceValue(described, NS), 1);
  });

  it('行不存在 / 形状不可信（Map、null、字符串）⇒ undefined', () => {
    assert.equal(pickNamespaceRow([{ ns: 'other', value: 1 }], NS), undefined);
    assert.equal(pickNamespaceRow(new Map([['a', 1]]), NS), undefined);
    assert.equal(pickNamespaceRow(null, NS), undefined);
    assert.equal(pickNamespaceRow('nonsense', NS), undefined);
  });
});

describe('pickLiveSettings（describe().value → 覆盖值）', () => {
  it('白名单内的合法键被提炼；传输载体与未知键落不进来', () => {
    const picked = pickLiveSettings({
      llmEnabled: false,
      inlineDelayMs: 250,
      _ops: '{"op":"pin"}', // volatile 传输载体：必然混在 row.value 里
      _push: '{}',
      nonsense: 1,
    });
    assert.deepEqual(picked, { llmEnabled: false, inlineDelayMs: 250 });
  });

  it('整数键校验：区间外 / 非整数 / 非有限 ⇒ 丢弃该键（不抛）', () => {
    // hotnessMaxEntries 是 RANGE(50, 10000)；inlineDelayMs 是 POS(100)（下界 100）。
    const picked = pickLiveSettings({
      hotnessMaxEntries: 49, // 低于下界
      inlineDelayMs: 50, // 低于下界
      historyMaxEntries: 1.5, // 非整数
      contextSummaryChars: Number.NaN, // 非有限数
      llmEnabled: 'yes', // boolean 键给了字符串
    });
    assert.deepEqual(picked, {});
    assert.deepEqual(pickLiveSettings({ hotnessMaxEntries: 300 }), { hotnessMaxEntries: 300 });
    assert.deepEqual(pickLiveSettings({ hotnessMaxEntries: 10_000 }), { hotnessMaxEntries: 10_000 });
  });

  it('acceptKey 空串 = 未填 ⇒ 丢弃回落；dismissKey 空串 = 合法值 ⇒ 保留', () => {
    // 同是字符串键，allowEmpty 不同 ⇒ 行为不同（键位三兄弟的判据本体）。
    assert.deepEqual(pickLiveSettings({ acceptKey: '   ' }), {});
    assert.deepEqual(pickLiveSettings({ acceptKey: 'Tab' }), { acceptKey: 'Tab' });
    assert.deepEqual(pickLiveSettings({ dismissKey: '' }), { dismissKey: '' });
    assert.deepEqual(pickLiveSettings({ provider: '' }), { provider: '' }, 'provider 空串 = 继承语义');
  });

  it('键缺席 = 内核没给这一项 ⇒ 不覆盖（合并时回落 boot 值）', () => {
    assert.deepEqual(pickLiveSettings({ llmEnabled: true }), { llmEnabled: true });
  });

  it('row.value 形状不可信：null / 数组 / 字符串 ⇒ 空覆盖', () => {
    assert.deepEqual(pickLiveSettings(null), {});
    assert.deepEqual(pickLiveSettings([1, 2]), {});
    assert.deepEqual(pickLiveSettings('llmEnabled'), {});
  });

  it('volatile { get() } 形态的 row.value 先展开再提炼', () => {
    const volatile = { get: () => ({ inlineEnabled: true, historyMaxEntries: 0 }) };
    assert.deepEqual(pickLiveSettings(volatile), { inlineEnabled: true, historyMaxEntries: 0 });
  });
});

describe('键表与传输载体的分界（加载期不变量的行为面）', () => {
  it('四个传输键都不在设置键表里', () => {
    for (const key of TRANSPORT_KEYS) {
      assert.equal((SETTING_KEYS as readonly string[]).includes(key), false, `${key} 混进了设置键表`);
    }
  });

  it('设置键表覆盖本单测用到的全部键（白名单是键表，不是 row.value 的键）', () => {
    for (const key of ['llmEnabled', 'inlineDelayMs', 'hotnessMaxEntries', 'acceptKey', 'dismissKey', 'provider']) {
      assert.ok((SETTING_KEYS as readonly string[]).includes(key), `${key} 不在 SETTING_KEYS`);
    }
  });
});