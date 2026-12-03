/**
 * 自动续写的**网络失败冷却**（Gitea #214 R4）。零宿主依赖的纯函数状态机：
 * 给定「状态 + 一次收口 + 注入的时刻」返回新状态，给定「状态 + 时刻 + 是否显式」
 * 返回要不要发。判据本体全部可穷尽冒烟（`scripts/completion-backoff-smoke.mjs`）。
 *
 * ## 要停掉的那件事（不是猜测，是在现产物上量出来的）
 *
 * 续写**只有成功才写缓存**：`src/index.ts` 里 `cacheCompletion(sessionId, draft, value.text)`
 * 坐在 `if (value.text === undefined) { …; return; }` 之后，而缓存短路那条
 * （同文件 `const cached = completionCache.get(sessionId)`）要求 `cached.draft === draft`。
 * ⇒ **失败不产生任何缓存**。于是出口不通的那段时间里，用户每切一次会话页、每停一下手，
 * 都是一次**真的**模型往返：单次实测 19~28 秒、上下文最多 12000 字
 * （时长分布见 `src/completion-gate.ts` 里 `COMPLETION_DEADLINE_MS` 的取值依据）。
 *
 * 探针（跑在 fc0d2af 的产物上）：同一份草稿连发 4 次 `complete`、每次都网络类失败
 * ⇒ `llm.stream` 被调 **6** 次（含内部重试），一次都没被短路；而成功一次之后同一份草稿
 * 再发 ⇒ 增量 **0** 次。这条对照就是本模块存在的全部理由。
 *
 * ## 形态照 Zed，时长照自己
 *
 * `crates/edit_prediction/src/edit_prediction.rs` 里是唯一找到的真实现先例：
 * `const REQUEST_TIMEOUT_BACKOFF = Duration::from_secs(10)`，请求入口
 * `if self.request_backoff_active(cx) { log::debug!("Skipping … while backing off after
 * Cloud timeout"); return }`，另有前置熔断注释 "skipping them avoids futile round trips"。
 * **10 秒这个数字不能抄**：它要盖住的是 Zed 几百毫秒量级的一次预测往返；我们一次是
 * 19~28s，取 10s 等于「冷却期一过立刻又撞一次」，窗口比单次请求还短，熔断形同虚设。
 * 取 **30s**（≈ 实测最慢一次再留点余量），于是出口不通时每 30 秒最多一次真请求。
 * 其余厂商公开的都是**用户手动** snooze（VS Code 每点 +5 分钟、`codeium.snoozeTime` 默认 60），
 * 没有自动版可抄——我们是自动版，属少数派，但判据与后果都站得住。
 *
 * ## 三条判据的边界，各自都不是随手定的
 *
 *  1. **只有网络类计数**（`kind === 'network'`，判据在 `src/network-failure.ts`）。
 *     非网络类失败（模型 400、配置错、墙钟超时）**不计入**：那是配置或模型问题，
 *     熔掉自动续写只会让它更难查——现场从「一句 400 留痕」变成「30 秒什么都不发生」。
 *  2. `'other'` 也**不清零**。只有成功清零。理由：一次 400 不能证明出口通了，
 *     把已经攒到的两次 `ETIMEDOUT` 证据抹掉，等于让「400 与断线交替」这种现场永远熔不掉。
 *     合起来的语义是**自上次成功以来累计**，不是字面「连着两次」——见 `noteFailure`。
 *  3. **冷却到点不清零**。留着计数，出窗后**再一次**网络类失败就重新进入冷却，
 *     于是「每扇窗口一次白等」而不是「每扇窗口两次」。清零只由成功做。
 *
 * ## 为什么显式触发必须豁免
 *
 * 用户按下手动那条键，语义是「现在就要」。冷却要省的是**用户没打算等**的那几次自动请求，
 * 不是把他明确要的那一发也按灭。业界同口径（VS Code 只对 `triggerKind === Automatic`
 * 去抖，Zed 明文「显式请求绕过 debounce」）。豁免仍然**保留计数**：那一发若再失败，
 * 窗口重新起算（见 `decideBackoff` 的 `bypassed`）。
 *
 * @module dsh-suggest-ghost/completion-backoff
 */

/** 参与计数的失败类别。`'other'` 是**中性**的：不计数也不清零（见文件头边界 2）。 */
export type BackoffFailureKind = 'network' | 'other';

/** 单会话的冷却状态（不可变使用；每个会话一份，宿主侧存 `Map<sessionId, BackoffState>`）。 */
export interface BackoffState {
  /** 自上次成功以来的网络类失败数。 */
  readonly networkFailures: number;
  /** 冷却截止时刻（`Date.now()` 量纲）；`0` = 不在冷却。 */
  readonly until: number;
}

/**
 * 几次网络类失败之后进入冷却。
 *
 * 取 **2** 而不是 1：一次失败可能是抖动，为它熔掉 30 秒自动续写不划算。
 * 取 2 而不是 3：第 3 次要再白等 19~28 秒才可能发生，而第 2 次连续失败已经足够说明不是抖动。
 */
export const BACKOFF_NETWORK_FAILURES = 2;

/**
 * 冷却窗口（毫秒）。取值依据见文件头「10 秒这个数字不能抄」那段——
 * **窗口必须盖得住一次真实往返**（实测 19~28s），否则等于没熔。
 *
 * 刻意**不做成 volatile 配置项**（同 `COMPLETION_DEADLINE_MS` 的口径）：新增可调字段要同时改
 * schema、WebUI 表单、`live-settings.SETTING_SPECS` 三处，牵动正在反复重载的 live profile。
 * 要调它改这一个常量即可。
 */
export const BACKOFF_WINDOW_MS = 30_000;

/** 干净状态：没失败、没冷却。每个会话的起点。 */
export function createBackoffState(): BackoffState {
  return { networkFailures: 0, until: 0 };
}

/**
 * 这条状态是否已经干净（没失败、没在冷却）。
 *
 * 存在的理由只有一条：**宿主要用它决定表项留不留**。冷却中的会话不会很多，但一次成功之后
 * 这条状态就永久没有信息量了——留在表里等于让这张表随「曾经失败过的会话数」单调增长。
 * 判净的口径（两个字段同时归零）写在这里而不是散在调用点，是因为它一旦与 `noteSuccess`
 * 的返回值不一致，就会出现「清过零却仍被当成在冷却」这种最难查的形状。
 */
export function isBackoffIdle(state: BackoffState): boolean {
  return state.networkFailures === 0 && state.until === 0;
}

/** 判定入参。`now` **一律由调用方注入**——本模块不读时钟，否则边界只能靠 sleep 测。 */
export interface BackoffInput {
  /** 当前时刻（`Date.now()` 量纲）。 */
  readonly now: number;
  /** 用户显式触发（手动那条路径）⇒ 豁免冷却。缺省视为自动。 */
  readonly explicit?: boolean;
}

/** 判定结论。`fire` 为假时**必须**留痕（`backoffSkipTrace`），不许静默 return（#17 教训）。 */
export interface BackoffDecision {
  /** 这一发要不要真的发给模型。 */
  readonly fire: boolean;
  readonly reason: 'ok' | 'backing-off';
  /** 距冷却结束的**毫秒**（不熔时为 0）。留痕折成秒给人看。 */
  readonly remainingMs: number;
  /** 判定时的网络类失败计数（留痕要用，也让冒烟能断言「豁免没有把计数偷偷清掉」）。 */
  readonly networkFailures: number;
  /**
   * 显式触发**落在冷却窗口内仍放行**。
   * 与 `fire: true, reason: 'ok'` 的「压根没冷却」区分开：现场要能回答
   * 「这次豁免走没走」，两者在日志里同形就是又一次「写了没动」。
   */
  readonly bypassed: boolean;
}

/**
 * 记一次失败。
 *
 * - `'network'` ⇒ 计数 +1；达到阈值就把窗口**从此刻**重新起算（窗口内再来一次网络类失败
 *   ⇒ 顺延，见文件头边界 3）。
 * - `'other'` ⇒ 原样返回：既不计数，也不清零。
 *
 * 返回新对象而不就地改，是为了让冒烟能把一次判定写成 `decide(note(note(s)))` 这样的
 * 可穷尽式子；宿主侧每次 `set` 回 Map 即可。
 */
export function noteFailure(state: BackoffState, kind: BackoffFailureKind, now: number): BackoffState {
  if (kind !== 'network') return state;
  const networkFailures = state.networkFailures + 1;
  if (networkFailures < BACKOFF_NETWORK_FAILURES) return { networkFailures, until: state.until };
  return { networkFailures, until: now + BACKOFF_WINDOW_MS };
}

/**
 * 记一次成功 ⇒ 计数与窗口一起清零。
 *
 * **「成功」= 这一发真的走完了往返**，含模型答了、但产出被净化链丢掉的那一支
 * （`value.text === undefined`，见 `src/index.ts` 的 `deliver`）：出口通不通与答得合不合形
 * 是两件事，后者不是网络证据。反过来，`timeout`（本插件自己判的 45s 死线）**既不算成功
 * 也不算失败**——它没有出口给的报文，判不出「不通」还是「慢」，状态原样不动
 * （边界见 `src/network-failure.ts` 的 `isNetworkFailureText`）。
 */
export function noteSuccess(_state: BackoffState): BackoffState {
  return createBackoffState();
}

/**
 * 这一发要不要发。
 *
 * 判定顺序即优先级：**过期 > 显式豁免 > 窗口内拦截**。
 * 过期排在最前是为了让「窗口内 + 显式」与「过期 + 自动」在留痕里分得开
 * （前者 `bypassed: true`，后者 `reason: 'ok'`）。
 */
export function decideBackoff(state: BackoffState, input: BackoffInput): BackoffDecision {
  const remainingMs = state.until - input.now;
  if (remainingMs <= 0) {
    return { fire: true, reason: 'ok', remainingMs: 0, networkFailures: state.networkFailures, bypassed: false };
  }
  if (input.explicit === true) {
    return { fire: true, reason: 'ok', remainingMs, networkFailures: state.networkFailures, bypassed: true };
  }
  return { fire: false, reason: 'backing-off', remainingMs, networkFailures: state.networkFailures, bypassed: false };
}

/**
 * 冷却挡下那一发的留痕报文（**默认 debug 级**，见 `src/trace.ts` 文件头的分级口径）。
 *
 * ## 为什么这条留痕是判据的一部分
 * #17 的教训是「写了没动」不可见：本模块的全部作用就是「什么都不做」，
 * 没有这一行，「被冷却挡了」与「客户端根本没发 complete」在日志里完全同形。
 * 报文带**剩余秒数**与**失败计数**——前者回答「还要等多久」（用户可以选择按手动键），
 * 后者回答「为什么熔了」。`draftChars` 只用长度，草稿正文一律不许进日志
 * （同 `src/completion-gate.ts` 的隐私约束：续写的输入是用户还没按下去的字）。
 */
export function backoffSkipTrace(sessionId: string, draftChars: number, decision: BackoffDecision): string {
  return `completion skipped: ${backoffKeys(sessionId, draftChars, decision)}`;
}

/**
 * 显式触发**落在冷却窗口内仍放行**那一发的报文。与上面那条只差开头那句，
 * 三个判据键（`remainingSec` / `failures` / `draftChars`）**逐字同源**（同一个内部拼装器）——
 * 两条各拼一份必然漂，漂了以后 grep 只命中其中一条，排查的人会以为自己那条没发生。
 *
 * 为什么要单独一行：`fire: true` 说不出「压根没冷却」与「在窗口里被人工放行」的差别。
 * 现场问的正是后者（「手动按了到底有没有真发」），同形就是又一次「写了没动」。
 */
export function backoffBypassTrace(sessionId: string, draftChars: number, decision: BackoffDecision): string {
  return `completion explicit during backoff: ${backoffKeys(sessionId, draftChars, decision)}`;
}

/** 两条留痕共用的键段（不导出：措辞差异只允许出现在开头那一句）。 */
function backoffKeys(sessionId: string, draftChars: number, decision: BackoffDecision): string {
  const remainingSec = Math.max(1, Math.ceil(decision.remainingMs / 1000));
  return `after ${decision.networkFailures} network failures`
    + ` (session=${sessionId} draftChars=${draftChars} remainingSec=${remainingSec})`;
}
