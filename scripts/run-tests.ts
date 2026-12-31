#!/usr/bin/env node
/**
 * `npm run test:unit` 的入口：先把 `tests/*.test.ts` 展开成**显式文件列表**，
 * 再交给 `node --test`。口径移植自 sibling 仓 `dsh-later/scripts/run-tests.ts`，
 * 按本仓需要裁剪（单 pattern、无 `--require-no-skip` 档）。
 *
 * ## 为什么不能直接把 glob 丢给 node --test
 *
 * 展开为空时 `node --test` 照跑不误：打印 `# tests 0 / # pass 0` 并以 **0** 退出。
 * 于是「pattern 打错」「tests/ 目录没被 checkout」「测试文件整体改名」这类事故
 * 在 CI 上表现为一条绿色测试步骤：门禁什么都没跑，却宣布通过。判空必须自己做。
 *
 * ## 三条断言（缺一条例子就还能空跑）
 *  1. 展开零匹配 → throw，根本不启动 `node --test`，退出码 1；
 *  2. 传播 `node --test` 的退出码（不翻译，免得把「子进程崩了」抹成一个通用 1）；
 *  3. 从子进程 stdout 解析 pass 计数：解析不出来，或 exit 0 而 `pass` 为 0，都算失败。
 *     第 1 条挡住了「文件名不匹配」，第 3 条挡住「匹配到了但一条用例都没跑起来」。
 *
 * 三条断言各有一条注入用例证明可证伪（`tests/run-tests.test.ts`，照
 * `kernel-compat-shape-smoke.ts --self-test` 的风格：闸坏了与码坏了必须能区分）。
 *
 * ## reporter 选择
 * 子进程的 stdout 是本脚本的管道（第 3 条断言要读它），node 会因此自动改用 tap。
 * 为了不把本地终端里的可读输出弄丢，这里显式按父进程是否 TTY 选 spec/tap，
 * 与改动前的观感一致。输出逐块转发给 process.stdout。
 *
 * 用法：
 *   npm run test:unit
 *   node --experimental-strip-types scripts/run-tests.ts
 *   node --experimental-strip-types scripts/run-tests.ts --pattern 'tests/hotness-*.test.ts'
 *   node --experimental-strip-types scripts/run-tests.ts -- --test-name-pattern='hotness'
 *
 * 退出码：0 全绿；1 本脚本的判空/判数不通过、子进程被信号打断、或 node --test 本身退 1；
 * 其余原样沿用 node --test 的退出码。
 *
 * @module dsh-suggest-ghost/scripts/run-tests
 */

import { spawn } from 'node:child_process';
import { readdirSync, statSync, type Dirent } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 默认展开的 pattern（相对仓库根）。 */
export const DEFAULT_PATTERN = 'tests/*.test.ts';

/** 零匹配专用错误：测试要 `assert.throws(..., NoTestFilesError)`，不该靠 message 子串认它。 */
export class NoTestFilesError extends Error {
  /** 没匹配到任何东西的 pattern。 */
  readonly pattern: string;
  /** 展开时用的仓库根。 */
  readonly cwd: string;
  constructor(pattern: string, cwd: string) {
    super(`run-tests: pattern "${pattern}" 在 ${cwd} 下匹配到 0 个测试文件。`);
    this.name = 'NoTestFilesError';
    this.pattern = pattern;
    this.cwd = cwd;
  }
}

/**
 * 把单个路径段编译成 RegExp：`*` → 同段任意字符、`?` → 同段一个字符，其余按字面转义。
 * 段内不跨 `/`，所以 `tests/*` 不会吃到 `tests/helpers/x`。
 */
function segmentToRegExp(segment: string): RegExp {
  let source = '';
  for (const ch of segment) {
    if (ch === '*') source += '[^/]*';
    else if (ch === '?') source += '[^/]';
    else source += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`);
}

/** 目录条目是否是「可以当文件收下来」（含指向文件的符号链接）。 */
function isFileLike(dirAbs: string, entry: Dirent): boolean {
  if (entry.isFile()) return true;
  if (!entry.isSymbolicLink()) return false;
  try {
    return statSync(join(dirAbs, entry.name)).isFile();
  } catch {
    return false; // 断链
  }
}

/** 目录条目是否可以下钻。 */
function isDescendable(dirAbs: string, entry: Dirent): boolean {
  if (entry.isDirectory()) return true;
  if (!entry.isSymbolicLink()) return false;
  try {
    return statSync(join(dirAbs, entry.name)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * 展开 pattern → 排序后的相对路径列表（这就是传给 node --test 的显式文件列表）。
 *
 * 不走 shell glob：shell 展开的零结果有两种流派（原样传 vs 报错），npm 又可能换 shell，
 * 把判空的确定性建在 shell 行为上，等于把门禁挂在别人的兼容性上。
 *
 * @param pattern - 相对 cwd 的 glob（段内 `*` / `?`）。
 * @param cwd - 仓库根，默认 `process.cwd()`。
 * @throws {NoTestFilesError} 零匹配时。空列表继续跑 = 一条会空跑的绿色门禁。
 */
export function expandTestFiles(pattern: string = DEFAULT_PATTERN, cwd: string = process.cwd()): string[] {
  const segments = String(pattern).split('/').filter((s) => s !== '' && s !== '.');
  const acc: string[] = [];

  const collect = (relDir: string, segs: readonly string[]): void => {
    const [head, ...rest] = segs;
    if (head === undefined) return;
    const dirAbs = relDir === '' ? cwd : join(cwd, relDir);
    let entries: Dirent[];
    try {
      entries = readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return; // 目录不存在 → 就是零匹配，由调用方报错
    }
    if (head === '**') {
      if (rest.length > 0) collect(relDir, rest);
      for (const entry of entries) {
        if (!isDescendable(dirAbs, entry)) continue;
        collect(relDir === '' ? entry.name : `${relDir}/${entry.name}`, segs);
      }
      return;
    }
    const re = segmentToRegExp(head);
    for (const entry of entries) {
      if (!re.test(entry.name)) continue;
      const rel = relDir === '' ? entry.name : `${relDir}/${entry.name}`;
      if (rest.length === 0) {
        if (isFileLike(dirAbs, entry)) acc.push(rel);
      } else if (isDescendable(dirAbs, entry)) {
        collect(rel, rest);
      }
    }
  };

  collect('', segments);
  const files = [...new Set(acc)].sort();
  if (files.length === 0) throw new NoTestFilesError(String(pattern), cwd);
  return files;
}

/** {@link parseSummary} 的读数（任何一项解析不到就是 `undefined`）。 */
export interface TestSummary {
  /** 用例数。 */
  tests: number | undefined;
  /** 通过数。 */
  pass: number | undefined;
  /** 失败数。 */
  fail: number | undefined;
  /** 跳过数。 */
  skipped: number | undefined;
}

/**
 * 从 node --test 的输出里取汇总计数。
 *
 * 两种 reporter 的汇总行分别是 `# pass 620`（tap）与 `ℹ pass 620`（spec）；先剥 ANSI。
 * **取最后一次出现**：汇总块在输出末尾，中间可能被失败用例的源码片段顶掉第一次的位置。
 * 取不到就返回 undefined，由调用方判红：解析失败也放行等于把第 3 条断言又打开。
 */
export function parseSummary(text: string | null | undefined): TestSummary {
  const clean = String(text ?? '').replace(/\u001b\[[0-9;]*m/g, '');
  const pick = (label: string): number | undefined => {
    const matches = [...clean.matchAll(new RegExp(`(?:#|ℹ)\\s+${label}\\s+(\\d+)`, 'g'))];
    const last = matches[matches.length - 1];
    return last === undefined ? undefined : Number(last[1]);
  };
  return { tests: pick('tests'), pass: pick('pass'), fail: pick('fail'), skipped: pick('skipped') };
}

/** 门禁结论：ok 与「不放行时的一句话原因」。 */
export interface GateVerdict {
  readonly ok: boolean;
  readonly reason: string | null;
}

/**
 * 三条断言的汇合点（纯函数，注入用例直接喂它）：
 *  - 信号打断 ⇒ 红；
 *  - 子进程非零退出 ⇒ 红（退出码原样传播，见 main 的返回值计算）；
 *  - 解析不到 pass 计数 ⇒ 红；
 *  - exit 0 而 pass 0 ⇒ 红（空跑）。
 */
export function decideGate(summary: TestSummary | undefined, status: number | null, signal: string | null): GateVerdict {
  if (signal !== null) return { ok: false, reason: `node --test 被信号打断（${signal}），按失败处理。` };
  if (status !== 0) return { ok: false, reason: `node --test 退出码 ${status}。` };
  if (summary === undefined || typeof summary.pass !== 'number') {
    return { ok: false, reason: '解析不到 pass 计数：无法确认「真的跑过用例」的门禁，不放行。' };
  }
  if (summary.pass === 0) {
    return { ok: false, reason: `退出码 0 但 pass 0 / fail ${summary.fail ?? '?'}：等价于空跑，不放行。` };
  }
  return { ok: true, reason: null };
}

/** {@link runTests} 的可选项。 */
export interface RunTestsOptions {
  /** glob；默认 {@link DEFAULT_PATTERN}。 */
  pattern?: string;
  /** 仓库根。 */
  cwd?: string;
  /** 追加给 node --test 的参数（插在文件列表之前）。 */
  extraArgs?: string[];
  /** 注入点（测试用）：代替真 spawn。 */
  spawnFn?: typeof spawn;
  /** 不向 process.stdout 转发（测试用）。 */
  quiet?: boolean;
}

/** {@link runTests} 的结论。 */
export interface RunTestsResult {
  /** 实际展开出的测试文件（相对 cwd）。 */
  files: string[];
  /** 子进程退出码。 */
  status: number | null;
  /** 子进程收到的信号。 */
  signal: string | null;
  /** 起子进程失败时的错误。 */
  error: Error | null;
  /** 子进程 stdout 全文（判定 pass 计数就看它）。 */
  output: string;
  /** 从 output 解析出的汇总（解析不到则为 undefined 字段）。 */
  summary: TestSummary;
}

/**
 * 展开 + 起 `node --test` + 逐块转发 stdout。
 * @throws {NoTestFilesError} 展开零匹配（此时不会起子进程）。
 */
export async function runTests(options: RunTestsOptions = {}): Promise<RunTestsResult> {
  const {
    pattern = DEFAULT_PATTERN,
    cwd = process.cwd(),
    extraArgs = [],
    spawnFn = spawn,
    quiet = false,
  } = options;

  const files = expandTestFiles(pattern, cwd);
  const reporter = process.stdout.isTTY ? 'spec' : 'tap';
  // NODE_TEST_CONTEXT 标记「本进程是 test runner spawn 出来的子进程」。带着它再跑一轮
  // 全量测试，node 会跳过文件加载并以 0 退出且不产出汇总——空跑却长得像成功。清掉它。
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawnFn(process.execPath, ['--test', `--test-reporter=${reporter}`, ...extraArgs, ...files], {
    cwd,
    env,
    // stdout 必须是 pipe：第 3 条断言要读它。stderr 交回终端（失败堆栈不该被我们吞成字符串）。
    stdio: ['inherit', 'pipe', 'inherit'],
  });

  const chunks: Buffer[] = [];
  child.stdout.on('data', (chunk: Buffer) => {
    chunks.push(chunk);
    if (!quiet) process.stdout.write(chunk);
  });

  const { status, signal, error } = await new Promise<{
    status: number | null;
    signal: string | null;
    error: Error | null;
  }>((settle) => {
    child.once('error', (err: Error) => settle({ status: null, signal: null, error: err }));
    child.once('close', (code: number | null, sig: string | null) => settle({ status: code, signal: sig, error: null }));
  });

  const output = Buffer.concat(chunks).toString('utf8');
  return { files, status, signal, error, output, summary: parseSummary(output) };
}

/**
 * CLI 入口。`--pattern <glob>` 换展开用的 pattern；`--` 之后的参数原样转交 node --test。
 * @returns 退出码。
 */
export async function main(argv: readonly string[] = []): Promise<number> {
  let head = [...argv];
  let extraArgs: string[] = [];
  const dashIndex = head.indexOf('--');
  if (dashIndex >= 0) {
    extraArgs = head.slice(dashIndex + 1);
    head = head.slice(0, dashIndex);
  }
  let pattern = DEFAULT_PATTERN;
  const patternIndex = head.indexOf('--pattern');
  if (patternIndex >= 0) {
    const given = head[patternIndex + 1];
    if (given === undefined) {
      console.error('❌ --pattern 后面要跟上 glob（例：--pattern "tests/hotness-*.test.ts"）。');
      return 1;
    }
    pattern = given;
    head = head.filter((_, i) => i !== patternIndex && i !== patternIndex + 1);
  }
  // 剩下的参数一律转交 node --test，别静默吞掉：悄悄忽略「--paltern」这种手滑，
  // 等于让调用方以为跑的是自己指定的那个子集。
  extraArgs = [...head, ...extraArgs];

  let run: RunTestsResult;
  try {
    run = await runTests({ pattern, extraArgs });
  } catch (error) {
    if (error instanceof NoTestFilesError) {
      console.error(`❌ ${error.message}`);
      console.error('   这不是「没有失败的测试」，是「一条测试都没跑」。node --test 在零匹配时');
      console.error('   以 0 退出（实测 `# tests 0` / exit 0），所以判空只能留在这里。');
      console.error(`   检查 tests/ 是否存在、pattern 是否写错（默认 ${DEFAULT_PATTERN}）。`);
      return 1;
    }
    throw error;
  }

  if (run.error !== null) {
    console.error(`❌ 无法启动 node --test：${run.error.message}`);
    return 1;
  }

  const verdict = decideGate(run.summary.pass === undefined ? undefined : run.summary, run.status, run.signal);
  if (!verdict.ok) {
    console.error(`❌ ${verdict.reason}`);
    // 子进程自己退了非零码就原样传播；「退出码 0 但判红」的几支统一退 1。
    return run.status !== null && run.status !== 0 ? run.status : 1;
  }

  // 结论行写 stderr：stdout 保持 node --test 的原样输出，下游工具还能直接 grep `# pass`。
  console.error(
    `run-tests: ${run.files.length} 个文件，pass ${run.summary.pass} / fail ${run.summary.fail ?? '?'} / `
    + `skipped ${run.summary.skipped ?? '?'}（node --test 退出码 ${run.status}）`,
  );
  return run.status ?? 1;
}

// 只在被当作脚本直接运行时执行 main；import 时保持纯函数（tests/run-tests.test.ts 要
// import expandTestFiles / parseSummary / decideGate / runTests 做注入断言）。
const thisFile = fileURLToPath(import.meta.url);
const entryArg = process.argv[1];
if (entryArg !== undefined && resolve(entryArg) === thisFile) {
  process.exitCode = await main(process.argv.slice(2));
}