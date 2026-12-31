#!/usr/bin/env node
/**
 * 跨内核代次 **UI 面**矩阵：一条命令把每一代的 GUI 拉起来、取证、拼成一页矩阵。
 *
 *     npm run verify:ui                                        # 跑代次表全部 17 代
 *     npm run verify:ui -- --versions 0.3.0-rc.4,0.4.0-rc.2   # 子集
 *     npm run verify:ui -- --out DIR --evidence docs/cross-kernel-shots
 *
 * 产物（默认 `.verify/ui-matrix/`，已在 .gitignore）：
 *   - `<version>-ghost.png`    幽灵面（gui-round 截的 composer 区域，含真问题那一句）
 *   - `<version>-settings.png` 设置卡面（capture.ts 截）
 *   - `matrix.json`            逐代次读数（判据 + 留痕字段）
 *   - `matrix.html`            点图看原图的一页矩阵（与 matrix.json 同源）
 *
 * ## 分工（聚合而不重写）
 *
 * 单代次的 GUI 驱动**沿用 `scripts/cross-kernel/gui-round.ts`**（弹窗 → 工作区 →
 * 新会话 → 真问题 → 轮询 overlay → 截图 → 设置卡读数 → verdict JSON），本文件只
 * 起沙箱（instance.ts）、补设置面截图与 console 采集（capture.ts）、解析 verdict、
 * 汇总结论。gui-round 单代行为不变（issue #269 的硬要求）。
 *
 * ## 判据（结构性，无像素阈值）
 *
 *  1. 幽灵 overlay：`data-shown=1` 且 `display≠none` 且文本非空（gui-round 的
 *     `steps.ghost.ok`，它轮询的就是这三条）；
 *  2. 设置卡片：`steps.settingsCard.cardShown`（client 两个 inject 在该代次可用）；
 *  3. 控制台零错误：capture 会话的 error/exception，过 `KNOWN_CONSOLE_ERRORS`
 *     白名单（照 dsh-later 的 rowVerdict 口径：已知噪声不算红，但打出来、进 json）。
 *
 * 结论单点 `rowVerdict(row)`：matrix.json / matrix.html / 退出码三处都读它。
 * 退出码：0 全绿 / 1 有红 / 2 有未判定（无红时）。
 *
 * @module dsh-suggest-ghost/scripts/ui-matrix/run
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { GENERATION_IDS, generationById } from '../cross-kernel/generations.ts';
import { captureSurfaces } from './capture.ts';
import { prepareInstance, stopInstance, type InstanceInfo } from './instance.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const argv = process.argv.slice(2);
const opt = (name: string, dflt: string): string => {
  const i = argv.indexOf(`--${name}`);
  const value = i >= 0 ? argv[i + 1] : undefined;
  return value !== undefined ? value : dflt;
};
const OUT = resolve(opt('out', join(ROOT, '.verify', 'ui-matrix')));
const EVIDENCE = opt('evidence', '');
const VERSIONS_ROOT = resolve(opt('versions-root', join(process.env.HOME ?? '', 'dsh-versions')));
const given = (opt('versions', '') || '').split(',').map((s) => s.trim()).filter(Boolean);
const VERSIONS: string[] = given.length > 0 ? given : [...GENERATION_IDS];

/** 一行矩阵的读数（`runMatrix` 的产出，也是 `rowVerdict` / 渲染函数的输入）。 */
export interface MatrixRow {
  /** 代次名。 */
  version: string;
  /** 实例起来没有（起不来 = 未判定，不是红——环境断了不该记在代次账上）。 */
  instanceError?: string;
  /** gui-round 的 verdict JSON 解析失败时的原文尾巴。 */
  parseError?: string;
  /** gui-round 的 `steps.ghost`（{ok, ghost:{exists,shown,display,visible,chars,…}}）。 */
  ghost?: { ok?: boolean; ghost?: Record<string, unknown> };
  /** gui-round 的 `steps.settingsCard.cardShown`。 */
  cardShown?: boolean;
  /** capture 会话的设置卡读数（0.4 的插件页是列表+详情 pane，卡收在折叠项里时
   *  gui-round 的正文判读会误判 false；capture 走搜索框过滤后再判，两边取或）。 */
  cardSeenByCapture?: boolean;
  /** capture 看见设置卡的路径：nav / search / expand（留痕）。 */
  cardVia?: string | null;
  /** gui-round 的 `steps.picker`（工作区选择器读数，留痕）。 */
  picker?: unknown;
  /** gui-round 的 `steps.pickerClosed`（留痕）。 */
  pickerClosed?: unknown;
  /** gui-round 自己的 verdict（PASS/FAIL——只含幽灵一条，比 rowVerdict 宽）。 */
  guiRoundVerdict?: string;
  /** gui-round 各轮 submit 读数留痕（§29.4：不进判据，只留痕）。 */
  submitTrace?: Array<Record<string, unknown>>;
  /** capture 会话控制台 error（含 exception）。 */
  errors?: string[];
  /** capture 会话控制台 warning。 */
  warns?: string[];
  /** capture 会话控制台总条数。 */
  consoleTotal?: number;
  /** 截图名 → 路径。 */
  shots?: Record<string, string>;
  /** 模型路由注入读数。 */
  routing?: Record<string, unknown>;
  /** 其余字段。 */
  [key: string]: unknown;
}

/**
 * 已知的**内核侧**控制台错误：不算它红，但照样打出来、照样进 matrix.json。
 *
 * 纪律照 dsh-later 的 rowVerdict：只收「确认过不是本插件的」那些，每条写下依据；
 * 新代次冒出来的没登记错误一律照红，宁可误报也不要静默放行。
 */
export const KNOWN_CONSOLE_ERRORS: readonly { readonly match: RegExp; readonly why: string }[] = [
  {
    match: /Failed to load resource/i,
    why: '静态资源 404/401（favicon 之类）：老代次少一两个静态文件，不该掩盖真正的 JS 错误（dsh-later 同口径）',
  },
];

/**
 * 把一条错误分成「已知内核侧」与「还要我们负责的」。
 *
 * @param {readonly string[]} errors
 * @returns {{known: string[], unexpected: string[], whys: string[]}}
 */
export function splitConsoleErrors(errors: readonly string[]): {
  known: string[];
  unexpected: string[];
  whys: string[];
} {
  const known: string[] = [];
  const unexpected: string[] = [];
  const whys: string[] = [];
  for (const text of errors) {
    const hit = KNOWN_CONSOLE_ERRORS.find((entry) => entry.match.test(text));
    if (hit === undefined) unexpected.push(text);
    else {
      known.push(text);
      if (!whys.includes(hit.why)) whys.push(hit.why);
    }
  }
  return { known, unexpected, whys };
}

/** 一行的结论。**唯一一份** —— matrix.json、matrix.html、退出码三处都走它。 */
export function rowVerdict(row: MatrixRow): { state: 'PASS' | 'FAIL' | 'UNDET'; bits: string[] } {
  if (row.instanceError !== undefined) {
    return { state: 'UNDET', bits: [`实例未起：${String(row.instanceError).split('\n')[0].slice(0, 160)}`] };
  }
  if (row.parseError !== undefined) {
    return { state: 'UNDET', bits: [`gui-round 读数解析失败：${row.parseError.slice(0, 160)}`] };
  }
  const ghostOk = row.ghost?.ok === true;
  // 设置卡两条读数取或：gui-round 的正文判读在 0.4 的插件页（列表 + 详情 pane、
  // 卡收在「展开其余 N 项」里）会误判 false；capture 走搜索框过滤后再判。
  // 任一读数看见卡即算开——两边都看不见才是真没开。
  const cardOk = row.cardShown === true || row.cardSeenByCapture === true;
  const cardHow = row.cardShown === true ? 'gui-round' : (row.cardSeenByCapture === true ? 'capture' : '');
  const split = splitConsoleErrors(row.errors ?? []);
  const g = row.ghost?.ghost ?? {};
  const bits = [
    `幽灵：${ghostOk ? `在（${String(g.chars ?? '?')} 字符 / display=${String(g.display ?? '?')}）` : '缺'}`,
    `设置卡：${cardOk ? `开（${cardHow}）` : '未开'}`,
    // 已知内核侧的那几条不算红，但也不藏起来——写进同一格，免得「0 错误」变成另一种骗人。
    `控制台错误：${split.unexpected.length}${split.known.length > 0 ? `（另已知内核侧 ${split.known.length}）` : ''}`,
    `警告：${(row.warns ?? []).length}`,
  ];
  for (const why of split.whys) bits.push(`已知内核侧错误：${why}`);
  const pass = ghostOk && cardOk && split.unexpected.length === 0;
  return { state: pass ? 'PASS' : 'FAIL', bits };
}

/**
 * 生成矩阵页（纯函数，能被测试直接调）。
 *
 * @param {readonly MatrixRow[]} rows
 * @param {{title?: string, generatedAt?: string, pluginVersion?: string}} [meta]
 * @returns {string} HTML
 */
export function renderMatrixHtml(rows: readonly MatrixRow[], meta: { title?: string; generatedAt?: string; pluginVersion?: string } = {}): string {
  const cell = (row: MatrixRow, key: string): string => {
    const shot = row.shots?.[key];
    if (shot === undefined || !existsSync(shot)) return '<div class="miss">（未截到）</div>';
    const file = shot.split('/').pop();
    return `<a href="${file}" target="_blank"><img src="${file}" alt="${file}" loading="lazy"></a>`;
  };
  const body = rows.map((row) => {
    const { state, bits } = rowVerdict(row);
    return `
  <tr>
    <th><div class="ver">${row.version}</div><div class="${state === 'PASS' ? 'good' : state === 'FAIL' ? 'bad' : 'warn'}">${state} · ${bits.join('　')}</div></th>
    <td>${cell(row, 'ghost')}</td>
    <td>${cell(row, 'settings')}</td>
  </tr>`;
  }).join('\n');
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>${meta.title ?? 'UI 矩阵'}</title>
<style>
  body { font: 14px/1.55 -apple-system, "Segoe UI", "Noto Sans CJK SC", sans-serif; margin: 28px; color: #1b1b1f; background: #fafaf9; }
  h1 { font-size: 20px; margin: 0 0 6px; }
  .sub { color: #6b6b76; margin-bottom: 18px; max-width: 900px; }
  table { border-collapse: collapse; background: #fff; box-shadow: 0 1px 3px rgba(0,0,0,.08); }
  th, td { border: 1px solid #e6e6ea; padding: 10px; vertical-align: top; }
  thead th { background: #f4f4f5; text-align: left; }
  th { text-align: left; width: 300px; }
  .ver { font: 600 15px ui-monospace, SFMono-Regular, Menlo, monospace; }
  .good { color: #1a7f37; font-size: 12px; margin-top: 4px; }
  .warn { color: #8a4b00; font-size: 12px; margin-top: 4px; }
  .bad { color: #b42318; font-size: 12px; margin-top: 4px; }
  img { width: 460px; display: block; border: 1px solid #ececf1; border-radius: 4px; }
  .miss { width: 460px; height: 120px; display: grid; place-items: center; color: #9a9aa5; background: #f6f6f7; border: 1px dashed #d9d9e0; border-radius: 4px; }
  footer { margin-top: 16px; color: #6b6b76; font-size: 12px; }
</style></head><body>
<h1>${meta.title ?? 'dsh-suggest-ghost · 跨内核代次 UI 矩阵'}</h1>
<div class="sub">每格都是真内核隔离实例 + 真 Chromium + 真模型回合（gui-round 驱动）。判据是结构性的：
幽灵 overlay <code>data-shown=1</code> 且 <code>display≠none</code> 且文本非空；设置卡打开；控制台零错误（已知噪声白名单除外）。
无像素阈值。点图看原图。</div>
<table><thead><tr><th>DSH 代次</th><th>幽灵面（composer 区域）</th><th>设置卡面</th></tr></thead>
<tbody>${body}
</tbody></table>
<footer>生成时间：${meta.generatedAt ?? new Date().toLocaleString('zh-CN')} · 插件 ${meta.pluginVersion ?? ''} · 判据单点 rowVerdict（matrix.json / 本页 / 退出码同源）</footer>
</body></html>`;
}

/**
 * 解析 gui-round 的 stdout：`====== gui-round …` 行之后那段缩进 JSON。
 * 扫描器带字符串态（JSON 里有含花括号的正文），深度归零即止。
 *
 * @param {string} stdout
 * @returns {Record<string, unknown> | null}
 */
export function parseGuiRoundJson(stdout: string): Record<string, unknown> | null {
  const lines = stdout.split('\n');
  let start = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trim() === '{') { start = i; break; }
  }
  if (start < 0) return null;
  const text = lines.slice(start).join('\n');
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (escaped) { escaped = false; continue; }
    if (ch === '\\') { inString && (escaped = true); continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try { return JSON.parse(text.slice(0, i + 1)) as Record<string, unknown>; } catch { return null; }
      }
    }
  }
  return null;
}

/** 跑一代：沙箱 → gui-round → capture → 停实例。 */
async function runOne(version: string): Promise<MatrixRow> {
  const row: MatrixRow = { version };
  let inst: InstanceInfo | undefined;
  process.stdout.write(`\n### ${version} … `);
  try {
    inst = await prepareInstance({
      version,
      pluginDir: ROOT,
      outDir: OUT,
      versionsRoot: VERSIONS_ROOT,
      log: (m) => process.stdout.write(`\n  · ${m}`),
    });
    row.routing = { providerInjected: inst.routing.providerInjected, referenceFixed: inst.routing.referenceFixed, undeclared: inst.routing.undeclared };

    // ── gui-round：单代次驱动器（聚合而不重写）──────────────────────────────
    // ⚠️ **不传 --ws**：gui-round 的默认 `~/xk-probe-ws` 是七代实测跑通的那条路；
    //    传 `<home>/ws` 试过一轮（2026-12-31），picker 的目录树看不见点目录里的
    //    工作区 ⇒ composer 停在「Choose workspace」⇒ 三轮问题全打进空气
    //    （`aeAria:"Choose workspace"` / `draft:0`），幽灵必然不出。
    const ghostShot = join(OUT, `${version}-ghost.png`);
    const gr = spawnSync(process.execPath, [
      '--experimental-strip-types', join(ROOT, 'scripts', 'cross-kernel', 'gui-round.ts'),
      '--home', inst.home, '--gen', version, '--shot', ghostShot,
    ], { cwd: ROOT, encoding: 'utf8', timeout: 900_000, maxBuffer: 32 * 1024 * 1024 });
    const parsed = parseGuiRoundJson(gr.stdout ?? '');
    if (parsed === null) {
      row.parseError = `gui-round 没吐出可解析的 verdict JSON（exit ${gr.status}）。stdout 尾：${(gr.stdout ?? '').slice(-400)}`;
    } else {
      const steps = (parsed.steps ?? {}) as Record<string, unknown>;
      row.ghost = steps.ghost as MatrixRow['ghost'];
      const settings = steps.settingsCard as { cardShown?: boolean } | undefined;
      row.cardShown = settings?.cardShown === true;
      // 工作区 picker 的读数留痕：composer 停在「Choose workspace」时，
      // 这两格能一眼看出是 picker 没走完还是代次缺陷（2026-12-31 踩过）。
      row.picker = steps.picker;
      row.pickerClosed = steps.pickerClosed;
      row.guiRoundVerdict = typeof parsed.verdict === 'string' ? parsed.verdict : undefined;
      const rounds = Array.isArray(steps.rounds) ? steps.rounds : [];
      row.submitTrace = rounds.map((r) => {
        const round = r as { ask?: unknown; submit?: unknown; typed?: unknown; ok?: unknown };
        return { ask: round.ask, typed: round.typed, submit: round.submit, ghostOk: round.ok };
      });
      const shot = steps.shot as { file?: string; fullPage?: string } | undefined;
      const ghostPath = shot?.file ?? shot?.fullPage ?? ghostShot;
      row.shots = { ...(row.shots ?? {}), ghost: ghostPath };
    }

    // ── capture：设置卡截图 + console 采集（失败项也要出图，见技能 §5b）──────
    const cap = await captureSurfaces({ url: inst.url, outDir: OUT, version });
    row.shots = { ...(row.shots ?? {}), settings: cap.settingsShot };
    row.errors = cap.errors;
    row.warns = cap.warns;
    row.consoleTotal = cap.consoleTotal;
    row.cardSeenByCapture = cap.cardSeen;
    row.cardVia = cap.cardVia;

    const { state } = rowVerdict(row);
    process.stdout.write(`\n  ⇒ ${state}\n`);
  } catch (error) {
    row.instanceError = error instanceof Error ? error.message : String(error);
    process.stdout.write(`\n  ⇒ UNDET：${row.instanceError.split('\n')[0].slice(0, 160)}\n`);
  } finally {
    if (inst !== undefined) stopInstance(inst.home);
    await new Promise((done) => setTimeout(done, 800));
  }
  return row;
}

/** 逐代次跑一遍（导出便于测试）。 */
export async function runMatrix(versions: readonly string[] = VERSIONS): Promise<MatrixRow[]> {
  mkdirSync(OUT, { recursive: true });
  const rows: MatrixRow[] = [];
  for (const version of versions) {
    if (generationById(version) === undefined) {
      // 代次表是唯一事实来源：不在表里的代次报「未判定」，不静默塞默认值。
      rows.push({ version, instanceError: `不在代次表里（GENERATION_IDS：${GENERATION_IDS.join(', ')}）` });
      continue;
    }
    rows.push(await runOne(version));
  }
  const pluginVersion = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }).version;
  writeFileSync(join(OUT, 'matrix.json'), `${JSON.stringify({
    pluginVersion, versions: [...versions], generatedAt: new Date().toISOString(), rows,
  }, null, 2)}\n`);
  writeFileSync(join(OUT, 'matrix.html'), renderMatrixHtml(rows, { pluginVersion }));
  const states = rows.map((r) => rowVerdict(r).state);
  const nFail = states.filter((s) => s === 'FAIL').length;
  const nUndet = states.filter((s) => s === 'UNDET').length;
  console.log(`\n汇总：通过 ${states.length - nFail - nUndet} / 红 ${nFail} / 未判定 ${nUndet}；矩阵 ${join(OUT, 'matrix.html')}`);
  if (EVIDENCE !== '') {
    const manifest = writeEvidence(rows, resolve(EVIDENCE), pluginVersion);
    console.log(`证据：${manifest}（通过项与失败项成对落仓，文件名带 -PASS/-FAIL/-UNDET）`);
  }
  return rows;
}

/**
 * 落一份**进仓证据**：每代两张图（文件名带判定后缀）+ 一份清单。
 *
 * 「成对」的意思：通过项与失败项都落——只交成功的那几张，等于把「有 N 代有问题」
 * 报成「全部通过」（技能 §5b）。清单把「哪次运行、什么结论、对应哪个文件、文件的
 * sha256」钉在一起；只留图不留口径，过两周就没人说得清那张图跑的是哪一版。
 *
 * @param {readonly MatrixRow[]} rows
 * @param {string} dir - 证据目录。
 * @param {string} pluginVersion
 * @returns {string} 清单路径。
 */
export function writeEvidence(rows: readonly MatrixRow[], dir: string, pluginVersion: string): string {
  mkdirSync(dir, { recursive: true });
  const files: Record<string, { bytes: number; sha256: string }> = {};
  const record = (name: string, path: string | undefined): void => {
    if (path === undefined || !existsSync(path)) return;
    files[name] = { bytes: statSync(path).size, sha256: createHash('sha256').update(readFileSync(path)).digest('hex') };
  };
  const frames = rows.map((row) => {
    const { state, bits } = rowVerdict(row);
    const suffix = state;
    const ghostName = `${row.version}-ghost-${suffix}.png`;
    const settingsName = `${row.version}-settings-${suffix}.png`;
    if (row.shots?.ghost !== undefined && existsSync(row.shots.ghost)) copyFileSync(row.shots.ghost, join(dir, ghostName));
    if (row.shots?.settings !== undefined && existsSync(row.shots.settings)) copyFileSync(row.shots.settings, join(dir, settingsName));
    record(ghostName, row.shots?.ghost);
    record(settingsName, row.shots?.settings);
    return { version: row.version, verdict: state, bits, ghost: ghostName, settings: settingsName };
  });
  const commit = spawnSync('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  const manifest = {
    pluginVersion,
    commit,
    capturedAt: new Date().toISOString(),
    howToRegenerate: 'npm run verify:ui -- --versions <a,b> --evidence docs/cross-kernel-shots（需要 ~/dsh-versions 版本树与 8443 的 qwen4-proxy）',
    verdictSinglePoint: 'rowVerdict（scripts/ui-matrix/run.ts）',
    frames,
    files,
  };
  const manifestPath = join(dir, 'ui-matrix-manifest.json');
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return manifestPath;
}

// 只在被当作脚本运行时执行（import 时保持纯函数，测试要 import rowVerdict / renderMatrixHtml）。
// 入口判定兼容相对路径调用（npm script 给的是相对路径 ⇒ pathToFileURL 按 cwd 解析）。
const invokedDirectly = process.argv[1] !== undefined
  && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  const rows = await runMatrix();
  const states = rows.map((r) => rowVerdict(r).state);
  // 退出码必须用 rowVerdict，不能用「gui-round 起来没有」：verdict 只含幽灵一条，
  // 设置卡或控制台红着而它 PASS 的行，在这里也要红（单点结论的意义）。
  process.exit(states.some((s) => s === 'FAIL') ? 1 : states.some((s) => s === 'UNDET') ? 2 : 0);
}