/**
 * `src/sanitize.ts` 的单测：输出安全管线的纯函数面。
 *
 * 冒烟链里已有 `sanitize-smoke` / `sanitize-monotonic-smoke`（帧 ⊑ 终态的单调性），
 * 这里不配孪生——只钉冒烟没逐格断言过的判据本体：脱敏表、终态净化的链序、
 * 截断的词边界取舍、过滤器的中英文两支、回显剥离的窗口判据。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  cleanSuggestion,
  hasCJK,
  hasCyrillic,
  prefixSafeClean,
  redactSecrets,
  sanitizeSuggestion,
  shouldFilterCompletion,
  shouldFilterCompletionFor,
  shouldFilterSuggestion,
  stripDraftEcho,
} from '../src/sanitize.ts';

describe('redactSecrets', () => {
  it('掩蔽 AWS key 并留下占位标签', () => {
    const out = redactSecrets('key=AKIAIOSFODNN7EXAMPLE end');
    assert.equal(out, 'key=[REDACTED:AWS_KEY] end');
  });

  it('掩蔽 OpenAI 风格 key / GitHub token / Bearer / JWT', () => {
    assert.match(redactSecrets('sk-abcDEF0123456789xyz0'), /\[REDACTED:OPENAI_KEY\]/);
    assert.match(redactSecrets('ghp_abcdefghij0123456789abcdefghij012345'), /\[REDACTED:GITHUB_TOKEN\]/);
    assert.match(redactSecrets('Authorization: Bearer abcdefghijklmnopqrst.uvwxyz end'), /\[REDACTED:BEARER\]/);
    assert.match(redactSecrets('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig-part-123456'), /\[REDACTED:JWT\]/);
  });

  it('不含密钥形状的文本原样通过', () => {
    const plain = '帮我看看这段代码为什么不动了';
    assert.equal(redactSecrets(plain), plain);
  });
});

describe('cleanSuggestion（终态净化）', () => {
  it('剥围栏头尾行并压成单行', () => {
    assert.equal(cleanSuggestion('```json\n{"a": 1}\n```'), '{"a": 1}');
    assert.equal(cleanSuggestion('~~~\nhello\n~~~'), 'hello');
  });

  it('先剥围栏再删控制符：```lang\\n{...}\\n``` 不会变空串', () => {
    // 若先删 \n（C0 控制符），围栏标记与正文连成一串，`\\S*` 会一路吞到底。
    assert.equal(cleanSuggestion('```ts\nconst x = 1\n```'), 'const x = 1');
  });

  it('剥 ANSI 转义、双向覆盖符，折叠空白并 trim', () => {
    assert.equal(cleanSuggestion('\u001b[31mred\u001b[0m'), 'red');
    assert.equal(cleanSuggestion('  a\u202e\u202c   b  '), 'a b');
  });

  it('剥外层引号（直/弯）', () => {
    assert.equal(cleanSuggestion('"hello"'), 'hello');
    assert.equal(cleanSuggestion('“你好”'), '你好');
  });
});

describe('sanitizeSuggestion（词边界截断）', () => {
  it('不超长原样返回且不打截断标记', () => {
    assert.deepEqual(sanitizeSuggestion('short', 100), { text: 'short', truncated: false });
  });

  it('词边界可用时在边界截断（lastSpace > 0.6·max）', () => {
    // cut = 'aaaa bbbb'（10 字符内），lastSpace=4…构造更清晰的：max=12
    const out = sanitizeSuggestion('aaaa bbbb cccc dddd', 12);
    assert.equal(out.truncated, true);
    assert.equal(out.text, 'aaaa bbbb');
  });

  it('词边界太靠前（≤ 0.6·max）时硬截到 max', () => {
    // cut='ab ccccccc'（10 字符）里 lastSpace=2，floor(10*0.6)=6 ⇒ 2 不够格 ⇒ 硬截
    const out = sanitizeSuggestion('ab cccccccccccc', 10);
    assert.equal(out.truncated, true);
    assert.equal(out.text, 'ab ccccccc'); // 3 + 7 个 c = 10 字符
  });

  it('无空格长文本硬截断', () => {
    const out = sanitizeSuggestion('x'.repeat(50), 10);
    assert.equal(out.text, 'x'.repeat(10));
    assert.equal(out.truncated, true);
  });
});

describe('语言探测', () => {
  it('hasCJK / hasCyrillic 各认各的', () => {
    assert.equal(hasCJK('你好'), true);
    assert.equal(hasCJK('hello'), false);
    assert.equal(hasCyrillic('Привет'), true);
    assert.equal(hasCyrillic('hello'), false);
  });
});

describe('shouldFilterSuggestion / shouldFilterCompletion', () => {
  it('空串、超长、元回答都滤掉', () => {
    assert.equal(shouldFilterSuggestion(''), true);
    assert.equal(shouldFilterSuggestion('x'.repeat(201)), true);
    assert.equal(shouldFilterSuggestion('(无建议)'), true);
    assert.equal(shouldFilterSuggestion('无建议'), true);
    assert.equal(shouldFilterSuggestion('No suggestion'), true);
  });

  it('感谢 / 助手口吻 / 问句在建议场景滤掉', () => {
    assert.equal(shouldFilterSuggestion('谢谢！'), true);
    // 助手口吻的 CJK 备选（我来/我帮你/让我）包在 \\b…\\b 里 ⇒ 中文词边界不成立，
    // 实际滤不掉（与 THANKS_RE 修过的「\\b 不认中文」同族；见 FINDINGS §34 的诚实读数）。
    assert.equal(shouldFilterSuggestion('我来帮你写'), false);
    assert.equal(shouldFilterSuggestion('Let me see'), true);
    assert.equal(shouldFilterSuggestion('为什么？'), true);
    assert.equal(shouldFilterSuggestion('？为什么'), true);
  });

  it('同样文本在续写场景放行（感谢/口吻/问句是合理续写）', () => {
    assert.equal(shouldFilterCompletion('谢谢！'), false);
    assert.equal(shouldFilterCompletion('我来帮你写'), false);
    assert.equal(shouldFilterCompletion('为什么？'), false);
    // 元回答与超长两支两边都滤
    assert.equal(shouldFilterCompletion('(无建议)'), true);
    assert.equal(shouldFilterCompletion('x'.repeat(201)), true);
  });

  it('孤立单字符与纯标点滤掉；2 字中文词保留', () => {
    assert.equal(shouldFilterSuggestion('x'), true);
    assert.equal(shouldFilterSuggestion('!!!'), true);
    assert.equal(shouldFilterSuggestion('继续'), false);
    assert.equal(shouldFilterSuggestion('Hello world'), false);
  });
});

describe('shouldFilterCompletionFor（续写变成回答的形态兜底）', () => {
  it('≥40 字且 > 草稿×3 判为回答', () => {
    assert.equal(shouldFilterCompletionFor('a'.repeat(45), 'b'.repeat(14)), true); // 45 > 42
  });

  it('够长但比值不足 3 倍放行', () => {
    assert.equal(shouldFilterCompletionFor('a'.repeat(45), 'b'.repeat(20)), false); // 45 < 60
  });

  it('<40 字一律放行（绝对量门限）', () => {
    assert.equal(shouldFilterCompletionFor('a'.repeat(39), 'b'), false);
  });

  it('空草稿输出了成段文本 ⇒ 可疑，滤掉', () => {
    assert.equal(shouldFilterCompletionFor('a'.repeat(45), '   '), true);
  });
});

describe('stripDraftEcho', () => {
  it('头锚回显整段剥掉', () => {
    assert.equal(stripDraftEcho('foo bar', 'foo'), 'bar');
  });

  it('头部窗口内（<30% 全长）的部分回显剥掉', () => {
    // 'fooXY' 走头锚支（startsWith）；中间窗支要 idx>0 且 idx < 全长*0.3：
    // 'abfooXXXXX' 的 idx=2 < 9*0.3=2.7 满足。
    assert.equal(stripDraftEcho('fooXY', 'foo'), 'XY');
    assert.equal(stripDraftEcho('abfooXXXXX', 'foo'), 'abXXXXX');
  });

  it('回显位置太靠后（≥30% 全长）不动它', () => {
    assert.equal(stripDraftEcho('ABCDEfoo', 'foo'), 'ABCDEfoo');
  });

  it('空 completion 或空 draft 原样返回', () => {
    assert.equal(stripDraftEcho('', 'foo'), '');
    assert.equal(stripDraftEcho('foo', ''), 'foo');
  });
});

describe('prefixSafeClean（流式中途帧）', () => {
  it('空串与纯前导空白', () => {
    assert.equal(prefixSafeClean(''), '');
    assert.equal(prefixSafeClean('   '), '');
  });

  it('剥围栏头行、折叠已闭合空白、trimStart', () => {
    assert.equal(prefixSafeClean('```ts\nconst x = 1'), 'const x = 1');
    assert.equal(prefixSafeClean('  hello   world'), 'hello world');
  });

  it('未收全的围栏尾串被扣住（不输出残串）', () => {
    // 帧尾是 `` ``` `` 但后面可能还有内容 ⇒ 终态删不删未定 ⇒ 整段扣住。
    assert.equal(prefixSafeClean('code```'), 'code');
    assert.equal(prefixSafeClean('code`'), 'code');
  });

  it('头锚回显：帧盖过草稿时剥掉草稿', () => {
    assert.equal(prefixSafeClean('foobar', 'foo'), 'bar');
  });

  it('maxChars 按保守下界截断（floor(max*0.6)+1）', () => {
    const out = prefixSafeClean('abcdefghij', '', 10);
    assert.equal(out.length, 7); // floor(10*0.6)+1 = 7
    assert.equal(out, 'abcdefg');
  });

  it('maxChars 为 Infinity 不截断', () => {
    assert.equal(prefixSafeClean('x'.repeat(100), '', Infinity).length, 100);
  });
});
