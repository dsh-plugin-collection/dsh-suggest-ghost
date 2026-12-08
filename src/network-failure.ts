/**
 * 传输层（「出口不通」）判据的**宿主侧副本**（Gitea #214 R4）。零依赖、纯函数。
 *
 * ## 这里为什么有一份
 *
 * R4 的续写冷却只许对**网络类**失败计数（模型 400、配置错不计入——那是配置问题，
 * 冷却只会让它更难查）。现成的判据已经在客户端 `src/client/failure-reason.ts` 里，
 * 而宿主**不能** import `src/client/**`：那 25 个模块是 esbuild 打进 `lib/client.js`
 * 的浏览器面（`tsconfig.json` 的 `exclude` + 两条 surface 闸），宿主引它等于把
 * 浏览器面拽进 node 侧。所以判据必须是**两侧各一份**。
 *
 * ## ⚠️ 这份是刻意声明的临时副本，收口只差客户端改一行 import
 *
 * 名字与客户端那份**逐字相同**（`NETWORK_FAILURE_RE`），正则字面量也逐字相同——
 * 这样合并后做单一真源收口时，`src/client/failure-reason.ts` 只需把常量声明换成
 * `import { NETWORK_FAILURE_RE } from '../network-failure.ts';`，本模块一个字都不用改。
 * 代价立刻上闸：`scripts/completion-backoff-smoke.mjs` 第 ③ 组同时判
 *  - **逐字一致**（比 `.source` 与 `.flags`，不靠注释、不靠人记），
 * - **行为一致**（真实报文逐串喂两份正则，断言分类相同）——
 *   只比字符串会放过「写法不同但行为相同」的误红，只比行为会放过「大小写 flag 漏了」
 *   这种字面看得见、报文里恰好没那个形状的漂移。两个方向都要红。
 *
 * 收口时要动的两个文件：`src/client/failure-reason.ts`（换成 import 本模块）与
 * `scripts/completion-backoff-smoke.mjs`（两份一致性断言改成一份 + 断言客户端确实在 import）。
 *
 * ## 判据不认某一句报文
 *
 * 传输层文案随 provider 变（实测形态：`OpenDesign transport failure: fetch failed:
 * AggregateError [connect ETIMEDOUT 104.21.45.58:443]`），认的是**错误码族**与两个
 * 稳定词。正则里不许出现某个 provider 的名字（同 `failure-reason-smoke` 第 ③ 组钉的那条）。
 *
 * @module dsh-suggest-ghost/network-failure
 */

/**
 * 传输层错误码族。**与 `src/client/failure-reason.ts` 的同名常量逐字相同**（见文件头）。
 *
 * `i` 是判据的一部分：Node 的错误码大小写随版本与包装层变（`ETIMEDOUT` / `ECONNREFUSED`
 * 常见，`fetch failed` 全小写，provider 包装层可能整句大写）。
 */
export const NETWORK_FAILURE_RE
  = /ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|transport failure|fetch failed/i;

/**
 * 这条收口算不算「网络类失败」。
 *
 * `undefined` 一律**不算**。这一条是判据的一部分而不是偷懒：续写收口里只有 reject 那一支
 * 带 `errorText`，墙钟超时（`completion timeout: no settle within 45000ms`）**没有**出口给的
 * 报文，判不出「不通」还是「模型慢」——而实测一次合法生成本来就要 19~28s，把超时计入
 * 就等于把慢生成误判成断线，用户看到的是「我不停手它就再也不续写了」。
 * 代价（已知边界，另开条目讨论）：真·挂住不通（45s 到点判死）不累计，只有明确报了
 * 传输层错误码的那些才熔。
 */
export function isNetworkFailureText(text: string | undefined): boolean {
  return text !== undefined && text !== '' && NETWORK_FAILURE_RE.test(text);
}
