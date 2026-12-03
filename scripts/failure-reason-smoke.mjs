#!/usr/bin/env node
/**
 * `_push.error` → 理由标签 的归一判据（Gitea #214）。
 *
 * ## 为什么单独一条闸
 *
 * 这段逻辑过去埋在客户端入口里，谁都调不到它 ⇒ 只能按拼法断言"桶名存在"。
 * 而这次真正会坏的是**顺序**：`ETIMEDOUT` 这句话里含 `time`，网络那一支若排在
 * 通用 `timeout` 之后，用户看到的文案就从"连不上模型服务"变成"超时"——两种
 * 拼法断言都照样绿。搬成纯模块之后，这里可以直接拿**真实报文**跑。
 *
 * ## 报文不是编的
 *
 * 第 1 组里那句 `OpenDesign transport failure: … ETIMEDOUT 104.21.45.58:443` 是从
 * live 宿主的 `~/.dsh/dsh-web.log` 里抄下来的实际失败（5 次，2431–2618ms）。
 *
 * 用法：`node --experimental-strip-types scripts/failure-reason-smoke.mjs`
 */
import assert from 'node:assert/strict';
import { auxFailureReason, NETWORK_FAILURE_RE } from '../src/client/failure-reason.ts';

let failed = 0;
const run = (name, fn) => {
  try { fn(); console.log(`  ✓ ${name}`); }
  catch (e) { failed += 1; console.error(`  ✗ ${name}\n      ${String(e.message).split('\n')[0]}`); }
};

// 真实报文 → 期望桶。顺序陷阱都藏在相邻两行里。
const CASES = [
  ['completion failed: Error: OpenDesign transport failure: fetch failed: AggregateError [connect ETIMEDOUT 104.21.45.58:443]',
    'completion-network', '续写 + 传输层 ⇒ 网络桶（不是 completion-failed）'],
  ['completion failed: Error: HTTP 400: invalid request body',
    'completion-failed', '续写 + 模型/请求错 ⇒ 不冒充网络'],
  ['completion timeout', 'completion-timeout', '插件自己判的死线必须先于 completion failed 那层'],
  ['completion failed: connect ETIMEDOUT 172.67.210.105:443', 'completion-network', '同族第二个 IP'],
  ['Error: SUGGEST_GHOST_MAX_TOKENS reached maxOutputTokens', 'max-tokens', '撞顶按 code 认，不按报文'],
  ['UNSUPPORTED_REASONING_EFFORT: model does not support effort=high', 'effort', '档位按 code 认'],
  ['connect ETIMEDOUT 1.2.3.4:443', 'network', '★ 建议侧网络：必须抢在通用 timeout 之前'],
  ['fetch failed: socket hang up', 'network', 'fetch failed 也是传输层'],
  ['request aborted by deadline', 'timeout', '真正的超时仍归 timeout'],
  ['model returned no model-visible transcript', 'config', '配置类'],
  ['the model requested a tool call', 'shape', '形态类'],
  ['完全没见过的形状', 'other', '未知不猜'],
];

console.log('失败摘要归一：真实报文 → 理由标签');

run(`① ${CASES.length} 条报文各归各桶`, () => {
  for (const [msg, want, why] of CASES) {
    assert.equal(auxFailureReason(msg), want, `${why}\n      报文: ${msg.slice(0, 72)}\n      期望 ${want}，实得 ${auxFailureReason(msg)}`);
  }
});

run('② ★ 顺序陷阱：ETIMEDOUT 不许被通用 timeout 抢走', () => {
  // 这条单独存在是因为它**只有顺序错才会红**：报文里同时含 `TIME` 与 `ETIMEDOUT`
  const msg = 'connect ETIMEDOUT 104.21.45.58:443';
  assert.equal(auxFailureReason(msg), 'network');
  assert.ok(/time/i.test(msg), '前提：这句话里确实含 time，晚一步就被 timeout 抢走');
});

run('③ 判据不许去匹配某一句报文（provider 文案会变）', () => {
  assert.ok(NETWORK_FAILURE_RE.source.includes('ETIMEDOUT'));
  assert.ok(NETWORK_FAILURE_RE.source.includes('ECONNREFUSED'));
  assert.ok(!/OpenDesign|opendesign/.test(NETWORK_FAILURE_RE.source),
    '传输层正则里不许出现某个 provider 的名字——换 provider 就瞎了');
});

run('④ 空串与怪输入不许抛', () => {
  for (const weird of ['', '   ', 'completion failed:', 'completion failed: ']) {
    assert.equal(typeof auxFailureReason(weird), 'string', `怪输入抛了或返回非串：${JSON.stringify(weird)}`);
  }
});

console.log(failed === 0 ? '\n✅ failure-reason-smoke: 归一判据与顺序全部成立' : `\n❌ failure-reason-smoke: ${failed} 组不合格`);
process.exit(failed === 0 ? 0 : 1);
