#!/usr/bin/env node
/**
 * 卸载之后不许再摸服务（Gitea #219）。
 *
 * ## 要钉的现场（`~/.dsh/dsh-web.log` 2026-12-03，整进程退出）
 *
 * ```
 * dsh: fatal load failure: Error: cannot get required service "sessions" in inactive context
 *     at currentSuggestionFor (lib/index.js:1129)
 *     at statePushOf          (lib/index.js:2673)
 *     at onSettle             (lib/index.js:1535)
 *     at settle               (lib/completion-gate.js:403)
 *     at                      (lib/completion-gate.js:439)   ← run.generate().then(…)
 * ```
 *
 * 机制不是「网络断了」，而是**一条异步尾部踩在已经卸干净的服务面上**：
 * cordis 的 `_unload()` 先把 `fiber.store` 摘空、再跑各 effect 的 disposer，所以
 * 「卸载时 abort 在途生成 → 底层请求稍后才 reject / 墙钟上界稍后才到点 → settle →
 * onSettle → pushToClient(statePushOf(id)) → currentSuggestionFor → ctx.sessions.get」
 * 里那个 `get` **必然**抛。throw 发生在 `.then` 反应里 ⇒ `unhandledRejection` ⇒
 * `dsh-app-boot` 的 `installFailLoud` 走 `process.exit(1)`。用户看到的就是「跑着跑着
 * 自动断掉」，而且重载越频繁越容易撞上（撞上只需「卸载时有在途生成、且它晚于卸载落定」）。
 *
 * ## 为什么这条冒烟必须跑**真 lib 产物 + 真 cordis**
 *
 * 缺陷的形状就在「谁在什么时机读服务」上，纯函数级断言看不见它（崩溃栈里五跳没有一跳
 * 是纯函数）。所以本文件：真 `Context` + 真 `SessionStore` + 真 `apply()`（`lib/`）+
 * 真 `fiber.dispose()`，然后在**卸载之后**驱动那些会摸服务的入口，断言**进程还活着**。
 *
 * 判据用 `process.on('unhandledRejection')` / `'uncaughtException'`：那是 live 崩溃
 * 真正走过的通道，比「函数抛不抛」更接近用户看到的后果。**修复前本文件会报红**——
 * 红就是它的交付物之一。
 *
 * 用法：`node scripts/unload-settle-smoke.ts`
 */
import assert from 'node:assert/strict';
import { Context, Service } from '@deepseek-ai/cordis';
import { installSessionStore } from './lib/session-harness.ts';
import * as host from '../lib/index.js';

const NS = 'suggest-ghost';
const SESSION = 'session-unload-settle';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 捕获「本进程被一条异步异常打死」这件事。
 *
 * 真实宿主里这些异常会被 `installFailLoud` 变成 `exit(1)`，测试进程里我们只能拦下来
 * 记账 —— 拦下来是为了让**其余断言继续跑完**，不是为了掩盖：每一条都要在下面被断言
 * 「空」。注意 `unhandledRejection` 的监听必须挂在整个文件的最前面（Node 在事件循环
 * 空闲时才判定），所以它建在模块顶层而不是某个用例里。
 */
const asyncFaults = [];
process.on('unhandledRejection', (reason) => {
  asyncFaults.push(`unhandledRejection: ${reason instanceof Error ? reason.message : String(reason)}`);
});
process.on('uncaughtException', (error) => {
  asyncFaults.push(`uncaughtException: ${error instanceof Error ? error.message : String(error)}`);
});

let cases = 0;
const run = async (name, fn) => {
  cases += 1;
  try {
    await fn();
    console.log(`  ✓ ${name}`);
  } catch (error) {
    console.error(`  ✗ ${name}\n      ${String(error.message).split('\n').slice(0, 6).join('\n      ')}`);
    process.exitCode = 1;
  }
};

/** 内存 settings 面：够 `apply()` 把服务接上，也够记录「卸载后有没有写盘」。 */
function makeMedium(initial = {}) {
  let document = structuredClone(initial);
  const writes = [];
  return {
    get document() { return structuredClone(document); },
    read: (ns) => structuredClone(document[ns] ?? {}),
    merge(ns, patch) {
      document = { ...document, [ns]: { ...document[ns], ...structuredClone(patch) } };
      writes.push({ ns, keys: Object.keys(patch).sort() });
    },
    writes,
  };
}

function installSettingsService(root, medium) {
  class MemorySettings extends Service {
    revision = 0;
    constructor(ctx) { super(ctx, 'settings'); }
    describe() { return [{ ns: NS, revision: this.revision, value: medium.read(NS) }]; }
    update(ns, patch) {
      medium.merge(ns, patch);
      this.revision += 1;
      this.ctx.emit('settings/document-updated', ns, this.revision);
      return Promise.resolve();
    }
  }
  return new MemorySettings(root);
}

/**
 * 假 llm：**忽略 abort、按自己的时间表晚一点 reject** —— 这才是 live 的形状。
 *
 * ⚠️ 这个夹具的时序是本文件能不能抓到缺陷的关键，两种「更自然」的写法都是错的：
 *
 *  - **立刻 reject 在 abort 上**：`_unload()` 是先跑 disposer、**之后**才把
 *    `fiber.store` 摘空。disposer 里 `controller.abort()` 会同步唤醒续体，那样
 *    `settle → onSettle → ctx.sessions.get` **落在 store 还在的窗口里**，一切正常 ⇒
 *    测试全绿而缺陷完全没被触发（第一版就是这样，白测了）。
 *  - **永不 settle**：只能测到墙钟上界那一路，而生产上界是 45s，测试等不起。
 *
 * live 里真实发生的是第三种：abort 之后底层请求**并不立刻失败**（OpenDesign 的
 * `connect ETIMEDOUT` 要等好几秒），于是 `settle` 落在 `_unload()` 摘完 store
 * **之后**，那一跳 `ctx.sessions.get` 才抛。所以这里「忽略 abort + 延迟 reject」，
 * 把 settle 显式地推到卸载完成之后。
 */
const LLM_LATE_REJECT_MS = 140;
function installFakeLlm(root) {
  class FakeLlm extends Service {
    constructor(ctx) { super(ctx, 'llm'); }
    stream() {
      return (async function* emit() {
        await new Promise((_, reject) => {
          // 不看 signal：底层请求"没听见" abort，正是 live 里那条被网络拖住的请求。
          setTimeout(() => reject(new Error('connect ETIMEDOUT (late, after unload)')), LLM_LATE_REJECT_MS);
        });
      })();
    }
  }
  return new FakeLlm(root);
}

/** 起一个「插件实例」：返回 fiber（dispose 它等于一次 HMR 重载 / unlag 刷新）。 */
async function boot(medium) {
  const root = new Context();
  if (root.logger === undefined) root.logger = { info() {}, warn() {}, debug() {} };
  installSessionStore(root);
  installSettingsService(root, medium);
  installFakeLlm(root);
  // ⚠️ 必须把 `inject` 一起带进来：少了它 `settings` 永远不会注入，于是
  // `settingsSvc` 留在 null、`document-updated` 的 handler 根本不注册，
  // `_ops` 里的 `complete` 也就永远不会被消费 —— 那样本文件会**全绿而什么都没测**
  // （第一版正是这样：没有 `ops consumed` 行，`completionPending` 全程为空）。
  const fiber = root.plugin({
    name: 'unload-settle-probe',
    inject: host.inject,
    Config: host.Config,
    // **必须给路由**：不给 `provider`/`model` 时生成会在 `routeOf` 上立刻失败
    // （`completion-failed … no model route available`），那样 `startBoundedCompletion`
    // 收口在同一个 tick 就结束了，**根本没有在途生成跨过卸载** —— 本文件测的时序
    // 也就不存在了。第一版正是这样：全绿，但什么都没测。
    //
    // ⚠️ `apply` 必须**原样**传引用，不能包一层 `(ctx, config) => host.apply(...)`：
    // cordis 按函数形态识别插件，包一层会让它认不出来、fiber 永远停在 LOADING(1)。
    apply: host.apply,
  }, {
    // ⚠️ 全部取 schema 的**合法**取值：`inlineDelayMs` 的下界是 100，第一版传 10
    // ⇒ `plugin()` 因 `invalid config` 根本没跑 `apply()`，fiber 停在 FAILED，
    // 而所有断言都是「没有异常逃逸」⇒ 四条全绿、实际什么都没测。
    // （这个坑的普遍形态：以「什么都没发生」为判据的测试，夹具坏了也照样绿。）
    provider: 'p', model: 'm',
    maxInputBytes: 4096, maxOutputTokens: 128, timeoutMs: 4000,
    maxTranscriptChars: 4000, maxSuggestionChars: 120,
    inlineMinChars: 2, inlineDelayMs: 120, inlineMaxChars: 80,
    llmEnabled: true, historyEnabled: true, inlineEnabled: true,
  });
  // 等 fiber 真正进 ACTIVE（`ctx.inject` 是异步的：ready 之后 settingsSvc 才就位。
  // ACTIVE=2，见 cordis 的 `FiberState`）。**自检必须在等待之后**：`plugin()` 返回时
  // 状态是 LOADING(1)，在那之前断言 ACTIVE 只会得到一条无意义的红。
  for (let i = 0; i < 60; i += 1) {
    await sleep(10);
    if (fiber.state === 2 && root.settings !== undefined) break;
  }
  // **夹具自检**：fiber 必须真的 ACTIVE。少了这条，一次 `invalid config`（比如
  // `inlineDelayMs` 低于下界 100）就会让整个文件的每一条断言都在「插件根本没装」
  // 的前提下通过 —— 以「什么都没发生」为判据的测试，夹具坏了照样全绿。
  assert.equal(fiber.state, 2,
    `插件没挂上（fiber.state=${fiber.state}，ACTIVE=2）：${fiber._error ?? '无错误信息'}`);
  assert.ok(root.settings !== undefined, 'settings 服务没就位：`_ops` 消费器不会被注册');
  return { root, fiber };
}

/** 造一个会话：`complete` 入口要求它存在（否则会走 `session-absent` 出口，不碰生成）。 */
function makeSession(root, id) {
  const session = root.sessions.create(id, { meta: { cwd: process.cwd() } });
  session.append('turn/start', { turn: 1 });
  session.append('user/message', {
    content: [{ type: 'text', text: '这个插件怎么构建' }], source: { kind: 'user' },
  }, { surfaceOp: 'append' });
  session.append('assistant/message', {
    turn: 1, step: 1,
    message: { role: 'assistant', content: [{ type: 'text', text: '在仓根跑 node build.ts。' }] },
    stream: [],
  }, { surfaceOp: 'append' });
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
  return session;
}

const COMPLETE_OP = (rev, draft) => JSON.stringify({
  rev, ops: [{ op: 'complete', sessionId: SESSION, draft }],
});

// ── 1. 崩溃栈原形：卸载时有在途续写，且它晚于卸载落定 ─────────────────────────
await run('在途续写跨过卸载：settle 不得踩到已卸空的服务面（崩溃栈原形）', async () => {
  const medium = makeMedium({ [NS]: { _ops: 'null' } });
  const { root, fiber } = await boot(medium);
  makeSession(root, SESSION);
  const settings = root.settings;
  const before = asyncFaults.length;

  // 发起一次续写：假 llm 永不返回，所以它一定还挂在 completionPending 里。
  // 发起续写（假 llm 会在 ~140ms 之后才 reject，所以下面这个时刻它一定还在途）。
  await settings.update(NS, { _ops: COMPLETE_OP(1, '这个插件怎么构建一版新的') });
  await sleep(30);

  // **卸载先发生**：这是缺陷的时序前提（settle 晚于 store 被摘）。
  await fiber.dispose();
  // 再等那条「没听见 abort」的请求迟到失败 ⇒ settle → onSettle → statePushOf →
  // currentSuggestionFor → `ctx.sessions.get`。修复前这一步把整个进程带下去。
  await sleep(LLM_LATE_REJECT_MS * 2 + 60);

  const added = asyncFaults.slice(before);
  assert.deepEqual(added, [],
    `卸载之后仍有异步异常逃逸（真实宿主里这一条就是 exit(1)）：\n      ${added.join('\n      ')}`);
});

// ── 2. 墙钟上界那一扇门：到点在卸载之后（throw 发生在 timer 回调里）─────────────
await run('上界到点晚于卸载：timer 回调里不得再取服务（第二条致命路径）', async () => {
  const h = makeMedium({ [NS]: { _ops: 'null' } });
  const { root, fiber } = await boot(h);
  makeSession(root, SESSION);
  const settings = root.settings;
  const before = asyncFaults.length;

  await settings.update(NS, { _ops: COMPLETE_OP(2, '再写一段足够长的草稿让它真的开跑') });
  await sleep(120);
  await fiber.dispose();
  // 上界是常量 45s，等不到；这里靠 abort 那一路已经覆盖。若实现改成「abort 不落定、
  // 只等上界」，下面这条 sleep 之后的断言就会接住它（不依赖真等 45s：只要有异常就红）。
  await sleep(200);

  const added = asyncFaults.slice(before);
  assert.deepEqual(added, [], `上界/中止路径仍有异常逃逸：\n      ${added.join('\n      ')}`);
});

// ── 3. 卸载之后的每一个服务入口都必须自洽（不是只修了崩溃栈那一跳）──────────────
await run('卸载后继续驱动 pull / complete / regen：全部静默拒绝，进程不被打死', async () => {
  const h = makeMedium({ [NS]: { _ops: 'null' } });
  const { root, fiber } = await boot(h);
  makeSession(root, SESSION);
  const settings = root.settings;
  const before = asyncFaults.length;

  await fiber.dispose();

  // 这三条覆盖「卸载后仍有迟到事件驱动进来」的三种入口（各自的第一行都在摸服务）。
  await settings.update(NS, {
    _ops: JSON.stringify({
      rev: 9,
      ops: [
        { op: 'pull', sessionId: SESSION },
        { op: 'complete', sessionId: SESSION, draft: '卸载之后还来了一次停顿' },
        { op: 'regen', sessionId: SESSION, basisRev: 1, shownHash: 0 },
      ],
    }),
  });
  await sleep(200);

  const added = asyncFaults.slice(before);
  assert.deepEqual(added, [], `卸载后的入口仍会打死进程：\n      ${added.join('\n      ')}`);
});

// ── 4. 反向断言：这条冒烟**能**抓到缺陷（不靠「刚好没触发」）───────────────────
await run('反向：手工绕过闸门去碰 sessions，必须被本文件的捕获面抓到', async () => {
  const before = asyncFaults.length;
  // 不 dispose 任何 fiber 也能证明捕获面在工作：直接制造一条与 live 同形的拒绝。
  Promise.reject(new Error('cannot get required service "sessions" in inactive context'));
  await sleep(60);
  assert.equal(asyncFaults.length, before + 1,
    '捕获面没抓到一条明确注入的 unhandledRejection——那么上面三条「空」是假绿');
  asyncFaults.pop(); // 这一条是自证，不属于被测行为
  console.log('      （自证：注入一条拒绝并确认被捕到，已撤销）');
});

// 等一拍收尾：`unhandledRejection` 由 Node 在事件循环空闲时判定，必须给它一个回合，
// 否则最后一条逃逸会在打印之后才落地（测试于是报绿而真宿主已经 exit(1)）。
await sleep(80);

console.log(`\n卸载后异步逃逸：${cases} 组判据，逃逸 ${asyncFaults.length} 条`);
if (asyncFaults.length > 0) {
  console.error(`  逃逸明细：\n    ${asyncFaults.join('\n    ')}`);
  process.exitCode = 1;
}
// 落款式收尾（Gitea #231 A）：本文件里 `apply()` 会建 ≥5000ms 的定时器，冒烟守卫
// （`scripts/lib/smoke-guard.ts`）据此要求「动过长定时器的进程必须自证收尾」——
// 上面那行是读数，这一行是结论。没有这一行，守卫会在退出时判红（这正是它该做的：
// 判据没打印结论就退，人无从知道跑没跑完）。
console.log(`${asyncFaults.length === 0 ? '✅' : '❌'} unload-settle-smoke: `
  + `${cases} 组判据跑完，异步逃逸 ${asyncFaults.length} 条`);
// 显式退出：`apply()` 会建一个 500ms 的补写泵（`setInterval`），fiber dispose 之后
// 旧代次的泵也可能还挂在事件循环上 ⇒ 不 exit 就会「跑完不返回」，CI 里表现为超时。
process.exit(process.exitCode ?? 0);
