/**
 * dsh-suggest-ghost host 端：监听已完成回合，有界生成下一条建议，经
 * `suggest-ghost/state` 会话事件 + `suggestGhost` 投影实时推给 client。
 * 零核心改动，纯插件挂载。
 *
 * 0.1.7 适配：内核移除了 `settings.yaml` 体系，本插件的
 *  - **用户可调项** → `Config` 里的 `.volatile()` 字段（内核把插件 Config 投影成
 *    WebUI 表单，ns = Loader 条目 id = `suggest-ghost`）；
 *  - **热数据（建议/热度/历史环）** → ignorable 会话事件 + 投影 fold
 *    （取代已不存在的 settings `_push`）。
 *
 * 冷启动语义见 ./coldstart.ts：历史环按需从会话日志物化、建议按「回合是否仍是
 * 最后一个已完成回合」语义校验，因此重启后打开页面即可用，无需等新回合。
 * @module dsh-suggest-ghost
 */

import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import z from '@deepseek-ai/schemastery';
import { traceAt, traceNote, languageTraceKeys } from './trace.js';
import { MODEL_OPTIONS_PATH, createModelCatalogHandler } from './model-catalog.js';
import type { Volatile } from '@deepseek-ai/cosmokit';
import type { Context } from '@deepseek-ai/cordis';
import type { Session, SessionId } from '@deepseek-ai/dsh-session';
import type {} from '@deepseek-ai/dsh-session-projection';
import {
  appendToRing,
  decidePersistedPush,
  HISTORY_PUSH_CAP,
  nextTrackedSuggestion,
  parsePersistedPush,
  type PersistedPushLocation,
  seedRingFromLog,
  SUGGESTION_CACHE_CAP,
  suggestionFieldsFor,
  suggestionIsCurrent,
  lastCompletedTurnInLog,
  userTextOfEvent,
} from './coldstart.js';
import type { PersistedPushVerdict } from './coldstart.js';
import {
  COMPLETION_DEADLINE_MS,
  completionFaultMessage,
  decideCompletionEntry,
  decideInflightPreemption,
  startBoundedCompletion,
} from './completion-gate.js';
import type { CompletionGateDecision } from './completion-gate.js';
import { SUGGEST_EVENT } from './domain.js';
import type { SuggestGhostHotEntry, SuggestGhostSuggested } from './domain.js';
import {
  DeferredWriteQueue,
  DEFERRED_PUMP_MS,
  decideClearOpsDrain,
  decidePushDrain,
  errorText,
  triageWriteFailure,
  decideHotPush,
  HOT_PUSH_WINDOW_MS,
} from './deferred-writes.js';
import type {
  DeferredItem,
  DeferredKind,
  DeferredPushItem,
} from './deferred-writes.js';
import { faultSignature } from './fault-signature.js';
import { flattenConfig, formatStreamMetrics, resolveConfig } from './generate.js';
import { DEFAULT_COMPLETION_CONTEXT_CHARS } from './generate.js';
import type { Config as GenerateConfig, FlatConfig, ResolvedPluginConfig } from './generate.js';
import { generateSuggestion, generateCompletion, sessionEvents } from './generate.js';
import { sanitizeCompletion } from './inline.js';
import { createLiveSettings, pickNamespaceRow } from './live-settings.js';
import { HOT_TABLE_MAX_ENTRIES, HOT_TABLE_MAX_ENTRIES_LIMIT, HOT_TABLE_MIN_ENTRIES } from './hotness.js';
import { completionFailureSummary, isCompletionFailureVisible } from './completion-gate.js';
// #214 R4：网络失败冷却的判据本体（纯模块，冒烟穷尽）与传输层类别判据。
// 这两个 import 刻意**不**从 `./client/**` 引任何东西——宿主引客户端面等于把浏览器面
// 拽进 node 侧，`src/network-failure.ts` 头部写了这份副本存在的理由与收口路径。
import {
  backoffSkipTrace,
  backoffBypassTrace,
  createBackoffState,
  decideBackoff,
  isBackoffIdle,
  noteFailure,
  noteSuccess,
} from './completion-backoff.js';
import type { BackoffState } from './completion-backoff.js';
import { isNetworkFailureText } from './network-failure.js';
import { parseHotnessOps, setupHotnessPersistence } from './hotness-store.js';
import type { ParsedOpsResult } from './hotness-store.js';
import { applySuggestGhostProjection, initSuggestGhostProjection, suggestGhostSchema } from './projection.js';
import { PROMPT_MAX_CHARS, promptSource } from './prompt-override.js';
import { canRegisterSettingsNamespace, namespaceRowsOf, projectionRegisterMode } from './kernel-compat.js';
import { EMPTY_PUSH, mergeLiveConfig, SUGGEST_GHOST_NAMESPACE } from './settings.js';
import { prefixSafeClean } from './sanitize.js';
import { GhostStreamHub } from './stream.js';
import { GHOST_STREAM_SERVICE_KEY, registerGhostStreamService } from './stream-service.js';
import {
  hotAckFields,
  initialRepeatTraceGate,
  repeatTraceSuffix,
  stepRepeatTrace,
} from './trace-gate.js';
import { PROJECTION_KEY } from './domain.js';
import type { SuggestGhostProjection } from './domain.js';
// #127 重出：判据（配额/冷却/负向约束/留痕构造）与判同口径都是**纯函数模块**。
// `text-match` 是宿主与客户端共用的那**一份**归一化（客户端经 `src/client/history.ts`
// 的 re-export 引它）——判同口径分叉的两种方向都只会长成「按了没反应」，见该文件头部。
import { hashText32, isSameText } from './text-match.js';
// #227 无人在场的闸：子代理会话与「不生成建议的项目目录」两条判据。判据本体是纯函数
// （`src/audience-scope.ts`），这里只接线——`scripts/audience-scope-smoke.ts` 逐格断言。
import {
  audienceTraceFields,
  decideAudience,
  EXCLUDE_CWD_MAX_CHARS,
  parseExcludeRules,
} from './audience-scope.js';
import type { AudienceVerdict } from './audience-scope.js';
import {
  REGEN_TABLE_CAP,
  beginRegen,
  emptyRegenRecord,
  buildAvoidBlock,
  decideRegen,
  noteRejected,
  regenAbortedTrace,
  regenDuplicateTrace,
  regenFailedTrace,
  regenLandedTrace,
  regenNoBasisTrace,
  regenRefusedTrace,
  regenStartedTrace,
  refundRegen,
} from './regen.js';
import type { RegenRecord, RegenRefuseReason } from './regen.js';

/**
 * 用户可调项：逐字段标 `.volatile()`。0.1.7 让字段出现在 WebUI 设置页的开关
 * 就是它 —— `dsh-settings` 的 `volatileForm()` 递归下探、只收 `meta.volatile`
 * 的节点（`Config` 这层对象本身不能标：标了会让整棵子树都变成表单，策略参数
 * 一并暴露；也不能把 `z.object({...}).volatile().dict` 摊平再 spread ——
 * 摊平会丢掉每个字段自己的 `meta`，实测直接导致整张表单不可见）。
 *
 * 语义与 `dsh-client-ui-theme` 的 `preference` / `fontSize` 完全一致：解析后拿到的
 * 不是裸值而是一个**引用**（cosmokit 的 `Volatile<T>`），读值必须走 `.get()`。
 * **落盘语义（2026-11-26 实测更正，别再按旧说法推）**：这些字段**会**写进 profile 补丁。
 * 从设置页写一次，`cordis.patch.yml` 里该条目的 `config` 下就多一行，且**重启后仍在**；
 * 一次无关字段的写入与宿主自己的一次 `_hot` 回写都不会把它挤掉。
 * 代码面对得上：`dsh-settings` 的 `write()` 走
 * `configEditor.edit(entry, () => mergeLayers(strip(raw, form), next))`，`next` 里就带着
 * volatile 值；而 `dsh-config-editor` 整个包 `grep volatile` = 0 命中，它不做二次剔除。
 * （本注释此前写的是「内核写盘时把它们从 profile 文档里剔除，只活在 Loader 条目的内存
 * config 里，不污染手改的补丁文件」——**那句是错的**，会让人以为补丁里不该出现这些键，
 * 进而把盘上真实存在的行当成脏数据删掉。）
 * ⇒ 实际含义：一个长文本设置项（如 `suggestionPrompt`，上限 6000 字）会原样进用户手改的补丁。
 *
 * 这些字段**取代** 0.1.5/0.1.2 时代的 `suggest-ghost` settings 命名空间：
 * 0.1.7 删除了 `ctx.settings.register()`，命名空间不再由插件注册，而是内核把
 * 插件自己的 Config schema 投影成表单（ns = Loader 条目 id = `suggest-ghost`）。
 *
 * **依赖下限是 `@deepseek-ai/schemastery@^3.18.3`，不是 `^3.18.1`。**
 * `.volatile()` 是 3.18.3 才加入 schemastery 的；3.18.1 / 3.18.2 上调用它得到
 * `TypeError: ....volatile is not a function`。这**不是运行期异常，而是模块求值
 * 期的硬失败**——整个插件条目加载不了，0.1.7 会在 Web 启动时报
 * `1 entry did not activate` 并挡住界面。所以 peer 范围必须卡在 3.18.3 起，
 * 放宽到 `^3.18.1` 会让 pnpm 解析出旧版并直接炸掉。
 */
const EditableFields = {
  /** 最终框架化用户提示的最大 UTF-8 字节数。 */
  maxInputBytes: z.natural().min(1).default(4096).volatile(),
  /** 建议生成输出令牌上限（默认 1024；推理模型需留足预算）。 */
  maxOutputTokens: z.natural().min(1).default(1024).volatile(),
  /** 辅助请求端到端截止时间（毫秒）。 */
  timeoutMs: z.natural().min(1).default(60_000).volatile(),
  /** 转录尾部保留的最近完成回合数（默认 3：保留近期上下文）。 */
  maxRecentTurns: z.natural().min(1).default(3).volatile(),
  /** 转录字符预算。 */
  maxTranscriptChars: z.natural().min(1).default(12_000).volatile(),
  /** 是否启用长会话上下文摘要（默认开）：旧消息被裁剪时提取摘要保留关键信息。 */
  contextSummaryEnabled: z.boolean().default(true).volatile(),
  /** 上下文摘要最大字符数（仅 contextSummaryEnabled 时生效）。 */
  contextSummaryChars: z.natural().min(100).default(1500).volatile(),
  /** 建议可见字符上限。 */
  maxSuggestionChars: z.natural().min(1).default(240).volatile(),
  /**
   * 显式路由对；`z.string().default('')` 而非 `min(1)`：留空表示「继承主请求
   * 最近记录的路由」。若保持必填，volatile 表单会把插件逼成「不填就不能启动」，
   * 而继承语义恰恰要求它是可选的。
   */
  provider: z.string().default('').volatile(),
  model: z.string().default('').volatile(),
  /**
   * #47：**是否允许继承「本会话最近一次请求的路由」，默认 false**。
   *
   * 默认必须关：开着就是这次的故障形状 —— 主会话切到一条 401 的路由，建议与停顿补全全部
   * 跟着漂过去，全线哑掉而界面上看不出来。关掉之后，未显式配置的辅助调用走**部署默认**
   * （宿主 `agentDefaultModel`），与"主会话现在用哪条"解耦。
   */
  inheritSessionRoute: z.boolean().default(false).volatile(),
  /** LLM 下一条建议开关（默认开）；关闭后每回合不再调用建议模型。 */
  llmEnabled: z.boolean().default(true).volatile(),
  /**
   * **不生成建议的项目目录**（Gitea #227，默认空串 = 不排除任何人）。
   *
   * 一行一条，按 `session.header.cwd` 的**目录边界**匹配（`/a/app` 不命中 `/a/app2`，
   * 判据在 `src/audience-scope.ts`，冒烟逐格断言）。命中则跳过**建议 / 停顿续写 / 换一条**
   * 三条模型路径；历史前缀补全与热度统计照常——它们不花钱。
   *
   * 为什么这一项必须是字符串而不是结构化数组：设置表单只投影 `.volatile()` 的标量
   * （`dsh-settings` 的 `volatileForm()` 递归下探、遇非标量节点整支丢弃），
   * 数组在设置页上会**整项消失**。多行文本是这条链上唯一能表达列表的形态，
   * 与 `suggestionPrompt` / `completionPrompt` 同一套路。
   *
   * 空串是**合法值**（= 不排除），所以不能写 `min(1)`：那会让「清空回不排除」写不进去，
   * 与 `dismissKey` / 提示词同一条判据。
   *
   * 无人在场还有另一种形态——派生会话（`header.origin` 为 `subagent` 子代理或
   * `side` 侧边会话，内核 0.2.3 起有后者）——那是结构事实，本插件**无条件跳过**，
   * 刻意不给开关（见 `audience-scope.ts` 模块头与 `ABSENT_ORIGINS`）。
   */
  // `.max()` 与设置卡片用的是同一个常量（`audience-scope.ts`），不在两处各写一个数字：
  // 分叉的后果是「界面放过、内核拒绝」，而内核那次拒绝在 `save()` 里读不到结论
  // ⇒ 用户看到的是「点了保存、值没变」。设上限的理由见那个常量自己的注释。
  llmExcludeCwd: z.string().max(EXCLUDE_CWD_MAX_CHARS).default('').volatile(),
  /**
   * 「下一条建议」这次辅助调用的推理档位（#35）。
   *
   * **默认空串 = 不传 = 沿用路由自己的默认档位**，不是 `low`。理由实测过：
   * 档位是**按 provider 按 model** 声明的，本机 qoder-route 的 18 个模型里有 9 个
   * 根本没有 `reasoningEfforts` 段（efficient / fast / lite …）——给它们带任何档位，
   * 适配器在发请求之前就返回 UNSUPPORTED_REASONING_EFFORT（0-20ms 失败），
   * 一个非空默认值等于把整条建议路径配成必然失败。
   * 判据与 provider/model 同套（见 generate.ts 的 `effortOf`），所以这里同样不能用
   * `min(1)`；档位 id 由适配器定义，本插件不校验，被拒时生成侧**退一档重发一次**
   * 并在留痕里打 `effort_rejected=1`。
   * 也别拿它当「关思考」的开关：qfmodel 连 `off` 都拒（profile 只声明
   * low/medium/xhigh），只有显式声明了 off 的路由才接受。
   */
  suggestionReasoningEffort: z.string().default('').volatile(),
  /**
   * 流式投递（#108 决策 ①：明知当前路由收益中位 1.8% / 91ms 仍做，取的是观感）。
   *
   * **默认 false**，直到实测数字交出去、用户点头才开。开=走 typert stream 逐帧推净化
   * 前缀；关=与今天逐字一致（宿主侧不传 delta 回调、客户端不开流）。
   *
   * ⚠️ 这是**配置项**，不是 volatile 载体格 ⇒ 不需要登记 `live-settings.ts` 的
   * `TRANSPORT_KEYS`（那四个 `_ops`/`_push`/`_hot`/`_residual` 是载体白名单，
   * 把配置键写进去会被加载期不变量直接抛）。增量帧**不落盘**，所以也不新增任何格。
   */
  streamingDelivery: z.boolean().default(false).volatile(),
  /**
   * 生成中的**光标呼吸**（C1）。**默认关，实验性**。
   *
   * 效果是让原生 `caret-color` 在语义蓝与主文本色之间来回，用来回答"它到底在不在
   * 生成"。默认关的两条理由：①它改的是**光标**——编辑器里语义最强的一件东西；
   * ②本环境的在途时长实测 19~28 秒，指示本身该在真实使用里先观察一轮。
   *
   * 与 `boxGlowEnabled` **完全独立**：两者的 CSS 各自成条、各自挂在不同的宿主元素上，
   * 同时开也是两者叠加，不存在谁盖住谁。
   */
  caretGlowEnabled: z.boolean().default(false).volatile(),
  /**
   * 生成中的**输入框呼吸光**（V4）。**默认关，实验性**。
   *
   * 画在宿主 composer 卡片上（`[data-composer-card]::after` 内描边），不碰宿主的
   * `box-shadow`、不参与布局。只表达"这个输入区在忙"，**不指位**——补全会落在哪儿
   * 由幽灵自己说。
   *
   * 默认关（2026-11-09 改）：这两项整体按"实验性"发布——观感与在 19~28 秒长当下的
   * 干扰程度仍需真实使用观察，与 `dsh-later` 的「高级语法」同一口径：默认关、
   * 设置里标「实验性」、想用的人自己打开。
   */
  boxGlowEnabled: z.boolean().default(false).volatile(),
  /** 是否启用历史前缀补全。 */
  historyEnabled: z.boolean().default(true).volatile(),
  /** 是否跨会话搜索历史（false = 仅当前会话）。 */
  historyCrossSession: z.boolean().default(false).volatile(),
  /** 历史补全最多参考的历史条目数（0 = 不限）。 */
  historyMaxEntries: z.natural().min(0).default(50).volatile(),
  /** 草稿至少输入多少字符才触发历史补全（默认 2）。 */
  historyMinChars: z.natural().min(1).default(2).volatile(),
  /**
   * 跨会话热表的条目数上限。volatile，且改了要**当场收敛**（见 onRefresh 里的 enforceCap）。
   * 区间与默认值的依据是实测，不是偏好：每条落盘 ≈362 B（真档案 2000 条 / 707 KB），
   * 而存储域每次写都是全量重写 + fsync，flush 时机是回合结束。推导写在 `src/hotness.ts`
   * 的常量上方（含 #152 之后「只落盘 count>=2」使每回合 I/O 约降 5 倍的说明）。
   */
  hotnessMaxEntries: z.natural().min(HOT_TABLE_MIN_ENTRIES).max(HOT_TABLE_MAX_ENTRIES_LIMIT).default(HOT_TABLE_MAX_ENTRIES).volatile(),
  /** 停顿续写开关（默认开）；草稿非空且历史未命中时，停顿后由 LLM 续写。 */
  inlineEnabled: z.boolean().default(true).volatile(),
  /** 停顿多久后触发续写（毫秒）。 */
  inlineDelayMs: z.natural().min(100).default(100).volatile(),
  /** 草稿至少输入多少字符才触发续写。 */
  inlineMinChars: z.natural().min(1).default(4).volatile(),
  /** 续写可见字符上限。 */
  inlineMaxChars: z.natural().min(1).default(160).volatile(),
  /**
   * 续写上下文的字符上限（Gitea #190）。**默认值就是那道裸魔数**，所以不填 = 今天的行为。
   *
   * 生效值是 `min(转录字符预算, 这一项)` —— 保留 `min` 而不是直接换成新键，是为了
   * 不悄悄改变"把预算调到 2000 以下"那批既有配置的行为（那类用户会看到续写上下文变大）。
   * 上限本身是延迟保护：续写跑在用户停手等待的路径上，上下文越长首块延迟越高。
   *
   * 为什么这一项该做成可调而 `COMPLETION_DEADLINE_MS` 不该：超时值从没出现在任何用户文案里，
   * 硬编码不会说谎；而这道上限绑住的正是设置页公开暴露的那一项，文案已经对用户在说谎。
   *
   * 默认值引 `generate.ts` 的单点常量，不在此抄数字 —— 抄来的默认值会与两处
   * `readVolatile` 的兜底分叉（判据钉在 `scripts/completion-context-smoke.ts` 第 1 组）。
   */
  completionContextChars: z.natural().min(1).default(DEFAULT_COMPLETION_CONTEXT_CHARS).volatile(),
  /**
   * 停顿续写这次辅助调用的推理档位（#35）。语义与 `suggestionReasoningEffort`
   * 完全一致（**默认空串 = 不传 = 继承**，被拒则退一档重发一次），单列一项是因为
   * 续写与建议的延迟预算根本不同：续写在用户停手等待的路径上，建议藏在回合边界
   * 之后没人等。想压续写的首块延迟，先在这里填一个**该模型声明过**的档位。
   */
  completionReasoningEffort: z.string().default('').volatile(),
  /**
   * 「下一条建议」的提示词（Gitea #182）。**默认空串 = 内置模板逐字不变**。
   *
   * 三条与 `completionReasoningEffort` 同族的判据，都因为同一个理由：
   *  - 不能写 `min(1)`：空串是这一项的**默认形态**（= 用内置），必填等于把插件逼成
   *    「不抄一份提示词就不能启动」，而「清空回内置」这条路径会当场写不进去；
   *  - `.max(PROMPT_MAX_CHARS)`：唯一的硬上限在 schema，卡片只是提前挡一道（写失败时
   *    卡片的 `save()` 读不到结论，表现是「点了保存、值没变」，所以必须客户端先拦）；
   *  - 必须标 `.volatile()`：内核 `SettingsForms.write()` 只接受 volatile 路径，
   *    非 volatile 直接抛（与 `_ops` / `_push` 那几个载体同一判据）。
   *
   * 展开规则（`{{builtin}}` / `{{language}}` / `{{maxChars}}`）与续写路径共用
   * `src/prompt-override.ts`，推导见 `docs/editable-prompt-design.md`。
   */
  suggestionPrompt: z.string().max(PROMPT_MAX_CHARS).default('').volatile(),
  /** 停顿续写的提示词，语义同 `suggestionPrompt`（内置的是 `inlinePrompt()`）。 */
  completionPrompt: z.string().max(PROMPT_MAX_CHARS).default('').volatile(),
  /** 幽灵显示时允许 → 逐词采纳。 */
  wordAccept: z.boolean().default(true).volatile(),
  /**
   * 幽灵显示时，在输入框顶部显示一行「当前键位」提示（#157，默认**关**）。
   *
   * 文案由当前生效的**键位表**（`accept-key.ts` 的 `bindingTableFor`）动态拼出，
   * 改键后提示自动跟着变；语言跟随宿主界面语言。
   *
   * ⚠️ 默认关是**用户明确要求的**（2026-11-12，Gitea #157）：
   * 这行小字每帧跟着幽灵出现/消失，属于"看一眼就够"的信息，常显对老用户只是噪声。
   * 别因为"新功能默认开更显眼"改回 true —— 那是拿存量用户的安静换新功能的曝光。
   */
  showKeyHint: z.boolean().default(false).volatile(),
  /**
   * 输入框上方那行「这次没出来」的提示（Gitea #214 续单）。
   * 默认 **true**：失败不可见是 #139/#174 花力气治过的病，不该默认关掉。
   * 关掉只影响屏幕上那行字——留痕（`suggestion-failed` / `word-abandon`）照旧打，
   * 因为诊断面与提示面是两件事。
   */
  showFailureNote: z.boolean().default(false).volatile(),
  /** 采纳建议的输入框快捷键（默认 Tab）。 */
  acceptKey: z.string().min(1).default('Tab').volatile(),
  /**
   * 「换一条」开关（#127，默认**开**）。
   *
   * 默认开的理由写进工单：这条补的是**一个缺失的交互**（用户对当前那条不满意时，
   * 界面上原本没有任何入口），不是新增一项功能成本。配额与冷却是常量、不在这里
   * （判据与先例见 `src/regen.ts` 顶部：那两个防的是「连按刷调用」，是安全边界，
   * 可配就等于把上限交给用户关掉）。
   */
  regenEnabled: z.boolean().default(true).volatile(),
  /**
   * 触发「换一条」的快捷键 spec（#127，默认 `Alt+G`）。
   *
   * `min(1)` 与 `acceptKey` 同套：空串在 `SettingsForms` 上写不进去，而空白值在
   * 两侧都会退化成「这一支永不命中」。默认值必须被 `keyCodeOf` 认得——这一条钉在
   * `scripts/keyspec-smoke.ts`，历史上「spec 写了表里没有的主键 ⇒ 静默不生效」
   * 是本仓真实踩过的坑（`src/client/index.ts` 的 `parseAcceptKey` 注释）。
   */
  regenKey: z.string().min(1).default('Alt+G').volatile(),
  /**
   * 采纳**历史前缀补全 / 停顿续写**的快捷键 spec（默认 `Tab`）。
   *
   * 为什么单列一项而不是把 `acceptKey` 的作用域扩过去（Gitea #167 → 本单）：
   * `acceptKey` 的含义已经写在用户手上（只管「下一条建议」），同一个值在两种形态上
   * 解释不同 = 又说一套做一套。拆成两项之后每项各自说清自己管到哪。
   *
   * 允许配到字母键吗？**不允许**，但判据不在 schema 而在卡片录制端
   * （`keyspec.ts` 的 `isSafeActionKey`）：这两个形态是**边打字边出幽灵**，
   * 设成 `F` 就变成每打一个字母命中采纳、输入被建议吞掉。判据走函数而不是
   * `regex` 收窄，是因为它要能给人话报错，而 schema 拒绝只会静默写不进去。
   */
  localAcceptKey: z.string().min(1).default('Tab').volatile(),
  /**
   * **逐词采纳**的快捷键 spec（默认 `Right` = 裸右方向键）。
   *
   * 旧实现这里没有设置项：`onKeyDown` 硬比 `event.code === 'ArrowRight'`，
   * `wordAccept` 只是开关。默认值写 `Right` 而不是 `ArrowRight`——
   * 前者是 `keyNameOfCode` 给出的显示名，录制端回放出来的字与存的值才一致
   * （两者都能被 `keyCodeOf` 命中，但写 `ArrowRight` 会让卡片里显示成另一个词）。
   */
  wordAcceptKey: z.string().min(1).default('Right').volatile(),
  /**
   * **关闭幽灵**的快捷键 spec（默认 `Escape`；**空串 = 本插件不接管关闭动作**）。
   *
   * 这一项是五个键位里唯一允许留空的：`min(1)` 会让「关掉这个动作」写不进去
   * （与 `suggestionPrompt` 同一判据——空串是合法取值，不是缺失）。
   *
   * 为什么需要它：提示行一直写着「Esc 关闭」，而 `onKeyDown` 里**从来没有** Escape 分支
   * ——那行字承诺的是一个不由本插件实现的键（`docs/keybinding-settings-design.md` §1.4-1）。
   * 现在补上实现，并把键面交给用户；留空时提示行也不再出现这一句。
   */
  dismissKey: z.string().default('Escape').volatile(),
  /**
   * **「别再给我补这句」**的快捷键 spec（本单，默认 `Alt+X`；**空串 = 不接管**）。
   *
   * 为什么与 `dismissKey` 同一条 schema 判据（`z.string()` 不带 `min(1)`）：留空是
   * 用户能明确表达的意愿（「我不要这个动作」），不能当成「缺失回落默认」。
   *
   * 为什么默认是 `Alt+X` 而不是 fish 的 `Shift+Delete`：`Delete` 不在
   * `src/client/keyspec.ts` 的 `KEY_CODES` 里，而且 `scripts/keyspec-smoke.ts` 明确
   * 钉着「Delete 不支持」（要动那条约定得连冒烟一起改，属另一件事）；`Alt+D` 则是
   * Chrome/Edge 的「聚焦地址栏」——**浏览器原生绑定**，`yield-key.ts` 的让路判据
   * （读 `defaultPrevented`）防不住它（原生动作不会设这个位）。
   */
  forgetKey: z.string().default('Alt+X').volatile(),
  /**
   * 建议语言模式：'auto' = 自动推断（结合 UI 语言 + 用户消息文字分布）；
   * 'zh' / 'zh-TW' / 'en' / 'ja' / 'ko' / 'ru' / 'fr' / 'de' / 'es' = 强制指定语言。
   * 未知代码在 host 端回退 English（见 generate.ts 的 LANGUAGE_NAMES）。
   */
  languageMode: z.string().default('auto').volatile(),
  /**
   * UI 语言先验权重（仅 auto 模式生效）：值越大越倾向 UI 语言。
   * 默认 100 ≈ 2-3 条中等长度消息的置信度。
   */
  uiLocaleWeight: z.natural().min(0).default(100).volatile(),
  /**
   * client → host 的热度管理操作队列（JSON 字符串）。
   *
   * 0.1.7 的 `SettingsForms.write()` 只接受 volatile 路径（`isVolatilePath`
   * 校验，非 volatile 直接抛错），所以这个反向通道字段本身也必须标 volatile。
   * 消费后立即写回空串：清空既是「已消费」信号，也防陈旧操作在重启后重放
   * （如陈旧的 clear 把新数据清掉）。操作幂等，host 不依赖 rev 去重。
   */
  _ops: z.string().default(EMPTY_PUSH).volatile(),
  /**
   * host → client 的实时推送载荷（JSON 字符串），同上必须标 volatile 才能写入。
   * 结构与 0.1.5 时代完全一致（见 settings.ts 的 `GhostPushPayload`），故 client
   * 侧的解析与 `*SessionId` 归属守卫无需改动——变的只是字段载体。
   */
  _push: z.string().default(EMPTY_PUSH).volatile(),
  /**
   * host → client 的实时推送载荷·**热度格**（#36 建议 2）。
   *
   * 装 `{hot, total, history, historySessionId}`（见 settings.ts 的 `GhostHotPayload`），
   * 与 `_push`（建议格）分开的唯一理由：两者节奏不同。热表**每次用户输入**都会变，
   * 而建议每回合最多一次。挤在一格时，热度变化会逼着建议那一格一起被重写、客户端也
   * 无从分辨「变的是哪一格」。拆开之后：
   *  - 两格各自有指纹，各自决定要不要写（`src/index.ts` 的 `fingerprintOfPush` / `fingerprintOfHot`）；
   *  - **同一次 flush 里两格都脏 ⇒ 合并成一次 `settings.update`**。理由不是「省一次
   *    整档重写」——补写泵不排队（probe-hmr 第二次复核），各写各的最坏只是多等一个
   *    500ms tick——而是**客户端只被叫醒一次**：一次 `describe()` 回来的就是两格的
   *    完整当前状态，两格各写会让客户端解析两遍、第二遍里热度是新的、建议是旧的。
   *  - 热度格**不进补写队列**：它每帧都会被下一帧覆盖，丢了由下一次任何变化自愈
   *    （失败时清指纹 + 载荷留在槽里等下一次 flush）；建议格才走 #47 的三态分诊与补写。
   */
  _hot: z.string().default(EMPTY_PUSH).volatile(),
  /**
   * host 自用 · **未判定残留格**（#56）。装 `{suggestion, sessionId}` 至多一条。
   *
   * 为什么需要它（而不是「把残留当别的会话的建议塞进 `_push`」）：建议格只有**一个槽位**，
   * `suggestionFieldsFor`（`src/coldstart.ts:327`）里当前会话的建议优先占格 ⇒ B 自己
   * 有建议时 A 的残留根本放不进去，那一次写照样把它清掉。有了自己的一格，保护就是
   * **构造性**的：别的会话的动作只写 `_push`/`_hot`，碰不到 `_residual`。
   *
   * 客户端**不读**这一格（未知键天然忽略）⇒ 零改动；`live-settings.ts` 的 `TRANSPORT_KEYS`
   * 已登记，不会被当配置值读进 `effective()`。
   */
  _residual: z.string().default(EMPTY_PUSH).volatile(),
};

/**
 * `Config` 解析后的取值形状。
 *
 * 显式标注的原因：两个字段组用 spread 组合时，TS 推断出的类型引用了
 * `.pnpm/...` 下的具体路径，`.d.ts` 产物无法命名（TS2742 要求可命名的标注）。
 * 标注成这个接口既让产物可命名，也让 Config 的输入/输出类型对上层可见。
 *
 * **可调项的类型是 `Volatile<T>` 而不是裸值。** `.volatile()` 把 schema 的
 * Mode 提升为 `'volatile'`，`SchemaOutput` 随之把输出映射成 `Volatile<T | undefined>`
 * （`@deepseek-ai/schemastery` 的 `SchemaOutput` / `SetRequired`）。所以这里必须
 * 逐字段写 `Volatile<...>`——否则 `z<PluginConfigValues>` 的标注与实际推断不符，
 * 报 `Type 'Volatile<boolean>' is not assignable to type 'boolean'`。
 * 读值一律走 `flattenConfig()` 的 `readVolatile()`，拿到的才是裸值。
 */
export interface PluginConfigValues {
  maxInputBytes: Volatile<number>;
  maxOutputTokens: Volatile<number>;
  timeoutMs: Volatile<number>;
  maxRecentTurns: Volatile<number>;
  maxTranscriptChars: Volatile<number>;
  contextSummaryEnabled: Volatile<boolean>;
  contextSummaryChars: Volatile<number>;
  maxSuggestionChars: Volatile<number>;
  provider: Volatile<string>;
  model: Volatile<string>;
  llmEnabled: Volatile<boolean>;
  /**
   * 不生成建议的项目目录（#227）。空串合法（= 不排除），所以是 `Volatile<string>`
   * 而不是可选字段——内核投影表单要求它在，缺失就等于设置页少一项。
   */
  llmExcludeCwd: Volatile<string>;
  suggestionReasoningEffort: Volatile<string>;
  streamingDelivery: Volatile<boolean>;
  caretGlowEnabled: Volatile<boolean>;
  boxGlowEnabled: Volatile<boolean>;
  historyEnabled: Volatile<boolean>;
  historyCrossSession: Volatile<boolean>;
  historyMaxEntries: Volatile<number>;
  historyMinChars: Volatile<number>;
  inlineEnabled: Volatile<boolean>;
  inlineDelayMs: Volatile<number>;
  inlineMinChars: Volatile<number>;
  inlineMaxChars: Volatile<number>;
  /** 续写上下文字符上限（#190），默认 2000 = 那道裸魔数。 */
  completionContextChars: Volatile<number>;
  completionReasoningEffort: Volatile<string>;
  // 提示词模板（Gitea #182）。类型必须是 `Volatile<string>` 而不是裸值，理由与本接口
  // 头部那条相同；读值一律走 `flattenConfig()` 的 `readVolatile()`。
  suggestionPrompt: Volatile<string>;
  completionPrompt: Volatile<string>;
  wordAccept: Volatile<boolean>;
  acceptKey: Volatile<string>;
  // 键位三兄弟（本单新增）。与 `acceptKey` / `regenKey` 同族 ⇒ 同时进 `generate.ts` 的
  // `EditableConfig` + `FlatConfig`、两处 `readVolatile`、`live-settings.ts` 的 `SETTING_SPECS`
  // 与设置卡片的 `GHOST_FIELDS`，**少一处就是「设置页显示 A、实际生效 B」**。
  // 集合比对钉在 `scripts/keybinding-registration-smoke.ts`（照 `reasoning-effort-smoke` 那套写）。
  localAcceptKey: Volatile<string>;
  wordAcceptKey: Volatile<string>;
  dismissKey: Volatile<string>;
  /** 本单：「别再给我补这句」的快捷键（空串 = 不接管这个动作）。 */
  forgetKey: Volatile<string>;
  /** #157：幽灵显示时浮一行键位提示（默认开）。 */
  showKeyHint: Volatile<boolean>;
  showFailureNote: Volatile<boolean>;
  // #127 重出。两键都进 `Volatile<...>`（`.volatile()` 把输出映射成引用，见本接口头部），
  // 与 `acceptKey` 同族 ⇒ 同时进 `generate.ts` 的 `EditableConfig`、两处 `readVolatile`
  // 与 `live-settings.ts` 的 `SETTING_SPECS`。**不照抄 `inheritSessionRoute` 的形状**：
  // 它在 `PluginConfigValues` 与两处 `readVolatile` 都缺，是一条已登记的漂移。
  regenEnabled: Volatile<boolean>;
  regenKey: Volatile<string>;
  languageMode: Volatile<string>;
  uiLocaleWeight: Volatile<number>;
  _ops: Volatile<string>;
  _push: Volatile<string>;
  _hot: Volatile<string>;
  _residual: Volatile<string>;
}

/**
 * 配置 schema（cordis 插件约定，config catalog 会原样粘贴声明）。
 *
 * 标注必须写成 `z<输入, 输出>` 两参形式，不能用 `z<PluginConfigValues>` 单参：
 * `.volatile()` 字段的**输入**是裸值、**输出**是 `Volatile<T>`（见 `ObjectS` /
 * `ObjectT`），单参标注会让两侧都被当成 `Volatile<T>`，`default()` 的入参随之
 * 对不上而报 TS2322。输入形状用 `Schemastery.TypeS<typeof ConfigSchema>` 取回。
 */
const ConfigSchema = z.object({
  ...EditableFields,
});

export const Config: z<Schemastery.TypeS<typeof ConfigSchema>, PluginConfigValues> = ConfigSchema;

/** 所需服务：LLM 路由 + 会话存储 + 设置服务。 */
export const inject = ['llm', 'sessions', 'settings'];

/** 插件名（与 cordis 条目 id 及 manifest 一致）。 */
export const name = 'dsh-suggest-ghost';

/**
 * 0.1.2 / 0.1.5 的 settings 命名空间 schema（四个 JSON 字符串载荷）。
 *
 * 只这两种代次要它：它们的 `SettingsRegistry.register(ns, schema)` 需要一个
 * **可调用**的 schema（`schema(input) => resolved`，即 schemastery 的口径）。
 * 0.1.7 起命名空间由内核从插件 Config 投影，本 schema 不再参与。
 *
 * 四个键都是字符串（JSON 文本）；给默认值 `EMPTY_PUSH`（`'null'`），与
 * 「没有推送数据」的既有语义一致。
 */
export const TransportSchema = z.object({
  _push: z.string().default(EMPTY_PUSH),
  _hot: z.string().default(EMPTY_PUSH),
  _residual: z.string().default(EMPTY_PUSH),
  _ops: z.string().default(EMPTY_PUSH),
});

/**
 * 老 SettingsRegistry 上「本命名空间是否已注册」。
 *
 * 为什么要探测而不是直接 register：重复注册会抛 `already registered`，而
 * 配合 `--patch` 手动挂载、或父层 profile 已经声明过该 ns 时，这里会先命中
 * 一次。`describe()` 是这两个代次都有的公开读面，用它判断最稳。
 */
export function settingsNamespaceRegistered(svc: unknown): boolean {
  const describe = (svc as { describe?: () => unknown }).describe;
  if (typeof describe !== 'function') return false;
  try {
    const out = describe.call(svc);
    // 「数组 / { namespaces: [...] } / Map」三种形状的归一收在 kernel-compat.ts 的
    // `namespaceRowsOf`：那里逐代次记了哪一代是什么形状、怎么证的（Gitea #231 的 F 项）。
    // 行内取键判据**留在这里**（`ns ?? name`）：它容的是 0.1.x 老行形状，与 live-settings
    // 只认 `row.ns` 的口径不同，两处差异由 scripts/kernel-compat-shape-smoke.ts 双向钉住。
    for (const row of namespaceRowsOf(out)) {
      const ns = typeof row === 'string'
        ? row
        : (row as { ns?: unknown; name?: unknown } | null)?.ns ?? (row as { name?: unknown } | null)?.name;
      if (ns === SUGGEST_GHOST_NAMESPACE) return true;
    }
  } catch {
    /* 读不到就当没注册，走注册分支 */
  }
  return false;
}

/** 每会话生成状态：防重入、可中止。 */
interface SessionState {
  /** 日志中已生成建议的最新回合号（重载/恢复后避免重复生成）。 */
  lastSuggestedTurn: number;
  /** 在途生成；新回合会中止旧生成。 */
  pending: { readonly turn: number; readonly controller: AbortController } | undefined;
  /** 上次建议的语言（语言惯性：短消息无足够信号时回退）。 */
  lastLanguage: string | undefined;
  /**
   * 在途**重出**（#127）。刻意与 `pending` 分槽，不复用：
   *  - `pending` 带着 `turn` 参与 `handleTurnEnd` 的同回合幂等判据，regen 混进去会让
   *    「回合结束时那条正常建议」被自己刚发起的重出挡掉（正是本条要避免的形状）；
   *  - 中止方向是单向的：新的 `turn/end` 中止在途 regen（下面的 `abortRegen`），
   *    反过来 regen **不**中止回合建议。
   * 卸载路径（`ctx.effect` 的收尾）与 `pending` 一起中止。
   */
  regen: { readonly turn: number; readonly controller: AbortController } | undefined;
}

/** 从会话日志恢复已建议的最新回合号。 */
function lastSuggestedTurnInLog(session: Session): number {
  let last = 0;
  // 跨代读取：0.1.2 起没有 `session.events`（见 generate.sessionEvents）。
  for (const event of sessionEvents(session)) {
    if (event.type === SUGGEST_EVENT && typeof event.data.turn === 'number') {
      last = Math.max(last, event.data.turn);
    }
  }
  return last;
}

/**
 * `generateCompletion` 的成功返回值形状。
 *
 * 之所以要在调用点显式写出来：`startBoundedCompletion<T>` 的 `T` 只由 `generate`
 * 一处提供候选，而 `deliver` 在参数对象里排在它前面，推断拿不到候选就把 `value`
 * 定成 `unknown`（实测报 TS18046）。显式类型参数比到处 `as` 干净。
 */
type CompletionValue = Awaited<ReturnType<typeof generateCompletion>>;

/**
 * 热度格被拒后由事务外 pump 补写的**次数上限**（2026-10-22 事故护栏）。
 *
 * 为什么是 3 而不是 `DEFERRED_MAX_ATTEMPTS`（8）：热度格是**整份当前快照**，不是
 * 「用户刚等的东西」——它每帧都可能被下一帧覆盖，晚 1.5s（3 × 500ms）落盘与晚 4s
 * 落盘对产品没有区别；而每次补写都占同一把 profile 锁，预算给大了只是加剧本仓与
 * 其它写者的锁竞争（`atomic-write: timed out waiting for the writer lock` 的来源）。
 * 到点丢弃后清指纹，下一次状态推送（打字/回合结束/pull 应答）会重建一份**更新**的
 * 快照，不会丢数据。
 */
export const HOT_DRAIN_MAX_ATTEMPTS = 3;

/** 热度格写合并窗口的长度在此 re-export，冒烟从 `lib/index.js` 读它更顺手。 */
export { HOT_PUSH_WINDOW_MS, decideHotPush } from './deferred-writes.js';

/**
 * pull 消费行的同一会话连续重复留痕间隔（2026-10-23 降噪，见
 * `consumeOps` 里的计数段）。
 *
 * 取 5 的理由是它对上了客户端的退避阶梯：`PULL_MAX_ATTEMPTS=4` + 首发 = **一个阶梯
 * 正好 5 条 pull**，所以 `#1` 与 `#5` 各打一行——第一行证明「这个会话开始对账了」，
 * 第五行证明「它把重试预算跑满了、宿主应答没被确认」。中间的 2/3/4 条是同一条消息
 * 的复读（宿主侧动作逐字相同），把它们并掉不丢任何判据。
 */
export const PULL_REPEAT_TRACE_EVERY = 5;

/**
 * 挂载插件：监听完成回合、按会话生成建议、注册投影单元，并把配置暴露
 * 到 WebUI 设置页（settings 命名空间，live 生效）。
 * @param ctx - 提供 LLM 与会话服务的 cordis 上下文。
 * @param config - 必填的有界生成策略。
 */

/**
 * `_ops` / `_push` 通道的**语义留痕**唯一落点（模块级，所以 apply() 入口也能用）。
 *
 * ⚠️ **这里必须是 `console.log`。改回 `ctx.logger` 单通道等于把留痕删掉**：
 * 宿主全局只有一个 logger exporter（`@deepseek-ai/dsh-app-boot` 的 `boot()` 内，行号见
 * `docs/internals-cordis-settings-pitfalls.md` 的代次对照表，
 * `levels:{default:2}` 挡掉 debug、回调只收 warn/error 所以 info 也丢），而它攒的
 * startupLogs 只在**启动失败**时由 `dsh/lib/bin.js:158 reportStartupFailure` 写盘
 * → 健康进程里 ctx.logger 一个字都不落任何地方。`console.log → stdout → tee
 * ~/.dsh/dsh-web.log` 是运行期唯一可见面。
 * 语义留痕（收到什么 op / 消费结果 / 被拒原因 / 写后凭证 / 本次加载的构建）
 * 不属于「可清理的调试噪声」，别把它和现场 dump 一起删。
 */
const traceOps = (message: string): void => {
  traceAt('debug', message);
};

/**
 * 本模块被加载时那份产物的 mtime（在**模块顶层**求值，所以它记的是"这次加载读到的
 * 文件"，而不是之后某个时刻盘上的最新版本）。
 *
 * 为什么值得记：本仓 `lib/` 是入库产物、宿主加载 `lib/index.js`，而 `src/` 改了不重建、
 * 或重建后进程没重载，都会让「我改完了」和「跑的是旧字节」同时成立且无法区分
 * （issue #20 记的就是这种白跑一轮）。有这一个值，任何一次 apply() 打印出来的时刻
 * 与当前盘上时刻一比就知道差了几份构建。
 */
const LOADED_ARTIFACT_MTIME = (() => {
  try {
    return statSync(fileURLToPath(import.meta.url)).mtime;
  } catch {
    return null;
  }
})();

export function apply(ctx: Context, config: GenerateConfig): void {
  // 每次挂载打一行，回答两件事：**这个进程现在跑的是哪份构建**（mtime），以及
  // 刚才那次改动有没有真的把模块换进来（hmr partialReload 会重新 apply）。
  // 只在挂载时出现，正常一次进程一到几行，不是可清理的调试噪声。
  traceNote(`apply called; artifact mtime=${LOADED_ARTIFACT_MTIME?.toISOString?.() ?? 'unknown'}`);
  /**
   * 本 fiber 是否已经在卸载路径上（Gitea #219，2026-12-03 live 崩溃的根因）。
   *
   * ## 它防的是「卸载之后还在摸服务」这一条，不是某一个 bug
   *
   * live 实测（`~/.dsh/dsh-web.log`，`dsh: fatal load failure` 整进程退出）：
   *
   * ```
   * Error: cannot get required service "sessions" in inactive context
   *   at currentSuggestionFor (lib/index.js:1129)   ← ctx.sessions.get 这一行
   *   at statePushOf         (lib/index.js:2673)
   *   at onSettle            (lib/index.js:1535)
   *   at settle              (lib/completion-gate.js:403)
   *   at                     (lib/completion-gate.js:439)   ← run.generate().then(...)
   * ```
   *
   * 机制：cordis 的 `_unload()` 先把 `fiber.store = undefined`，**再**跑各 effect 的
   * disposer（实测：disposer 里读服务仍成功，disposer 返回之后才抛）。于是
   * 「卸载时 abort 在途生成 → 底层请求稍后才 reject / 墙钟上界稍后才到点 → settle →
   * onSettle → pushToClient(statePushOf(id)) → currentSuggestionFor → ctx.sessions.get」
   * 这条**异步尾部**必然踩在一个已经摘空服务的 ctx 上。这个 throw 发生在 `.then`
   * 反应里 ⇒ `unhandledRejection` ⇒ `dsh-app-boot` 的 `installFailLoud` 走
   * `proc.exit(1)`（它给 `unhandledRejection` 打的标签恰好是 `fatal load failure`，
   * 看着像装机失败、其实是运行期的未捕获拒绝）。**整个 dsh web 进程就此消失** ——
   * 用户看到的就是「跑着跑着自动断掉」。重载越频繁（unlag 刷新 / HMR / 设置写入）
   * 越容易撞上，因为撞上需要的只是「卸载时有在途生成、且它晚于卸载落定」。
   *
   * ## 为什么是「入口闸门」而不是在每个续体里补 try/catch
   *
   * 会摸服务的入口不止一条（`onSettle`、`settleRegen`、`handleTurnEnd` 的 then、
   * 补写泵、`settings/document-updated` 的 handler）。逐点加守卫的失败模式是
   * **漏一个点就整进程退出**，而且这种漏点在重载路径上极难测。所以判据只留一处：
   * 卸载之后**任何异步续体一律先问这一位**，为真就直接返回（不推状态、不写盘、
   * 不碰服务）。留痕走 `console` 通道（`traceOps`/`console.debug` 不经 cordis
   * 服务，卸载后仍可用），所以「卸载后的收口被丢弃」不是静默。
   *
   * 置位时机：`ctx.effect` 的 disposer 里**第一行**（早于 abort、早于 flush），
   * 保证任何被 abort 唤醒的续体看到的一定是真值。
   */
  let disposed = false;
  const resolved = resolveConfig(config);
  const states = new WeakMap<Session, SessionState>();
  const tracked = new Set<SessionState>();
  // 全局跨会话热度表（增量，随 user/message 事件累积），并经 storageDomain
  // 持久化频次（宿主未挂 storageDomain 时自动降级为纯内存）。
  // `forget` = 忽略表（「别再给我补这句」）：与热表同域、另一张表，判据见 `src/forget.ts`。
  // 上限走**求值器**而不是构造时取值：热表是长驻对象，而这是设置项。
  // 闭包引用 `effective`（同文件后面定义）是安全的——apply() 同步跑完后它才存在，
  // 而这个 getter 最早也在异步的存储恢复/记账路径上才被调用；同形态的先例是 historySnapshotCap。
  const { hotness, forget, persistence } = setupHotnessPersistence(ctx, {
    maxEntries: () => effective().hotnessMaxEntries,
  });

  // ── 流式投递的宿主侧通道（#108 决策 ①，默认关）────────────────────────────
  // 帧只活在这个内存对象上：**不写 settings、不落盘、不碰 configEditor.edit**
  // （验收硬判据：增量帧的 `push landed` 计数恒为 0）。终帧之后照旧写一次 `_push`，
  // 那才是权威态（#56/#88/#93 的冷启动/重连/重启语义全挂在那次写上，不许"顺手优化"掉）。
  const streamHub = new GhostStreamHub();
  /** 通道是否真的挂上了（拿不到协议包的老代次 = false ⇒ 全程走现状路径）。 */
  let streamChannelReady = false;
  void registerGhostStreamService(ctx, streamHub, () => effective().streamingDelivery === true)
    .then((registered) => {
      streamChannelReady = registered;
      // 只有开了流式才值得留这一行；关着时不新增任何启动噪声（默认阈值下 debug 也不刷屏）。
      // 成功保持静默（#98「健康进程 0 行」）；只有"用户开了流式却注册不上"才升到 warn ——
      // 那是一次**用户可见的静默降级**（幽灵退回整块到达），必须默认可见（#97/#104 同族）。
      if (registered) {
        traceOps(`stream channel registered service=${GHOST_STREAM_SERVICE_KEY}`);
      } else if (effective().streamingDelivery === true) {
        traceAt('warn', 'stream channel unavailable: protocol package not resolvable'
          + '（streamingDelivery 已开启 ⇒ 幽灵退回整块到达；检查协议包能否从部署路径解析）');
      } else {
        traceOps('stream channel unavailable: protocol package not resolvable');
      }
    })
    .catch((error: unknown) => {
      streamChannelReady = false;
      // 栈一并打出来（2026-12-14 加的，理由与 §24.4 给设置写面补 `settings.writeStack` 同一条）：
      // 只凭那句 message 认不出成因。实测它就认不出来——真宿主（DSH 0.3.0-rc.1）报
      // `cannot get property "root" without inject`，而 30 个包里都能发生这句话；
      // 是栈把它指向 `dsh-typert-protocol` 的 `provideInvocationAccessor`，
      // 再顺着解析路径发现那是**一条 2026-10-29 的陈旧软链**（见 FINDINGS §26）。
      // 只取 4 帧：这条留痕每次 apply 最多一行，栈太长会把日志冲掉。
      const stack = error instanceof Error && typeof error.stack === 'string'
        ? ' || stack: ' + error.stack.split('\n').slice(1, 5).map((line) => line.trim()).join(' <- ')
        : '';
      traceFault('stream-register-failed', String(error instanceof Error ? error.message : error).slice(0, 200) + stack);
    });

  // 读取生成配置的 live 值：状态经 `_push` volatile 字段推给 client
  // （0.1.7 移除了 settings.yaml：字段载体从 SettingsScope 换成 volatile 配置
  // 字段，载荷结构不变）。
  let settingsSvc: { update: (ns: unknown, patch: object) => Promise<void> } | null = null;
  /**
   * 事务外排水锚点的定时器句柄（`apply()` 期建立，卸载时清掉；建它的时机就是这条修复
   * 的全部依据，见 `drainDeferred` 的注释）。null = 尚未建立（settings 服务未注入）。
   */
  let deferredPump: ReturnType<typeof setInterval> | null = null;
  /**
   * 补写泵是否已被证明**建在 HMR 事务里**（它捕获的 `AsyncLocalStorage` 是 `store=true`）。
   *
   * 2026-10-22 现场（0.7.1）：插件被 HMR `partialReload` 重新 `apply()`，而那次 apply
   * 跑在配置写入事务内 ⇒ 新建的 `setInterval` 继承了事务上下文，之后每一笔补写都得到
   * `HMR transactions cannot be nested`。后果不是日志（那已被上一条修复限住），而是
   * **功能全断**：pull 应答、续写、`_ops` 清空全部补不进去；客户端因此每 200ms~3.2s
   * 重发 pull（`_ops` 写入本身成功、revision 一路涨），而客户端并发的 complete 写又在
   * 抢同一个 revision ⇒ 用户看到的 `_ops write conflict retries exhausted` 与
   * `completion not shown`。**泵被毒化是这两串日志的上游**。
   *
   * 恢复判据：只要有**一笔 pump 写**被结构性拒绝，就说明当前泵的上下文是事务内。
   * 恢复时机：下一次**可证明在事务外**的回调（session/event；或任何即时写成功——写成功
   * 本身就证明当时 `store` 非 true）。那时重建定时器，捕获新的（事务外）上下文。
   * 不在事务内重建：那只会再造一个同样被毒化的泵。
   */
  let deferredPumpPoisoned = false;
  /**
   * 把**建定时器这一拍**切出 HMR 事务（若内核提供逃出手腕）。
   *
   * 背景：`partialReload` 可能**在配置写入事务内**重跑 `apply()`（agent 改插件源码后
   * 重建 `lib/` 触发），此时 `setInterval` 会捕获 `store=true`，泵从此每一笔都 nested。
   * 2026-10-22 的现场就是这种状态：pull 应答/续写/清空全部补不进去，客户端反复 pull。
   *
   * 内核里那条手腕是 `root.get('hmr').executing`（`AsyncLocalStorage`；0.2.x 运行时是
   * 普通字段，类型面标了 `private`）——`executing.exit(cb)` 实测能把 `store` 从 true
   * 打成 undefined 并让写成功（见 `docs/internals-cordis-settings-pitfalls.md` 的退路表）。
   * 本仓库的主路径仍是「在事务外的 apply 同步续体里建泵」；这里只在 `exit` 确实可用时
   * 用它兜底，取不到就原样建（不依赖它，跨代次私有化也不会崩）。
   *
   * **只用于建定时器/重建设定时器**，不用于逐笔写：定时器一旦在事务外建立，之后每一
   * tick 的上下文都是干净的，不需要每笔都碰私有面。
   */
  function runOutsideHmrTransaction<T>(run: () => T): T {
    try {
      const root = rootContextOf(ctx) as unknown as { get?: (name: string) => unknown };
      const hmr = root?.get?.('hmr') as { executing?: { exit?: unknown } } | undefined;
      const exit = hmr?.executing?.exit;
      if (typeof exit !== 'function') return run();
      // AsyncLocalStorage.exit(cb) 同步执行 cb 并返回其结果；类型面标了 private，
      // 这里按运行时的真实形状收窄（取不到就走上面的原样分支）。
      return (exit as (this: unknown, callback: () => T) => T).call(hmr!.executing, run);
    } catch {
      // 取服务/调用失败都不是致命路径：退回「正常上下文里建」，行为与旧实现一致。
      return run();
    }
  }
  /**
   * Resolve the application root context across Cordis 4 minors.
   *
   * Cordis 4.0 exposed `.root`; newer 4.x (including the 4.2.1 bundled by DSH
   * 0.3.0-rc.4) exposes it only through `Context.root` (this symbol). A plugin
   * fiber has no `.root`, so falling back to `ctx` silently attaches listeners
   * to the wrong emitter and hides the HMR service. Keep the legacy fallback
   * for older hosts declared by the peer range.
   */
  function rootContextOf(ctx: Context): Context {
    const symbolRoot = (ctx as unknown as Record<symbol, unknown>)[Symbol.for('cordis.root')];
    if (symbolRoot !== undefined && symbolRoot !== null) return symbolRoot as Context;
    return (ctx as unknown as { root?: Context }).root ?? ctx;
  }
  /**
   * **默认层**：boot 时 `resolveConfig` 产物的拍平视图。
   *
   * `resolved = resolveConfig(config)` 是**深冻结的首次解析快照**——内核每次配置
   * 写入走 `configEditor.edit → mergeLayers → 重解析`，替换 fiber 持有的新 config，
   * 旧引用不回填（issue #19 的根因）。所以这份只能当默认值 / describe() 不可用时的
   * 回退，**不能**当实时值：#19 遗留段正是 `liveSettings = flattenConfig(resolved)`
   * 与 `effective()` 的两个入参同源、都在重读这份冻结快照，导致设置页改开关在运行中
   * 不生效（boot 前改好才正常）。
   */
  const bootSettings: FlatConfig = flattenConfig(resolved);
  /**
   * **覆盖层**：用户可调项的实时视图，源自 `settings.describe()`（每次现读
   * `entry.fiber.config` 并展开 volatile，是插件内唯一可靠的实时值来源——与已修的
   * `readOps` 同一依据，只是这次用整个 `row.value`，而不只是 `_ops`）。
   *
   * 失效语义（缓存策略；热路径必读这段）：
   *  - **事件驱动为主**：`settings/document-updated(ns)` 命中本 ns 时 `invalidate()`
   *    标脏，**下一次读**才现调用 describe() 一次。事件风暴期间 N 次标脏合并成 1 次
   *    describe()，成本上界 = 读次数（每次生成 / 推送至多一次）而非事件次数。
   *  - **命中缓存零成本**：未脏且未过 TTL 时 `effective()` 返回同一个对象引用，
   *    不碰 describe()、不新建对象（`handleComplete` 每次续写、`statePushOf` 每次
   *    推送都要读，属高频）。
   *  - **TTL 兜底（默认 5s）**：万一监听没挂上 / 内核在别的 ownerContext 上 emit，
   *    最迟 5s 后自愈；代价是最多每 5s 一次 describe()。
   *  - **安全回退**：`settingsSvc` 未注入（启动早期）或 describe() 抛异常时沿用
   *    上一次权威快照（初值即 boot 默认层），永不抛——host 不能因读设置崩。两条
   *    失败路径都**清脏**（不做注定失败的重试，见 `live-settings.createLiveSettings`
   *    第 4 条），所以本回调里注入就位时**显式** `invalidate()` 一次，实时值在就位后
   *    的第一次读就到，不必等 TTL。
   *  - `_ops` / `_push` 是 volatile **传输载体**而非设置项，由 `live-settings` 的
   *    `FlatConfig` 键白名单挡在外面，不会被当配置值读进 effective()。
   */
  let liveSettingsFailed = false;
  /** 上一次已留痕的实时快照 revision（按 revision 去重，避免 TTL 刷新反复打行）。 */

  /**
   * 同类故障的累计次数（节流用）。
   *
   * 键是 **kind + 归一化后的错误签名**，不是光 kind。原因：按 kind 计数的话，
   * 「路由缺失」打了一次之后，第 2..49 次里如果混进一个**完全不同性质**的新故障
   * （锁超时、模型 4xx、投影服务缺失），它会被同一个计数器一起吞掉——那等于把
   * #17 的教训又犯一遍，而且这次是主动犯的。按签名分桶后：同类只报计数，
   * 新类立刻独立报第一条。签名里抹掉会话 id 与耗时，避免同一原因被拆成无数桶。
   */
  const faultCounts = new Map<string, number>();

  /**
   * 故障留痕：console.log（运行期可见）+ `ctx.logger.warn`（崩溃转储里也留一份）。
   * @param kind - 故障类别。同类**第一次**完整打印，之后每 `every` 次打一条带计数的——
   *   历史上 `_ops` 清空的 nested-transaction 拒绝在一个进程里刷了 372 行同样的报文，
   *   那本身就是噪声；但一次都不打就又回到「静默失败」，所以是节流而不是静音。
   */
  const traceFault = (
    kind: string,
    message: string,
    every = 50,
    level: 'warn' | 'info' | 'debug' = 'warn',
  ): void => {
    const key = `${kind}|${faultSignature(message)}`;
    const seen = (faultCounts.get(key) ?? 0) + 1;
    faultCounts.set(key, seen);
    if (seen !== 1 && seen % every !== 0) return;
    // warn = 故障（进崩溃转储）；显式传 debug 的是「会被补写」的中间态，不算故障。
    traceAt(level, `${message} [${kind} #${seen}]`);
    if (level === 'warn') ctx.logger.warn(`dsh-suggest-ghost: ${message}`);
  };

  let lastLiveTracedApplied: number | undefined;
  /** 上一次读到的热表上限；用于只在**它变化时**收敛一次，不每次刷新都空跑。 */
  let lastHotnessCap: number | undefined;
  const liveSettings = createLiveSettings({
    ns: SUGGEST_GHOST_NAMESPACE,
    // 必须是 getter 形态：settingsSvc 在 ctx.inject 回调里才就位。
    readDescribe: () => {
      const svc = settingsSvc as { describe?: () => unknown } | null;
      if (svc === null || typeof svc.describe !== 'function') return undefined;
      return svc.describe();
    },
    // 合并策略：默认层 = bootSettings，覆盖层 = describe() 提炼的实时值；
    // mergeLiveConfig 保留「provider/model 留空 = 继承主请求路由」的既有语义，并让
    // 「在设置页清空路由对」这一动作实时生效（boot 是旧读取结果，不是独立配置层）。
    merge: mergeLiveConfig,
    // 诊断走 ctx.logger（不新增 console.log 债务）。注意 describe() 失败的 TTL 重试
    // 是每 5s 一次，所以只在「真异常」上打一次 warn，恢复时补一条 info。
    // ⚠️ 但只有下面那条 `warn` 真的能落到任何地方（且仅当启动失败时进崩溃转储）：
    // 本宿主唯一的 logger exporter 的回调只收 warn/error，`info` / `debug` 会被丢弃——
    // 取证见 `traceOps` 上方那段。**所以 #19 的「设置页改了有没有生效」不能靠这几行
    // 判定**，要看 `[dsh-suggest-ghost][ops-trace]` 那侧的通道留痕，或另加一次性断言。
    onRefresh: (info) => {
      if (info.ok) {
        if (liveSettingsFailed) {
          liveSettingsFailed = false;
          traceOps('live settings recovered (describe() available again)');
        }
        // 只在 **applied（生效设置键数）变化**时留痕。判据从「revision 变了」改成
        // 「applied 变了」的依据（2026-10-22 live 统计）：旧判据下 125 行**全部**
        // `applied=25` 原样重复——宿主每写一次 `_push`/`_hot`/`_ops` 都顶 revision，
        // 这些自写回声与设置无关，是纯噪声。#19 的验收判据是「设置页改了有没有被
        // 重新读到」，它等价于 **applied 变了**（改一个开关，生效键数必动），所以
        // 换判据不丢验收信息，只丢回声。
        if (info.applied !== lastLiveTracedApplied) {
          lastLiveTracedApplied = info.applied;
          traceOps(`live settings refreshed rev=${String(info.revision)} applied=${info.applied}`);
        }
        // 热表上限是**有界资源**：用户调小之后必须当场收敛，否则要等到下一次记账才淘汰，
        // 而他刚调小就是想立刻看到「共 N 条」降下来。只在数值变化时做，避免每次自写回声都空跑。
        const capNow = effective().hotnessMaxEntries;
        if (lastHotnessCap !== undefined && capNow !== lastHotnessCap) {
          const dropped = hotness.enforceCap();
          traceOps(`hotness cap changed ${lastHotnessCap} -> ${capNow} dropped=${dropped} size=${hotness.size}`);
          // 淘汰已经通过 onChange 标脏；不 flush 就只活在内存里，重启后又回到旧条数。
          // 这里写的是 storage 域，不是 settings 格，所以不受「事务内不许再写 settings」那条限制。
          void persistence.flush();
        }
        lastHotnessCap = capNow;
        return;
      }
      if (info.reason === 'describe-threw') {
        if (!liveSettingsFailed) {
          liveSettingsFailed = true;
          traceFault('live-settings-failed', `live settings describe() failed, falling back to boot snapshot: ${String(info.error)}`, 20);
        }
        return;
      }
      // 服务还没注入：boot 早期属预期，静默降级成 boot 视图。
    },
  });
  /**
   * 当前生效配置 = boot 默认层 + describe() 实时覆盖层（身份记忆化：未刷新时
   * 返回同一个对象，读它是免费的）。describe() 不可用时退化成 boot 视图。
   */
  const effective = (): FlatConfig => liveSettings.snapshot(bootSettings);
  /** 热度快照的 top-K 上限：同属用户可调项，必须读实时视图而不是冻结快照。 */
  const historySnapshotCap = (): number => effective().historyMaxEntries;

  // ── #227：这个会话该不该为它调模型 ────────────────────────────────────────────
  //
  // 三条 LLM 路径（建议 / 停顿续写 / 换一条）的入口都过这一个判定。为什么是**共用**
  // 一个 helper 而不是每处各写一遍：判据一旦分叉，三种路径就会对同一个会话给出不同
  // 结论（一个不出建议、另一个还在烧 token），而这三种结论在界面上完全同形。
  //
  // 规则表每次现解：`effective()` 已经在设置页改动后给出新值，缓存只会引入
  // 「改了不生效」那个老形状（#19）。字符串切分的代价相对一次模型调用可以忽略。
  const audienceVerdictOf = (session: Session): AudienceVerdict =>
    decideAudience({
      // 七代次同构，逐条实测见 docs/scaffold-input-face.md §1：`header` 恒在，
      // `cwd` / `origin` 都是**可选**字段（`string | undefined`）⇒ 判不了就不跳。
      origin: session.header.origin,
      cwd: session.header.cwd,
      rules: parseExcludeRules(effective().llmExcludeCwd),
    });
  /**
   * `_ops` 的最后一次已消费载荷。0.1.7 的 volatile 字段是**引用**（`Volatile<T>`），
   * 内核写入时替换引用而非改原对象；`settings/document-updated` 只带
   * (ns, revision)，故每次都重读引用比对载荷值（引用身份不可靠：同值重写也会
   * 换引用，载荷比对才是语义判重）。
   */
  let lastOpsPayload = EMPTY_PUSH;
  /** `hotness ops applied` 行的闸门状态（判据见 consumeOps 内注释）。 */
  let hotAppliedSeen = 0;
  let lastTracedTableSize = -1;
  /**
   * pull 消费行的同会话连续重复计数（判据与取数依据见 {@link PULL_REPEAT_TRACE_EVERY}）。
   *
   * 只记**最后一个被 pull 的会话**（key 变化即重新开门，无需 Map、也不封顶：值域是
   * 「一次进程内的连续重复次数」，不是会话数量）。闸门本体是纯函数，见 `src/trace-gate.ts`。
   */
  let pullRepeatGate = initialRepeatTraceGate();
  /**
   * client 最后一次 `_ops` 写入捎带的 UI 语言（'zh' | 'en'）。
   * host 重启后为空，client 下次 pull 会重新捎带；语言检测时作为先验加成。
   */
  let clientUiLocale: string | undefined;
  /**
   * 上面那个值**到达宿主的时刻**（#137）。与它同点写入、成对读，缺了它就分不开
   * 「本次 `_ops` 确实带到了 locale」与「这是上一次写入留下的进程级残留」。
   */
  let clientUiLocaleAtMs = 0;
  /**
   * 取当前某个传输通道的载荷字符串（`_ops` / `_push`）。
   *
   * **必须走 settings 服务的 `describe()`**：内核每次配置写入会重新解析 config
   * 并替换 fiber 持有的对象，apply 参数里捕获的 volatile 引用会冻结在失效时刻的
   * 值（实测：client 写入 complete op 后，插件内的旧引用永远停在首次 pull 的
   * 载荷）。`describe()` 同步读取 `entry.fiber.config` 的展开值，是唯一权威源。
   * settings 服务尚未注入（启动早期）时回退到 volatile 引用读取。
   *
   * `_push` 与 `_ops` 走**同一个** describe 行，所以回读残留建议不必多读一次盘。
   *
   * **一次刷新代只 describe 一次**（Gitea #231 B）：走到这里时不再自己调
   * `describe()`，而是取 `liveSettings.describeOnce()`——它与 `effective()` 共用
   * 同一代的结果。启动期 `readPush` / `readResidual` / `readHot` / `readOps` 连着
   * 四次读，改前是四次全档遍历（本机 profile 约 26k–34k 字符、58 个命名空间），
   * 改后是一次；`document-updated` 那一拍同理。
   *
   * **新鲜性靠刷新代而不是这个缓存**：`liveSettings.invalidate()`（document-updated
   * 事件里、以及我们自己 `settings.update` 成功之后）开新一代，下一次读先现 describe
   * 再取行。所以刚写进 `_ops` 的新载荷不会被上一代吃掉——`describeOnce()` 返回
   * `undefined` 时下面还会**自己兜底 describe 一次**，这条路径宁可多花一次遍历，
   * 也不返回一份可能陈旧的行（历史 #1 故障形态：陈旧 `_ops` ⇒ complete 永远到不了宿主）。
   */
  const readChannel = (name: '_ops' | '_push' | '_hot' | '_residual'): string => {
    const raw = liveSettings.describeOnce();
    const row = raw === undefined ? undefined : pickNamespaceRow(raw, SUGGEST_GHOST_NAMESPACE);
    if (row !== undefined) {
      // 本代有权威行：它就是这个键的权威值。**即便这一格缺失/不是字符串也不许再
      // describe 一次**——「行在但格没有」是权威结论（该载体当前为空），不是
      // 「需要再确认」。误当成后者会让启动期四次回读白吃四次全档遍历，正是本项要
      // 消灭的成本。
      const v = (row.value as Record<string, unknown> | undefined)?.[name];
      if (typeof v === 'string') return v;
      return volatileChannel(name);
    }
    // 兜底：本代没有权威结果（服务未注入 / describe 抛异常 / 本 ns 行缺失 / 这一拍
    // 里被自己的事件推翻）。`describeOnce()` 已经尽力合并，走到这里说明合并不可用，
    // 此时正确性优先于次数——现读一次，宁可多花一次遍历，也不返回可能陈旧的行
    // （历史 #1 故障形态：陈旧 `_ops` ⇒ complete 永远到不了宿主）。
    const svc = settingsSvc as { describe?: () => unknown } | null;
    if (svc !== null && typeof svc.describe === 'function') {
      try {
        // 归一口径见 kernel-compat.ts 的 `namespaceRowsOf`（与 settingsNamespaceRegistered 同一份）。
        // 为什么这里用归一的行、而上面主分支用 live-settings 的 `pickNamespaceRow`：
        // 那个函数被 `scripts/live-settings-smoke.ts` 以 TS 源码直载（strip-only 不回退
        // `.js → .ts`），不能 import 本模块；而本函数能。两者语义等价（都按 ns 取行），
        // 差异只在这一处「信封展开由谁做」，故不强行统一（Gitea #231 F/B 合并点）。
        const rows = namespaceRowsOf(svc.describe());
        for (const row of rows as Array<{ ns?: string; revision?: number; value?: Record<string, unknown> }>) {
          if (row?.ns !== SUGGEST_GHOST_NAMESPACE) continue;
          const v = row.value?.[name];
          if (typeof v === 'string') return v;
        }
      } catch { /* describe 异常回退引用读取 */ }
    }
    return volatileChannel(name);
  };
  /**
   * apply 参数里捕获的 volatile 引用（已失效时冻结）——**只在**权威源不可用或明确
   * 判空时用。`_push` 这类不可重建的载荷靠它兜住「服务还没注入」的启动早期窗口。
   */
  const volatileChannel = (name: '_ops' | '_push' | '_hot' | '_residual'): string => {
    const ref = (resolved as { _ops?: unknown; _push?: unknown; _hot?: unknown; _residual?: unknown })[name];
    const payload = typeof ref === 'object' && ref !== null && typeof (ref as { get?: unknown }).get === 'function'
      ? (ref as { get: () => unknown }).get()
      : ref;
    return typeof payload === 'string' ? payload : EMPTY_PUSH;
  };
  /** 取当前 `_ops` 的载荷字符串（读面依据见 {@link readChannel}）。 */
  const readOps = (): string => readChannel('_ops');
  /**
   * 取当前 `_push` 的载荷字符串（启动回读用；读面依据同 {@link readChannel}）。
   *
   * **为什么要现读**：`_push` 是建议（不可重建的 LLM 输出）唯一的持久载体，宿主
   * 重启后盘上那条残留就是上一个进程写的建议——回读必须读到**当前**盘上值，否则
   * 恢复的是一份陈旧快照（apply 参数里的 volatile 引用会冻结在失效时刻）。
   */
  const readPush = (): string => readChannel('_push');
  /**
   * 取当前 `_hot`（热度格）的载荷字符串。启动回读**只为对齐指纹**：热度不是不可重建的
   * LLM 输出（热表由 storageDomain 自己恢复、环由会话日志物化），所以这里不恢复任何
   * 状态，只是「盘上那格的内容我已经知道，别再写一遍」——与 #50 的「第一次 pull 零写」
   * 同一条性质，拆成两格之后必须**两格都成立**。
   */
  const readHot = (): string => readChannel('_hot');
  /**
   * 取当前 `_residual`（#56 的未判定残留格）。
   *
   * **优先级就一条**：这一格在 ⇒ 它是 pending 残留的唯一来源；不在才退回 `_push` 里那条
   * （#50 的旧路径）。两条都在时以 `_residual` 为准——`_push` 里那条可能已经被别的会话
   * 的动作换过了，而 `_residual` 才是「还没判定归属」的那一条。
   */
  const readResidual = (): string => readChannel('_residual');
  ctx.inject(['settings'], (settingsCtx) => {
    try {
      const svc = (settingsCtx as {
        settings?: {
          update: (ns: unknown, patch: object) => Promise<void>;
          // schemastery 的 schema 是可调用对象（签名比 `(input: unknown) => unknown` 更窄），
          // 老 SettingsRegistry 只要求「可调用」，所以统一按 unknown 透传。
          register?: (ns: unknown, schema: unknown, options?: object) => unknown;
          describe?: () => unknown;
        };
      }).settings;
      if (svc === undefined) {
        ctx.logger.warn('dsh-suggest-ghost: settings service is undefined');
        return;
      }
      settingsSvc = svc;
      // ── 0.1.2 / 0.1.5：命名空间必须**由插件自己注册** ────────────────────
      //
      // 这两个代次的 `ctx.settings` 是老的 SettingsRegistry，**只接受已注册**的
      // 命名空间：`update()` 对未注册的 ns 直接抛
      // `settings namespace "suggest-ghost" is not registered`。
      // 0.1.7 起内核改成「把插件 Config 投影成表单」，不再需要（也没有）`register`。
      //
      // 真 GUI 实测（`docs/cross-kernel-real-gui.png`）：缺这一步时 0.1.2 / 0.1.5 上
      // 建议**照常生成**（日志有 `suggestion generated`），但每次推送都被拒
      // （`push to client failed ... is not registered`），用户输入框里**什么都看不到**。
      // 装配 / apply / 投影注册全都正常 —— 所以四路非 UI 验证发现不了这个洞。
      //
      // 判据是**能力探测**（有没有 `register` 函数）而不是版本号：老的 SettingsRegistry
      // 有 `register`，0.1.7+ 的 SettingsForms 没有。已在别处注册过就跳过（重复注册
      // 会抛 `already registered`）。
      if (canRegisterSettingsNamespace(svc)) {
        if (!settingsNamespaceRegistered(svc)) {
          try {
            svc.register.call(svc, SUGGEST_GHOST_NAMESPACE, TransportSchema, { applies: 'live' });
            ctx.logger.info?.(`dsh-suggest-ghost: registered settings namespace ${SUGGEST_GHOST_NAMESPACE}`);
          } catch (error) {
            // 失败不阻断挂载：没有命名空间时建议仍会生成，只是推不到界面。
            ctx.logger.warn(`dsh-suggest-ghost: settings namespace registration failed: ${String(error)}`);
          }
        }
      }
      // **事务外排水锚点**：被拒的写入（结构性拒绝 + 可重试的竞争失败）由它补。
      //
      // 建在这里（`apply()` 的同步续体、settings 服务刚就位）是这条修复的**前提**，不是
      // 风格偏好：`setInterval` 捕获的是建它那一刻的 `AsyncLocalStorage` 上下文，而 boot
      // 期 `apply()` 不在 HMR 事务内，此刻 store 是 undefined，于是这个定时器以后每次
      // 触发都在事务外。
      //
      // ⚠️ **实测有五种上下文各写一次**（复核评论 #36 `issuecomment-37810`，实跑宿主
      // 0.2.1-rc.2；「判定」列是「写有没有进盘并 bump revision」，**不是**「耗时多少」）：
      //
      // ```
      // A（事务外建立，store=undefined）
      // A2 apply() 期建的 setTimeout(5s)      OK    191–299ms    ✓ bump
      // A3 apply() 期建的 setInterval(8s)     OK    201–283ms    ✓ bump
      // A9 回调内 await 500ms 后写            OK    1685–1893ms  ✓ bump
      // A5 回调内直接写                        FAIL  2072–2113ms  ✗ timed out waiting for the writer lock
      // B（真事务内，store=true）
      // B1 回调内直接写                        FAIL  23–31ms      ✗ HMR transactions cannot be nested
      // ```
      //
      // 两条结论：① **失败有两种互不相同的成因**——nested 由**上下文在哪儿建立**决定
      // （同步零副作用拒绝，23~31ms 即拒），锁超时由**争锁**决定（2s 硬上限，与上下文
      // 无关）；② 早先 PROBE 里 1463/1722ms 那两行「OK」其实撞的是锁窗口，**耗时不是
      // 写入耗时**。所以「事务外就能写」只是必要条件，还要**别和别人抢锁**（见
      // `drainDeferred` 里的互斥段）。
      //
      // 因此这段绝不能被挪进任何 handler 或 await 续体，也不会「随便找个地方建都行」。
      // 间隔 500ms 的依据见 `DEFERRED_PUMP_MS`；队列空时回调只做一次布尔判断就 return。
      // `runOutsideHmrTransaction` 兜的是「apply 本身在 HMR 事务里重跑」（partialReload）：
      // 取不到 hmr 服务时它原样建，行为不变。
      if (deferredPump === null) {
        deferredPump = runOutsideHmrTransaction(() => setInterval(drainDeferred, DEFERRED_PUMP_MS));
      }
      // 服务就位 → 标脏并立刻预热一次实时视图。#19 遗留段的旧写法是
      // `liveSettings = flattenConfig(resolved)`——重读的仍是冻结的 boot 快照，
      // 等于没刷新；现在改走 describe()，此后设置页的改动无需重启即生效。
      liveSettings.invalidate();
      effective();
      // 重启/重载对账：`_push` 是建议（不可重建的 LLM 输出）唯一的持久载体。
      //
      // ⚠️ 本函数原先在此处断言「volatile 字段不落盘，故内存里没有跨进程残留」，
      // 该断言**是错的**，两条观测都能反证：
      //  - `_ops` / `_push` 实际写在 profile 文档里（本机 `~/.dsh/profiles/web/cordis.patch.yml`
      //    里就有 `_ops: '{"rev":28,...}'` 与 `_push: '{"rev":268,...}'` 两行）；
      //  - 用一个复制了该 profile 的新实例做隔离验证时，它在**还没有任何客户端连上来**
      //    的情况下就打印了 `ops consumed: complete ... draftChars=12`，即启动就重放了
      //    上一个进程遗留的载荷（`_ops clear failed` 紧随其后）。
      // 遗留载荷能长期留在盘上的原因是「消费后清空」在 settings 事件回调里被内核按
      // `HMR transactions cannot be nested` 结构性拒绝（实测一个进程 372/373 次失败），
      // 于是去重只剩进程内的 lastOpsPayload 守卫，而它每次启动都归零。
      //
      // `_ops` 遗留补消费：client 冷启动的 pull 若抢跑在本注入之前，那次写入
      // 已被错过，这里补一次关掉那个时序窗口。热度 ops 是幂等的；但 `complete`
      // 的补消费会**为旧草稿重新生成一次续写**，那是上面那条结构性失败带来的代价
      // （修法见 issue #16 的跟进：载荷自带 seq + 把清空挪到事务外）。
      // **启动回读**：`_push` 是建议（不可重建的 LLM 输出）唯一的持久载体 ——
      // 上面的自述写着这件事，但读回那段在 `c3b6a80`（0.1.7 volatile 适配）里随
      // `parsePersistedPush(scope.get()._push)` 一起被删掉、之后没接回来（#50）：
      // 于是「宿主重启后把盘上残留的建议恢复出来」这条语义一直是缺的——盘上残留
      // 既没被恢复、也没被清掉，随后 client 第一次 pull 用内存里的空把盘上那条
      // 盖掉（`fingerprintOf` 对「空建议」与「有建议」是两个指纹，空载荷被当成
      // 新值写下去）。
      //
      // **本段只读不写、不推**：
      //  - 不写：回读不是一次推送，无故写一次就是把 rev 顶上去一格（内容却一样）；
      //    清盘也不该在启动期做——判据还没成立（见下面「会话未进店」那条）。
      //  - 不推：启动期推一次 = client 可能收到两份内容相同、rev 不同的载荷
      //    （#18 记过的 last-wins 通道「瞬时载荷必然被跳过」那类问题）。恢复后的
      //    建议由**该会话第一次 pull** 的应答带出去（见 `restorePersistedPushForSession`），
      //    那才是 client 真正需要的入口。
      const rawPush = readPush();
      persistedPushRaw = rawPush === '' || rawPush === 'null' ? null : rawPush;
      // #56：**残留优先从 `_residual` 认**（那一格在 ⇒ 它就是唯一来源）；不在才退回
      // `_push` 里那条（#50 的旧路径）。退回时 `residualLanded=false` ⇒ 走**懒搬迁**：
      // 启动期**不写**（不变量③），等下一次要写 `_push` 时同一笔 patch 把它搬过去。
      {
        const residualCell = parseResidualCell(readResidual());
        if (residualCell !== null) {
          pendingResidual = residualCell;
          // 「要不要再写这一格」判的是**字节是否已经落过**（`residualLanded` +
          // `lastLandedResidual`），不给它配第三个指纹：这格只在「未搬迁」或「待清空」
          // 两种时刻写，内容都是原子的整格替换，加指纹只会多一个会漂的状态。
          residualLanded = true;
          lastLandedResidual = residualCell.raw;
          // ⚠️ **不覆盖 `persistedPushRaw`**：那是 `_push` 那一格的原文，`seedPushStateFromPersisted`
          // 拿它 seed `_push` 的指纹。两格的内容**可以不同**（进程 1 里 `_push` 已经变成 B 的
          // 快照、残留搬进了 `_residual`），混用会让 `_push` 的指纹对上「盘上并不是那样」的字节
          // ⇒ 下一次真该写的时候判成「不脏」而漏写（第一版就栽在这里：A 重启后 pull 的应答
          // 被当成没变化，`_push` 里仍然是 `suggestion: null`）。
          // 判定链本身一字不改：`_residual` 的字节形状与 `_push` 的建议部分同形，
          // 直接喂给既有的 `decidePersistedPush` ⇒ 不出现第二套「什么算可恢复」的判据。
        } else if (persistedPushRaw === null && parsePersistedPush(readResidual()).emptyText !== null) {
          // #73 要求 2：残留格里躺着的是一条**结构合法、正文为空**的载荷时，必须判成
          // 与 `_push` **同一档**（`empty-text`），而不是被 `parseResidualCell` 当成
          // 「这一格没有内容」⇒ 报 `no-persisted-payload`（那句的意思是「盘上没残留」，
          // 而盘上明明有）。**只在 `_push` 也为空时启用**，因此既有的回退优先级与
          // 所有其它组合的处置一字不变；这一档同样**不恢复、不动盘**。
          residualUndecided = readResidual();
        } else if (persistedPushRaw !== null) {
          const fromPush = parsePersistedPush(persistedPushRaw);
          if (fromPush.suggestion !== null && fromPush.sessionId !== null) {
            pendingResidual = {
              raw: buildResidualPayload({ suggestion: fromPush.suggestion, sessionId: fromPush.sessionId }),
              sessionId: fromPush.sessionId,
              suggestion: fromPush.suggestion,
            };
          }
        }
      }
      // 两格**一起 seed**，且放在建议判定之前：热度格不参与「恢复/清盘」判断（热度不是
      // 不可重建的 LLM 输出），只负责「盘上那格我已经知道，别再写一遍」。放在 if 之外是有
      // 意的——`_push` 可能是 null 而 `_hot` 有值（上一个进程推过「建议已被作废」的状态）。
      seedPushStateFromPersisted(persistedPushRaw, readHot());
      // 门槛放宽到「`_push` 有内容 **或** `_residual` 里躺着一格正文为空的载荷」：
      // 后者以前整段不进判定 ⇒ 连一行留痕都没有，而 #73 要的恰恰是这件事**可见**且
      // 归到与 `_push` 同一档。处置不变（skip、不恢复、不动盘）。
      if (persistedPushRaw !== null || residualUndecided !== null) {
        // rev 与指纹的对齐已在上面 `seedPushStateFromPersisted` 一并做过（两格一起做）。
        const verdict = judgePersistedPush('startup', null);
        persistedPushVerdict = verdict;
        tracePersistedPush('read', 'startup', { present: true, suggestion: verdict.suggestion, sessionId: verdict.sessionId });
        if (verdict.action === 'restore') {
          trackSuggestion(verdict.sessionId, verdict.suggestion);
          // 启动就判得动（会话已进店）⇒ 当场了结，不给它占格的机会。
          settleResidual();
          tracePersistedPush('restored', 'startup', { suggestion: verdict.suggestion, sessionId: verdict.sessionId });
        } else if (verdict.reason === 'session-unavailable') {
          // 'session-unavailable' = 会话还没进店 ⇒ **判不了**（不是「判废」），留给该
          // 会话第一次 pull 补判。此刻既不恢复、也不清盘、更不推残留。留一行 'deferred'
          // 是因为「读到了却判不了」不能只靠那行 'read' 撑着——否则它在日志里看起来
          // 像「读到了、然后什么也没发生」。
          tracePersistedPush('deferred', 'startup', { reason: verdict.reason, suggestion: verdict.suggestion, location: verdict.location, sessionId: verdict.sessionId });
        } else {
          settleResidual();
          tracePersistedPush('skipped', 'startup', { reason: verdict.reason, suggestion: verdict.suggestion, location: verdict.location, sessionId: verdict.sessionId });
        }
      } else {
        tracePersistedPush('read', 'startup', { present: false });
      }
      // ⚠️ `_ops` 遗留补消费放在本段**之后**：遗留 `_ops` 里若带 pull op，它的应答要
      // 带上刚恢复的建议（顺序反了 ⇒ 应答里是空的，又把盘上那条盖掉）。
      lastOpsPayload = readOps();
      // 启动期的遗留补消费**不发热度格**（issue #179 的 `hotRefresh:false`）：
      //  - 此刻热表可能还没恢复（`persistence.status === 'pending'`）⇒ 推出去的是一份
      //    不完整的快照，而恢复完成后的补推（见下面 `whenReady`）才是修正的那一次；
      //  - 就算已恢复，`seedPushStateFromPersisted` 刚把盘上 `_hot` 的指纹并进来，
      //    推一份内容相同、rev 更高的载荷只是白顶一格。
      // 管理面板真正的需求（「我点了一下，界面要动」）永远发生在进程已就位之后，
      // 与这条遗留路径无关，所以这里关掉不会漏掉用户的动作。
      consumeOps(parseHotnessOps(lastOpsPayload), svc, { hotRefresh: false });
      // 热度恢复是异步的（storageDomain.open）：恢复完成后补推一次快照，修正
      // ⚠️ 这一次**必须绕开热度合并窗口**（`hotNow`）：它是**修正**用的（恢复前推出去的是
      // 不完整的表），把它再压一个窗口等于把修正推迟 —— task-16 判据 5。
      // 恢复窗口内已推送的不完整热度。目标会话取自追踪的建议会话。
      void persistence.whenReady.then(() => {
        if (settingsSvc === null) return;
        // 存储打开的回调与 settings 写事务无关：若泵被 HMR 事务毒化，这里是较早的
        // 一个恢复点（见 `rearmDeferredPump`）。
        rearmDeferredPump();
        const id = lastSuggestionSession;
        if (id !== null) pushToClient(statePushOf(id), { hotNow: true });
      });
      // `_ops` 反向通道：client 经 `ctx.remote.settings.mutate(ns, ops)` 写入，
      // 内核改 volatile 引用并 emit `settings/document-updated(ns, revision)`。
      // 该事件只带 (ns, revision)，故每次都重读引用比对载荷。
      // **关键**：cordis 事件只向父级传播、不向子级传播。该事件 emit 在 settings
      // 服务的 ownerContext 上，插件自己的 ctx 收不到——必须监听 root。
      //
      // ⚠️ **监听在 root 上 = 不随插件 fiber 的 dispose 回收**（2026-10-22 live 根因）。
      // 旧代码不接返回值、不挂清理：HMR `partialReload` 每次重跑 apply 就在 root 上
      // **多挂一个** handler，旧 handler 闭包引用旧 fiber 的 svc/lastOpsPayload/sessions。
      // 今天 28 次重载 ⇒ 最多 28 个 handler 抢同一条事件：最早那个（僵尸）先消费
      // （它的 `lastOpsPayload` 是旧闭包，判不出「已被新 fiber 消费」），在
      // `handleComplete → ctx.sessions.get` 上抛 `cannot get required service "sessions"
      // in inactive context`，批次就地中断——applied/clear 行消失、`_ops` 滞留盘上、
      // **complete 永远到不了新 fiber** ⇒ 表现为「续写永不出幽灵」。所以 off 必须接住、
      // 必须挂进 ctx.effect 的清理（fiber 死，监听跟着死）。
      const eventCtx = rootContextOf(ctx);
      const offDocumentUpdated = eventCtx.on('settings/document-updated', (ns: string, revision?: number) => {
        if (ns !== SUGGEST_GHOST_NAMESPACE) return;
        // 事件驱动失效：下一次 effective() 现读一次 describe()（风暴期间 N 次事件
        // 合并成 1 次读，见 live-settings.createLiveSettings 的失效语义）。
        liveSettings.invalidate();
        const payload = readOps();
        if (payload === lastOpsPayload) {
          return;
        }
        lastOpsPayload = payload;
        // 毒丸防线：consumeOps 内部任何 throw 不得冒回 cordis 的事件分发（一个 handler
        // 炸穿会吞掉后续所有 handler 的派发，包括新 fiber 自己的）。留痕不许静默（#17）。
        try {
          consumeOps(parseHotnessOps(payload), svc);
        } catch (error) {
          traceFault('ops-consume-threw',
            `_ops consume threw (batch kept off the event dispatcher): ${errorText(error)}`, 10);
        }
      });
      ctx.effect(() => () => {
        (offDocumentUpdated as unknown as (() => void) | undefined)?.();
      });
    } catch (error) {
      ctx.logger.warn(`dsh-suggest-ghost: settings wiring failed: ${String(error)}`);
    }
  });

  // —— 每会话历史环：最近用户消息文本（时间序），供 client 历史前缀补全 ——
  // 0.1.2 起会话快照不再向插件暴露对话 nodes；历史文本改由 host 侧维护并经
  // `_push` 推送。host 本就逐事件扫 user/message 做热度记账，顺带成环零新增
  // 扫描。环是会话日志的按需物化缓存：pull 时未命中就从日志现种（日志持久化，
  // apply 时必然已在内存），「播种时机」与竞态窗口一并消失；会话活跃期间由
  // session/event 增量维护。筛选语义与 client extractHistory 对齐：只收
  // source.kind === 'user' 的文本块，跳过系统注入与超长文本，相邻重复只计
  // 一次。环容量 = HISTORY_PUSH_CAP × 2（推送窗口的两倍，硬上限防泄漏）。
  const historyRings = new Map<string, string[]>();
  /** 取会话历史环：缓存未命中且会话存活时从日志物化（幂等，每会话至多一次）。 */
  const ringFor = (sessionId: string): string[] | undefined => {
    const cached = historyRings.get(sessionId);
    if (cached !== undefined) return cached;
    // 卸载之后同 `currentSuggestionFor`：这里也有一处 `ctx.sessions`（Gitea #219）。
    // 未命中缓存时返回 undefined 与「会话不存在」同形，而在卸载路径上没人在乎答案。
    if (disposed) return undefined;
    const session = ctx.sessions.get(sessionId as SessionId);
    if (session === undefined) return undefined; // 会话不存在（已销毁）：无法回答
    const seed = seedRingFromLog(session);
    historyRings.set(sessionId, seed);
    return seed;
  };
  const ringPush = (sessionId: string, text: string): void => {
    // 先物化（未命中则从日志现种）：环是日志的缓存，绝不能凭空从单条文本起建
    // ——否则该会话的历史前缀会丢掉此前的所有轮次。
    const ring = ringFor(sessionId);
    if (ring === undefined) return; // 会话不存在（已销毁）：无环可维护
    appendToRing(ring, text);
  };

  /**
   * 每会话建议表（`sessionId -> 建议`），有界保留最近 {@link SUGGESTION_CACHE_CAP}
   * 个会话。
   *
   * **为什么不能是单槽。** 早先只用 `lastSuggestion` / `lastSuggestionSession` 两个
   * 变量存「最后一个产生建议的会话」，于是同时活跃的多个会话会互相覆盖：host 推的
   * `suggestionSessionId` 永远是最后结束回合的那个，client 端的会话归属守卫
   * （index.ts 的 `stale` 判据）就把其余会话的建议全部隐藏——表现为「插件没生效」。
   * 改为按会话索引后，pull 应答能取回**所问会话**自己的建议，多开互不干扰。
   *
   * 仍然保留「最近一次建议」作为跨会话兜底（见 {@link lastSuggestionOf}），供
   * 尚未 pull 的页面显示（切回时立即可见）。
   */
  const suggestionBySession = new Map<string, SuggestGhostSuggested>();
  /** 最近一次产出的建议及其会话（跨会话兜底用；勿用于判定本会话有效性）。 */
  let lastSuggestion: SuggestGhostSuggested | null = null;
  let lastSuggestionSession: string | null = null;
  /**
   * 客户端最近一次「正在看」的会话（`statePushOf(会话)` 被调用就记一次）。
   *
   * 用途只有一个：管理面板的热表操作（#179）**不带会话 id**（`_ops` 里的 `add` /
   * `delete` / `pin` 只有文本），而回推时要决定「历史环带哪一个」。拿
   * `lastSuggestionSession` 是不对的：建议可能因为生成失败/被作废而为空（`null`），
   * 这时回推会**省略** `history`，而客户端下一条 `complete` 的回推**带** history
   * ⇒ 同一份热表在盘上被判成「内容变了」而多写一格（实测：add → delete → complete
   * 三次操作写出 5 格，其中两格内容相同）。这与「按内容判重」的既有口径冲突。
   *
   * 判据取「谁最近被物化过」而不是「谁最近活跃」：`statePushOf(id)` 正是「这份状态要
   * 发给这个会话」的唯一入口，pull / complete 让路 / 回合结束三条路径都会经过它。
   */
  let lastActiveSession: string | null = null;

  /** 取某会话当前语义有效的建议（null = 无）。判据从「时间」换成「语义」：
   * 建议对应的回合是否仍是该会话最后一个已完成回合——不是就作废（防止
   * 重启后把旧回合的建议当新建议显示）。这是 `_push` 里建议状态的唯一
   * 权威来源：启动时从盘上回读、pull 时校验后重推，都走这里。
   */
  const currentSuggestionFor = (sessionId: string): SuggestGhostSuggested | null => {
    // 卸载之后**不许摸 sessions**（Gitea #219）：`_unload()` 先摘 `fiber.store` 再跑
    // disposer，所以这个函数从「abort 唤醒的续体」进来时会抛
    // `cannot get required service "sessions" in inactive context` —— 那个 throw 在
    // `.then` 反应里就是 unhandledRejection，`installFailLoud` 会 `exit(1)` 掉整个进程。
    // 返回 null 的语义是「本会话没有建议」，而在卸载路径上这个答案没人会读到
    // （fiber 已死，推送也没有消费方），所以它不会污染任何持久状态。
    if (disposed) return null;
    const session = ctx.sessions.get(sessionId as SessionId);
    // 本会话自己的建议优先；没有则回落到最近一次建议（仅当它正属于本会话）。
    const own = suggestionBySession.get(sessionId)
      ?? (lastSuggestionSession === sessionId ? lastSuggestion : null);
    if (own === null) return null;
    return suggestionIsCurrent(own, session) ? own : null;
  };

  /**
   * 跨会话兜底：最近一次产出的建议（可能属于别的会话，client 会按归属隐藏）。
   */
  const lastSuggestionOf = (): { suggestion: SuggestGhostSuggested | null; sessionId: string | null } =>
    lastSuggestion === null || lastSuggestionSession === null
      ? { suggestion: null, sessionId: null }
      : { suggestion: lastSuggestion, sessionId: lastSuggestionSession };

  /**
   * 更新追踪状态——建议的产出与作废只发生在生成路径，所以追踪也
   * 只在这里更新（载荷推送不改它，见 pushToClient）。
   */
  const trackSuggestion = (sessionId: string, suggestion: SuggestGhostSuggested | null): void => {
    if (suggestion === null) suggestionBySession.delete(sessionId);
    else {
      suggestionBySession.set(sessionId, suggestion);
      // 有界：超容量时逐出最久未更新的会话（Map 保持插入序）。
      while (suggestionBySession.size > SUGGESTION_CACHE_CAP) {
        const oldest = suggestionBySession.keys().next();
        if (oldest.done === true) break;
        suggestionBySession.delete(oldest.value);
      }
    }
    // 「最近一次」槽位保持原有语义：产出即占位；清空只在本会话时清。
    const next = nextTrackedSuggestion(
      { suggestion: lastSuggestion, sessionId: lastSuggestionSession },
      sessionId,
      suggestion,
    );
    lastSuggestion = next.suggestion;
    lastSuggestionSession = next.sessionId;
  };

  // —— 启动回读：把盘上残留的建议接回来（#50）——
  /**
   * 盘上残留的 `_push` 载荷原文（null = 盘上没有残留）。
   *
   * **为什么留原文而不是判定结果**：启动那一刻会话常常还没进店（宿主的持久化懒恢复
   * 未发生），判不了新旧；等该会话第一次 pull 时它一定在店了，那时再判（见
   * {@link restorePersistedPushForSession}）。
   */
  let persistedPushRaw: string | null = null;
  /**
   * `_residual` 里那条「结构合法、正文为空」的载荷原文（#73）。
   *
   * 只在**两格都给不出可用建议**时参与判定，用途纯粹是**归因**：让 `empty-text` 这一档在
   * `_residual` 那一格也被报出来，而不是退化成 `no-persisted-payload`——那词的意思是
   * 「盘上没有残留」，与「有一格、正文为空」是两回事，混起来就又回到 #73 的原点。
   * 判定链仍是同一条 `decidePersistedPush` ⇒ 不出现第二套口径；处置（不恢复、不动盘）不变。
   */
  let residualUndecided: string | null = null;
  /**
   * **未判定残留**（#56）。`{raw, sessionId, suggestion}` = 盘上/内存里有一条建议，
   * 但它的归属会话还没进店、因此**没判过**；null = 没有待判定的残留。
   *
   * 三个来源与去向：
   *  - 启动读到 `_residual`（合法）⇒ 直接就是它，且 `landed=true`（已在自己格里，不必搬）；
   *  - 启动读到 `_push` 里那条而 `_residual` 空 ⇒ 也是它，但 `landed=false`
   *    ⇒ **懒搬迁**：不启动写（不变量③），等下一次要写 `_push` 时同一笔 patch 带上它；
   *  - 归属会话进店判定完成后 ⇒ 置 null，并把盘上那一格清成 `'null'`（`clearResidualNeeded`）。
   */
  let pendingResidual: {
    readonly raw: string;
    readonly sessionId: string;
    readonly suggestion: SuggestGhostSuggested;
  } | null = null;
  /** `pendingResidual.raw` 是否已经在盘上的 `_residual` 里（true 就不必再搬迁）。 */
  let residualLanded = false;
  /** 判定已完成、需要把盘上那一格清空（同样是懒做：搭下一次 `_push` 写，或单独一笔）。 */
  let clearResidualNeeded = false;
  /** 最近一次成功落到盘上的 `_residual` 字节（脏判定用，与 `lastLandedPushPayload` 同性质）。 */
  let lastLandedResidual: string | null = null;
  /**
   * 回读判定结果（null = 还没判）。`reason === 'session-unavailable'` 表示「判不了，
   * 留给 pull 补判」——其余 reason 都是终判，不再重判。
   */
  let persistedPushVerdict: PersistedPushVerdict | null = null;
  /** 已记过「会话不匹配」的会话（同一会话反复 pull 不重复刷同一条留痕）。 */
  const persistedMismatchLogged = new Set<string>();
  /** 「判不了」的留痕只打一次（避免每次 pull 都刷同一条）。 */
  let persistedDeferredTraced = false;

  /**
   * 启动回读的留痕（读 / 恢复 / 未恢复各一行）。
   *
   * **不打正文、不打可回推的标识**：只带 turn / baseSeq / 字符数与原因，够对上号又
   * 不会把建议内容抄进 tee 日志（同 `ops consumed: complete … draftChars=N` 的口径）；
   * 会话 id 是可回推的标识，这里**不写**。
   */
  const tracePersistedPush = (
    line: 'read' | 'restored' | 'skipped' | 'deferred',
    source: 'startup' | 'pull',
    detail: {
      present?: boolean;
      reason?: string;
      suggestion?: SuggestGhostSuggested | null;
      location?: PersistedPushLocation | null;
      sessionId?: string | null;
    },
  ): void => {
    const present = detail.present === undefined ? '' : ` present=${detail.present ? 1 : 0}`;
    const reason = detail.reason === undefined ? '' : ` reason=${detail.reason}`;
    const s = detail.suggestion ?? null;
    // 「正文为空」那一档（#73）**没有建议对象**，但盘上确实躺着一条有会话、有回合、
    // 没内容的载荷 —— 定位信息不能因此全打成 n/a，否则这一行除了 reason 名之外和
    // 「什么也没读到」长得一样。判定已经把 location 当数据带出来了，这里只负责打。
    const loc = s === null ? detail.location ?? null : null;
    const turn = s !== null ? String(s.turn) : loc !== null ? String(loc.turn) : 'n/a';
    const baseSeq = s !== null ? String(s.baseSeq) : loc !== null ? String(loc.baseSeq) : 'n/a';
    const chars = s !== null ? String(s.text.length) : loc !== null ? String(loc.chars) : 'n/a';
    // `session=` **追加在行尾**：既有前缀与既有键的顺序一字不动（沙箱脚本与两份文档都按
    // 旧串检索这行），新键一律挂行尾是本仓留痕的既有纪律。只打 id 与计数，不打正文。
    const session = ` session=${detail.sessionId ?? '<NONE>'}`;
    traceOps(`persisted push ${line} source=${source}${present}${reason} turn=${turn} baseSeq=${baseSeq} chars=${chars}${session}`);
  };

  /**
   * 判定盘上残留的建议能不能恢复。**不恢复时绝不动盘**（不删不清不改）。
   *
   * @param source - 判定来源（留痕用）。
   * @param forSessionId - 只判这个会话的残留（pull 时用）：残留属于别的会话就不动它
   *   （那条对**它**的会话仍然有效，清掉才是把好数据弄丢）。
   */
  const judgePersistedPush = (
    source: 'startup' | 'pull',
    forSessionId: string | null,
  ): PersistedPushVerdict => {
    // 残留的来源（优先级只有一条）：`_residual` 在 ⇒ 以它为准；否则退回 `_push` 里那条；
    // 两格都没有可用建议时，才看 `_residual` 里那条「正文为空」的载荷（#73 同一档）。
    const raw = pendingResidual !== null
      ? pendingResidual.raw
      : (persistedPushRaw ?? residualUndecided);
    if (raw === null) {
      return { action: 'skip', reason: 'no-persisted-payload', suggestion: null, sessionId: null };
    }
    const verdict = decidePersistedPush(raw, {
      // 卸载之后不再判残留（Gitea #219）：这两个回调都直接摸 sessions，而它们会被
      // 「上一次进程留下的 `_push`」这类盘上数据驱动进来。判「不存在」与判「不当前」
      // 同形 ⇒ 残留不会被恢复（卸载路径上也没有消费方），不会污染任何持久状态。
      sessionExists: (id) => !disposed && ctx.sessions.get(id as SessionId) !== undefined,
      isCurrent: (suggestion, id) => !disposed
        && suggestionIsCurrent(suggestion, ctx.sessions.get(id as SessionId)),
    });
    if (verdict.action === 'restore' && forSessionId !== null && verdict.sessionId !== forSessionId) {
      // 残留属于别的会话：不恢复、不动盘（它对那个会话仍然有效）。
      return {
        action: 'skip',
        reason: 'session-mismatch',
        suggestion: verdict.suggestion,
        sessionId: verdict.sessionId,
      };
    }
    return verdict;
  };

  /**
   * 该会话第一次 pull 时的**补判**：启动那一刻会话常常还没进店（懒恢复），判不了
   * 新旧；此刻 client 正在问这个会话，它一定在店了 ⇒ 现在判。
   *
   * **只在判出「可恢复」时动内存**；本会话已有更新的建议时**不**接回（旧残留盖掉
   * 更新的建议是这条语义最容易犯的错）；其余情况一律不动盘。
   */
  /**
   * 残留**判定收敛**（restore 或任何终判）之后收尾：内存里的 pending 清掉，
   * 盘上那一格留一个「要清空」的意图，由下一次写落盘（懒清空，见 `attachResidualCell`）。
   *
   * 不清的后果不是脏数据，是**长期占格**：A 的建议此后既在追踪态里、又躺在 `_residual`
   * 里，下次重启会把它当成未判定残留再判一遍——把「一次性覆盖 bug」换成「永久携带 bug」。
   * 冒烟的场景 5b 就是钉这一条的（断言三格里都不许再躺着那条待判定文本）。
   */
  const settleResidual = (): void => {
    if (pendingResidual === null) return;
    pendingResidual = null;
    if (residualLanded) clearResidualNeeded = true;
    residualLanded = false;
  };

  const restorePersistedPushForSession = (sessionId: string): void => {
    // 第三个条件同样是 #73 的归因放宽：只有「`_push` 空 + 没有待判残留 + 残留格里也没有
    // 正文为空的那一条」三者同时成立才早退（那才是真的「盘上什么可用内容都没有」）。
    if (persistedPushRaw === null && pendingResidual === null && residualUndecided === null) return;
    // 启动期已经终判过 ⇒ 不再判（避免每次 pull 都重判同一条）。
    const startupVerdict = persistedPushVerdict;
    if (startupVerdict !== null && startupVerdict.reason !== 'session-unavailable') return;
    const verdict = judgePersistedPush('pull', sessionId);
    if (verdict.action === 'skip') {
      if (verdict.reason === 'session-unavailable') {
        // 还不判得了 → 留给下一次 pull。这条也留一行（与启动期同一措辞），否则
        // 「会话一直不进店」这件事在日志里完全不可见。
        if (!persistedDeferredTraced) {
          persistedDeferredTraced = true;
          tracePersistedPush('deferred', 'pull', { reason: verdict.reason, suggestion: verdict.suggestion, location: verdict.location, sessionId: verdict.sessionId });
        }
        return;
      }
      if (verdict.reason === 'session-mismatch') {
        // 残留属于别的会话：不动盘、也不改判定状态（它对那个会话仍然有效）。
        if (!persistedMismatchLogged.has(sessionId)) {
          persistedMismatchLogged.add(sessionId);
          tracePersistedPush('skipped', 'pull', { reason: verdict.reason, suggestion: verdict.suggestion, location: verdict.location, sessionId: verdict.sessionId });
        }
        return;
      }
      persistedPushVerdict = verdict;
      // 终判（陈旧回合 / 载荷损坏 / 没有残留）⇒ 同样要了结，否则那格会一直占着。
      settleResidual();
      tracePersistedPush('skipped', 'pull', { reason: verdict.reason, suggestion: verdict.suggestion, location: verdict.location, sessionId: verdict.sessionId });
      return;
    }
    // 可恢复，但**本会话已有更新的建议时不得接回**（旧残留不得盖掉更新的建议）。
    if (suggestionBySession.has(sessionId)) {
      persistedPushVerdict = {
        action: 'skip',
        reason: 'superseded',
        suggestion: verdict.suggestion,
        sessionId: verdict.sessionId,
      };
      // 「本会话已有更新的建议」也是终判：残留不再有意义，照样要了结。
      settleResidual();
      tracePersistedPush('skipped', 'pull', { reason: 'superseded', suggestion: verdict.suggestion, sessionId: verdict.sessionId });
      return;
    }
    trackSuggestion(sessionId, verdict.suggestion);
    persistedPushVerdict = verdict;
    // 归属会话已经自己把它接走了 ⇒ 这一格的事到此为止。
    settleResidual();
    tracePersistedPush('restored', 'pull', { suggestion: verdict.suggestion, sessionId: verdict.sessionId });
  };

  // —— 停顿续写状态 ——
  /** 续写结果缓存：sessionId → {draft, text}；LRU 上限 16。 */
  const COMPLETION_CACHE_CAP = 16;
  const completionCache = new Map<string, { draft: string; text: string }>();

  /**
   * 最近一次**辅助调用失败**的摘要（按会话），Gitea #174 / #139。
   *
   * 为什么必须是"粘性"而不是"随那一支推送写一次就过去"：`statePushOf` 不带 `error`，
   * 于是失败摘要被写进 `_push` 之后，**下一次任何状态推送都会把它抹掉**——客户端的复位
   * 判据正好是"没有失败键 ⇒ 指示与槽位一起复位"。后果有两条，都实测到过：
   *  - 指示闪一下就没了，用户来不及看见（#139 的"完全不可见"换了个形态）；
   *  - 每次面板刷新之类的无关推送都白白重写一格 `_push`（#179 那族写放大，
   *    被 `hot-yield-smoke` 第 5 组当场抓到）。
   * 现在 `error` 由 `statePushOf` 现算，**成功一次才清除**：问题没解除就别复位。
   */
  const auxFailure = new Map<string, string>();

  /**
   * 「换一条」的按会话记录（#127，有界 {@link REGEN_TABLE_CAP} 个会话）。
   *
   * **键只有会话、不含 turn**：工单原话是「计数键 = `sessionId + turn`」，但拼复合键的表
   * **不会随建议表挤出**——`suggestionBySession` 是按会话淘汰的，旧回合的复合键没人删，
   * 一个 100 回合的会话就是 100 条。换回合的归零在记录内部做（`beginRegen`），
   * 这才是「随建议表同生命周期过期」那句的字面兑现。
   */
  const regenTable = new Map<string, RegenRecord>();

  /** 写回一条记录并按 {@link REGEN_TABLE_CAP} 挤出最老的会话（插入序 = 最近一次使用序）。 */
  const regenTableSet = (sessionId: string, record: RegenRecord): void => {
    regenTable.delete(sessionId);
    regenTable.set(sessionId, record);
    while (regenTable.size > REGEN_TABLE_CAP) {
      const oldest = regenTable.keys().next();
      if (oldest.done === true) break;
      regenTable.delete(oldest.value);
      // 只有 per-session 记录被淘汰时 in-flight 集合也可能残留它的会话，
      // 但那条会话的 controller 由它自己的 settle/abort 清理，这里不动。
    }
  };
  /**
   * 全局最近一次续写（含所属会话）。`_push` 是单槽 last-wins 通道：续写载荷
   * 只出现一瞬间，随后其他会话的 pull 应答就会覆盖掉它——客户端 describe 是
   * 快照式读取，几乎必然错过。故 host 在此追踪最近续写，**所有**后续推送一律
   * 捎带；客户端按 completionSessionId + draft 全等自行过滤。
   */
  let lastCompletion: { sessionId: string; completion: { draft: string; text: string } } | null = null;
  /** 在途续写生成：sessionId → AbortController（单飞：同会话只保留最新一次）。 */
  const completionPending = new Map<string, AbortController>();
  /**
   * 每次「被冷却挡下」的累计序号（sessionId → 第 N 次），Gitea #214 R4 的收口侧。
   *
   * ## 为什么必须是个**递增序号**而不是一个布尔
   * 布尔（甚至「每次挡下都写一次同样的 true」）都不够：载荷判重认的是**内容**。
   * 实测形态比预想更糟——挡下那一次的推送与**上一次失败收口**的推送内容完全相同
   * （建议格没变、续写格没变、`error` 还粘着、在途位都是无），所以**连第一次**都会被
   * 判重吃掉，客户端那盏乐观点亮的灯从头到尾没人熄灭。变异实测：把序号从指纹里
   * 摘掉 ⇒ ⑪ 组红的第一句就是「第一次挡下没写 `_push`」。
   * 递增序号让每一发挡下都有自己的指纹，代价是每次挡下多一次 `_push` 写入
   * （比一次模型调用便宜三个数量级，且被冷却本身限速）。
   */
  const completionSkipSeq = new Map<string, number>();
  /**
   * 在途生成**对着哪份草稿**（sessionId → 发起时的 draft）。抢占判据的前半（见
   * `decideInflightPreemption`）要知道旧草稿才能识别「只是追加」。生命周期与
   * `completionPending` 配对：set 在发起处、读只在「槽里有活 controller」时——
   * settle 后 controller 出槽，这里残留的旧串永不参与判定，只会被下一次 set 覆盖，
   * 每会话至多一条字符串（有界，不构成泄漏面）。
   */
  const completionInflightDraft = new Map<string, string>();

  /**
   * 每会话的网络失败冷却状态（Gitea #214 R4）。判据本体在 `src/completion-backoff.ts`。
   *
   * **键只有会话**，与 `completionCache` / `auxFailure` 同一张生命周期：状态是两个数字，
   * 每会话至多一条，不构成泄漏面（同 `completionInflightDraft` 的口径）。
   *
   * 为什么必须由宿主持有而不是纯模块内部的 Map：纯模块要能被冒烟逐格断言，
   * 内部藏状态就得再开一个 reset 出口给测试用，那是把生产路径和测试路径分开写——
   * 本仓那条「测试能过而生产没跑」的病正是这么来的。
   */
  const completionBackoff = new Map<string, BackoffState>();
  const backoffStateOf = (sessionId: string): BackoffState => completionBackoff.get(sessionId) ?? createBackoffState();
  /**
   * 写回一条状态，**干净的就直接从表里删掉**。
   *
   * 不这么做的话，这张表会随「曾经失败过的会话数」单调增长——而一条 `0 / 0` 的状态
   * 没有任何信息量（`backoffStateOf` 取不到时给的就是它）。判净口径走纯模块的
   * `isBackoffIdle`，不在这里重写一遍（两处判净条件分叉的形态：清过零却仍被当成在冷却）。
   */
  const backoffSet = (sessionId: string, state: BackoffState): void => {
    if (isBackoffIdle(state)) completionBackoff.delete(sessionId);
    else completionBackoff.set(sessionId, state);
  };

  const cacheCompletion = (sessionId: string, draft: string, text: string): void => {
    completionCache.delete(sessionId);
    completionCache.set(sessionId, { draft, text });
    lastCompletion = { sessionId, completion: { draft, text } };
    while (completionCache.size > COMPLETION_CACHE_CAP) {
      const oldest = completionCache.keys().next();
      if (oldest.done === true) break;
      completionCache.delete(oldest.value);
    }
  };

  /**
   * 为指定会话的当前草稿生成行内续写（停顿续写）。
   *
   * 与 handleTurnEnd 的关键差异：
   * 1. 输入是草稿文本而非回合边界
   * 2. 单飞：同会话只保留最新一次生成（新草稿到达时中止旧生成）
   * 3. 失败**不再**静默：每条出口都经 `completion-gate` 判定并留痕（续写是锦上添花，
   *    留痕走节流通道，不打扰用户，但绝不打扰到「查不到」）
   * 4. 缓存命中时直接重推（同 sessionId+draft 的缓存结果）
   *
   * 本函数只负责**接线**：读实时配置、取会话、发起有界生成、把判定结果落成留痕。
   * 「哪些分支会什么都不产出、各自该用什么 kind、多久报一次、报文能含什么」全部在
   * `src/completion-gate.ts` 里，那里是纯函数，`scripts/completion-pipeline-smoke.ts`
   * 能在 node 里逐条断言——历史上的事故恰恰是这些判定散落在 async 闭包里，
   * 离线测不到，于是五个静默 `return` 一起把故障藏了整场。
   */
  const handleComplete = (sessionId: string, draft: string, explicit = false): void => {
    // 卸载之后**不接**新的续写请求（Gitea #219）：这一行下面就是
    // `ctx.sessions.get`，而 `_ops` 消费、pull 应答等入口都可能在卸载之后被一次
    // 迟到的事件驱动进来。留痕走 console 通道。
    if (disposed) {
      traceOps('complete dropped after unload (fiber disposed)');
      return;
    }
    const cfg = effective();
    const session = ctx.sessions.get(sessionId as SessionId);
    // 报文里上报的是**未 trim** 的长度，与既有 `ops consumed: complete … draftChars=N`
    // 同口径（同一份草稿的两行要能对上号）；判定用的是 trim 后的长度，两者分开命名。
    // 无论哪个都不含正文（见 completion-gate 的隐私约束）。
    const draftChars = draft.length;
    const entry = decideCompletionEntry({
      inlineEnabled: cfg.inlineEnabled !== false,
      trimmedChars: draft.trim().length,
      inlineMinChars: cfg.inlineMinChars,
      sessionExists: session !== undefined,
    });
    // 入口三条出口的留痕通道。settle 段（被抢先 / 中止 / 超时 / 失败）的留痕在
    // `startBoundedCompletion` 内部走同一个 `traceFault`——它就是下面注入的 `deps.trace`。
    const traceEntryExit = (decision: Exclude<CompletionGateDecision, { action: 'proceed' }>): void => {
      if (decision.action === 'trace') {
        traceFault(
          decision.kind,
          completionFaultMessage(decision.reason, {
            sessionId,
            draftChars,
            inlineMinChars: cfg.inlineMinChars,
          }),
          decision.every,
          decision.level,
        );
        return;
      }
      // `skip` 在入口段不可达（`decideCompletionEntry` 从不返回它，冒烟按整个入口输入
      // 空间枚举断言过这条）。真走到这里只可能是接线漂移，那就报一条**新**的异常串，
      // 而不是把它变成第六个静默出口——本次故障的教训正是「不可达」三个字撑不起取证。
      traceFault('completion-gate-drift', `completion gate returned skip at entry (session=${sessionId} draftChars=${draftChars})`, 1);
    };
    if (entry.action !== 'proceed') {
      // 出口 1/2/3：每一条都留痕之后再 return，不存在「什么都不打就返回」的入口分支。
      traceEntryExit(entry);
      return;
    }
    if (session === undefined) {
      // 只为类型收窄（纯函数 gate 不认识 Session 对象）；同一条判据已由上面的
      // `session-missing` 留痕，这里不可能静默走到。
      return;
    }
    /**
     * #227：无人在场的会话不发续写请求。
     *
     * **位置在缓存命中之前**：缓存里那份是上一轮真正生成过的文本，一个被排除的会话
     * 不该因为它而重新长出幽灵（用户刚把这个项目加进排除表，切回该会话却还能看见旧
     * 续写，会以为设置没生效）。
     *
     * 留痕走 `debug`：被排除的目录每次停顿都会命中，是用户自己配的常态，不是故障。
     * 节流交给 `traceFault` 的桶（`every` 与 draft-too-short 同档 20）。
     */
    const audience = audienceVerdictOf(session);
    if (audience.action === 'skip') {
      traceFault('completion-skip',
        `completion skipped: audience absent (session=${sessionId} draftChars=${draftChars})${audienceTraceFields(audience)}`,
        20, 'debug');
      return;
    }
    // 缓存命中：同 sessionId+draft → 直接重推。这不是出口——它照样产出幽灵。
    const cached = completionCache.get(sessionId);
    if (cached !== undefined && cached.draft === draft) {
      pushToClient({
        ...statePushOf(sessionId),
        completion: cached,
        completionSessionId: sessionId,
      });
      return;
    }
    // —— 网络失败冷却（Gitea #214 R4）————————————————───────────────
    // 放在**缓存短路之后、抢占之前**，两个位置都是判据：
    //  - 之后：命中缓存不花任何网络往返，冷却没理由挡它（挡了就把「唯一还能给的幽灵」
    //    也一起吞了，用户看到的是「彻底不出」而不是「省了一次请求」）；
    //  - 之前：冷却中**不许**再 abort 在途那一份。在途那份若还活着，它跑完会照常
    //    走 `noteSuccess` 解除冷却；在这里顺手掐掉它，等于自己把自己的出路堵住。
    // 判据本体在 `src/completion-backoff.ts`（纯函数，冒烟穷尽）；这里只有取表 + 落留痕。
    const backoffDecision = decideBackoff(backoffStateOf(sessionId), { now: Date.now(), explicit });
    if (!backoffDecision.fire) {
      // 必须留痕（#17 教训：本模块的全部作用就是「什么都不做」，没这一行
      // 「被冷却挡了」与「客户端根本没发 complete」在日志里完全同形）。
      // 级别 debug：窗口内每次停顿都命中，属高频心跳，默认门槛不该为它出声。
      traceFault('completion-backoff', backoffSkipTrace(sessionId, draftChars, backoffDecision), 20, 'debug');
      // 客户端在发出 complete 的那一刻就乐观点亮了「生成中」，而这一发**从未发起**：
      // 不告诉它，那盏灯要一直亮到自己的 60s 兜底 —— 冷却省下了 token，却让用户
      // 看到一盏永远不会有结果的灯。序号递增（见 completionSkipSeq）保证每一次挡下
      // 都能真的写出去，不被载荷判重吃掉。
      const skipSeq = (completionSkipSeq.get(sessionId) ?? 0) + 1;
      completionSkipSeq.set(sessionId, skipSeq);
      pushToClient({ ...statePushOf(sessionId), completionSkipSeq: skipSeq });
      return;
    }
    if (backoffDecision.bypassed) {
      // 豁免走没走，现场必须分得开：`fire: true` 本身说不出「压根没冷却」与
      // 「在窗口里被人工放行」的差别（同 #17 那一族的另一半）。
      traceFault('completion-backoff-bypass', backoffBypassTrace(sessionId, draftChars, backoffDecision), 20, 'debug');
    }
    // 单飞（**前缀豁免版**，2026-10-22「幽灵永不出」的修复）：
    // 旧行为是无条件 abort——生成一次实测 5~10s，而 `inlineDelayMs=100` 下连打时每
    // 1~3 个字符就来一条新 complete ⇒ 在途生成永远在出结果前被中止，live 现场
    // `completion generated` 整段为 0、只剩 preempted/aborted（CHANGELOG 预言的
    // 「preempted 暴增而 generated 未涨 ⇒ 回调」成真；修的不是延迟值，是抢占判据）。
    // 现在：草稿只是**变长**（用户在追加）⇒ keep——让在途那份对着旧草稿跑完，客户端
    // #33「边打边等」的对齐判据本来就接受 payload.draft 是当前草稿的前缀；草稿发生
    // **非前缀**变化（删/改）⇒ preempt（旧行为）。判据本体在 `decideInflightPreemption`
    // （纯函数，冒烟穷尽）。单飞不变：至多一个在途，keep 时不另起一次。
    const existing = completionPending.get(sessionId);
    if (existing !== undefined) {
      if (decideInflightPreemption(completionInflightDraft.get(sessionId), draft) === 'keep') {
        // 这条 complete 被消费但**不产生生成动作** ⇒ 必须留痕（#17 教训：「写了没动」
        // 不可见）。连打期每 1~3 字一条，属正常态，按类节流。
        // 草稿变长 ⇒ 保留在途生成，这是**正常态**（连打期每 1~3 字一条）⇒ 心跳级。
        traceFault('completion-inflight-extends',
          `completion skip: draft only grew, in-flight generation kept (${sessionId} draftChars=${draftChars} inflightChars=${(completionInflightDraft.get(sessionId) ?? '').length})`,
          20, 'debug');
        return;
      }
      existing.abort();
      // 被中止的那一次随后会在它自己的收口里落到 `superseded` / `aborted` 出口，各自留痕（不再静默）。
    }
    const controller = new AbortController();
    completionPending.set(sessionId, controller);
    completionInflightDraft.set(sessionId, draft);
    // 在途位进载荷 ⇒ **开跑即推一次**。不推的话「开始生成」这个边沿就没有任何写入，
    // 客户端要等下一条无关载荷（下一次 pull / 热度变化 / 续写落地）才看见它——
    // 而落地那一次已经该熄灯了。这一条与 #127 的 `settleRegen` 末尾那次推送同构。
    pushToClient(statePushOf(sessionId));
    /**
     * 本轮生成**用掉的**界面语言快照（#137）。取在启动生成的同一同步 tick 上；
     * **不能**到收口回调里再读 `clientUiLocale`——deliver 是异步的（一次生成 5~10s），
     * 那时进程级单值可能已被下一次 `_ops` 写入推进，报出来的就不是当时那个值
     * （同一个坑见 `consumedPayload` 上方那段注释）。
     */
    const genUiLocale: string | undefined = clientUiLocale;
    const genUiLocaleAgeMs: number | undefined = genUiLocale === undefined
      ? undefined
      : Date.now() - clientUiLocaleAtMs;
    // 生成 + 有界超时 + 每一种收口的留痕，全在 `startBoundedCompletion` 里（纯模块，
    // 冒烟可逐条断言）。这里只注入三件事：pending 槽的归属、留痕通道、交付动作。
    startBoundedCompletion<CompletionValue>(
      {
        pending: completionPending,
        trace: traceFault,
        // 显式把上界传在这里，而不是靠模块默认值：现场读 `handleComplete` 就该看见
        // 「这条链有界、界是常量 COMPLETION_DEADLINE_MS」这件事。
        deadlineMs: COMPLETION_DEADLINE_MS,
        /**
         * 在途位落定 ⇒ 立刻推一次，让生成中指示熄灯。
         *
         * 为什么不能只靠 `deliver` 里那次推送：`deliver` 只在**交付成功**那一支被调用，
         * 而超时 / 被抢先 / 失败 / 答了但被净化链丢弃这四种结局都不交付——只靠它，
         * 那四种结局下的光会一直亮着。指示必须与权威在途位同生共死（见 `onSettle`）。
         */
        onSettle: (info) => {
          // #174：续写失败/超时过去只走 `traceFault`，客户端拿不到任何输入源——
          // 建议路径有 `_push.error`、续写路径没有，于是「为什么没续写」在界面上
          // 与「模型确实没话说」同形。这里复用同一个字段（它的文档语义本就是
          // 「本次生成失败的摘要」，形态无关），但摘要带 `completion ` 前缀，
          // 客户端据此分桶、也就不会显示成「建议生成失败」。
          // `superseded` / `aborted` 是常态（用户已经在打下一句），不推失败。
          if (isCompletionFailureVisible(info)) auxFailure.set(sessionId, completionFailureSummary(info));
          else if (info.reason === 'deliver') auxFailure.delete(sessionId);
          // `superseded` / `aborted` 既不是新失败也不是成功 ⇒ 摘要原样留着，别把它当解除。
          pushToClient(statePushOf(sessionId));
          // —— 冷却计数（#214 R4）。放在**推送之后**：这一支对用户唯一的效果就是上面那次推送，
          // 而 `statePushOf` 不认识冷却表（冷却不改进程指示、不改载荷），先推后记不改变任何字节；
          // 反过来把它插在推送之前，会让 `pending-indicator-smoke` 那条「onSettle 必须接到
          // pushToClient(statePushOf(sessionId))」的**结构守卫**按字符窗口扫不到（那条是熄灯
          // 与在途位同生共死的钉子，动它的代价比让位给它高）。
          //
          // 三个条件与上面那两行**口径不同**，不能合并：
          //  - `deliver` ⇒ 成功清零：这一发真的走完了往返（连被净化链丢掉的也算——
          //    出口通了是事实，产出合不合格是另一件事）；
          //  - `failed` ⇒ **只有传输层报文**计数（判据在 `src/network-failure.ts`，与客户端
          //    分桶同源那一份）。模型 400 / 配置错原样返回：既不熔也不清；
          //  - `timeout` ⇒ 不计入也不清零：那是本插件自己判的死线，没有出口给的报文，
          //    把「模型慢」当「连不上」熔 30 秒会造出一个更难查的假故障（实测一次合法生成
          //    就要 19~28s）。已知边界，要改它得先给超时找到出口侧证据。
          // `superseded` / `aborted` 同样不动状态：用户已经在打下一句，这两条是常态噪声。
          if (info.reason === 'deliver') backoffSet(sessionId, noteSuccess(backoffStateOf(sessionId)));
          else if (info.reason === 'failed') {
            backoffSet(sessionId, noteFailure(
              backoffStateOf(sessionId),
              isNetworkFailureText(info.errorText) ? 'network' : 'other',
              Date.now(),
            ));
          }
        },
        deliver: ({ value, elapsedMs }) => {
          // 增量画像（#39）。既有前缀与既有键**一个字不动**（package.json 的
          // sandbox.greps 与 scripts/dev-sandbox.ts 靠它们抓行），新键一律**行尾追加**。
          const stream = formatStreamMetrics(value.metrics);
          if (value.text === undefined) {
            // 空/不合格：过去是 `return` 静默，于是「宿主生成了但被净化链丢弃」与
            // 「根本没生成」在观测上完全同形（#17 的教训正在这一支上被重新违反）。
            // outcome= 把这两种终于分开（empty → 看提示词/档位；filtered → 看净化链）。
            // #137：dropped 这一支也带判定入参与结论——「生成了但被净化链丢弃」时，
            // language=/uiLocale= 是唯一还能证明「当时界面语言到没到」的读数
            // （本轮注入实测：①「从未捎带」那一发正落在这条支上，不补键就重新变成静默）。
            traceOps(`completion dropped (empty or filtered) session=${sessionId} draftChars=${draftChars} in ${elapsedMs}ms ${stream} at=${Date.now()}${languageTraceKeys({ language: value.language, uiLocale: genUiLocale, uiLocaleAgeMs: genUiLocaleAgeMs })} prompt=${value.promptSource}`);
            return;
          }
          cacheCompletion(sessionId, draft, value.text);
          pushToClient({
            ...statePushOf(sessionId),
            completion: { draft, text: value.text },
            completionSessionId: sessionId,
          });
          // 只打字符数：续写正文是模型对用户草稿的模仿，抄进 tee 日志等于把用户输入的第二份副本落到盘上。
          // #137：行尾追加语言判定的入参与结论（既有键序与前缀一字未动，`sandbox.greps`
          // 与 dev-sandbox 的抓行照旧命中）。只打标签与毫秒数，不打正文。
          traceOps(`completion generated session=${sessionId} draftChars=${draftChars} chars=${value.text.length} in ${elapsedMs}ms ${stream} at=${Date.now()}${languageTraceKeys({ language: value.language, uiLocale: genUiLocale, uiLocaleAgeMs: genUiLocaleAgeMs })} prompt=${value.promptSource}`);
        },
      },
      {
        sessionId,
        controller,
        startedAt: Date.now(),
        draftChars,
        // 用融合后的信号：上游抢占/卸载中止与墙钟上界都能传到底层请求。
        // #137：留痕用的 locale 快照取在**紧接其上的那两行**（与这里的读取同处一个同步
        // tick，因此就是本轮判定用掉的值）。不在 lambda 内改写的理由：这几行是
        // impl-127 的活跃区，留痕只许加、不许动别人的行。
        generate: (signal) => generateCompletion(
          ctx,
          cfg,
          session,
          draft,
          signal,
          clientUiLocale || undefined,
          cfg.languageMode,
          cfg.uiLocaleWeight,
        ),
      },
    );
  };


  /** 推给 client 的 `_push` 载荷（结构化形态；写盘前序列化）。 */
  interface ClientPush {
    /** 最新 LLM 建议；null = 清空当前建议。 */
    readonly suggestion: SuggestGhostSuggested | null;
    /** 建议所属会话（client 据此只在同会话显示建议）。 */
    readonly suggestionSessionId: string | null;
    /** 跨会话热度快照。 */
    readonly hot: readonly SuggestGhostHotEntry[] | null;
    /** 热表总条目数（管理面板「共 N 条」展示；快照只是 top-K）。 */
    readonly total: number;
    /** 历史环推送：最近用户消息文本（时间序）；null = 不携带（保留 client 现值）。 */
    readonly history: readonly string[] | null;
    /** history 所属会话；null 同步 history 为 null。 */
    readonly historySessionId: string | null;
    /**
     * 忽略表快照（「别再给我补这句」的已忽略条目）。
     *
     * 走 `_hot` 那一格与 `hot`/`history` 并列，理由与它们同一条：**客户端算幽灵时
     * 必须能拿到它**（候选过滤在浏览器里做，`historySuggestion` 的 `ignored` 参数）。
     * 放配置项不行——忽略表是用户数据、会长会变，而配置项的每次变化都是一次整档写。
     *
     * 省略语义：`null`/缺省 = 「这一格没说话」⇒ 保留 client 现值；显式 `[]`
     * 才是「已忽略列表被清空」。与 `hot` 同款判据，见客户端 `_hot` 解析处。
     */
    readonly ignored?: readonly { readonly norm: string; readonly text: string }[] | null;
    /** 行内续写：null = 清空当前续写；undefined = 不携带（保留 client 现值）。 */
    readonly completion?: { readonly draft: string; readonly text: string; readonly final?: boolean } | null;
    /** completion 所属会话（归属守卫：切会话时清掉上一个会话的续写）。 */
    readonly completionSessionId?: string | null;
    /**
     * 当前会话的工作目录（Gitea #227 续）。
     *
     * ## 为什么这一格是给设置页用的，而不是给幽灵用的
     * 设置卡片的「把当前项目加入列表」需要一个目录，而 `session.header.cwd` **只在
     * 宿主侧有**（客户端链路里根本没有它：`docs/scaffold-input-face.md` §1 的可达链
     * 只到宿主）。宿主每次组装状态时顺手把它带下来，卡片就能在「点一下」时拿到
     * 一个**真在的**路径，而不是让用户手敲。
     *
     * ## 语义
     * - 缺省 = 「这一格没说话」⇒ 卡片保留现值（与 `ignored` / `completion` 同一套）；
     * - 显式 `null` = 该会话没有 cwd（`header.cwd` 是可选的）⇒ 卡片据此**隐藏按钮**
     *   而不是画一个点了没反应的按钮。
     *
     * 不进指纹：它是配置面的辅助信息，变了也不代表建议格变了。
     */
    readonly sessionCwd?: string | null;
    /** 本次生成失败的摘要（可诊断；成功/无错误时缺省）。 */
    readonly error?: string;
    /**
     * 「换一条」在途（#127）。**必须在组装载荷时现算**（`regenPendingFor`），
     * 绝不许一次性写进去等它自己消失：`_push` 是省略式拼装，下一次无关推送就会把这个键
     * 抹掉（#136 实测 `error` 键就是这么丢的）。只在 `true` 时写 ⇒ 常态零额外字节。
     */
    readonly regenPending?: boolean;
    /**
     * 续写**在途**（生成中指示用）。与 `regenPending` 同一条纪律：**每次组装载荷时
     * 现算**（`completionPendingFor`），不是一次性写进去等它自己消失——`_push` 是
     * 省略式拼装，任何一次无关推送都会把"写过的 true"整条抹掉（#136 在 `error`
     * 键上实测过）。
     *
     * 只在 `true` 时写 ⇒ 常态零额外字节；旧宿主不给这个键 ⇒ 客户端永远读成"不在途"，
     * 滚动升级期间只是没有指示，不会误亮。
     */
    readonly completionPending?: boolean;
    /** 本会话累计「被冷却挡下」的次数（见 `completionSkipSeq`）。**进指纹**，理由见那里。 */
    readonly completionSkipSeq?: number;
    /**
     * 指示样式的**实时值**（两个独立开关）。
     *
     * 为什么走载荷而不只走配置行：客户端已有的解析路径就是「读 `_push` → 算幽灵」，
     * 把样式塞进同一次读取里，开关一改下一帧就生效，不需要客户端再挂一条配置订阅。
     * 两个键**各自独立**、都恒写（不是只在 true 时写）——它们是配置值不是事件，
     * 省略语义会让"关掉"和"没说过"同形。
     */
    readonly caretGlow?: boolean;
    readonly boxGlow?: boolean;
  }

  /**
   * **一格一把指纹**（#36 建议 2 的实现要点，也是第 1 条收益的唯一开关）。
   *
   * 拆了两格却只算一道整体指纹的话：热度一变整体指纹就变 ⇒ 客户端照样重解析、照样重跑
   * `computeGhostContent` ⇒ 收益 1 根本没发生，而 `bytes=` 还会下降 ⇒ 数据看着像成功。
   * 所以三件事分开算、分开用：
   *  - `fingerprintOfPush`：建议格 ⇒ 决定要不要写 `_push`，也是客户端「要不要重算建议幽灵」的依据；
   *  - `fingerprintOfHot`：热度格 ⇒ 决定要不要写 `_hot`；
   *  - 两格都脏 ⇒ 同一次 flush **合并成一次** `settings.update`（piggyback，见 `flushPush`）。
   *
   * 两个 sig 函数都吃**将要序列化的载荷对象**而不是 `ClientPush`：这样「内存里算的」与
   * 「盘上那份算的」走同一段代码。#50 的「第一次 pull 零写」成立的前提就是这个同口径，
   * 拆成两格之后必须**两格都**继续成立。
   */
  type PushSig = {
    readonly suggestion: {
      readonly turn: number;
      /** 归因用（不进指纹：它不参与「这条建议要不要重写」的判定）。 */
      readonly baseSeq: number;
      readonly text: string;
      readonly truncated: boolean;
      readonly acceptKey: string;
      readonly frame?: number;
      readonly final?: boolean;
    } | null;
    readonly suggestionSessionId: string | null;
    readonly completion?: { readonly draft: string; readonly text: string; readonly final?: boolean } | null;
    readonly completionSessionId?: string | null;
    readonly error?: string;
    /** 续写在途（见 `ClientPush.completionPending`）。**进指纹**。 */
    readonly completionPending?: boolean;
    /** 冷却挡下次数（见 `ClientPush.completionSkipSeq`）。**进指纹**，理由见那里。 */
    readonly completionSkipSeq?: number;
    /**
     * 指示样式开关的实时值（见 `ClientPush.caretGlow`）。
     *
     * **不进指纹**：它们是播报出去的配置值，不是内容变更信号。进指纹会让任何一次
     * 推送都可能把建议格判脏（见 `pushSigOf` 里那段说明）。
     */
    readonly caretGlow?: boolean;
    readonly boxGlow?: boolean;
  };
  type HotSig = {
    readonly hot: readonly { text: string; count: number; pinned?: boolean }[] | null;
    readonly total: number;
    readonly history?: readonly string[];
    readonly historySessionId?: string | null;
    /** 忽略表快照（见 `ClientPush.ignored`）；进指纹的理由同 `hot` —— 它变了一次就真是一次变更。 */
    readonly ignored?: readonly { readonly norm: string; readonly text: string }[] | null;
    /**
     * 当前会话目录（见 `ClientPush.sessionCwd`）。**进热度格的指纹**。
     *
     * ## 为什么不能像别的那样「不进指纹」
     * 我第一版把它放在建议格里且刻意排除出指纹（理由是「配置面辅助信息，不是内容变更」），
     * 结果是 `locate` 应答**一次都写不出去**：其它字段全没变 ⇒ 两格都判「不脏」⇒
     * 客户端永远等不到 cwd ⇒ 「加入当前项目」按钮永远不出现。e2e 实测红的正是这一条
     * （`应答 sessionCwd="键缺失"`）。
     * 放进**热度格**而不是建议格：它是会话侧状态，且热度格本来就是「高频、可被下一帧覆盖」
     * 的那一格（见 settings.ts 的两格划分），改动它不该连带重写建议格。
     */
    readonly sessionCwd?: string | null;
  };

  const pushSigOf = (o: PushSig): string => {
    const sug = o.suggestion === null
      ? '∅'
      : `${o.suggestion.turn}:${o.suggestion.text}:${o.suggestion.truncated}:${o.suggestion.acceptKey}`;
    const completionKey = o.completion === null
      ? '∅'
      : o.completion === undefined
        ? '∄' // 未携带（保留 client 现值）
        : `${o.completionSessionId ?? ''}#${o.completion.draft}=${o.completion.text}`;
    // 在途位**必须**进指纹：不进的话「开始生成」那一次写入会与上一次逐字节相同而被
    // 载荷去重掉，指示永远不亮。
    //
    // ⚠️ 两个样式位（caretGlow / boxGlow）**刻意不进**。它们是随载荷播报的配置值，
    // 不是「内容变了要重写」的信号；一旦进指纹，任何一次推送（哪怕只是热度变了）
    // 都会因为「此刻开关值与上次指纹里那份不同」而把**建议格**判成脏 ⇒ 一次纯热度
    // 变化也重写建议格，把 #36 拆两格的收益原样还回去。实测形态正是
    // `cells=both`（payload-split-smoke 的 ②/⑤ 两组就是这么红的）。
    // 代价是：改开关要等下一次真正的建议/热度变化才播报出去——与 `error` 键同性质。
    const pendingKey = o.completionPending === true ? 'P' : '∅';
    // 冷却挡下的序号必须进指纹，否则第二次挡下会被判重、客户端收不到熄灭信号。
    const skipKey = o.completionSkipSeq === undefined ? '∅' : `S${o.completionSkipSeq}`;
    return `${sug}<CPL>${completionKey}<ERR>${o.error ?? ''}<PND>${pendingKey}<SKP>${skipKey}`;
  };

  const hotSigOf = (o: HotSig): string => {
    const hotKey = o.hot === null || o.hot.length === 0
      ? '∅'
      : o.hot.map(h => `${h.text}×${h.count}${h.pinned === true ? '!p' : ''}`).join('|');
    const historyKey = o.history === undefined || o.history === null || o.history.length === 0
      || o.historySessionId === null || o.historySessionId === undefined
      ? '∅'
      : `${o.historySessionId}#${o.history.length}:${o.history[o.history.length - 1] ?? ''}`;
    // 忽略表进指纹：它变了就该推一次（否则用户在 A 页按了忽略、B 页的幽灵照旧出现）。
    // 只在有内容时写，空表与「从没忽略过」同形 ⇒ 不因清空而多写一次。
    const ignoredKey = o.ignored === undefined || o.ignored === null || o.ignored.length === 0
      ? '∅'
      : o.ignored.map(i => i.norm).sort().join('|');
    // cwd **必须**进指纹（理由见 `HotSig.sessionCwd`：不进就永远写不出去，`locate` 白问）。
    // 用 `∄` 区分「这一格没说话」（保留客户端现值）与「显式 null」（该会话没有 cwd）——
    // 两者合成一个会让卡片分不清「该隐按钮」和「别动按钮」。
    const cwdKey = o.sessionCwd === undefined ? '∄' : (o.sessionCwd === null ? '∅' : o.sessionCwd);
    return `<HOT>${hotKey}<T>${o.total}<HIST>${historyKey}<IGN>${ignoredKey}<CWD>${cwdKey}`;
  };

  /** 建议格的载荷（建议 / 续写 / 错误；热度与环在 `_hot` 那一格）。 */
  const buildPushPayload = (p: ClientPush, rev: number): PushSig & { readonly rev: number } => ({
    rev,
    suggestion: p.suggestion === null ? null : {
      turn: p.suggestion.turn,
      baseSeq: p.suggestion.baseSeq,
      text: p.suggestion.text,
      truncated: p.suggestion.truncated,
      acceptKey: p.suggestion.acceptKey,
      // 帧语义（#39 契约）：**这一层是载荷的唯一出口**，所以缺省在这里补齐，
      // 而不是让每个重建建议的地方（生成、重启对账、投影）都必须记得带。
      // `?? 1`/`?? true` 的落点是「旧载荷回读」：本期宿主一次生成只出终帧，
      // 盘上那一份必然是第 1 帧且是终帧。客户端的兜底是 frame=0/final=true，
      // 所以这里补 1 之后，重启前后推出去的帧号是同一个值（不会因为重启而倒退）。
      frame: p.suggestion.frame ?? 1,
      final: p.suggestion.final ?? true,
    },
    suggestionSessionId: p.suggestionSessionId,
    ...(p.completion === null
      ? { completion: null, completionSessionId: null }
      : p.completion !== undefined
        // 续写载荷**只带 final、不带 frame**：一次续写的「代次」只能靠 draft 全等
        // 判定（#33 之后草稿允许继续变长，帧号会把「同一代次 grew」误判成换代）。
        ? {
          completion: { draft: p.completion.draft, text: p.completion.text, final: true },
          completionSessionId: p.completionSessionId ?? null,
        }
        : {}),
    ...(p.error !== undefined ? { error: p.error } : {}),
    // #127：只在 true 时写（省略即「不在途」）。`_push` 的指纹据此变格——
    // 「在途开始」与「在途结束」各推一次，客户端的置灰/恢复各有明确边沿。
    ...(p.regenPending === true ? { regenPending: true } : {}),
    // 生成中指示：三个键都必须**随载荷现算**。前两个只在 true 时写（事件语义），
    // 后两个恒写（配置语义：省略会让"关掉"与"没说过"同形）。
    ...(p.completionPending === true ? { completionPending: true } : {}),
    ...(p.completionSkipSeq !== undefined ? { completionSkipSeq: p.completionSkipSeq } : {}),
    caretGlow: p.caretGlow === true,
    boxGlow: p.boxGlow === true,
    // #227 续：当前会话目录。省略 = 「这一格没说话」；显式 null = 该会话没有 cwd。
    // 两种形态卡片都要能分清（前者保留现值、后者隐掉按钮），所以不能一律塞 null。
    ...(p.sessionCwd !== undefined ? { sessionCwd: p.sessionCwd } : {}),
  });

  /** 热度格的载荷（热度快照 / 总数 / 历史环）。 */
  const buildHotPayload = (p: ClientPush, rev: number): HotSig & { readonly rev: number } => ({
    rev,
    hot: p.hot !== null && p.hot.length > 0 ? [...p.hot] : null,
    total: p.total,
    ...(p.history !== null && p.historySessionId !== null
      ? { history: [...p.history], historySessionId: p.historySessionId }
      : {}),
    // `ignored` 恒写（配置值语义，与 `history` 的省略语义不同）：省略会让客户端保留旧值，
    // 而「用户点了恢复、列表变空」必须能让客户端读到空表。空表写 `null` 省字节，
    // 客户端把 `null` 与 `[]` 读成同一个「没有忽略条目」。
    ...(p.sessionCwd !== undefined ? { sessionCwd: p.sessionCwd } : {}),
    ignored: p.ignored !== undefined && p.ignored !== null && p.ignored.length > 0 ? [...p.ignored] : null,
  });

  /**
   * rev 不参与指纹：它每写一次就 +1，进指纹就成了「每次都不一样」，判重立刻失效。
   * 指纹认的是**内容**，rev 只是给 client 的排序/诊断标识。
   */
  const fingerprintOfPush = (p: ClientPush): string => pushSigOf(buildPushPayload(p, 0));
  const fingerprintOfHot = (p: ClientPush): string => hotSigOf(buildHotPayload(p, 0));

  /**
   * 把盘上残留的**建议格**折成 `PushSig` 算指纹（盘上内容不可信 ⇒ 逐字段类型收窄，
   * 与 `parsePersistedPush` 同一理由）。
   * @returns 指纹；载荷结构不合法时 null（⇒ 不并入判重，让第一次 push 照常写）。
   */
  const pushFingerprintOfPersisted = (payload: Record<string, unknown>): string | null => {
    const rawSuggestion = payload.suggestion;
    let suggestion: PushSig['suggestion'] = null;
    if (typeof rawSuggestion === 'object' && rawSuggestion !== null) {
      const s = rawSuggestion as Record<string, unknown>;
      if (typeof s.turn === 'number'
        && typeof s.baseSeq === 'number'
        && typeof s.text === 'string'
        && typeof s.truncated === 'boolean'
        && typeof s.acceptKey === 'string') {
        suggestion = {
          turn: s.turn,
          baseSeq: s.baseSeq,
          text: s.text,
          truncated: s.truncated,
          acceptKey: s.acceptKey,
          ...(typeof s.frame === 'number' ? { frame: s.frame } : {}),
          ...(typeof s.final === 'boolean' ? { final: s.final } : {}),
        };
      }
    }
    const completion = (() => {
      const c = payload.completion;
      if (c === null) return null;
      if (typeof c !== 'object' || c === null) return undefined;
      const row = c as { draft?: unknown; text?: unknown };
      if (typeof row.draft !== 'string' || typeof row.text !== 'string') return undefined;
      return { draft: row.draft, text: row.text };
    })();
    return pushSigOf({
      suggestion,
      suggestionSessionId: typeof payload.suggestionSessionId === 'string' ? payload.suggestionSessionId : null,
      ...(completion === undefined ? {} : { completion }),
      completionSessionId: typeof payload.completionSessionId === 'string' ? payload.completionSessionId : null,
      ...(typeof payload.error === 'string' ? { error: payload.error } : {}),
    });
  };

  /**
   * **残留格**自己的签名（#56）。照 `hotSigOf` 的模式来：一格一指纹，
   * 这样「只有残留变了」与「只有建议变了」互不牵动。
   *
   * 内容取建议的**语义四件套 + 归属会话**：残留的用途是「等 A 进店再判」，
   * 只要那一条没变、归属没变，重写它就是多余的。
   */
  const residualSigOf = (o: { suggestion: SuggestGhostSuggested | null; sessionId: string | null }): string => {
    if (o.suggestion === null || o.sessionId === null) return '<RES>∅';
    const t = o.suggestion;
    return `<RES>${o.sessionId}|${t.turn}:${t.text}:${t.baseSeq}`;
  };
  /**
   * 残留格的载荷（宿主自用；客户端不读）。
   *
   * 键名刻意与 `_push` 的建议部分**同形**（`{suggestion, suggestionSessionId}`）：
   * 这样判定可以直接复用 `parsePersistedPush` / `decidePersistedPush`，不必再写第二套
   * 「什么算一条合法建议」的结构校验——两套校验必然会漂（本仓在别处踩过「两份真相」）。
   */
  const buildResidualPayload = (o: { suggestion: SuggestGhostSuggested; sessionId: string }): string =>
    JSON.stringify({ suggestion: o.suggestion, suggestionSessionId: o.sessionId });

  /** 从盘上 `_residual` 字节算指纹（启动 seed 用，避免「第一次推送顺手把这格又写一遍」）。 */
  const residualFingerprintOfPersisted = (raw: string | null): string => {
    if (raw === null || raw === '' || raw === 'null') return '<RES>∅';
    try {
      const parsed = parseResidualCell(raw);
      return parsed === null ? '<RES>∅' : residualSigOf({ suggestion: parsed.suggestion, sessionId: parsed.sessionId });
    } catch {
      return '<RES>∅';
    }
  };

  /**
   * 盘上 `_residual` 的**结构**校验：合法就返回 `{raw, sessionId, suggestion}`，
   * 不合法一律按「这一格没有内容」处理（不猜、不恢复；与 `parsePersistedPush` 同口径）。
   */
  const parseResidualCell = (raw: string | null): {
    readonly raw: string; readonly sessionId: string; readonly suggestion: SuggestGhostSuggested;
  } | null => {
    if (raw === null || raw === '' || raw === 'null') return null;
    const parsed = parsePersistedPush(raw);
    if (parsed.suggestion === null || parsed.sessionId === null) return null;
    return { raw, sessionId: parsed.sessionId, suggestion: parsed.suggestion };
  };

  /**
   * 把「待写/待清的残留格」拼进**同一笔** patch —— #56 的关键纪律，也是懒写唯一的漏洞的
   * 补丁（漏了这一处，被拒的那一笔会同时丢掉 `_push` 与 `_residual`，两条一起没）。
   *
   * 只在**这一笔确实要写 `_push`** 时顺带：不为了残留单独多写一笔（那会违反
   * 「无多余写」）。单独清空的场合由 `maybeClearResidualAlone` 兜。
   */
  const attachResidualCell = (patch: Record<string, string>): void => {
    const writesPush = Object.prototype.hasOwnProperty.call(patch, '_push');
    if (pendingResidual !== null && !residualLanded) {
      // 搬迁必须**跟着** `_push` 那笔写走：单独写 `_residual` 而 `_push` 还留着残留，
      // 只是把同一份字节抄两遍；而不跟着写就会出现「`_push` 落了、残留没落地」的空档。
      if (writesPush) patch._residual = pendingResidual.raw;
      return;
    }
    if (clearResidualNeeded) {
      // 清空不需要 `_push` 同批：这一格该空着就空着，哪怕这一笔只写它自己。
      patch._residual = EMPTY_PUSH;
    }
  };

  /** 一笔 `_residual` 写落地之后同步内存态。 */
  const noteResidualLanded = (written: string | undefined): void => {
    if (written === undefined) return;
    lastLandedResidual = written;
    if (written === EMPTY_PUSH) {
      clearResidualNeeded = false;
      residualLanded = false;
    } else {
      residualLanded = true;
    }
  };

  /**
   * 把盘上残留的**热度格**折成 `HotSig` 算指纹。
   *
   * 这一格不需要「恢复」任何东西（热表由 storageDomain 自己恢复、历史环由会话日志
   * 物化），读它**只为了对齐指纹**：不对齐的话，第一次 pull 会把同一份内容再写一遍
   * （内容一样、rev 顶一格），#50 刚立的「第一次 pull 零写」就从这一格漏掉。
   */
  const hotFingerprintOfPersisted = (payload: Record<string, unknown>): string | null => {
    const hot = Array.isArray(payload.hot)
      ? payload.hot.filter((entry): entry is { text: string; count: number; pinned?: boolean } =>
        typeof entry === 'object' && entry !== null
        && typeof (entry as { text?: unknown }).text === 'string'
        && typeof (entry as { count?: unknown }).count === 'number')
      : null;
    const history = Array.isArray(payload.history)
      ? payload.history.filter((text): text is string => typeof text === 'string')
      : undefined;
    // 忽略表：盘上那一份同样并进指纹（否则第一次 pull 会因为「盘上有、内存算出的没有」
    // 或多写一次、或漏写一次，两种都让 #50 的「第一次 pull 零写」失效）。
    const ignored = Array.isArray(payload.ignored)
      ? payload.ignored.filter((entry): entry is { norm: string; text: string } =>
        typeof entry === 'object' && entry !== null
        && typeof (entry as { norm?: unknown }).norm === 'string'
        && typeof (entry as { text?: unknown }).text === 'string')
      : null;
    return hotSigOf({
      hot,
      total: typeof payload.total === 'number' ? payload.total : 0,
      ...(history === undefined ? {} : { history }),
      historySessionId: typeof payload.historySessionId === 'string' ? payload.historySessionId : null,
      ignored,
    });
  };

  /**
   * 把「盘上残留那两格」的 rev 与指纹并进本进程的推送状态。
   *
   * **为什么要并**：回读恢复之后，本进程内存里的状态与盘上那份**是同一件事**。
   *  - rev：盘上那份的 rev 更大 ⇒ 下一笔写必须比它大（rev 是单调序号，回退会让
   *    client 侧的「旧载荷丢弃」判据失灵）。
   *  - 指纹：并进去之后，第一次 pull 若算出的状态与盘上那份**一致**就**不写**
   *    （否则同一件事被写两遍：内容一样、rev 却顶上去一格）。
   *
   * **拆成两格之后这条性质必须两格都成立**，所以两格各自 seed：漏一格，那一格就会在
   * 第一次 pull 时多写一次——而多写的仍然是**一整档 profile 重写**，不是「多写一点字节」。
   * @param pushRaw - 盘上 `_push` 原文（null = 没有）。
   * @param hotRaw - 盘上 `_hot` 原文（null = 没有；旧版本从没写过这一格）。
   */
  const seedPushStateFromPersisted = (pushRaw: string | null, hotRaw: string | null): void => {
    const parse = (raw: string | null): Record<string, unknown> | null => {
      if (raw === null || raw === '' || raw === 'null') return null;
      try {
        const value: unknown = JSON.parse(raw);
        return typeof value === 'object' && value !== null ? value as Record<string, unknown> : null;
      } catch {
        return null;
      }
    };
    const pushPayload = parse(pushRaw);
    if (pushPayload !== null) {
      const rev = pushPayload.rev;
      if (typeof rev === 'number' && Number.isInteger(rev) && rev > pushRev) pushRev = rev;
      const fp = pushFingerprintOfPersisted(pushPayload);
      if (fp !== null) lastPushFingerprint = fp;
    }
    const hotPayload = parse(hotRaw);
    if (hotPayload !== null) {
      const rev = hotPayload.rev;
      if (typeof rev === 'number' && Number.isInteger(rev) && rev > hotRev) hotRev = rev;
      const fp = hotFingerprintOfPersisted(hotPayload);
      if (fp !== null) lastHotFingerprint = fp;
    }
  };
  /**
   * 经 `_push` volatile 字段把最新建议+热度+历史推给 client。
   *
   * 0.1.7 里字段载体从 `SettingsScope` 换成 `SettingsForms` 的 volatile 配置
   * 字段（`ctx.settings.update(ns, patch)`），**载荷结构不变**，故 client 侧的
   * 解析与 `*SessionId` 归属守卫都无需改动。
   *
   * 幂等优化：payload 与上次完全一致时直接跳过——避免重复写 + client 端
   * JSON 解析/重渲染。`history: null` 表示本次推送不携带历史（client 保留
   * 现值）——pull/turn-end 想更新历史时才携带。
   *
   * 尾写合并：`settings.update` 是异步的；同一时刻连续多次 push 会排成多次
   * 顺序写入。这里把最新载荷挂起，在途写入完成后只补写**最新一份**。
   */
  let pushRev = 0;
  let lastPushFingerprint: string | null = null;
  /** 热度格的序号与「上一次已生效」指纹（#36 建议 2）。与建议格各自独立判重。 */
  let hotRev = 0;
  let lastHotFingerprint: string | null = null;
  let pushInFlight: Promise<void> | null = null;
  /**
   * 补写泵自己在途的那笔写（`drainDeferred` 发起）。
   *
   * **为什么要单独记一笔**：三类写（补写泵的写、即时写的 `_push`、消费后的 `_ops`
   * 清空）落的是**同一个 profile 文件**，内核在 `dsh-config-editor/lib/index.js:72`
   * 用 `withFileLock(profileDir/package.json, …)` 把它们串起来，而那个锁的等待上限是
   * `DEFAULT_LOCK_WAIT_MS = 2e3`（`dsh-atomic-write/lib/index.js:164`）——**到点报错
   * 而不是无限排队**。所以「本仓自己的两笔写撞上」就是
   * `atomic-write: timed out waiting for the writer lock` 的来源之一（复核评论 #36
   * `issuecomment-37810` 实测：事务外写一轮 191~332ms、首笔 2.2~2.5s ⇒ 补写落在
   * 即时写窗口内的概率不低）。
   *
   * 三类写必须**互斥**：谁先谁后由「前台让后台」定（续写是用户等的东西，补写是后台
   * 任务），但**绝不能**同时抢锁。
   */
  let deferredWriteInFlight: Promise<void> | null = null;
  /** 消费后 `_ops` 清空那笔写（在途）。同一把锁，同样互斥。 */
  let opsClearInFlight: Promise<void> | null = null;
  /** 有即时载荷在等锁落地（补写/清空占着锁时，即时写不抢锁，等它落地再写）。 */
  let pushWaitingForWrite = false;
  /** 此刻这把 profile 锁上有没有写（在途）。 */
  const anyWriteInFlight = (): boolean =>
    pushInFlight !== null || deferredWriteInFlight !== null || opsClearInFlight !== null;
  let pendingPushPayload: string | null = null;
  /**
   * 待写载荷对应的指纹。必须与载荷**成对**挂在缓冲上：在途写期间又排进来新载荷时，
   * `lastPushFingerprint` 已经是最新那一份的指纹，拿它当「被拒这份」的指纹会让补写
   * 判定把一份仍是最新的载荷误判成「已被取代」（见 `decidePushDrain` 的 superseded）。
   */
  let pendingPushFingerprint: string | null = null;
  /** 待写载荷里是否带续写（#15/#18 的验收对象；节流必须绕不过它）。 */
  let pendingCarriesCompletion = false;
  /** 热度格的待写载荷与指纹（与建议格同 lifecyle：在途写完前挂在槽里，最新一份覆盖旧的）。 */
  let pendingHotPayload: string | null = null;
  /** 「因未恢复而不发热度格」只打一次（恢复窗口里每次推送都会撞上，别刷日志）。 */
  let hotWithheldTraced = false;
  let pendingHotFingerprint: string | null = null;
  /**
   * 热度格「被拒 → 由事务外 pump 补写」的已尝试次数（上限 {@link HOT_DRAIN_MAX_ATTEMPTS}）。
   *
   * **这个计数器是 2026-10-22 那次事故的护栏**：热度格被 HMR 事务拒绝之后，若在
   * `.finally` 里立刻再 flush，就退化成「失败 → 重排 → 再写」的微任务紧循环——它
   * 永远不把控制权交还给事件循环（timer / I/O 全饿死），而每一圈还打一行
   * `hot write refused`，实测把 tee 日志刷到 23 GB。所以热度格的补写只能落在
   * **事务外锚点**（`drainDeferred`，apply() 期建立的 `setInterval`）上，且必须有界：
   * 到点丢弃并放开指纹，由下一次状态推送重建一份当前快照。
   */
  let hotDrainAttempts = 0;
  /**
   * 上一次热度格**写出去**的时刻（null = 从未写过 ⇒ 下一次立刻写）。
   *
   * 计时起点取「上一次写」而不是「第一次待写」，两个都有代价，取前者是因为它不会饥饿：
   * 若取后者且不断顺延，用户持续打字就把写永远推后。取「上次写」则窗口是固定刻度，
   * 每窗至多一次写，陈旧度有硬上界（≤ 窗口 + 一个泵间隔）。
   */
  let hotWindowOpenedAt: number | null = null;
  /** 本窗口内被合并掉的热度变化次数（落地时打 `coalesced=` 并归零）。 */
  let hotCoalesced = 0;
  /**
   * 「首字符到达即让路」把挂起的热度快照提前放出去的次数（#63）。
   * 只用于留痕与断言（合并收益与让路各发生多少次），不参与任何判定。
   */
  let hotInputYields = 0;
  /**
   * `flushPush` 最近这一次调用有没有真的把热度格带走（供「让路」判断自己是否改变了写时机）。
   *
   * 为什么不用「槽里是否攒着载荷」当证据：`_ops.add` 改完热表之后**没有任何 pushToClient
   * 跑过**，槽是空的，但下一次让路照样会写热度格 —— 只看槽会漏掉这一整条路径，
   * 于是「让路生效」在真实连发形态下打字不全。
   */
  let lastFlushWroteHot = false;
  /** 热度格写出去了：开一个新窗口（计时起点 = 此刻），归零合并计数。 */
  const armHotWindow = (): void => {
    hotWindowOpenedAt = Date.now();
    hotCoalesced = 0;
  };

  /**
   * 被拒时的处置：清空计时起点，让留在槽里的快照由泵按 #47 的**有界**重试立刻补。
   * 窗口是给「省无谓重写」用的，不该变成「把没写成功的东西再扣一会儿」。
   */
  const disarmHotWindow = (): void => {
    hotWindowOpenedAt = null;
  };
  /**
   * 最近一次**成功落盘**的 `_push` 载荷原文（不是指纹：指纹不区分「同一份字节写过」）。
   * 补写前比一下，同一份字节已在盘上就不要再推一次 revision。
   */
  let lastLandedPushPayload: string | null = null;
  /** 同上，热度格那份（补写前比字节，同一份内容不重复推一格）。 */
  let lastLandedHotPayload: string | null = null;
  /** 被事务拒绝的写入的待补写队列（排水锚点见 `deferredPump` 那段注释）。 */
  const deferred = new DeferredWriteQueue();
  /**
   * 补写泵「等在途写落地」的起始时刻（null = 没在等）。
   *
   * 这是互斥的**可观测面**：没有它，一次「补写迟迟不落地」只能靠猜（是队列空？是判定
   * 跳过？还是在等锁？）。留痕只带时长、不带任何载荷内容（口径同
   * `src/completion-gate.ts` 的节流表：按 kind 分桶、第一条必报、之后每 N 次一条带
   * 计数）。
   */
  let deferredWaitSince: number | null = null;
  /** 本次推送进入合并缓冲的时刻（被拒留痕里算出等待时长）。 */
  let pushStartedAt = 0;
  const pushToClient = (p: ClientPush, opts: { hotNow?: boolean } = {}): void => {
    if (settingsSvc === null) return;
    // 卸载之后不再推（Gitea #219）：此刻 fiber 的服务已摘空。`p` 虽是调用方**组装之前**
    // 物化好的（`statePushOf` 那一步也有同款闸门），但这里再进一次「判脏→排队→写盘」
    // 会把清理路径拖成一个"已经在卸载了还在写盘"的无人认领写入源。留痕走 console 通道
    // （`traceOps` 不经 cordis 服务，卸载后仍可用），所以丢弃不是静默。
    //
    // 卸载期**唯一**允许的那笔写是 task-16 判据 4 的「最后一次 flush」，它不从这里进
    // （见 disposer：直接调 `runFlush` 绕开这道闸门）。刻意不在这里开 `unload` 选项：
    // 那个入口会重算指纹并用新载荷覆盖 `pendingPushPayload`，等于把一笔真挂起的建议
    // 换成空快照——比丢热度严重得多。
    if (disposed) {
      traceOps('push dropped after unload (fiber disposed; no consumer left)');
      return;
    }
    // **让路必须在入口生效**，不能只在 `hotDirty` 分支里做：第一版就是这样，于是
    // 「两格都没变 + 槽里还压着一份合并中的热度」这条路径（pull 恰好是最常见的触发者）
    // 只调了 flushPush，而 flushPush 仍按未解除的窗口判定「还没到期」⇒ 不带热度格，
    // pull 让路形同不存在（冒烟 3b 实测：pull 之后两笔写都只带 `_ops`）。
    if (opts.hotNow) hotWindowOpenedAt = null;
    // 本次推送进入合并缓冲的时刻：**只给被拒留痕的 `after=` 用**。必须放在函数最前面
    // （包括 no-dirty 早退分支之前）：那条分支也会借机重试槽里的热度载荷，被拒时同样要
    // 报「本次入口到失败」的时长。2026-10-22 之前的拆分重构把这条赋值整个弄丢了，日志里
    // 出现过 `after=1792631248119ms`（从 epoch 起算），等于这个字段没有信息量。
    pushStartedAt = Date.now();
    // **一格一判据**：两格分别算指纹、分别决定要不要写。整体判重（旧做法）会让
    // 「只有热度变了」也写成一次携带建议格的载荷，客户端也就无从跳过建议那一段的重算。
    const fpPush = fingerprintOfPush(p);
    const fpHot = fingerprintOfHot(p);
    const pushDirty = fpPush !== lastPushFingerprint;
    // #88：**热表还没灌回来时，这一格不许说话**（省略 = 客户端保留现值）。
    // 恢复窗口里 `hotness.snapshot()` 必然是空的，跟着写出去就等于把「还没恢复」当成
    // 「用户真的没有热表」发出去 ⇒ 症状正是设置卡显示「共 0 条」，而盘上 2000 条一条没少。
    // 只判格脏不判恢复，是因为 `ready` 太宽（open 失败、无 storageDomain 也会兑现它）；
    // `restored` 只在恢复合并真的跑过时为 true。
    // 只有「还在等恢复」时不许说话；`unavailable`（没挂持久层或重试到上限）时
    // **内存态就是全部真相**，不发反而让卡片永久停在空表（payload-split-smoke 钉的就是这个）。
    const hotUsable = persistence.status !== 'pending';
    if (!hotUsable && !hotWithheldTraced) {
      hotWithheldTraced = true;
      traceOps('hot push withheld: hotness restore pending (cell keeps client current values)');
    }
    const hotDirty = hotUsable && fpHot !== lastHotFingerprint;
    if (!pushDirty && !hotDirty) {
      // 两格都没变 ⇒ 一次写都不发（这条判据是「任一格未变时不触发写」的另一半，
      // 有断言钉着）。但**槽里可能还压着一份上次没写进去的热度载荷**（被拒时留在
      // 槽里，由事务外 pump 补写，见 `drainDeferred` 的热度格分支）：借任何一次推送
      // 入口补一次落地，事件驱动、不引入空转定时器。
      // #56 再加一条：还压着「残留格该清空」时也必须走一次 flush —— 否则判定已经收敛、
      // 而盘上那一格永远不清，就真成了长期占格。
      if (pendingHotPayload !== null || clearResidualNeeded) flushPush();
      return;
    }
    // 注意：这里**不**改 lastSuggestion/lastSuggestionSession。载荷里的
    // `suggestion: null` 有两种含义——「本会话没有建议」（如 pull 一个没有建议
    // 的会话）与「建议被作废」。若在这里按载荷清空追踪状态，pull 一次别的会话
    // 就会把仍在有效期的那条建议弄丢。追踪状态只在真正产出/作废建议的地方更新
    // （handleTurnEnd 的生成结果与启动对账）。
    if (pushDirty) {
      lastPushFingerprint = fpPush;
      pushRev += 1;
      pendingPushPayload = JSON.stringify(buildPushPayload(p, pushRev));
      pendingPushFingerprint = fpPush;
      // 判据取入参 p，不取序列化后的 payload：payload 的类型是条件展开出来的联合，
      // 有一支根本没有 completion 键。null = 显式作废，不是「带续写」；
      // 只有真带文本的那次才值得不节流地告警。
      pendingCarriesCompletion = p.completion !== undefined && p.completion !== null;
    }
    if (hotDirty) {
      lastHotFingerprint = fpHot;
      hotRev += 1;
      pendingHotPayload = JSON.stringify(buildHotPayload(p, hotRev));
      pendingHotFingerprint = fpHot;
      // 新载荷取代旧的：补写预算从头计（旧载荷的失败次数不该吃掉新载荷的机会）。
      hotDrainAttempts = 0;
      // **task-16 的窗口**：纯热度变化按窗口合并，避免「每次用户输入一次整档重写」。
      // 三条硬规则（判据来自 task-16，写在这里是为了让下一个改这段的人看见理由）：
      //  1. **建议格永不被这里拖慢**：合并只等于「这一轮不带走热度格」，绝不等于推迟写；
      //  2. `hotNow`（pull 应答 / 热表恢复补推 / 卸载前强刷）**绕开窗口**：切会话时
      //     「先旧后新」比滞后更难看，而恢复补推本身就是修正；
      //  3. 计时起点是**窗口开启时刻**而不是「上一次写时刻」，否则连续打字会把写永远推后
      //     （饥饿），见 `deferred-writes.ts` 的 `decideHotPush`。
      if (decideHotPush(Date.now(), hotWindowOpenedAt).action === 'defer') {
        // ⚠️ 这里**不能 return**。第一版就是 return：那句把同一拍里**建议格**的写一起推迟了，
        // 而「建议格永不被热度窗口拖慢」是 task-16 的硬规则。合并的正确表达是「这一轮
        // 不取热度槽」（见 flushPush），不是「这一轮不写」。
        hotCoalesced += 1;
        traceFault(
          'hot-coalesce',
          `hot push coalesced pending=1 heldMs=${Date.now() - (hotWindowOpenedAt ?? Date.now())} windowMs=${HOT_PUSH_WINDOW_MS}`,
          20,
        );
      }
    }
    flushPush();
  };
    /**
   * 尾写合并 + **两格合并成一次写**（piggyback）。
   *
   * 为什么合并（理由不是「省一次整档重写」，那是不成立的旧口径）：
   *  - **尾延迟**：probe-hmr 第二次复核（沙箱、#50 修复后的产物）量到补写泵**不排队**——
   *    泵在事务外，每 500ms 无脑调一次 `update()`，前一笔在途时不 await、不延后，锁串行
   *    发生在内核 `withFileLock` 内部而不是这里（事务外单独写一笔 191~332ms）。
   *    所以「各写各的」最坏是**多等一个 500ms tick**，不是「一次整档重写变两次」。
   *    本函数原来的注释写的是后者，那句是错的，已按实测改掉。
   *  - 真正省下的是**客户端一次重解析**：一次 `describe()` 回来就是两格的完整当前状态，
   *    两格各写 ⇒ 客户端被叫醒两次，第二次里热度格是新的、建议格是旧的。
   *  - 写次数仍然要报：每回合一次写（4 回合 = 4 次写）是后续「要不要给 `_hot` 加节流」
   *    的输入，节流会引入客户端热度陈旧窗口，属产品取舍，不在本 PR 决定。
   *
   * ⚠️ 合并**只发生在即时写这一条路上**。补写泵（`drainDeferred`）的那一笔永远只带
   * 一格：它的 CAS/判重（`decidePushDrain`）只认 `_push` 那一份字节，一旦让它带两格，
   * 「push 判定跳过」就会把顺带的 `_hot` 一起静默丢掉，而内核没有回滚半笔写的概念。
   * 钉在 `scripts/payload-split-smoke.ts` 的「补写永远单格」断言上。
   */
  const flushPush = (): void => {
    // 卸载之后一律不写盘（Gitea #219）：此刻 settings 面可能已失效，而写失败的处置
    // （排队 / 分诊 / 留痕）全都是为「活着的插件」设计的。唯一的例外是 disposer 里那
    // 一笔 —— 它直接调 `runFlush`，不走这里。
    if (disposed) return;
    runFlush();
  };

  /**
   * 真正的那一笔写。**唯一的调用者是 `flushPush` 与卸载 disposer**。
   *
   * 为什么不在 `flushPush` 里加一个 `allowAfterDispose` 布尔：那样这个开关会活到下一次
   * 改动，而它一被用错地方（比如某条 handler 顺手传 true）就会把「卸载后还在写盘」放
   * 回来。拆成两个入口之后，例外是**可数**的：全仓只有一个 `runFlush` 的裸调用点，
   * 就在 disposer 里，且带整段注释。
   */
  const runFlush = (): void => {
    if (settingsSvc === null || pushInFlight !== null) return;
    if (settingsSvc === null || pushInFlight !== null) return;
    // **互斥（另一半方向）**：补写泵或 `_ops` 清空正占着同一把 profile 锁时，即时写
    // 不抢锁，等它落地再写。抢锁的后果不是「慢一点」，而是
    // `atomic-write: timed out waiting for the writer lock`（2s 硬上限，调用方改不了）
    // ⇒ 那一次载荷直接丢。等待期间载荷一直挂在 pending 槽上（没被取走），
    // 所以等锁不会丢载荷，也不会丢指纹。
    if (deferredWriteInFlight !== null || opsClearInFlight !== null) {
      pushWaitingForWrite = true;
      return;
    }
    const payload = pendingPushPayload;
    const fingerprint = pendingPushFingerprint;
    const carriesCompletion = pendingCarriesCompletion;
    // **窗口在这一处生效**（不是在 pushToClient 里 return）：「不写热度」表达成
    // 「这一轮不取热度槽」，建议格该怎么写还怎么写 —— 这就是判据 1 的落点。
    const hotDue = pendingHotPayload !== null
      && decideHotPush(Date.now(), hotWindowOpenedAt).action === 'write';
    const hotPayload = hotDue ? pendingHotPayload : null;
    lastFlushWroteHot = hotDue;
    const hotFingerprint = hotDue ? pendingHotFingerprint : null;
    const hotCoalescedNow = hotCoalesced;
    pendingPushPayload = null;
    pendingPushFingerprint = null;
    pendingCarriesCompletion = false;
    if (hotDue) {
      pendingHotPayload = null;
      pendingHotFingerprint = null;
    }
    // #56 的懒清空：判定已经完成、只需要把残留格清掉，而这一轮**没有**建议/热度要写
    // ⇒ 单独清一格。这是「了结」必须落盘的一步（不清就等于长期占格，见冒烟场景 5b）。
    if (payload === null && hotPayload === null) {
      if (clearResidualNeeded) {
        const clearOnly: Record<string, string> = { _residual: EMPTY_PUSH };
        pushInFlight = settingsSvc.update(SUGGEST_GHOST_NAMESPACE, clearOnly)
          .then(() => { noteResidualLanded(EMPTY_PUSH); liveSettings.noteWrite(); }, () => { /* 留着标记，下一次写补上 */ });
        pushInFlight.catch(() => undefined);
      }
      return;
    }
    const rev = pushRev;
    const hotRevNow = hotRev;
    const patch: Record<string, string> = {};
    if (payload !== null) patch._push = payload;
    if (hotPayload !== null) patch._hot = hotPayload;
    // **同一笔 patch 带上 `_residual`**（不变式③）。不带的话：这一笔把 `_push` 里那条
    // 残留覆盖掉，而残留又还没进自己的格 ⇒ 两条一起丢，且再也回不来。
    attachResidualCell(patch);
    const writtenResidual: string | undefined = patch._residual;
    // 写实耗（#39 的尾延迟分解）。量在 `settings.update` 这一对上，不是量在「进入
    // pushToClient」那一对上：后者会把合并缓冲的排队也算进来，就分不出
    // 「等泵」与「写本身」——而这两个数决定的是完全不同的两件事（降泵间隔 vs 换通道）。
    const writeStartedAt = Date.now();
    pushInFlight = settingsSvc.update(SUGGEST_GHOST_NAMESPACE, patch)
      .then(
        () => {
          // 这一笔即时写**成功**本身就证明当前上下文不在 HMR 事务里（事务内写会被
          // nested 判据同步拒掉）。所以这是重建被毒化补写泵的一个合法时机：把旧定时器
          // 换成捕获当前（事务外）上下文的新定时器，让积压的 pull 应答/续写能落地。
          rearmDeferredPump();
          // 成功也要留痕：#15/#18 的验收判据是「这份载荷到底落盘了没有」。历史数据里
          // 这条通道只留下 372 次 nested-transaction 拒绝、**一次成功都没记过**，
          // 于是「从没写」和「写了就失败」在日志里长得一模一样。
          liveSettings.noteWrite();
          if (payload !== null) lastLandedPushPayload = payload;
          noteResidualLanded(writtenResidual);
          if (hotPayload !== null) {
            lastLandedHotPayload = hotPayload;
            // 即时写成功了：热度格补写预算归零（失败重试路径可能已经计过数）。
            hotDrainAttempts = 0;
            armHotWindow();
          }
          const writeMs = Date.now() - writeStartedAt;
          const at = Date.now();
          if (payload !== null) {
            // 既有键（rev / bytes / withCompletion / writeMs / at）一个不动，`bytes=` 现在
            // 就是**建议格那一格**的字节数（拆分前它是整份载荷），所以它下降正是本任务要
            // 的那个数；为了不把「口径变了」伪装成「优化生效」，行尾补两个新键：
            //  `hotBytes=` 同一次写里热度格的字节数（没带就是 0）
            //  `cells=`   这一次写到底带了几格（push / both），换算总字节用
            // 再加两个（2026-10-23，判 pull 阶梯为什么不收敛用，见 `trace-gate.hotAckFields`）：
            //  `hasHistory=` 1 带了对账凭证 / 0 这格写出去了但没带 / - 这一笔根本不含热度格
            //  `ackSession=` 这格声称「已经对账」的那个会话（没有就是 -）
            // 为什么非补不可：`hotBytes=` 分不出「2000 条热度但没有凭证」与「什么都没带」，
            // 三条成因（B 没带字段 / D·E 判重吞掉整笔 / F 恢复期扣整格）在日志里同形。
            traceOps(`push landed rev=${rev} bytes=${payload.length}${carriesCompletion ? ' withCompletion=1' : ''} writeMs=${writeMs} at=${at} hotBytes=${hotPayload === null ? 0 : hotPayload.length} cells=${hotPayload === null ? 'push' : 'both'} coalesced=${hotCoalescedNow}${hotAckFields(hotPayload)}`);
          } else {
            // 纯热度变化：**新前缀**（`push landed` 那行的语义是「建议格落地」，复用它
            // 会让 bytes= 的含义在同一行里飘）。package.json 的 sandbox.greps 同步补一条。
            traceOps(`hot push landed rev=${hotRevNow} hotBytes=${hotPayload === null ? 0 : hotPayload.length} writeMs=${writeMs} at=${at} cells=hot coalesced=${hotCoalescedNow}${hotAckFields(hotPayload)}`);
          }
        },
        (error: unknown) => {
          const text = errorText(error);
          // **三态分诊**（判据与处置见 `src/deferred-writes.ts` 的 `triageWriteFailure`）：
          //  - 结构性拒绝（HMR 事务嵌套）：写不进盘是**结构性的**，但可以在事务外补写；
          //  - 可重试的竞争失败（写锁等待超时）：写不进去只是**当时锁被占着**，过一会儿
          //    重试就能成 —— 终局丢弃＝载荷凭空消失、client 收不到幽灵；
          //  - 其它：保持丢弃，但留痕必须**说清是「未知」**，不许伪装成前两者。
          const triage = triageWriteFailure(error, 'push');
          // 热度格**不进 `deferred` 的槽**：它是整份当前快照、每帧都可能被下一帧覆盖，
          // 不需要 CAS，也不该和「用户刚等的东西」（续写/清空）争同一个槽。它走另一条
          // 同样事务外、但**有界**的路：留在 `pendingHotPayload` 上，由 `drainDeferred`
          // 的补写泵每 tick 至多试一次，`HOT_DRAIN_MAX_ATTEMPTS` 到点丢弃并放开指纹。
          //
          // ⚠️ **这里绝不能「失败后立刻再 flush」**（2026-10-22 事故）：HMR 事务内的拒绝
          // 是同步零副作用的 `Promise.reject`，立刻重写只会得到同一个错误；而
          // 「失败 → 重排 → `.finally` 再 flush」是一条**微任务紧循环**，不把控制权交还
          // 事件循环（timer / I/O 全饿死），每圈还打一行 `hot write refused`——实测把
          // tee 日志刷到 23 GB。所以 `.finally` 只续写**建议格**，热度格交给事务外泵。
          if (hotPayload !== null) {
            // 在途期间可能已经有**更新**的热度载荷排进来：那时不能用这份旧字节盖掉它
            // （否则读侧会倒退）。只有槽空着才放回。
            if (pendingHotPayload === null) {
              pendingHotPayload = hotPayload;
              pendingHotFingerprint = hotFingerprint;
            }
            // 已重新入队、会被补写 ⇒ 中间态，不是故障（同 push-nested 的判据）。
            // 真补救失败走 `hot-drain-exhausted`（warn），那才是要看的。
            traceFault(
              'hot-write-refused',
              `hot write refused (${triage.cls}) re-staged=${pendingHotPayload === hotPayload ? 1 : 0} after=${Date.now() - pushStartedAt}ms: ${text}`,
              20,
              'debug',
            );
          }
          if (payload === null) return; // 这次写只带了热度格：没有建议格可排队
          if (triage.disposition === 'queue') {
            // **一次被拒只留一行**（2026-10-23 live：54 次被拒 = **107 行**，同一件事打两行）。
            // 旧实现那两行各有存在理由，合并后两个要件都还在这一行里：
            //  - `after=…ms`：#39 的时长合法性断言（`hmr-write-loop-smoke` A3/A3b/A3c 按
            //    `/push write refused .*carriedCompletion=1/` 找载体并**要求 `after=` 在场**，
            //    缺键会读成通过，所以那三条专门钉过它）。
            //  - `kind #N` 计数桶 + `every=1`：带续写的丢弃**不节流**——每 50 次才记一条会把
            //    「这一次丢了用户正等的东西」藏回 #2..#49 里（#15 的教训）。
            // 类别串从 `triage.cls`（`structural-refusal`）换成 `triage.label`（人话），与
            // 另一条被拒留痕（`push to client failed (…)`）同口径。改串是安全的：
            // `sandbox.greps` 里根本没有 `push write refused` 这一条（只有 `hot write refused`
            // 与 `push refused inside settings transaction`），`push-failure-triage-smoke`
            // 断言的是分诊函数返回的 `cls`/`kind`，不是报文里的字面串。
            // **这是「已排队、会被补写」的中间态，不是故障** ⇒ 心跳级（默认静默）。
            // 实测 live：953 次 nested 拒绝对应 960 次 deferred 落地、0 次耗尽——
            // 它全部被补回来了，打在用户侧只是噪声。真补救失败会走另一条
            // `deferred … dropped reason=attempts-exhausted`（warn 级，永远可见）。
            //
            // 报文形状一字未动：`hmr-write-loop-smoke` 的 A3/A3b/A3c 按
            // `/push write refused .*carriedCompletion=1/` 找载体并**要求 `after=` 在场**，
            // 节流口径（`carriesCompletion ? 1 : 50`）也保持原样（`=debug` 档下要能复现）。
            traceFault(triage.kind,
              `push write refused (${triage.label}) (rev=${rev} queued${carriesCompletion ? ` carriedCompletion=1 after=${Date.now() - pushStartedAt}ms` : ''}): ${text}`,
              carriesCompletion ? 1 : 50,
              'debug');
            // **主路径：排队补写**（建议格走 #47 那条硬化路径，语义未动）。
            // 排队之后**不**清指纹：载荷已经在槽里，清了指纹反而让同一内容的下一次推送
            // 再走一遍必被拒的即时写；槽项被丢弃且没有落盘时才把指纹放开。
            if (fingerprint !== null) {
              deferred.enqueuePush({ payload, fingerprint, carriesCompletion }, Date.now());
            }
            return;
          }
          traceFault(triage.kind, `push to client failed (${triage.label}) (rev=${rev} dropped): ${text}`);
        },
      )
      .finally(() => {
        pushInFlight = null;
        // 写入期间又有新载荷 → 续写最新；或这一笔是因为**别的写占着锁**才排队的
        // （见上面 flushPush 里的互斥段）—— 那种情况由占锁那笔写的 finally 唤醒。
        retryFlushAfterWrite();
        // ⚠️ **只续写建议格，不续写热度格**：热度格被拒后若在这里立刻再 flush，就是
        // 「失败 → re-stage → finally → 再失败」的微任务紧循环（2026-10-22 事故：日志
        // 23 GB + 事件循环饿死）。热度格由事务外 `drainDeferred` 有界补写；消费侧
        // `pushToClient` 的 no-dirty 分支也仍是它的一个事件驱动入口。
        if (pendingPushPayload !== null) flushPush();
      });
  };

  /**
   * 「等锁者」的唤醒出口：有一笔写占着锁时排着的即时写，等占锁那笔落地后再试一次。
   *
   * 三笔写（补写泵 / 即时写 / `_ops` 清空）共用同一把 profile 锁，所以谁在途其余都
   * 不抢锁。本函数是唯一把它们串起来的点：**每笔写的 finally 都调它**，否则等锁的
   * 即时写会永远排着（载荷还在 `pendingPushPayload` 上，没丢，但也不会落地）。
   */
  const retryFlushAfterWrite = (): void => {
    if (!pushWaitingForWrite) return;
    if (anyWriteInFlight()) return; // 还有别笔在途：等它自己的 finally 再唤醒
    pushWaitingForWrite = false;
    flushPush();
  };

  /**
   * 槽里的 push 项被丢弃且没落盘时放开指纹。
   *
   * 排队期间指纹是**留着的**（载荷已在槽里，清了指纹反而让同内容的下一次推送再走一遍
   * 注定被拒的即时写）。只有补写最终没成（淘汰 / 判定跳过）时才清掉，把旧的兜底路径
   * 「下一个非事务写点顺带把同一份载荷补出去」接回来，于是一次被拒不会变成静默的永久失败。
   * 只在「这份载荷仍是当前最新的意图」时清：已经被更新载荷取代（指纹不等）时不该动，
   * 清了会把新载荷的去重也一并弄丢。
   */
  const releaseDeferredPushFingerprint = (item: DeferredPushItem): void => {
    if (lastPushFingerprint === item.fingerprint) lastPushFingerprint = null;
  };

  /**
   * 留痕里的通道名：`push` / `_ops clear`。与成功那条（`deferred push landed` /
   * `deferred _ops cleared after consume`）保持同一前缀，「同一件事的三种结局」用
   * `grep 'deferred '` 一次看全。
   */
  const deferredLabel = (kind: DeferredKind): string => (kind === 'push' ? 'push' : '_ops clear');

  /**
   * 热度格补写的唯一出口：泵 tick（队列空着时）与 pump 写**成功落地的回调**共用。
   *
   * 为什么成功回调也要搭一次便车（2026-10-22 live 实测的饥饿死锁）：客户端 pull 洪水
   * （重试 200/400/800…ms + 每次输入停顿的 complete）让 `deferred` 的 clearOps/push 槽
   * **常年非空**，旧规则「只有队列空着才轮到热度格」就把 `_hot` 永久饿死 ⇒ 应答的
   * `historySessionId` 从不落盘 ⇒ 客户端 `pendingPull` 判不出「已对账」⇒ 继续重试 pull
   * ⇒ 洪水不减。这是一个由宿主自己维持的活锁，控制台里就表现为「一直刷」`_ops write`。
   * 成功回调搭便车打断它：每一笔 pump 写落地都白白给热度一次机会（此刻锁空闲、
   * 上下文可证明在事务外——写成功本身就证明 `store` 不是 true）。
   *
   * 判据三条：有写面、无在途写、槽里确实压着热度载荷；再加合并窗口没到期不写
   * （窗口语义与泵 tick 同一份 `decideHotPush`，两边不会漂移）。
   * **不要求 `deferred` 为空**——那正是被饿死的条件本身。
   *
   * 为什么不在 `flushPush` 的 finally 上搭：那条回调可能跑在 HMR 事务内（即时写被
   * 嵌套拒绝的上下文），搭上去等于用热度格的 3 次预算去撞同一个 nested，还会把
   * 泵误标成毒化。pump 两条 finally 的上下文由定时器保证。
   */
  const tryDrainHotPayload = (): void => {
    const svc = settingsSvc;
    if (svc === null) return;
    if (anyWriteInFlight()) return;
    if (pendingHotPayload === null) return;
    if (decideHotPush(Date.now(), hotWindowOpenedAt).action !== 'write') return;
    drainHotFromPump(svc);
  };

  /**
   * 事务外排水锚点：把被拒的写入补出去（**结构性拒绝**与**可重试的竞争失败**两类）。
   *
   * **为什么定时器能写进去**：`setInterval` 捕获的是**建它的那一刻**的
   * `AsyncLocalStorage` 上下文（内核事务见 `@deepseek-ai/dsh-hmr` 里的
   * `executing = new AsyncLocalStorage()`、nested 拒绝判据、`executing.run(true,
   * operation)`）。⚠️ **行号按版本代次漂移，引用必须带代次锚点**：0.2.0-rc.2 是
   * :271（ALS 声明）/ :280（nested 拒绝）/ :283（`run(true)`），0.2.1-rc.2 是
   * :736 / :749 / :752 —— 两代 `runExclusive` 函数体**逐字相同**，只是整段位移。
   * 上下文沿 `await` / microtask / **事务内建的 timer** 传播，所以「排到下一个 tick」
   * 逃不出去；而 boot 期 `apply()` 不在事务内，此刻 store 是 undefined，于是这个定时器
   * 以后每次触发都在事务外。
   *
   * ⚠️ **写失败有两种模式，别只按一种分诊**（复核评论 #36 `issuecomment-37810` 在实跑
   * 宿主 0.2.1-rc.2 上的实测，节选；「判定」列是「写有没有进盘并 bump revision」）：
   *
   * ```
   * A（事务外建立，store=undefined）
   * A2 apply() 期建的 setTimeout(5s)      OK    191–299ms    ✓ bump
   * A3 apply() 期建的 setInterval(8s)     OK    201–283ms    ✓ bump
   * A9 回调内 await 500ms 后写            OK    1685–1893ms  ✓ bump
   * A5 回调内直接写                        FAIL  2072–2113ms  ✗ timed out waiting for the writer lock
   * B（真事务内，store=true）
   * B1 回调内直接写                        FAIL  23–31ms      ✗ HMR transactions cannot be nested
   * ```
   *
   * 两条结论：**「失败」有两种互不相同的成因**（上下文 in ALS vs 争锁），而**「成功」
   * 的耗时也不等于写入耗时**（早先 PROBE 里 1463/1722ms 那两行记成 OK，其实撞的是
   * 锁窗口）。所以只认一条 `/cannot be nested/` 正则的旧分诊必然漏掉一类，而漏掉的
   * 那一类（锁超时）是**可重试**的——漏判＝载荷凭空消失。
   *
   * ⚠️ **建它的位置是这条修复的前提**：只能在 `apply()` 的同步续体里（见下面
   * `ctx.inject(['settings'])` 中 `settingsSvc` 就位处）。挪进任何 handler / await 续体，
   * 捕获的上下文就变成 store=true，补写会静默退回「每次都 nested」的老行为。
   *
   * 每 tick 只补**一个**槽（两个槽最坏两个 tick 排空），热度格也占同一个「一个」的
   * 名额。队列空且没有待补热度时必须立刻 return：这个定时器常年空转，空转成本 = 两次
   * 布尔判断，**不得**每 tick 去 `describe()` / 读盘 / 构造载荷。
   */
  function drainDeferred(): void {
    // 快路径的形状是**被断言钉住的**（`scripts/deferred-writes-smoke.ts`：pump 每 500ms
    // 跑一次且常年空转，空转成本必须是布尔判断）。2026-10-22 之后热度格也在这里补写
    // （它被 HMR 事务拒绝后只剩这条事务外路径），所以条件多一个 `pendingHotPayload`
    // 判断——仍不碰盘、不 describe、不构造载荷。
    if (deferred.isEmpty() && pendingHotPayload === null) return;
    const svc = settingsSvc;
    if (svc === null) return; // 服务未注入：没有写面，槽留着下次 tick
    const now = Date.now();
    // 先淘汰「补了也没意义」的项，再取：顺序反过来就会把陈旧载荷先写回去。
    for (const evicted of deferred.evict(now)) {
      const item = evicted.item;
      traceAt('warn', // 真丢数据 ⇒ 告警级
        `deferred ${deferredLabel(item.kind)} dropped reason=${evicted.reason} age=${evicted.ageMs}ms attempts=${evicted.attempts}`
        + `${item.kind === 'push' ? ` rev=${item.rev ?? 'n/a'} carriedCompletion=${item.carriesCompletion ? 1 : 0}` : ''}`,
      );
      if (item.kind === 'push') releaseDeferredPushFingerprint(item);
    }
    if (deferred.isEmpty()) {
      // 队列被淘汰空了 ⇒ 没有在等的项了（等的是队列里的项，不是锁），别把上一次的
      // 等待时长攒到下一次入队上（那会把两段不相干的等待并成一段）。
      deferredWaitSince = null;
      // 但热度格可能还压着一份被拒的载荷：别在这里 return 掉它。
      if (pendingHotPayload === null) return;
    }
    // **互斥**：还有写在这把 profile 锁上（在途）时，补写**不要抢锁**。
    //
    // 抢锁的后果不是「慢一点」，而是 `atomic-write: timed out waiting for the writer
    // lock`（2s 硬上限，`dsh-atomic-write/lib/index.js:164` 的
    // `DEFAULT_LOCK_WAIT_MS=2e3`，`dsh-config-editor/lib/index.js:72` 取锁不传 options
    // ⇒ 调用方改不了）⇒ 那一次补写直接失败，载荷又得再排一轮。而这把锁**很大概率是
    // 被本仓自己占着**（补写泵 500ms 一 tick 与即时写撞上）——自伤。实测事务外写一轮
    // 191~332ms、首笔 2.2~2.5s ⇒ 补写落在即时写窗口内的概率不低。
    //
    // 槽里的项**不取出来**（取出来就得放回，白折腾），留到下一 tick；等锁时长留痕见
    // 下面 `deferredWaitSince` 那段。
    if (anyWriteInFlight()) {
      if (!deferred.isEmpty() && deferredWaitSince === null) deferredWaitSince = now;
      return;
    }
    if (deferredWaitSince !== null) {
      const waitedMs = now - deferredWaitSince;
      deferredWaitSince = null;
      // 等锁后照常拿到并写成功 ⇒ 正常互斥，不是故障。真正的卡死表现为
      // `lock-timeout`（那条仍是 warn）。
      traceFault('deferred-wait', `deferred drain waited for the in-flight write to land before taking the lock (waitedMs=${waitedMs})`, 50, 'debug');
    }
    // 热度格补写：借这一次 tick 试一把（条件与成功回调上的搭便车共用一个出口，见
    // `tryDrainHotPayload`）。这条路是事务外锚点，也是「被 HMR 事务拒绝」的合法出口——
    // 但**必须有界**：每次失败 `hotDrainAttempts+1`，到 `HOT_DRAIN_MAX_ATTEMPTS` 就丢弃
    // 并放开指纹，由下一次状态推送重建。绝不能让 500ms 的 tick 变成永久重试。
    if (deferred.isEmpty()) {
      tryDrainHotPayload();
      return;
    }
    const item = deferred.take();
    if (item === null) return;
    const queuedAt = item.enqueuedAt;

    if (item.kind === 'push') {
      // 安全约束二（`_push` 那一半）：不得用陈旧载荷盖掉更新的盘上状态。
      // 草稿比对用宿主已有的最新事实：`completionCache` 里该会话上一次成功生成的那份
      // draft。拿不到（无缓存 / 载荷读不出 draft）时**不猜**，由 8s 时间上限兜底。
      const knownDraft = item.completionSessionId === null
        ? null
        : completionCache.get(item.completionSessionId)?.draft ?? null;
      const decision = decidePushDrain(item, {
        lastPushFingerprint,
        lastLandedPayload: lastLandedPushPayload,
        latestCompletionDraft: knownDraft,
      });
      if (decision.action === 'skip') {
        traceOps(
          `deferred push skipped reason=${decision.reason} rev=${item.rev ?? 'n/a'} carriedCompletion=${item.carriesCompletion ? 1 : 0} age=${Date.now() - queuedAt}ms`,
        );
        if (decision.reason !== 'already-landed') releaseDeferredPushFingerprint(item);
        return;
      }
      // 写实耗（#39 的尾延迟分解）：起点打在**这一次** `settings.update` 上，不是打在
      // 入队那一刻——否则 `writeMs` 与 `after` 就是同一个数，分不出等泵与写。
      const drainWriteStartedAt = Date.now();
      // 补写这笔写也占那把 profile 锁 ⇒ 记在途（互斥的另一半：即时写与 `_ops` 清空都
      // 要看它，见 `anyWriteInFlight`）。
      const drainedPatch: Record<string, string> = { _push: item.payload };
      // 不变式③在补写路径上同样成立：队列里这份 `_push` 落盘时，未搬迁的残留必须
      // **同一笔**跟着走，否则「第一次写被拒 → 入队 → 稍后 flush」这一串会把两条一起丢掉。
      attachResidualCell(drainedPatch);
      const drainedResidual: string | undefined = drainedPatch._residual;
      const write = svc.update(SUGGEST_GHOST_NAMESPACE, drainedPatch);
      const tracked = write.then(
        () => {
          liveSettings.noteWrite();
          lastLandedPushPayload = item.payload;
          noteResidualLanded(drainedResidual);
          // 验收就看这条：`deferred ` 前缀把它和正常即时写路径（`push landed rev=…`）
          // 分开，二者同时出现才说明「即时被拒 → 事务外补写成功」这条链真的走通了。
          // 行尾两个新键是 #39 的尾延迟分解：`after` 是**入队到落盘**（等泵 + 写），
          // `writeMs` 只是那一次 `settings.update` 自己。两者一减就是「等 500ms 泵」
          // 占了多少——这个差决定该降泵间隔还是该换通道，光看 after 分不出来。
          // `hasHistory=-` 在这里**恒为 `-`**（不是漏接）：补写那一笔永远只带 `_push` 单格
          // （判据见 `payload-split-smoke` 的「补写永远单格」）。键仍要出现，是为了让统计
          // 三态齐全——一个 pull 的应答如果走了这条路，`ackSession` 必须**不参与**「已对账」
          // 计数，而不是被缺键的行悄悄算进去，也不是让读的人以为这行漏了字段。
          traceOps(
            `deferred push landed rev=${item.rev ?? 'n/a'} carriedCompletion=${item.carriesCompletion ? 1 : 0} after=${Date.now() - queuedAt}ms attempts=${item.attempts + 1} writeMs=${Date.now() - drainWriteStartedAt} at=${Date.now()}${hotAckFields(null)}`,
          );
        },
        (error: unknown) => retryDeferred(item, error),
      );
      deferredWriteInFlight = tracked;
      void tracked.finally(() => {
        deferredWriteInFlight = null;
        retryFlushAfterWrite();
        // 这一笔落地让出了锁：白给热度格一次搭便车（判据见 `tryDrainHotPayload`；
        // 不搭的话 pull 洪水期 `_hot` 会被 clearOps 槽永久挤在后面）。
        tryDrainHotPayload();
      });
      return;
    }

    // 安全约束二（`_ops` 那一半）：**盘上比对走 `readOps()`**，它经 settings 服务的
    // `describe()` 现读 `_ops` 的值，是插件内唯一权威源（`consumeOps` 传进来的
    // `consumedPayload` 就是同一函数的返回值，两者同口径才可比）。不相等 = 期间 client
    // 又写了新载荷 = 这次清空会吃掉未消费的 op ⇒ 放弃（不是重试）。
    const decision = decideClearOpsDrain(item, readOps());
    if (decision.action === 'skip') {
      traceOps(
        `deferred _ops clear skipped reason=${decision.reason} age=${Date.now() - queuedAt}ms attempts=${item.attempts}`
        + ' (新载荷留在盘上，由它自己的 document-updated → consumeOps 排自己的清空)',
      );
      return;
    }
    const clearWrite = svc.update(SUGGEST_GHOST_NAMESPACE, { _ops: EMPTY_PUSH });
    const clearTracked = clearWrite.then(
      () => {
        // 成功清空是**常态**（每批至多一次）：每批一行是终端噪音的第二来源。走 traceFault
        // 节流——第一次必打（证明「补清空」这条链在通），之后每 20 次一行带计数；
        // 失败/refused 行不受影响（那些才是要看的）。
        // **成功**清空，一次正常收口 ⇒ 心跳级。注释原文就写着「成功清空是常态」；
        // 走 warn 会把它当故障刷给用户。
        liveSettings.noteWrite();
        traceFault('ops-clear-landed',
          `deferred _ops cleared after consume after=${Date.now() - queuedAt}ms attempts=${item.attempts + 1}`, 20, 'debug');
      },
      (error: unknown) => retryDeferred(item, error),
    );
    deferredWriteInFlight = clearTracked;
    void clearTracked.finally(() => {
      deferredWriteInFlight = null;
      retryFlushAfterWrite();
      // 同上：清空落地这一刻是给热度格的免费搭车（pull 洪水里正是这笔写反复占位）。
      // ⚠️ 唯独 `drainHotFromPump` 自己的 finally **不加**——「失败重排 + finally 再写」
      // 就是 2026-10-22 微任务紧循环的原始形状；push/clear 的写失败不会自我重排回
      // 同一出口，所以那两处是安全的。
      tryDrainHotPayload();
    });
  }

  /**
   * 把**被毒化**的补写泵重建为真正的事务外锚点。
   *
   * 只在 `deferredPumpPoisoned` 为真时动作：那意味着当前定时器的回调上下文是
   * `store=true`（见声明处的现场说明）。调用点必须是**可证明在事务外**的回调：
   *  - `session/event`（会话事件不是 settings 写入触发，不继承配置事务）；
   *  - 任何一笔即时写**成功**的回调（写成功本身就证明当时的 `store` 不是 true）；
   *  - `persistence.whenReady`（存储打开，与 settings 写事务无关）。
   *
   * 重建 = 清掉旧 interval + 新开一个：`setInterval` 捕获**建它那一刻**的
   * `AsyncLocalStorage`，所以必须在事务外建才有意义；在事务内重建只会再造一个
   * 同样失败的泵（这也是本函数要由上面的调用点触发、而不由失败回调自己触发的原因）。
   */
  function rearmDeferredPump(): void {
    if (!deferredPumpPoisoned) return;
    if (deferredPump !== null) clearInterval(deferredPump);
    deferredPump = runOutsideHmrTransaction(() => setInterval(drainDeferred, DEFERRED_PUMP_MS));
    deferredPumpPoisoned = false;
    traceOps('deferred pump re-armed outside the HMR transaction (previous timer inherited store=true)');
  }

  /**
   * 事务外补写**热度格**（`_hot`）的那一笔。
   *
   * 为什么热度格不走 `deferred` 的两个槽：它是**整份当前快照**（热表 + 总数 + 历史环），
   * 没有 `_push` 那种「陈旧载荷会盖掉新状态」的 CAS 语义，也不该和「用户刚等的东西」
   * （续写 / `_ops` 清空）争同一个槽。代价只是晚一个 tick 落地，而它每帧都可能被下一帧
   * 覆盖 ⇒ 它只需要**事务外 + 有界**这两条性质。
   *
   * 三次机会的依据见 {@link HOT_DRAIN_MAX_ATTEMPTS}：前两次可能是锁竞争（可重试），
   * 第三次还失败就说明这条路当前走不通（或 pump 又建在了事务内），继续重试只会烧日志。
   * 到点丢弃后必须放开 `lastHotFingerprint`——否则下一次推送会把同一份内容判成「没变」，
   * 热度/历史就永远停在客户端现值上。
   *
   * @param svc - settings 写面（与 `drainDeferred` 用的是同一个服务）。
   */
  function drainHotFromPump(svc: { update: (ns: unknown, patch: object) => Promise<void> }): void {
    const payload = pendingHotPayload;
    if (payload === null) return;
    if (payload === lastLandedHotPayload) {
      // 期间已有别的写点把同一份字节写进去了：再写一次只是白推一个 revision。
      pendingHotPayload = null;
      pendingHotFingerprint = null;
      hotDrainAttempts = 0;
      return;
    }
    const fingerprint = pendingHotFingerprint;
    const attempt = hotDrainAttempts + 1;
    // 归零前先取走合并计数（`armHotWindow` 会清 `hotCoalesced`）。
    const hotCoalescedNowPump = hotCoalesced;
    const writeStartedAt = Date.now();
    // 先离槽：写入期间若有更新载荷排进来，它应该占住槽（最后由它自己落地）。
    pendingHotPayload = null;
    pendingHotFingerprint = null;
    const tracked = svc.update(SUGGEST_GHOST_NAMESPACE, { _hot: payload }).then(
      () => {
        liveSettings.noteWrite();
        lastLandedHotPayload = payload;
        hotDrainAttempts = 0;
        const coalesced = hotCoalescedNowPump;
        armHotWindow(); // 泵这条路口径一致：写出去了就从此刻重新开一个窗口
        traceOps(
          `hot push landed via deferred pump bytes=${payload.length} after=${Date.now() - writeStartedAt}ms attempts=${attempt} at=${Date.now()} coalesced=${coalesced}${hotAckFields(payload)}`,
        );
      },
      (error: unknown) => {
        const text = errorText(error);
        const triage = triageWriteFailure(error, 'push');
        // 泵自己拿到结构性拒绝 ⇒ **当前泵的上下文是事务内**（2026-10-22 现场：HMR
        // partialReload 在配置事务里重跑 apply，泵捕获了 store=true）。标记毒化，
        // 等下一个可证明在事务外的回调重建它（见 `rearmDeferredPump`）。
        if (triage.cls === 'structural-refusal') deferredPumpPoisoned = true;
        // 槽里已有更新载荷 ⇒ 这份已被取代：不再放回（旧字节不许盖新状态），也不消耗
        // 新载荷的补写预算（`pushToClient` 入队时已把预算清零）。
        if (pendingHotPayload !== null) {
          traceFault(
            `deferred-hot-${triage.suffix}-superseded`,
            `deferred hot push superseded while in flight (older snapshot dropped; newer one owns the slot): ${text}`,
            20,
          );
          return;
        }
        pendingHotPayload = payload;
        pendingHotFingerprint = fingerprint;
        hotDrainAttempts = attempt;
        // 被拒 ⇒ **解除窗口**（`hotWindowOpenedAt = null`）：留在槽里的这份快照该由 #47 的
        // 有界重试立刻补写，而不是再被合并窗口扣一个窗口。窗口省的是「无谓的重写」，
        // 不该变成「把没写成功的东西多扣一会儿」。
        if (attempt >= HOT_DRAIN_MAX_ATTEMPTS) {
          // 到点丢弃：同一份快照再试也只是同一类失败。放开指纹，让下一次状态推送
          // 重新判脏、重建一份**当前**快照。
          pendingHotPayload = null;
          pendingHotFingerprint = null;
          lastHotFingerprint = null;
          hotDrainAttempts = 0;
          traceFault(
            'hot-drain-exhausted',
            `deferred hot push dropped reason=attempts-exhausted attempts=${attempt} bytes=${payload.length}: ${text}`,
            20,
          );
          return;
        }
        traceFault(
          `deferred-hot-${triage.suffix}`,
          `deferred hot push refused (${triage.label}; attempts=${attempt}/${HOT_DRAIN_MAX_ATTEMPTS}): ${text}`,
          20,
        );
      },
    );
    deferredWriteInFlight = tracked;
    void tracked.finally(() => {
      deferredWriteInFlight = null;
      retryFlushAfterWrite();
    });
  }

  /**
   * 补写又被拒：按**失败类别**分别处置（放回原槽计数一次，或放弃）。
   *
   * 留痕必须与**首次被拒**不同名（`deferred-*` 而不是 `push-nested`），否则「事务外的
   * pump 也写不进」这个和根因等价的结论会被同类计数器按首次拒绝的签名一起吞掉。kind
   * 按类别分（`deferred-push-nested` / `deferred-push-lock-timeout` /
   * `deferred-push-failed`），这样「哪类失败吃掉了几次补写」可统计。
   *
   * **两类失败的性质不同，处置也不同**（复核评论 #36 `issuecomment-37810` 实测）：
   *  - 结构性拒绝（nested）是**同步零副作用**的拒绝（内核直接 `Promise.reject`，不进锁
   *    也不进 reconcile，23~31ms 即拒）：同一个上下文里再试多少次都是同一个错，8 次
   *    预算纯属浪费日志 ⇒ **至多再试一次**就放弃并留痕。
   *  - 写锁等待超时是**有希望下一轮就成**的瞬时争用 ⇒ 保留既有重试预算（8 次 / 8s）。
   *  - 未识别的失败：那一项**已经在队列里**了，丢掉＝载荷永久消失，所以仍放回（预算
   *    有上限），但 kind 与前两者分开（`deferred-*-failed`），不伪装成已知类别。
   */
  function retryDeferred(item: DeferredItem, error: unknown): void {
    const text = errorText(error);
    const triage = triageWriteFailure(error, item.kind === 'push' ? 'push' : 'clearOps');
    // 泵自己拿到结构性拒绝 ⇒ 泵的上下文是事务内（见 `deferredPumpPoisoned` 与
    // `rearmDeferredPump`）。重试预算仍按类别走，但**恢复**必须等事务外回调，
    // 不能在这里重建（在这里建出来的定时器会捕获同一个 store=true）。
    if (triage.cls === 'structural-refusal') deferredPumpPoisoned = true;
    // 留痕里用通道名（`push` / `_ops clear`）而不是槽名，与成功那条的前缀一致，好 grep。
    const label = deferredLabel(item.kind);
    // 结构性拒绝：至多再试一次（第二次还 nested 就说明「上下文建错了」，重试没有信息量）。
    if (triage.cls === 'structural-refusal' && item.attempts >= 1) {
      traceFault(
        triage.deferredKind,
        `deferred ${label} write refused again inside a settings transaction (attempts=${item.attempts + 1} age=${Date.now() - item.enqueuedAt}ms, giving up: the same context refuses identically): ${text}`,
        10,
      );
      if (item.kind === 'push') releaseDeferredPushFingerprint(item);
      return;
    }
    const requeued = deferred.retry(item);
    if (requeued) {
      traceFault(
        triage.deferredKind,
        `deferred ${label} write refused again in the apply()-time pump (${triage.label}; attempts=${item.attempts + 1} age=${Date.now() - item.enqueuedAt}ms): ${text}`,
        10,
      );
      return;
    }
    // 在途期间同种槽已经被更新的入队占住：旧项确实被取代了，丢弃并放开指纹。
    // `superseded-on-retry` 是**正常**的合并（更新的载荷已在队列里），不是故障 ⇒ 心跳级。
    traceOps(`deferred ${label} dropped reason=superseded-on-retry age=${Date.now() - item.enqueuedAt}ms`);
    if (item.kind === 'push') releaseDeferredPushFingerprint(item);
  }

  /**
   * 组装某会话的**当前权威状态**并推给 client：历史环按需从日志物化（ringFor，
   * 无播种时机概念）、建议经语义校验（currentSuggestionFor）、热度取热表现照。
   * 启动对账、pull 应答、热度恢复补推三条路径共用这一份组装逻辑——它们此前
   * 各写各的，是冷启动竞态的根源。
   *
   * 建议字段的跨会话语义：本会话的建议按校验结果推（有效原样 / 陈旧清掉）；
   * 其他会话的有效建议原样保留——client 端按会话归属守卫隐藏，切回时仍在
   * 有效期，推 null 反而会把切回后的建议弄丢。
   * @param sessionId - 目标会话；null 表示无特定会话（仅刷新热度，历史不携带）。
   */
  const statePushOf = (sessionId: string | null): ClientPush => {
    // 「谁最近被物化过」：管理面板的热表回推（#179）要用它决定历史环取哪一个会话
    // （`_ops` 的热表操作不带会话 id）。放在这里是因为这是所有权威状态组装的唯一入口。
    if (sessionId !== null) lastActiveSession = sessionId;
    // 卸载之后不组装（Gitea #219）：这个函数**必然**摸服务（`ringFor` 与
    // `currentSuggestionFor` 各一处 `ctx.sessions.get`），而它在崩溃栈上是第二跳。
    // 返回一份「什么都没说」的载荷而不是抛：调用方拿到它之后会走 `pushToClient`，
    // 那道闸门会把这一笔丢掉（或者只用于卸载 flush 时作为已知安全的空快照）。
    if (disposed) {
      // 「这一格什么都没说」的载荷：`suggestion` 与 `history` 都是 null（客户端保留
      // 现值）、热度为空表（不携带）。只在卸载路径上产生，而那条路径上唯一的消费方是
      // disposer 里那一笔 `unload: true` 的 flush —— 那一笔要的只是「把**已经**挂起的
      // 热度载荷刷出去」，不读这里的任何字段（见 `flushPush` 的 `hotDue` 分支）。
      return {
        suggestion: null,
        suggestionSessionId: null,
        hot: null,
        total: hotness.size,
        history: null,
        historySessionId: null,
      };
    }
    const ring = sessionId === null ? undefined : ringFor(sessionId);
    // 建议字段：本会话按语义校验取用；不属于本会话但仍被追踪的那条原样带上
    // （client 按会话归属守卫隐藏，切回时立即可用）。
    const fields = suggestionFieldsFor(
      { suggestion: lastSuggestion, sessionId: lastSuggestionSession },
      sessionId,
      sessionId === null ? null : currentSuggestionFor(sessionId),
    );
    return {
      suggestion: fields.suggestion,
      suggestionSessionId: fields.sessionId,
      hot: hotness.snapshot(historySnapshotCap()),
      total: hotness.size,
      history: ring === undefined ? null : ring.slice(-HISTORY_PUSH_CAP),
      historySessionId: ring === undefined ? null : sessionId,
      // 粘性失败摘要（见 `auxFailure`）：同一句失败重复推送时签名不变 ⇒ 不重写 `_push`。
      ...(sessionId !== null && auxFailure.has(sessionId) ? { error: auxFailure.get(sessionId)! } : {}),
      // 忽略表（本单）。与 `hot` 同格：客户端算幽灵时必须读得到它。
      ignored: forget.snapshot(),
      // #227 续：当前会话的目录，给设置页那个「加入当前项目」按钮用。
      // 每次都现取（`ctx.sessions.get` 已有，不新增服务面）；会话不在店或没 cwd 时
      // 显式写 null —— 卡片据此隐掉按钮，而不是画一个点了没反应的。
      sessionCwd: sessionId === null
        ? null
        : (ctx.sessions.get(sessionId as SessionId)?.header.cwd ?? null),
      ...(sessionId !== null && completionCache.has(sessionId)
        ? { completion: completionCache.get(sessionId)!, completionSessionId: sessionId }
        : lastCompletion !== null
          ? { completion: lastCompletion.completion, completionSessionId: lastCompletion.sessionId }
          : {}),
      // 现算，不缓存（见 `ClientPush.regenPending` 的注释）。
      ...(regenPendingFor(sessionId) ? { regenPending: true } : {}),
      // 生成中指示：在途位同样现算（理由见 `ClientPush.completionPending`）；
      // 两个样式开关取自 boot 配置的裸值——volatile 引用在每次读取时都反映最新
      // 设置页取值，所以「改了开关 → 下一次任何推送就带上新值」。
      ...(completionPendingFor(sessionId) ? { completionPending: true } : {}),
      caretGlow: bootSettings.caretGlowEnabled === true,
      boxGlow: bootSettings.boxGlowEnabled !== false,
    };
  };

  /**
   * `_ops` 消费器（watch 触发与启动遗留补消费共用）：pull 走统一的状态组装应答，
   * 其余操作交热表层应用（幂等），最后 flush 并清空队列。捎带的 locale 更新到
   * 模块变量，供后续语言检测使用。
   *
   * **留痕归这里，不归 `parseHotnessOps`**：解析函数是纯函数（无 ctx，也要被 smoke
   * 直接驱动），它把丢弃原因当数据返回；本函数是两个调用点（启动补消费 +
   * `document-updated`）唯一的汇聚处，在这里打日志意味着「新增第三个调用点也自动
   * 带留痕」。通道选择见 `traceOps` 上方那段，**不要**改回 ctx.logger 单通道。
   * @param parsed - 已解析的操作批 + 可选 locale + 可选丢弃原因。
   * @param svc - settings 写面，用于消费后清空 `_ops`。
   * @param opts - `hotRefresh`：这一次消费要不要把改过的热表**推回客户端**
   *   （默认要；启动期的遗留补消费传 `false`，理由见下面那段的注释）。
   */
  const consumeOps = (
    parsed: ParsedOpsResult,
    svc: { update: (ns: unknown, patch: object) => Promise<void> },
    opts: { hotRefresh?: boolean } = {},
  ): void => {
    // **同步**抓一份本次消费的 `_ops` 载荷原文：清空被拒时要连它一起排队，补写前拿它
    // 与盘上现值比（见 `decideClearOpsDrain`）。不能等回调里再读 `lastOpsPayload`——
    // 那时它可能已经被下一次 `document-updated` 推进成新载荷了，拿新值比新值必然相等，
    // CAS 就退化成「无条件清空」，恰好丢掉这条约束要防的那种竞态。
    const consumedPayload = lastOpsPayload;
    // 捎带的 UI 语言：有则更新（last-wins），无则保持上次值。
    // #137：同时盖一个到达时刻 ⇒ 产出行能报出「这个 locale 在宿主里已经待了多久」，
    // 把「本次带到」与「上次写入的残留」分开（两者在只有值时完全同形）。
    if (parsed.locale !== undefined) { clientUiLocale = parsed.locale; clientUiLocaleAtMs = Date.now(); }
    // 整批丢弃必须可见（#17：客户端写了、宿主没动、日志一个字都没有）。
    // 空载荷不走这条：那是消费后的正常态，每次都打就成了噪声。
    const dropped = parsed.rejected;
    if (dropped !== undefined) {
      traceFault('ops-dropped', `_ops batch dropped (${dropped.kind}, ${dropped.bytes} bytes): ${dropped.summary}`, 20);
    }
    const ops = parsed.ops;
    if (ops.length === 0) return;
    // 一批一行 + 每个「会驱动外部动作」的 op 一行：
    //  - 管理面板一次可以提交几十条 delete/pin/add，逐条打会把 tee 日志刷爆，
    //    所以纯热表操作只进 kinds 直方图（消费结果由下面那行 applied 给出）；
    //  - pull / complete 各自会驱动推送或 LLM 调用，才是 #15/#16/#18 验收要追的
    //    那一次动作，逐条打（实际每批至多一条）。
    const kinds = new Map<string, number>();
    for (const op of ops) kinds.set(op.op, (kinds.get(op.op) ?? 0) + 1);
    // 「收到」行只为**异常批**存在（2026-10-22 降噪）：单 op 正常批的输入证据由逐 op 的
    // `ops consumed: …` 行覆盖，「每批固定两行」正是终端噪音的主体（pull 对账每轮吃两行）。
    // 保留条件：批内多 op（逐 op 行只列会驱动动作的那类，摘要行兜住全貌）、或整批被拒
    // （`ops-dropped` 另有一行，但 received 行给出字节数/形态，#17 的取证链要它）。
    if (ops.length > 1 || parsed.rejected !== undefined) {
      traceOps(
        `ops batch received: n=${ops.length} kinds=${
          [...kinds].map(([kind, count]) => (count > 1 ? `${kind}x${count}` : kind)).join(',')
        }${parsed.locale !== undefined ? ` locale=${parsed.locale}` : ''}`,
      );
    }
    for (const op of ops) {
      if (op.op === 'pull') {
        // 同一会话连续重复只留阶梯的头尾（`#1` 与 `pulls=5`），中间三条并掉：宿主侧对
        // 每条 pull 的动作逐字相同，而 live 日志 229/665 行的占比就压在这句话的复读上。
        // **应答一次都没少发**（下面照旧），少打的只是留痕；重复次数进报文 ⇒
        // 「客户端没确认对账」从刷屏变成一行带数字的证据。闸门本体见 `src/trace-gate.ts`。
        const pullStep = stepRepeatTrace(pullRepeatGate, op.sessionId, PULL_REPEAT_TRACE_EVERY);
        pullRepeatGate = pullStep.gate;
        if (pullStep.print) {
          traceOps(`ops consumed: pull session=${op.sessionId} (应答走 pushToClient)${
            repeatTraceSuffix('pulls', pullStep.seen, '客户端未确认对账')}`);
        }
        // **回读态补判**（#50）：启动那一刻会话可能还没进店（宿主的持久化懒恢复），
        // 判不了盘上残留建议的新旧；此刻 client 正在问这个会话，它一定在店了 ⇒
        // 现在判。判出可恢复就接回追踪态，于是**这次 pull 的应答自然带上它**——
        // 不需要额外推一次，也不会出现「空建议把盘上那条盖掉」。
        restorePersistedPushForSession(op.sessionId);
        // 无论历史环可不可得都应答：环缺失（会话尚未进店/已销毁）时 statePushOf
        // 会省略 history（client 保留现值），但热度与对账后的建议照常送达——
        // 静默丢弃会让 client 永远等不到这一轮对账。
        // **pull 让路**（task-16 判据 2）：切会话时「先旧后新」比滞后更难看，
        // 所以应答必须带**当前**热度，窗口未到期也立刻写。
        pushToClient(statePushOf(op.sessionId), { hotNow: true });
      } else if (op.op === 'locate') {
        // #227 续：设置页要「加入当前项目」时问这个会话的目录。
        // 为什么需要专门一条 op：`sessionCwd` 只在**有会话活动**时才随 `_push` 播报，
        // 而用户常常是「在别处、打开插件详情页」才配置这一项 —— 那时一次 pull 都没发生过，
        // 卡片拿不到 cwd，按钮就画不出来（真宿主实测：`hasAddBtn: false`）。
        //
        // 应答复用 `pushToClient`：不新增通道、不新增载荷格，只是把已有的 `statePushOf`
        // 再发一次 —— 它会带上 `sessionCwd`。会话不存在时它照样应答（`sessionCwd: null`），
        // 卡片据此隐按钮，而不是永远等一个不会来的值。
        traceOps(`ops consumed: locate session=${op.sessionId} (应答走 pushToClient)`);
        pushToClient(statePushOf(op.sessionId), { hotNow: true });
      } else if (op.op === 'regen') {
        // #127 换一条。**不带正文**：`_ops` 会落进 profile 文档，而「消费后清空」在事件
        // 回调里历史上几乎必然被 nested transaction 拒（`#L2768` 一带的现场记录）⇒
        // 把模型产出抄进这条长期留盘的通道，等于新增一类留在盘上的生成内容。
        // 宿主内存里本来就有本会话那条建议（`suggestionBySession`）⇒ 用摘要对齐即可。
        traceOps(`ops consumed: regen session=${op.sessionId} basisRev=${op.basisRev} shownHash=${op.shownHash}`);
        handleRegen(op.sessionId, op.basisRev, op.shownHash);
      } else if (op.op === 'complete') {
        // 草稿只打长度不打正文：留痕要能对上号，但不能把用户输入抄进 tee 日志。
        // `explicit=1` **只在手动那一发上追加**（#214 R4）：既有行的键序一字不动
        // （`sandbox.greps` 与 `scripts/dev-sandbox.ts` 靠 `ops consumed: complete` 抓行），
        // 新键一律行尾追加。这一行也是客户端那一行改动的**唯一落地读数**——
        // 没有它，「客户端发了 explicit」与「宿主读到了 explicit」在日志里同形。
        traceOps(`ops consumed: complete session=${op.sessionId} draftChars=${op.draft.length}`
          + (op.explicit === true ? ' explicit=1' : ''));
        // **首字符到达即让路**（#63 / task-19，pull 让路的推广）。
        //
        // 为什么是 `complete`：宿主**看不见按键**（会话事件面只有 session/event 那些，
        // 没有任何 draft/typing 通道），而 `complete` 是客户端在**合成过程中**发出来的
        // 信号（`inlineTriggerTimer` 到期 ⇒ 用户已经打了 ≥inlineMinChars 个字符并停顿）。
        // 这一刻把挂起的热度快照放出去，客户端后续按键读到的就是**当前**热表 ——
        // 这已经是宿主侧能拿到的最早时机，比它更早的信号只有「按键本身」，那在浏览器里。
        //
        // 为什么这不是白加一次写：`pushToClient` 是按格判重的，**没有待合并的热度变化时
        // 一个字节都不写**（实测见 `scripts/hot-yield-smoke.ts` 的断言 3）；只有真的攒着
        // 一份没落地的快照时才落地一次。窗口本身一字未动（`HOT_PUSH_WINDOW_MS` 仍是 1000）。
        //
        // ⚠️ 诚实边界：这次让路救的是**这一次合成里后续按键**与之后所有合成；
        // 「burst 内第一次合成的**首字符**」那 ≤1.5s 窗口，宿主侧无论如何都救不了
        // （没有比 `complete` 更早的信号）。要把那段也补上，只有客户端首字符时发一个
        // 信号给宿主 —— 那等于每轮连发多一次写，正是这个窗口省掉的东西，属于另一条取舍。
        // 判据取「调用**之前**槽里是否攒着快照」：落地是异步的（update 的 then 里才写
        // lastLandedHotPayload），事后去看那份字节会漏判。没有攒着 ⇒ pushToClient 按格判重
        // 一个字节都不写 ⇒ 不打这行（让路不产生额外写，这正是要断言的性质）。
        // 留痕的判据是「**这一次热度写本可以被窗口推迟、实际却没有**」：windowWasOpen =
        // 不让路就会判成 defer；lastFlushWroteHot = 实际确实带走了热度格。
        // 两者都不成立时（没东西可写、或窗口本来就到期了）不打字 ⇒ 「让路不产生额外写」
        // 仍然可证（scripts/hot-yield-smoke.ts 断言 3）。
        const windowWasOpen = hotWindowOpenedAt !== null
          && decideHotPush(Date.now(), hotWindowOpenedAt).action === 'defer';
        pushToClient(statePushOf(op.sessionId), { hotNow: true });
        if (windowWasOpen && lastFlushWroteHot) {
          hotInputYields += 1;
          traceOps(`hot push yielded on input session=${op.sessionId} draftChars=${op.draft.length} yields=${hotInputYields}`);
        }
        handleComplete(op.sessionId, op.draft, op.explicit === true);
      }
    }
    const changed = persistence.applyOps(ops);
    // applied 行的闸门（2026-10-22 live：71 行全部 `changed=0 tableSize=2000` 原样重复）。
    // 这行的信息量在「这批 op 改没改热表」——没改且表大小也没动时它是 batch received
    // 的复读，攒着计数每 20 批并一行；改了（或表大小变了）必打，#17 的「写了没动」
    // 诊断路径不受影响。
    hotAppliedSeen += 1;
    const tableSizeNow = hotness.size;
    if (changed > 0 || tableSizeNow !== lastTracedTableSize) {
      lastTracedTableSize = tableSizeNow;
      hotAppliedSeen = 0;
      traceOps(`hotness ops applied: batch=${ops.length} changed=${changed} tableSize=${tableSizeNow}`);
    } else if (hotAppliedSeen === 1 || hotAppliedSeen % 20 === 0) {
      traceOps(`hotness ops applied: batch=${ops.length} changed=0 tableSize=${tableSizeNow} [unchanged #${hotAppliedSeen}]`);
    }
    // 热表真的被改了 ⇒ **立刻把新快照推回客户端**（issue #179）。
    //
    // 缺这一步时，管理面板的删除/固定/新增/清空全部「点了没反应」：卡片只按
    // `_hot` 推送渲染（`settings-card.tsx` 的 `HotnessSection` 读 `hotRaw`），而本函数
    // 历史上只对 `pull`/`complete` 应答，热表改完就 `flush` 收工。于是宿主内存里删掉
    // 了、盘上也删掉了，**界面还是旧的那一份**；再点同一行的删除更无效——表里已经
    // 没有这条文本，`deleteEntry` 是 no-op（`changed=0`）。
    //
    // 为什么只在 `changed > 0` 时推：没改动就没有新信息，推一次只是白顶一格 revision
    // （而每格 revision 都是整档 profile 重写）。`changed=0` 的批（重复删除、点固定
    // 却没换状态）保持静默，与既有的「按内容判重」口径一致。
    //
    // 会话取 `lastActiveSession`（不是 `lastSuggestionSession`）：热表操作不带会话 id，
    // 而历史环按会话物化 —— 拿「最近产出建议的会话」会在建议为空时**省略** `history`
    // （`null`），于是同一份热表在盘上写出两个不同字节的载荷（带环 / 不带环），
    // 下一条 `complete` 的回推又判成「内容变了」而多写一格。`lastActiveSession` 是
    // `statePushOf` 真正被调过的那个会话，与「客户端此刻在看哪个会话」同义。
    // 没有（客户端从未推过任何会话）时退回追踪的建议会话，再退回 null（只推热表）。
    if (changed > 0 && opts.hotRefresh !== false) {
      pushToClient(statePushOf(lastActiveSession ?? lastSuggestionSession), { hotNow: true });
    }
    void persistence.flush();
    // 消费完成：清空操作队列（下一次 watch 触发时 ops 为空，直接跳过）。
    //
    // ⚠️ **这次清空历史上几乎必然失败，而且失败是被静默吞掉的**（373 次里 372 次
    // `HMR transactions cannot be nested`）。机制：`SettingsForms.write()`（:501）在
    // `configEditor.edit()`（:508）的回调**内**调 `this.describe()`（:509），而
    // `describe()` 就地 `emit("settings/document-updated")`（同文件 :435）→ 本回调跑在
    // `@deepseek-ai/dsh-hmr` 的 `executing.run(true, ...)` 里 →
    // 这里的 `update` 再进 `runExclusive`，被 nested 判据
    // `if (this.executing.getStore()) return Promise.reject(new Error("HMR transactions cannot be nested"))`
    // 直接拒绝（`dsh-hmr` **0.2.0-rc.2** 是 :280，**0.2.1-rc.2** 是 :749 —— 行号按代次
    // 漂移，引用必须带代次锚点；`dsh-settings` 与 `dsh-config-editor` 的
    // `lib/index.js` 在两代之间逐字节相同 ⇒ 上面那三个行号两代都准）。
    // **排到下一个 tick 也逃不掉**：`executing` 是 AsyncLocalStorage，
    // 上下文沿 await/microtask/timer 继续传播（本机实测：事务内建的 setTimeout
    // 回调里 `getStore()` 仍是 true；只有事务外建立的上下文才是 undefined）。
    // 现在三层一起做：**结构性拒绝与可重试的竞争失败都排进事务外 pump 的槽**
    // （`deferred-writes.ts`），补写前按盘上现值做一次 CAS；未识别的失败仍一次一打、
    // 不排队（它们不是结构性的，载荷留在盘上等下一次 `document-updated` 就够了）。
    //
    // 这笔清空与即时写、补写共用同一把 profile 锁 ⇒ 记在途（互斥，见
    // `anyWriteInFlight`）：它在途时，补写泵不抢锁、即时写也排队等它落地。
    const clearWrite = svc.update(SUGGEST_GHOST_NAMESPACE, { _ops: EMPTY_PUSH });
    const clearTracked = clearWrite.then(
      () => {
        liveSettings.noteWrite();
        // 同 deferred 那条：即时清空成功也是常态，节流（首次必打 + 每 20 次）。
        traceFault('ops-clear-landed', '_ops cleared after consume', 20);
      },
      (error: unknown) => {
        const text = errorText(error);
        // **三态分诊**（判据见 `src/deferred-writes.ts` 的 `triageWriteFailure`）：
        // 结构性拒绝与可重试的竞争失败都**进补写队列**（重试），未识别的失败保持丢弃
        // 但留痕要说清是「未知」。两类可重试的用**不同的 kind**，好统计。
        const triage = triageWriteFailure(error, 'clearOps');
        if (triage.disposition === 'queue') {
          // **主路径：排队**，由事务外 pump 补做清空（理由与 `flushPush` 的排队分支
          // 同源，见 `deferred-writes.ts` 顶部）。排进去的是**本次已消费的载荷原文**，
          // 补写前拿它与盘上现值比一次，不相等就放弃（见 `decideClearOpsDrain`）。
          // 载荷留在盘上等补清空的代价是「进程重启后可能重放一次」（index 启动对账那段
          // 已记），而在盘上有新载荷时无条件清空会把 client 刚写、还没消费的 op 直接吃掉。
          deferred.enqueueClearOps(consumedPayload, Date.now());
          // 已排队等 apply() 期补写 ⇒ 中间态，不是故障（与 push-nested 同判据）。
          traceFault(triage.kind, `_ops clear refused (${triage.label}) (queued for the apply()-time pump; payload stays on disk until then; re-consume is blocked only by the in-process payload guard): ${text}`, 50, 'debug');
          return;
        }
        traceFault(triage.kind, `_ops clear failed (${triage.label}; payload stays on disk and will be re-read on next update): ${text}`);
      },
    );
    opsClearInFlight = clearTracked;
    void clearTracked.finally(() => {
      opsClearInFlight = null;
      retryFlushAfterWrite();
    });
  };

  /**
   * 有重出在途的会话集合（#127）。
   *
   * 这是 `regenPending` 的**唯一来源**，而且必须在组装载荷时**现算**——`_push` 是
   * **省略式拼装**（`buildPushPayload` 用条件展开）：不带某个键时那个键就**不出现**，
   * 于是「写一次 pending=true，再等它自己消失」这个形状是错的：任何一次无关推送
   * （切会话的 `pull` 应答是最常见的一个）都会把它整条抹掉，用户的在途态在幽灵还挂着
   * 的时候就没了。#136 在同一格上对 `error` 键实测到同一机制。
   * ⇒ 每次装载现算：在途 ⇒ 写 `true`；不在途 ⇒ **不写这一键**（零额外字节）。
   *
   * 有界：条目数 ≤ 会话数，且三处收尾（落地 / 失败 / 被新回合中止）与卸载路径都会摘掉。
   * 真正的硬保证是 `SessionState.regen` 那条在途记录——新回合一定会 abort 它，
   * abort 的续体一定走到 `delete`，所以这里不可能攒下永久在途的会话。
   */
  const regenInFlight = new Set<string>();

  /** 该会话此刻有没有重出在途（载荷派生用；判据不读它，判据读 `SessionState.regen`）。 */
  const regenPendingFor = (sessionId: string | null): boolean =>
    sessionId !== null && regenInFlight.has(sessionId);

  /**
   * 该会话此刻有没有**续写在途**（生成中指示的判据）。
   *
   * 权威源就是 `completionPending` 这个 Map：它 set 在发起处、delete 在收口处
   * （`startBoundedCompletion` 的 settle，四种出口都走它），所以「槽里有活 controller」
   * 恰等于「这次续写还没落地」。不另建一个布尔变量：两处状态迟早会分叉，而分叉的
   * 表现正好就是「光一直亮着」或「生成中却黑着」这种最难查的形态。
   *
   * 判据取 `sessionId` 而不是"任意会话在途"：`_push` 是单槽，把 A 会话的在途算到
   * B 会话的载荷上，会让用户切过去看到一个不属于自己的"正在生成"。
   */
  const completionPendingFor = (sessionId: string | null): boolean =>
    sessionId !== null && completionPending.has(sessionId);

  /** 收尾一次重出：摘在途、清 `SessionState.regen`，并把此刻的状态推出去（pending 落到 false）。 */
  const settleRegen = (state: SessionState, sessionId: string): void => {
    state.regen = undefined;
    regenInFlight.delete(sessionId);
    pushToClient(statePushOf(sessionId));
  };

  /**
   * 重出入口（#127）。**不走 `handleTurnEnd`**：那条路上的同回合幂等锁
   * （`state.lastSuggestedTurn === turn` 与 `pending.turn === turn` 两道 return）会把
   * 同回合的第二次生成挡死、**而且一行留痕都不打**——那正是本工单要消灭的形状。
   *
   * 这里也**不写** `state.lastSuggestedTurn`：那个字段表达的是「这个回合是否已经生成过
   * 建议」，regen 推它会反过来把下一次 `handleTurnEnd`（同一个 turn）挡掉。
   *
   * 全路径**没有一条静默 return**：四个拒绝理由、三种对齐失败、模型空产出、真实失败，
   * 每个分支都有一行留痕（分级见 `src/regen.ts` 模块头）。
   *
   * @param sessionId - 客户端所在会话。
   * @param basisRev - 客户端此刻看到的 `_push.rev`。**只用于归因**：宿主重启后两侧计数器
   *   不可比，拿它当判据就成了「因一次重启而拒绝服务」。打在同一行留痕里，两侧并排可读。
   * @param shownHash - 用户眼前那条正文的 32 位摘要，与宿主内存里那条对齐用（`hashText32`，
   *   两侧同源，见 `src/text-match.ts`）。
   */
  const handleRegen = (sessionId: string, basisRev: number, shownHash: number): void => {
    // 同 `handleComplete`：入口第一行的 `ctx.sessions.get` 就是崩溃面（Gitea #219）。
    if (disposed) {
      traceOps('regen dropped after unload (fiber disposed)');
      return;
    }
    const session = ctx.sessions.get(sessionId as SessionId);
    if (session === undefined) {
      // 会话不在内存 ⇒ 转录都取不到，连「盲重出」都没有输入可喂。故障级。
      traceFault('regen-no-basis', regenNoBasisTrace({
        sessionId,
        turn: 0,
        reason: 'no-suggestion',
        shownChars: 0,
      }) + ' blocked=1 reason=session-absent', 10);
      return;
    }
    let state = states.get(session);
    if (state === undefined) {
      state = {
        lastSuggestedTurn: lastSuggestedTurnInLog(session),
        pending: undefined,
        lastLanguage: undefined,
        regen: undefined,
      };
      states.set(session, state);
      tracked.add(state);
    }
    const cfg = effective();
    const turn = lastCompletedTurnInLog(session);
    const record = regenTable.get(sessionId);
    /**
     * #227：换一条同样是一次模型调用，所以同一个会话要过同一道闸。
     *
     * 判在 `decideRegen` **之前**：先判"有没有人看"再判"配额还剩没剩"。顺序反过来，
     * 一个被排除的会话会连着打 `regen-refused reason=quota`，用户照着去等配额，
     * 等回来发现仍然没东西——归因错到另一件事上。
     */
    const audience = audienceVerdictOf(session);
    if (audience.action === 'skip') {
      traceOps(`regen skipped: audience absent session=${sessionId} turn=${turn}${audienceTraceFields(audience)}`);
      return;
    }
    // 在途互斥：重出与回合建议**共用这一次性预算**——同回合叠两条在途会在同一个帧桶里
    // 各拿一个连续帧号、结果互相覆盖，而两边都「有效」，先落地那条的 token 白花。
    const decision = decideRegen({
      enabled: cfg.regenEnabled !== false,
      record,
      turn,
      now: Date.now(),
      inflight: state.regen !== undefined || state.pending !== undefined,
    });
    if (!decision.allow) {
      // 常态（配额就是会耗尽）⇒ debug 级、默认静音，但**一定有这一行**。
      // `decision.reason` 的联合含 `'ok'`（同一次调用既表达放行也表达拒绝），
      // 而这一支已经由 `allow === false` 排除 ⇒ 收窄成 `RegenRefuseReason`。
      traceOps(regenRefusedTrace({
        sessionId,
        turn,
        reason: decision.reason as RegenRefuseReason,
        waitMs: decision.waitMs,
        record,
      }));
      return;
    }
    // ── 对齐「用户眼前那条」与「宿主内存里那条」──────────────────────────────
    // 对不上**不报错、不静默**：走无负向约束的盲重出，并留一行故障级 `regen-no-basis`
    // （工单 §1 点名要有这一支，否则实现人会拿「拿不到就 return」交差）。
    const tracked0 = suggestionBySession.get(sessionId)
      ?? (lastSuggestionSession === sessionId ? lastSuggestion : null);
    let basis: 'aligned' | 'blind' = 'blind';
    let rejectedNow: readonly string[] = record?.rejected ?? [];
    if (tracked0 === null) {
      traceFault('regen-no-basis', regenNoBasisTrace({
        sessionId, turn, reason: 'no-suggestion', shownChars: 0,
      }), 10);
    } else if (!suggestionIsCurrent(tracked0, session)) {
      traceFault('regen-no-basis', regenNoBasisTrace({
        sessionId, turn, reason: 'stale-turn', shownChars: tracked0.text.length,
      }), 10);
    } else if (hashText32(tracked0.text) !== (shownHash >>> 0)) {
      traceFault('regen-no-basis', regenNoBasisTrace({
        sessionId, turn, reason: 'hash-mismatch', shownChars: tracked0.text.length,
      }), 10);
    } else {
      basis = 'aligned';
      // 只有对齐时才把这条登记成「用户拒掉了它」——按下 regen 就是显式拒绝。
      rejectedNow = noteRejected(
        record ?? emptyRegenRecord(turn),
        tracked0.text,
        isSameText,
      ).rejected;
    }
    // ── 帧号：同桶递增 ───────────────────────────────────────────────────────
    // 桶是 `(会话, turn)`（客户端台账的分桶键，`accept-guard.ts` 的 `frameBucketKey`）。
    // 首帧由 `generate.ts` 写死 1；重出取「同 turn 那条已有建议的 frame + 1」。
    // **不新建帧号表**：`suggestionBySession` 里那条就是这个桶的最新一帧，
    // 换 turn 自然回 1（桶键含 turn），重启后也不会倒退（持久化回读保留 frame）。
    const frameBase = tracked0 !== undefined && tracked0 !== null && tracked0.turn === turn
      ? (tracked0.frame ?? 1)
      : 0;
    const frame = frameBase + 1;
    const avoidBlock = basis === 'aligned' ? buildAvoidBlock(rejectedNow, isSameText) : '';
    const controller = new AbortController();
    state.regen = { turn, controller };
    regenInFlight.add(sessionId);
    regenTableSet(sessionId, { ...beginRegen(record, turn, Date.now()), rejected: rejectedNow });
    // **pending 必须在生成之前落一次写**：同路由实测中位 4.9s，这一次写不出去，
    // 用户看到的就是「按键失效」。载荷仍是本会话当前状态（建议没变），只多了派生的 pending。
    pushToClient(statePushOf(sessionId));
    const startedAt = Date.now();
    traceOps(regenStartedTrace({
      sessionId, turn, frame, basis, avoid: basis === 'aligned' ? rejectedNow.length : 0,
      basisRev, hostRev: pushRev,
    }));
    void Promise.resolve()
      .then(() => generateSuggestion(
        ctx, cfg, session, turn, controller.signal,
        clientUiLocale, cfg.languageMode, cfg.uiLocaleWeight, state?.lastLanguage,
        // 重出**不接增量通道**（#108 默认关且有未决的 #111）：一次重出仍是一帧终态。
        undefined,
        avoidBlock === '' ? undefined : avoidBlock,
      ))
      .then(
        (result) => {
          if (state?.regen?.controller !== controller) return; // 已被新回合中止，续体不该盖掉新状态
          if (result.suggestion === undefined) {
            // 模型一个字没给 / 被过滤链丢掉：幽灵**保持原样**（这里不作废那条，
            // 作废会让用户「按了一下反而丢了原来那条」，比不换更坏）。
            settleRegen(state, sessionId);
            traceOps(`regen dropped session=${sessionId} turn=${turn} outcome=${result.metrics.outcome}`
              + ` ghostUnchanged=1 in ${Date.now() - startedAt}ms`);
            return;
          }
          const landed = result.suggestion;
          // ── 判同**先于**写载体（工单 §4 的第 1 条，也是最容易踩空的一条）───────
          // `pushToClient` 两格指纹都没变时一次写都不发，而 `rev` 与 `baseSeq` 都**不进**
          // 指纹（`pushSigOf` 的建议段只有 `turn:text:truncated:acceptKey`）⇒ 逐字相同的
          // 重出是**零外部效果**。所以必须在写之前判、并留一行 `regen-duplicate`，
          // 否则「按了没反应」与「没按」在日志里同一个形状。
          const dupOf = landed.turn === turn
            && rejectedNow.some((text) => isSameText(text, landed.text));
          if (dupOf) {
            // 判同**不扣配额**（模型复读时用户按两下就耗尽配额，剩下的一路都堵死）；
            // 但**退额度不退冷却起点**，见 `refundRegen` 的注释。
            const refunded = refundRegen(regenTable.get(sessionId) ?? beginRegen(record, turn, startedAt));
            regenTableSet(sessionId, refunded);
            settleRegen(state, sessionId);
            traceOps(regenDuplicateTrace({
              sessionId,
              turn,
              chars: landed.text.length,
              compared: rejectedNow.length,
              basis,
            }));
            return;
          }
          const suggestion: SuggestGhostSuggested = { ...landed, frame, final: true };
          state.lastLanguage = result.language;
          trackSuggestion(sessionId, suggestion);
          regenTableSet(sessionId, {
            ...(regenTable.get(sessionId) ?? beginRegen(record, turn, startedAt)),
            rejected: rejectedNow,
          });
          settleRegen(state, sessionId); // 这一次写带上**新建议**（pending 派生成 false ⇒ 键消失）
          traceOps(regenLandedTrace({
            sessionId,
            turn,
            frame,
            chars: suggestion.text.length,
            avoided: basis === 'aligned' ? rejectedNow.length : 0,
            elapsedMs: Date.now() - startedAt,
          }));
        },
        (error: unknown) => {
          if (state?.regen?.controller === controller) settleRegen(state, sessionId);
          const aborted = controller.signal.aborted;
          const message = error instanceof Error ? error.message : String(error);
          if (aborted) {
            // 被新回合中止：常态（用户已经说下一句了），debug 级。
            traceOps(regenAbortedTrace({ sessionId, staleTurn: turn, newTurn: turn }));
            return;
          }
          // 真实失败：用户在等这一次 ⇒ 故障级，默认放行。
          traceFault('regen-failed', regenFailedTrace({
            sessionId, turn, elapsedMs: Date.now() - startedAt, error: message.slice(0, 200),
          }), 5);
        },
      );
  };


  const handleTurnEnd = (session: Session, turn: number): void => {
    // 卸载之后不再触发回合建议（Gitea #219）。这里的会话是事件参数、不经过
    // `ctx.sessions`，但它下游会走 `generateSuggestion`（`ctx.llm`）与
    // `statePushOf`/`flushPush`；闸门在那些入口都有，这里再加一条是为了让
    // 「卸载后整条回合链不启动」成为**入口级**事实，而不是依赖每一跳都记得判。
    if (disposed) return;
    // 回合边界是热表持久化的天然写点：本回合累计的 user/message 频次合并落盘
    // （fail-soft，未就绪/无脏标记时空转；卸载另有 close 兜底）。
    void persistence.flush();
    let state = states.get(session);
    if (state === undefined) {
      state = {
        lastSuggestedTurn: lastSuggestedTurnInLog(session),
        pending: undefined,
        lastLanguage: undefined,
        regen: undefined,
      };
      states.set(session, state);
      tracked.add(state);
    }
    if (state.lastSuggestedTurn === turn) return;
    // #127：**新回合中止在途重出**（单向）。语义与下面 `pending.controller.abort()`
    // 同款——用户已经说下一句了，上一条「换一条」的预测过期了，晚到的那一帧只会把
    // 新回合的建议盖掉。不写 `state.lastSuggestedTurn`，也不动这一句本身：
    // 那道同回合幂等锁是 #21/#20 那类「风暴里重复生成」的护甲，regen 绕开它、不拆它。
    if (state.regen !== undefined) {
      state.regen.controller.abort();
      state.regen = undefined;
      traceOps(`regen aborted on new turn session=${session.id} turn=${turn}`);
    }
    const pending = state.pending;
    if (pending !== undefined) {
      if (pending.turn === turn) return;
      pending.controller.abort();
    }
    // 本回合的生效配置：只读一次，保证「是否关 LLM」与「热度 top-K」出自同一
    // 快照（两次读之间若有 document-updated，会拿到跨新旧的值对）。
    const turnCfg = effective();
    // LLM 建议被用户关闭：跳过模型调用（省 token），但热度照常推进并推送，
    // 历史前缀补全不受影响；同时把残留建议清空，避免幽灵残留。
    if (turnCfg.llmEnabled === false) {
      state.pending = undefined;
      state.lastSuggestedTurn = turn;
      trackSuggestion(session.id, null); // 关闭 LLM：本会话建议作废（其他会话不受影响）
      const hot = hotness.snapshot(turnCfg.historyMaxEntries);
      pushToClient({
        suggestion: null,
        suggestionSessionId: null,
        hot,
        total: hotness.size,
        history: (ringFor(session.id) ?? []).slice(-HISTORY_PUSH_CAP),
        historySessionId: session.id,
      });
      return;
    }
    /**
     * #227：**这个会话有没有人在看**。判在发起生成**之前**——放到生成之后再判等于
     * 「先花钱再丢掉」，本单要治的正是这笔钱。
     *
     * ## 为什么排在 `llmEnabled` **之后**
     * 全局关掉 LLM 是用户的总开关，它一旦成立，本插件对任何会话都不该再发一次推送。
     * 反过来排（先判目录）的后果是：一个既被排除、又全局关掉的环境里，每个回合仍然
     * 走一遍 `trackSuggestion` + `pushToClient`——省了 token 却留下了没人要的写入，
     * 而这条写入正是 #36 拆两格时想避免的那种「无变化也推」。
     *
     * ## 与上面那一支共用同一套残留处置
     * 清掉本会话建议 + 推一份不带建议的状态。两处的**归因**不同（`llmEnabled` 是
     * 用户把整个功能关了，这里是「这个会话不该生成」），所以各留一行——不留痕的话，
     * 「这个项目为什么不出建议」又回到只能靠猜（#139/#174 花了两轮才治好的病）。
     */
    const audience = audienceVerdictOf(session);
    if (audience.action === 'skip') {
      state.pending = undefined;
      state.lastSuggestedTurn = turn;
      trackSuggestion(session.id, null);
      const hot = hotness.snapshot(turnCfg.historyMaxEntries);
      pushToClient({
        suggestion: null,
        suggestionSessionId: null,
        hot,
        total: hotness.size,
        history: (ringFor(session.id) ?? []).slice(-HISTORY_PUSH_CAP),
        historySessionId: session.id,
      });
      // `debug` 级：被排除的目录每回合都会命中这一支，属**用户自己配的常态**
      // （与 `completion-skip` 的 draft-too-short 同一口径）。但不能不给——没有这一行，
      // 上面那句「为什么没建议」就只能靠猜。
      traceOps(`suggestion skipped: audience absent session=${session.id} turn=${turn}${audienceTraceFields(audience)}`);
      return;
    }
    const controller = new AbortController();
    state.pending = { turn, controller };
    /**
     * 本次建议生成的起点。#39 之前这条路径**一个字都不打**：耗时留痕只有续写有
     * （`completion generated` / `completion dropped`），于是「建议怎么这么慢」
     * 与「这轮为什么没建议」在 tee 日志里都是零证据，只能靠猜。
     */
    const genStartedAt = Date.now();
    /**
     * 本轮建议生成**用掉的**界面语言快照（#137，与续写那条同一口径）。留痕必须在收口时
     * 报「当时用的值」，而 `clientUiLocale` 是进程级单值：收口 `.then` 里读它可能已被
     * 下一次 `_ops` 写入推进。这里取在 `genStartedAt` 同一同步 tick —— 生成体在紧随其后的
     * **微任务**里读同一个变量，微任务先于任何后续宏任务排空 ⇒ 期间不可能插入新的 `_ops`
     * 写入，两个值必然相同（因此不必改动生成调用那几行——那是 impl-127 的活跃区）。
     */
    const genUiLocale: string | undefined = clientUiLocale;
    const genUiLocaleAgeMs: number | undefined = genUiLocale === undefined
      ? undefined
      : Date.now() - clientUiLocaleAtMs;
    /**
     * 本次生成是否走流式。**三个条件缺一不可**：开关开、通道挂上了、该会话此刻确实有
     * 活订阅。任一不满足 ⇒ 下面传给 `generateSuggestion` 的 delta 回调是 `undefined`
     * ⇒ 生成路径与开关关时逐字一致（回归判据「开关关 = 现状一字不变」就靠这一处）。
     */
    // 闸门只看"配置开 + 通道挂上"。**不看此刻有没有订阅**：客户端的开流一定晚于
    // 宿主这一行（回合结束事件要先过一趟网络才变成客户端的 running 边沿），
    // 拿"此刻没人听"当放弃条件会让整条路径永不生效 —— 实测 7 轮全 0 提前量。
    const streaming = effective().streamingDelivery === true && streamChannelReady;
    if (streaming) streamHub.beginTurn(session.id, turn);
    void Promise.resolve()
      .then(() => {
        const cfg = effective();
        return generateSuggestion(
          ctx, cfg, session, turn, controller.signal,
          clientUiLocale, cfg.languageMode, cfg.uiLocaleWeight,
          state.lastLanguage,
          streaming
            ? (raw) => {
              // 没人听着就一个字节都不多做（净化有成本）；但**晚到宽限期内要算**，
              // 否则客户端接上时无东西可补发 —— 见 src/stream.ts 的 shouldCompute。
              if (!streamHub.shouldCompute(session.id)) return;
              // 帧带的是**净化前缀**（`prefixSafeClean` 保证是终态结果的前缀），
              // 不是原始增量：中途显示的内容允许被终帧丢弃，但不允许是终态里
              // 永远不会出现的形状（半截转义、未闭合围栏的尾行等）。
              const prefix = prefixSafeClean(raw, '', cfg.maxSuggestionChars ?? Infinity);
              if (prefix.length > 0) streamHub.publish(session.id, prefix);
            }
            : undefined,
        );
      })
      .then(
        (result) => {
          if (state?.pending?.controller !== controller) return;
          state.pending = undefined;
          state.lastSuggestedTurn = turn;
          state.lastLanguage = result.language;
          // 经 settings 实时推给 client（不写日志）。热度快照始终附带：
          // 其频次参与历史补全打分（新近度为主、频次为辅）；「跨会话搜索」
          // 开关仅在 client 端决定是否把这些文本并作候选。历史环随推：client
          // 端补全的文本源（0.1.2 会话快照已不对插件暴露对话 nodes）。
          const hot = hotness.snapshot(historySnapshotCap());
          trackSuggestion(session.id, result.suggestion ?? null);
          // 这一次辅助调用成功了 ⇒ 解除粘性摘要（客户端据此复位一次性指示）。
          auxFailure.delete(session.id);
          pushToClient({
            suggestion: result.suggestion ?? null,
            suggestionSessionId: session.id,
            hot,
            total: hotness.size,
            history: (ringFor(session.id) ?? []).slice(-HISTORY_PUSH_CAP),
            historySessionId: session.id,
          });
          // 耗时留痕，与续写那两行同构：前缀自成一条（`suggestion generated` /
          // `suggestion dropped`），正文只打字符数，档位与增量在行尾。
          // 走 `traceOps` 而不是 `ctx.logger`——通道选择的依据见 `traceOps` 上方那段。
          const stream = formatStreamMetrics(result.metrics);
          /**
           * 流式闸门的**四个因子逐个报**。#97 那条纪律在这里的形状：没有这一行，
           * "为什么没走流式"在日志里完全不可判（本轮实测：客户端明明开了流、profile
           * 明明写了 true，宿主侧却一条收口痕都没有 —— 四个因子只能靠猜）。
           *
           * @returns `streaming=0/1 ready=0/1 on=0/1 subs=N` 形式的后缀。
           */
          const streamGate = () => ` streaming=${streaming ? 1 : 0} ready=${streamChannelReady ? 1 : 0}`
            + ` on=${effective().streamingDelivery ? 1 : 0} subs=${streamHub.channelCount}`;
          if (result.suggestion === undefined) {
            // #137：与续写那两行同口径——四条产出行（generated/dropped × 建议/续写）都带键。
            traceOps(`suggestion dropped (empty or filtered) session=${session.id} turn=${turn} in ${Date.now() - genStartedAt}ms ${stream}${streamGate()} at=${Date.now()}${languageTraceKeys({ language: result.language, uiLocale: genUiLocale, uiLocaleAgeMs: genUiLocaleAgeMs })} prompt=${result.promptSource}`);
          } else {
            // #137：行尾追加语言判定的入参与结论（与续写那条同键同名，既有键序未动）。
            // #182：再行尾追加 `prompt=`，回答「这一轮用的是内置还是自定义提示词」——
            // 判据来自生成侧的返回值而不是这里再读一次配置，理由见 generate.ts 的同名字段。
            traceOps(`suggestion generated session=${session.id} turn=${turn} chars=${result.suggestion.text.length} frame=${String(result.suggestion.frame ?? 1)} in ${Date.now() - genStartedAt}ms ${stream}${streamGate()} at=${Date.now()}${languageTraceKeys({ language: result.language, uiLocale: genUiLocale, uiLocaleAgeMs: genUiLocaleAgeMs })} prompt=${result.promptSource}`);
          }
          // 流式收口：**终帧之后上面那次 `_push` 照旧发生**（权威态不因开流而省掉）。
          // 空建议/被过滤时只关订阅、不发空终帧 ⇒ 客户端等 `_push` 的 null 去清幽灵。
          if (streaming) {
            const closed = result.suggestion === undefined
              ? streamHub.cancelTurn(session.id)
              : streamHub.publishFinal(session.id, result.suggestion.text);
            traceOps(`stream turn closed session=${session.id} turn=${turn} subs=${closed} dropped=${streamHub.droppedFrames} at=${Date.now()}`);
          }
        },
        (error: unknown) => {
          if (state?.pending?.controller === controller) state.pending = undefined;
          if (controller.signal.aborted) return; // 被新回合取代，失败符合预期
          const message = error instanceof Error ? error.message : String(error);
          ctx.logger.warn(`dsh-suggest-ghost: suggestion generation failed: ${message}`);
          // 同一条事实再走一遍**运行期可见**的通道：`ctx.logger` 在健康进程里不落地
          // （唯一的 exporter 只收 warn/error，且 startupLogs 只在启动失败时写盘，
          // 见 `traceOps` 上方那段）。Gitea #214 A：这一行是**故障**，按 `src/trace.ts` 文件头
          // 的分级口径必须走 warn（= 永远打印）。此前它走 `traceOps` = `traceAt('debug')`，而默认
          // 门槛是 `warn`（`src/trace.ts:61/101`）⇒「失败也留一行」只是一句默认没人看得见的自述。
          // 不用 `traceFault`：上一行已把同一条事实写进 `ctx.logger`，叠上去只会让崩溃转储里
          // 同一件事出现两遍。
          traceAt('warn', `suggestion failed session=${session.id} turn=${turn} in ${Date.now() - genStartedAt}ms ${message.slice(0, 200)} at=${Date.now()}`);
          // 流式侧同样只关订阅：错误由下面那次 `_push`（带 error 摘要）权威送达。
          if (streaming) streamHub.cancelTurn(session.id);
          // 失败也推送：清掉残留幽灵 + 把错误摘要带给 client/设置页（可诊断）。
          trackSuggestion(session.id, null);
          const hot = hotness.snapshot(historySnapshotCap());
          pushToClient({
            suggestion: null,
            suggestionSessionId: null,
            hot,
            total: hotness.size,
            history: (ringFor(session.id) ?? []).slice(-HISTORY_PUSH_CAP),
            historySessionId: session.id,
            error: message.slice(0, 300),
          });
          // 同一条粘性记录（#174）：否则下一次状态推送会把这句失败抹掉，指示闪一下就没了。
          auxFailure.set(session.id, message.slice(0, 300));
        },
      );
  };

  ctx.on('session/event', (session, event) => {
    // 会话事件不是 settings 写触发的 ⇒ 这个回调（及其异步续体）不继承配置写事务。
    // 插件被 HMR `partialReload` 在事务里重跑 apply 时，泵会捕获 store=true 而永久
    // 写不进；这里是稳定恢复点（判据与重建见 `deferredPumpPoisoned` / `rearmDeferredPump`）。
    rearmDeferredPump();
    // 传会话 id：同会话相邻重复的用户消息只计一次热度（对齐 extractHistory 的去重语义）。
    hotness.consume(event, session.id);
    const userText = userTextOfEvent(event);
    // ringPush 会先按需物化（含本事件之前的日志），无需任何「首见播种」步骤。
    if (userText !== null) ringPush(session.id, userText);
    if (event.type === 'turn/end' && event.data.reason.kind === 'completed') {
      handleTurnEnd(session, event.data.turn);
    }
  });

  // 插件卸载时中止所有在途生成（建议 + 续写），并停掉排水定时器（它跨 apply 存活，
  // partialReload 会把旧的那份留在事件循环里，槽队列与 settingsSvc 都是旧闭包的，
  // 留着就成了无人认领的写入源）。
  ctx.effect(() => () => {
    // **第一步就置位**（Gitea #219）：后面的 abort 会立刻唤醒在途生成的续体，那些续体
    // 必须看到一个确定的 true。放在最后置位等于把「abort 与置位之间的那一小段」留成
    // 竞态窗口，而那一段正是崩溃栈出现的地方。
    disposed = true;
    // **卸载前把挂起的热度快照刷出去**（task-16 判据 4）：窗口是为了省无谓的整档重写，
    // 不是为了丢最后一段。不刷的话，「用户最后打的那句进了热表、但此后再没有变化」
    // 这段热度就永远留在服务端，客户端下次打开看到的是旧列表。
    // 此刻已经在卸载路径上，不指望它一定写进盘（服务可能先于我们关闭），但**不静默**：
    // 成功/失败都有落地留痕（走 flushPush 的既有分诊），实在没写面就一行告警。
    //
    // ⚠️ 这一笔要在 `disposed = true` **之后**仍然能写，所以它**不**走 `pushToClient`
    // （那道闸门会丢弃它），而是直接调 `runFlush` —— 「卸载期内唯一允许的写」。
    // 依据：disposer 跑的时候 `fiber.store` **还没摘**，settings 面仍可用（实测见
    // #219 的场记：disposer 里读服务成功，disposer 返回之后才抛）。
    // 先清掉热度合并窗口（`hotNow` 的语义）：窗口是为了省无谓的整档重写，卸载这一笔
    // 不该被它按住。
    hotWindowOpenedAt = null;
    if (settingsSvc !== null && (pendingHotPayload !== null || pendingPushPayload !== null)) {
      runFlush();
    }
    if (deferredPump !== null) clearInterval(deferredPump);
    deferredPump = null;
    // 流式通道：关掉所有订阅，让客户端的迭代立刻结束而不是吊死在一条没人喂的流上。
    streamHub.closeAll();
    // 两条在途链都必须 abort：`pending`（回合建议）**与** `regen`（换一条）。
    // `SessionState.regen` 的注释一直写着「卸载路径与 `pending` 一起中止」，但这里
    // 历史上只 abort 了 `pending` —— 于是按过「换一条」之后撞上重载，regen 的
    // `.then` 续体照样会推状态、照样会踩 `ctx.sessions`（Gitea #219 的第二条入口）。
    for (const state of tracked) {
      state.pending?.controller.abort();
      state.regen?.controller.abort();
      state.regen = undefined;
    }
    for (const controller of completionPending.values()) controller.abort();
  });

  // `suggestGhost` 投影单元：last-wins fold。仅当投影注册表已组合时激活
  // （headless 组装不受影响）。
  //
  // 形状只用一套：`stateSchema` + `wire.viewSchema` / `wire.view`。
  //
  // ⚠️ 这里曾有一个按 `typeof registry.cachedSnapshot === 'function'` 分代的
  // if/else，0.1.1-rc.2 走 `schema` + 顶层 `view` 的旧形状。**那是错的，已删**：
  //
  //  - 每代 registry 的 `register()` 都只读 `definition.stateSchema` 与
  //    `definition.wire`（`dsh-session-projection/lib/index.js:51-62`），把不认识的
  //    字段照写 `undefined` 后静默跳过（`:125`/`:199` 的 `if (def.wire === void 0)
  //    continue;`）。实测 6 个代次里 `definition.schema` 的读取次数**全部为 0** ——
  //    旧形状在任何一代都从未被消费过，属于死代码。
  //  - 那个探针读到的恰恰不是形状归属：`cachedSnapshot` 定义在
  //    `dsh-session-projection-cache`（该包 `:140`），而 `dsh-base` 的 patch 只挂
  //    `dsh-session-projection`。于是 0.1.1-rc.2 上探针读到 `undefined`、选中死分支，
  //    结果注册出一个两个槽位皆 `undefined` 的单元 —— 插件在那儿"装配成功、
  //    apply 也跑了"，但投影永远不会物化。这正是"能启动≠被支持"。
  //  - 新形状在 0.1.1-rc.2 / 0.1.2-rc.1 / 0.2.1-rc.2 上实测均能落地，
  //    且 0.1.1-rc.2 自己的类型声明本就把 `stateSchema` 列为必填
  //    （`dsh-session-projection/lib/types/index.d.ts:41`）。所以**不需要**分代。
  //
  // 回归：`npm run verify:kernels`（跑 `scripts/cross-kernel/generations.ts` 那张表；
  // 0.1.1-rc.2 曾在此为红，后来因 client 的 `remote.settings` 硬约束被删出表，见该文件与 FINDINGS 顶部）。
  //
  // ── issue #121：`register()` 的返回契约在 0.2.2 线上变了 ──────────────────────
  // 逐字核对发布产物 `@deepseek-ai/dsh-session-projection/lib/types/index.d.ts`：
  //  - ≤0.2.1-rc.5：`register(definition): () => void`（同步 disposer）。
  //  - 0.2.2-alpha.2：`register(definition): Promise<ProjectionHandle<S>>`，并新写硬性时序
  //    「Callers must await registration before publishing consumers; registration may
  //    perform asynchronous work.」（`lib/index.js:80-105` 的实现是**一个可调用 thenable**：
  //    函数体是老 disposer，`then/catch/finally` 转发到新那个 `ready` promise。）
  // 于是这里 `await` 注册结果，让本条 fiber 在注册落定之前不进入 ready —— cordis 的
  // `_reload()` 是 `await this._execute(this._runner)`（`@deepseek-ai/cordis/lib/index.js:1348-1355`），
  // 而 `_execute` 对 thenable 返回值走 `effect.then(safeCollect)`（`:1144`），所以 **async 回调会被内核等**；
  // 反过来，不 await 就只是把 `ready` 的拒绝丢回内核里那条 `setImmediate` 兜底日志。
  //
  // ⚠️ 两个**不能顺手做**的动作，都会在某些代次上炸：
  //  1. 不要把 `await` 的结果 `return` 出去。cordis 对 async 回调的解析值调用
  //     `safeCollect`：非函数、非 nullish 的**对象**直接 `TypeError("Invalid effect")`
  //     （cordis `lib/index.js:1137-1139` 抛、`:1141-1144` 选这条分支）⇒ 本条 fiber 被拆掉、插件掉线。
  //     老代次那个 disposer 是函数，return 它反倒会被收成效应。两种形状行为相反 ⇒
  //     统一 return 空，注册的生命周期交给内核自己那条 `ctx.effect`
  //     （`sessionProjections.register()`，alpha.2 `lib/index.js:127` 的 label 就是它）。
  //  2. 不要按代次挑分支。两代形状用**同一条 `await`** 都成立：await 一个函数（老代次的
  //     disposer）会原样返回它、不产生调用，也没有副作用。分代只会多一条走错的岔路。
  //  两条都在 `scripts/projection-register-contract-smoke.ts` 里有运行时反证（断言 3 / 4，
  //  另加断言 1/2/5 把"await 到底买到了什么"钉住），跑的是本仓那份 cordis 的真 fiber。
  //
  // 影响面**别夸大**（FINDINGS §20.2）：alpha.2 的 `ctx.effect` 是**同步**把单元写进
  // `registrations` 的（`lib/index.js:127-151`，之后才有 `await Promise.resolve()`），
  // 所以 issue 里那句"客户端会短暂读到 undefined"只剩一个 microtask 的缺口；
  // 这条 await 真正买到的是**注册失败的可见性**（不 await 时它只进内核自己那条
  // `setImmediate` 兜底日志，`lib/index.js:86-92`）与新契约要求的 fiber 就绪时序。
  //
  // 未受影响的两条（同 issue）：alpha.2 删掉的是 `SessionProjectionStateMap`，本插件
  // 只 declare-merge `SessionProjectionMap`（`src/domain.ts:125`），该表在 alpha.2 的
  // `./types` 出口仍在；`wire` 新增的 `summary?: boolean` 我们**不写**（理由见该处注释）。
  ctx.inject(['sessionProjections'], async (projectionCtx) => {
    const registry = (projectionCtx as unknown as {
      sessionProjections?: {
        /**
         * 跨代次的最小公共形状：老代次给同步 disposer（函数），0.2.2-alpha.2 给
         * 「可调用 thenable」——既是函数又是 promise。声明成联合而不是只写
         * `Promise<unknown>`，是为了让「顺手 await 之外的第二种误用（把它当 disposer
         * 返回/调用）」在类型上也看得见。
         */
        register: (definition: Record<string, unknown>) => (() => void) | Promise<unknown>;
      };
    }).sessionProjections;
    if (registry === undefined) return;
    const pending = registry.register({
      key: PROJECTION_KEY,
      init: initSuggestGhostProjection,
      apply: applySuggestGhostProjection,
      stateVersion: 2,
      stateSchema: suggestGhostSchema,
      wire: {
        viewSchema: suggestGhostSchema,
        view: (state: SuggestGhostProjection) => state,
        // `summary: false`（alpha.2 新键）**故意不写**：客户端历史前缀补全要在这份
        // 摘要里读到 `hot`，排除出摘要就是砍掉热路径的数据源。要改必须先量过一次
        // 会话列表 payload 的体积，而不是照搬「视图很小」的猜测。
      },
    });
    // 对**原始返回值**做形状分类，只为留痕（老代次同步 disposer / alpha.2 起可调用
    // thenable）。纯读一个 `.then` 属性、不调用、**不参与下面的控制流**：两种形状都能
    // `await`，一条 await 两代都成立（理由见 kernel-compat.ts 的 `projectionRegisterMode`）。
    // 分类发生在 await 之前是有意的：await 之后新代次拿到的是 handle（不再是函数），
    // 那时再分类只会恒为 unknown。
    void projectionRegisterMode(pending);
    // ⚠️ 不要 `return` 这里的解析值、也不要把老代次的 disposer 当效应交回 cordis ——
    // 两种误用各有一条运行时反证（scripts/projection-register-contract-smoke.ts 断言 3/4）。
    await pending;
  });

  // ── 模型目录路由（#116：设置卡两个下拉框的数据源）───────────────────────────
  //
  // 为什么**单独** inject(['webServer']) 而不是加进模块级 `inject`：模块级 inject 少一个服务
  // 会把整个插件 park 死（#116 那次整页 "Failed to load plugins" 就是 inject 失败被提升成致命），
  // 而老代次（0.1.x）可能没有 webServer。目录路由属于锦上添花 ⇒ 拿不到就静默降级成
  // 自由文本输入框，绝不能拖垮插件。
  ctx.inject(['webServer'], (webCtx) => {
    const server = (webCtx as unknown as {
      webServer?: { register: (route: Record<string, unknown>) => void };
    }).webServer;
    if (server === undefined) return;
    const llm = ctx.llm as unknown as {
      listProviders?: () => unknown;
      listModels?: (provider: string) => unknown;
    } | undefined;
    // ⚠️ 数据源**只有这两个**，且都取自宿主 llm 服务：不接 session、不接 settings、不接热表。
    // 这条路由不经鉴权（#40 第 6 条），"它能拿到什么"完全由这里接了什么决定 —— 想漏会话数据，
    // 必须先给这个 handler 多接一个数据源，那会在 diff 里明晃晃出现，而
    // `scripts/model-catalog-smoke.ts` 里两条断言会当场红：
    //   ① handler 只允许调用 providers / models 这两个源方法（Proxy 记录访问）；
    //   ② 给源投毒一条带 draft / sessionId 字段的行 ⇒ 响应里必须没有（白名单投影）。
    const sources = {
      providers: () => llm?.listProviders?.() ?? [],
      models: (provider: string) => llm?.listModels?.(provider) ?? [],
      // 档位不在 listModels 的行里（实测行只有 id/name）⇒ 必须走精确 provider/model 的解析。
      //
      // ⚠️ **方法名是 `resolveModelInfo`，不是 `resolveModel`**（#175）。两者在宿主里
      // 分属两个不同的对象：`resolveModel` 是 **LlmAdapter 基类**上的方法（"这个适配器
      // 怎么解析这一个模型"），而服务对象（`ctx.llm`）暴露的是 `resolveModelInfo`
      // （"帮我去问那个适配器，并把结果规范化"）。调用点写错名字 ⇒ 可选链整段短路成
      // `undefined` ⇒ `?? null` ⇒ handler 拿到 null ⇒ `efforts` 恒为 `[]`，
      // **而全链路一声 warn 都没有**（`safeRows` 只在源**抛错**时留痕，静默 undefined
      // 不算抛错）。实际观测：GUI 里档位选择器正常（宿主自己读 adapter），但插件这条
      // 目录路由把 6 个模型的档位全报成空。
      //
      // 保留对旧名 `resolveModel` 的回落只为**向后兼容**：`resolveModelInfo` 在实测的
      // 14 个内核版本（0.1.2-rc.1 … 0.2.2-rc.4）里都在，故回落是死路，写它是为了让
      // "某版本把服务端改回短名"这种未来变化不至于又静默全灭。
      efforts: (provider: string, model: string) => {
        const service = llm as unknown as {
          resolveModelInfo?: (p: string, m: string) => unknown;
          resolveModel?: (p: string, m: string) => unknown;
        } | undefined;
        return service?.resolveModelInfo?.(provider, model)
          ?? service?.resolveModel?.(provider, model)
          ?? null;
      },
    };
    try {
      server.register({
        kind: 'exact',
        path: MODEL_OPTIONS_PATH,
        handler: createModelCatalogHandler({ sources, logger: ctx.logger }),
      });
    } catch (error) {
      // 注册失败 = 下拉框退化成文本框，不影响任何既有判据 ⇒ 一行 warn 就够。
      ctx.logger.warn(`dsh-suggest-ghost: model catalog route unavailable: `
        + `${String((error as Error)?.message ?? error).slice(0, 120)}`);
    }
  });
}
