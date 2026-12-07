#!/usr/bin/env node
/**
 * 冒烟驱动的进程卫生闸（Gitea #231 A）。
 *
 * ## 它解决什么
 *
 * `bash -c "$(node -p "require('./package.json').scripts['test:smoke']")"` 全链 163.1s
 * （2026-12-07 本机实测），其中 60.2s 是**纯空转**：`lib/client.js` 的生成中指示在
 * `src/client/index.ts:2459` 排了一个 `setTimeout(..., PENDING_DEADLINE_MS + 50)`
 * （60s+50ms；`PENDING_DEADLINE_MS` 见 `src/client/index.ts:520`）。那是**产品语义**
 * （指示的硬上限，不许改值），但在离线驱动里没人 await 它 —— `tab-ownership-smoke.mjs`
 * 的判据 3.2s 就跑完，Node 的事件循环却还被这个 60s 定时器按着，进程只能空等到 62.7s。
 *
 * ## 四条判据
 *
 * ### ① 长定时器不占住事件循环
 *
 * 对 **`ms >= 5000` 的 `setTimeout`** 挂 `unref()`。阈值不是随手取的：
 *
 * - **短定时器绝不能 unref**。判据正在取的样（`sleep(40)`、inline trigger 的
 *   60/300/900ms 窗口）全靠它们把事件循环撑住。实测把**所有**定时器 unref 之后，
 *   `tab-ownership` 在 0.12s 就以退出码 13 收场、判据一行没跑 —— 「假绿」比慢 60s
 *   危险得多。⇒ ③④ 是给 ① 配的安全带，不是可选项。
 * - 只挂 `setTimeout`，不动 `setInterval` / `setImmediate`：链上的长周期
 *   `setInterval` 是维持存活的手表，unref 它等于让某个子进程提前咽气。
 * - `handle?.unref?.()` 对浏览器里的 `number` 返回 undefined ⇒ 同一段代码搬进浏览器
 *   也是空操作；但本模块只进离线驱动，产品产物里没有它。
 *
 * ### ② 空转闸 ——「跑完必须退」是可执行判据，不靠人记得看耗时
 *
 * 以 0 退出时，若「最后一次 stdout 写 → 进程真正退出」超过 `IDLE_TAIL_LIMIT_MS`
 * （默认 5000ms）⇒ 判红。改前 `tab-ownership` 这一段实测 **60162ms**；改后全链 85 段
 * 的最大值是 `tab-ownership` 的 601ms，其余 0~9ms（标定读数见 PR）。阈值留在 5s，
 * 两侧差两个数量级，不会误伤「打印完结论再收几百毫秒尾巴」的正常脚本。
 *
 * ### ③ 切断闸 —— 进程退了 ≠ 判据跑完了
 *
 * Node 自己会判：顶层 `await` 没结算而事件循环空了 ⇒ 退出码 13 + stderr 打
 * `Warning: Detected unsettled top-level await at …`。这道闸把这两样都当红
 * （即使进程把退出码改回过 0 也判红）。这是 ① 最危险副作用形态的机器判据，
 * 实测「0.12s 就绿着退出」正是这条路。
 *
 * ### ④ 收尾闸 —— 守卫动过的进程必须自证收尾
 *
 * **挂载口径**：本进程里只要出现过 ≥`LONG_TIMER_UNREF_MS` 的定时器（也就是 ① 真的
 * 动过它），以 0 退出时就必须在 stdout 的尾部窗口里留下一条**结论/汇总行**。
 * 判据形状见 `looksLikeConclusion`：无缩进、不是逐条断言行、且是收尾语或计数汇总。
 *
 * **为什么不是无条件全链**：全链标定（`SMOKE_GUARD_REPORT` 跑一遍 85 段）测出
 * 10 段的成功路径**本来就不打印汇总行** —— `frame-monotonic` / `overlay-growth` /
 * `trace-gate` 那一族以 `process.exit(failed === 0 ? 0 : 1)` 收尾，成功时最后一行是
 * `✓ 载荷不是对象时退回缺省，不抛`。无条件上 = 10 段当场假红，闸会被人一键关掉，
 * 比没有更糟。按「动过长定时器」挂载把口径精确对准 #231 的风险面：**只有制造了
 * 空转/切断风险的进程才多这条义务**，它自带「凭什么让我多这一条」的因果。
 * 附带好处：这条义务自动覆盖将来新加的、会加载 `lib/client.js` 的脚本 —— 它们必然
 * 会建长定时器，于是自动被 ④ 挂上，不需要有人记得去改链。
 *
 * ## 关掉它
 *
 * - `SMOKE_GUARD_ENFORCE=0`：只观测不判红（标定用）。
 * - `SMOKE_GUARD_NO_UNREF=1`：不挂 unref（量「改前」空转用）。
 * - `SMOKE_GUARD_REPORT=<文件>`：每个进程退出时追加一行 JSON（脚本、退出码、空转毫秒、
 *   长定时器计数、是否挂载 ④、结论行判定、末行原文）。
 * - `SMOKE_GUARD_IDLE_LIMIT_MS=<毫秒>`：改空转阈值。
 * - `SMOKE_GUARD_REQUIRE_CONCLUSION=1`：不给本进程 ④ 的挂载条件，强制挂上（自证用）。
 *
 * ## 适用范围
 *
 * 四条判据都只对**顶层判据脚本**生效：`process.argv[1]` 的文件名要匹配
 * `(smoke|e2e|probe|replay)…​.mjs`。他们自己拉起来的子进程（宿主替身、Chromium 包装、
 * `tsc`、被 `spawn` 的 `dev-sandbox`）一概不碰 —— 那些进程由父进程收掉，本来就没义务
 * 打印汇总；更重要的是 ① 绝不能去 unref **真宿主**的定时器，那是 live 行为。
 */
import { appendFileSync, writeSync } from 'node:fs';

/** 只对这么长的定时器 unref。短定时器是判据正在取的样，不能抽走（见文件头 ①）。 */
export const LONG_TIMER_UNREF_MS = 5000;
/** 打印完结论到退出的允许间隔。改前实测 60162ms；改后全链最大 601ms。 */
export const DEFAULT_IDLE_TAIL_LIMIT_MS = 5000;
/** 回溯多少条 stdout 行找结论行。窗口外的历史不进判（防「上面随便哪行带个通过」）。 */
export const CONCLUSION_SCAN_LINES = 12;

/**
 * 顶层判据脚本的判定（四条判据的适用范围）。
 *
 * 口径是 **`*-smoke.mjs` + 极少数具名例外**，刻意**不**收 `e2e` / `probe` / `replay`：
 *
 * - 那三族里有大量 `await sleep(9000)` / `sleep(13000)` / `sleep(15000)` 的**主动等待**
 *   （`stream-leadtime-measure.mjs`、`cross-kernel/stream-gif*.mjs`、`key-hint-geom-e2e.mjs`）。
 *   给这类定时器 unref 会让事件循环在等待期间空掉 ⇒ 进程提前退出、判据没跑完 ——
 *   正是本模块 ③ 要防的「假绿」，只不过这次是我们自己造的。
 * - 它们还大多需要 `--home` 沙箱或真 Chromium，本来就不在 `test:smoke` 链上。
 *
 * 例外名单里每一项都必须写清「为什么它虽然是 smoke 之外的形态，却仍然要这四条」。
 */
export const ALWAYS_GUARDED = [
  // 它不开长定时器、也不该被 unref（名字里没有 -smoke），但它跑的是守卫自己的注入自证，
  // 需要 ②③④ 的同一口径才能验证「假绿必红」。
  'smoke-guard-selftest.mjs',
];

/** 顶层判据脚本的判定（四条判据的适用范围）。 */
export const isTopLevel = (argv1) => {
  const base = (argv1 ?? '').split('/').pop() ?? '';
  if (base === '') return false;
  return base.endsWith('-smoke.mjs') || ALWAYS_GUARDED.includes(base);
};

/** 逐条断言行：`✅ [PASS] …` / `❌ [FAIL] …` / `⚪ [NOT-COVERED] …` / `🔴 [BASELINE-RED] …` / `  ✓ …` / `  ✗ …`。 */
const ITEMIZED_RE = /\[(PASS|FAIL|NOT-COVERED|BASELINE-RED)\]|^\s*[✓✗]\s|^\s*[-•]\s/;
/** 产品侧 trace 行（`[dsh-suggest-ghost][ops-trace] …`）不是脚本作者写的收尾语。 */
const TRACE_LINE_RE = /^\s*\[dsh-suggest-ghost\]/;
/** 汇总措辞。每一档都来自链上 85 段**实际**打出来的末行（标定见 PR 读数），不是拍脑袋。 */
const SUMMARY_WORD_RE = /汇总|结果|判定|全绿|passed|成立|无孤儿|没有孤儿|完成|done|通过|放行|全部/;

/**
 * 「这行是脚本自己的收尾」的判据。
 *
 * 三条同时成立才算，全部可机器核对、不依赖审稿：
 *  1. **无缩进** —— 排除逐条断言行（它们普遍带缩进，`  ✓ …`）；
 *  2. **不是逐条断言行** —— `✅ [PASS] …` / `🔴 [BASELINE-RED] …` 这类带三态标记的不收；
 *  3. **是「带落款」的汇总** —— 落款＝本脚本的名字（`✅ foo-smoke: …`），
 *     **或**明确的汇总措辞（`汇总：` / `结果：13 通过, 0 失败` / `… 全部通过`）。
 *
 * 第 3 条的两个分支都来自标定，缺一不可，而且都是被实测逼出来的：
 *
 * - 第一版**只认措辞表**，结果 `✅ hot-throttle-smoke: 合并生效（5 次变化 → 2 次写）…`
 *   这种没有收录措辞的收尾行被判成逐条断言 —— 链第 58 段当场假红。措辞是人写的，
 *   一个词表追不上 85 个脚本各自发明的说法，这条教训是**别去追它**。
 * - 第二版**只认落款**，则 `结果：13 通过, 0 失败`（`stream-hub-smoke`）漏网。
 *
 * 所以判据是「落款 **或** 汇总措辞」，而**不是**二者同时 —— 前者覆盖绝大多数脚本的
 * 实际写法，后者兜住少数只打数字汇总的。
 *
 * 刻意**不**收 `✅` / `PASS` / `✓` 本身：判据脚本逐条打印的就是这些，收它们等于让
 * 「跑到第 3 条就被切断」判绿 —— 那正是这道闸要防的事。
 *
 * 只回溯尾部窗口（`CONCLUSION_SCAN_LINES` 条非 trace 行）⇒ 启动时打印的脚本名横幅
 * 不在窗口里，冒充不了收尾。
 *
 * @param {{ raw: string }} entry 一条 stdout 行（含原始缩进）
 * @param {string} scriptPath 本进程的 `process.argv[1]`
 */
export const looksLikeConclusion = (entry, scriptPath) => {
  const trimmed = entry.raw.trim();
  if (trimmed === '') return false;
  if (/^\s/.test(entry.raw)) return false;
  if (ITEMIZED_RE.test(entry.raw)) return false;
  if (SUMMARY_WORD_RE.test(trimmed)) return true;
  // 落款分支：`foo-smoke.mjs` 全名，以及惯用的 `foo-smoke`（去掉扩展名与 `-smoke` 尾巴）。
  const base = (scriptPath ?? '').split('/').pop() ?? '';
  if (base === '') return false;
  const stem = base.replace(/\.mjs$/, '');
  return trimmed.includes(stem) || (stem.endsWith('-smoke') && trimmed.includes(stem.slice(0, -6)));
};

const MARK = Symbol.for('dsh-suggest-ghost.smoke-guard.v1');

/** 幂等安装（链级预加载 + 脚本内 import 不会互相叠加）。 */
export const install = () => {
  if (globalThis[MARK] !== undefined) return false;
  globalThis[MARK] = true;

  const noUnref = process.env.SMOKE_GUARD_NO_UNREF === '1';
  const enforce = process.env.SMOKE_GUARD_ENFORCE !== '0';
  const idleLimit = Number(process.env.SMOKE_GUARD_IDLE_LIMIT_MS ?? DEFAULT_IDLE_TAIL_LIMIT_MS);
  const requireConclusionEnv = process.env.SMOKE_GUARD_REQUIRE_CONCLUSION;
  const reportPath = process.env.SMOKE_GUARD_REPORT ?? '';
  const topLevel = isTopLevel(process.argv[1]);

  let longTimerCount = 0;
  let unsettledAwait = false;

  // ── ① 长定时器 unref（只碰顶层判据脚本，绝不碰子进程里的真宿主）─────────
  if (topLevel) {
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = function setTimeout(fn, ms, ...rest) {
      if (typeof ms === 'number' && ms >= LONG_TIMER_UNREF_MS) longTimerCount += 1;
      const handle = realSetTimeout(fn, ms, ...rest);
      if (!noUnref && typeof ms === 'number' && ms >= LONG_TIMER_UNREF_MS) handle?.unref?.();
      return handle;
    };
  }

  // ── ③ 的观测点：Node 的 unsettled top-level await 警告写在 stderr ─────
  const realErrWrite = process.stderr.write;
  process.stderr.write = function write(chunk, ...rest) {
    if (String(chunk).includes('unsettled top-level await')) unsettledAwait = true;
    return realErrWrite.call(this, chunk, ...rest);
  };

  // ── ②④ 的观测点：stdout 的尾部窗口（跳过产品 trace 行）──────────────
  const realWrite = process.stdout.write;
  let lastWriteAt = 0;
  let pendingTail = '';
  /** 最近 `CONCLUSION_SCAN_LINES` 条**非 trace** 的完整行（含原始缩进）。 */
  const tailLines = [];
  process.stdout.write = function write(chunk, ...rest) {
    lastWriteAt = Date.now();
    const parts = String(chunk).split('\n');
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (parts[i].trim() === '' || TRACE_LINE_RE.test(parts[i])) continue;
      tailLines.push({ raw: parts[i], trimmed: parts[i].trim() });
      if (tailLines.length > CONCLUSION_SCAN_LINES) tailLines.shift();
    }
    pendingTail = parts[parts.length - 1] ?? '';
    return realWrite.call(this, chunk, ...rest);
  };

  /**
   * ④ 的判定：尾部窗口里有没有一条合格的收尾行。
   *
   * 不强求它是**最后**一行：产品 trace 会在汇总之后再打（实测 `tab-ownership` 的汇总
   * 行后面还跟两条 `ops-trace`），`process.exit(0)` 之后的 flush 也可能挤出别的东西。
   * 要求的是「最近十几条非 trace 行里出现过一条真收尾语」—— 窗口外的历史不进判。
   */
  const conclusionVerdict = () => {
    const tail = pendingTail.trim() !== '' && !TRACE_LINE_RE.test(pendingTail)
      ? [...tailLines, { raw: pendingTail, trimmed: pendingTail.trim() }]
      : [...tailLines];
    for (let i = tail.length - 1; i >= 0; i -= 1) {
      if (looksLikeConclusion(tail[i], process.argv[1])) return { ok: true, line: tail[i].trimmed };
    }
    return { ok: false, line: tail[tail.length - 1]?.trimmed ?? '' };
  };

  /**
   * 退出处理器。
   *
   * **它必须最后执行**：退出码是「谁最后写谁赢」，而脚本自己也在 `exit` 里改
   * `exitCode`（仓内太多了，`unload-settle` 那条 `process.exit(exitCode ?? 0)` 就是）。
   * 实测（本闸自证 ③）：守卫的处理器注册得最早 ⇒ 脚本的处理器随后把 `exitCode` 写回 0
   * ⇒ **判出来的红被盖掉**，进程照样以 0 退出 —— 那正是「闸是瞎的」。
   *
   * 做法：包一层 `process.on`，脚本每注册一个 `exit` 监听，就把本处理器摘掉重挂到最后。
   * `process.exitCode` 本身不可重定义（`configurable: false`，实测），所以没法用属性
   * 拦截，只能靠顺序。
   */
  const onExit = (code) => {
    const exitCode = code ?? (process.exitCode ?? 0);
    const verdict = conclusionVerdict();
    const idleMs = lastWriteAt === 0 ? 0 : Date.now() - lastWriteAt;
    const armed = requireConclusionEnv === '1'
      || (requireConclusionEnv !== '0' && longTimerCount > 0);

    if (reportPath !== '') {
      try {
        appendFileSync(reportPath, `${JSON.stringify({
          script: process.argv[1] ?? '', code: exitCode, idleMs, longTimerCount, topLevel,
          armed, conclusionOk: verdict.ok, line: verdict.line.slice(0, 200),
        })}\n`);
      } catch { /* 报告只是排障用，写不进去不该改变退出码 */ }
    }

    if (!topLevel || !enforce) return;

    const failures = [];
    // ③ 切断闸：与退出码无关 —— 只要 Node 说「还在等」，判据就没有跑完。
    if (unsettledAwait || exitCode === 13) {
      failures.push('切断闸：顶层 await 没结算进程就退出了（Node: unsettled top-level await）'
        + ' —— 判据没跑完，这是「假绿」（#231）');
    }
    if (exitCode === 0 && idleMs > idleLimit) {
      failures.push(`空转闸：最后一次输出之后空等了 ${idleMs}ms 才退出（上限 ${idleLimit}ms）`
        + ' —— 判据跑完了却没人收走事件循环（#231 A 项）');
    }
    if (exitCode === 0 && armed && !verdict.ok) {
      failures.push(`收尾闸：本进程建了 ${longTimerCount} 个 ≥${LONG_TIMER_UNREF_MS}ms 的定时器`
        + '（守卫动过它，所以本进程要自证收尾），但最近 '
        + `${CONCLUSION_SCAN_LINES} 条非 trace 行里没有结论/汇总行`
        + `（末行＝${JSON.stringify(verdict.line.slice(0, 120))}）—— 判据可能没跑完就退了`);
    }
    if (failures.length > 0) {
      // exit 回调里 console.error 是异步写，管道下可能丢；直接 writeSync(2)。
      writeSync(2, `${(process.argv[1] ?? '').split('/').pop()}: `
        + `❌ [smoke-guard] ${failures.join('；')}\n`);
      process.exitCode = 1;
    }
  };

  const realOn = process.on.bind(process);
  process.on = function on(event, listener, ...rest) {
    const result = realOn(event, listener, ...rest);
    if (event === 'exit') {
      // 摘掉重挂 ⇒ 本处理器永远排在脚本刚注册的那个之后。
      process.removeListener('exit', onExit);
      realOn('exit', onExit);
    }
    return result;
  };
  realOn('exit', onExit);
  return true;
};

install();

install();
