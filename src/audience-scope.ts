/**
 * 「这个会话该不该为它花钱调模型」的判定（Gitea #227）。
 *
 * ## 为什么这一层存在
 *
 * `handleTurnEnd` / `handleComplete` / `handleRegen` 三条 LLM 路径的入口闸今天只有全局开关
 * （`llmEnabled` / `inlineEnabled`）。于是**输入框前面根本没人的会话**每跑完一轮也发一次
 * 辅助请求，生成出来的建议按会话归属被判「不属于任何人」再丢掉。实测读数：
 * `~/.dsh/sessions/--home-wujue-workspace-apbot-broadcast--` 下 1932 个会话（1875 个是
 * `webhook-*`）、累计 4071 个 `turn/end(completed)` ⇒ 4071 次无人在场的辅助调用。
 *
 * 这里把判定抽成**纯函数**，理由与本仓 `completion-gate.ts` 同一条：判据一旦长在
 * async 闭包里，离线就测不到，于是「为什么这次没生成」只能靠猜。纯函数则可以在 node 里
 * 逐格断言（`scripts/audience-scope-smoke.mjs`）。
 *
 * ## 两条判据互相独立，别合并成一条
 *
 * 1. **子代理会话**（`session.header.origin === 'subagent'`）：结构性无人在场。
 *    这不是用户偏好，是事实 ⇒ 无开关、无条件跳过。做成配置项等于让用户能把一个
 *    永远没人看的会话「打开」。
 * 2. **被排除的项目目录**（`llmExcludeCwd`）：用户的长期意图（「这个项目不该出建议」）。
 *    有开关、可留空。匹配的是 `session.header.cwd` 的前缀。
 *
 * ## 隐私口径
 *
 * 判定只需要 cwd 与 origin 两个字段，本模块**不接触**任何对话正文。留痕里也不许放
 * cwd 原文（那是本机路径）——只放命中桶的序号与一份长度，见 {@link audienceTraceFields}。
 *
 * @module dsh-suggest-ghost/audience-scope
 */

/**
 * `llmExcludeCwd` 的字符上限（**唯一出处**）。
 *
 * 三个消费者都引这一个常量：内核 schema 的 `.max()`（宿主侧强制点）、设置卡片的
 * 保存前拦截、以及解析层（超限不致命，只是这一项被当配置错误拒掉）。
 *
 * **刻意与提示词的 `PROMPT_MAX_CHARS`（6000）分开**，不共用。两者成本不同：提示词是
 * 每次调用都要发给模型的字（越长越贵）；目录列表只在本地做字符串比较。共用会产生一个
 * 真缺陷——真宿主实测（2026-12-07）：把 7200 字的路径列表贴进目录框，界面弹出
 * 「**提示词**最长 6000 字……请精简后再保存」，而那一项根本不是提示词，保存按钮还被禁用。
 *
 * 取值 10000：按本机实测的最长路径量级（86 字符/条）≈116 个目录，足够覆盖任何真实
 * 项目组合，同时给 schema 一个确定的硬上限（没有硬上限的话，一个 500 KB 的粘贴会在
 * 每次 `describe()` 里被重新解析一遍）。
 */
export const EXCLUDE_CWD_MAX_CHARS = 10_000;

/** 一次「该不该为这个会话调模型」的判定结论。 */
export type AudienceVerdict =
  /** 放行：有人可能在看着这个会话。 */
  | { readonly action: 'proceed'; readonly reason: 'audience-open' }
  /** 跳过：结构性无人在场（子代理）。 */
  | { readonly action: 'skip'; readonly reason: 'subagent'; readonly kind: 'audience-skip' }
  /** 跳过：命中了被排除的目录。 */
  | {
    readonly action: 'skip';
    readonly reason: 'cwd-excluded';
    readonly kind: 'audience-skip';
    /** 命中的是第几条规则（0 起）；留痕用，不暴露路径本身。 */
    readonly ruleIndex: number;
  };

/**
 * 把 `llmExcludeCwd` 的原始配置文本切成规则列表。
 *
 * ## 为什么是「一行一条」而不是逗号分隔
 *
 * 设置页那一项是 `<textarea>`（与两条提示词同一形态）。一行一条的读法让**带空格的路径**
 * 不需要任何转义；逗号分隔则要求用户去查「路径里有逗号怎么办」。代价是路径里真含换行
 * 时无法表达 —— 那本来也不是合法路径。
 *
 * ## 归一化规则（三条，逐条都有断言）
 *
 * - 行首尾空白剥掉；整行是空 ⇒ 丢掉（所以空串 / 纯空白 = 零条规则 = 不排除任何人）；
 * - `#` 开头的行进**注释**丢掉：用户写多行配置时总要能记一句「这是干什么的」；
 * - 尾部多余的 `/` 剥掉：`~/workspace/x/` 与 `~/workspace/x` 是同一个项目目录，
 *   留着会让同一份配置在「前缀匹配」下产生两种行为（`x/` 匹配不到 `x` 本身）。
 *   ⚠️ 只剥**尾部**：路径中间或开头的 `/`（绝对路径）必须原样保留。
 *
 * 不展开 `~`：宿主给的 `header.cwd` 是绝对路径，而 `~` 只有登录 shell 知道怎么展开。
 * 展开它就要在插件里引入一份「用户的 HOME 在哪」的猜测，而猜错的表现是**规则静默不生效**。
 *
 * @param raw - `llmExcludeCwd` 的原始字符串（可能为空、可能是任意手改内容）。
 * @returns 规则列表；空输入返回空数组。
 */
export function parseExcludeRules(raw: unknown): readonly string[] {
  if (typeof raw !== 'string' || raw.length === 0) return [];
  const rules: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    if (trimmed.startsWith('#')) continue;
    // 只剥尾部斜杠；剥完若为空（用户只写了一行 "/"）⇒ 丢弃，而不是当成「排除一切」。
    const stripped = trimmed.replace(/\/+$/, '');
    if (stripped.length === 0) continue;
    rules.push(stripped);
  }
  return rules;
}

/**
 * 路径是否落在某条规则之下。
 *
 * ## 为什么必须按**目录边界**匹配，不能直接 `startsWith`
 *
 * 裸前缀匹配会把 `/home/me/app2` 判成命中 `/home/me/app` 这条规则 —— 用户看到的
 * 是「我明明只排除了 app，app2 怎么也不出建议了」。所以规则后面接一个 `/` 再比，
 * 同时**规则本身完全相等**也算命中（那就是 cwd 本身）。
 *
 * 大小写**不**归一：Linux 上大小写是两回事，而本插件跨平台；把 `/A` 与 `/a` 当同一个
 * 目录会在合法路径上凭空排除一批会话。
 *
 * @param cwd - 会话的工作目录（`session.header.cwd`；可能是 undefined）。
 * @param rule - 一条已归一化的规则（见 {@link parseExcludeRules}）。
 */
export function cwdMatchesRule(cwd: string, rule: string): boolean {
  if (rule === '') return false;
  if (cwd === rule) return true;
  return cwd.startsWith(rule.endsWith('/') ? rule : `${rule}/`);
}

/**
 * 命中查询：返回第一条命中的规则序号，未命中返回 `-1`。
 *
 * 返回**序号而不是规则本身**，是为了让留痕不必泄露本机路径（见模块头的隐私口径）。
 */
export function matchExcludeRule(cwd: string | undefined, rules: readonly string[]): number {
  if (typeof cwd !== 'string' || cwd.length === 0) return -1;
  for (let index = 0; index < rules.length; index += 1) {
    if (cwdMatchesRule(cwd, rules[index]!)) return index;
  }
  return -1;
}

/** 判定输入：只收两个从会话头读出来的字段，**没有正文**。 */
export interface AudienceInput {
  /** `session.header.origin`；`'subagent'` = 子代理会话。 */
  readonly origin: string | undefined;
  /** `session.header.cwd`；缺席 = 判不了目录（此时只可能因子代理被跳过）。 */
  readonly cwd: string | undefined;
  /** `parseExcludeRules(llmExcludeCwd)` 的结果。 */
  readonly rules: readonly string[];
}

/**
 * 判定顺序：**先子代理，再目录**。
 *
 * 顺序不可调换，理由与 `completion-gate` 的入口三条一致：子代理命中的原因是结构性的
 * （用户即使把它的目录从排除表里删掉，它也该继续跳过），先归因到它，留痕才说得清
 * 「为什么这条会话不生成」；反过来先判目录，那么一个既在排除目录里、又是子代理的会话
 * 会被记成 `cwd-excluded`，用户照着去改配置，改完发现还是不出东西。
 */
export function decideAudience(input: AudienceInput): AudienceVerdict {
  if (input.origin === 'subagent') {
    return { action: 'skip', reason: 'subagent', kind: 'audience-skip' };
  }
  const ruleIndex = matchExcludeRule(input.cwd, input.rules);
  if (ruleIndex >= 0) {
    return { action: 'skip', reason: 'cwd-excluded', kind: 'audience-skip', ruleIndex };
  }
  return { action: 'proceed', reason: 'audience-open' };
}

/**
 * 跳过时的留痕附加字段（拼在既有的 `suggestion skipped: …` / `completion skipped: …` 后面）。
 *
 * 规则：
 * - **不打路径正文**，只打规则序号（`rule=N`）——用户能对照自己那份配置的第 N 条（从 1 数）
 *   定位，而日志里不留任何本机路径。
 * - 序号对外用 **1 起**（`rule=1` 对应配置里第 1 条有效规则），与用户在编辑器里数行对得上；
 *   内部 `ruleIndex` 是 0 起。这个换算只发生在这里，别在调用点再做一次。
 */
export function audienceTraceFields(verdict: AudienceVerdict): string {
  if (verdict.action === 'proceed') return '';
  if (verdict.reason === 'subagent') return ' audience=subagent';
  return ` audience=cwd-excluded rule=${verdict.ruleIndex + 1}`;
}
