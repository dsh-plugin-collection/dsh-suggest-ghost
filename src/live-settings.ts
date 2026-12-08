/**
 * 用户可调项的实时读值（Gitea #19 遗留段）。
 *
 * ## 为什么需要这一层
 *
 * host 的 `apply(ctx, config)` 里 `resolved = resolveConfig(config)` 是**首次解析
 * 产物的深冻结快照**：`resolveConfig` 当场用 `readVolatile` 把 volatile 引用读成
 * 裸值再 `deepFreeze`。内核之后每次配置写入走
 * `configEditor.edit → mergeLayers → 重解析`，替换的是 fiber 持有的**新** config
 * （新引用），旧引用不回填——于是用户在设置页改 `inlineEnabled` / 阈值，运行中的
 * 进程读 `flattenConfig(resolved)` 仍是 boot 值，重启才生效（#19 现象）。
 *
 * `settings` 服务的 `describe()` 每次现读 `entry.fiber.config` 并用 `plainConfig`
 * 展开 volatile，是插件内唯一可靠的实时值来源（与已修的 `readOps` 同一依据，
 * commit 8d5918e）。本模块把「`describe()` 的 `row.value` → `FlatConfig` 覆盖值」
 * 与「缓存 / 失效」两件事抽成纯函数 + 纯状态机，host 只做接线，smoke 可直接驱动。
 *
 * ## `_ops` / `_push` 不是设置项
 *
 * 这两个字段是 volatile **传输载体**（`_ops`：client→host 热度操作队列；
 * `_push`：host→client 推送载荷——见 settings.ts 的 `SuggestGhostSettings` 与
 * domain.ts 的 `HotnessOp`）。它们和真设置项一样标了 `.volatile()`，所以
 * `describe()` 的 `row.value` 里**必然混着**它们。若整份 spread 进 effective()，
 * JSON 字符串会被当成配置值读走。这里用**白名单**挡在外面：覆盖值只按
 * `SETTING_SPECS`（= `keyof FlatConfig` 全集）逐键取，而 `_ops` / `_push` 不是
 * `FlatConfig` 的键——类型层成立，另加一条加载期不变量兜住绕过类型的改法。
 *
 * ## 依赖形状
 *
 * 只有 `import type`：`generate.ts` 用了 `using` 声明，
 * `node --experimental-strip-types` 剥不动它（smoke 直接导会在加载期炸），
 * 所以本模块不 import 它的运行时代码，合并策略由调用方注入。
 * @module dsh-suggest-ghost/live-settings
 */

import type { FlatConfig } from './generate.js';
// 注意：本模块被 `scripts/live-settings-smoke.mjs` 以 `../src/live-settings.ts` **直载**
// （Node 的 strip-only 模式不做 `.js → .ts` 回退），所以这里不许出现指向 `./hotness.js`
// 的**运行时** import——同一条坑写在 `src/hotness.ts` 的 `isIgnored` 注释里。
// 区间数字因此写在这里一份，一致性由 `scripts/hotness-cap-smoke.mjs` 第 ③ 组用
// **行为**判据钉住（49 / 10001 必须被拒，50 / 10000 必须被收），而不是靠比对文本。

/**
 * volatile 载体里**不属于设置项**的传输字段。见模块头「`_ops` / `_push` 不是设置项」。
 * `readOps` 继续按它自己的路径读这两个字段；本模块只保证它们不进 effective()。
 *
 * `_residual`（#56 的**残留格**）同样登记在这里：它是宿主自用格，客户端不读、设置页也不该
 * 看见；漏登记的后果是它会被当配置值读进 `effective()`（本模块加载期有不变量会直接抛，
 * 所以漏了会红在测试里，不会静默）。
 *
 * `_hot`（#36 建议 2 拆出的**热度格**）必须一起登记在这里：它和 `_push` 一样是
 * host→client 的 JSON 载荷、同样标了 `.volatile()`，所以 `describe()` 的 `row.value`
 * 里必然混着它。漏登记的后果不是「读不到」而是**读错**——整段 JSON 会被
 * `pickLiveSettings` 当成配置值 spread 进 effective()。下面那条加载期不变量
 * （transport 键出现在 SETTING_SPECS 里就抛）兜住绕过类型的改法，而
 * `scripts/payload-split-smoke.mjs` 把「三个载体都在白名单里」钉成断言，
 * 让这类漏登记红在测试里而不是运行时。
 */
export const TRANSPORT_KEYS: readonly string[] = Object.freeze(['_ops', '_push', '_hot', '_residual']);

/**
 * 单字段取值校验，与 `index.ts` 的 `EditableFields` schema 逐条对应：
 * `z.boolean()` → boolean；`z.string()` → string（`allowEmpty` 标记「空串合法」：
 * provider / model 的空串是「继承」语义，`acceptKey` 的 `min(1)` 则拒绝空串）；
 * `z.natural().min(n)` → 整数 + 区间。
 */
type FieldSpec =
  | { readonly kind: 'boolean' }
  | { readonly kind: 'string'; readonly allowEmpty: boolean }
  | { readonly kind: 'integer'; readonly min: number; readonly max: number };

/**
 * 区间上界：`MAX_TIMER_DELAY_MS`（dsh-timeout，2147483647）。超时字段必须卡在
 * 同一上限，否则 `deadline()` 自己抛。其他数值字段用它当「足够大的正整数上界」，
 * 顺带挡住 `Infinity` / 溢出值把生成逻辑带偏。
 */
const MAX_INT = 2_147_483_647;

const BOOL: FieldSpec = { kind: 'boolean' };
const STR = (allowEmpty: boolean): FieldSpec => ({ kind: 'string', allowEmpty });
/** 正整数（含 min）。 */
const POS = (min: number): FieldSpec => ({ kind: 'integer', min, max: MAX_INT });
/** 非负整数（0 合法 = 「不限 / 关闭该维度」）。 */
const NAT = (min: number): FieldSpec => ({ kind: 'integer', min, max: MAX_INT });
/**
 * 有界整数。热表上限用它：那道上限直接决定每次回合结束重写多大的文件，
 * 所以它必须有**上界**，不能像 `NAT` 那样放开到 `MAX_INT`。
 */
const RANGE = (min: number, max: number): FieldSpec => ({ kind: 'integer', min, max });

/**
 * 设置键表 = 「可以从 `describe().value` 读进 effective() 的字段」全集。
 *
 * 标注直接落在对象字面量上（不让它先过 `Object.freeze` 的泛型推理），于是 TS 的
 * 多余属性检查生效，两侧都卡住：
 *  - **漏键**（加了可调项没加校验）→ 报缺属性，不会静默读不到；
 *  - **多键**（把 `_ops` / `_push` 这类传输载体写进来）→ 报「不在
 *    `keyof FlatConfig` 中」——它们不是 `FlatConfig` 的键。
 * 白名单因此在类型层成立；下面另有一条同义的加载期不变量，防住绕过类型的改法。
 */
const SETTING_SPECS: Record<keyof FlatConfig, FieldSpec> = {
  // —— 生成策略（同样标了 .volatile()，设置页可改）——
  maxInputBytes: POS(1),
  maxOutputTokens: POS(1),
  timeoutMs: POS(1),
  maxRecentTurns: POS(1),
  maxTranscriptChars: POS(1),
  maxSuggestionChars: POS(1),
  contextSummaryEnabled: BOOL,
  contextSummaryChars: POS(100),
  provider: STR(true),
  model: STR(true),
  // —— 开关与阈值（#19 现象的主体）——
  llmEnabled: BOOL,
  // #227：不生成建议的项目目录（默认空串 = 不排除任何人）。
  // `STR(true)` —— 空串是**合法值**（「清空回不排除」），用 `STR(false)` 会让那个动作
  // 写不进去并回落 boot 值，正是 #19 的形态。不在这里做格式校验：解析与归一化在
  // `audience-scope.ts`，那边才有离线判据（两处判据迟早分叉）。
  llmExcludeCwd: STR(true),
  // #47：会话路由继承开关（默认关）。不登记就写不进、也读不出。
  inheritSessionRoute: BOOL,
  // 流式投递（#108，默认关）。这是**配置键**，不是 volatile 载体格 ⇒ 不进 TRANSPORT_KEYS；
  // 但必须在这里登记，否则 SETTING_SPECS 的 Record<…keyof Config…> 编译期就红
  // （类型面逼着两份真相同步，这正是它该有的样子）。
  streamingDelivery: BOOL,
  // 生成中指示（两个独立开关）。漏登记的后果就是 #19 那一类：设置页改了、describe()
  // 读了、pickLiveSettings 把它当非设置键丢弃，生效值永远停在 boot 快照。
  caretGlowEnabled: BOOL,
  boxGlowEnabled: BOOL,
  inlineEnabled: BOOL,
  inlineDelayMs: POS(100),
  inlineMinChars: POS(1),
  inlineMaxChars: POS(1),
  // 续写上下文字符上限（Gitea #190）。漏登记的后果就是 #19 那一类：设置页改了、
  // describe() 读到了、`pickLiveSettings` 把它当非设置键丢弃 ⇒ 生效值永远停在 boot 快照。
  // 而这一项的"改了不生效"尤其难查：它的默认值恰好等于那道裸魔数，看起来"本来就是对的"。
  completionContextChars: POS(1),
  historyEnabled: BOOL,
  historyCrossSession: BOOL,
  historyMaxEntries: NAT(0),
  // 区间与 `index.ts` 的 zod schema、`hotness.ts` 的兜底三处必须同值，
  // 判据钉在 scripts/hotness-cap-smoke.mjs（不一致的后果是「设置页能填进去、读回来被拒」）。
  hotnessMaxEntries: RANGE(50, 10000),
  historyMinChars: POS(1),
  wordAccept: BOOL,
  acceptKey: STR(false),
  // 键位三兄弟（本单）。`STR(false)` = 空串非法，与 `acceptKey` 同款：空白 spec 会让
  // `keyspec.ts` 的 `specMatches` 认不出主键、这一格永不命中（静默不生效），
  // 宁可在读值这一步丢弃回落默认。
  // ⚠️ `dismissKey` 是**唯一**用 `STR(true)` 的键位项：它的空串是合法值
  // （= 本插件不接管关闭动作，提示行也不再写「Esc 关闭」），当成缺失丢掉就等于
  // 把用户明确表达的「关掉这个功能」还原成默认键。
  // 漏登记的后果就是 #19 那一类：设置页改了、describe() 读了、`pickLiveSettings`
  // 把它当非设置键丢弃、生效值永远停在 boot 快照。集合比对钉在
  // `scripts/keybinding-registration-smoke.mjs`。
  localAcceptKey: STR(false),
  wordAcceptKey: STR(false),
  dismissKey: STR(true),
  // 本单：「别再给我补这句」的键。与 `dismissKey` 同一条判据 —— 空串是**合法值**
  // （= 不接管这个动作），用 `STR(false)` 会把用户明确表达的「关掉」还原成默认键。
  forgetKey: STR(true),
  // #157：键位提示开关。与 `wordAccept` 同族（纯客户端展示开关），进同样的 spec 表。
  showKeyHint: BOOL,
  showFailureNote: BOOL,
  // #127 重出。**只有这两键是配置项**：上限与冷却是安全边界、钉成常量
  // （`src/regen.ts` 顶部写了为什么不做成可配项，判据同 `COMPLETION_DEADLINE_MS`）。
  // `STR(false)` = 空串非法，与 `acceptKey` 同款：空白 spec 会让 `keyspec.ts` 的
  // `specMatches` 认不出主键、这一支永不命中（静默不生效），宁可在读值这一步丢弃回落默认。
  // 漏登记的后果就是 #19 那一类：设置页改了、describe() 读了、`pickLiveSettings`
  // 把它当非设置键丢弃、生效值永远停在 boot 快照。
  regenEnabled: BOOL,
  regenKey: STR(false),
  languageMode: STR(true),
  uiLocaleWeight: NAT(0),
  // 推理档位（#35）：`allowEmpty: true` —— 空串是「不传 = 继承路由默认档位」的合法
  // 值，与 provider/model 同一套判据（见 generate.ts 的 effortOf / routeOf）。这里不
  // 校验档位 id：适配器才是档位的权威，不支持的 id 由 dsh-llm 抛
  // UNSUPPORTED_REASONING_EFFORT，生成侧已按「撤档位重发」兜底并留痕。
  // 漏登记这两个键的后果就是 #19 那一类：设置页改了、describe() 读了、但
  // pickLiveSettings 把它当非设置键丢弃，生效值永远停在 boot 快照。
  suggestionReasoningEffort: STR(true),
  completionReasoningEffort: STR(true),
  // 提示词模板（Gitea #182）。`STR(true)`：空串是**合法值**（= 内置模板），
  // 用 `STR(false)` 会让用户在设置页「清空回内置」被丢弃并回落 boot 值——那正是 #19 的形态。
  // 漏登记的后果同样是 #19 那一类：describe() 读到了、`pickLiveSettings` 当非设置键丢掉、
  // 生效值永远停在 boot 快照。长度上限在 schema（`index.ts` 的 `.max(PROMPT_MAX_CHARS)`），
  // 这里不重复判：两份上限迟早分叉，而校验失败在这条路径上是「丢弃该键」= 静默回退。
  suggestionPrompt: STR(true),
  completionPrompt: STR(true),
};
Object.freeze(SETTING_SPECS);

/** 本模块认得的全部设置键（诊断与测试用；等于 `keyof FlatConfig`）。 */
export const SETTING_KEYS: readonly (keyof FlatConfig)[] = Object.freeze(
  Reflect.ownKeys(SETTING_SPECS) as (keyof FlatConfig)[],
);

// 加载期不变量：传输载体绝不能出现在设置键表里。只有人绕过类型把 `_ops`/`_push`
// 塞进 SETTING_SPECS 才可能触发，那是必须立刻暴露的编码错误（它会把 JSON 载荷当
// 配置值读进 effective()），所以直接抛而不是等运行时发现。
for (const key of TRANSPORT_KEYS) {
  if (Object.hasOwn(SETTING_SPECS, key)) {
    throw new Error(`dsh-suggest-ghost: transport field "${key}" must not be a setting key`);
  }
}

/**
 * 展开一个可能仍是 volatile 引用的值。
 * `describe()` 内部的 `plainConfig()` 已经把引用展开成裸值，但回退路径（直接读
 * 插件自己的 config 对象）与不同内核代次可能仍给到 `{ get() }`，这里统一兜住。
 */
function plain(value: unknown): unknown {
  if (value !== null && typeof value === 'object') {
    const getter = (value as { get?: unknown }).get;
    if (typeof getter === 'function') return (getter as () => unknown).call(value);
  }
  return value;
}

/** 按 spec 校验：通过返回裸值，否则 undefined（= 丢弃，交调用方回落）。 */
function coerce(value: unknown, spec: FieldSpec): unknown {
  const raw = plain(value);
  switch (spec.kind) {
    case 'boolean':
      return typeof raw === 'boolean' ? raw : undefined;
    case 'string':
      if (typeof raw !== 'string') return undefined;
      // allowEmpty=false（acceptKey）：空串 = 未填 → 丢弃后回落 boot 值。
      return spec.allowEmpty || raw.trim().length > 0 ? raw : undefined;
    case 'integer': {
      if (typeof raw !== 'number' || !Number.isFinite(raw) || !Number.isInteger(raw)) {
        return undefined;
      }
      return raw >= spec.min && raw <= spec.max ? raw : undefined;
    }
    default:
      return undefined;
  }
}

/**
 * 从 `describe()` 本 ns 行的 `value` 里提炼**设置覆盖值**。
 *
 * 只产出白名单内、且校验通过的键；其余一律缺席（合并时自然回落到 boot 快照）。
 * `_ops` / `_push` 以及任何非 `FlatConfig` 键上的东西不可能出现在返回值里——因为
 * 遍历的是**键表**而不是 `row.value` 的键，传输字段天然落不进配置。
 *
 * 校验失败**丢弃该键**而不是抛：本函数在读热路径上被调用，一个手改坏的 patch
 * 不该让 host 崩，也不该让建议功能整体失效。
 * @param rowValue - `row.value`（形状不可信：可能是 null / 数组 / 引用形态）。
 */
export function pickLiveSettings(rowValue: unknown): Partial<FlatConfig> {
  const source = plain(rowValue);
  if (source === null || typeof source !== 'object' || Array.isArray(source)) return {};
  const box = source as Record<string, unknown>;
  const picked: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(SETTING_SPECS) as [keyof FlatConfig, FieldSpec][]) {
    // 键缺席 = 内核这行没给这一项（老代次 / 未渲染）：不覆盖，交合并回落 boot 值。
    if (!Object.hasOwn(box, key)) continue;
    const value = coerce(box[key], spec);
    if (value !== undefined) picked[key] = value;
  }
  return picked as Partial<FlatConfig>;
}

/**
 * 从 `describe()` 的返回值里取本 ns 的 `row.value`。
 * 容忍两种形状：直接数组（0.1.7 服务端 `describe(): SettingsNamespaceView[]`）与
 * `{ namespaces: [...] }` 包装（远端 / 代理层）。读不到返回 undefined。
 */
export function pickNamespaceValue(described: unknown, ns: string): unknown {
  return pickNamespaceRow(described, ns)?.value;
}

/** 同上，但返回整行（要看 `revision` 时用）。行不存在 → undefined。 */
export function pickNamespaceRow(
  described: unknown,
  ns: string,
): { readonly value?: unknown; readonly revision?: number } | undefined {
  const envelope = plain(described) as { readonly namespaces?: unknown } | unknown;
  const rows = Array.isArray(envelope)
    ? envelope
    : Array.isArray((envelope as { readonly namespaces?: unknown })?.namespaces)
      ? ((envelope as { readonly namespaces: readonly unknown[] }).namespaces)
      : [];
  for (const candidate of rows) {
    const row = plain(candidate);
    if (row !== null && typeof row === 'object' && (row as { ns?: unknown }).ns === ns) {
      return row as { value?: unknown; revision?: number };
    }
  }
  return undefined;
}

/** 一次刷新的诊断结果（host 接 console/logger；纯缓存本身不打日志，保持可单测）。 */
export interface LiveRefreshInfo {
  /** 本次是否拿到权威实时值。false = describe 未注入 / 抛异常 / 无本 ns 行。 */
  readonly ok: boolean;
  /** 应用了多少个键（0 也可能 ok=true：实时视图与 boot 无差异仍是权威值）。 */
  readonly applied: number;
  /** 本 ns 行的 revision（describe 未给出时 undefined）。 */
  readonly revision: number | undefined;
  /** 失败原因（仅 ok=false）。 */
  readonly reason?: 'describe-threw' | 'row-missing';
  /** describe 抛出的异常文本（仅 describe-threw）。 */
  readonly error?: string;
}

export interface LiveSettingsOptions {
  /** 本插件的 settings 命名空间（= Loader 条目 id）。 */
  readonly ns: string;
  /**
   * 现读 `settings.describe()` 的结果。返回 undefined（服务未注入）或抛异常都安全：
   * 读源把它降级成「没有权威实时值」，继续用上一次快照 / boot 默认层，绝不让 host 崩。
   */
  readonly readDescribe: () => unknown;
  /**
   * 合并策略：把覆盖值合进 boot 默认层。默认浅合并；host 注入
   * `settings.mergeLiveConfig`（内部走 `effectiveConfig`），以保留「provider/model
   * 留空 = 继承主请求路由」的既有语义，并让「实时清空路由对」生效。
   */
  readonly merge?: (boot: FlatConfig, override: Partial<FlatConfig>) => FlatConfig;
  /** 每次刷新的诊断回调（成功与失败都调）。 */
  readonly onRefresh?: (info: LiveRefreshInfo) => void;
  /** 时钟注入（smoke 用假时钟验证 TTL 兜底）。 */
  readonly now?: () => number;
  /**
   * 事件丢失兜底的 TTL（毫秒）：距上次刷新超过它，下一次读重新 describe 一次。
   * `Infinity` = 关掉兜底，完全依赖 `invalidate()`。默认 5000。
   */
  readonly staleAfterMs?: number;
}

export interface LiveSettingsReader {
  /**
   * 当前**覆盖值**（`describe()` 提炼结果；无权威实时值时为空对象）。
   * 命中缓存时零成本：不碰 describe()，且返回同一引用。
   */
  current(): Partial<FlatConfig>;
  /** 合并后的生效配置（按覆盖值身份记忆化：同值不重建，引用稳定）。 */
  snapshot(boot: FlatConfig): FlatConfig;
  /** 标脏：`settings/document-updated(ns)` 事件里调用，下一次读现取。 */
  invalidate(): void;
  /** 最后一次成功刷新的 revision（从未成功时 undefined）。 */
  revision(): number | undefined;
  /** 累计现读 describe() 的次数（smoke 用它验证热路径成本上界）。 */
  refreshCount(): number;
  /**
   * **本次刷新代**里 `describe()` 的原始结果（与 {@link LiveSettingsReader.current}
   * 共用同一份缓存 ⇒ 同一代只 describe 一次）。
   *
   * 存在的理由（Gitea #231 B）：传输载体 `_ops` / `_push` / `_hot` / `_residual`
   * 的读面（`index.ts` 的 `readChannel`）本来各自 `describe()` 一遍——启动期连续读
   * 5 次就是 5 次全档遍历（本机 profile 约 26k–34k 字符 / 58 个命名空间）。让它们
   * 与 `effective()` 共用同一代的结果之后，「一次推送 / 一次事件处理至多一次
   * describe()」才成为可断言的不变量，而不是靠调用点自律。
   *
   * **新鲜性由刷新代保证，不由这个返回值保证**：`invalidate()`（`document-updated`
   * 事件、以及我们自己写成功之后的标脏）会开新的一代，下一次读先现 describe 再取
   * 行——所以刚写进 `_ops` 的新载荷不会被上一代的结果吃掉。这正是 #19 与「complete
   * 永远到不了宿主」那条故障形态的防线：本函数**绝不允许**退化成「宁可能陈旧的
   * 缓存」。
   *
   * 服务未注入 / describe 抛异常时返回 `undefined`（调用方自行回退，见 readChannel）。
   */
  describeOnce(): unknown;
  /**
   * 我们**自己发起**的一笔 `settings.update`（写传输载体）**成功之后**调用一次。
   *
   * 为什么不直接在写成功之后 `invalidate()`：真实内核里 `update → write →
   * configEditor.edit(回调里 describe())`，那次 describe() 自己就 emit 了
   * `settings/document-updated`，我们的 handler 随即 `invalidate()` 并回读——写成功
   * 之后的无条件标脏只会**多开一代**、多付一次全档遍历，却没换来任何新鲜性。
   *
   * 但也不能把「内核会 emit」当成我们的保证（那是别人的实现细节）。所以这里置一个
   * 标记：**下一次读**若发现「这一代还没有现读过」就自己补一次。两种情形都对——
   * 内核确实 emit 了 ⇒ 那次 emit 触发的重读会顺手撤掉标记，不多花一次；内核没 emit
   * （另一代 / 另一实现）⇒ 我们**自己**补这一次，写前的旧载荷绝不留到下一次消费。
   *
   * 标记打在 `settings.update` **成功之后**（不是发起时）：写在途期间的 describe 可能
   * 早于落盘，用它来撤标记就等于承认一份写前的值——那样 `_ops` 会读到旧载荷。
   */
  noteWrite(): void;
}

/** 空覆盖值常量：未注入 / 失败时返回它，调用方 `merge` 后等价于 boot 视图。 */
const NO_OVERRIDE: Partial<FlatConfig> = Object.freeze({});

/**
 * `describeOnce()` 在一次读里最多愿意走几代（Gitea #231 B）。
 *
 * 为什么要有上界：`describe()` 在真实内核里会**同步 emit** `settings/document-updated`
 * （`dsh-settings` 的 `describe()` 里 `previous.raw !== raw` 那一支），我们的 handler
 * 又会 `invalidate()` 并回读——于是一次 `describeOnce()` 可能被推进到下一代、再
 * describe 一次。正常路径一拍就收敛（describe 返回前就已把 `revisions` 更新，
 * 嵌套那次 raw 不再变 ⇒ 不再 emit），但这是**别人实现细节**决定的东西，不能靠它
 * 兜住一个无界递归。到上界就返回最后那份并把它标成不干净（下一次读重取），
 * 绝不把旧代当权威源。
 */
const DESCRIBE_ONCE_MAX_ATTEMPTS = 3;

/** 浅合并（调用方不给 merge 策略时用）。 */
function shallowMerge(boot: FlatConfig, override: Partial<FlatConfig>): FlatConfig {
  return { ...boot, ...override };
}

/** 两个覆盖值是否逐键全等（键集相同 + 每个值全等）。 */
function sameOverride(a: Partial<FlatConfig>, b: Partial<FlatConfig>): boolean {
  const keysA = Reflect.ownKeys(a) as string[];
  const keysB = Reflect.ownKeys(b) as string[];
  if (keysA.length !== keysB.length) return false;
  const boxB = b as Record<string, unknown>;
  const boxA = a as Record<string, unknown>;
  for (const key of keysA) {
    if (!Object.hasOwn(boxB, key) || boxA[key] !== boxB[key]) return false;
  }
  return true;
}

/**
 * 建一个「boot 默认层 + describe() 实时覆盖值」的读源。
 *
 * **失效语义（读这段再改调用点）**：
 *  1. *事件驱动为主*：`settings/document-updated(ns)` → `invalidate()` 标脏；
 *     **下一次读**才调用 describe() 一次。事件风暴期间 N 次标脏合并成 1 次
 *     describe()，所以成本上界是「读次数」而不是「事件次数」。
 *  2. *命中缓存零成本*：未脏且未过 TTL 时直接返回缓存对象（同一引用），既不
 *     describe() 也不新建对象——`handleComplete` 每次去抖、`statePushOf` 每次推送
 *     都要读，这是热路径。
 *  3. *TTL 兜底*（默认 5s）：监听没挂上、或内核在别的 ownerContext 上 emit 时，
 *     最迟 5s 自愈；代价是最多每 TTL 一次 describe()。
 *  4. *失败不放大*：describe() **抛异常**或**没返回本 ns 行**（服务还没注入 / 条目
 *     不在活动 profile）都**清脏**并保留上一次权威快照（初值 = boot 默认层），永不抛。
 *     清脏是为了热路径：否则「describe 正常但读不到行」会让每次读都付一次全量
 *     describe() 遍历。服务注入就位的时刻 host 在 `ctx.inject` 回调里**显式**
 *     `invalidate()`，所以实时值仍然在就位后的第一次读就到了，不用等 TTL；
 *     其余失败靠 TTL 与下一次事件重试。
 *  5. *重入保护*：`describe()` 在内核里可能同步 emit `document-updated`，回调若
 *     又读同一个源，直接拿当前缓存，不做嵌套 describe()。
 * @param options - 见 {@link LiveSettingsOptions}。
 */
export function createLiveSettings(options: LiveSettingsOptions): LiveSettingsReader {
  const describe = options.readDescribe;
  const merge = options.merge ?? shallowMerge;
  const now = options.now ?? Date.now;
  const staleAfterMs = options.staleAfterMs ?? 5_000;
  const emit = options.onRefresh;

  let override: Partial<FlatConfig> = NO_OVERRIDE;
  let lastRevision: number | undefined;
  /** 按 boot 引用记忆化的合并结果（同 boot + 同覆盖值身份 → 同一对象）。 */
  let mergedBoot: FlatConfig | undefined;
  let mergedOverride: Partial<FlatConfig> | undefined;
  let merged: FlatConfig | undefined;
  let dirty = true;
  /**
   * 「我们自己刚写过一笔设置」的标记（见 {@link LiveSettingsReader.noteWrite}）。
   *
   * 与 `dirty` 分开是因为**代价不同**：事件驱动的标脏是免费的（本来就要重读一次），
   * 而「写成功之后再补一次重读」是**加法**——真实内核里 `update()` 到写盘之间会自己
   * describe 一次并 emit，handler 随即标脏重读，再无条件标脏就是白开一代。所以这个
   * 标记只在「读的时候发现这一代还没人读过」时才转成一次现读。
   */
  let writePending = false;
  let refreshing = false;
  let refreshes = 0;
  let lastRefreshAt = Number.NEGATIVE_INFINITY;
  /**
   * 本次刷新代 `describe()` 的**原始结果**（Gitea #231 B 的「同一代只 describe 一次」）。
   *
   * 与 `override` 同生共死：`refresh()` 成功时一起写、`invalidate()` 时一起作废。
   * 分开存是必要的——`override` 是白名单提炼后的设置覆盖值，`_ops` / `_push` 这些
   * 传输载体**故意**不在里面（见模块头），而读面需要原始行。
   */
  let describedRaw: unknown;
  /** `describedRaw` 是否属于当前这一代（false = 无权威结果，调用方自行回退）。 */
  let describedFresh = false;

  /**
   * 真正现读一次，并把结果留在本代缓存里。
   *
   * 失败时**同时**把 `describedFresh` 置假：调用方拿不到上一代的行——上一代可能是
   * describe 抛异常之前那份，拿它当权威源就是「宁可能陈旧的缓存」，正是 #19 与
   * `_ops` 消费那条故障形态禁止的。
   */
  const refresh = (): void => {
    lastRefreshAt = now();
    refreshes += 1;
    let described: unknown;
    try {
      described = describe();
    } catch (error) {
      // 权威源不可用：保住现有快照，清脏停止每次读都重试（TTL / 事件会再试）。
      dirty = false;
      describedFresh = false;
      emit?.({
        ok: false,
        applied: 0,
        revision: lastRevision,
        reason: 'describe-threw',
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    const row = pickNamespaceRow(described, options.ns);
    if (row === undefined) {
      // 服务未注入（readDescribe 给回 undefined，没碰内核）/ 本条目不在活动 profile：
      // 没有权威实时值可用，清脏并保留现有快照。**注入就位的时刻 host 在 ctx.inject
      // 回调里显式 invalidate()**，所以不需要保持脏来等——反过来，若这里保持脏，
      // 「describe 正常但没有本 ns 行」会让每次读都付一次全量 describe() 遍历。
      dirty = false;
      describedFresh = false;
      emit?.({ ok: false, applied: 0, revision: lastRevision, reason: 'row-missing' });
      return;
    }
    // 原始行留下（传输载体的读面要用）：与 `override` 同一个代、同一份 describe()。
    describedRaw = described;
    describedFresh = true;
    // 这一代已经现读过 ⇒ 我们自己那笔写的新值已经在里面了，标记可以撤。
    writePending = false;
    const next = pickLiveSettings(row.value);
    lastRevision = typeof row.revision === 'number' ? row.revision : undefined;
    dirty = false;
    // 逐键等同时不换引用：同值重写（消费后清空 `_ops` 那类）不该让生效配置的
    // 身份变化，下游把它当缓存 key 用也无谓失效。
    if (!sameOverride(override, next)) override = next;
    emit?.({
      ok: true,
      applied: Reflect.ownKeys(next).length,
      revision: lastRevision,
    });
  };

  /**
   * 脏或过 TTL 才现读；重入时直接拿缓存（不做嵌套 describe）。
   * @returns 这一次读之后「本代缓存是否是权威结果」。
   */
  const ensureFresh = (): boolean => {
    if (!refreshing && (dirty || writePending || now() - lastRefreshAt >= staleAfterMs)) {
      refreshing = true;
      try {
        refresh();
      } finally {
        refreshing = false;
      }
    }
    return describedFresh;
  };

  const current = (): Partial<FlatConfig> => {
    ensureFresh();
    return override;
  };
  /**
   * 原始 describe 结果的「同一代只读一次」入口（见 {@link LiveSettingsReader.describeOnce}）。
   *
   * **它必须比 `current()` 更小心**：`current()` 读的是一个已被校验、被记忆化的
   * 覆盖值，晚一代不过是「设置生效晚一拍」；而这里读的是**传输载荷**（`_ops`），
   * 晚一代就等于「上一笔 op 被当成当前值」⇒ 判重把新载荷与旧载荷混同 ⇒ complete
   * 永远到不了宿主。所以多了一步：本代结果若在**取回它的这一拍**里被 `invalidate()`
   * 推进到了下一代（内核 `describe()` 同步 emit 就会这样），就**当场再 describe 一次**
   * 取新代的结果，最多 `DESCRIBE_ONCE_MAX_ATTEMPTS` 次。
   *
   * `dirty` 与 `describedFresh` 都表示「本代不可用」；前者的语义是「下次读重取」，
   * 后者的语义是「这一拍里已经作废」——两者分开，才分得清「本来就没取到」与
   * 「取到了但被自己的事件推翻了」。
   */
  const describeOnce = (): unknown => {
    ensureFresh();
    const observed = refreshes;
    let attempts = 0;
    while (describedFresh && refreshes === observed && dirty && attempts < DESCRIBE_ONCE_MAX_ATTEMPTS) {
      // 这一拍里被 invalidate() 推进了：本代的结果已经不是最新，现读一次再取。
      attempts += 1;
      ensureFresh();
    }
    if (!describedFresh) return undefined;
    if (dirty) {
      // 到上界仍被推进（或重入保护挡住了刷新）：**不把这份当权威源**，
      // 留给下一次读——宁可多一次 describe，也不返回一份可能陈旧的行。
      return undefined;
    }
    return describedRaw;
  };
  const snapshot = (boot: FlatConfig): FlatConfig => {
    const next = current();
    if (merged !== undefined && mergedBoot === boot && mergedOverride === next) return merged;
    merged = merge(boot, next);
    mergedBoot = boot;
    mergedOverride = next;
    return merged;
  };
  // 方法都是闭包而非 `this` 依赖：解构调用（`const { snapshot } = reader`）同样安全。
  return {
    current,
    snapshot,
    invalidate: () => {
      dirty = true;
      // 传输载体的读面与 `effective()` 共用同一代：作废必须一起作废，否则 `_ops`
      // 会读到「自己写之前」的载荷（见 describeOnce 的注释）。
      describedFresh = false;
      describedRaw = undefined;
    },
    revision: () => lastRevision,
    refreshCount: () => refreshes,
    describeOnce,
    noteWrite: () => {
      // 只置标记、**不**作废：作废会让下一读无条件多付一次 describe，而真实内核在
      // 写完到 emit 之间已经描述过一次（那一刻我们的 handler 会标脏）。标记的语义
      // 是「若这一代还没被读过，就读一次」，正好覆盖「内核没 emit」那条理论路径。
      writePending = true;
    },
  };
}
