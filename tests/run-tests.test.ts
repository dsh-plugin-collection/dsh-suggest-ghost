/**
 * `scripts/run-tests.ts` 自己的门禁单测（照 `kernel-compat-shape-smoke --self-test`
 * 的风格：三条反空跑断言各配一条注入用例，证明它们**可证伪**）。
 *
 * 为什么门禁要测门禁：run-tests 挡的是「一条测试都没跑却宣布绿色」，而它自己
 * 也可能坏——pattern 判空写漏、pass 计数解析写错、退出码被翻译掉。注入用例把
 * 每种坏法喂进去，断言它真的红；「闸坏了」与「码坏了」由此可区分。
 */

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

import {
  decideGate,
  expandTestFiles,
  NoTestFilesError,
  parseSummary,
  runTests,
  DEFAULT_PATTERN,
} from '../scripts/run-tests.ts';

// tests/ 的上一级就是仓库根（import.meta.url = …/tests/run-tests.test.ts）。
const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));

/** 假 spawn：记录调用，按剧本回 stdout 与退出码。 */
function fakeSpawn(script: { code: number | null; signal?: string | null; output?: string }) {
  const calls: Array<{ cmd: string; args: readonly string[] }> = [];
  const spawnFn = ((cmd: string, args: readonly string[]) => {
    calls.push({ cmd, args });
    const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter };
    child.stdout = new EventEmitter();
    queueMicrotask(() => {
      if (script.output !== undefined) child.stdout.emit('data', Buffer.from(script.output));
      child.emit('close', script.code, script.signal ?? null);
    });
    return child;
  }) as unknown as typeof import('node:child_process').spawn;
  return { spawnFn, calls };
}

describe('展开（第 1 条断言：零匹配 ⇒ throw，不启动）', () => {
  it('默认 pattern 在本仓展开出真实测试文件列表', () => {
    const files = expandTestFiles(DEFAULT_PATTERN, repoRoot);
    assert.ok(files.length >= 10, `只有 ${files.length} 个测试文件`);
    for (const file of files) {
      assert.ok(file.endsWith('.test.ts'), `${file} 不是 .test.ts`);
      assert.ok(!file.includes('helpers'), '夹具目录不该混进用例列表');
    }
    assert.deepEqual(files, [...files].sort(), '列表必须有序（显式列表的确定性）');
  });

  it('注入①：pattern 零匹配 ⇒ NoTestFilesError，且子进程一次都没起', async () => {
    assert.throws(
      () => expandTestFiles('tests/NOPE-*.test.ts', repoRoot),
      (error: unknown) => error instanceof NoTestFilesError,
    );
    const { spawnFn, calls } = fakeSpawn({ code: 0, output: '' });
    await assert.rejects(
      () => runTests({ pattern: 'tests/NOPE-*.test.ts', cwd: repoRoot, spawnFn, quiet: true }),
      NoTestFilesError,
    );
    assert.equal(calls.length, 0, '零匹配时不许启动 node --test');
  });
});

describe('parseSummary（第 3 条断言的读数来源）', () => {
  it('tap 与 spec 两种汇总行都认，ANSI 先剥', () => {
    const tap = parseSummary('# tests 5\n# pass 4\n# fail 1\n# skipped 0\n');
    assert.deepEqual(tap, { tests: 5, pass: 4, fail: 1, skipped: 0 });
    const spec = parseSummary('\u001b[32mℹ pass 620\u001b[0m\nℹ fail 0\n');
    assert.equal(spec.pass, 620);
    assert.equal(spec.fail, 0);
  });

  it('取**最后**一次出现（失败用例的源码片段里可能有先出现的假汇总）', () => {
    const text = '# pass 0\n…某条失败用例打印了 # pass 0…\n# tests 2\n# pass 2\n# fail 0\n';
    assert.equal(parseSummary(text).pass, 2);
  });

  it('什么都解析不到 ⇒ undefined（由调用方判红，不放行）', () => {
    const empty = parseSummary('');
    assert.equal(empty.pass, undefined);
    assert.equal(parseSummary(null).pass, undefined);
  });
});

describe('decideGate（三条断言的汇合点）', () => {
  it('注入②：子进程退出码原样传播——exit 7 判红且原因里带着 7', () => {
    const verdict = decideGate({ tests: 3, pass: 3, fail: 0, skipped: 0 }, 7, null);
    assert.equal(verdict.ok, false);
    assert.match(verdict.reason ?? '', /7/);
  });

  it('注入③：exit 0 而 pass 0 ⇒ 判红（空跑）', () => {
    const verdict = decideGate({ tests: 0, pass: 0, fail: 0, skipped: 0 }, 0, null);
    assert.equal(verdict.ok, false);
    assert.match(verdict.reason ?? '', /空跑/);
  });

  it('注入③b：解析不到 pass 计数 ⇒ 判红（哪怕 exit 0）', () => {
    const verdict = decideGate(undefined, 0, null);
    assert.equal(verdict.ok, false);
    assert.match(verdict.reason ?? '', /解析不到/);
  });

  it('信号打断 ⇒ 判红', () => {
    const verdict = decideGate({ tests: 1, pass: 1, fail: 0, skipped: 0 }, null, 'SIGTERM');
    assert.equal(verdict.ok, false);
    assert.match(verdict.reason ?? '', /SIGTERM/);
  });

  it('正对照：exit 0 且 pass > 0 ⇒ 放行', () => {
    const verdict = decideGate({ tests: 9, pass: 9, fail: 0, skipped: 0 }, 0, null);
    assert.equal(verdict.ok, true);
    assert.equal(verdict.reason, null);
  });
});

describe('runTests（端到端：假子进程）', () => {
  it('退出码 1 的子进程 ⇒ status 原样回来（不被翻译成 0）', async () => {
    const { spawnFn } = fakeSpawn({ code: 1, output: '# tests 2\n# pass 1\n# fail 1\n' });
    const run = await runTests({ cwd: repoRoot, spawnFn, quiet: true });
    assert.equal(run.status, 1);
    assert.equal(run.files.length >= 10, true);
  });

  it('stdout 被完整收集（第 3 条断言读的就是它）', async () => {
    const { spawnFn } = fakeSpawn({ code: 0, output: '# pass 42\n' });
    const run = await runTests({ cwd: repoRoot, spawnFn, quiet: true });
    assert.match(run.output, /# pass 42/);
    assert.equal(run.summary.pass, 42);
  });
});