#!/usr/bin/env node
/**
 * 冒烟守卫的自证闸（Gitea #231 A 的判据 3：防「假绿」回归）。
 *
 * ## 它钉的是什么
 *
 * `scripts/lib/smoke-guard.mjs` 让长定时器不再占住事件循环（全链 163.1s → 实测
 * 100±10s）。但这把刀最危险的副作用是**假绿**：事件循环一空，进程可能在判据还没
 * 跑完时就退出、还带着 0 退出码。实测把**全部**定时器 unref 之后，`tab-ownership`
 * 在 0.12s 就「绿着」退了 —— 比慢 60s 危险得多。
 *
 * 所以守卫必须能证明「判据真的跑完了才退出」，而不是「进程退了就算过」。
 *
 * ## 三条断言（全部跑真子进程、读它自己的 stdout 与退出码）
 *
 * 1. **注入假脚本**：写一个 `zz-injected-*-smoke.mjs`，建一个 60s 长定时器
 *    （复现 #231 的空转条件）、打几条逐条断言行，**不打印汇总**就 `process.exit(0)`。
 *    ⇒ 守卫必须判红（退出码非 0）并在 stderr 打出「收尾闸」。
 * 2. **正常脚本对照**：同一个脚本，但补上落款式的 `✅ …-smoke: …` 收尾行。
 *    ⇒ 守卫必须放行（退出码 0），且**不许**空转（耗时远小于 60s）。
 * 3. **切断自证**：一个顶层 `await` 没结算就空掉事件循环的脚本（Node 报
 *    `unsettled top-level await` 并给退出码 13）。⇒ 守卫必须判红，并且**即使脚本
 *    自己把退出码改回 0** 也要判红。
 *
 * 三条都读真退出码，因为「守卫在 exit 回调里把 exitCode 改成 1」这件事本身也必须被
 * 验证 —— 那是本仓吃过亏的地方（`scripts/commit-msg-gate.mjs` 注释里那条「锚点写错的
 * 字符串替换是空操作 ⇒ 门禁静默不红」）。子进程级验证不会重演它。
 *
 * 用法：`node scripts/smoke-guard-selftest.mjs`
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LONG_TIMER_UNREF_MS, looksLikeConclusion } from './lib/smoke-guard.mjs';

const GUARD = fileURLToPath(new URL('./lib/smoke-guard.mjs', import.meta.url));

let failed = 0;
const results = [];
const run = (name, fn) => {
  try {
    fn();
    results.push(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    results.push(`  ✗ ${name}\n      ${String(error?.message ?? error).split('\n').slice(0, 8).join('\n      ')}`);
  }
};

/**
 * 在临时目录里跑一个夹具脚本，**用守卫预加载**，返回它的 stdout / stderr / 退出码与耗时。
 *
 * 夹具放在 tmp 下而不是 `scripts/`：链覆盖闸（`chain-coverage-smoke.mjs`）会把
 * `scripts/*-smoke.mjs` 都当成必须接进链的脚本，注入文件留在那儿就会把它判红。
 */
const runFixture = (body, { env = {}, guard = true } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'sg-guard-selftest-'));
  const file = join(dir, 'zz-injected-guard-smoke.mjs');
  writeFileSync(file, body);
  try {
    const started = process.hrtime.bigint();
    const r = spawnSync(process.execPath, [file], {
      encoding: 'utf8',
      env: {
        ...process.env,
        ...(guard ? { NODE_OPTIONS: `--import=file://${GUARD}` } : {}),
        ...env,
      },
    });
    const ms = Number((process.hrtime.bigint() - started) / 1_000_000n);
    return { stdout: r.stdout ?? '', stderr: r.stderr ?? '', code: r.status, ms };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/**
 * 复现 #231 的空转条件：一个 ≥LONG_TIMER_UNREF_MS 的定时器，没人 await 它。
 *
 * 断言的是「它建出来了」，**不是** `hasRef()`：守卫装上之后会对它 unref，
 * `hasRef()` 本来就是 false —— 第一版夹具写 `hasRef() === true`，自证当场红在夹具
 * 自己身上（这正是「注入自证比结论可靠」的用处）。
 */
const LONG_TIMER_FIXTURE = `const t = setTimeout(() => {}, ${LONG_TIMER_UNREF_MS + 1000});
if (t === null || typeof t !== 'object') throw new Error('夹具：长定时器没建出来');
`;

console.log('\n—— 冒烟守卫自证（Gitea #231 A：防假绿）——');

function makeNoSummaryFixture() {
  return `#!/usr/bin/env node\n`
  + LONG_TIMER_FIXTURE
  + `console.log('  ✓ 载荷不是对象时退回缺省，不抛');\n`
  + `console.log('✅ [PASS] I3 regenKey=Tab ⇒ Tab 仍然采纳');\n`
  + 'process.exit(0);\n';
}

run('① 注入「不打印汇总就 exit(0)」的假脚本 ⇒ 守卫必须判红', () => {
  const r = runFixture(makeNoSummaryFixture());
  assert.ok(r.code !== 0, `守卫没判红：退出码 ${r.code}（假绿过闸了）。stdout=${JSON.stringify(r.stdout)}`);
  assert.match(r.stderr, /收尾闸/, `判红了但没说原因（应命中「收尾闸」）：${JSON.stringify(r.stderr.slice(0, 300))}`);
  assert.match(r.stderr, /create|建了 1 个|建了/, `没把「本进程建过 ≥${LONG_TIMER_UNREF_MS}ms 定时器」写进读数：${JSON.stringify(r.stderr.slice(0, 300))}`);
});

run('② 同一夹具补上落款式汇总行 ⇒ 守卫必须放行，且不许空等 60s', () => {
  const body = `#!/usr/bin/env node\n`
    + LONG_TIMER_FIXTURE
    + `console.log('  ✓ 载荷不是对象时退回缺省，不抛');\n`
    + `console.log('✅ zz-injected-guard-smoke: 判据全跑完（对照）');\n`
    + 'process.exit(0);\n';
  const r = runFixture(body, { env: { SMOKE_GUARD_IDLE_LIMIT_MS: '5000' } });
  assert.equal(r.code, 0, `正常收尾却被判红：${JSON.stringify(r.stderr.slice(0, 300))}`);
  assert.equal(r.stderr.trim(), '', `正常脚本不该往 stderr 写东西：${JSON.stringify(r.stderr.slice(0, 300))}`);
  // 长定时器 6s；unref 生效 ⇒ 实测应在 100ms 量级，留 2s 的宽容量。
  assert.ok(r.ms < 2000, `守卫没把长定时器 unref 掉：耗时 ${r.ms}ms（一开头就 unref 的话应是百毫秒级）`);
});

run('③ 注入「顶层 await 没结算就空掉事件循环」⇒ 守卫必须判红（即使脚本把退出码改回 0）', () => {
  // 第二段手工把退出码写回 0，再看守卫能不能压住它 —— 这是「假绿被伪装成绿」的最坏形态。
  const body = `#!/usr/bin/env node\n`
    + `process.on('exit', () => { process.exitCode = 0; });\n`
    + `await new Promise((r) => { setTimeout(r, 30000).unref(); });\n`
    + `console.log('✅ zz-injected-guard-smoke: 这一行在假绿里根本不会打印');\n`;
  const r = runFixture(body);
  assert.ok(r.code !== 0, `切断没被判红：退出码 ${r.code}（顶层 await 没结算却绿着退出 = 假绿）`);
  assert.match(r.stderr, /切断闸|unsettled top-level await/,
    `判红了但没说原因（应命中「切断闸」）：${JSON.stringify(r.stderr.slice(0, 400))}`);
});

run('④ 断点对照：把守卫关掉跑①的夹具 ⇒ 它必须是绿的（否则上面的红不是守卫的功劳）', () => {
  const r = runFixture(makeNoSummaryFixture(), { env: { SMOKE_GUARD_ENFORCE: '0' } });
  // 注意：夹具自己 `process.exit(0)`，长定时器被 unref 掉也不会再等。
  assert.equal(r.code, 0, `关掉判红后夹具竟然还是非 0：${r.code}（说明夹具自己坏了，①的红不可信）`);
});

// ── ⑤ 纯函数层的口径单测（不进子进程，快）──────────────────────────────
run(`⑤ 收尾口径单测：逐条断言行（缩进/三态标记）不许冒充收尾，落款与汇总措辞要认`, () => {
  const CLIENT = '/repo/scripts/tab-ownership-smoke.mjs';
  const cases = [
    [{ raw: '✅ tab-ownership-smoke: Tab 按键所有权（#166 A+B1）判据 + 行为全绿' }, true],
    [{ raw: '   ✅ tab-ownership-smoke: 缩进的收尾不许算（人眼分不清，机器就严一点）' }, false],
    [{ raw: '✅ [PASS] I3 ★ regenKey=Tab ⇒ Tab 仍然采纳（tab-ownership-smoke 里）' }, false],
    [{ raw: '⚪ [NOT-COVERED] 行为段（真 lib/client.js）' }, false],
    [{ raw: '  ✓ 载荷不是对象时退回缺省，不抛' }, false],
    [{ raw: '结果：13 通过, 0 失败' }, true],
    [{ raw: '汇总：判据 全绿；行为段 PASS 11 / FAIL 0 / NOT-COVERED 1' }, true],
    [{ raw: '  ✓ 斜杠命令整行在 provisional 帧上同样不许破坏命令意图' }, false],
  ];
  const mismatched = cases
    .map(([entry, want]) => ({ entry, want, got: looksLikeConclusion(entry, CLIENT) }))
    .filter(({ want, got }) => want !== got);
  assert.deepEqual(mismatched, [], `收尾口径与标定不符：${JSON.stringify(mismatched, null, 2)}`);
});

console.log(`\n${results.join('\n')}`);
console.log(failed === 0
  ? '✅ 冒烟守卫自证：假绿必红、正常收尾必绿、切断必红（全部读真子进程退出码）'
  : `❌ 冒烟守卫自证：${failed} 条不合格`);
process.exit(failed === 0 ? 0 : 1);