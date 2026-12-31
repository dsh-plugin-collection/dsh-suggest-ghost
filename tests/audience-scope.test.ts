/**
 * `src/audience-scope.ts` 的单测：SessionOrigin 枚举的放行方向与目录排除判据。
 *
 * 核心是**放行方向**：`ABSENT_ORIGINS` 是如实枚举而不是「origin 非空即跳过」——
 * 内核明天给 `SessionOrigin` 加第三个值时，新值先被放行（多花一次调用）而不是
 * 被静默跳过（日志里还写着一条看似合理的 `audience=…`）。`rewind` 那一格是
 * 预言兑现的实证（Gitea #241）。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  audienceTraceFields,
  cwdMatchesRule,
  decideAudience,
  EXCLUDE_CWD_MAX_CHARS,
  matchExcludeRule,
  parseExcludeRules,
} from '../src/audience-scope.ts';

describe('parseExcludeRules（一行一条的归一化）', () => {
  it('剥行首尾空白；空行与纯空白行丢掉', () => {
    assert.deepEqual(parseExcludeRules('  /a/b  \n\n   \n/c'), ['/a/b', '/c']);
  });

  it('# 开头的行进注释丢掉', () => {
    assert.deepEqual(parseExcludeRules('# 这两个目录不出建议\n/a\n#b'), ['/a']);
  });

  it('只剥**尾部**斜杠；中间与开头的斜杠原样保留', () => {
    // '/a/b//' 尾部的两个斜杠全剥；'//a/b' 与 '/a//b' 的斜杠在中间，原样保留。
    assert.deepEqual(parseExcludeRules('/a/b/\n/a/b//\n//a/b\n/a//b'), ['/a/b', '/a/b', '//a/b', '/a//b']);
    assert.deepEqual(parseExcludeRules('/'), []); // 剥完为空 ⇒ 丢弃，不是「排除一切」
  });

  it('非字符串 / 空串 ⇒ 零条规则（不排除任何人）', () => {
    assert.deepEqual(parseExcludeRules(''), []);
    assert.deepEqual(parseExcludeRules(undefined), []);
    assert.deepEqual(parseExcludeRules(42), []);
  });

  it('上限常数 10000（与提示词的 6000 刻意分开）', () => {
    assert.equal(EXCLUDE_CWD_MAX_CHARS, 10_000);
  });
});

describe('cwdMatchesRule（目录边界匹配）', () => {
  it('裸前缀不算：/app2 不命中 /app 规则', () => {
    assert.equal(cwdMatchesRule('/home/me/app2', '/home/me/app'), false);
    assert.equal(cwdMatchesRule('/home/me/app', '/home/me/app'), true);
    assert.equal(cwdMatchesRule('/home/me/app/sub', '/home/me/app'), true);
  });

  it('大小写不归一（Linux 上大小写是两回事）', () => {
    assert.equal(cwdMatchesRule('/A/B', '/a/b'), false);
  });

  it('空规则永不命中', () => {
    assert.equal(cwdMatchesRule('/anything', ''), false);
  });
});

describe('matchExcludeRule（命中返回序号，留痕不泄露路径）', () => {
  it('第一条命中规则的 0 起序号；未命中 / 空 cwd ⇒ -1', () => {
    const rules = ['/a', '/b'];
    assert.equal(matchExcludeRule('/b/x', rules), 1);
    assert.equal(matchExcludeRule('/c', rules), -1);
    assert.equal(matchExcludeRule(undefined, rules), -1);
    assert.equal(matchExcludeRule('', rules), -1);
  });
});

describe('decideAudience（判定顺序：先派生会话，再目录）', () => {
  it('subagent / side ⇒ skip，reason 带 origin 原值', () => {
    assert.deepEqual(decideAudience({ origin: 'subagent', cwd: '/x', rules: [] }), {
      action: 'skip', reason: 'subagent', kind: 'audience-skip',
    });
    assert.deepEqual(decideAudience({ origin: 'side', cwd: '/x', rules: [] }), {
      action: 'skip', reason: 'side', kind: 'audience-skip',
    });
  });

  it('origin 优先于目录：既在排除目录又是派生会话 ⇒ 归因到派生会话', () => {
    const verdict = decideAudience({ origin: 'subagent', cwd: '/excluded', rules: ['/excluded'] });
    assert.equal(verdict.action, 'skip');
    assert.equal(verdict.action === 'skip' && verdict.reason, 'subagent');
  });

  it('目录排除 ⇒ skip + cwd-excluded + ruleIndex（0 起）', () => {
    const verdict = decideAudience({ origin: undefined, cwd: '/p/q', rules: ['/a', '/p'] });
    assert.deepEqual(verdict, { action: 'skip', reason: 'cwd-excluded', kind: 'audience-skip', ruleIndex: 1 });
  });

  it('rewind **放行**（枚举表的预言兑现：它是侧栏行，不是派生会话）', () => {
    assert.deepEqual(decideAudience({ origin: 'rewind', cwd: '/x', rules: [] }), {
      action: 'proceed', reason: 'audience-open',
    });
  });

  it('内核将来加的第三个值也放行（枚举而非「非空即跳」的判据）', () => {
    assert.deepEqual(decideAudience({ origin: 'some-future-origin', cwd: '/x', rules: [] }), {
      action: 'proceed', reason: 'audience-open',
    });
  });

  it('cwd 缺席只可能因派生会话被跳过', () => {
    assert.deepEqual(decideAudience({ origin: undefined, cwd: undefined, rules: ['/a'] }), {
      action: 'proceed', reason: 'audience-open',
    });
  });
});

describe('audienceTraceFields（留痕：序号 1 起、不打路径正文）', () => {
  it('proceed ⇒ 空串', () => {
    const verdict = decideAudience({ origin: undefined, cwd: '/x', rules: [] });
    assert.equal(audienceTraceFields(verdict), '');
  });

  it('目录排除 ⇒ rule 序号对外 1 起（与用户数行对得上）', () => {
    const verdict = decideAudience({ origin: undefined, cwd: '/p', rules: ['/a', '/p'] });
    assert.equal(audienceTraceFields(verdict), ' audience=cwd-excluded rule=2');
    assert.ok(!audienceTraceFields(verdict).includes('/p'), '留痕里不许出现路径正文');
  });

  it('派生会话 ⇒ origin 原值（两种派生会话可区分，#239）', () => {
    const sub = decideAudience({ origin: 'subagent', cwd: '/x', rules: [] });
    const side = decideAudience({ origin: 'side', cwd: '/x', rules: [] });
    assert.equal(audienceTraceFields(sub), ' audience=subagent');
    assert.equal(audienceTraceFields(side), ' audience=side');
  });
});
