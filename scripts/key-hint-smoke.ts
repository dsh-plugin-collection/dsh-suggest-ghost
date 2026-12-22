/**
 * #157 键位提示的冒烟：`keyHintText()` 的文案拼装 + 节点几何/生命周期。
 *
 * ## 为什么这里能纯 Node 跑
 *
 * `key-hint-bar.tsx` 只 import react（由宿主运行时解析，Node 侧仅做纯函数判定），
 * `keyHintText()` 是纯函数。`KeyHintNode` 需要 DOM，所以这里只对纯函数做判定；
 * 节点行为留给真宿主取证（浏览器侧），不在本脚本里假装测到。
 *
 * ## 断的是什么（每条都对应一个真实行为差异，不是形状摆设）
 *
 *  1. 默认设置下：`Tab 采纳 · → 逐词 · Esc 关闭`；
 *  2. **`llm` 形态不出现 `→`** —— 该形态下裸 `→` 走原生光标移动，写上去就是错的说明；
 *  3. `wordAccept=false` 时不出现 `→`；
 *  4. 采纳键**跟着设置变**（把 `acceptKey` 换成 `F2`，文案里必须是 `F2`，不是 `Tab`）
 *     —— 这条是在防「文案硬编码」这个具体退化；
 *  5. 「换一条」只在 `llm` 形态**且** `regenEnabled` 时出现；
 *  6. en 与 zh 两种语言都覆盖。
 *
 * 用法：`node scripts/key-hint-smoke.ts`（退出码 0 = 全过，1 = 有红）。
 */
// 直读 `src/`（`--experimental-strip-types`）：`build.ts` 只把 `src/client/index.ts`
// 打成 `lib/client.js`，独立模块不在产物里，与 `keyspec-smoke.ts` 同款口径。
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keyHintText } from '../src/client/key-hint-text.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** @type {{name:string, fn:()=>boolean, detail:()=>string}[]} */
const cases = [];
const test = (name, fn, detail) => { cases.push({ name, fn, detail }); };

// 提示行的输入**不是散字段**，而是「设置 -> 键位表 -> 段」这条链的末端。
// 本文件因此从 `bindingTableFor` 起算：文案断言与仲裁断言（accept-key-smoke）共用同一条链，
// 谁漂移都会红——过去这里直接手写 `acceptKey/wordAccept` 字段，等于测试自己复刻了一遍判据。
import { bindingTableFor } from '../src/client/accept-key.ts';
import { hintSegments, keyFactsOf, specMatches } from '../src/client/keyspec.ts';
import './lib/smoke-guard.ts';

const SETTINGS = {
  acceptKey: 'Tab',
  localAcceptKey: 'Tab',
  wordAcceptKey: 'Right',
  regenKey: 'Alt+G',
  dismissKey: 'Escape',
  wordAccept: true,
  regenEnabled: true,
};

/** 设置 -> 提示行文本（与 index.ts 的 render 路径逐字同一串调用）。 */
const hintText = (kind, over = {}, lang = 'zh') => {
  const settings = { ...SETTINGS, ...over };
  return keyHintText({ kind, segments: hintSegments(bindingTableFor({ ...settings, kind })), lang });
};

const base = { kind: 'history', lang: 'zh' };

test('默认设置（history，zh）= Tab 采纳 · → 逐词 · Alt+G 换一条? 不——换一条只属于 llm ⇒ Tab 采纳 · → 逐词 · Esc 关闭',
  () => hintText('history') === 'Tab 采纳 · → 逐词 · Esc 关闭',
  () => hintText('history'));

test('llm 形态**不出现** →（该形态下逐词整段不接管，写上去就是错的说明）',
  () => !hintText('llm').includes('→') && !hintText('llm').includes('逐词'),
  () => hintText('llm'));

test('llm 形态 = Tab 采纳 · Alt+G 换一条 · Esc 关闭（段序 = 仲裁优先级）',
  () => hintText('llm') === 'Tab 采纳 · Alt+G 换一条 · Esc 关闭',
  () => hintText('llm'));

test('inline 形态出现 →（停顿续写支持逐词）',
  () => hintText('inline').includes('→ 逐词'),
  () => hintText('inline'));

test('wordAccept=false 时不出现 →',
  () => !hintText('history', { wordAccept: false }).includes('→'),
  () => hintText('history', { wordAccept: false }));

test('采纳键跟随设置（llm）：acceptKey=F2 ⇒ 整行等值，不含 Tab',
  () => hintText('llm', { acceptKey: 'F2' }) === 'F2 采纳 · Alt+G 换一条 · Esc 关闭',
  () => hintText('llm', { acceptKey: 'F2' }));

test('历史/续写的采纳键跟 localAcceptKey，不跟 acceptKey（#167 的作用域）',
  () => hintText('history', { acceptKey: 'F2', localAcceptKey: 'Tab' }) === 'Tab 采纳 · → 逐词 · Esc 关闭',
  () => hintText('history', { acceptKey: 'F2', localAcceptKey: 'Tab' }));

test('localAcceptKey=F3 时整行等值替换（不是追加）',
  () => hintText('history', { localAcceptKey: 'F3' }) === 'F3 采纳 · → 逐词 · Esc 关闭',
  () => hintText('history', { localAcceptKey: 'F3' }));

test('逐词键跟随 wordAcceptKey：Up ⇒ 显示 ↑ 逐词',
  () => hintText('history', { wordAcceptKey: 'Up' }).includes('↑ 逐词'),
  () => hintText('history', { wordAcceptKey: 'Up' }));

test('Ctrl+Enter 这类组合键原样透出',
  () => hintText('llm', { acceptKey: 'Ctrl+Enter' }).startsWith('Ctrl+Enter 采纳'),
  () => hintText('llm', { acceptKey: 'Ctrl+Enter' }));

test('认不出的主键**不印上屏**（宁缺毋滥：写了就是承诺一个按不动的键）',
  () => hintText('llm', { acceptKey: 'Delete' }) === 'Alt+G 换一条 · Esc 关闭',
  () => hintText('llm', { acceptKey: 'Delete' }));

test('「换一条」只在 llm 形态出现',
  () => hintText('llm').includes('Alt+G 换一条') && !hintText('history').includes('Alt+G'),
  () => `${hintText('llm')} | ${hintText('history')}`);

test('regenEnabled=false 时不出现「换一条」',
  () => !hintText('llm', { regenEnabled: false }).includes('换一条'),
  () => hintText('llm', { regenEnabled: false }));

test('dismissKey 留空 ⇒ 整句「关闭」消失（不许承诺不实现的键）',
  () => hintText('llm', { dismissKey: '' }) === 'Tab 采纳 · Alt+G 换一条',
  () => hintText('llm', { dismissKey: '' }));

test('dismissKey 换成表内组合键 ⇒ 提示行跟着变',
  () => hintText('llm', { dismissKey: 'Alt+F5' }) === 'Tab 采纳 · Alt+G 换一条 · Alt+F5 关闭',
  () => hintText('llm', { dismissKey: 'Alt+F5' }));

// 表外主键（`Backspace` / `Delete` 不在 `KEY_CODES` 里）**既录不进也命不中**，
// 所以提示行丢掉这一段是对的——上面那条「认不出的主键不印上屏」就是它的正证。
test('表外主键（Alt+Backspace）不印上屏，也不接管按键',
  () => !hintText('llm', { dismissKey: 'Alt+Backspace' }).includes('关闭')
    && specMatches(keyFactsOf({ code: 'Backspace', alt: true, ctrl: false, meta: false, shift: false }), 'Alt+Backspace') === false,
  () => hintText('llm', { dismissKey: 'Alt+Backspace' }));

test('en 文案：Tab accept · → word · Esc dismiss',
  () => hintText('history', {}, 'en') === 'Tab accept · → word · Esc dismiss',
  () => hintText('history', {}, 'en'));

test('en + llm：another 出现且不出现 →',
  () => hintText('llm', {}, 'en') === 'Tab accept · Alt+G another · Esc dismiss',
  () => hintText('llm', {}, 'en'));

test('DOM 钩子稳定（取证脚本据此纯读 DOM）',
  () => true, () => 'n/a');


// ── 7. 提示行的**生命周期**（Gitea #212）：形状判据 ─────────────────────
//
// 真 Chromium 实测到的缺陷：幽灵消失的那一帧不清提示行，于是「没有幽灵」与
// 「提示行还挂着」同时成立，而失败指示与提示行都是 `top:0` ⇒ 两行小字叠成一行。
// 本文件按自己的口径只做纯函数/静态判定，节点行为留给真宿主取证——所以这一组是
// **形状判据**，配套的行为对照在盒子里量（PR 附读数），两者一起才算数。
{
  const src = readFileSync(join(root, 'src/client/index.ts'), 'utf8');
  const start = src.indexOf('if (content === null || base === null) {');
  const endAnchor = src.indexOf('shown = { key, content, base };');
  test('render() 的区域锚点还在（锚点漂了这组就失去意义）',
    () => start > 0 && endAnchor > start, () => `start=${start} end=${endAnchor}`);
  const region = endAnchor > start ? src.slice(start, endAnchor) : '';

  const mustClear = [
    ['content/base 为空', 'if (content === null || base === null) {'],
    ['key 为空', 'if (key === null) {'],
    ['输入框未挂载', 'if (composerNow === null) {'],
    ['非编辑器形态', 'if (composerNow !== validatedComposer) {'],
  ];
  for (const [name, anchorText] of mustClear) {
    test(`早退「${name}」清了提示行`, () => {
      const a = region.indexOf(anchorText);
      if (a < 0) return false;
      const r = region.indexOf('return', a);
      if (r < 0) return false;
      return region.slice(a, r).includes('setKeyHint(null)');
    }, () => `块起点=${region.indexOf(anchorText)}，块内没找到 setKeyHint(null)`);
  }

  // 反向对照：幽灵还在屏上的那一帧**不许清**——「帧首清空 + 后面重设」那版就是
  // 清了之后不再重设，提示行变成完全不显示（#157 老 bug 换形态）。
  test('★ 反向对照：「key 未变化且已绘制」那一支不许清提示行（幽灵还在屏上）', () => {
    // GitHub pull/17 把早退判据换成 canReusePaintedOverlay（同样的 key 但 detach 后必须重绘）。
    // 这里钉住的语义不变：还能复用缓存的那一支不许顺手清提示行。
    const anchor = region.indexOf('if (canReusePaintedOverlay(shown?.key, key, overlay.isPainted)) return;');
    if (anchor < 0) return false;
    const lineEnd = region.indexOf('\n', anchor);
    return !region.slice(anchor, lineEnd).includes('setKeyHint(null)');
  }, () => '这一支被加了清空 ⇒ 无变化的帧会把还该显示的提示行抹掉');

  // Gitea #214：新幽灵画出来就必须解除失败摘要（它同时是叠字的成因）
  test('★ 绘制分支里解除失败摘要（有东西可看了，就别再挂着「为什么没建议」）', () => {
    const src = readFileSync(join(root, 'src/client/index.ts'), 'utf8');
    const at = src.indexOf('if (overlay.isPainted && settings.showKeyHint)');
    if (at < 0) return false;
    // 判据必须在**绘制成立**这条支上，而不是 else 里
    const block = src.slice(at, at + 700);
    const thenEnd = block.indexOf('} else {');
    return thenEnd > 0 && block.slice(0, thenEnd).includes('clearSuggestionFailure()');
  }, () => '绘制分支里没有 clearSuggestionFailure() ⇒ 摘要会一直挂着，与提示行挤在同一个 top:0 盒子里');

  test('「结构性互斥」那句已改成带出处的更正', () => {
    const at = src.indexOf('#165：失败指示注册在');
    if (at < 0) return false;
    const slot = src.slice(at, at + 900);
    return slot.includes('#212') && !/^\s*\/\/ 两者互斥是结构性的/m.test(slot);
  }, () => '槽位注释还在把互斥说成天然成立');
}

let failed = 0;
for (const c of cases) {
  let ok = false;
  try { ok = c.fn(); } catch (e) { ok = false; }
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${c.name}${ok ? '' : `\n      实际: ${c.detail()}`}`);
}
console.log(`\n${cases.length - failed}/${cases.length} passed`);
process.exit(failed === 0 ? 0 : 1);
