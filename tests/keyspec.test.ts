/**
 * `src/client/keyspec.ts` 的单测：spec ↔ 事件互转、归属仲裁、安全判据。
 *
 * 这个文件的存在理由写在模块头：录制端（设置卡片）与匹配端（幽灵）共用同一张
 * 主键表，「写进去的一定能匹配上」。冒烟链 keyspec-smoke / accept-key-smoke /
 * key-hint-smoke 驱动的是运行时接线；这里钉判据本体与仲裁优先级表。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  bindingConflicts,
  factsOfSpec,
  hintSegments,
  isSafeActionKey,
  isSendCollisionKey,
  isTextKey,
  keyEventToSpec,
  keyNameOfCode,
  keyCodeOf,
  KEY_ACTION_PRIORITY,
  keyRowStateOf,
  ownerOfKey,
  sameSpec,
  specKeycap,
  specMatches,
} from '../src/client/keyspec.ts';
import { fakeKeyEvent } from './helpers/fake-key-event.ts';

describe('keyCodeOf / keyNameOfCode（主键表互转）', () => {
  it('表内主键直转', () => {
    assert.equal(keyCodeOf('Tab'), 'Tab');
    assert.equal(keyCodeOf('Alt+Slash'), 'Slash');
    assert.equal(keyCodeOf('Ctrl+Enter'), 'Enter');
    assert.equal(keyCodeOf('F2'), 'F2');
  });

  it('字母/数字简写转 Key*/Digit* 码', () => {
    assert.equal(keyCodeOf('s'), 'KeyS');
    assert.equal(keyCodeOf('Alt+S'), 'KeyS');
    assert.equal(keyCodeOf('7'), 'Digit7');
  });

  it('认不出的主键 ⇒ undefined（空串 / 纯修饰 / 怪名）', () => {
    assert.equal(keyCodeOf(''), undefined);
    assert.equal(keyCodeOf('Alt'), undefined);
    assert.equal(keyCodeOf('Nope'), undefined);
  });

  it('keyNameOfCode 与 keyCodeOf 互为逆（表内码往返一致）', () => {
    // 箭头键与功能键走名字支：'ArrowUp' ↔ 'Up'、'F5' ↔ 'F5'。
    assert.equal(keyNameOfCode('ArrowUp'), 'Up');
    assert.equal(keyCodeOf('Up'), 'ArrowUp');
    assert.equal(keyNameOfCode('F5'), 'F5');
    assert.equal(keyCodeOf('F5'), 'F5');
    // 其余表内主键（Tab/Enter/Escape/…）的显示名**就是 code 本身**。
    assert.equal(keyNameOfCode('Tab'), 'Tab');
    assert.equal(keyCodeOf('Tab'), 'Tab');
    // 字母/数字码的显示名保留大小写（'KeyS' → 'S'）；keyCodeOf 那侧再小写化回简写。
    assert.equal(keyNameOfCode('KeyS'), 'S'); // 显示名保留 code 里的大小写
    assert.equal(keyCodeOf('s'), 'KeyS');
    assert.equal(keyNameOfCode('Digit7'), '7');
    assert.equal(keyCodeOf('7'), 'Digit7');
  });

  it('keyNameOfCode 认不出的码 ⇒ undefined（不是恒等映射）', () => {
    assert.equal(keyNameOfCode('Shift'), undefined);
    assert.equal(keyNameOfCode('KeyAB'), undefined); // 长度不是 4
    assert.equal(keyNameOfCode('F13'), undefined);
  });
});

describe('keyEventToSpec（录制端）', () => {
  it('普通键 → 主键名；带修饰键按 Alt/Ctrl/Meta/Shift 固定顺序拼', () => {
    assert.equal(keyEventToSpec(fakeKeyEvent({ key: 'Tab', code: 'Tab' })), 'Tab');
    assert.equal(
      keyEventToSpec(fakeKeyEvent({ key: 's', code: 'KeyS', altKey: true, ctrlKey: true, metaKey: true, shiftKey: true })),
      'Alt+Ctrl+Meta+Shift+S',
    );
  });

  it('纯修饰键不成 spec；表外主键不成 spec', () => {
    assert.equal(keyEventToSpec(fakeKeyEvent({ key: 'Shift', code: 'ShiftLeft' })), undefined);
    assert.equal(keyEventToSpec(fakeKeyEvent({ key: 'F13', code: 'F13' })), undefined);
  });
});

describe('specMatches / ownerOfKey（匹配端与仲裁）', () => {
  const facts = (over: Partial<Parameters<typeof specMatches>[0]> = {}) => ({
    code: 'Tab', alt: false, ctrl: false, meta: false, shift: false, ...over,
  });

  it('修饰键逐一相等：spec 没写 Shift 而用户按了 Shift ⇒ 不命中', () => {
    assert.equal(specMatches(facts(), 'Tab'), true);
    assert.equal(specMatches(facts({ shift: true }), 'Tab'), false);
    assert.equal(specMatches(facts({ shift: true }), 'Shift+Tab'), true);
  });

  it('大小写与多余空格不改变命中（规范键比对）', () => {
    assert.equal(specMatches(facts({ alt: true }), '  alt+TAB  '), true);
  });

  it('一次按键最多归一个动作：accept 压 regen（同键时）', () => {
    const table = { accept: 'Tab', word: 'Tab', regen: 'Tab' };
    assert.equal(ownerOfKey(table, facts()), 'accept');
  });

  it('dismiss 压 forget（关掉幽灵不动数据，先关掉）', () => {
    const table = { dismiss: 'Escape', forget: 'Escape' };
    assert.equal(ownerOfKey(table, facts({ code: 'Escape' })), 'dismiss');
  });

  it('无人认领 ⇒ null（调用方不得吞键）', () => {
    assert.equal(ownerOfKey({}, facts()), null);
    assert.equal(ownerOfKey({ accept: 'Tab' }, facts({ code: 'Enter' })), null);
  });

  it('优先级表顺序本身是判据：accept < word < regen < dismiss < forget', () => {
    assert.deepEqual([...KEY_ACTION_PRIORITY], ['accept', 'word', 'regen', 'dismiss', 'forget']);
  });
});

describe('isTextKey / isSafeActionKey / isSendCollisionKey', () => {
  it('字母数字与标点空白主键打字；方向/Tab/Enter/F 区不打字', () => {
    assert.equal(isTextKey('KeyA'), true);
    assert.equal(isTextKey('Digit1'), true);
    assert.equal(isTextKey('Space'), true);
    assert.equal(isTextKey('ArrowUp'), false);
    assert.equal(isTextKey('Tab'), false);
    assert.equal(isTextKey('Enter'), false);
    assert.equal(isTextKey('F5'), false);
  });

  it('安全键 = 主键不打字，或带 Alt/Ctrl/Meta 摘出打字；Shift 不算', () => {
    assert.equal(isSafeActionKey('Tab'), true);
    assert.equal(isSafeActionKey('a'), false, '裸字母键会打字');
    assert.equal(isSafeActionKey('Alt+a'), true);
    assert.equal(isSafeActionKey('Ctrl+Enter'), true);
    assert.equal(isSafeActionKey('Shift+a'), false, 'Shift+A 照样打出大写 A');
    assert.equal(isSafeActionKey('Nonsense'), false, '认不出的 spec 不安全（配置错误）');
  });

  it('发送冲突只对裸 Enter 为真', () => {
    assert.equal(isSendCollisionKey('Enter'), true);
    assert.equal(isSendCollisionKey('Shift+Enter'), false);
    assert.equal(isSendCollisionKey('Alt+Enter'), false);
    assert.equal(isSendCollisionKey('Tab'), false);
  });
});

describe('bindingConflicts / sameSpec / hintSegments / factsOfSpec / specKeycap', () => {
  it('撞键按规范键判：大小写/空格差异算同一个键', () => {
    const table = { accept: 'Alt+G', word: ' alt+g ' };
    assert.deepEqual(bindingConflicts(table, 'accept'), ['word']);
    assert.equal(sameSpec('Alt+G', 'alt+G'), true);
    assert.equal(sameSpec('Alt+G', 'Alt+H'), false);
    assert.equal(sameSpec('', 'Alt+G'), false, '空串不接管按键');
    assert.equal(sameSpec('Nope', 'Nope'), false, '认不出的主键不构成歧义');
  });

  it('⚠️ 实现与注释的已知偏差：修饰键在**尾**的 spec（"G+Alt"）解析不出主键', () => {
    // keyspec.ts 的注释声称「Alt+G 与 G+Alt 算同一个键」，但 keyCodeOf 取
    // split 后的**最后一段**当主键 ⇒ 'G+Alt' 的主键是 'Alt'（不在 KEY_CODES）
    // ⇒ 整条解析失败。钉实现的真行为（src/ 本轮不动），偏差记进 FINDINGS §34。
    assert.equal(keyCodeOf('G+Alt'), undefined);
    assert.equal(sameSpec('Alt+G', 'G+Alt'), false);
  });

  it('认不出/空串的动作不参与比对', () => {
    assert.deepEqual(bindingConflicts({ accept: '', word: '' }, 'accept'), []);
  });

  it('提示行段 = 仲裁优先级顺序，认不出的键直接丢，方向键换键帽字形', () => {
    const segments = hintSegments({ accept: 'Tab', regen: 'Right', dismiss: 'Nope', forget: 'Alt+Slash' });
    assert.deepEqual(segments, [
      { action: 'accept', keycap: 'Tab' },
      { action: 'regen', keycap: '→' },
      { action: 'forget', keycap: 'Alt+Slash' },
    ]);
    assert.equal(specKeycap('Nope'), undefined);
    assert.equal(specKeycap(undefined), undefined);
  });

  it('factsOfSpec 与 specMatches 互逆（同一判据的两端）', () => {
    const facts = factsOfSpec('Alt+Tab');
    assert.deepEqual(facts, { code: 'Tab', alt: true, ctrl: false, meta: false, shift: false });
    assert.equal(specMatches(facts!, 'Alt+Tab'), true);
    assert.equal(factsOfSpec('Nonsense'), undefined);
  });
});

describe('keyRowStateOf（设置卡片行状态）', () => {
  it('空值 unbound；不参与任何表 off；撞键 clash；否则 live', () => {
    const quiet = { llm: { accept: 'Tab' }, local: {} };
    assert.equal(keyRowStateOf(quiet, ['llm'], 'accept', ''), 'unbound');
    assert.equal(keyRowStateOf(quiet, ['local'], 'accept', 'Tab'), 'off', 'llm 表没登记 ⇒ 该字段不参与');
    assert.equal(keyRowStateOf(quiet, ['llm'], 'accept', 'Tab'), 'live');
    assert.equal(keyRowStateOf(quiet, ['llm'], 'accept', 'Escape'), 'live', '撞不撞与字段当前值无关');
    const clashing = { llm: { accept: 'Tab', word: 'Tab' }, local: {} };
    assert.equal(keyRowStateOf(clashing, ['llm'], 'accept', 'Tab'), 'clash');
  });

  it('撞键只看该字段**实际参与**的表（local 内部撞键不污染 llm 字段的状态）', () => {
    const tables = { llm: { accept: 'Escape' }, local: { accept: 'Tab', word: 'Tab' } };
    assert.equal(keyRowStateOf(tables, ['llm'], 'accept', 'Escape'), 'live');
    assert.equal(keyRowStateOf(tables, ['local'], 'accept', 'Tab'), 'clash');
  });
});
