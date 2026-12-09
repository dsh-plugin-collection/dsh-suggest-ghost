#!/usr/bin/env node
/**
 * 主题 token 名闸：`styles.ts` 里引用的每个 `--dsw-alias-*` / `--dsh-content-*`
 * 变量，必须在**宿主真实提供的清单**里。
 *
 * ## 为什么会需要这道闸
 *
 * 插件的样式是运行时注入的字符串，写错一个 token 名**没有任何东西会报错**：
 * 编译通过、esbuild 通过、`styles-dead-rule-smoke` 也通过（它只管"规则有没有人用"），
 * 而 `var(--dsw-alias-bg-l0)` 在宿主里求值是**空**——`background:var(--x)` 于是变成
 * 无背景色，`hover` 也不变。界面上表现为"按钮是纯文字、点了没反馈"，
 * 看起来像"样式没生效"，真实原因是**变量名不存在**。
 *
 * 实测踩过（2026-12-09）：`.sgc-dirAdd` 写的是 `--dsw-alias-bg-l0` / `bg-l1`，
 * 而宿主 0.2.0-rc.2 里只有 `bg-layer-1` / `bg-layer-2` / `bg-base` 这套命名。
 * `getPropertyValue('--dsw-alias-bg-l0')` 返回空串，确认无误。
 *
 * ## 判据怎么来的（不是猜的）
 *
 * `EXPECTED` 是**从运行中的宿主实测抄下来的**（`document.body` 的 computed style
 * 里所有 `--dsw-alias-*` / `--dsh-content-*` 名，2026-12-09，宿主 0.2.0-rc.2）。
 * 同一份清单也出现在 `@deepseek-ai/dsh-client-ui-primitives` 各 `*.module.css` 的
 * 引用里，两处一致。
 *
 * ## 它不做什么
 *
 * 它**不**校验取值（色值随主题变）、**不**校验语义（`bg-layer-2` 用在哪合适是设计判断）。
 * 只做一件事：**名字必须存在**。这条判据的全部价值就是让"写错名字"从静默变红。
 *
 * 用法：node scripts/theme-token-smoke.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const CARD = 'src/client/styles.ts';

/**
 * 宿主真实提供的 token 名（2026-12-09 从 127.0.0.1:3080 的 `document.body`
 * computed style 实测抄录；`--dsh-content-*` 来自 primitives 的 CSS 注释）。
 *
 * 新增一个名字前，请先在真宿主里 `getPropertyValue` 验一遍再写进来——
 * 这张表的价值就是"它等于宿主"，往里抄一个不存在的名字等于把这闸废掉。
 */
const EXPECTED = new Set([
  // —— 背景 ——
  '--dsw-alias-bg-base',
  '--dsw-alias-bg-layer-1',
  '--dsw-alias-bg-layer-2',
  '--dsw-alias-bg-layer-3',
  '--dsw-alias-bg-overlay',
  '--dsw-alias-bg-skeleton',
  '--dsw-alias-bg-multi-select',
  '--dsw-alias-bg-document-preview',
  '--dsw-alias-bg-document-selection',
  '--dsw-alias-bg-mask-1',
  '--dsw-alias-bg-mask-2',
  '--dsw-alias-bg-mask-3',
  '--dsw-alias-bg-mask-drop',
  '--dsw-alias-bg-mask-photo',
  '--dsw-alias-bg-module-platform',
  // —— 文字 ——
  '--dsw-alias-label-primary',
  '--dsw-alias-label-primary-bluish',
  '--dsw-alias-label-secondary',
  '--dsw-alias-label-tertiary',
  '--dsw-alias-label-caption',
  '--dsw-alias-label-document-preview',
  // —— 描边 ——
  '--dsw-alias-border-l1',
  '--dsw-alias-border-l2',
  // —— 品牌 ——
  '--dsw-alias-brand-primary',
  // —— 内容排版轴（primitives 的 DisclosureRow.module.css 引用）——
  '--dsh-content-font-size-secondary',
  '--dsh-content-font-delta',
  // —— 按钮 ——
  '--dsw-alias-button-primary-fill',
  '--dsw-alias-button-primary-hover',
  // —— 描边（l4 用于更重的分隔）——
  '--dsw-alias-border-l4',
  // —— 状态色 ——
  '--dsw-alias-state-business-primary',
  '--dsw-alias-state-error-primary',
  '--dsw-alias-state-success-primary',
  '--dsw-alias-state-warn-primary',
  // —— 文字（dimmed / primary-foreground）——
  '--dsw-alias-label-dimmed',
  '--dsw-alias-label-primary-foreground',
  // —— 动效（`--ds-*` 这套是 primitives 的过渡/缓动 token）——
  '--ds-ease-in-out',
  '--ds-transition-duration-fast',
]);

const text = readFileSync(CARD, 'utf8');
/** 只在**规则体**里找（`var(` 的实参），注释里提到的不算——注释正是用来记录踩过的坑。 */
const referenced = [...text.matchAll(/var\((--(?:dsw-alias|ds|dsh-content)[a-z0-9-]*)\)/gi)].map((m) => m[1]);
const uniq = [...new Set(referenced)];

let failed = 0;
const fail = (msg) => { console.log(`  ✗ ${msg}`); failed += 1; };

/** ① 所有引用都必须在上面的清单里。 */
for (const name of uniq) {
  if (!EXPECTED.has(name)) {
    fail(`${CARD} 引用了宿主不存在的变量 \`${name}\` ⇒ 它求值为空，那条声明等于没写`);
  }
}

/** ② 反向对照：清单里必须有名字，否则上面那条会因清单为空而永真。 */
assert.ok(EXPECTED.size >= 20, 'token 清单太小 ⇒ ① 的判据会退化成永真');

/**
 * ③ 硬编码已知的**易错对**：`bg-l0` 这类缩写命名在本宿主不存在。
 * 这条比 ① 更具体，因为 `--dsw-alias-bg-l*` 看起来非常像真的
 * （`layer-1` 的缩写直觉），是实际踩过的那个坑。
 */
for (const wrong of ['--dsw-alias-bg-l0', '--dsw-alias-bg-l1', '--dsw-alias-bg-l2']) {
  if (text.includes(`var(${wrong})`)) {
    fail(`写成了 \`${wrong}\`：宿主只有 \`bg-layer-N\`（带 layer 全拼），缩写名求值为空`);
  }
}

/** ④ 折叠头必须真的声明了 hover 反馈（用户反馈的那个缺陷本身）。 */
const hasHover = /\.sgc-sectionBtn:hover\{[^}]*background/.test(text.replace(/\n/g, ''));
if (!hasHover) {
  fail('`.sgc-sectionBtn:hover` 没有背景反馈 ⇒ 又回到「看着像纯标题、悬停零变化」那个形态');
}

console.log(
  failed === 0
    ? `\n✅ theme-token-smoke: 引用的 ${uniq.length} 个 token 全部存在于宿主清单，折叠头有 hover 反馈`
    : `\n❌ theme-token-smoke: ${failed} 条不合格`,
);
process.exit(failed === 0 ? 0 : 1);
