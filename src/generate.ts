/**
 * 有界辅助建议生成：转录提取、脱敏、路由解析、截止时间熔断的 LLM 调用、输出净化。
 * 与 session-title-llm 调用策略一致（字节上限、输出上限、截止时间、派发前记录）。
 * @module dsh-suggest-ghost/generate
 */

import type { Context } from '@deepseek-ai/cordis';
import type { Volatile } from '@deepseek-ai/cosmokit';
import {
  BlockAssembler,
  createUserMessage,
  ReasoningEffortId,
} from '@deepseek-ai/dsh-llm';
import type { FinishReason, GenerateOptions, Message, StreamChunk } from '@deepseek-ai/dsh-llm';
import type { Session } from '@deepseek-ai/dsh-session';
// 从**主入口**取，不取 `@deepseek-ai/dsh-session/surface`（Gitea #238）：内核 0.2.3 线
// 把 `./surface` 与 `./fork` 两个子路径从 `exports` 里删掉了，但**符号没丢**——主入口
// 显式重导出（`dsh-session/lib/types/index.d.ts` 的
// `export { deriveEventMessage, isAppendSurfaceEvent, … } from './surface.ts'`）。
// 逐代实测（`import()` 各代 `lib/index.js` 看 `typeof`）：0.1.2-rc.1 / 0.1.5-rc.3 /
// 0.1.7-rc.2 / 0.2.0-rc.2 / 0.2.2-rc.5 的主入口都是 `function`；0.2.3-alpha.4 的
// `exports` 只剩 `.` / `./types` / `./src/*` / `./package.json`。⇒ 主入口对九代都成立，
// 子路径只对前八代成立。写成子路径的代价是「放开 0.2.3 上界即编译期硬失败」。
import { deriveEventMessage } from '@deepseek-ai/dsh-session';
import { deadline, MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout';
import { PROJECTION_KEY } from './domain.js';
import type { SuggestGhostSuggested } from './domain.js';
// 热表上限的默认值与区间只有一处定义（hotness.ts）；这里引用而不是另写一份，
// 否则「设置页显示的默认」与「热表实际兜底的默认」会各说一套。
import { HOT_TABLE_MAX_ENTRIES } from './hotness.js';
import {
  cleanSuggestion,
  redactSecrets,
  sanitizeSuggestion,
  shouldFilterSuggestion,
} from './sanitize.js';
import { inlinePrompt, sanitizeCompletion } from './inline.js';
import { promptSource, resolveSystemPrompt } from './prompt-override.js';
import type { PromptSource } from './prompt-override.js';
import {
  extractContextSummary,
  frameTranscript,
  isRealUserMessage,
  suggestionLanguage,
  trimTranscript,
} from './transcript.js';
import type { Transcript, TranscriptPair } from './transcript.js';

// 日志读取助手与冷启动语义同源（纯函数、无运行时依赖），此处转发保持既有公开面。
import { sessionEvents } from './coldstart.js';
export { sessionEvents } from './coldstart.js';

/** 本能力所属的辅助请求超时错误码。 */
export const SUGGEST_TIMEOUT_CODE = 'SUGGEST_GHOST_TIMEOUT';

/**
 * 续写上下文的默认上限（字符），Gitea #190。
 *
 * 这个数**一直存在**，只是过去是 `Math.min(config.maxTranscriptChars, 2000)` 里的裸魔数：
 * 它绑住的 `maxTranscriptChars` 是设置页公开暴露的那一项，而卡片文案写的是
 * 「送进模型的对话记录最多多长（字符）」—— 对续写不成立。实测（#190 正文）：预算调到
 * 12000 / 50000 / 200000 三档，续写侧恒 1488 字符 / 3 条消息，纹丝不动。
 *
 * **为什么这道上限该留着**：续写跑在用户停手等待的路径上（`inlineDelayMs` 默认 100ms），
 * 上下文越长首块延迟越高，与 `COMPLETION_DEADLINE_MS`、`completionReasoningEffort` 同族。
 *
 * **为什么它和 `COMPLETION_DEADLINE_MS` 的处置相反**（那边注释明确"刻意不做成 volatile 配置项"）：
 * 超时值没有出现在任何用户文案里，硬编码不会说谎；而这一项**已经在对用户说谎**。
 * 所以这里改的是"把天花板变成看得见的默认值"，不是"取消保护"。默认 2000 ⇒ 与今天逐字节相同。
 *
 * 单点定义：schema 的 `.default()` 与两处 `readVolatile` 兜底都引这一个常量，
 * 不抄四份数字（抄来的默认值会分叉，判据见 `scripts/completion-context-smoke.ts` 第 1 组）。
 */
export const DEFAULT_COMPLETION_CONTEXT_CHARS = 2000;

/**
 * `languageMode` 代码 → 提示词里的语言名映射。键与设置页下拉的 option value
 * 一一对应；未知代码回退 English（schema 不限定枚举，用户手改 patch 文件时
 * 传任意字符串都能安全落地，而不是把原文透传给模型）。
 */
const LANGUAGE_NAMES: Readonly<Record<string, string>> = Object.freeze({
  zh: '简体中文',
  'zh-TW': '繁體中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
  ru: 'Russian',
  fr: 'Français',
  de: 'Deutsch',
  es: 'Español',
});

/**
 * 就地深冻结：迭代遍历，循环引用安全，不受调用栈深度限制。
 * 本地实现而非从内核导入——DSH 0.1.1 由 dsh-llm 导出该 helper，0.1.2 把它搬到新增的
 * dsh-util-values 并停止转发，而 dsh-util-values 在 0.1.1 内核里不存在，两个导入源在
 * 对方那一代都会让整个模块链接失败。跳过 AbortSignal 是必须的：它是请求的实时取消
 * 通道，冻结会让 abort 失效。
 */
function deepFreeze<T>(value: T): T {
  const seen = new WeakSet<object>();
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const node = pending.pop();
    if (node === null || typeof node !== 'object') continue;
    if (node instanceof AbortSignal || seen.has(node)) continue;
    seen.add(node);
    Object.freeze(node);
    for (const key of Object.keys(node)) {
      pending.push((node as Record<string, unknown>)[key]);
    }
  }
  return value;
}

/** host 插件配置（未校验版本）。 */
export interface Config {
  maxInputBytes: number;
  maxOutputTokens: number;
  timeoutMs: number;
  maxRecentTurns?: number;
  maxTranscriptChars: number;
  maxSuggestionChars: number;
  provider?: string;
  model?: string;
  /**
   * #108/#47：**显式开关**，默认 `false`。开启时才允许继承「本会话最近一次请求的路由」。
   *
   * 为什么默认必须关：不关就是这次的故障形状 —— 用户把主会话切到一条 401 的路由上，
   * 建议与停顿补全**全部跟着漂过去**，全线哑掉而界面上看不出来。会话路由属于主会话，
   * 不该是辅助调用的默认来源。
   */
  inheritSessionRoute?: boolean;
  acceptKey?: string;
  /** LLM 下一条建议开关（默认开）；关闭后每回合不再调用建议模型。 */
  llmEnabled?: boolean;
  /**
   * 不生成建议的项目目录（#227，默认空串 = 不排除）。一行一条，匹配
   * `session.header.cwd` 的目录边界；判据本体在 `audience-scope.ts`。
   */
  llmExcludeCwd?: string;
  /** 流式投递（#108，默认关）：开=建议逐帧走 typert stream，关=与今天逐字一致。 */
  streamingDelivery?: boolean;
  /** 停顿续写开关（默认开）；草稿非空且历史未命中时，停顿后由 LLM 续写。 */
  inlineEnabled?: boolean;
  /** 续写可见字符上限。 */
  inlineMaxChars?: number;
  /**
   * 续写上下文的字符上限（Gitea #190）。生效值是
   * `min(maxTranscriptChars, completionContextChars)`，默认 2000 ⇒ 与今天的裸魔数逐字节相同。
   * 保留 `min` 而不是直接换成新键，是为了不悄悄改变"预算调到 2000 以下"那批既有配置的行为。
   */
  completionContextChars?: number;
  /** 是否启用长会话上下文摘要（默认开）。 */
  contextSummaryEnabled?: boolean;
  /** 上下文摘要最大字符数。 */
  contextSummaryChars?: number;
  /**
   * 「下一条建议」那次辅助调用的推理档位（#35）。空串 = **不传**
   * `GenerateOptions.reasoningEffort`，保持继承语义（判据与 provider/model 同套，
   * 见 `effortOf`）；非空 = 按适配器注册的档位 id 原样透传。
   */
  suggestionReasoningEffort?: string;
  /** 停顿续写那次辅助调用的推理档位（#35），语义同 `suggestionReasoningEffort`。 */
  completionReasoningEffort?: string;
  /**
   * 「下一条建议」的 system 提示词模板。空串 = 用内置模板（`systemPrompt()` 逐字不变）。
   *
   * 与 `suggestionReasoningEffort` 同一套「空串是合法值」的判据：这一项的**默认形态就是空**，
   * 用 `min(1)` 会把它变成必填，等于把插件逼成「不抄一份提示词就不能启动」。
   * 展开规则（`{{builtin}}` / `{{language}}` / `{{maxChars}}`）在 `prompt-override.ts`，
   * 与续写路径共用同一份实现。
   */
  suggestionPrompt?: string;
  /** 停顿续写的 system 提示词模板，语义同 `suggestionPrompt`（读的是内置 `inlinePrompt()`）。 */
  completionPrompt?: string;
  /**
   * 重出「换一条」开关（#127，默认开）。关掉之后 `regen` op 仍会被消费，
   * 但一律判 `regen-refused reason=disabled` 并留痕——不是静默 return。
   */
  regenEnabled?: boolean;
  /** 触发重出的快捷键 spec（#127，默认 `Alt+G`）。空/空白 = 回落默认值，见 `resolveConfig`。 */
  regenKey?: string;
}

/**
 * 0.1.7 的用户可调项。
 *
 * 取 `Volatile<T> | T` 联合类型而非只取 `Volatile<T>`：0.1.7 把这些字段解析成
 * cosmokit 引用（读值走 `.get()`），而 0.1.5/0.1.2 时代它们是裸值。`readVolatile`
 * 同时认得两种形态，故类型层也必须同时容纳。
 */
export interface EditableConfig {
  llmEnabled?: Volatile<boolean> | boolean;
  /** 不生成建议的项目目录（#227）；volatile，空串合法（= 不排除）。 */
  llmExcludeCwd?: Volatile<string> | string;
  streamingDelivery?: Volatile<boolean> | boolean;
  /** 生成中的光标呼吸（C1，默认关）。 */
  caretGlowEnabled?: Volatile<boolean> | boolean;
  /** 生成中的输入框呼吸光（V4，默认开）。 */
  boxGlowEnabled?: Volatile<boolean> | boolean;
  /** #157：幽灵显示时浮一行键位提示（默认开）。纯客户端展示开关。 */
  showKeyHint?: Volatile<boolean> | boolean;
  /** 输入框上方那行失败提示（Gitea #214 续单）。默认 true。 */
  showFailureNote?: Volatile<boolean> | boolean;
  /** 重出开关（#127）。volatile：设置页要能改，且改了不必重启。 */
  regenEnabled?: Volatile<boolean> | boolean;
  /** 重出快捷键 spec（#127）。volatile，判据与 `acceptKey` 同套（空串丢弃回落默认）。 */
  regenKey?: Volatile<string> | string;
  historyEnabled?: Volatile<boolean> | boolean;
  historyCrossSession?: Volatile<boolean> | boolean;
  historyMaxEntries?: Volatile<number> | number;
  /**
   * 热表条目数上限（跨会话热度表）。volatile：设置页要能改，改了要当场收敛。
   * 默认与区间见 `hotness.ts` 的 `HOT_TABLE_MAX_ENTRIES` 上方那段实测。
   */
  hotnessMaxEntries?: Volatile<number> | number;
  historyMinChars?: Volatile<number> | number;
  wordAccept?: Volatile<boolean> | boolean;
  acceptKey?: Volatile<string> | string;
  /** 历史补全 / 停顿续写的采纳键 spec。纯客户端判据，host 只负责把它带到 describe() 里。 */
  localAcceptKey?: Volatile<string> | string;
  /** 逐词采纳键 spec（默认 `Right`）。 */
  wordAcceptKey?: Volatile<string> | string;
  /** 关闭幽灵键 spec；空串 = 不接管（唯一允许空的一项）。 */
  dismissKey?: Volatile<string> | string;
  /** 忽略键 spec（本单）；空串 = 不接管（与 `dismissKey` 同一条判据）。 */
  forgetKey?: Volatile<string> | string;
  languageMode?: Volatile<string> | string;
  uiLocaleWeight?: Volatile<number> | number;
  inlineEnabled?: Volatile<boolean> | boolean;
  inlineDelayMs?: Volatile<number> | number;
  inlineMinChars?: Volatile<number> | number;
  inlineMaxChars?: Volatile<number> | number;
  /** 续写上下文字符上限；默认 2000 = 今天那道裸魔数，见 `Config.completionContextChars`。 */
  completionContextChars?: Volatile<number> | number;
  /** 建议调用的推理档位（#35）；空串 = 继承，见 Config 的同名注释。 */
  suggestionReasoningEffort?: Volatile<string> | string;
  /** 续写调用的推理档位（#35）；空串 = 继承。 */
  completionReasoningEffort?: Volatile<string> | string;
  /** 建议的提示词模板；空串 = 内置模板，见 `Config.suggestionPrompt`。 */
  suggestionPrompt?: Volatile<string> | string;
  /** 续写的提示词模板；空串 = 内置模板。 */
  completionPrompt?: Volatile<string> | string;
}

/** 内核解析后的插件配置：策略字段是裸值，可调字段是引用。 */
export type ResolvedPluginConfig = Config & EditableConfig;

/**
 * 读取一个可能缺失的可调字段：先问引用（0.1.7 的 `Volatile<T>`），再回落到
 * 裸值（0.1.5/0.1.2 时代 Config 里的普通字段），最后用 schema 默认值。
 *
 * 这样上层（index.ts / client）拿到的永远是裸值，不必关心当前内核代次。
 */
function readVolatile<T>(value: unknown, fallback: T): T {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'object' && typeof (value as { get?: unknown }).get === 'function') {
    const inner = (value as { get: () => unknown }).get();
    return (inner === undefined || inner === null ? fallback : inner) as T;
  }
  return value as T;
}

/** 拍平后的配置：策略字段 + 可调字段，全部是裸值。 */
export type FlatConfig = Config & {
  llmEnabled: boolean;
  /** 不生成建议的项目目录（#227）；空串 = 不排除。 */
  llmExcludeCwd: string;
  streamingDelivery: boolean;
  /** 生成中的光标呼吸（C1，默认关）。 */
  caretGlowEnabled: boolean;
  /** 生成中的输入框呼吸光（V4，默认开）。 */
  boxGlowEnabled: boolean;
  /** #157：幽灵显示时浮一行键位提示（默认开）。 */
  showKeyHint: boolean;
  /** 失败提示行开关；默认 true（关掉不影响留痕）。 */
  showFailureNote: boolean;
  historyEnabled: boolean;
  historyCrossSession: boolean;
  historyMaxEntries: number;
  /** 热表条目数上限；默认 `HOT_TABLE_MAX_ENTRIES`，区间 50–10000。 */
  hotnessMaxEntries: number;
  historyMinChars: number;
  wordAccept: boolean;
  acceptKey: string;
  localAcceptKey: string;
  wordAcceptKey: string;
  dismissKey: string;
  /** 本单：忽略键（空串 = 不接管）。 */
  forgetKey: string;
  languageMode: string;
  uiLocaleWeight: number;
  inlineEnabled: boolean;
  inlineDelayMs: number;
  inlineMinChars: number;
  inlineMaxChars: number;
  completionContextChars: number;
  contextSummaryEnabled: boolean;
  contextSummaryChars: number;
  suggestionReasoningEffort: string;
  completionReasoningEffort: string;
  suggestionPrompt: string;
  completionPrompt: string;
};

/**
 * 把插件配置拍平成「策略 + 可调」的裸值视图。0.1.7 的可调项是引用，其余代码
 * （effective()、client 渲染、热度快照上限）都按裸值读，不必知道代次差异。
 */
export function flattenConfig(config: ResolvedPluginConfig): FlatConfig {
  return {
    ...config,
    llmEnabled: readVolatile(config.llmEnabled, true),
    // #227：空串是**合法值**（= 不排除任何人），所以兜底与 schema 的 `.default('')` 同值。
    // 这一行漏掉的后果与 #124 那条一样：`...config` 打底会把 `{ get() }` 引用对象当裸值
    // 带进 boot 层，于是「留空 = 不排除」判成「留空 = 一个非空对象」。
    llmExcludeCwd: readVolatile(config.llmExcludeCwd, ''),
    streamingDelivery: readVolatile(config.streamingDelivery, false),
    // 生成中指示（2026-11-09 起**两项都默认关**并按实验性发布，理由见 index.ts 的
    // 字段注释）。与 schema 的 `.default()` 逐字同值，
    // scripts/pending-indicator-smoke.ts 逐处核对。
    caretGlowEnabled: readVolatile(config.caretGlowEnabled, false),
    boxGlowEnabled: readVolatile(config.boxGlowEnabled, false),
    showKeyHint: readVolatile(config.showKeyHint, false),
    showFailureNote: readVolatile(config.showFailureNote, false),
    acceptKey: readVolatile(config.acceptKey, 'Tab'),
    // 键位三兄弟。默认值与 `index.ts` 的 `.default()` **逐字同值**，也与
    // `src/client/accept-key.ts` 的 `DEFAULT_*` 常量同值（三处一致性由
    // `scripts/keybinding-registration-smoke.ts` 集合比对钉住，不靠人对眼）。
    localAcceptKey: readVolatile(config.localAcceptKey, 'Tab'),
    wordAcceptKey: readVolatile(config.wordAcceptKey, 'Right'),
    dismissKey: readVolatile(config.dismissKey, 'Escape'),
    forgetKey: readVolatile(config.forgetKey, 'Alt+X'),
    historyEnabled: readVolatile(config.historyEnabled, true),
    historyCrossSession: readVolatile(config.historyCrossSession, false),
    historyMaxEntries: readVolatile(config.historyMaxEntries, 50),
    hotnessMaxEntries: readVolatile(config.hotnessMaxEntries, HOT_TABLE_MAX_ENTRIES),
    historyMinChars: readVolatile(config.historyMinChars, 2),
    wordAccept: readVolatile(config.wordAccept, true),
    languageMode: readVolatile(config.languageMode, 'auto'),
    uiLocaleWeight: readVolatile(config.uiLocaleWeight, 100),
    // #127 重出。默认值与 `index.ts` 的 schema `.default()` 逐字同值：
    // `true`（这是补齐一个缺失的交互，不是新增一项成本）、`'Alt+G'`（键面选型见
    // `scripts/keyspec-smoke.ts` 的默认值断言与 #127 的排除表）。
    regenEnabled: readVolatile(config.regenEnabled, true),
    regenKey: readVolatile(config.regenKey, 'Alt+G'),
    inlineEnabled: readVolatile(config.inlineEnabled, true),
    inlineDelayMs: readVolatile(config.inlineDelayMs, 100),
    inlineMinChars: readVolatile(config.inlineMinChars, 4),
    inlineMaxChars: readVolatile(config.inlineMaxChars, 160),
    // 默认值引单点常量，不抄数字（抄来的默认值会与 schema 的 .default() 分叉）。
    completionContextChars: readVolatile(config.completionContextChars, DEFAULT_COMPLETION_CONTEXT_CHARS),
    contextSummaryEnabled: readVolatile(config.contextSummaryEnabled, true),
    contextSummaryChars: readVolatile(config.contextSummaryChars, 1500),
    // 档位默认**空串 = 不传**（#35 的实测结论：档位按 provider/model 声明，
    // 带一个模型没有的档位会让整次调用在发请求前就失败）。与 index.ts 的 schema
    // `.default('')` 同值，五处登记点由 scripts/reasoning-effort-smoke.ts 逐处核对。
    // 空串在这里是**合法值**而不是缺失——它表达的就是「继承路由自己的默认档位」。
    suggestionReasoningEffort: readVolatile(config.suggestionReasoningEffort, ''),
    completionReasoningEffort: readVolatile(config.completionReasoningEffort, ''),
    // 提示词模板。空串是**合法值**（= 内置模板），所以兜底与 schema 的 `.default('')` 同值；
    // 这一行漏掉的后果与 #124 那条一样：`...config` 打底会把 `{ get() }` 引用对象当裸值带进
    // boot 层，于是「留空 = 内置」判成「留空 = 非空对象」，展开出空 system。
    suggestionPrompt: readVolatile(config.suggestionPrompt, ''),
    completionPrompt: readVolatile(config.completionPrompt, ''),
  } as FlatConfig;
}

/** 校验并返回不可变配置。 */
export function resolveConfig(config: Config): Config {
  if (config === null || typeof config !== 'object') {
    throw new Error('dsh-suggest-ghost: configuration is required');
  }
  const raw = config as unknown as Record<string, unknown>;
  // 0.1.7 的 Loader 把 volatile 字段解析成 cosmokit 引用（`{ get() }`），
  // 而不是裸值；0.1.5/0.1.2 是裸值。校验一律针对**裸值**，否则 `acceptKey`
  // 这类字符串字段会因为拿到对象而误判成「非法」。`readVolatile` 同时认两种形态。
  const value: Record<string, unknown> = {
    ...raw,
    provider: readVolatile(raw.provider, ''),
    model: readVolatile(raw.model, ''),
    acceptKey: readVolatile(raw.acceptKey, 'Tab'),
    localAcceptKey: readVolatile(raw.localAcceptKey, 'Tab'),
    wordAcceptKey: readVolatile(raw.wordAcceptKey, 'Right'),
    // `dismissKey` 的空串是**合法值**（= 不接管关闭动作），所以兜底只在缺失时生效，
    // 不能像上面两项那样把空串当缺失丢掉——与 suggestionPrompt / 档位同一判据。
    dismissKey: readVolatile(raw.dismissKey, 'Escape'),
    // 与 `dismissKey` 同一条判据：空串是合法值（= 不接管忽略动作）。
    forgetKey: readVolatile(raw.forgetKey, 'Alt+X'),
    llmEnabled: readVolatile(raw.llmEnabled, true),
    // #227：与 `flattenConfig` 那一处**同值**（两处 readVolatile 都要登记，漏一处的后果
    // 见 Gitea #124 配置面一节：解析层与拍平层给出不同的默认值）。
    llmExcludeCwd: readVolatile(raw.llmExcludeCwd, ''),
    streamingDelivery: readVolatile(raw.streamingDelivery, false),
    inlineEnabled: readVolatile(raw.inlineEnabled, true),
    inlineDelayMs: readVolatile(raw.inlineDelayMs, 100),
    inlineMinChars: readVolatile(raw.inlineMinChars, 4),
    inlineMaxChars: readVolatile(raw.inlineMaxChars, 160),
    // 与 `flattenConfig` 那一处**同值**（两处都要引同一个常量，判据见那边那条注释）。
    completionContextChars: readVolatile(raw.completionContextChars, DEFAULT_COMPLETION_CONTEXT_CHARS),
    maxInputBytes: readVolatile(raw.maxInputBytes, 4096),
    maxOutputTokens: readVolatile(raw.maxOutputTokens, 1024),
    timeoutMs: readVolatile(raw.timeoutMs, 60_000),
    maxRecentTurns: readVolatile(raw.maxRecentTurns, 3),
    maxTranscriptChars: readVolatile(raw.maxTranscriptChars, 12_000),
    maxSuggestionChars: readVolatile(raw.maxSuggestionChars, 240),
    contextSummaryEnabled: readVolatile(raw.contextSummaryEnabled, true),
    contextSummaryChars: readVolatile(raw.contextSummaryChars, 1500),
    historyEnabled: readVolatile(raw.historyEnabled, true),
    historyCrossSession: readVolatile(raw.historyCrossSession, false),
    historyMaxEntries: readVolatile(raw.historyMaxEntries, 50),
    hotnessMaxEntries: readVolatile(raw.hotnessMaxEntries, HOT_TABLE_MAX_ENTRIES),
    historyMinChars: readVolatile(raw.historyMinChars, 2),
    wordAccept: readVolatile(raw.wordAccept, true),
    languageMode: readVolatile(raw.languageMode, 'auto'),
    uiLocaleWeight: readVolatile(raw.uiLocaleWeight, 100),
    // #127 重出。与 `flattenConfig` 那一处**同值**（两处 readVolatile 都要登记，
    // 漏一处的后果见 Gitea #124 配置面一节：解析层与拍平层给出不同的默认值）。
    regenEnabled: readVolatile(raw.regenEnabled, true),
    regenKey: readVolatile(raw.regenKey, 'Alt+G'),
    suggestionReasoningEffort: readVolatile(raw.suggestionReasoningEffort, ''),
    completionReasoningEffort: readVolatile(raw.completionReasoningEffort, ''),
    // 与 `flattenConfig` 那一处**同值**（两处都要登记，判据见那边那条注释）。
    suggestionPrompt: readVolatile(raw.suggestionPrompt, ''),
    completionPrompt: readVolatile(raw.completionPrompt, ''),
  };
  const int = (name: string): number => {
    const n = readVolatile<unknown>(value[name], undefined);
    if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) {
      throw new Error(`dsh-suggest-ghost: ${name} must be a positive integer`);
    }
    return n;
  };
  int('maxInputBytes');
  int('maxOutputTokens');
  int('timeoutMs');
  if (value.maxRecentTurns !== undefined) int('maxRecentTurns');
  int('maxTranscriptChars');
  int('maxSuggestionChars');
  if (typeof value.timeoutMs === 'number' && value.timeoutMs > MAX_TIMER_DELAY_MS) {
    throw new Error(`dsh-suggest-ghost: timeoutMs must not exceed ${MAX_TIMER_DELAY_MS}`);
  }
  // provider/model 允许留空 = 继承会话最近一次请求的路由（见 routeOf）。
  // 因此这里只校验**成对**：两者要么都空（继承），要么都非空（覆盖）；
  // 一个空一个非空才是配置错误。空串本身合法，不能当成「非法覆盖」拒绝。
  const provider = value.provider;
  const model = value.model;
  if ((provider === undefined) !== (model === undefined)) {
    throw new Error('dsh-suggest-ghost: provider and model must be supplied together');
  }
  if (provider !== undefined && (typeof provider !== 'string' || typeof model !== 'string')) {
    throw new Error('dsh-suggest-ghost: provider and model must be strings');
  }
  const providerGiven = typeof provider === 'string' && provider.length > 0;
  const modelGiven = typeof model === 'string' && model.length > 0;
  if (providerGiven !== modelGiven) {
    throw new Error('dsh-suggest-ghost: provider and model must be supplied together');
  }
  if (value.acceptKey !== undefined
    && (typeof value.acceptKey !== 'string' || value.acceptKey.trim().length === 0)) {
    throw new Error('dsh-suggest-ghost: acceptKey must be a non-empty shortcut string');
  }
  // #127 重出的两键。判据与 `acceptKey` 逐字同套（空/空白 = 这一支永不命中，是配置错误
  // 而不是「关闭」——关闭走 `regenEnabled`）。
  if (value.regenKey !== undefined
    && (typeof value.regenKey !== 'string' || value.regenKey.trim().length === 0)) {
    throw new Error('dsh-suggest-ghost: regenKey must be a non-empty shortcut string');
  }
  if (value.regenEnabled !== undefined && typeof value.regenEnabled !== 'boolean') {
    throw new Error('dsh-suggest-ghost: regenEnabled must be a boolean');
  }
  // 键位三兄弟（本单）。`localAcceptKey` / `wordAcceptKey` 与 `acceptKey` 逐字同套
  // （空/空白 = 永不命中，是配置错误而不是「关闭」——关闭各有开关）；
  // `dismissKey` **反过来**：空串是合法值（= 不接管关闭动作），所以只校验类型。
  // ⚠️ 这里**不**校验 spec 能否被 `keyCodeOf` 认得：那张主键表在 `src/client/keyspec.ts`，
  // 而 `tsconfig.json` 把 `src/client` 排除在 host 编译之外，跨不过去。
  // 「默认值必须被认得」这条钉在客户端侧的 `scripts/keyspec-smoke.ts`。
  for (const key of ['localAcceptKey', 'wordAcceptKey'] as const) {
    const v = (value as Record<string, unknown>)[key];
    if (v !== undefined && (typeof v !== 'string' || v.trim().length === 0)) {
      throw new Error(`dsh-suggest-ghost: ${key} must be a non-empty shortcut string`);
    }
  }
  if (value.dismissKey !== undefined && typeof value.dismissKey !== 'string') {
    throw new Error('dsh-suggest-ghost: dismissKey must be a shortcut string (empty = off)');
  }
  if (value.forgetKey !== undefined && typeof value.forgetKey !== 'string') {
    throw new Error('dsh-suggest-ghost: forgetKey must be a shortcut string (empty = off)');
  }
  if (value.llmEnabled !== undefined && typeof value.llmEnabled !== 'boolean') {
    throw new Error('dsh-suggest-ghost: llmEnabled must be a boolean');
  }
  if (value.streamingDelivery !== undefined && typeof value.streamingDelivery !== 'boolean') {
    throw new Error('dsh-suggest-ghost: streamingDelivery must be a boolean');
  }
  if (value.inlineEnabled !== undefined && typeof value.inlineEnabled !== 'boolean') {
    throw new Error('dsh-suggest-ghost: inlineEnabled must be a boolean');
  }
  if (value.inlineMaxChars !== undefined
    && (typeof value.inlineMaxChars !== 'number' || !Number.isInteger(value.inlineMaxChars as number) || (value.inlineMaxChars as number) <= 0)) {
    throw new Error('dsh-suggest-ghost: inlineMaxChars must be a positive integer');
  }
  // 续写上下文字符上限（#190）：0 或负数会让 `min(...)` 交出 0 ⇒ 续写**一条上下文都不带**，
  // 表现为"续写突然只会重复草稿"，而这条路径没有任何留痕会解释为什么。所以在这里硬拒，
  // 而不是让它静默退化成一个更笨的功能。
  if (value.completionContextChars !== undefined
    && (typeof value.completionContextChars !== 'number'
      || !Number.isInteger(value.completionContextChars)
      || value.completionContextChars <= 0)) {
    throw new Error('dsh-suggest-ghost: completionContextChars must be a positive integer');
  }
  // 推理档位：**空串合法**（= 不传，继承路由默认档位），与 provider/model 同一套
  // 「留空即继承」的判据。这里只挡类型错误——具体档位 id 由适配器自己校验
  // （dsh-llm 在不支持的档位上抛 UNSUPPORTED_REASONING_EFFORT，见 effortOf 的注释）。
  for (const name of ['suggestionReasoningEffort', 'completionReasoningEffort'] as const) {
    if (value[name] !== undefined && typeof value[name] !== 'string') {
      throw new Error(`dsh-suggest-ghost: ${name} must be a string (empty = inherit)`);
    }
  }
  // 目录排除表（#227）：只挡类型。**内容一律不校验**——一行一条的读法允许注释、允许
  // 用户写多行；解析与归一化在 `audience-scope.ts`（那里才是判据本体，且能被离线断言）。
  // 在这里做格式校验会把"写错一行就整项不生效"变成一种静默的配置错误。
  if (value.llmExcludeCwd !== undefined && typeof value.llmExcludeCwd !== 'string') {
    throw new Error('dsh-suggest-ghost: llmExcludeCwd must be a string (empty = exclude nothing)');
  }
  return deepFreeze(Object.assign({}, value)) as unknown as Config;
}

/**
 * 配置的档位值 → 该不该往 `GenerateOptions` 上写 `reasoningEffort`。
 *
 * 判据与 {@link routeOf} 的 provider/model 完全同套：**空串（含纯空白）= 不传**，
 * 让内核沿用路由自己的默认档位；非空才品牌化成 `ReasoningEffortId` 传下去。
 * 之所以不能「传了再说」：dsh-llm 的 `resolveCallWithInfo` 对**不支持**的显式档位
 * 直接抛 `UNSUPPORTED_REASONING_EFFORT`（`@deepseek-ai/dsh-llm/lib/index.js:2178`），
 * 一次都不重试就整轮失败——把 `low` 硬塞给一个不支持推理档位的模型，代价是
 * 「这条会话彻底没有建议」，而不是「档位被忽略」。
 * @returns 品牌化后的档位；空配置返回 undefined（= 调用方不写这个键）。
 */
export function effortOf(raw: string | undefined): ReasoningEffortId | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  // 品牌化只是给 string 打类型标记、不做校验（dsh-llm 的 brandString），校验在适配器那一侧。
  return trimmed.length === 0 ? undefined : ReasoningEffortId(trimmed);
}

/**
 * 请求档位的留痕写法。参数是**当前这次尝试实际要发的档位**（不是配置原文）：
 * 档位被拒后退一档重发，那一次尝试的请求里根本没有这个键，留痕就该显示 `inherit`。
 */
export function effortLabel(effort: ReasoningEffortId | undefined): string {
  return effort === undefined ? 'inherit' : String(effort);
}

/**
 * 这个错误是不是「档位不受该模型支持」。
 *
 * 判据要**同时**命中「档位」与「不支持」两个要素，两个方向都会出错：
 *  - 只匹配「不支持」→ 把 `provider/model must be supplied together` 那种真配置错
 *    误判成档位问题，悄悄退一档、把该暴露的问题盖掉；
 *  - 只匹配「档位」→ 把「档位格式非法」之类的真错误也吞成降级。
 * 所以先认权威的错误码（dsh-llm 用 `HarnessError.code` 分派，见
 * `lib/types/error.d.ts` 里 `errorChain` 的注释：**never parse the result; route on code**），
 * 没有 code 时再要求报文里两个要素同时出现——档位校验有两条来路：`prepareCall` 直接抛，
 * 或者被 `finishError` 从终止帧的 `failure.code/message` 还原成 Error。
 */
export function isUnsupportedEffort(error: unknown): boolean {
  const box = error as { code?: unknown; message?: unknown } | null | undefined;
  if (typeof box?.code === 'string' && box.code === UNSUPPORTED_EFFORT_CODE) return true;
  const message = typeof box?.message === 'string' ? box.message : '';
  if (message.includes(UNSUPPORTED_EFFORT_CODE)) return true;
  return EFFORT_HINT.test(message) && UNSUPPORTED_HINT.test(message);
}

/** `dsh-llm` 对不受支持的推理档位使用的错误码。 */
const UNSUPPORTED_EFFORT_CODE = 'UNSUPPORTED_REASONING_EFFORT';
/** 要素一：这条错误说的是**档位**。实测报文形态：`does not support reasoning effort "low"`。 */
const EFFORT_HINT = /reasoning[ _-]?effort|effort\s*["']/i;
/** 要素二：说的是「不支持」而不是别的失败。 */
const UNSUPPORTED_HINT = /unsupported|not support|does not support|no such|invalid effort/i;

/**
 * 一次流式读取的增量画像（#39 的观测面）。
 *
 * 存在的理由：过去留痕只有一个端到端 `in Nms`，于是「慢在首块」与「慢在收尾」、
 * 「模型根本没输出」与「输出了但被净化链丢掉」在观测上同形。档位（#35）一上来
 * 就要靠这几个数判断有没有用，所以先把它们取回来。
 *
 * TS 字段用 camelCase（本仓惯例），**留痕里的键用 lead 指定的 snake_case**
 * （`first_text_delta_ms` / `effort_requested` / `effort_rejected`），映射只发生在
 * `formatStreamMetrics` 一处；两边名字不同是有意的，改留痕键名要动 sandbox.greps。
 */
export interface StreamMetrics {
  /**
   * 首个**正文**增量（`text-delta`）距本次尝试起点的毫秒数；-1 = 一个字都没等到。
   * 这是「用户还要干等多久才看见东西」。
   */
  firstTextDeltaMs: number;
  /**
   * 首个**推理**增量（`reasoning-delta`）距本次尝试起点的毫秒数；-1 = 没有推理增量
   * （非推理模型本来就是 -1）。
   *
   * 必须与 `firstTextDeltaMs` **分开报**：推理模型先出 reasoning、很久之后才出正文。
   * 沙箱实测 qfmodel 缺省档 first-reasoning 806ms 而 first-text 1410ms，efficient
   * 更夸张（首块 6147ms）。合成一个「首块」就会把「用户在干等」记成正常。
   */
  firstReasoningDeltaMs: number;
  /** 正文增量（`text-delta`）条数。 */
  contentDeltas: number;
  /** 正文增量累计字符数。 */
  contentChars: number;
  /** 推理增量（`reasoning-delta`）条数；非推理模型恒 0。 */
  reasoningDeltas: number;
  /** 推理增量累计字符数。 */
  reasoningChars: number;
  /** 终止原因（`BlockAssembler.finish.kind`）；`none` = 没收到 finish 帧。 */
  finishKind: string;
  /**
   * **外层**尝试序号（1 起）。
   * 路由内部的自我重放不算在这里（opencode2dsh 在「只出 reasoning 且 max-tokens
   * 收尾」时会改用 off 重打一遍并合并 usage，见 @opencode2dsh/dsh-plugin/lib/index.js:1437-1446），
   * 插件观测不到它，报出来就是假数。
   */
  attempts: number;
  /**
   * 插件**请求**的档位；`inherit` = 没配置或配置为空串（不传）。
   * 叫「请求的」而不是「生效的」：终值由宿主 `resolveCallWithInfo` 决定，插件侧不可观测。
   */
  effortRequested: string;
  /** 本次生成里档位是否被适配器拒过（拒过 = 退一档、不带档位重发了一次）。 */
  effortRejected: boolean;
  /**
   * #165：本次生成里**输出预算是否因撞顶被放大过一次**。
   *
   * 与 `effortRejected` 同族但**不是**同一件事，也不并进 `attempts`：
   * `attempts` 记的是常规尝试序号，而撞顶放大是「同一次调用的降级重发」，
   * 它不占常规预算。两笔账分开记，才能区分「放大了一次仍失败」与
   * 「放大后常规重试也失败」。
   *
   * ⚠️ **不进 `formatStreamMetrics`**：那行是建议成功路径的留痕，Gitea #165
   * 的验收要求「成功路径的 trace 逐字不变」⇒ 新键只作为画像字段存在，
   * 由冒烟与后续诊断读它，不改既有行。
   */
  maxTokensEscalated: boolean;
  /**
   * #165：放大**发生过的次数**（0/1/2/3…；默认 1024 最多 2 次到 ceiling）。
   *
   * 与 `maxTokensEscalated`（布尔，只回答"放大过没有"）并存：布尔量是既有的
   * 观测契约（冒烟与外部诊断读它，**不许改语义**），计数是新增的诊断面。
   * 「只放大一次」改成「连续放大到 ceiling」之后，光看布尔量已经分不出
   * 「一跳就够」和「连跳三次才够」——而这正是判断定价是否合理要看的东西。
   */
  maxTokensEscalationCount: number;
  /** #165：**本次尝试实际请求的**输出预算（用于把两笔账分开，同样不进留痕行）。 */
  maxTokens: number;
  /** 本次调用的收口分类，用于区分「空回复」与「被过滤」。 */
  outcome: StreamOutcome;
}

/**
 * 收口分类：
 *  - `ok` 有可用产出；
 *  - `empty` 模型**一个字都没吐**（正文块拼起来 trim 后为空）；
 *  - `filtered` 模型吐了东西，但净化/过滤链把它丢掉了。
 * 这一分别是 #39 要的第 3 条：`empty` 指向提示词/档位/路由，`filtered` 指向净化链。
 */
export type StreamOutcome = 'ok' | 'empty' | 'filtered';

/** 建一份增量画像（每次尝试一份；重试不复用，见各生成函数的循环体）。 */
export function createStreamMetrics(effortRequested: string): StreamMetrics {
  return {
    firstTextDeltaMs: -1,
    firstReasoningDeltaMs: -1,
    contentDeltas: 0,
    contentChars: 0,
    reasoningDeltas: 0,
    reasoningChars: 0,
    finishKind: 'none',
    attempts: 1,
    effortRequested,
    effortRejected: false,
    maxTokensEscalated: false,
    maxTokensEscalationCount: 0,
    maxTokens: 0,
    outcome: 'empty',
  };
}

/**
 * 把一个流式增量块记进画像。**纯函数**（除入参外不碰任何东西），这样
 * `scripts/stream-metrics-smoke.ts` 能离线逐块喂假数据断言计数，
 * 不需要真 LLM——历史上这几条判据散在 async 闭包里，离线一条都测不到。
 * @param metrics - 目标画像（就地累加）。
 * @param chunk - dsh-llm 的原始流块。
 * @param startedAtMs - 本次尝试的起点（`Date.now()` 量纲）。
 * @param nowMs - 当前时刻（由调用方给，测试里是假时钟）。
 */
export function observeChunk(
  metrics: StreamMetrics,
  chunk: StreamChunk,
  startedAtMs: number,
  nowMs: number,
): void {
  switch (chunk.type) {
    case 'text-delta':
      if (metrics.firstTextDeltaMs < 0) metrics.firstTextDeltaMs = nowMs - startedAtMs;
      metrics.contentDeltas += 1;
      metrics.contentChars += chunk.text.length;
      break;
    case 'reasoning-delta':
      // 单独记：推理增量到得早、正文到得晚，两者之差就是「用户在盯着一行字等」。
      if (metrics.firstReasoningDeltaMs < 0) metrics.firstReasoningDeltaMs = nowMs - startedAtMs;
      metrics.reasoningDeltas += 1;
      metrics.reasoningChars += chunk.text.length;
      break;
    case 'finish':
      metrics.finishKind = chunk.reason.kind;
      break;
    default:
      break;
  }
}

/**
 * 把画像渲染成留痕后缀（`k=v` 串）。
 *
 * 键名是 lead 在 #39 上指定的 snake_case（`first_text_delta_ms` /
 * `effort_requested` / `effort_rejected`），与 TS 字段名不同——映射只在这里发生一次。
 * `effort_rejected` **恒打印** 0/1（不是「有才打」），因为它的用途是「这类失败有多少」
 * 的计数，缺省写法会让 grep 出来的样本自选择成失败样本。
 *
 * 只打计数与耗时，**不打任何正文**：续写正文是模型对用户草稿的模仿，抄进 tee 日志
 * 等于把用户输入的第二份副本落到盘上（这条约束见 `src/index.ts` 的续写留痕）。
 */
export function formatStreamMetrics(m: StreamMetrics): string {
  return `first_text_delta_ms=${m.firstTextDeltaMs} first_reasoning_delta_ms=${m.firstReasoningDeltaMs}`
    + ` content_deltas=${m.contentDeltas} content_chars=${m.contentChars}`
    + ` reasoning_deltas=${m.reasoningDeltas} reasoning_chars=${m.reasoningChars}`
    + ` finish_kind=${m.finishKind} attempts_outer=${m.attempts}`
    + ` effort_requested=${m.effortRequested} effort_rejected=${m.effortRejected ? 1 : 0}`
    + ` outcome=${m.outcome}`;
}


/** 建议生成指令：只预测用户下一条提示词，禁止生成内容或元文本。 */
export function systemPrompt(maxSuggestionChars: number, language: string): string {
  return [
    'You are a prompt suggestion generator. Your ONLY purpose is to predict the user\'s next prompt in a coding-assistant chat — never to generate content.',
    '',
    `OUTPUT LANGUAGE: ${language}. Every word of your suggestion MUST be in ${language}. Do NOT mix languages.`,
    '',
    'Your job:',
    '1. Read the user\'s most recent message and the assistant\'s final answer.',
    '2. Predict what the USER would naturally type next — not what the assistant should do.',
    '',
    'CRITICAL CONSTRAINTS:',
    '- You are NOT a code generator, writer, or task executor.',
    '- You MUST respond with ONLY the suggestion text, on a single line.',
    '- NEVER generate, implement, code, or produce any content.',
    '- NEVER provide explanations, reasoning, or extra text.',
    '- NEVER use quotes, labels, Markdown, XML, or formatting.',
    '- Be specific when you can — name files, functions, or actions.',
    '- If the next step is not obvious, reply with nothing at all.',
    '',
    'THE TEST: would the user think "I was just about to type that"?',
    '',
    'EXAMPLES:',
    'User asked "fix the bug and run tests", bug is fixed -> "run the tests"',
    'After code written -> "try it out"',
    'Assistant offers options -> pick the one the user would choose',
    'Assistant asks to continue -> "yes" or "go ahead"',
    'Task complete, obvious follow-up -> "commit this" or "push it"',
    'After an error or misunderstanding -> reply with nothing',
    '',
    'NEVER SUGGEST:',
    '- Evaluative feedback ("looks good", "thanks")',
    '- Questions ("what about...?")',
    '- Assistant-voice phrasing ("Let me...", "I\'ll...", "Here\'s...")',
    '- New ideas the user did not ask about',
    '- Multiple sentences',
    '',
    'Reply with ONLY the suggestion, 3-12 words, no quotes or explanation. If the next step is not obvious, reply with nothing.',
    '',
    `At most ${maxSuggestionChars} visible characters.`,
  ].join('\n');
}

/** 提取消息文本块。 */
function renderMessageText(message: Message): string {
  let out = '';
  for (const block of message.content) {
    if (block.type === 'text') out += block.text;
  }
  return out;
}

/**
 * 从会话日志构建模型可见转录：最近 `maxRecentTurns` 个已完成回合的
 * user/assistant 消息（默认 3），脱敏，依次按字符预算
 * （`maxTranscriptChars`）与 UTF-8 字节预算（`maxInputBytes`）截尾。
 *
 * 长会话上下文摘要（`contextSummaryEnabled` 开启时）：被裁剪掉的旧消息会
 * 被提取摘要（取每条用户消息的第一句），作为特殊对 prepend 到转录头部，
 * 让模型看到早期已确认的目标、偏好、约束，避免长会话建议质量随长度下降。
 */
export function buildTranscript(
  session: Session,
  maxRecentTurns: number,
  maxTranscriptChars: number,
  maxInputBytes: number,
  contextSummaryEnabled: boolean = true,
  contextSummaryChars: number = 1500,
): Transcript | undefined {
  const events = sessionEvents(session);
  let lastTurn = 0;
  const turnStarts: Array<{ readonly turn: number; readonly seq: number }> = [];
  for (const event of events) {
    if (event.type === 'turn/start') turnStarts.push({ turn: event.data.turn, seq: event.seq });
    else if (event.type === 'turn/end') lastTurn = event.data.turn;
  }
  if (lastTurn === 0) return undefined;

  // 收集所有消息对（不限制回合数），用于摘要提取
  const allPairs: TranscriptPair[] = [];
  const allSeqs: number[] = [];
  for (const event of events) {
    if (event.type !== 'user/message' && event.type !== 'assistant/message') continue;
    // Skip injected user messages (time-context, skill-catalog, runtime-context, etc.)
    // Only keep real user messages where source.kind === 'user'
    if (event.type === 'user/message' && !isRealUserMessage(event)) continue;
    const message = deriveEventMessage(event);
    if (message === null) continue;
    const text = renderMessageText(message).trim();
    if (text.length === 0) continue;
    allPairs.push({ role: message.role === 'user' ? 'user' : 'assistant', text: redactSecrets(text) });
    allSeqs.push(event.seq);
  }
  if (allPairs.length === 0) return undefined;

  // 计算近期回合的 cutoff
  const cutoffTurn = Math.max(1, lastTurn - Math.max(1, maxRecentTurns) + 1);
  const cutoffSeq = turnStarts.find(entry => entry.turn === cutoffTurn)?.seq ?? 0;

  // 分离旧对和近期对
  const oldPairs: TranscriptPair[] = [];
  const recentPairs: TranscriptPair[] = [];
  const recentSeqs: number[] = [];
  let baseSeq = 0;
  for (let i = 0; i < allPairs.length; i++) {
    const seq = allSeqs[i]!;
    if (seq < cutoffSeq) {
      oldPairs.push(allPairs[i]!);
    } else {
      recentPairs.push(allPairs[i]!);
      recentSeqs.push(seq);
      baseSeq = seq;
    }
  }

  // 如果启用摘要且有旧对，提取摘要并 prepend
  const pairs: TranscriptPair[] = [];
  const sourceMessageSeqs: number[] = [];
  if (contextSummaryEnabled && oldPairs.length > 0) {
    const summary = extractContextSummary(oldPairs, contextSummaryChars);
    if (summary.length > 0) {
      pairs.push({ role: 'user', text: summary });
      sourceMessageSeqs.push(0); // 摘要不对应真实事件，seq 设为 0
    }
  }
  pairs.push(...recentPairs);
  sourceMessageSeqs.push(...recentSeqs);

  if (pairs.length === 0) return undefined;
  // 双预算裁剪（字符 + UTF-8 字节）：中文长回复不再因突破 maxInputBytes
  // 而整轮失败——裁剪逻辑见 trimTranscript（纯函数，可单测）。
  const trimmed = trimTranscript(pairs, sourceMessageSeqs, maxTranscriptChars, maxInputBytes);
  return {
    pairs: trimmed.pairs,
    sourceMessageSeqs: trimmed.sourceMessageSeqs,
    baseSeq,
    // 语言证据用未经裁剪的窗口对：裁剪会从最老的对开始丢，短用户消息（「我合并了」、
    // 一条纯 URL）最先出局，一旦只剩助手文本，语言判定就会被代码里的拉丁字母带跑。
    // 合成的摘要对排除在外——它是 `[Earlier context summary]` 这个英文前缀开头的伪 user 消息。
    evidencePairs: recentPairs,
  };
}

/**
 * 解析这次辅助调用该用哪条模型路由（#47，照 `dsh-gitea-dispatch` 的语义重做）。
 *
 * ## 优先级（从高到低，只有第 3 条是"跟随"）
 *  1. **显式配置**：`provider` 与 `model` 都非空 ⇒ 用它。
 *  2. **半配置 = 抛错**（不静默降级）：只给一个说明是有人填了一半，猜哪一半都会错。
 *  3. `inheritSessionRoute: true` ⇒ **先**试会话路由（开关开着就得真的生效，否则它是死键），
 *     试不到再退部署默认。
 *  4. **部署默认**（`agentDefaultModel`）⇒ 默认关继承时，"跟随"指的就是它。
 *     ⚠️ 任务书原话是"没配 ⇒ 不传 provider/model"，**这条在本插件不可实现**：
 *     `GenerateOptions.provider` / `.model` 都是必填（`dsh-llm/lib/types/types.d.ts:491-492`），
 *     而 gitea-dispatch 之所以能"不传"，是因为它走**建会话**（`request.model = route` 可选），
 *     我们走的是直接 `llm.generate`。⇒ 同一个语义在这里必须翻译成"取部署默认"，
 *     而不是"少传两个字段"。
 *  4. **会话路由**：只有 `inheritSessionRoute: true` 才读 —— 这次的故障正是它默认为真。
 *  5. 全都没有 ⇒ 抛错，且**错误里写清两条出路**（配置 provider/model，或打开继承开关）。
 *
 * 空串一律算"未配置"：schema 用 `.default('')` 表达可选（volatile 表单不接受必填项）。
 *
 * 导出给单测（`scripts/model-route-smoke.ts`）：四条判据都是纯函数断言，
 * 不该为了测它而起了真宿主。
 */
export function routeOf(
  session: Session,
  config: Config,
  deployment?: { readonly provider: string; readonly model: string } | undefined,
  /** `#141`：`deployment` 为 undefined 时，为什么拿不到（由 {@link probeDeploymentRoute} 给出）。 */
  missReason?: DeploymentRouteMissReason,
): { readonly provider: string; readonly model: string } {
  const provider = (config.provider ?? '').trim();
  const model = (config.model ?? '').trim();
  if (provider !== '' && model !== '') return { provider, model };
  if (provider !== '' || model !== '') {
    throw new Error('dsh-suggest-ghost: provider and model must be configured together '
      + `(got provider=${JSON.stringify(provider)} model=${JSON.stringify(model)}); `
      + 'leave both empty to follow the deployment default');
  }
  // 3/4. 开关决定「会话路由」与「部署默认」谁在前 —— 开关开着时**必须**先试会话路由，
  // 否则这个开关在绝大多数部署里是个死键（部署默认几乎总是有值，会永远盖住它）。
  if (config.inheritSessionRoute === true) {
    const route = session.requestHeader()?.config;
    if (route !== undefined && route.provider.length > 0 && route.model.length > 0) {
      return { provider: route.provider, model: route.model };
    }
    if (deployment !== undefined && deployment.provider !== '' && deployment.model !== '') {
      return { provider: deployment.provider, model: deployment.model };
    }
    throw new Error('dsh-suggest-ghost: inheritSessionRoute is on but this session has no '
      + 'logged request route (and no deployment default either); configure provider and model '
      + 'together, or turn the switch off');
  }
  if (deployment !== undefined && deployment.provider !== '' && deployment.model !== '') {
    return { provider: deployment.provider, model: deployment.model };
  }
  throw new Error('dsh-suggest-ghost: no model route available — this host exposes no '
    + 'usable agentDefaultModel'
    // #141：把**为什么读不到**带上（service-absent / method-absent / call-threw / value-unusable）。
    // 旧实现把这四种原因吞成一个 undefined，排障时分不清「宿主没给」与「我们读错了」——
    // 而这次恰是后者（调的是 get()，宿主只有 currentSelection()）。不给原因就不许 throw。
    + (missReason === undefined ? '' : ` (reason=${missReason})`)
    + ' and inheritance is off by default (#47). '
    + 'Either configure provider and model in the plugin settings, or set inheritSessionRoute: true '
    + 'to follow the session\'s own route (known to drift onto failing routes).');
}

/**
 * 读宿主 `agentDefaultModel` 拿「部署默认路由」（#47 判据 ② 的来源）。
 *
 * 写得这么防御是因为这条服务不是各代次都有（0.1.x 的组合里可能没有），而拿不到它就是
 * "没有部署默认" —— 不能因为探测本身抛错。形状按 `{ get(): {provider, model} }` 读，
 * 不符就当没有，后面的报错会告诉用户该配什么。
 */
/** `deploymentRoute` 取不到部署默认时的**原因分类**（#141：不许再吞成 `undefined`）。 */
export type DeploymentRouteMissReason =
  /** 宿主没提供 `agentDefaultModel` 服务（组合里没装）。 */
  | 'service-absent'
  /** 服务在，但两种已知读法都不存在（宿主换了 API 形状）。 */
  | 'method-absent'
  /** 方法抛错（服务内部故障）。 */
  | 'call-threw'
  /** 方法返回了，但形状不对或 provider/model 为空。 */
  | 'value-unusable';

export type DeploymentRouteProbe =
  | { readonly route: { readonly provider: string; readonly model: string }; readonly reason: null; readonly via: 'currentSelection' | 'get' }
  | { readonly route: undefined; readonly reason: DeploymentRouteMissReason; readonly via: null };

/**
 * 读宿主的**部署默认路由**（`agentDefaultModel`）。
 *
 * ## 为什么这条要留两种读法（#141 的现场）
 *
 * 宿主服务 `@deepseek-ai/dsh-agent-default-model` 的公开方法是 **`currentSelection()`**，
 * 而本函数此前只试了 `get()` —— 七代次（0.1.2-rc.1 → 0.2.2-alpha.2）`grep` 实测**都只有
 * `currentSelection`、都没有 `get`**。后果：凡是不显式配 provider/model 的部署（即
 * 「跟随部署默认」这条路）**从来没通**，一律落到 `routeOf` 最后那个
 * 「no model route available」的 throw；而显式配置那条绕开本分支，所以这个 bug 能活很久。
 *
 * 两种读法都留：`currentSelection` 是当代表，`get` 是历史/其它宿主形态的兜底。
 *
 * ## 为什么不再 `catch {}` 吞掉
 *
 * 旧实现把「服务不存在 / 方法不存在 / 抛错 / 值形状不对」四种原因统一压成 `undefined`，
 * 于是排障时**分不清「宿主没给」和「我们读错了」**——这次就是后者的现场。
 * 现在原因作为数据返回，由调用方写进失败报文的尾巴（`#97` 那族教训：静默降级最贵）。
 */
export function probeDeploymentRoute(ctx: { get?: (name: string) => unknown }): DeploymentRouteProbe {
  let svc: unknown;
  try {
    svc = ctx.get?.('agentDefaultModel');
  } catch {
    return { route: undefined, reason: 'call-threw', via: null };
  }
  if (svc === undefined || svc === null || typeof svc !== 'object') {
    return { route: undefined, reason: 'service-absent', via: null };
  }
  const holder = svc as { currentSelection?: () => unknown; get?: () => unknown };
  const via = typeof holder.currentSelection === 'function'
    ? 'currentSelection' as const
    : typeof holder.get === 'function'
      ? 'get' as const
      : null;
  if (via === null) return { route: undefined, reason: 'method-absent', via: null };
  let raw: unknown;
  try {
    raw = holder[via]!();
  } catch {
    return { route: undefined, reason: 'call-threw', via: null };
  }
  if (raw === undefined || raw === null || typeof raw !== 'object') {
    return { route: undefined, reason: 'value-unusable', via: null };
  }
  const row = raw as { provider?: unknown; model?: unknown };
  const provider = typeof row.provider === 'string' ? row.provider.trim() : '';
  const model = typeof row.model === 'string' ? row.model.trim() : '';
  if (provider === '' || model === '') return { route: undefined, reason: 'value-unusable', via: null };
  return { route: { provider, model }, reason: null, via };
}

/**
 * 部署默认路由的**读取入口**（只关心「有没有」的调用方用它）。
 * 需要原因时用 {@link probeDeploymentRoute}。
 */
export function deploymentRoute(ctx: { get?: (name: string) => unknown })
  : { readonly provider: string; readonly model: string } | undefined {
  return probeDeploymentRoute(ctx).route;
}

/**
 * #165：`finish.kind === 'max-tokens'` 的稳定错误码。
 *
 * 与 `UNSUPPORTED_EFFORT_CODE` 同一套纪律：**分派只认 code，不认报文**
 * （本仓口径见 {@link isUnsupportedEffort} 上方那段）。
 */
export const MAX_TOKENS_STOP_CODE = 'SUGGEST_GHOST_MAX_TOKENS';
/** 撞顶错误的报文（**只给人读**；判据是 {@link MAX_TOKENS_STOP_CODE}，不是它）。 */
const MAX_TOKENS_STOP_MESSAGE = 'dsh-suggest-ghost: suggestion output reached maxOutputTokens';

/**
 * 预算撞顶时把 `maxOutputTokens` 放大的倍数（#165 方案 (a)）。
 *
 * **为什么是 2**：撞顶的直接成因是「推理模型的思考 token 吃掉了正文预算」
 * （issue 的外部报告：step-5-preview + `reasoningEffort: high`，当时默认 512）。
 * 推理档位本身的分档粒度就是「倍量级」（low/medium/high），所以 2 倍是能覆盖
 * 「思考占比约一半」这一常见形态的最小整数倍；再小（如 1.5）会多放几趟、
 * 每趟都是一次注定失败的推理请求，再大（如 4）则一跳就可能把用户推到不需要的计费档位。
 *
 * 放大现在会**连续进行**（直到 {@link MAX_TOKENS_ESCALATION_CEILING}），
 * 所以这个倍数的含义是「每一跳的步长」，不是「总共放大多少倍」。
 */
const MAX_TOKENS_ESCALATION_FACTOR = 2;
/**
 * 放大后的**硬上限**（任何一跳的落点都不超过它）。
 *
 * 为什么有上限：`maxOutputTokens` 是用户可配项，计费与它直接挂钩。没有上限时
 * 连续放大会让**自动触发的、用户看不见的**这条路无限烧 token。4096 是
 * 「一条 240 字的建议 + 充足的思考预算」的宽松上界（建议正文按 `maxSuggestionChars`
 * 默认 240 字符算不到 100 字 token）。
 *
 * 实测（盒子上 `deepseek-v4.1-flash` + `high`，见 `escalateMaxTokens` 上方那段）：
 * 512/1024/2048 全部 `choices: []`，**只有 4096 能出结果**。这个上限正好是它的落点。
 *
 * ⚠️ 上限只压**放大后的落点**，不压用户自己配的基数（配了 8_000 就跑 8_000）——
 * 本改动不改任何默认值语义（issue 方案 1「预算随能力」明确另议）。
 */
export const MAX_TOKENS_ESCALATION_CEILING = 4096;

/**
 * 这个错误是不是「输出预算撞顶」（#165）。
 *
 * 判据只认 {@link MAX_TOKENS_STOP_CODE}：撞顶是 `FinishReason.kind` 的**直接转写**，
 * 报文里没有任何需要解析的信息。**不要**在这里加报文匹配——那会把措辞当契约，
 * 改一句文案就让降级静默失效（失效形态是「用户又回到装了没反应」，没有断言会红）。
 */
export function isMaxTokensStop(error: unknown): boolean {
  const box = error as { code?: unknown } | null | undefined;
  return typeof box?.code === 'string' && box.code === MAX_TOKENS_STOP_CODE;
}

/**
 * 算出撞顶后要放大的预算；`undefined` = **不放**（这次就按失败处理）。
 *
 * ## 为什么不再「只放大一次」（#165 方案 (a)）
 *
 * 原实现把幂等性写在**布尔闸门**上：放大过一次就 `undefined`，于是旧默认
 * 512 只会走到 1024。实测（盒子真推理模型 `deepseek-v4.1-flash` +
 * `reasoningEffort: high`，直连 provider 只改 `max_tokens`）：
 *
 * ```
 * max_tokens= 512 → choices=0  completion=512   content 0 字
 * max_tokens=1024 → choices=0  completion=1024  content 0 字
 * max_tokens=2048 → choices=0  completion=2048  content 0 字
 * max_tokens=4096 → choices=1  completion=3615  content 3924 字
 * ```
 *
 * 即 **1024 这一跳救不回来**：推理把预算吃光时连一个 choice 都拼不出来。
 * 而 {@link MAX_TOKENS_ESCALATION_CEILING}（4096）恰好是它能出结果的档位，
 * 却因为「只放大一次」永远走不到。所以改成**几何递增直到 ceiling**。
 *
 * ## 停止条件（两条，缺一不可）
 *
 *  1. 当前预算已是（或超过）{@link MAX_TOKENS_ESCALATION_CEILING} ⇒ 放大也不涨；
 *  2. 放大后的值**必须严格大于**当前值 ⇒ 否则等于原地重放同一份预算。
 *
 * **为什么这已经足够防死循环**（不需要再加一个「最多放大 N 次」的常数闸门）：
 * 预算是整数，每次放大至少 +1（`Math.floor(current * 2) ≥ current + 1` 对任意
 * 正整数成立），且被 ceiling 封顶。所以从任意起点出发，放大步数是
 * `log2(ceiling / current)` 的整数上界 —— 从默认 1024 起**恰好 2 步**
 * （1024 → 2048 → 4096）。这条上界由结构给出，不是靠次数算术碰巧对上。
 *
 * 纯函数（可离线驱动，见 `scripts/max-tokens-smoke.ts`）。
 */
export function escalateMaxTokens(current: number): number | undefined {
  if (!Number.isFinite(current) || current <= 0) return undefined;
  if (current >= MAX_TOKENS_ESCALATION_CEILING) return undefined;
  const bigger = Math.min(Math.floor(current * MAX_TOKENS_ESCALATION_FACTOR), MAX_TOKENS_ESCALATION_CEILING);
  return bigger > current ? bigger : undefined;
}

/** 终止原因 → 失败信息。 */
function finishError(finish: FinishReason): Error | undefined {
  switch (finish.kind) {
    case 'stop':
      return undefined;
    case 'error':
    case 'aborted': {
      const error = new Error(finish.failure.message) as Error & { code?: string };
      error.code = finish.failure.code;
      return error;
    }
    case 'max-tokens': {
      // #165：这个错误必须**可判定**。预算撞顶是 `FinishReason.kind` 的直接转写，
      // 不是报文里的信息 ⇒ 打一个稳定 code 供 {@link isMaxTokensStop} 分派，
      // 报文保持原样（它仍要给人读）。
      //
      // 为什么不能用报文匹配（`/maxOutputTokens/`）：本仓口径见 `isUnsupportedEffort`
      // 上方那段（*never parse the result; route on code*）。报文是给人看的，
      // 改一句措辞就会让降级判据静默失效——而失效的形态是「用户又回到装了没反应」，
      // 没有任何断言会红。code 是契约，措辞不是。
      const error = new Error(MAX_TOKENS_STOP_MESSAGE) as Error & { code?: string };
      error.code = MAX_TOKENS_STOP_CODE;
      return error;
    }
    case 'tool-calls':
      return new Error('dsh-suggest-ghost: suggestion model unexpectedly requested a tool');
    /* v8 ignore next 2 -- FinishReason 是封闭五元联合，默认分支不可达 */
    default:
      return new Error(`dsh-suggest-ghost: unsupported finish reason "${String((finish as { kind?: unknown }).kind)}"`);
  }
}

/**
 * 只在 fiber 还活着时取服务（Gitea #219）。
 *
 * `ctx.llm` / `ctx.sessions` 这类注入服务在 fiber 卸载后取用会抛
 * `cannot get required service "..." in inactive context`。在 `for await` 循环与
 * 重试循环里逐次取服务意味着「abort 之后那一次重试」必然踩在上面，而这个 throw 若
 * 发生在 `.then`/`await` 续体里就是 unhandledRejection ⇒ 整个 dsh 进程 exit(1)。
 *
 * 所以把**取服务**这一步提到入口、只取一次，并在这里返回 undefined 表示「已经没有
 * 服务面可用」——调用方按「失败」收口（不交付、不留假成功），而不是让异常穿透。
 * 判据不依赖插件自己的 `disposed` 标志：这个模块是纯生成层，也要能被 smoke 直接驱动。
 */
function liveService<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/** 可中止的退避等待；到点或被中止即返回（由调用方 throwIfAborted 兜底）。 */
async function backoff(signal: AbortSignal, ms: number): Promise<void> {
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
  signal.throwIfAborted();
}

/**
 * 为一个已完成回合生成建议。模型产出空或不合格回复 = 无建议（静默返回
 * undefined），真实失败抛错。
 *
 * 辅助调用带**有界重试**（默认共 3 次尝试，1.2s/2.4s 退避）：主循环对
 * EMPTY_RESPONSE/RATE_LIMIT/SERVER/TIMEOUT/TRANSPORT 类瞬时错误有 5 次重试，
 * 而建议调用是单发——不稳定窗口里会整轮静默失败（实测发生过）。被外部
 * 中止（新回合取代/卸载）时不重试。
 *
 * 返回的 `metrics` 只用于留痕（#39），不参与任何判据：调用方拿到它就打一行
 * `suggestion generated/dropped …`。
 */
export async function generateSuggestion(
  ctx: Context,
  config: Config,
  session: Session,
  turn: number,
  signal: AbortSignal,
  uiLocale?: string,
  languageMode?: string,
  uiLocaleWeight?: number,
  lastLanguage?: string,
  /**
   * 每个正文增量回调一次，参数是**本次尝试内已收到的原始文本**（未净化）。
   *
   * 只有流式投递开启且该会话有活订阅时才传（`GhostStreamHub.beginTurn` 返回 false 时
   * 调用方**不传**）⇒ 开关关着时这条路径一个字节都不多走。净化由调用方做
   * （`prefixSafeClean`）："哪一帧可以显示"是投递侧的判断，不是模型的。
   */
  onTextDelta?: (rawCumulative: string) => void,
  /**
   * 追加到 system prompt **尾部**的负向约束块（#127 重出：把本回合已产出/已被拒的
   * 至多 3 条正文以「MUST NOT repeat any of these」压回去）。
   *
   * ⚠️ **当前这个形参没有被函数体引用**（2026-11-26 复核：`grep -n avoidBlock` 在本文件
   * 只命中形参声明与这段注释；`awk` 取函数体区间再 `grep -c` = 0）。
   * `src/index.ts` 那边确实算好了并从调用点传进来，所以现象是「重出的避开块从未发给模型」
   * —— 一条已登记的既有缺陷，本注释只负责把现状说准，**不在这里修**。
   *
   * 原注释曾写「只在调用处拼接，`systemPrompt()` 本体一字不改」，那次拼接从未写出来；
   * 它还引用 `scripts/regen-smoke.mjs`，**该脚本不存在**（现存的是 `regen-policy` /
   * `regen-pending` / `regen-key` 三条）。这条静默缺陷当时没有任何断言挡着。
   *
   * 现在钉住它的是 `scripts/prompt-override-smoke.ts` 第 10 组：它断言**今天仍然不拼接**，
   * 并把"接上拼接时这条必红"写进判据 —— 红的时候要求连同 Gitea #182 与设计文档 §6
   * 一起更新，而不是删断言。`systemPrompt()` 本体一字不改这条纪律继续有效
   * （README 的 42 次实测口径建立在它之上）。
   *
   * 块的构造在 `src/regen.ts` 的 `buildAvoidBlock`（判同口径同源，去重与截尾也在那里）。
   */
  avoidBlock?: string,
): Promise<{
  suggestion: SuggestGhostSuggested | undefined;
  language: string;
  metrics: StreamMetrics;
  /**
   * 本轮**实际发给模型的**是哪份提示词（`custom` = 用户填的模板，`builtin` = 内置）。
   *
   * 为什么从生成侧返回而不是让调用方读配置：留痕要回答的是「这一轮用的哪条」，
   * 而调用方手上的快照与生成时用的那份可能不同（#137 的 `uiLocale` 同一课——
   * 收口时再读进程级值，可能已被下一次写入推进）。判据单点在 `prompt-override.ts`。
   */
  promptSource: PromptSource;
}> {
  signal.throwIfAborted();
  // **只取一次服务**（Gitea #219）：下面的重试循环里每轮都要 `ctx.llm.stream`，
  // 而卸载中止之后的那一轮取用会抛 inactive context。取一次之后，卸载只表现为
  // 「这次调用失败/被中止」，异常不再从服务取用处冒出来。
  const llm = liveService(() => ctx.llm);
  if (llm === undefined) throw new Error('dsh-suggest-ghost: llm service unavailable (fiber disposed)');
  const startedAt = Date.now();
  // buildTranscript 已按 maxInputBytes 做 UTF-8 字节兜底截断，这里不再需要
  // 硬抛错：超预算的中文长回复会被优雅裁剪而非整轮静默失败。
  const transcript = buildTranscript(
    session,
    config.maxRecentTurns ?? 3,
    config.maxTranscriptChars,
    config.maxInputBytes,
    config.contextSummaryEnabled ?? true,
    config.contextSummaryChars ?? 1500,
  );
  if (transcript === undefined) {
    throw new Error('dsh-suggest-ghost: session has no model-visible transcript to suggest from');
  }
  const probe = probeDeploymentRoute(ctx);
  const route = routeOf(session, config, probe.route, probe.reason ?? undefined);
  // 语言判定：指定模式直接使用用户选择的语言；自动模式才走加权推断。
  // 证据取 evidencePairs（未经输入预算裁剪），不取 transcript.pairs——见其注释。
  let language: string;
  if (languageMode && languageMode !== 'auto') {
    language = LANGUAGE_NAMES[languageMode] ?? 'English';
  } else {
    language = suggestionLanguage(transcript.evidencePairs, uiLocale, uiLocaleWeight, lastLanguage);
  }
  const builtinSystem = systemPrompt(config.maxSuggestionChars, language);
  // 用户填了 `suggestionPrompt` 就按模板展开，留空 ⇒ `resolveSystemPrompt` 原样返回
  // `builtinSystem`（同一个字符串引用，不是拷贝后再相等），所以默认形态与今天逐字相同。
  const system = resolveSystemPrompt(config.suggestionPrompt, builtinSystem, {
    language,
    maxChars: config.maxSuggestionChars,
  });
  const usedPrompt = promptSource(config.suggestionPrompt);
  const framed = frameTranscript(transcript.pairs);
  // source：0.1.7 删除了 `plugin` kind（0.1.5 有、0.1.7 无），且 0.1.7 新增的
  // `schedule` kind 在 0.1.5 不存在 —— 两代**无交集**，故取两代都有的 `user`。
  //
  // 这里 source 只用于构造一次性 LLM 请求载荷（见下方注释：请求细节不落会话日志），
  // 不参与持久化与投影，因此 `user` 的语义差异不影响任何读者。
  const messages: Message[] = [createUserMessage({
    content: [{ type: 'text', text: framed }],
    source: { kind: 'user' },
  })];
  // 请求细节（turn/seq/provider/model/maxTokens）不再写入会话日志：
  // rc.7 禁止未标记 ignorable 的自定义事件落日志，且建议经 settings `_push` 实时送达 client。

  const maxAttempts = 3;
  // #35 请求档位。`undefined` = 配置留空 = **不往请求上写 `reasoningEffort`**
  // （继承语义，判据与 {@link routeOf} 的 provider/model 同套）。
  //
  // **默认必须是留空**：档位是**按 provider 按 model** 声明的，实测 qoder-route 的
  // 18 个模型里 9 个没有 `reasoningEfforts`（efficient :456 / fast :468 / lite :427，
  // probe-llm 2026-10-21）。给这类模型带任何档位，适配器在**发请求之前**就返回
  // UNSUPPORTED_REASONING_EFFORT（实测 0-20ms 失败），而终止帧的 error 会被下面当成
  // 真实失败抛出 —— 一个非空默认值等于把整条建议路径配成「白等三轮退避、必然失败」。
  // 同理也不实现「传 off/none 关思考」：qfmodel 连 off 都被拒（profile 只声明
  // low/medium/xhigh，:487-490），只有显式声明了 off 的路由才行（如 :270 的 atria）。
  let effort = effortOf(config.suggestionReasoningEffort);
  /** 本次生成里档位是否被拒过（拒过 = 已退一档、不带档位重发）。 */
  let effortRejected = false;
  /**
   * #165：本次生成**当前**的输出预算（撞顶后放大，见 {@link escalateMaxTokens}）。
   *
   * 用可变局部量而不是每回合重读 `config.maxOutputTokens`：放大只对**这一次调用**
   * 成立，下一次回合仍从配置值起算（放大是失败降级，不是新的默认值）。
   */
  let maxTokens = config.maxOutputTokens;
  /**
   * #165：本次生成里放大**发生过几次**（0 = 没放大过）。
   *
   * 不再是布尔闸门（那是「只放大一次」的旧设计，实测 1024 救不回重推理模型，
   * 见 {@link escalateMaxTokens} 上方那张表）。现在放大**可以连续发生**，
   * 上界由 `ceiling` 与倍数结构地给出（默认 1024 恰好 2 步：1024→2048→4096）。
   *
   * 仍然记次数而**不靠 `attempt -= 1` 的次数算术**：次数算术下多一条 `continue`
   * 就等于死循环，而这种失控的形态是「一直烧 token 却不出建议」。这个计数器只用于
   * 观测（`maxTokensEscalated` 画像字段与留痕），**不参与**是否继续放大的判定；
   * 判定只看 `escalateMaxTokens` 的返回值是否严格大于当前预算。
   */
  let maxTokensEscalationCount = 0;
  // 用 while 而不是 for：档位被拒后的那次重发**不占用常规重试预算**（下面那处
  // `attempt -= 1`），它不是瞬时故障的再一次尝试，而是同一次调用的退一档重发。
  let attempt = 0;
  while (attempt < maxAttempts) {
    attempt += 1;
    // 每次尝试独立截止时间：timeoutMs 是「单次调用」预算而非三次总和。
    using callDeadline = deadline(signal, config.timeoutMs, SUGGEST_TIMEOUT_CODE);
    const options: GenerateOptions = deepFreeze({
      provider: route.provider,
      model: route.model,
      messages,
      system,
      maxTokens,
      sessionId: session.id,
      signal: callDeadline.signal,
      // 条件展开而不是写 `reasoningEffort: effort`：不传时这个键必须**不存在**。
      // 留一个 `undefined` 在对象上，下游 `callConfigEquals` 与适配器看到的仍是「带档位」。
      ...(effort === undefined ? {} : { reasoningEffort: effort }),
    });
    // 每次尝试一份新画像：首块延迟的起点是**本次尝试**，重试不把第一次的慢首块
    // 记到第二次头上；`attempts_outer` 记的是第几次**外层**尝试收的口（路由内部自己重放
    // 的那一次观测不到，也不算在这里）。
    const metrics = createStreamMetrics(effortLabel(effort));
    metrics.attempts = attempt;
    metrics.effortRejected = effortRejected;
    metrics.maxTokensEscalated = maxTokensEscalationCount > 0;
    metrics.maxTokensEscalationCount = maxTokensEscalationCount;
    metrics.maxTokens = maxTokens;
    const attemptStartedAt = Date.now();
    try {
      callDeadline.signal.throwIfAborted();
      const assembler = new BlockAssembler();
      // 本次尝试内的原始正文累计（**每次尝试重置**：退一档重发不能把上一次的半截文本
      // 混进这一次的帧里，否则帧序列就不再是终态结果的前缀了）。
      let rawText = '';
      for await (const chunk of llm.stream(options)) {
        callDeadline.signal.throwIfAborted();
        observeChunk(metrics, chunk, attemptStartedAt, Date.now());
        if (onTextDelta !== undefined && chunk.type === 'text-delta') {
          rawText += chunk.text;
          onTextDelta(rawText);
        }
        assembler.push(chunk);
      }
      callDeadline.signal.throwIfAborted();
      const terminalError = finishError(assembler.finish);
      if (terminalError !== undefined) throw terminalError;
      const blocks = assembler.blocks();
      if (blocks.some(block => block.type === 'tool-call')) {
        throw new Error('dsh-suggest-ghost: suggestion output must contain text only');
      }
      const text = blocks
        .filter((block): block is Extract<(typeof blocks)[number], { type: 'text' }> => block.type === 'text')
        .map(block => block.text)
        .join(' ');
      const cleaned = cleanSuggestion(text);
      if (cleaned.length === 0 || shouldFilterSuggestion(cleaned)) {
        // 无建议 = 正常态，不是失败（所以不走 traceFault，走常规耗时行的 outcome）。
        // 归因就在这里分叉：模型一个字没吐 = `empty`（指向提示词/档位/路由）；
        // 吐了但净化/过滤链丢掉 = `filtered`（指向 sanitize 那一侧）。原注释声称
        // 这里有「归因日志」而代码里一个字都没有，#39 就是把它兑现。
        metrics.outcome = text.trim().length === 0 ? 'empty' : 'filtered';
        return { suggestion: undefined, language, metrics, promptSource: usedPrompt };
      }
      const { text: suggestion, truncated } = sanitizeSuggestion(cleaned, config.maxSuggestionChars);
      const suggested: SuggestGhostSuggested = {
        version: 1,
        turn,
        baseSeq: transcript.baseSeq,
        text: suggestion,
        truncated,
        acceptKey: config.acceptKey ?? 'Tab',
        // 帧语义：本期宿主一次生成只出一帧，即终帧（frame 从 1 起，见 domain.ts）。
        frame: 1,
        final: true,
      };
      metrics.outcome = 'ok';
      return { suggestion: suggested, language, metrics, promptSource: usedPrompt };
    } catch (error) {
      // 外部中止（新回合取代 / 卸载）不重试。
      if (signal.aborted) throw error;
      // **失败即降级一次**（lead 在 #35 上定的判据）：档位不被这个模型支持时，
      // 当场撤掉档位、立刻重发一次不带档位的请求，不退避、不进常规重试链
      // （`attempt -= 1` 把刚才那次还回去）。插件无法预知模型声明了哪些档位，
      // 所以这条路只能靠「试了再说」，但只试一档、只多一次请求。
      if (isUnsupportedEffort(error) && effort !== undefined) {
        effort = undefined;
        effortRejected = true;
        attempt -= 1;
        continue;
      }
      // **撞顶即放大**（#165 方案 (a)，与上面那条同族、同一形状）：预算被推理
      // 文本吃光时，当场把 `maxTokens` 放大并立刻重发，不退避、不进常规重试链
      // （`attempt -= 1` 把刚才那次还回去）。判据只认 code（{@link isMaxTokensStop}），
      // 不认报文。
      //
      // 放大**可以连续发生**（如 512→1024→2048→4096；默认 1024 起为 1024→2048→4096）：
      // 实测 1024 这一跳救不回重推理
      // 模型，见 {@link escalateMaxTokens} 上方那张表。终止由 `escalateMaxTokens`
      // 的两条停止条件结构地保证（到 ceiling 不放、放大后必须严格大于当前），
      // 不需要额外的次数常数。
      if (isMaxTokensStop(error)) {
        const bigger = escalateMaxTokens(maxTokens);
        if (bigger !== undefined) {
          maxTokens = bigger;
          maxTokensEscalationCount += 1;
          attempt -= 1;
          continue;
        }
      }
      // 最后一次尝试失败则原样抛出。
      if (attempt >= maxAttempts) throw error;
      await backoff(signal, 1200 * attempt);
    }
  }
  /* v8 ignore next 2 -- 循环内必然 return 或 throw，此处仅满足类型收窄 */
  throw new Error('dsh-suggest-ghost: suggestion generation exhausted retries');
}

/**
 * 为草稿停顿生成行内续写。模型产出空或不合格回复 = 无续写（静默返回 undefined），
 * 真实失败抛错。
 *
 * 与 `generateSuggestion` 的关键差异：
 * 1. 输入是草稿文本（非会话转录），可选附带少量上下文（最近 2 轮）
 * 2. 重试更少（maxAttempts 2，退避 800ms）——续写是低延迟交互，不值得长时间重试
 * 3. 过滤更轻（`shouldFilterCompletion` 不过滤问句/助手口吻——续写语境下合理）
 * 4. 剥除草稿回声（模型有时会复述草稿再续写）
 */
export async function generateCompletion(
  ctx: Context,
  config: Config,
  session: Session,
  draft: string,
  signal: AbortSignal,
  uiLocale?: string,
  languageMode?: string,
  uiLocaleWeight?: number,
  lastLanguage?: string,
): Promise<{
  text: string | undefined;
  language: string;
  metrics: StreamMetrics;
  /** 本轮发给模型的提示词是哪份，语义同 `generateSuggestion` 的同名返回字段。 */
  promptSource: PromptSource;
}> {
  signal.throwIfAborted();
  // 同 `generateSuggestion`：服务只取一次（Gitea #219）。
  const llm = liveService(() => ctx.llm);
  if (llm === undefined) throw new Error('dsh-suggest-ghost: llm service unavailable (fiber disposed)');
  const startedAt = Date.now();
  const probe = probeDeploymentRoute(ctx);
  const route = routeOf(session, config, probe.route, probe.reason ?? undefined);
  // 语言判定：指定模式直接使用用户选择的语言；自动模式才走加权推断。
  // 注意：草稿目前**没有**参与语言推断（只传历史证据对）——「中文会话里打英文草稿
  // 被判成中文续写」是已知缺口，另开条目修，不在本改动里混做。
  // 续写的上下文上限（Gitea #190）。这里**一直是** `min(转录字符预算, 2000)`，
  // 只是第二个操作数过去是裸魔数 ⇒ 用户把「转录字符预算」调到 50000，续写仍恒定只带
  // 约 3 条消息，而设置页那句「送进模型的对话记录最多多长」承诺的是别的东西。
  //
  // 语义选**min 保留、第二个操作数可配**，不是"直接换成新键"：
  //  - 默认 2000 ⇒ `min(maxTranscriptChars, 2000)` 与今天**逐字节相同**，包括
  //    `maxTransChars=1000` 这种把它调到 2000 以下的既有配置（换成新键会让这类用户
  //    的续写上下文悄悄变大，那是拿"修文案"换行为变化）；
  //  - 想放宽的人有明确的口子，且两道上界的优先级在卡片说明里写清。
  // 为什么这道上限本身要存在：续写跑在用户停手等待的路径上（`inlineDelayMs` 默认 100ms），
  // 上下文越长首块延迟越高 —— 与 `COMPLETION_DEADLINE_MS`、`completionReasoningEffort`
  // 是同一族延迟保护。所以它该是"看得见的默认值"，不是"看不见的天花板"。
  const completionContextChars = Math.min(
    config.maxTranscriptChars,
    config.completionContextChars ?? DEFAULT_COMPLETION_CONTEXT_CHARS,
  );
  const transcript = buildTranscript(
    session,
    config.maxRecentTurns ?? 3,
    completionContextChars,
    config.maxInputBytes,
    config.contextSummaryEnabled ?? true,
    config.contextSummaryChars ?? 1500,
  );
  const pairs = transcript?.pairs ?? [];
  let language: string;
  if (languageMode && languageMode !== 'auto') {
    language = LANGUAGE_NAMES[languageMode] ?? 'English';
  } else {
    // 与 suggest 路径同源：语言证据取未经输入预算裁剪的窗口对。
    language = suggestionLanguage(
      transcript?.evidencePairs ?? [], uiLocale, uiLocaleWeight, lastLanguage,
    );
  }
  const inlineMaxChars = config.inlineMaxChars ?? 160;
  const builtinSystem = inlinePrompt(inlineMaxChars, language);
  // 同 `generateSuggestion`：留空逐字不变，填了按模板展开。读的是 `completionPrompt`，
  // 与建议路径分键（口径与 `completionReasoningEffort` 一致）。
  const system = resolveSystemPrompt(config.completionPrompt, builtinSystem, {
    language,
    maxChars: inlineMaxChars,
  });
  const usedPrompt = promptSource(config.completionPrompt);
  // 用户消息：先附少量上下文（若有），再附草稿。
  const contextBlock = pairs.length > 0
    ? `Recent conversation context:\n${frameTranscript(pairs)}\n\n`
    : '';
  const userText = `${contextBlock}Current draft (in-progress text):\n${redactSecrets(draft)}`;
  const messages: Message[] = [createUserMessage({
    content: [{ type: 'text', text: userText }],
    source: { kind: 'user' },
  })];

  const maxAttempts = 2;
  // 档位通路同 generateSuggestion（默认留空 = 不传；被拒则退一档重发、不占重试预算），
  // 只是读的是 completionReasoningEffort——续写在用户停手等待的路径上，更慢不起。
  let effort = effortOf(config.completionReasoningEffort);
  let effortRejected = false;
  // #165：撞顶放大，两条 generation 路径各自算自己的预算。续写**没有独立预算键**
  // （它读的也是 `config.maxOutputTokens`，本轮已复核），所以起点同建议；但放大的
  // 计数与上限判定都各自独立——一次建议撞顶不该消耗续写的放大机会。
  let maxTokens = config.maxOutputTokens;
  /** 同 `generateSuggestion`：放大发生的次数（观测用，不参与放不放的判定）。 */
  let maxTokensEscalationCount = 0;
  let attempt = 0;
  while (attempt < maxAttempts) {
    attempt += 1;
    using callDeadline = deadline(signal, config.timeoutMs, SUGGEST_TIMEOUT_CODE);
    const options: GenerateOptions = deepFreeze({
      provider: route.provider,
      model: route.model,
      messages,
      system,
      maxTokens,
      sessionId: session.id,
      signal: callDeadline.signal,
      ...(effort === undefined ? {} : { reasoningEffort: effort }),
    });
    const metrics = createStreamMetrics(effortLabel(effort));
    metrics.attempts = attempt;
    metrics.effortRejected = effortRejected;
    metrics.maxTokensEscalated = maxTokensEscalationCount > 0;
    metrics.maxTokensEscalationCount = maxTokensEscalationCount;
    metrics.maxTokens = maxTokens;
    const attemptStartedAt = Date.now();
    try {
      callDeadline.signal.throwIfAborted();
      const assembler = new BlockAssembler();
      for await (const chunk of llm.stream(options)) {
        callDeadline.signal.throwIfAborted();
        observeChunk(metrics, chunk, attemptStartedAt, Date.now());
        assembler.push(chunk);
      }
      callDeadline.signal.throwIfAborted();
      const terminalError = finishError(assembler.finish);
      if (terminalError !== undefined) throw terminalError;
      const blocks = assembler.blocks();
      if (blocks.some(block => block.type === 'tool-call')) {
        throw new Error('dsh-suggest-ghost: completion output must contain text only');
      }
      const raw = blocks
        .filter((block): block is Extract<(typeof blocks)[number], { type: 'text' }> => block.type === 'text')
        .map(block => block.text)
        .join(' ');
      const text = sanitizeCompletion(raw, draft, inlineMaxChars);
      if (text === undefined) {
        // 同 generateSuggestion：空回复与「被净化链丢掉」必须分成两种 outcome。
        // 判据是**送进净化链之前的原文**：原文就没有字 = empty；有字而净化后没了
        // （stripDraftEcho 裁空、形态兜底拦下）= filtered。`sanitizeCompletion` 本身
        // 不区分这两者，也不该区分——区分它是留痕层的职责。
        metrics.outcome = raw.trim().length === 0 ? 'empty' : 'filtered';
        return { text: undefined, language, metrics, promptSource: usedPrompt };
      }
      metrics.outcome = 'ok';
      return { text, language, metrics, promptSource: usedPrompt };
    } catch (error) {
      if (signal.aborted) throw error;
      // 失败即降级一次：撤档位、立刻重发，不退避、不占重试预算。
      if (isUnsupportedEffort(error) && effort !== undefined) {
        effort = undefined;
        effortRejected = true;
        attempt -= 1;
        continue;
      }
      // #165 撞顶即放大（判据、上限与建议路径同源：`isMaxTokensStop` +
      // `escalateMaxTokens`；两处**共用同一个函数**是刻意的，分开写必然漂）。
      // 与建议路径一样可以连续放大到 ceiling（实测 1024 救不回重推理模型）。
      if (isMaxTokensStop(error)) {
        const bigger = escalateMaxTokens(maxTokens);
        if (bigger !== undefined) {
          maxTokens = bigger;
          maxTokensEscalationCount += 1;
          attempt -= 1;
          continue;
        }
      }
      if (attempt >= maxAttempts) throw error;
      await backoff(signal, 800 * attempt);
    }
  }
  /* v8 ignore next 2 -- 循环内必然 return 或 throw，此处仅满足类型收窄 */
  throw new Error('dsh-suggest-ghost: completion generation exhausted retries');
}

export { PROJECTION_KEY };
