#!/usr/bin/env node
/**
 * 发版前的命令面总闸（Gitea #271）：把散在各处的闸按**依赖顺序**串成一条，
 * 跑完再一张表报出来。
 *
 * ## 为什么需要它
 *
 * 本仓的闸已经有二十几道，但它们的入口散在 package.json 的 scripts、
 * `docs/verification.md` 的「复跑」小节、以及各人的肌肉记忆里。发版前要跑哪些、
 * 按什么顺序跑，没有任何一处能机械核对 —— 于是「跑过」全凭记得。
 * 本脚本就是那份清单的**可执行形态**：七组闸、固定顺序、一张汇总表。
 *
 * ## 四条设计约束（都是本仓踩过的）
 *
 *  1. **跑完再报**。中途 `process.exit(1)` 的总闸有个坏毛病：第一道红之后，
 *     后面那些闸的状态你一无所知，修完第一道再跑一遍才知道后面还有几道红。
 *     本脚本把每一道的退出码与判据摘要都收下来，末尾一张表。
 *     ⇒ 「红即停」停的是**同一条命令内部**（一条命令红了，它后面的命令往往建立在
 *     同一个前提上，接着跑只是噪声），不是整轮。
 *  2. **缺失的脚本记 SKIPPED，不判红**。命令若不在 package.json 的 scripts 里
 *     （例：#270 的 `test:unit` 尚未合入 main），记 `SKIPPED(missing)` 进摘要表。
 *     理由：本 PR 要在**今天的 main** 上是绿的，而"今天的 main"与"本 PR 合完之后"
 *     差着两条并行分支。把未合入的键判红＝把自己的绿绑在别人的合入顺序上；
 *     判 SKIPPED＝既不说谎、也不挡路。
 *     ⚠️ 代价要说清：SKIPPED **不是通过**。它是摘要表里独立的一格，
 *     #270 合入之后它会自己变成一行真读数。
 *  3. **每条命令带自己的基线**。`type-surface` 今天退 1（7 代 TS2742，pnpm 里
 *     schemastery 双身份，主线上既有）、`gate-matrix` 与 `verify:kernels` 今天退 2
 *     （0.1.2-rc.1 / 0.1.5-rc.3 不导出 evaluator，那两代根本没有准入闸）。
 *     这些不是本 PR 引入的，但也不能假装不存在 ⇒ **比基线差才判红**。
 *     基线写在每条命令上而不是每组上，因为同组的四面基线并不相同
 *     （2 / 2 / 1 / 0）—— 按组取最差会把 overlay-slot 的 0 淹掉。
 *  4. **比基线好也要说**。`IMPROVED` 不判红，但会点名要求把基线收紧，
 *     否则基线会变成一个谁也不敢动的常量（本仓见过：`typecheck:scripts` 的
 *     2806 条错误挂了很久没人问"是不是可以少了"）。
 *
 * ## 退出码
 *
 * | 码 | 含义 |
 * |---|---|
 * | 0 | 没有红（含 `BASELINE` / `IMPROVED` / `SKIPPED` —— 三者都不是红） |
 * | 1 | 有红（任何一条命令比它的基线差，且差在"红"上） |
 * | 2 | 有**新的**未判定（基线是 0 而今天判不了 —— 量具欠了，不是既有形态） |
 *
 * ⇒ 既有的未判定（FACE B、设置写面、两代无 evaluator）**不抬退出码**，
 * 它们在摘要表里单列一栏。这与 `docs/verification.md` 的四条读数纪律同源：
 * 未判定 ≠ 绿，但"已登记的未判定"也不等于失败。
 *
 * ## 用法
 *
 * ```bash
 * npm run verify:all                      # 七组全跑（默认不含 verify:ui，贵）
 * npm run verify:all -- --steps gates    # 只跑某几组
 * npm run verify:all -- --steps shape,gates
 * npm run verify:all -- --steps ui       # 显式开 UI 矩阵（17 代 × 真浏览器）
 * npm run verify:all -- --list           # 只列组名与命令，不跑
 * ```
 *
 * @module dsh-suggest-ghost/scripts/verify-all
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** 一条命令。`npm:<键>` 走 `npm run <键>`，其余按 argv 直跑。 */
type Command =
  | { kind: 'npm'; script: string }
  | { kind: 'exec'; argv: string[] };

interface Step {
  /** 表里显示 what 它是什么。 */
  label: string;
  run: Command;
  /**
   * **这条命令今天实测的退出码**（2026-12-31，17 代台账，本机 127.0.0.1 的
   * `~/dsh-versions` 核树）。比它差才判红；相等记 `BASELINE`；更好记 `IMPROVED`。
   * 不写＝默认 0（全绿才是正常态）。
   */
  baseline?: number;
  /** 基线不是 0 时，写清为什么 —— 这一列会进摘要表，也进 PR 正文。 */
  why?: string;
}

interface Group {
  /** `--steps` 用的短名。 */
  id: string;
  title: string;
  /** 这一组守的是什么（进 `--list`）。 */
  why: string;
  steps: Step[];
  /** 默认不跑（贵），只有 `--steps` 显式点名才跑。 */
  optIn?: boolean;
}

const NODE = process.execPath;
const STRIP = '--experimental-strip-types';
const exec = (...argv: string[]): Step['run'] => ({ kind: 'exec', argv: [NODE, ...argv] });
const npm = (script: string): Step['run'] => ({ kind: 'npm', script });

const GROUPS: Group[] = [
  {
    id: 'decl',
    title: '① 声明面与代次表同源',
    why: 'engines.dsh 与 6 枚 peer 都由 generations.ts 推导；跑完 sync 之后 package.json 必须逐字不变',
    steps: [
      { label: 'sync-declaration --check', run: exec(STRIP, 'scripts/sync-declaration.ts', '--check') },
    ],
  },
  {
    id: 'ceiling',
    title: '② 声明面方向闸',
    why: 'declaration-ceiling-smoke：同源 / 枚数 / 台账全覆盖 / 顶段上界四条断言',
    steps: [
      { label: 'declaration-ceiling-smoke', run: exec(STRIP, 'scripts/declaration-ceiling-smoke.ts') },
    ],
  },
  {
    id: 'shape',
    title: '③ 探针格表与代次表逐格对齐',
    why: 'kernel-compat-shape-smoke 真表 + --self-test 8 条注入（闸坏了要能看出来）',
    steps: [
      { label: 'kernel-compat-shape-smoke', run: exec(STRIP, 'scripts/kernel-compat-shape-smoke.ts') },
      { label: 'kernel-compat-shape-smoke --self-test', run: exec(STRIP, 'scripts/kernel-compat-shape-smoke.ts', '--self-test') },
    ],
  },
  {
    id: 'gates',
    title: '④ 四面（装配 / 准入 / 类型 / 槽位）',
    why: 'verify:kernels + gate-matrix + type-surface + verify:overlay-slot',
    steps: [
      {
        label: 'verify:kernels',
        run: npm('verify:kernels'),
        baseline: 2,
        why: '准入门禁分面有 2 代未判定：0.1.2-rc.1 / 0.1.5-rc.3 的 dsh-app-boot 不导出 evaluatePluginCompatibility，那两代根本没有准入闸',
      },
      {
        label: 'gate-matrix',
        run: exec(STRIP, 'scripts/cross-kernel/gate-matrix.ts'),
        baseline: 2,
        why: '同上两代未判定（verify:kernels 内部就是调它，退出码同因）',
      },
      {
        label: 'type-surface',
        run: exec('scripts/cross-kernel/type-surface.ts'),
        baseline: 1,
        why: 'FACE A：7 代各 2 条 TS2742（schemastery 在 pnpm 树里双身份），主线上既有、非某一代引入；FACE B 另有 1 代未判定（宿主 web-frontend 产物不可用）',
      },
      { label: 'verify:overlay-slot', run: npm('verify:overlay-slot') },
    ],
  },
  {
    id: 'tests',
    title: '⑤ 单测与冒烟',
    why: 'test:unit（#270）+ test:smoke（97 段链）',
    steps: [
      { label: 'test:unit', run: npm('test:unit') },
      { label: 'test:smoke', run: npm('test:smoke') },
    ],
  },
  {
    id: 'ledger',
    title: '⑥ 台账与提交纪律',
    why: 'artifact-freshness + commit-msg-gate --range origin/main..HEAD + gitignore-check',
    steps: [
      // 带 --strict：不带它时本脚本恒退 0（只打印信息），放进总闸就是一格装饰。
      // `check:loop` 用的是不带的那个形态 —— 那里要的是看一眼，这里是判得出红。
      { label: 'artifact-freshness --strict', run: exec('scripts/artifact-freshness.ts', '--strict') },
      { label: 'commit-msg-gate --range origin/main..HEAD', run: exec('scripts/commit-msg-gate.ts', '--range', 'origin/main..HEAD') },
      { label: 'gitignore-check', run: exec('scripts/gitignore-check.ts') },
    ],
  },
  {
    id: 'badge',
    title: '⑦ README 徽章看守',
    why: 'readme-badge-smoke：两份 README 的 version 与 DSH 徽章范围对上真相源',
    steps: [
      { label: 'readme-badge-smoke', run: exec(STRIP, 'scripts/readme-badge-smoke.ts') },
    ],
  },
  {
    id: 'ui',
    title: '⑧ UI 矩阵（贵，默认不跑）',
    why: 'verify:ui：17 代 × 真浏览器截图矩阵（#269）',
    optIn: true,
    steps: [
      { label: 'verify:ui', run: npm('verify:ui') },
    ],
  },
];

// ---------------------------------------------------------------------------
// 参数
// ---------------------------------------------------------------------------

const argv = process.argv.slice(2);

function flagValue(name: string): string | null {
  const inline = argv.find((a) => a.startsWith(`--${name}=`));
  if (inline !== undefined) return inline.slice(name.length + 3);
  const i = argv.indexOf(`--${name}`);
  if (i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) return argv[i + 1];
  return null;
}

const stepsArg = flagValue('steps');
const wanted = stepsArg === null
  ? GROUPS.filter((g) => !g.optIn).map((g) => g.id)
  : stepsArg.split(',').map((s) => s.trim()).filter(Boolean);

const unknown = wanted.filter((id) => !GROUPS.some((g) => g.id === id));
if (unknown.length > 0) {
  console.error(`❌ verify:all 不认识这些组：${unknown.join(', ')}`);
  console.error(`   可用：${GROUPS.map((g) => g.id).join(', ')}`);
  process.exit(2);
}

const selected = GROUPS.filter((g) => wanted.includes(g.id));

/** 严重度序：0 绿 < 2 未判定 < 1 红。**红压过未判定**（与 verify-across-kernels 同口径）。 */
const severity = (code: number): number => (code === 0 ? 0 : code === 2 ? 1 : 2);

/**
 * 一条命令的判定。**纯函数**：不 spawn、不读盘，于是 `--self-test` 能在不起任何子进程的
 * 情况下证伪它（本仓的教义：闸坏了要能看出来，否则「全绿」可能只是闸没在跑）。
 *
 * @param present 这条命令的 npm 键在 package.json 里存不存在（不存在 ⇒ 并行分支未合）。
 * @param code    实跑退出码；`present` 为假时忽略。
 * @param baseline 该命令今天实测的退出码（缺省 0）。
 */
export function decide(present: boolean, code: number, baseline = 0): string {
  if (!present) return 'SKIPPED(missing)';
  const w = severity(code);
  const b = severity(baseline);
  if (w > b) return code === 1 ? 'RED' : 'UNDETERMINED';
  if (w < b) return 'IMPROVED';
  return code === 0 ? 'PASS' : 'BASELINE';
}

if (argv.includes('--list')) {
  console.log(`verify:all —— ${selected.length} 组：`);
  for (const g of selected) {
    console.log(`\n  ${g.id}  ${g.title}${g.optIn ? '（默认不跑）' : ''}`);
    console.log(`    守：${g.why}`);
    for (const s of g.steps) {
      const cmd = s.run.kind === 'npm' ? `npm run ${s.run.script}` : s.run.argv.slice(1).join(' ');
      const base = s.baseline === undefined ? '' : `  基线 ${s.baseline}${s.why ? ` —— ${s.why}` : ''}`;
      console.log(`    · ${s.label}：${cmd}${base}`);
    }
  }
  process.exit(0);
}

if (argv.includes('--self-test')) {
  // 六条注入，每条对应 decide() 的一个分支。任一条不过 ⇒ 这道总闸的判定本身坏了，
  // 而"判定坏了"在汇总表里长得与"全绿"一样 —— 那正是本自证要挡的。
  const cases: Array<{ what: string; got: string; want: string }> = [
    { what: '基线 0 实跑 0 ⇒ PASS', got: decide(true, 0, 0), want: 'PASS' },
    { what: '基线 0 实跑 1 ⇒ RED（比基线差）', got: decide(true, 1, 0), want: 'RED' },
    { what: '基线 0 实跑 2 ⇒ UNDETERMINED（新的未判定）', got: decide(true, 2, 0), want: 'UNDETERMINED' },
    { what: '基线 2 实跑 2 ⇒ BASELINE（既有未判定不判红）', got: decide(true, 2, 2), want: 'BASELINE' },
    { what: '基线 1 实跑 0 ⇒ IMPROVED（变好要点名）', got: decide(true, 0, 1), want: 'IMPROVED' },
    { what: '键不存在 ⇒ SKIPPED(missing)，与退出码无关', got: decide(false, 1, 0), want: 'SKIPPED(missing)' },
  ];
  let bad = 0;
  for (const c of cases) {
    if (c.got === c.want) {
      console.log(`  ✓ ${c.what}`);
    } else {
      bad += 1;
      console.error(`  ✗ ${c.what}：得到 ${c.got}，应当是 ${c.want}`);
    }
  }
  console.log(bad === 0 ? '\n✅ verify-all --self-test：6 条注入全部符合预期' : `\n❌ ${bad} 条不符`);
  process.exit(bad === 0 ? 0 : 1);
}

// ---------------------------------------------------------------------------
// 执行
// ----------------------------------------------------------------

/** 从一段输出里挑一行当判据摘要：优先本脚本认识的几类汇总行。 */
function summarize(text: string): string {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const patterns = [/^EXIT \d+/, /^汇总：/, /^合计：/, /^exit=\d+/, /^✅/, /^❌/, /^⚠/];
  for (const re of patterns) {
    const hit = [...lines].reverse().find((l) => re.test(l));
    if (hit !== undefined) return hit.slice(0, 110);
  }
  return (lines.at(-1) ?? '(无输出)').slice(0, 110);
}

interface Row {
  group: string;
  label: string;
  /** `PASS` / `BASELINE` / `IMPROVED` / `RED` / `UNDETERMINED` / `SKIPPED(missing)` */
  verdict: string;
  exit: number | null;
  baseline: number;
  why: string;
  detail: string;
}

const rows: Row[] = [];
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
const npmScripts = pkg.scripts ?? {};

for (const group of selected) {
  process.stdout.write(`\n━━ ${group.title}（${group.id}）\n`);
  let groupStopped = false;

  for (const step of group.steps) {
    const baseline = step.baseline ?? 0;

    if (step.run.kind === 'npm' && npmScripts[step.run.script] === undefined) {
      // 关键容错：脚本还没合进 package.json（并行分支未合）⇒ SKIPPED，不判红。
      console.log(`   · ${step.label} → SKIPPED(missing)：package.json 里没有「${step.run.script}」这个键`);
      rows.push({
        group: group.id, label: step.label, verdict: 'SKIPPED(missing)',
        exit: null, baseline, why: step.why ?? '', detail: `package.json 缺「${step.run.script}」键`,
      });
      continue;
    }

    if (groupStopped) {
      console.log(`   · ${step.label} → SKIPPED(前置红了)`);
      rows.push({
        group: group.id, label: step.label, verdict: 'SKIPPED(前置红了)',
        exit: null, baseline, why: step.why ?? '', detail: '同组前一条命令红了，没跑',
      });
      continue;
    }

    // 判别联合要用**同一个绑定**收窄：先存进 `run`，再在两个分支里各读各的字段。
    // 写成 `isNpm ? … : step.run.argv` 时 TS 不会把 `isNpm` 回推到 `step.run` 上。
    const run = step.run;
    const spawnOpts = { cwd: ROOT, encoding: 'utf8', timeout: 45 * 60_000 } as const;
    const r = run.kind === 'npm'
      ? spawnSync('npm', ['run', run.script], spawnOpts)
      : spawnSync(run.argv[0], run.argv.slice(1), spawnOpts);
    const code = r.status ?? (r.signal === null ? 2 : 128);
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    const summary = summarize(out);
    console.log(`   · ${step.label} → exit ${code}${summary ? `：${summary}` : ''}`);

    const verdict = decide(true, code, baseline);

    rows.push({
      group: group.id, label: step.label, verdict, exit: code, baseline,
      why: step.why ?? '', detail: summary || '(无输出)',
    });

    // 红即停：本组后面那些命令建立在同一个前提上。
    if (verdict === 'RED') groupStopped = true;
  }
}

// ---------------------------------------------------------------------------
// 汇总表
// ---------------------------------------------------------------------------

/** 中文按两列宽算，否则表格对不齐。 */
const pad = (s: string, n: number): string => {
  const width = [...s].reduce((w, ch) => w + (/[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 2 : 1), 0);
  return s + ' '.repeat(Math.max(0, n - width));
};

console.log('\n' + '═'.repeat(124));
console.log('verify:all 汇总');
console.log('═'.repeat(124));
console.log(`${pad('组', 8)}${pad('命令', 40)}${pad('判定', 16)}${pad('exit', 6)}${pad('基线', 6)}判据摘要`);
console.log('─'.repeat(124));
for (const r of rows) {
  console.log(`${pad(r.group, 8)}${pad(r.label, 40)}${pad(r.verdict, 16)}${pad(String(r.exit ?? '—'), 6)}${pad(String(r.baseline), 6)}${r.detail}`);
}
console.log('═'.repeat(124));

const red = rows.filter((r) => r.verdict === 'RED');
const undet = rows.filter((r) => r.verdict === 'UNDETERMINED');
const improved = rows.filter((r) => r.verdict === 'IMPROVED');
const baselineRows = rows.filter((r) => r.verdict === 'BASELINE');
const skipped = rows.filter((r) => r.verdict.startsWith('SKIPPED'));

console.log(`\n红 ${red.length} / 新未判定 ${undet.length} / 既有未判定 ${baselineRows.length} / 变好 ${improved.length} / 跳过 ${skipped.length}`);

if (baselineRows.length > 0) {
  console.log('\n既有未判定（不是本次的账，但也没假装它是绿）：');
  for (const r of baselineRows) {
    console.log(`  · ${r.label}（exit ${r.exit}）：${r.why || r.detail}`);
  }
}
if (red.length > 0) {
  console.log('\n红：');
  for (const r of red) console.log(`  · ${r.label}（exit ${r.exit}，基线 ${r.baseline}）：${r.detail}`);
}
if (undet.length > 0) {
  console.log('\n新未判定（基线本来是 0，今天判不了了 —— 量具欠了）：');
  for (const r of undet) console.log(`  · ${r.label}（exit ${r.exit}）：${r.detail}`);
}
if (improved.length > 0) {
  console.log(`\n比基线好（把 baseline 收紧，否则它会变成没人敢动的常量）：${improved.map((r) => r.label).join('、')}`);
}
if (skipped.length > 0) {
  console.log('\n跳过（**不是通过**）：');
  for (const r of skipped) console.log(`  · ${r.label}：${r.detail}`);
}

const exitCode = red.length > 0 ? 1 : undet.length > 0 ? 2 : 0;
console.log(`\nEXIT ${exitCode}（0 全绿 / 1 有红 / 2 有未判定）`);
process.exit(exitCode);