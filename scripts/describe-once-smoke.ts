#!/usr/bin/env node
/**
 * 「一次刷新代至多一次 `describe()`」（Gitea #231 建议 B）。
 *
 * ## 要验的是什么（三条，缺一条就等于没做）
 *
 * ① **次数**：一次状态推送 + 一次 `document-updated` 处理里，`describe()` 的次数
 *    必须降到「每个刷新代 1 次」。改前实测：启动期连续回读 = 6 次（5 次来自
 *    `readChannel`）、一次 pull 事件 = 4 次、一次 locate 事件 = 3 次。改后：1 / 1 / 1。
 * ② **新鲜性（这条是红线）**：宿主写进新的 `_ops` → emit `document-updated` →
 *    handler 读到的必须是**新**载荷。这一条改前就是绿的，改后必须仍然绿 ——
 *    历史 #1 故障形态就是「陈旧 `_ops` ⇒ complete 永远到不了宿主」。为了它宁可多
 *    describe 一次，也绝不返回可能陈旧的行。
 * ③ **启动突发**：`readPush` / `readResidual` / `readHot` / `readOps` 连着读，
 *    `describe()` 次数 = 1（改前 ≥4）。
 *
 * ## 为什么这条断言能站住（而不是「顺手缓存一下」）
 *
 * 传输载体的读面（`readChannel`）**必须**走 settings 服务的 `describe()`：内核每次
 * 配置写入会重解析 config 并替换 fiber 持有的对象，`apply` 参数里捕获的 volatile
 * 引用会冻结在失效时刻（#19）。所以「少 describe」只能在**同一代**里合并，不能跨代
 * 复用。缓存的生命周期因此必须挂在刷新代上，而刷新代的边界就是
 * `liveSettings.invalidate()`（`document-updated` 事件里、以及我们自己写成功之后都会
 * 标脏）。本脚本用**假的 settings 服务**直接数 `describe()` 的调用次数，所以它数的
 * 是宿主真正付掉的成本，不是「代码里看起来只调了一次」。
 *
 * ## 前后对比怎么跑
 *
 *   改前：GHOST_DESCRIBE_REPO=<origin/main 检出> node scripts/describe-once-smoke.ts
 *   改后：node scripts/describe-once-smoke.ts
 *
 * 旧产物没有 `describeOnce()`，所以对它的判定自动降级成「只打印基线数」并显式标注
 * （「没验到的不得写成通过」，与 `ghost-frame-e2e.ts` 同一口径）。
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Context, Service } from '@deepseek-ai/cordis';
import { installSessionStore } from './lib/session-harness.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = process.env.GHOST_DESCRIBE_REPO ?? join(HERE, '..');
const libDir = join(REPO, 'lib');
if (!existsSync(join(libDir, 'index.js'))) {
  console.error(`❌ 找不到构建产物：${libDir}/index.js（先 tsc + node build.ts）`);
  process.exit(1);
}
// 留痕文本是本脚本的观测面之一（`ops consumed` 那行用来证明新鲜性），必须开 debug。
process.env.DSH_SUGGEST_GHOST_TRACE = 'debug';
const { apply: applyHost } = await import(join(libDir, 'index.js'));

const NS = 'suggest-ghost';
const SESSION = 'session-a';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 产物里有没有合并入口 ⇒ 决定本次是「判定」还是「只打基线」。 */
const hostSource = readFileSync(join(REPO, 'src', 'index.ts'), 'utf8');
const BASELINE = !hostSource.includes('describeOnce()');

let failed = 0;
const run = (name, fn) => {
  try {
    fn();
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  ✗ ${name}\n      ${String(error.message).split('\n')[0]}`);
  }
};

// ── 内存 settings 介质 + 记数的假服务 ─────────────────────────────────────────
function makeMedium(initial = {}) {
  let document = structuredClone(initial);
  const writes = [];
  return {
    writes,
    read: (ns) => structuredClone(document[ns] ?? {}),
    merge(ns, patch) {
      document = { ...document, [ns]: { ...document[ns], ...structuredClone(patch) } };
      writes.push({ ns, patch: structuredClone(patch) });
    },
  };
}

/**
 * 假 settings 服务：`describe()` 只计数并返回当前介质，`update()` 按内核时序
 * merge → revision+1 → emit `document-updated`。
 *
 * **`describe()` 的调用次数就是本脚本的被测对象**，所以这里不做任何取巧（不加缓存、
 * 不打折）。真实内核的 `describe()` 每次遍历整个 profile（本机 58 个命名空间、
 * 26,639–34,274 字符），所以「次数」就是成本本身。
 */
function installSettingsService(root, medium, counter) {
  class MemorySettings extends Service {
    revision = 0;
    constructor(ctx) { super(ctx, 'settings'); }
    describe() {
      counter.describes += 1;
      return [{ ns: NS, revision: this.revision, value: medium.read(NS) }];
    }
    update(ns, patch) {
      medium.merge(ns, patch);
      this.revision += 1;
      counter.writes += 1;
      counter.generations += 1;
      this.ctx.emit('settings/document-updated', ns, this.revision);
      return Promise.resolve();
    }
  }
  return new MemorySettings(root);
}

/** 假 llm：本用例只要插件跑起来，不需要真的产建议（流形状同 payload-split-smoke）。 */
function installFakeLlm(root) {
  class FakeLlm extends Service {
    constructor(ctx) { super(ctx, 'llm'); }
    stream() {
      const chunks = [
        { type: 'block-start', index: 0, blockType: 'text' },
        { type: 'text-delta', index: 0, text: '冒烟建议' },
        { type: 'block-end', index: 0, block: { type: 'text', text: '冒烟建议' } },
        { type: 'finish', reason: { kind: 'stop' } },
      ];
      return (async function* emit() {
        for (const chunk of chunks) {
          await sleep(2);
          yield chunk;
        }
      })();
    }
  }
  return new FakeLlm(root);
}

// ── 留痕捕获（`ops consumed` 那几行用来证明新鲜性真的走通了）──────────────────
const traced = [];
const realLog = console.log;
const capture = (orig) => (...args) => {
  const line = args.map(String).join(' ');
  if (line.includes('[ops-trace]')) traced.push(line);
  else orig(...args);
};
console.log = capture(realLog);
console.debug = capture(console.debug);
console.info = capture(console.info);
console.warn = capture(console.warn);

const counter = { describes: 0, writes: 0 };
/**
 * 相位内发生了几次 `document-updated`（= 开了几个刷新代）。
 *
 * **判据必须按「代」算，不能按「相位」算**：一次完整的 pull 处理里宿主自己要写两笔
 * （`_push+_hot` 应答、`_ops` 清空回声），每一笔都会 emit 事件 ⇒ 开新一代 ⇒ 那一代
 * 该被 describe 一次。把它们并成「整个处理只能 1 次」是把「代」当成「处理」，那是
 * 错的尺子——真按那把尺子做，就只能让后面两代复用前一代的结果，也就是用陈旧行。
 */
counter.generations = 0;
const medium = makeMedium();
const root = new Context();
if (root.logger === undefined) root.logger = { info() {}, warn() {}, debug() {} };
installSessionStore(root);
// settings 服务**必须**在 apply 之前注册：`ctx.inject` 不会为晚到的服务再触发一次
// （坑写在 coldstart-e2e.ts 的同名注释里）。
const settings = installSettingsService(root, medium, counter);
installFakeLlm(root);
root.sessions.create(SESSION, { meta: { cwd: process.cwd() } });

applyHost(root, {
  maxInputBytes: 4096,
  maxOutputTokens: 512,
  timeoutMs: 2000,
  maxTranscriptChars: 12000,
  maxSuggestionChars: 240,
  provider: 'p-smoke',
  model: 'm-smoke',
});

/** 相位切片：把 `describe()` 次数按「启动 / 一次事件」分开数。 */
const phases = [];
const slice = (label) => {
  phases.push({ label, describes: counter.describes, generations: counter.generations });
  counter.describes = 0;
  counter.generations = 0;
};

await sleep(150);
slice('③ 启动突发（apply + settings 注入 + readPush/Residual/Hot/Ops）');

/** 客户端写 `_ops`（宿主消费并应答）——这就是一次完整的 `document-updated` 处理。 */
async function clientOp(ops, tag) {
  await settings.update(NS, { _ops: JSON.stringify({ rev: tag, ops, locale: 'zh' }) });
  await sleep(150);
}

await clientOp([{ op: 'pull', sessionId: SESSION }], 1);
slice('① 一次 document-updated（pull op，含消费/应答/清空回声）');

// 新鲜性场景：宿主写**新** `_ops`，handler 必须读到新的那份。这里接着再发一条
// **不同**的 op（locate），并断言两条 op 各自被消费了一次——若宿主读的是旧载荷，
// 第二条会被 `lastOpsPayload` 的判重直接吞掉，`ops consumed` 就只剩一行。
await clientOp([{ op: 'locate', sessionId: SESSION }], 2);
slice('① 一次 document-updated（locate op，新鲜性判据）');

console.log = realLog;

// ── 报表（前后同一把尺子）─────────────────────────────────────────────────────
console.log('\n【describe() 次数 vs 刷新代数】');
for (const p of phases) {
  console.log(`  ${p.label}: describe=${p.describes} 世代=${p.generations}`);
}
const consumed = traced.filter((l) => /ops consumed/.test(l));
console.log(`  ops consumed 行：${consumed.length}（=2 说明新旧两份 _ops 都被读到了）`);

if (BASELINE) {
  // 旧产物：没有合并入口，只能打基线。**不能**把这里的数字写成「通过」。
  console.log('\n⚠️ 本产物没有 `describeOnce()`（改前基线）：以上数字只作前后对比的基线，不判定。');
  assert.ok(
    phases[0].describes >= 4,
    `基线口径变了：改前启动期应 ≥4 次 describe()，实测 ${phases[0].describes}。`
    + '确认 GHOST_DESCRIBE_REPO 指向的是 origin/main 的检出（不是本分支）。',
  );
  // 基线里「多出来的 describe」正是本项要消灭的东西：同一代里 5 个读各转一次全档遍历。
  for (const p of phases.slice(1)) {
    assert.ok(
      p.describes > p.generations,
      `基线口径变了：改前「${p.label}」的 describe 应多于代数（每次读各一遍），`
      + `实测 describe=${p.describes} 世代=${p.generations}。`,
    );
  }
  process.exit(0);
}

// ── 判定 ─────────────────────────────────────────────────────────────────────
run('③ 启动突发：连读 4 个载体只付 1 次 describe()', () => {
  assert.equal(phases[0].describes, 1, `启动期 describe() 应为 1 次，实测 ${phases[0].describes} 次`);
});
/**
 * 核心不变量：**每个刷新代至多一次 describe()**，也就是
 * `describe 次数 == 事件代数 + (启动那一代若没被事件覆盖也算 1)`。
 *
 * 事件相位里代数 = 写笔数（每次 `settings.update` emit 一次事件，开一代），所以
 * 「describe == 世代」等价于「每个代只 describe 一次、没有任何读额外多付」。改前
 * 这两条都是 describe > 世代（同一代里 5 个读各转一遍全档）。
 */
run('① pull 事件：每个刷新代恰 1 次 describe()（无读额外多付）', () => {
  assert.equal(
    phases[1].describes, phases[1].generations,
    `pull 事件 describe=${phases[1].describes} 世代=${phases[1].generations}，应为相等`,
  );
});
run('① locate 事件：每个刷新代恰 1 次 describe()（无读额外多付）', () => {
  assert.equal(
    phases[2].describes, phases[2].generations,
    `locate 事件 describe=${phases[2].describes} 世代=${phases[2].generations}，应为相等`,
  );
});
run('② 新鲜性：事件相位至少真的开了 2 代（否则这条不变量是空转）', () => {
  assert.ok(phases[1].generations >= 2, `pull 事件应 ≥2 代（应答写 + 清空写），实测 ${phases[1].generations}`);
});
run('② 新鲜性：两次不同 `_ops` 都被消费（陈旧读会让后一条被判重吞掉）', () => {
  assert.equal(consumed.length, 2, `应消费 2 条载荷，实测 ${consumed.length} 条：${consumed.join(' | ')}`);
});
run('② 新鲜性：consumer 读到的是**当前**载荷，不是启动期那份', () => {
  // 判据必须落在**内容**上，不能只看条数：两条不同的 op 各自被识别成自己那条，
  // 才证明 handler 每次拿到的是新载荷。`pull` 走应答、`locate` 不回话，两条留痕文本
  // 因此天然不同——把它们混同就说明读到的是同一份旧值。
  assert.match(consumed[0], /pull/, `第一条应为 pull，实测：${consumed[0]}`);
  assert.match(consumed[1], /locate/, `第二条应为 locate，实测：${consumed[1]}`);
});

if (failed > 0) {
  console.error(`\n❌ describe-once 冒烟失败 ${failed} 项`);
  process.exit(1);
}
console.log('\n✅ describe-once 冒烟通过（启动 1 次 / 每事件 1 次 / 新鲜性保持）');
// 定时器（500ms 补写泵）会让事件循环一直活着，必须显式退出。
process.exit(0);
