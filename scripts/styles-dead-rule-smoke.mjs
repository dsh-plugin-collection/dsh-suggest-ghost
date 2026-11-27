#!/usr/bin/env node
/**
 * 死 CSS 规则闸：`styles.ts` 里注入的每条 `.sgc-*` 规则，必须被 `src/client/**` 引用，
 * 或者出现在**写明理由的放行表**里。
 *
 * ## 为什么会需要这道闸
 *
 * 插件的样式是**运行时注入的字符串数组**（`injectStyles`），不是 CSS 文件：
 * 删掉一个 JSX 用法，编译器、esbuild、冒烟**都不会告诉你那条规则成了孤儿**。
 * 实测这一轮就攒出 5 条，其中 3 条是我自己这两次改动留下的：
 *  - `sgc-keyEffective` / `sgc-keyEffectiveLabel` —— PR !186 加的「当前生效」摘要行，
 *    PR !193 把那段删了，CSS 忘了删；
 *  - `sgc-kbCell` —— !193 把开关与 ⓘ 拆成独立列时，容器 div 没了，规则留着；
 *  - `sgc-hotDanger` —— 更早一次改名（→ `sgc-hotBtnDanger`）的残留；
 *  - `sgc-beta` —— **故意留着**，理由见下面的 ALLOW。
 *
 * ## 为什么不是"一律删掉"
 *
 * 死代码里混着**有记录的保留决定**。`sgc-beta` 与 `betaBadge` / `betaBadgeAria` 文案
 * 在 `scripts/pending-indicator-smoke.mjs` 的注释里写明「徽章本身没删，供别的实验性分组复用」。
 * 那种决定必须能活着穿过这道闸——但要以**带理由的登记**的方式，而不是让闸整体失效。
 * 所以放行表沿用 `settings-copy-smoke` 里 `COPY_ALLOW` 的同一条纪律：
 * **条目一旦不再命中就判红**（空转的放行 = 给未来开的后门）。
 *
 * ## 已知盲区（写在明处，别让绿等于"全查到了"）
 *
 * 判据是**子串匹配**：类名以字符串形式出现在 `src/client/**`（除 `styles.ts`）即算被引用。
 * 它抓得住"改名残留"与"删 JSX 忘删 CSS"这两类真实事故，但抓不住**动态拼出来的类名**
 * （`` `sgc-` + x ``）——那种规则其实被用着，本闸却会判它死。
 * ⇒ 下面第 2 条先扫动态拼接：**只要存在就明确报红**，逼改动的人先扩判据，
 * 而不是让这道闸悄悄给出一个不可信的绿。
 *
 * 用法：node scripts/styles-dead-rule-smoke.mjs
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLIENT = join(root, 'src', 'client');

/**
 * 放行表：每条**必须写理由**，理由要能被下一个人反驳，否则等于没写。
 * 比对的是类名本身——改名之后条目会空转并被判红。
 */
const ALLOW = [
  {
    name: 'sgc-beta',
    why: '实验性徽章：文案 betaBadge / betaBadgeAria 一并保留，供别的实验性分组复用'
      + '（理由原文见 scripts/pending-indicator-smoke.mjs 里那条 §241 注释）',
  },
];

let failed = 0;
const run = async (name, fn) => {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  ✗ ${name}\n      ${String(error.message).split('\n').slice(0, 8).join('\n      ')}`);
  }
};

const stylesSrc = readFileSync(join(CLIENT, 'styles.ts'), 'utf8');
/** styles.ts 里出现过的所有 `.sgc-xxx` 类名（去重）。 */
const declared = [...new Set([...stylesSrc.matchAll(/\.(sgc-[A-Za-z0-9]+)/g)].map((m) => m[1]))];

/**
 * 使用方语料：src/client 下所有 .ts/.tsx，**排除 styles.ts 自己**（否则每条规则都被自己引用），
 * 并且**先剥掉注释**。
 *
 * 剥注释这一步不是洁癖，是两个方向的错都会犯：
 *  - 不剥 ⇒ 一条只在注释里被提过的规则会被算成「在用」⇒ **假绿**（本闸第一版就这样）；
 *  - 反过来，注释里的散文（实测：`sgc-sectionBtn` + chevron 这句话在 JSDoc 里）会被
 *    当成「动态拼类名」⇒ **假红**，而且红得让人怀疑工具坏了。
 * 只剥整块注释与整行注释，不剥行尾注释 ⇒ 字符串里的 `http://` 之类不会被误伤。
 */
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const usedCorpus = readdirSync(CLIENT)
  .filter((f) => /\.(ts|tsx)$/.test(f) && f !== 'styles.ts')
  .map((f) => stripComments(readFileSync(join(CLIENT, f), 'utf8')))
  .join('\n');

await run(`styles.ts 声明了 ${declared.length} 条 .sgc-* 规则`, () => {
  assert.ok(declared.length > 20, `只认出 ${declared.length} 条规则，扫描方式大概漂了`);
});

await run('★ 盲区自检：使用方里不得有动态拼类名（有则本闸不可信，先扩判据）', () => {
  const dynamic = [...usedCorpus.matchAll(/['"`]sgc-[A-Za-z0-9-]*['"`]\s*\+/g)];
  assert.equal(dynamic.length, 0,
    `发现 ${dynamic.length} 处「字符串拼接 sgc- 类名」⇒ 子串匹配会把在用的规则误判成死的。`
    + '先给本闸加动态模式识别，再谈放行；不许直接信这个绿');
});

await run('每条 .sgc-* 规则都被引用，或在带理由的放行表里', () => {
  const dead = declared.filter((n) => !usedCorpus.includes(n));
  const unallowed = dead.filter((n) => !ALLOW.some((a) => a.name === n));
  assert.deepEqual(unallowed, [],
    `有 ${unallowed.length} 条孤儿规则（JSX 改了、CSS 忘了删）：\n      ${unallowed.join('\n      ')}`);
});

await run('放行表没有空转条目（空转 = 给未来开的后门）', () => {
  const idle = ALLOW.filter((a) => !declared.includes(a.name) || usedCorpus.includes(a.name));
  assert.deepEqual(idle, [],
    `这些条目已经不需要放行了（规则被删了，或其实被引用了）：${idle.map((a) => a.name).join(', ')}`);
});

await run('每条放行都写了可被反驳的理由', () => {
  const noWhy = ALLOW.filter((a) => typeof a.why !== 'string' || a.why.length < 12);
  assert.deepEqual(noWhy, [], `无理由的放行条目：${noWhy.map((a) => a.name).join(', ')}`);
});

console.log(`\n${failed === 0 ? '✅' : '❌'} styles-dead-rule-smoke: ${failed === 0 ? '没有孤儿 CSS 规则' : `${failed} 条不合格`}`);
process.exit(failed === 0 ? 0 : 1);
