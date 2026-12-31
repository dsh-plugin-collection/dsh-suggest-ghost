#!/usr/bin/env node
/**
 * 发版台账一致性聚合闸（Gitea #271）。`npm run check:release`。
 *
 * ## 它挡的是哪一类事故
 *
 * 本仓的"真相"分散在至少五个地方，而它们**互相引用却没人核对**：
 *
 * | 真相 | 消费者 | 漂了会怎样 |
 * |---|---|---|
 * | `generations.ts` 的代次表 | README 徽章、`docs/verification.md` 的表与标题、CHANGELOG | 读者以为支持到 0.2.2 |
 * | `package.json` 的 `engines.dsh` | 内核准入门禁（0.2.1 起单独读它） | 声明面与台账各说各话 |
 * | CHANGELOG 的中文半 / 英文半 | `.github/extract-notes.ts` 生成的 Release 正文 | 英文半悄悄变成"缩水版" |
 * | README ×2 的徽章 | 市场列表页的第一印象 | 0.3/0.4 线的人直接跳过本插件 |
 *
 * 2026-12-29 那次双徽章漂移（`readme-badge-smoke` 的出生证明）就是这类事故的一例：
 * 每一处单看都"没错"，错在**两处说的不是同一件事**。本脚本把"两处是不是同一件事"
 * 变成一条可跑的判据，并且只花读文件的时间（秒级），所以它进 CI，而 `verify:all` 不进。
 *
 * ## 五条判据
 *
 *  1. **CHANGELOG 每版本小节的中英条数对等**（致谢行与英文半的署名行除外）。
 *     口径同 `.github/extract-notes.ts`：顶层 `- ` 条目算一条，缩进续行与嵌套子项不算；
 *     `### English` 半里的 `- **[@user](…)**` 是署名不是变更，两边都不计。
 *     早于这条规矩的三个版本进"祖父名单"并各带理由（见 `GRANDFATHERED`），
 *     名单里的键若不再出现在 CHANGELOG 里 ⇒ 也红（空转条目 = 给未来开的后门）。
 *  2. **README ×2 的 DSH 徽章范围 == 代次台账的首末代次**。判据**复用**
 *     `scripts/readme-badge-smoke.ts` 的 `readmeBadgeVerdicts()`，不另写一份 ——
 *     shields 那三条转义还原是最容易写错也最不容易被肉眼发现的部分。
 *  3. **`docs/verification.md` 的逐格表行数 == `GENERATION_IDS.length`，且逐行 id 逐字相等**
 *     （含顺序）。台账加一代而忘了补表行，这张表就少一格。
 *  4. **文档里"N 个代次"字样与台账一致**。`docs/verification.md` 的标题、两份 README 的
 *     指引句、`docs/README.md` 的索引句都写着这个数；写死一份副本就会漂。
 *  5. **`package.json` 的 `engines.dsh` == `declaration.ts` 的推导值**。这条与
 *     `sync-declaration.ts --check` 同源，放在这里是因为它属于"发版前台账必须自洽"，
 *     而 CI 只跑本脚本。
 *
 * ## 漂了怎么报
 *
 * 每条失败都打印**两份列表**（"台账说的"与"文档说的"），而不是只说"不一致"——
 * 只说不一致时，人还得自己去翻那两个来源。见 `diffReport()`。
 *
 * ## 退出码
 *
 * `0` 全一致；`1` 有漂；`2` 用法/环境错误（不在仓库根、读不到文件）。
 *
 * 用法：`npm run check:release` 或 `node --experimental-strip-types scripts/check-release.ts`
 *
 * @module dsh-suggest-ghost/scripts/check-release
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { GENERATION_IDS } from './cross-kernel/generations.ts';
import { enginesDshRange } from './cross-kernel/declaration.ts';
import { readmeBadgeVerdicts } from './readme-badge-smoke.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8');

// ---------------------------------------------------------------------------
// 呈现
// ---------------------------------------------------------------------------

let failed = 0;
const problems: string[] = [];

const check = (name: string, ok: boolean, detail?: string): void => {
  if (ok) {
    console.log(`  ✓ ${name}`);
    return;
  }
  failed += 1;
  console.error(`  ✗ ${name}`);
  for (const line of (detail ?? '').split('\n').filter(Boolean)) {
    console.error(`      ${line}`);
  }
  problems.push(name);
};

/**
 * 把"两份列表对不上"渲染成人能读的样子：**两边都打出来**，并指出差在哪。
 *
 * 只报"不一致"是不够的 —— 读的人还得自己去翻那两个来源。这里直接把两份摊开，
 * 逐位标出第一个不同的下标。`actualLines` 给了就一并报出**文件行号**：
 * 人要去改的是那一行，不是"第 13 项"。
 */
function diffReport(
  label: string,
  expected: readonly string[],
  actual: readonly string[],
  actualLines?: readonly number[],
): string {
  const lines: string[] = [];
  lines.push(`${label}：台账 ${expected.length} 项 vs 文档 ${actual.length} 项`);
  const firstBad = [...expected.keys()].find((i) => expected[i] !== actual[i]);
  if (expected.length !== actual.length) {
    const extra = actual.length > expected.length ? actual.slice(expected.length) : expected.slice(actual.length);
    const side = actual.length > expected.length ? '文档多出' : '文档缺少';
    lines.push(`${side}：${extra.map((v) => `「${v}」`).join('、')}`);
  }
  if (firstBad !== undefined) {
    const at = actualLines?.[firstBad];
    lines.push(
      `第 ${firstBad + 1} 项起不同：台账「${expected[firstBad]}」 vs 文档「${actual[firstBad] ?? '(缺)'}」`
      + (at === undefined ? '' : `（文档第 ${at} 行）`),
    );
  }
  lines.push(`台账侧：${expected.join(' / ')}`);
  lines.push(`文档侧：${actual.join(' / ')}`);
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// ① CHANGELOG：每版本小节的中英条数对等
// ---------------------------------------------------------------------------

const THANKS_HEADINGS = ['致谢', '感谢', 'Thanks', 'Acknowledgements', 'Acknowledgments'];
const ENGLISH_HEADINGS = ['English', 'EN', 'english'];

/**
 * 早于"中英等条数"这条规矩的版本。**每项必须写理由**，且键必须仍存在于 CHANGELOG ——
 * 空转的祖父条目等于给未来开的后门（同 `chain-coverage-smoke.ts` 的白名单口径）。
 */
const GRANDFATHERED: Record<string, string> = {
  '0.13.0-beta.0': '中文 45 条 / 英文 8 条：那一版的英文半是发布摘要，不是逐条对译；补齐要重写整节，账记在这里',
  '0.13.0': '中文 17 条 / 英文 4 条：同上，英文半按类型合并陈述',
  '0.14.0': '中文 10 条 / 英文 3 条：同上；三条英文对应的是本版对外可见的三件事，其余是内部收口',
};

interface VersionSection {
  title: string;
  /** 版本键：`[0.14.0] - 2026-12-15` → `0.14.0`；`[Unreleased]` → `Unreleased`。 */
  key: string;
  cn: number;
  en: number;
  hasEnglish: boolean;
}

function parseChangelog(): VersionSection[] {
  const lines = read('CHANGELOG.md').split('\n');
  const heads: Array<{ title: string; start: number }> = [];
  lines.forEach((line, i) => {
    const m = /^##[ \t]+(?!#)(.*)$/.exec(line);
    if (m !== null) heads.push({ title: m[1].trim(), start: i });
  });

  return heads.map((head, k) => {
    const end = k + 1 < heads.length ? heads[k + 1].start : lines.length;
    const body = lines.slice(head.start + 1, end);
    // `[0.14.0] - 2026-12-15` → `0.14.0`；`[Unreleased]` → `Unreleased`。
    // 只剥左边的方括号与版本 token，**不锚到行尾**（行尾是日期）。
    const key = /^\[?\s*([^\s\]—–]+)/.exec(head.title)?.[1] ?? head.title;

    let cn = 0;
    let en = 0;
    let hasEnglish = false;
    let zone: 'cn' | 'en' | 'thanks' | 'other' = 'cn';
    for (const line of body) {
      const sub = /^###[ \t]+(.*)$/.exec(line);
      if (sub !== null) {
        const title = sub[1].trim();
        if (ENGLISH_HEADINGS.includes(title)) {
          zone = 'en';
          hasEnglish = true;
        } else if (THANKS_HEADINGS.some((t) => title.includes(t))) {
          zone = 'thanks';
        } else {
          zone = 'cn';
        }
        continue;
      }
      if (!/^- /.test(line)) continue;
      // 英文半里的 `- **[@user](…)**` 是署名，不是变更条目（同 extract-notes 的口径）。
      if (/^-\s+\*\*\[@/.test(line)) continue;
      if (zone === 'cn') cn += 1;
      else if (zone === 'en') en += 1;
    }
    return { title: head.title, key, cn, en, hasEnglish };
  });
}

function checkChangelog(): void {
  const sections = parseChangelog();
  const withEnglish = sections.filter((s) => s.hasEnglish);
  const bad = withEnglish.filter((s) => s.cn !== s.en && GRANDFATHERED[s.key] === undefined);
  const grandfathered = withEnglish.filter((s) => GRANDFATHERED[s.key] !== undefined);
  const staleKeys = Object.keys(GRANDFATHERED).filter(
    (key) => !sections.some((s) => s.key === key),
  );

  check(
    `CHANGELOG ${withEnglish.length} 个带英文半的小节里，中英条数对等（祖父名单 ${grandfathered.length} 个）`,
    bad.length === 0 && staleKeys.length === 0,
    [
      ...bad.map((s) => `「${s.title}」中文 ${s.cn} 条 / 英文 ${s.en} 条 —— 两边应当说的是同一批事`),
      ...staleKeys.map((key) => `祖父名单里的「${key}」已不在 CHANGELOG 里（空转条目）：${GRANDFATHERED[key]}`),
    ].join('\n'),
  );
}

// ---------------------------------------------------------------------------
// ② README ×2 的 DSH 徽章范围（判据复用 readme-badge-smoke）
// ---------------------------------------------------------------------------

function checkBadges(): void {
  const verdicts = readmeBadgeVerdicts();
  for (const v of verdicts) {
    check(`徽章：${v.name}`, v.ok, v.message);
  }
}

// ---------------------------------------------------------------------------
// ③ docs/verification.md 的逐格表 == 代次台账
// ---------------------------------------------------------------------------

/** 从 `docs/verification.md` 的逐格表里取出台次行：id **与它在文件里的行号**。 */
function verificationTableRows(): Array<{ id: string; line: number }> {
  const rows: Array<{ id: string; line: number }> = [];
  read('docs/verification.md').split('\n').forEach((line, i) => {
    const m = /^\|\s*`([^`]+)`\s*\|/.exec(line);
    if (m !== null) rows.push({ id: m[1], line: i + 1 });
  });
  return rows;
}

function checkVerificationLedger(): void {
  const rows = verificationTableRows();
  const actual = rows.map((r) => r.id);
  const aligned = actual.length === GENERATION_IDS.length && actual.every((id, i) => id === GENERATION_IDS[i]);
  check(
    `docs/verification.md 的逐格表 ${GENERATION_IDS.length} 行，id 与代次台账逐字相等（含顺序）`,
    aligned,
    diffReport('逐格表', GENERATION_IDS, actual, rows.map((r) => r.line)),
  );
}

// ---------------------------------------------------------------------------
// ④ 文档里"N 个代次"字样
// ---------------------------------------------------------------------------

/**
 * 写着台账规模的句子。每条形如 `[文件, 正则, 抓哪一组]`；正则必须**恰好命中一次**，
 * 命中两次说明那句话被改写成了两种说法，命中零次说明句子被删了或换了措辞 ——
 * 两种都红，否则这条判据会静默失效。
 *
 * ⚠️ 为什么是**逐句点名**而不是"扫全文找所有 N 代"：台账里有一批**史源读数**
 * （`docs/verification.md` 的「当时是 11 代」「12 代全提供」、键位设计文的「九代实测」），
 * 它们记的是**那一轮**的规模，本就该与今天的台账不同。全文扫会把它们全判红，
 * 于是人开始给句子加豁免标记 —— 那比漏判更坏。点名清单的代价是"新写一句得登记"，
 * 换来的是"登记过的每一句都不会静默腐烂"。
 */
const GENERATION_COUNT_CLAIMS: ReadonlyArray<{
  file: string;
  re: RegExp;
  what: string;
  /** 句子里写的是中文数字（「十六代」）⇒ 按数值比，不按字面比。 */
  numeric?: boolean;
}> = [
  { file: 'docs/verification.md', re: /^# 逐格验证台账：(\d+) 个代次/m, what: 'verification.md 标题' },
  { file: 'docs/verification.md', re: /verify:kernels\s+# ([\u4e00-\u9fff0-9]+)代回归/, what: 'verification.md 复跑段的注释', numeric: true },
  { file: 'README.md', re: /逐格验证台账（(\d+) 个代次/, what: 'README 的台账指引句' },
  { file: 'README.en.md', re: /ledger \((\d+) generations/, what: 'README.en 的台账指引句' },
  { file: 'docs/README.md', re: /逐格验证台账：(\d+) 代/, what: 'docs/README 的索引句' },
  { file: 'docs/cross-kernel-support.en.md', re: /\((\d+) generations x 5 faces/, what: 'cross-kernel-support.en 的开篇句' },
];

/**
 * 中文数字 → 整数（只覆盖台账量级：一 … 九十九）。
 *
 * `docs/verification.md` 的复跑注释写的是「十六代回归」这种中文数字，而台账是阿拉伯数字。
 * 两边都认，否则那句注释永远判不了 —— 而它恰恰是最容易腐烂的一处（改代次表的人不会想到
 * 去改一行 shell 注释）。认不出来的写法返回 `null` ⇒ 判红并报"换了写法"，不猜。
 */
function chineseNumber(text: string): number | null {
  if (/^\d+$/.test(text)) return Number(text);
  const DIGITS: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (/^[一二三四五六七八九]$/.test(text)) return DIGITS[text];
  const tens = /^([一二三四五六七八九])?十([一二三四五六七八九])?$/.exec(text);
  if (tens !== null) {
    const hi = tens[1] === undefined ? 1 : DIGITS[tens[1]];
    const lo = tens[2] === undefined ? 0 : DIGITS[tens[2]];
    return hi * 10 + lo;
  }
  return null;
}

function checkGenerationCountClaims(): void {
  const expected = String(GENERATION_IDS.length);
  for (const claim of GENERATION_COUNT_CLAIMS) {
    if (!existsSync(join(ROOT, claim.file))) {
      check(`「N 个代次」：${claim.what}`, false, `${claim.file} 不存在`);
      continue;
    }
    const text = read(claim.file);
    // `matchAll` 要求 g 标志；这里显式重建，免得依赖字面量里恰好写了 g。
    const hits = [...text.matchAll(new RegExp(claim.re.source, `${claim.re.flags.includes('g') ? '' : 'g'}${claim.re.flags}`))];
    if (hits.length !== 1) {
      check(
        `「N 个代次」：${claim.what}`,
        false,
        `${claim.file} 里命中 ${hits.length} 次（应当恰好 1 次）——句子被删、被改写、或被复制成了两处`,
      );
      continue;
    }
    const found = hits[0]?.[1] ?? '';
    if (claim.numeric === true) {
      const value = chineseNumber(found);
      check(
        `「N 个代次」：${claim.what} == ${expected}`,
        value !== null && String(value) === expected,
        value === null
          ? `${claim.file} 里写的是「${found}」，认不出是哪一代次 —— 换写法了就同步改这张表`
          : `${claim.file} 写的是「${found}」代（= ${value}），代次台账是 ${expected} 代`,
      );
      continue;
    }
    check(
      `「N 个代次」：${claim.what} == ${expected}`,
      found === expected,
      `${claim.file} 写的是 ${found}，代次台账是 ${expected} 代`,
    );
  }
}

// ---------------------------------------------------------------------------
// ⑤ engines.dsh == 推导值
// ---------------------------------------------------------------------------

function checkEngines(): void {
  const pkg = JSON.parse(read('package.json')) as { engines?: { dsh?: string } };
  const actual = pkg.engines?.dsh ?? '';
  const expected = enginesDshRange();
  check(
    'package.json 的 engines.dsh == declaration.ts 的推导值',
    actual === expected,
    actual === expected ? undefined : [
      `package.json：${actual}`,
      `推导值　　：${expected}`,
      '修法：node --experimental-strip-types scripts/sync-declaration.ts（别手抄）',
    ].join('\n'),
  );
}

// ---------------------------------------------------------------------------
// 跑
// ---------------------------------------------------------------------------

console.log('check:release —— 发版台账一致性');
console.log(`代次台账：${GENERATION_IDS.length} 代（${GENERATION_IDS[0]} … ${GENERATION_IDS.at(-1)}）\n`);

checkChangelog();
checkBadges();
checkVerificationLedger();
checkGenerationCountClaims();
checkEngines();

console.log('');
if (failed === 0) {
  console.log(`✅ check:release：台账自洽（${GENERATION_IDS.length} 代）`);
} else {
  console.log(`❌ check:release：${failed} 处漂了 —— ${problems.join('；')}`);
}
process.exit(failed === 0 ? 0 : 1);