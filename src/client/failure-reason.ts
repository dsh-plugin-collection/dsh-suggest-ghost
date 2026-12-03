/**
 * `_push.error` 那句摘要 → **理由标签**的归一判据（Gitea #214 从 `index.ts` 搬出来）。
 *
 * ## 为什么单独成一个模块
 *
 * 它过去是客户端入口里的一个私有函数，于是**没有任何一条冒烟能调用它**——只能按
 * 源码拼法断言"桶名存在"。而这次要防的恰恰是**顺序**问题（`ETIMEDOUT` 里含 `timeout`
 * 这个词，晚一步就被通用那一支抢走），拼法断言看不见顺序造成的行为差异。
 * 搬成零依赖纯模块之后，`scripts/failure-reason-smoke.mjs` 可以直接拿**真实报文**跑它。
 *
 * ## 判据不许去匹配某一句报文
 *
 * 传输层的文案随 provider 变（今天这句是 `OpenDesign transport failure: fetch failed:
 * AggregateError [connect ETIMEDOUT 104.21.45.58:443]`），所以认的是**错误码族**与
 * 两个稳定 code，不是整句。
 *
 * @module dsh-suggest-ghost/client/failure-reason
 */

/** 撞顶终止的稳定 code（与宿主侧 `src/generate.ts` 同名，两侧各自持有：宿主产、客户读）。 */
const MAX_TOKENS_STOP_CODE = 'SUGGEST_GHOST_MAX_TOKENS';
/** 不支持推理档位的稳定 code（同上；由 `@deepseek-ai/dsh-llm` 抛出，宿主原样带进摘要）。 */
const UNSUPPORTED_EFFORT_CODE = 'UNSUPPORTED_REASONING_EFFORT';

/**
 * 传输层错误码族（Gitea #214）。
 *
 * 实测形态：`… transport failure: fetch failed: AggregateError [connect ETIMEDOUT …:443]`。
 * 这是**出口链路**的问题——用户能理解也能行动；把它和"模型出错"折进同一桶，
 * 等于用一句「详见浏览器控制台留痕」把人打发走。
 */
export const NETWORK_FAILURE_RE
  = /ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|transport failure|fetch failed/i;

/**
 * 归一成理由标签。分支顺序**全是判据**，改动前先读注释：
 *
 *  1. `completion timeout` 是插件自己判的死线（`COMPLETION_DEADLINE_MS`），必须先于
 *     `completion failed` 与通用 timeout 两支；
 *  2. `completion failed` 里再分一层：连不上 ≠ 模型报错；
 *  3. 两个稳定 code 先于正则族（code 是权威，报文会变）；
 *  4. 网络族必须排在通用 `timeout` **之前**——`ETIMEDOUT` 这句话里就含 `time`，
 *     晚一步就被 `timeout` 那一支抢走，文案跟着误指成"超时"；
 *  5. 兜底 `other`，未知形状不猜。
 */
export function auxFailureReason(message: string): string {
  if (/^completion timeout\b/i.test(message)) return 'completion-timeout';
  if (/^completion failed\b/i.test(message)) {
    return NETWORK_FAILURE_RE.test(message) ? 'completion-network' : 'completion-failed';
  }
  if (message.includes(MAX_TOKENS_STOP_CODE)) return 'max-tokens';
  if (message.includes('reached maxOutputTokens')) return 'max-tokens';
  if (message.includes(UNSUPPORTED_EFFORT_CODE) || /reasoning[ _-]?effort/i.test(message)) return 'effort';
  if (NETWORK_FAILURE_RE.test(message)) return 'network';
  if (/timed? ?out|timeout|abort/i.test(message)) return 'timeout';
  if (/must contain text only|requested a tool/i.test(message)) return 'shape';
  if (/no model-visible transcript|configuration is required/i.test(message)) return 'config';
  return 'other';
}
