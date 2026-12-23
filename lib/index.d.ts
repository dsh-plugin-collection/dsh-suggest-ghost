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
import z from '@deepseek-ai/schemastery';
import type { Volatile } from '@deepseek-ai/cosmokit';
import type { Context } from '@deepseek-ai/cordis';
import type { Config as GenerateConfig } from './generate.js';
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
    suggestionPrompt: Volatile<string>;
    completionPrompt: Volatile<string>;
    wordAccept: Volatile<boolean>;
    acceptKey: Volatile<string>;
    localAcceptKey: Volatile<string>;
    wordAcceptKey: Volatile<string>;
    dismissKey: Volatile<string>;
    /** 本单：「别再给我补这句」的快捷键（空串 = 不接管这个动作）。 */
    forgetKey: Volatile<string>;
    /** #157：幽灵显示时浮一行键位提示（默认开）。 */
    showKeyHint: Volatile<boolean>;
    showFailureNote: Volatile<boolean>;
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
declare const ConfigSchema: z<Schemastery.ObjectS<NoInfer<{
    /** 最终框架化用户提示的最大 UTF-8 字节数。 */
    maxInputBytes: z<number, number, "volatile-defined">;
    /** 建议生成输出令牌上限（默认 1024；推理模型需留足预算）。 */
    maxOutputTokens: z<number, number, "volatile-defined">;
    /** 辅助请求端到端截止时间（毫秒）。 */
    timeoutMs: z<number, number, "volatile-defined">;
    /** 转录尾部保留的最近完成回合数（默认 3：保留近期上下文）。 */
    maxRecentTurns: z<number, number, "volatile-defined">;
    /** 转录字符预算。 */
    maxTranscriptChars: z<number, number, "volatile-defined">;
    /** 是否启用长会话上下文摘要（默认开）：旧消息被裁剪时提取摘要保留关键信息。 */
    contextSummaryEnabled: z<boolean, boolean, "volatile-defined">;
    /** 上下文摘要最大字符数（仅 contextSummaryEnabled 时生效）。 */
    contextSummaryChars: z<number, number, "volatile-defined">;
    /** 建议可见字符上限。 */
    maxSuggestionChars: z<number, number, "volatile-defined">;
    /**
     * 显式路由对；`z.string().default('')` 而非 `min(1)`：留空表示「继承主请求
     * 最近记录的路由」。若保持必填，volatile 表单会把插件逼成「不填就不能启动」，
     * 而继承语义恰恰要求它是可选的。
     */
    provider: z<string, string, "volatile-defined">;
    model: z<string, string, "volatile-defined">;
    /**
     * #47：**是否允许继承「本会话最近一次请求的路由」，默认 false**。
     *
     * 默认必须关：开着就是这次的故障形状 —— 主会话切到一条 401 的路由，建议与停顿补全全部
     * 跟着漂过去，全线哑掉而界面上看不出来。关掉之后，未显式配置的辅助调用走**部署默认**
     * （宿主 `agentDefaultModel`），与"主会话现在用哪条"解耦。
     */
    inheritSessionRoute: z<boolean, boolean, "volatile-defined">;
    /** LLM 下一条建议开关（默认开）；关闭后每回合不再调用建议模型。 */
    llmEnabled: z<boolean, boolean, "volatile-defined">;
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
    llmExcludeCwd: z<string, string, "volatile-defined">;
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
    suggestionReasoningEffort: z<string, string, "volatile-defined">;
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
    streamingDelivery: z<boolean, boolean, "volatile-defined">;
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
    caretGlowEnabled: z<boolean, boolean, "volatile-defined">;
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
    boxGlowEnabled: z<boolean, boolean, "volatile-defined">;
    /** 是否启用历史前缀补全。 */
    historyEnabled: z<boolean, boolean, "volatile-defined">;
    /** 是否跨会话搜索历史（false = 仅当前会话）。 */
    historyCrossSession: z<boolean, boolean, "volatile-defined">;
    /** 历史补全最多参考的历史条目数（0 = 不限）。 */
    historyMaxEntries: z<number, number, "volatile-defined">;
    /** 草稿至少输入多少字符才触发历史补全（默认 2）。 */
    historyMinChars: z<number, number, "volatile-defined">;
    /**
     * 跨会话热表的条目数上限。volatile，且改了要**当场收敛**（见 onRefresh 里的 enforceCap）。
     * 区间与默认值的依据是实测，不是偏好：每条落盘 ≈362 B（真档案 2000 条 / 707 KB），
     * 而存储域每次写都是全量重写 + fsync，flush 时机是回合结束。推导写在 `src/hotness.ts`
     * 的常量上方（含 #152 之后「只落盘 count>=2」使每回合 I/O 约降 5 倍的说明）。
     */
    hotnessMaxEntries: z<number, number, "volatile-defined">;
    /** 停顿续写开关（默认开）；草稿非空且历史未命中时，停顿后由 LLM 续写。 */
    inlineEnabled: z<boolean, boolean, "volatile-defined">;
    /** 停顿多久后触发续写（毫秒）。 */
    inlineDelayMs: z<number, number, "volatile-defined">;
    /** 草稿至少输入多少字符才触发续写。 */
    inlineMinChars: z<number, number, "volatile-defined">;
    /** 续写可见字符上限。 */
    inlineMaxChars: z<number, number, "volatile-defined">;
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
    completionContextChars: z<number, number, "volatile-defined">;
    /**
     * 停顿续写这次辅助调用的推理档位（#35）。语义与 `suggestionReasoningEffort`
     * 完全一致（**默认空串 = 不传 = 继承**，被拒则退一档重发一次），单列一项是因为
     * 续写与建议的延迟预算根本不同：续写在用户停手等待的路径上，建议藏在回合边界
     * 之后没人等。想压续写的首块延迟，先在这里填一个**该模型声明过**的档位。
     */
    completionReasoningEffort: z<string, string, "volatile-defined">;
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
    suggestionPrompt: z<string, string, "volatile-defined">;
    /** 停顿续写的提示词，语义同 `suggestionPrompt`（内置的是 `inlinePrompt()`）。 */
    completionPrompt: z<string, string, "volatile-defined">;
    /** 幽灵显示时允许 → 逐词采纳。 */
    wordAccept: z<boolean, boolean, "volatile-defined">;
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
    showKeyHint: z<boolean, boolean, "volatile-defined">;
    /**
     * 输入框上方那行「这次没出来」的提示（Gitea #214 续单）。
     * 默认 **true**：失败不可见是 #139/#174 花力气治过的病，不该默认关掉。
     * 关掉只影响屏幕上那行字——留痕（`suggestion-failed` / `word-abandon`）照旧打，
     * 因为诊断面与提示面是两件事。
     */
    showFailureNote: z<boolean, boolean, "volatile-defined">;
    /** 采纳建议的输入框快捷键（默认 Tab）。 */
    acceptKey: z<string, string, "volatile-defined">;
    /**
     * 「换一条」开关（#127，默认**开**）。
     *
     * 默认开的理由写进工单：这条补的是**一个缺失的交互**（用户对当前那条不满意时，
     * 界面上原本没有任何入口），不是新增一项功能成本。配额与冷却是常量、不在这里
     * （判据与先例见 `src/regen.ts` 顶部：那两个防的是「连按刷调用」，是安全边界，
     * 可配就等于把上限交给用户关掉）。
     */
    regenEnabled: z<boolean, boolean, "volatile-defined">;
    /**
     * 触发「换一条」的快捷键 spec（#127，默认 `Alt+G`）。
     *
     * `min(1)` 与 `acceptKey` 同套：空串在 `SettingsForms` 上写不进去，而空白值在
     * 两侧都会退化成「这一支永不命中」。默认值必须被 `keyCodeOf` 认得——这一条钉在
     * `scripts/keyspec-smoke.ts`，历史上「spec 写了表里没有的主键 ⇒ 静默不生效」
     * 是本仓真实踩过的坑（`src/client/index.ts` 的 `parseAcceptKey` 注释）。
     */
    regenKey: z<string, string, "volatile-defined">;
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
    localAcceptKey: z<string, string, "volatile-defined">;
    /**
     * **逐词采纳**的快捷键 spec（默认 `Right` = 裸右方向键）。
     *
     * 旧实现这里没有设置项：`onKeyDown` 硬比 `event.code === 'ArrowRight'`，
     * `wordAccept` 只是开关。默认值写 `Right` 而不是 `ArrowRight`——
     * 前者是 `keyNameOfCode` 给出的显示名，录制端回放出来的字与存的值才一致
     * （两者都能被 `keyCodeOf` 命中，但写 `ArrowRight` 会让卡片里显示成另一个词）。
     */
    wordAcceptKey: z<string, string, "volatile-defined">;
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
    dismissKey: z<string, string, "volatile-defined">;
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
    forgetKey: z<string, string, "volatile-defined">;
    /**
     * 建议语言模式：'auto' = 自动推断（结合 UI 语言 + 用户消息文字分布）；
     * 'zh' / 'zh-TW' / 'en' / 'ja' / 'ko' / 'ru' / 'fr' / 'de' / 'es' = 强制指定语言。
     * 未知代码在 host 端回退 English（见 generate.ts 的 LANGUAGE_NAMES）。
     */
    languageMode: z<string, string, "volatile-defined">;
    /**
     * UI 语言先验权重（仅 auto 模式生效）：值越大越倾向 UI 语言。
     * 默认 100 ≈ 2-3 条中等长度消息的置信度。
     */
    uiLocaleWeight: z<number, number, "volatile-defined">;
    /**
     * client → host 的热度管理操作队列（JSON 字符串）。
     *
     * 0.1.7 的 `SettingsForms.write()` 只接受 volatile 路径（`isVolatilePath`
     * 校验，非 volatile 直接抛错），所以这个反向通道字段本身也必须标 volatile。
     * 消费后立即写回空串：清空既是「已消费」信号，也防陈旧操作在重启后重放
     * （如陈旧的 clear 把新数据清掉）。操作幂等，host 不依赖 rev 去重。
     */
    _ops: z<string, string, "volatile-defined">;
    /**
     * host → client 的实时推送载荷（JSON 字符串），同上必须标 volatile 才能写入。
     * 结构与 0.1.5 时代完全一致（见 settings.ts 的 `GhostPushPayload`），故 client
     * 侧的解析与 `*SessionId` 归属守卫无需改动——变的只是字段载体。
     */
    _push: z<string, string, "volatile-defined">;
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
    _hot: z<string, string, "volatile-defined">;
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
    _residual: z<string, string, "volatile-defined">;
}>>, Schemastery.ObjectT<NoInfer<{
    /** 最终框架化用户提示的最大 UTF-8 字节数。 */
    maxInputBytes: z<number, number, "volatile-defined">;
    /** 建议生成输出令牌上限（默认 1024；推理模型需留足预算）。 */
    maxOutputTokens: z<number, number, "volatile-defined">;
    /** 辅助请求端到端截止时间（毫秒）。 */
    timeoutMs: z<number, number, "volatile-defined">;
    /** 转录尾部保留的最近完成回合数（默认 3：保留近期上下文）。 */
    maxRecentTurns: z<number, number, "volatile-defined">;
    /** 转录字符预算。 */
    maxTranscriptChars: z<number, number, "volatile-defined">;
    /** 是否启用长会话上下文摘要（默认开）：旧消息被裁剪时提取摘要保留关键信息。 */
    contextSummaryEnabled: z<boolean, boolean, "volatile-defined">;
    /** 上下文摘要最大字符数（仅 contextSummaryEnabled 时生效）。 */
    contextSummaryChars: z<number, number, "volatile-defined">;
    /** 建议可见字符上限。 */
    maxSuggestionChars: z<number, number, "volatile-defined">;
    /**
     * 显式路由对；`z.string().default('')` 而非 `min(1)`：留空表示「继承主请求
     * 最近记录的路由」。若保持必填，volatile 表单会把插件逼成「不填就不能启动」，
     * 而继承语义恰恰要求它是可选的。
     */
    provider: z<string, string, "volatile-defined">;
    model: z<string, string, "volatile-defined">;
    /**
     * #47：**是否允许继承「本会话最近一次请求的路由」，默认 false**。
     *
     * 默认必须关：开着就是这次的故障形状 —— 主会话切到一条 401 的路由，建议与停顿补全全部
     * 跟着漂过去，全线哑掉而界面上看不出来。关掉之后，未显式配置的辅助调用走**部署默认**
     * （宿主 `agentDefaultModel`），与"主会话现在用哪条"解耦。
     */
    inheritSessionRoute: z<boolean, boolean, "volatile-defined">;
    /** LLM 下一条建议开关（默认开）；关闭后每回合不再调用建议模型。 */
    llmEnabled: z<boolean, boolean, "volatile-defined">;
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
    llmExcludeCwd: z<string, string, "volatile-defined">;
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
    suggestionReasoningEffort: z<string, string, "volatile-defined">;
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
    streamingDelivery: z<boolean, boolean, "volatile-defined">;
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
    caretGlowEnabled: z<boolean, boolean, "volatile-defined">;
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
    boxGlowEnabled: z<boolean, boolean, "volatile-defined">;
    /** 是否启用历史前缀补全。 */
    historyEnabled: z<boolean, boolean, "volatile-defined">;
    /** 是否跨会话搜索历史（false = 仅当前会话）。 */
    historyCrossSession: z<boolean, boolean, "volatile-defined">;
    /** 历史补全最多参考的历史条目数（0 = 不限）。 */
    historyMaxEntries: z<number, number, "volatile-defined">;
    /** 草稿至少输入多少字符才触发历史补全（默认 2）。 */
    historyMinChars: z<number, number, "volatile-defined">;
    /**
     * 跨会话热表的条目数上限。volatile，且改了要**当场收敛**（见 onRefresh 里的 enforceCap）。
     * 区间与默认值的依据是实测，不是偏好：每条落盘 ≈362 B（真档案 2000 条 / 707 KB），
     * 而存储域每次写都是全量重写 + fsync，flush 时机是回合结束。推导写在 `src/hotness.ts`
     * 的常量上方（含 #152 之后「只落盘 count>=2」使每回合 I/O 约降 5 倍的说明）。
     */
    hotnessMaxEntries: z<number, number, "volatile-defined">;
    /** 停顿续写开关（默认开）；草稿非空且历史未命中时，停顿后由 LLM 续写。 */
    inlineEnabled: z<boolean, boolean, "volatile-defined">;
    /** 停顿多久后触发续写（毫秒）。 */
    inlineDelayMs: z<number, number, "volatile-defined">;
    /** 草稿至少输入多少字符才触发续写。 */
    inlineMinChars: z<number, number, "volatile-defined">;
    /** 续写可见字符上限。 */
    inlineMaxChars: z<number, number, "volatile-defined">;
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
    completionContextChars: z<number, number, "volatile-defined">;
    /**
     * 停顿续写这次辅助调用的推理档位（#35）。语义与 `suggestionReasoningEffort`
     * 完全一致（**默认空串 = 不传 = 继承**，被拒则退一档重发一次），单列一项是因为
     * 续写与建议的延迟预算根本不同：续写在用户停手等待的路径上，建议藏在回合边界
     * 之后没人等。想压续写的首块延迟，先在这里填一个**该模型声明过**的档位。
     */
    completionReasoningEffort: z<string, string, "volatile-defined">;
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
    suggestionPrompt: z<string, string, "volatile-defined">;
    /** 停顿续写的提示词，语义同 `suggestionPrompt`（内置的是 `inlinePrompt()`）。 */
    completionPrompt: z<string, string, "volatile-defined">;
    /** 幽灵显示时允许 → 逐词采纳。 */
    wordAccept: z<boolean, boolean, "volatile-defined">;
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
    showKeyHint: z<boolean, boolean, "volatile-defined">;
    /**
     * 输入框上方那行「这次没出来」的提示（Gitea #214 续单）。
     * 默认 **true**：失败不可见是 #139/#174 花力气治过的病，不该默认关掉。
     * 关掉只影响屏幕上那行字——留痕（`suggestion-failed` / `word-abandon`）照旧打，
     * 因为诊断面与提示面是两件事。
     */
    showFailureNote: z<boolean, boolean, "volatile-defined">;
    /** 采纳建议的输入框快捷键（默认 Tab）。 */
    acceptKey: z<string, string, "volatile-defined">;
    /**
     * 「换一条」开关（#127，默认**开**）。
     *
     * 默认开的理由写进工单：这条补的是**一个缺失的交互**（用户对当前那条不满意时，
     * 界面上原本没有任何入口），不是新增一项功能成本。配额与冷却是常量、不在这里
     * （判据与先例见 `src/regen.ts` 顶部：那两个防的是「连按刷调用」，是安全边界，
     * 可配就等于把上限交给用户关掉）。
     */
    regenEnabled: z<boolean, boolean, "volatile-defined">;
    /**
     * 触发「换一条」的快捷键 spec（#127，默认 `Alt+G`）。
     *
     * `min(1)` 与 `acceptKey` 同套：空串在 `SettingsForms` 上写不进去，而空白值在
     * 两侧都会退化成「这一支永不命中」。默认值必须被 `keyCodeOf` 认得——这一条钉在
     * `scripts/keyspec-smoke.ts`，历史上「spec 写了表里没有的主键 ⇒ 静默不生效」
     * 是本仓真实踩过的坑（`src/client/index.ts` 的 `parseAcceptKey` 注释）。
     */
    regenKey: z<string, string, "volatile-defined">;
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
    localAcceptKey: z<string, string, "volatile-defined">;
    /**
     * **逐词采纳**的快捷键 spec（默认 `Right` = 裸右方向键）。
     *
     * 旧实现这里没有设置项：`onKeyDown` 硬比 `event.code === 'ArrowRight'`，
     * `wordAccept` 只是开关。默认值写 `Right` 而不是 `ArrowRight`——
     * 前者是 `keyNameOfCode` 给出的显示名，录制端回放出来的字与存的值才一致
     * （两者都能被 `keyCodeOf` 命中，但写 `ArrowRight` 会让卡片里显示成另一个词）。
     */
    wordAcceptKey: z<string, string, "volatile-defined">;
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
    dismissKey: z<string, string, "volatile-defined">;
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
    forgetKey: z<string, string, "volatile-defined">;
    /**
     * 建议语言模式：'auto' = 自动推断（结合 UI 语言 + 用户消息文字分布）；
     * 'zh' / 'zh-TW' / 'en' / 'ja' / 'ko' / 'ru' / 'fr' / 'de' / 'es' = 强制指定语言。
     * 未知代码在 host 端回退 English（见 generate.ts 的 LANGUAGE_NAMES）。
     */
    languageMode: z<string, string, "volatile-defined">;
    /**
     * UI 语言先验权重（仅 auto 模式生效）：值越大越倾向 UI 语言。
     * 默认 100 ≈ 2-3 条中等长度消息的置信度。
     */
    uiLocaleWeight: z<number, number, "volatile-defined">;
    /**
     * client → host 的热度管理操作队列（JSON 字符串）。
     *
     * 0.1.7 的 `SettingsForms.write()` 只接受 volatile 路径（`isVolatilePath`
     * 校验，非 volatile 直接抛错），所以这个反向通道字段本身也必须标 volatile。
     * 消费后立即写回空串：清空既是「已消费」信号，也防陈旧操作在重启后重放
     * （如陈旧的 clear 把新数据清掉）。操作幂等，host 不依赖 rev 去重。
     */
    _ops: z<string, string, "volatile-defined">;
    /**
     * host → client 的实时推送载荷（JSON 字符串），同上必须标 volatile 才能写入。
     * 结构与 0.1.5 时代完全一致（见 settings.ts 的 `GhostPushPayload`），故 client
     * 侧的解析与 `*SessionId` 归属守卫无需改动——变的只是字段载体。
     */
    _push: z<string, string, "volatile-defined">;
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
    _hot: z<string, string, "volatile-defined">;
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
    _residual: z<string, string, "volatile-defined">;
}>>, "plain">;
export declare const Config: z<Schemastery.TypeS<typeof ConfigSchema>, PluginConfigValues>;
/** 所需服务：LLM 路由 + 会话存储 + 设置服务。 */
export declare const inject: string[];
/** 插件名（与 cordis 条目 id 及 manifest 一致）。 */
export declare const name = "dsh-suggest-ghost";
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
export declare const TransportSchema: z<Schemastery.ObjectS<NoInfer<{
    _push: z<string, string, "defined">;
    _hot: z<string, string, "defined">;
    _residual: z<string, string, "defined">;
    _ops: z<string, string, "defined">;
}>>, Schemastery.ObjectT<NoInfer<{
    _push: z<string, string, "defined">;
    _hot: z<string, string, "defined">;
    _residual: z<string, string, "defined">;
    _ops: z<string, string, "defined">;
}>>, "plain">;
/**
 * 老 SettingsRegistry 上「本命名空间是否已注册」。
 *
 * 为什么要探测而不是直接 register：重复注册会抛 `already registered`，而
 * 配合 `--patch` 手动挂载、或父层 profile 已经声明过该 ns 时，这里会先命中
 * 一次。`describe()` 是这两个代次都有的公开读面，用它判断最稳。
 */
export declare function settingsNamespaceRegistered(svc: unknown): boolean;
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
export declare const HOT_DRAIN_MAX_ATTEMPTS = 3;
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
export declare const PULL_REPEAT_TRACE_EVERY = 5;
export declare function apply(ctx: Context, config: GenerateConfig): void;
