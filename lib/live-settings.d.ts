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
export declare const TRANSPORT_KEYS: readonly string[];
/** 本模块认得的全部设置键（诊断与测试用；等于 `keyof FlatConfig`）。 */
export declare const SETTING_KEYS: readonly (keyof FlatConfig)[];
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
export declare function pickLiveSettings(rowValue: unknown): Partial<FlatConfig>;
/**
 * 从 `describe()` 的返回值里取本 ns 的 `row.value`。
 * 容忍两种形状：直接数组（0.1.7 服务端 `describe(): SettingsNamespaceView[]`）与
 * `{ namespaces: [...] }` 包装（远端 / 代理层）。读不到返回 undefined。
 */
export declare function pickNamespaceValue(described: unknown, ns: string): unknown;
/** 同上，但返回整行（要看 `revision` 时用）。行不存在 → undefined。 */
export declare function pickNamespaceRow(described: unknown, ns: string): {
    readonly value?: unknown;
    readonly revision?: number;
} | undefined;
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
export declare function createLiveSettings(options: LiveSettingsOptions): LiveSettingsReader;
