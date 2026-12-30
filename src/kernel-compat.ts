/**
 * 跨内核代次的**能力探测**收口（Gitea #231 的 F 项）。
 *
 * ## 这个模块存在的理由
 *
 * 本插件要同时服务 DSH 内核的多代次（`package.json` 的 `engines.dsh` 是三段不连续
 * 区间，5 个 `@deepseek-ai/dsh-*` peer 各是 5 个 `||`）。代次差异**只能靠能力探测**，
 * 不能靠版本号：版本号判断在「组合代」上必然判错（0.1.7-rc.1 就踩过——该代已删
 * `source.kind:"plugin"`，但符号改名还没发生，见 `scripts/cross-kernel/generations.ts`
 * 里该条目的 notes）。探测本身是对的，错的是**它散在多个文件里、没有落脚点**：
 * 同一个形状在 `src/index.ts` 出现三处、`src/live-settings.ts` 又有一份同义实现，
 * 加一代次时没人知道要改哪几处。本模块把每个形状收成一个**命名函数**，函数头写明
 * 哪一代是什么形状、怎么证的。
 *
 * ## 硬约束：本模块**零运行时依赖**（只有 `import type` 也不行，干脆一行 import 都没有）
 *
 * `src/live-settings.ts` 被 `scripts/live-settings-smoke.ts` 以 `../src/live-settings.ts`
 * **直载**，Node 的 strip-only 模式**不做 `.js → .ts` 回退**（实测：`import './b.js'`
 * 在只有 `b.ts` 时直接 `ERR_MODULE_NOT_FOUND`）。同一条约束**继承**到本模块：它也会被
 * `scripts/kernel-compat-shape-smoke.ts` 以 `../src/kernel-compat.ts` 直载，所以这里
 * **不许出现任何运行时 import**（`import type` 会被 strip 掉，但指向 `./x.js` 的运行时
 * import 会在直载时炸）。这就是「纯函数 + 纯数据」而不是「小工具类」的原因。
 *
 * ## 与代次清单的机械联系（唯一事实来源 = `scripts/cross-kernel/generations.ts`）
 *
 * 每个探针在下面 `KERNEL_COMPAT_PROBES` 里带一张**能力格表**：键是 `generations.ts`
 * 里的 `id`，值是该代次上的形状。`scripts/kernel-compat-shape-smoke.ts` 会做三件事，
 * 任何一条不满足就红（退出码 1）：
 *
 *  1. **每一格都在**：`cells` 的键集必须与 `GENERATION_IDS` **逐项相等** —— 代次表加了
 *     一代而这里没补格 ⇒ 红（这是「缺一格即红」的主方向）；
 *  2. **每个探针都登记**：本模块导出的每个函数都必须在 `KERNEL_COMPAT_PROBES` 里有一行，
 *     反过来每一行也必须对应一个真的导出函数 ⇒ 加探针不补格、或删函数留格，都是红；
 *  3. **取证不许空**：`measured` / `documented` 的格必须带 `文件:行` 坐标，
 *     `undetermined` 的格必须写清「为什么测不出」。
 *
 * 还有第四条：`split: true`（真代次差异）的探针**必须合起来覆盖每一个代次**且至少一格
 * 是决定性判定（非 `undetermined`）—— 否则「某代次根本没人看过」这件事会被静默放过。
 *
 * ## 加一个探针的标准动作
 *
 * 1. 先在本机 `~/dsh-versions/<id>` 的树上量：改的是**哪一代**、形状差在哪一行；
 * 2. 写一个命名函数 + 函数头取证（代次、行号、实测数字**原样**写，不许概括成「某版本」）；
 * 3. 在 `KERNEL_COMPAT_PROBES` 补一行，**每一代**都要有格（测不出就写 `undetermined`
 *    并把原因写上）；
 * 4. 跑 `node --experimental-strip-types scripts/kernel-compat-shape-smoke.ts`。
 *
 * ## 哪些「看起来像探针、其实不是代次差异」——已在此登记，别再搬进来
 *
 * 收口时逐条核过，下面这些**没有**进本模块（理由写在这里，免得下一个人重搬一遍）：
 *
 * - `resolveModelInfo ?? resolveModel` 回落（`src/index.ts` 档位接线处）：**每条实测代次
 *   都走真名**。宿主的 `LlmService.resolveModelInfo(provider, model, signal)` 在
 *   0.1.2-rc.1 … 0.2.2-rc.4 全部存在；`resolveModel` 只存在于 `LlmAdapter`（适配器自己的
 *   解析），服务对象上根本没有。代码留旧名回落是「防未来改回短名」，**不是分代**。
 *   而且这条接线被 `scripts/model-catalog-smoke.ts` 的 3c 闸**按文本钉在调用点**
 *   （锚点 `efforts: (provider`，断言 `service?.resolveModelInfo?.` 在前、旧名在后）——
 *   搬走会当场把那条闸打红，属于「改行为」而不是收口。
 * - `settings.describe` 是否存在（`src/index.ts` 的 `typeof svc.describe === 'function'`）：
 *   这是「服务还没注入」的守卫，两代都有 describe（`settingsNamespaceRegistered` 的
 *   注释原话：「`describe()` 是这两个代次都有的公开读面」）。**普通 null 检查**。
 * - `src/stream-service.ts` 的动态 `import('@deepseek-ai/dsh-typert-protocol')` 与降级：
 *   这是**安装树能不能解析到协议包**，不是代次差异。FINDINGS §14.1 的实测结论原话：
 *   「通道本身不是代次问题：三代的宿主侧都注册成功」（0.1.2 / 0.1.7-rc.2 / 0.2.1）。
 *   沙箱里注册不上是副本没挂 `node_modules`（§22.10），与代次无关。
 * - `{ get() }` volatile 展开（`src/generate.ts` 的 `readVolatile`、`src/live-settings.ts`
 *   的 `plain`）：**是真代次差异**（0.1.2/0.1.5 的 Config 是裸字段，0.1.7 起是
 *   `Volatile<T>`），但 `src/generate.ts` 不在本单允许改动的文件面内，且它被 strip-only
 *   直接导入时会因 `using` 声明在加载期炸（`live-settings.ts` 头部原话），
 *   **搬进来就得先解决那两个约束**。单独一单处理，别在本单顺手改。
 * - `session.snapshotEvents` ↔ `session.events`（`src/coldstart.ts:33`）：真代次差异
 *   （≤0.1.1 只有 `events` getter），但同样不在本单允许改动的文件面内。
 * - 已被证伪并删掉的 `typeof registry.cachedSnapshot === 'function'` 分代
 *   （原 `src/index.ts` 投影注册处）：「每代 `register()` 都只读 `stateSchema` 与 `wire`，
 *   6 个代次里 `definition.schema` 的读取次数全部为 0」。**错误探针**，不重建。
 *
 * @module dsh-suggest-ghost/kernel-compat
 */

/**
 * 一格能力判定的**依据强度**。
 *
 * - `measured`：本次/本仓在某代次树上**真跑过或真 grep 过**，`where` 里给可复核坐标；
 * - `documented`：本仓既有取证（注释、FINDINGS、CHANGELOG）里已钉住，`where` 指到那段；
 * - `undetermined`：没有该代次的树、也没有既有取证 ⇒ 写清原因，**不猜**。
 */
export type CompatBasis = 'measured' | 'documented' | 'undetermined';

/** 一个探针在**某一代**上的形状。 */
export interface CompatCell {
  /** 形状名，必须落在所属探针的 `variants` 里。 */
  readonly variant: string;
  /** 这条判定是怎么来的。 */
  readonly basis: CompatBasis;
  /**
   * 取证坐标：`measured`/`documented` 必须含 `文件:行`（或 `包/lib/index.js:80-105`）；
   * `undetermined` 则写清为什么测不出（同样写在这里）。
   */
  readonly where: string;
}

/** 一个探针的完整登记行。 */
export interface CompatProbe {
  /** 导出函数名（必须与 `export function <name>` 逐字相同）。 */
  readonly probe: string;
  /** 这个探针回答的问题（一句话，给闸的报错信息用）。 */
  readonly question: string;
  /** 该探针可能出现的形状名（判定值域）。 */
  readonly variants: readonly string[];
  /**
   * 是不是**真代次差异**（`true`）还是**形状容忍**（`false`，各代同一形状）。
   * `true` 的探针合起来必须覆盖代次表的每一代（见模块头第 4 条）。
   */
  readonly split: boolean;
  /** 该探针的取证清单（数字与行号原样，供人复核；闸只校验非空）。 */
  readonly evidence: readonly string[];
  /** 逐代次的能力格；键必须与 `GENERATION_IDS` 逐项相等。 */
  readonly cells: Readonly<Record<string, CompatCell>>;
}

// ── 探针 1：老 SettingsRegistry 的 `register` 能力 ───────────────────────────

/**
 * 该代次的 `ctx.settings` 有没有 `register(ns, schema)`，即是否需要**插件自己注册**
 * settings 命名空间。
 *
 * ## 哪一代是什么形状
 *
 * - **0.1.2 / 0.1.5：有。** 这两代的 `ctx.settings` 是老的 `SettingsRegistry`，
 *   **只接受已注册**的命名空间：`update()` 对未注册的 ns 直接抛
 *   `settings namespace "suggest-ghost" is not registered`。所以必须自己
 *   `register(SUGGEST_GHOST_NAMESPACE, TransportSchema, { applies: 'live' })`。
 * - **0.1.7 起：没有。** 内核改成「把插件 Config 投影成表单」，`SettingsForms` 上
 *   **没有** `register`（`ctx.settings.register()` 与 `settings.registrations` 在
 *   0.1.7 被内核删除）。漏判的后果不是报错而是**静默**：真 GUI 实测
 *   （`docs/cross-kernel-real-gui.png`），缺这一步时 0.1.2 / 0.1.5 上建议**照常生成**
 *   （日志有 `suggestion generated`），但每次推送都被拒
 *   （`push to client failed ... is not registered`），用户输入框里**什么都看不到**；
 *   装配 / apply / 投影注册全都正常 —— 所以四路非 UI 验证发现不了这个洞。
 *
 * ## 怎么证的
 *
 * - 有 `register` 的两代（0.1.2 / 0.1.5）：本机没有这两代的树，取证来自本仓既有记录
 *   （上一条注释原文 + 真 GUI 截图 + `CHANGELOG` 里「`ctx.settings.register()` 与
 *   `settings.registrations` 在 0.1.7 被内核删除」这句），标 `documented`。
 * - 没有 `register` 的五代（0.2.0-rc.2 / 0.2.1-rc.2 / 0.2.2-alpha.2 / 0.2.2-rc.1 /
 *   0.2.2-rc.5）：**2026-12-07 本机逐树 grep 实测**，五棵树的
 *   `@deepseek-ai/dsh-settings/lib/types/index.d.ts` 里 `SettingsForms` 的实例方法都是
 *   `configure(:80) prepareDocument(:91) describe(:96) update(:102) replace(:108)
 *   mutate(:114)` 六个，**没有 register**（类声明在 `:62`，行号五棵树完全一致）。
 * - 0.1.7-rc.1 / 0.1.7-rc.2 两代本机缺树，但「0.1.7 起删除 register」是 0.1.x 与 0.2.x
 *   的分界点，标 `documented`。
 *
 * ⚠️ 判据是**能力探测**（有没有 `register` 函数）而不是版本号：老的 `SettingsRegistry`
 * 有，0.1.7+ 的 `SettingsForms` 没有。已在别处注册过就跳过（重复注册会抛
 * `already registered`），查重走 {@link namespaceRowsOf} 读 `describe()`。
 */
/**
 * 「有 `register` 的那种 settings 服务」的**跨代次最小形状**（只为类型收窄用）。
 *
 * 声明成 returned type predicate 而不是 `boolean`，是为了让调用点在判过之后**继续
 * 拿到 `register` 的窄类型**：`if (typeof svc.register === 'function')` 本来就有这个
 * 收窄，改成纯 `boolean` 会把它丢掉（`tsc` 直接报 TS18048 / TS2684）。这里两个参数
 * 都按 `unknown` 走，老 SettingsRegistry 只要求「可调用」，不该假装知道更多。
 */
export interface SettingsNamespaceRegistrar {
  readonly register: (ns: unknown, schema: unknown, options?: object) => unknown;
}

export function canRegisterSettingsNamespace(service: unknown): service is SettingsNamespaceRegistrar {
  const register = (service as { register?: unknown } | null | undefined)?.register;
  return typeof register === 'function';
}

// ── 探针 2：`sessionProjections.register()` 的返回形状 ──────────────────────

/** {@link projectionRegisterMode} 的判定值域。 */
export type ProjectionRegisterMode = 'sync-disposer' | 'callable-thenable' | 'unknown';

/**
 * `sessionProjections.register(definition)` 的返回值是**哪一种**形状（只分类，**不**据此
 * 分支——见下面「为什么不分代挑路」）。
 *
 * ## 哪一代是什么形状
 *
 * 逐字核对发布产物 `@deepseek-ai/dsh-session-projection`：
 *
 * - **≤0.2.1-rc.5：同步 disposer**（`register(definition): () => void`）。
 *   类型面 `lib/types/index.d.ts:150-159`（rc.5 实测）；实现面 0.2.0-rc.2
 *   `lib/index.js:68` 的 `register()` 直接 `return () => void dispose()`，
 *   0.2.1-rc.2 `lib/index.js:68` 是 `return this.ctx.effect(function* () {…})`
 *   （生成器 effect 也同步给出 disposer）。
 * - **0.2.2-alpha.2 起：可调用 thenable**（既是函数又是 promise）。
 *   类型面写 `register(definition): Promise<ProjectionHandle<S>>`，并新增硬性时序
 *   「Callers must await registration before publishing consumers; registration may
 *   perform asynchronous work.」；实现面（`lib/index.js:80-105`）是
 *   `Object.assign(dispose, { then, catch, finally, [Symbol.toStringTag] })` ——
 *   函数体是老 disposer，`then/catch/finally` 转发到新那个 `ready` promise。
 *   0.2.2-rc.1 / 0.2.2-rc.5 的实现位移到 `lib/index.js:84`，三件套与 `dispose` 逐字同形
 *   （2026-12-07 本机逐树实读）。
 *
 * ## 为什么只分类、不分代挑路（两种形状行为**相反**）
 *
 * 1. **不要把 `await` 的结果 `return` 出去**：cordis 对 async 回调的解析值调用
 *    `safeCollect`，非函数、非 nullish 的**对象**直接 `TypeError("Invalid effect")`
 *    （cordis `lib/index.js:1137-1139` 抛、`:1141-1144` 选这条分支）⇒ 本条 fiber 被拆掉、
 *    插件掉线；而老代次那个 disposer 是**函数**，return 它反倒会被收成效应。
 * 2. **不要按代次挑分支**：`await` 一个函数（老 disposer）会原样返回它、不产生调用，
 *    也没有副作用；`await` 可调用 thenable 会等到 `ready`。**一条 `await` 两代都成立**，
 *    分代只会多一条走错的岔路。所以本函数**不参与控制流**，只供留痕与形状闸断言。
 *
 * 影响面别夸大（FINDINGS §20.2）：alpha.2 的 `ctx.effect` 是**同步**把单元写进
 * `registrations` 的（`lib/index.js:127-151`，之后才有 `await Promise.resolve()`），
 * 所以 issue 里那句「客户端会短暂读到 undefined」只剩一个 microtask 的缺口；
 * `await` 真正买到的是**注册失败的可见性**（不 await 时它只进内核自己那条
 * `setImmediate` 兜底日志，`lib/index.js:86-92`）与新契约要求的 fiber 就绪时序。
 *
 * 运行时反证在 `scripts/projection-register-contract-smoke.ts`（断言 3/4 各钉一条
 * 「顺手的误用」，断言 1/2/5 钉住「await 到底买到了什么」）。
 *
 * @param registration - `register()` 的返回值（原样传入，不解引用、不调用）。
 */
export function projectionRegisterMode(registration: unknown): ProjectionRegisterMode {
  if (typeof registration !== 'function') {
    // 文档里写的 `Promise<ProjectionHandle>` 归 unknown：本插件实测到的代次没有一个
    // 直接给裸 promise（都至少是可调用 thenable），所以这一格不参与任何判断。
    return 'unknown';
  }
  // 只读一个属性，不调用：读 `then` 不会让 thenable 起任何副作用。
  const then = (registration as { then?: unknown }).then;
  return typeof then === 'function' ? 'callable-thenable' : 'sync-disposer';
}

// ── 探针 3：`settings.describe()` 的返回信封 ────────────────────────────────

/**
 * 把 `settings.describe()` 的返回值归一成**行数组**（读不到就给空数组）。
 *
 * ## 哪一代是什么形状
 *
 * - **0.1.7 起（本地服务）：直接数组**，`describe(): SettingsDescriptor[]`。
 *   2026-12-07 本机实测五棵树（0.2.0-rc.2 / 0.2.1-rc.2 / 0.2.2-alpha.2 / 0.2.2-rc.1 /
 *   0.2.2-rc.5）的 `@deepseek-ai/dsh-settings/lib/types/index.d.ts:96` 逐字都是
 *   `describe(options?: SettingsDescribeOptions): SettingsDescriptor[]`。
 * - **0.1.2 / 0.1.5（老 SettingsRegistry）**：本机没有这两代的树，行形状**测不出**；
 *   原 `settingsNamespaceRegistered` 的注释与实现按「三种形状都容忍」写的
 *   （`src/index.ts` 原文：「兼容三种形状：数组 / `{ namespaces: [...] }` / Map」），
 *   所以这两代在表里是 `undetermined`，而函数本身按三种形状容忍。
 * - **`{ namespaces: [...] }` 包装**：不是代次差异，是**远端 / 代理层**的信封
 *   （`src/live-settings.ts` 的原文：「容忍两种形状：直接数组（0.1.7 服务端
 *   `describe(): SettingsNamespaceView[]`）与 `{ namespaces: [...] }` 包装（远端 / 代理层）」）。
 *   `settings.describe()` 经 typert 远程面回来时就是这一层，所以**每一代**都可能出现。
 * - **Map**：同上，属容忍面（`describe()` 若给 Map，按 `keys()` 取行）。Map 的行是字符串
 *   （ns），下游读 `row.ns` / `row.value` 会自然落空并走回退，**不改变任何既有结论**。
 *
 * ## 与 `src/live-settings.ts` 的关系（同一形状的第二份实现，**故意不合并**）
 *
 * `pickNamespaceRow` / `pickNamespaceValue` 做的是同一件事（还能展开 `{ get() }` 的 volatile
 * 信封）。它不能改成 import 本模块：live-settings 被 strip-only **直载**，指向 `./kernel-compat.js`
 * 的运行时 import 会在加载期 `ERR_MODULE_NOT_FOUND`。所以两份实现**并存**，
 * 由 `scripts/kernel-compat-shape-smoke.ts` 用**行为等价断言**（同一批 fixture 喂两边、
 * `deepEqual` 比对）钉住它们不许漂 —— 比文本匹配强，也比「记得改两处」可靠。
 *
 * @param described - `describe()` 的返回值（或 `readDescribe()` 的回退值），形状不可信。
 */
export function namespaceRowsOf(described: unknown): readonly unknown[] {
  if (Array.isArray(described)) return described;
  const namespaces = (described as { namespaces?: unknown } | null | undefined)?.namespaces;
  if (Array.isArray(namespaces)) return namespaces;
  if (described instanceof Map) return [...described.keys()];
  return [];
}

// ── 探针 4：官方模型目录挂在**哪个远端面**上 ─────────────────────────────────

/** {@link modelCatalogFaceOf} 的判定值域。 */
export type ModelCatalogFace = 'remote.models.catalog' | 'remote.session.modelCatalog';

/** 定出的面 + 它**已绑好 this** 的调用函数（调用方不再自己摸路径）。 */
export interface ModelCatalogTarget {
  readonly face: ModelCatalogFace;
  readonly call: () => Promise<unknown>;
}

/**
 * 这份远端根上，官方同源模型目录该从**哪个面**调；两个都没有 ⇒ `null`。
 *
 * ## 哪一代是什么形状
 *
 * 宿主把这条远端方法**整条换了命名空间**（不是加壳、不是留兼容别名）：
 *
 * - **0.1.2-rc.1 … 0.2.2-rc.5：`session/modelCatalog`**，service 是 `sessionController`，
 *   声明在 `packages/api/session-controller/src/index.ts`（各代行号见下面格表，逐代上移）；
 * - **0.2.3-alpha.4 起（含 0.3.0-rc.1 / rc.2）：`models/catalog`**，service 换成
 *   `modelController`，声明在 `packages/api/settings-controller/src/models.ts:144`。
 *   旧名在那三棵树里**一个字都没有**（`grep -c "session/modelCatalog"` = 0）。
 *
 * ⚠️ 断点落在 **0.2.3 系列内部**：同机的 `0.2.3-alpha.3` 仍是 `session/modelCatalog`
 * （`session-controller/src/index.ts:322`），`0.2.3-alpha.4` 才是新名。所以「0.2.3 支持吗」
 * 这种按系列问的问题无法回答，只能按 alpha/rc 粒度判 —— 这正是本模块不许用版本号分支的原因。
 *
 * **载荷两代同形**（两边都声明为 `ModelCatalog`）：
 * `{ default, routableProviders, groups: [{ id, name, models: [{ id, name, description?, reasoning? }] }], failures }`
 * —— 旧见 `dsh-api-session-controller/lib/types/types.d.ts:120-126`，
 * 新建见 `dsh-api-settings-controller/lib/types/types.d.ts:85-91`。
 * ⇒ 本探针只改**取数端点**，`mapOfficialGroups` 与设置卡片一律不动。
 *
 * ## 漏判的代价（GitHub #15，本仓真实洞）
 *
 * 接线原先只注了 `remote.session` ⇒ 在**已声明支持**的 0.2.3-alpha.4 / 0.3.0-rc.1 / rc.2 上
 * 官方目录恒拿不到：详情页的 provider / model / 档位退回自建 HTTP 路由，每模型 reasoning
 * 档位拿不到，且多依赖一条不经鉴权的路由。装配 / 投影 / 门禁 / 类型四面全绿，看不出来
 * （就是本模块头「前五面全绿 ≠ 能用」那条教训的形状）。
 *
 * @param remoteRoot - `scope.get('remote')` 或 `remoteOf(ctx)` 的结果，形状不可信；
 *                     可能还是 cordis 的门控 Proxy，所以**只探测、绝不抛错**。
 */
export function modelCatalogFaceOf(remoteRoot: unknown): ModelCatalogTarget | null {
  const root = remoteRoot as {
    models?: { catalog?: unknown };
    session?: { modelCatalog?: unknown };
  } | null | undefined;
  const catalog = root?.models?.catalog;
  if (typeof catalog === 'function') {
    return { face: 'remote.models.catalog', call: (catalog as () => Promise<unknown>).bind(root?.models) };
  }
  const modelCatalog = root?.session?.modelCatalog;
  if (typeof modelCatalog === 'function') {
    return { face: 'remote.session.modelCatalog', call: (modelCatalog as () => Promise<unknown>).bind(root?.session) };
  }
  return null;
}

// ── 能力格表（与 `scripts/cross-kernel/generations.ts` 的机械联系）─────────

/**
 * 逐探针、逐代次的能力格表。
 *
 * 键 = `scripts/cross-kernel/generations.ts` 的 `KERNEL_GENERATIONS[].id`（**唯一事实来源**），
 * 值 = 该代次上的形状判定。形状闸按模块头那四条检查这张表，任何一条不满足即红。
 *
 * ⚠️ 改这张表的正确顺序是：先在 `~/dsh-versions/<id>` 上量 → 再改函数 → 最后改格。
 * 只改格不改函数（或反过来）就是让「声明」与「代码」各说各话，闸不会帮你判断哪边对。
 */
export const KERNEL_COMPAT_PROBES: readonly CompatProbe[] = [
  {
    probe: 'canRegisterSettingsNamespace',
    question: '该代次的 ctx.settings 有没有 register(ns, schema)（即要不要插件自己注册命名空间）',
    variants: ['has-register', 'no-register'],
    split: true,
    evidence: [
      '0.1.2 / 0.1.5 抛 `settings namespace "suggest-ghost" is not registered`（原 src/index.ts 注释）',
      '真 GUI 实测 docs/cross-kernel-real-gui.png：缺这一步时建议生成、推送被拒、输入框看不到',
      '0.1.7 起内核删除 ctx.settings.register() 与 settings.registrations（CHANGELOG 原话）',
      '2026-12-07 实测五树 dsh-settings/lib/types/index.d.ts:62 SettingsForms；实例方法 :80/:91/:96/:102/:108/:114，无 register',
      '2026-12-11 补测 0.2.3-alpha.4：同一文件 :62-96 与 0.2.2-rc.5 的同段 `diff` 为空 ⇒ 仍是 SettingsForms、无 register',
      '2026-12-14 补测 0.3.0-rc.1：同一文件仍是 SettingsForms（:62）、六个实例方法无 register；'
      + '⚠️ 行号相对 alpha.4 **整体下移 2 行**（prepareDocument 91→93、describe 96→98、update 102→104、'
      + 'replace 108→110、mutate 114→116），与 alpha.4 的同文件 `diff` 只多一处注释扩写（:86-88）',
      '2026-12-15 补测 0.3.0-rc.2：与 rc.1 的那份 **diff 为空** ⇒ 行号与形状逐字相同（Gitea #241 续）',
      '2026-12-17 补测 0.3.0-rc.3：与 rc.2 的那份 **diff 为空** ⇒ 行号与形状逐字相同（Gitea #241 三续）',
      '2026-12-22 补测 0.3.0-rc.4：与 rc.3 的那份 **diff 为空** ⇒ 行号与形状逐字相同（Gitea #241 四续）',
      '2026-12-25 补测 0.3.0-rc.5：与 rc.4 的那份 **diff 为空** ⇒ 行号与形状逐字相同（Gitea #254）',
      '2026-12-25 补测 0.4.0-alpha.1：同一文件与 rc.4 的 **diff 仍为空**（:62 / :80 / :93 / :98 / :104 /'
      + ' :110 / :116，无 register）—— 换线没有动这一面（Gitea #254）',
      '2026-12-30 补测 0.4.0-rc.2：同一文件与 rc.1 的那份 **diff 为空** ⇒ 行号与形状逐字相同（Gitea #241 五续）',
    ],
    cells: {
      '0.1.2-rc.1': {
        variant: 'has-register',
        basis: 'documented',
        where: 'docs/cross-kernel-support.md:50（0.1.5 列 = ctx.settings.register(ns, schema, …)）；本机无该代树',
      },
      '0.1.5-rc.3': {
        variant: 'has-register',
        basis: 'documented',
        where: 'docs/cross-kernel-support.md:50 + 原 src/index.ts 注释与 docs/cross-kernel-real-gui.png（本机无该代树）',
      },
      '0.1.7-rc.1': {
        variant: 'no-register',
        basis: 'documented',
        where: 'CHANGELOG.md:1115（ctx.settings.register() 与 settings.registrations 在 0.1.7 被内核删除）；本机无该代树',
      },
      '0.1.7-rc.2': {
        variant: 'no-register',
        basis: 'documented',
        where: 'CHANGELOG.md:1115（同上，0.1.7 分界）；本机无该代树',
      },
      '0.2.0-rc.2': {
        variant: 'no-register',
        basis: 'measured',
        where: '~/dsh-versions/0.2.0-rc.2/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts:62,80-114',
      },
      '0.2.1-rc.2': {
        variant: 'no-register',
        basis: 'measured',
        where: '~/dsh-versions/0.2.1-rc.2/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts:62,80-114',
      },
      '0.2.2-alpha.2': {
        variant: 'no-register',
        basis: 'measured',
        where: '~/dsh-versions/0.2.2-alpha.2/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts:62,80-114',
      },
      '0.2.2-rc.1': {
        variant: 'no-register',
        basis: 'measured',
        where: '~/dsh-versions/0.2.2-rc.1/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts:62,80-114',
      },
      '0.2.2-rc.5': {
        variant: 'no-register',
        basis: 'measured',
        where: '~/dsh-versions/0.2.2-rc.5/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts:62,80-114',
      },
      '0.2.3-alpha.4': {
        variant: 'no-register',
        basis: 'measured',
        where: '~/dsh-versions/0.2.3-alpha.4/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts:62-96'
          + '（SettingsForms 无 register；2026-12-11 与 0.2.2-rc.5 的同段逐字节相同，diff 为空）',
      },
      '0.3.0-rc.1': {
        variant: 'no-register',
        basis: 'measured',
        where: '~/dsh-versions/0.3.0-rc.1/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts:62,80-116'
          + '（SettingsForms 无 register；⚠️ 行号相对 0.2.3-alpha.4 整体下移 2 行，2026-12-14 实读）',
      },
      '0.3.0-rc.2': {
        variant: 'no-register',
        basis: 'measured',
        where: '~/dsh-versions/0.3.0-rc.2/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts:62,80-116'
          + '（与 rc.1 的那份 diff 为空 ⇒ 行号逐字相同，2026-12-15 实读）',
      },
      '0.3.0-rc.3': {
        variant: 'no-register',
        basis: 'measured',
        where: '~/dsh-versions/0.3.0-rc.3/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts:62,80-116'
          + '（与 rc.2 的那份 diff 为空 ⇒ 行号逐字相同，2026-12-17 实读）',
      },
      '0.3.0-rc.4': {
        variant: 'no-register',
        basis: 'measured',
        where: '~/dsh-versions/0.3.0-rc.4/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts:62,80-116'
          + '（与 rc.3 的那份 diff 为空 ⇒ 行号逐字相同，2026-12-22 实读）',
      },
      '0.3.0-rc.5': {
        variant: 'no-register',
        basis: 'measured',
        where: '~/dsh-versions/0.3.0-rc.5/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts:62,80-116'
          + '（与 rc.4 的那份 diff 为空 ⇒ 行号逐字相同，2026-12-25 实读）',
      },
      '0.4.0-alpha.1': {
        variant: 'no-register',
        basis: 'measured',
        where: '~/dsh-versions/0.4.0-alpha.1/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts:62,80-116'
          + '（与 rc.4 的那份 diff 为空 ⇒ 行号逐字相同，2026-12-25 实读；换线没动这一面）',
      },
      '0.4.0-rc.2': {
        variant: 'no-register',
        basis: 'measured',
        where: '~/dsh-versions/0.4.0-rc.2/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts:62,80-116'
          + '（与 rc.1 的那份 diff 为空 ⇒ 行号逐字相同，2026-12-30 实读）',
      },
    },
  },
  {
    probe: 'projectionRegisterMode',
    question: 'sessionProjections.register() 的返回是同步 disposer 还是可调用 thenable',
    variants: ['sync-disposer', 'callable-thenable', 'unknown'],
    split: true,
    evidence: [
      '≤0.2.1-rc.5 register(definition): () => void（dsh-session-projection/lib/types/index.d.ts:150-159，rc.5 实测）',
      '0.2.2-alpha.2 起 register(definition): Promise<ProjectionHandle<S>> + 「Callers must await registration…」',
      '0.2.2-alpha.2 实现是可调用 thenable：lib/index.js:80-105 的 Object.assign(dispose, {then,catch,finally})',
      '0.2.2-rc.1 / 0.2.2-rc.5 实现位移到 lib/index.js:84，三件套同形（2026-12-07 本机实读）',
      'cordis 对 async 回调解析值走 safeCollect：lib/index.js:1137-1139 抛 Invalid effect、:1141-1144 选分支',
      'alpha.2 的 ctx.effect 同步写 registrations：lib/index.js:127-151；拒绝兜底日志 :86-92',
      '2026-12-11 补测 0.2.3-alpha.4：dsh-session-projection/lib/index.js:92 register + :106 Object.assign(dispose,{then,catch,finally})，与 rc.5 同形',
      '2026-12-14 补测 0.3.0-rc.1：同文件 :100 register + :114 Object.assign(dispose,{then,catch,finally})，三件套同形',
      '2026-12-15 补测 0.3.0-rc.2：同文件 :100 / :114，与 rc.1 逐字同形（Gitea #241 续）',
      '2026-12-17 补测 0.3.0-rc.3：同文件 :100 / :114，与 rc.2 逐字同形（Gitea #241 三续）',
      '2026-12-22 补测 0.3.0-rc.4：同文件 :100 / :114，与 rc.3 逐字同形（Gitea #241 四续）',
      '2026-12-25 补测 0.3.0-rc.5：同文件 :100 / :114，与 rc.4 逐字同形（Gitea #254）',
      '2026-12-25 补测 0.4.0-alpha.1：同文件 :88（register）/ :102（Object.assign）—— **行号相对 rc.4 上移 12 行**，'
      + '三件套 {then,catch,finally} 逐字同形 ⇒ 形状不变、坐标必须按本代重写（Gitea #254）',
      '2026-12-30 补测 0.4.0-rc.2：同文件 :88 / :102，与 alpha.1 同坐标（Gitea #241 五续）',
    ],
    cells: {
      '0.1.2-rc.1': {
        variant: 'sync-disposer',
        basis: 'documented',
        where: 'scripts/projection-register-contract-smoke.ts:16（≤0.2.1-rc.5：register(def): () => void）；本机无该代树',
      },
      '0.1.5-rc.3': {
        variant: 'sync-disposer',
        basis: 'documented',
        where: 'scripts/projection-register-contract-smoke.ts:16（同上）；本机无该代树',
      },
      '0.1.7-rc.1': {
        variant: 'sync-disposer',
        basis: 'documented',
        where: 'CHANGELOG.md:846（#121 段：0.2.2-alpha.2 之前 register 返回同步 disposer）；本机无该代树',
      },
      '0.1.7-rc.2': {
        variant: 'sync-disposer',
        basis: 'documented',
        where: 'CHANGELOG.md:846（同上）；本机无该代树',
      },
      '0.2.0-rc.2': {
        variant: 'sync-disposer',
        basis: 'measured',
        where: '~/dsh-versions/0.2.0-rc.2/node_modules/@deepseek-ai/dsh-session-projection/lib/index.js:68（return () => void dispose()）',
      },
      '0.2.1-rc.2': {
        variant: 'sync-disposer',
        basis: 'measured',
        where: '~/dsh-versions/0.2.1-rc.2/node_modules/@deepseek-ai/dsh-session-projection/lib/index.js:68（return this.ctx.effect(function* …)）',
      },
      '0.2.2-alpha.2': {
        variant: 'callable-thenable',
        basis: 'measured',
        where: '~/dsh-versions/0.2.2-alpha.2/node_modules/@deepseek-ai/dsh-session-projection/lib/index.js:80（Object.assign(dispose, {then,catch,finally})）',
      },
      '0.2.2-rc.1': {
        variant: 'callable-thenable',
        basis: 'measured',
        where: '~/dsh-versions/0.2.2-rc.1/node_modules/@deepseek-ai/dsh-session-projection/lib/index.js:84',
      },
      '0.2.2-rc.5': {
        variant: 'callable-thenable',
        basis: 'measured',
        where: '~/dsh-versions/0.2.2-rc.5/node_modules/@deepseek-ai/dsh-session-projection/lib/index.js:84',
      },
      '0.2.3-alpha.4': {
        variant: 'callable-thenable',
        basis: 'measured',
        where: '~/dsh-versions/0.2.3-alpha.4/node_modules/@deepseek-ai/dsh-session-projection/lib/index.js:92'
          + '（register）+ :106（Object.assign(dispose, {then,catch,finally})），2026-12-11 实读',
      },
      '0.3.0-rc.1': {
        variant: 'callable-thenable',
        basis: 'measured',
        where: '~/dsh-versions/0.3.0-rc.1/node_modules/@deepseek-ai/dsh-session-projection/lib/index.js:100'
          + '（register）+ :114（Object.assign(dispose, {then,catch,finally})），2026-12-14 实读',
      },
      '0.3.0-rc.2': {
        variant: 'callable-thenable',
        basis: 'measured',
        where: '~/dsh-versions/0.3.0-rc.2/node_modules/@deepseek-ai/dsh-session-projection/lib/index.js:100'
          + '（register）+ :114（Object.assign(dispose, {then,catch,finally})），与 rc.1 同形，2026-12-15 实读',
      },
      '0.3.0-rc.3': {
        variant: 'callable-thenable',
        basis: 'measured',
        where: '~/dsh-versions/0.3.0-rc.3/node_modules/@deepseek-ai/dsh-session-projection/lib/index.js:100'
          + '（register）+ :114（Object.assign(dispose, {then,catch,finally})），与 rc.2 同形，2026-12-17 实读',
      },
      '0.3.0-rc.4': {
        variant: 'callable-thenable',
        basis: 'measured',
        where: '~/dsh-versions/0.3.0-rc.4/node_modules/@deepseek-ai/dsh-session-projection/lib/index.js:100'
          + '（register）+ :114（Object.assign(dispose, {then,catch,finally})），与 rc.3 同形，2026-12-22 实读',
      },
      '0.3.0-rc.5': {
        variant: 'callable-thenable',
        basis: 'measured',
        where: '~/dsh-versions/0.3.0-rc.5/node_modules/@deepseek-ai/dsh-session-projection/lib/index.js:100'
          + '（register）+ :114（Object.assign(dispose, {then,catch,finally})），与 rc.4 同形，2026-12-25 实读',
      },
      '0.4.0-alpha.1': {
        variant: 'callable-thenable',
        basis: 'measured',
        where: '~/dsh-versions/0.4.0-alpha.1/node_modules/@deepseek-ai/dsh-session-projection/lib/index.js:88'
          + '（register）+ :102（Object.assign(dispose, {then,catch,finally})）—— 三件套同形，'
          + '但**行号相对 rc.4 的 :100 / :114 上移 12 行**，2026-12-25 实读',
      },
      '0.4.0-rc.2': {
        variant: 'callable-thenable',
        basis: 'measured',
        where: '~/dsh-versions/0.4.0-rc.2/node_modules/@deepseek-ai/dsh-session-projection/lib/index.js:88'
          + '（register）+ :102（Object.assign(dispose, {then,catch,finally})）—— 与 alpha.1 同坐标，2026-12-30 实读',
      },
    },
  },
  {
    probe: 'namespaceRowsOf',
    question: 'settings.describe() 的返回是直接数组、{ namespaces } 信封还是 Map',
    variants: ['direct-array', 'wrapped-or-map-tolerated', 'undetermined-shape'],
    split: false,
    evidence: [
      '0.1.7 起：describe(options?): SettingsDescriptor[]（dsh-settings/lib/types/index.d.ts:96，2026-12-07 五树一致）',
      'src/live-settings.ts 原文：直接数组（0.1.7 服务端）与 { namespaces: [...] } 包装（远端 / 代理层）',
      'src/index.ts 原 settingsNamespaceRegistered 注释：兼容三种形状：数组 / { namespaces } / Map',
      '2026-12-11 补测 0.2.3-alpha.4：dsh-settings/lib/types/index.d.ts:96 仍是 SettingsDescriptor[]（直接数组）',
      '2026-12-14 补测 0.3.0-rc.1：同一声明在 :98（行号下移 2 行），仍是 SettingsDescriptor[]（直接数组）',
      '2026-12-15 补测 0.3.0-rc.2：与 rc.1 的那份 diff 为空 ⇒ 仍在 :98、仍是直接数组（Gitea #241 续）',
      '2026-12-17 补测 0.3.0-rc.3：与 rc.2 的那份 diff 为空 ⇒ 仍在 :98、仍是直接数组（Gitea #241 三续）',
      '2026-12-22 补测 0.3.0-rc.4：与 rc.3 的那份 diff 为空 ⇒ 仍在 :98、仍是直接数组（Gitea #241 四续）',
      '2026-12-25 补测 0.3.0-rc.5：与 rc.4 的那份 diff 为空 ⇒ 仍在 :98、仍是直接数组（Gitea #254）',
      '2026-12-25 补测 0.4.0-alpha.1：同一文件与 rc.4 的 diff 为空 ⇒ 仍在 :98、仍是直接数组（Gitea #254）',
      '2026-12-30 补测 0.4.0-rc.2：同一文件与 rc.1 的 diff 为空 ⇒ 仍在 :98、仍是直接数组（Gitea #241 五续）',
    ],
    cells: {
      '0.1.2-rc.1': {
        variant: 'undetermined-shape',
        basis: 'undetermined',
        where: '本机无该代树；只知道老 SettingsRegistry 有 describe()（原 settingsNamespaceRegistered 注释），行信封未实测',
      },
      '0.1.5-rc.3': {
        variant: 'undetermined-shape',
        basis: 'undetermined',
        where: '本机无该代树；同上（行信封未实测）',
      },
      '0.1.7-rc.1': {
        variant: 'direct-array',
        basis: 'documented',
        where: 'src/live-settings.ts:268-269 原文（0.1.7 服务端 describe(): SettingsNamespaceView[]；本机无该代树）',
      },
      '0.1.7-rc.2': {
        variant: 'direct-array',
        basis: 'documented',
        where: 'src/live-settings.ts:268-269 原文（同上；本机无该代树）',
      },
      '0.2.0-rc.2': {
        variant: 'direct-array',
        basis: 'measured',
        where: '~/dsh-versions/0.2.0-rc.2/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts:96',
      },
      '0.2.1-rc.2': {
        variant: 'direct-array',
        basis: 'measured',
        where: '~/dsh-versions/0.2.1-rc.2/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts:96',
      },
      '0.2.2-alpha.2': {
        variant: 'direct-array',
        basis: 'measured',
        where: '~/dsh-versions/0.2.2-alpha.2/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts:96',
      },
      '0.2.2-rc.1': {
        variant: 'direct-array',
        basis: 'measured',
        where: '~/dsh-versions/0.2.2-rc.1/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts:96',
      },
      '0.2.2-rc.5': {
        variant: 'direct-array',
        basis: 'measured',
        where: '~/dsh-versions/0.2.2-rc.5/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts:96',
      },
      '0.2.3-alpha.4': {
        variant: 'direct-array',
        basis: 'measured',
        where: '~/dsh-versions/0.2.3-alpha.4/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts:96'
          + '（describe(options?): SettingsDescriptor[]），2026-12-11 实读',
      },
      '0.3.0-rc.1': {
        variant: 'direct-array',
        basis: 'measured',
        where: '~/dsh-versions/0.3.0-rc.1/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts:98'
          + '（describe(options?): SettingsDescriptor[]；行号相对 alpha.4 下移 2 行），2026-12-14 实读',
      },
      '0.3.0-rc.2': {
        variant: 'direct-array',
        basis: 'measured',
        where: '~/dsh-versions/0.3.0-rc.2/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts:98'
          + '（describe(options?): SettingsDescriptor[]；与 rc.1 的 diff 为空），2026-12-15 实读',
      },
      '0.3.0-rc.3': {
        variant: 'direct-array',
        basis: 'measured',
        where: '~/dsh-versions/0.3.0-rc.3/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts:98'
          + '（describe(options?): SettingsDescriptor[]；与 rc.2 的 diff 为空），2026-12-17 实读',
      },
      '0.3.0-rc.4': {
        variant: 'direct-array',
        basis: 'measured',
        where: '~/dsh-versions/0.3.0-rc.4/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts:98'
          + '（describe(options?): SettingsDescriptor[]；与 rc.3 的 diff 为空），2026-12-22 实读',
      },
      '0.3.0-rc.5': {
        variant: 'direct-array',
        basis: 'measured',
        where: '~/dsh-versions/0.3.0-rc.5/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts:98'
          + '（describe(options?): SettingsDescriptor[]；与 rc.4 的 diff 为空），2026-12-25 实读',
      },
      '0.4.0-alpha.1': {
        variant: 'direct-array',
        basis: 'measured',
        where: '~/dsh-versions/0.4.0-alpha.1/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts:98'
          + '（describe(options?): SettingsDescriptor[]；与 rc.4 的 diff 为空），2026-12-25 实读',
      },
      '0.4.0-rc.2': {
        variant: 'direct-array',
        basis: 'measured',
        where: '~/dsh-versions/0.4.0-rc.2/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts:98'
          + '（describe(options?): SettingsDescriptor[]；与 rc.1 的 diff 为空），2026-12-30 实读',
      },
    },
  },
  {
    probe: 'modelCatalogFaceOf',
    question: '该代次的官方模型目录挂在 remote.models.catalog 还是 remote.session.modelCatalog',
    variants: ['remote.models.catalog', 'remote.session.modelCatalog'],
    split: true,
    evidence: [
      '判据命令：grep -c "session/modelCatalog" / "models/catalog" ~/dsh-versions/<id>/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js'
      + '（那是远端方法的挂载清单，键名即 remote.<面>.<方法>）',
      '2026-12-15 十二棵树实测：0.1.2-rc.1 … 0.2.2-rc.5 九代 session/modelCatalog=1、models/catalog=0；'
      + '0.2.3-alpha.4 / 0.3.0-rc.1 / 0.3.0-rc.2 三代反过来（旧名 0 命中 ⇒ 不是留了兼容壳，是彻底没了）',
      'service 也一起换了：旧 `sessionController` → 新 `modelController`（同一份 client.js 里的 service 字段）',
      '断点在 0.2.3 系列**内部**：同机 0.2.3-alpha.3 仍是 session/modelCatalog'
      + '（packages/api/session-controller/src/index.ts:322），alpha.4 才是 models/catalog ⇒ 只能按 alpha 粒度判',
      '载荷同形：两边都声明为 ModelCatalog（旧 dsh-api-session-controller/lib/types/types.d.ts:120-126、'
      + '新 dsh-api-settings-controller/lib/types/types.d.ts:85-91）⇒ 只需换端点，卡片侧不动',
      '传输声明也同形：两代的清单条目都是 `invocation:{kind:direct}` + 无参数 + `result:{mode:strict}'
      + '（0.2.2-rc.5 与 0.3.0-rc.2 各取一处实测）⇒ 读侧那句 `response.ok === true` 的信封判据与方法无关，不必跟着改',
      'GitHub #15（外部贡献者 idealoclover，2026-12-12）报的正是这一条；本仓此前未收',
      '2026-12-17 补测 0.3.0-rc.3：同一棵树上 `models/catalog` grep 计数 1、' +
      '`session/modelCatalog` 计数 0；该条目的 sourceLocation 仍是 ' +
      '`packages/api/settings-controller/src/models.ts:144`、service 仍是 `modelController`',
      '2026-12-22 补测 0.3.0-rc.4：同一棵树上 `models/catalog` grep 计数 1、' +
      '`session/modelCatalog` 计数 0；sourceLocation 与 service 与 rc.3 逐字相同',
      '2026-12-25 补测 0.3.0-rc.5：同一棵树上 `models/catalog` grep 计数 1、'
      + '`session/modelCatalog` 计数 0（Gitea #254）',
      '2026-12-25 补测 0.4.0-alpha.1：同一棵树上 `models/catalog` grep 计数 1、'
      + '`session/modelCatalog` 计数 0 —— 换线没有改这条端点名（Gitea #254）',
      '2026-12-30 补测 0.4.0-rc.2：同一棵树上 `models/catalog` 计数 1、旧名 0；'
      + 'sourceLocation 从 models.ts:144 移到 **models.ts:153**（service 仍 modelController）',
    ],
    cells: {
      '0.1.2-rc.1': {
        variant: 'remote.session.modelCatalog',
        basis: 'measured',
        where: '~/dsh-versions/0.1.2-rc.1/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js'
          + '（typert 清单键 `session/modelCatalog`；内核源坐标 packages/api/session-controller/src/index.ts:254），2026-12-15 逐树实读，2026-12-15 逐树实读',
      },
      '0.1.5-rc.3': {
        variant: 'remote.session.modelCatalog',
        basis: 'measured',
        where: '~/dsh-versions/0.1.5-rc.3/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js'
          + '（typert 清单键 `session/modelCatalog`；内核源坐标 packages/api/session-controller/src/index.ts:263），2026-12-15 逐树实读，2026-12-15 逐树实读',
      },
      '0.1.7-rc.1': {
        variant: 'remote.session.modelCatalog',
        basis: 'measured',
        where: '~/dsh-versions/0.1.7-rc.1/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js'
          + '（typert 清单键 `session/modelCatalog`；内核源坐标 packages/api/session-controller/src/index.ts:292），2026-12-15 逐树实读，2026-12-15 逐树实读',
      },
      '0.1.7-rc.2': {
        variant: 'remote.session.modelCatalog',
        basis: 'measured',
        where: '~/dsh-versions/0.1.7-rc.2/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js'
          + '（typert 清单键 `session/modelCatalog`；内核源坐标 packages/api/session-controller/src/index.ts:310），2026-12-15 逐树实读，2026-12-15 逐树实读',
      },
      '0.2.0-rc.2': {
        variant: 'remote.session.modelCatalog',
        basis: 'measured',
        where: '~/dsh-versions/0.2.0-rc.2/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js'
          + '（typert 清单键 `session/modelCatalog`；内核源坐标 packages/api/session-controller/src/index.ts:310），2026-12-15 逐树实读，2026-12-15 逐树实读',
      },
      '0.2.1-rc.2': {
        variant: 'remote.session.modelCatalog',
        basis: 'measured',
        where: '~/dsh-versions/0.2.1-rc.2/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js'
          + '（typert 清单键 `session/modelCatalog`；内核源坐标 packages/api/session-controller/src/index.ts:338），2026-12-15 逐树实读，2026-12-15 逐树实读',
      },
      '0.2.2-alpha.2': {
        variant: 'remote.session.modelCatalog',
        basis: 'measured',
        where: '~/dsh-versions/0.2.2-alpha.2/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js'
          + '（typert 清单键 `session/modelCatalog`；内核源坐标 packages/api/session-controller/src/index.ts:341），2026-12-15 逐树实读，2026-12-15 逐树实读',
      },
      '0.2.2-rc.1': {
        variant: 'remote.session.modelCatalog',
        basis: 'measured',
        where: '~/dsh-versions/0.2.2-rc.1/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js'
          + '（typert 清单键 `session/modelCatalog`；内核源坐标 packages/api/session-controller/src/index.ts:341），2026-12-15 逐树实读，2026-12-15 逐树实读',
      },
      '0.2.2-rc.5': {
        variant: 'remote.session.modelCatalog',
        basis: 'measured',
        where: '~/dsh-versions/0.2.2-rc.5/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js'
          + '（typert 清单键 `session/modelCatalog`；内核源坐标 packages/api/session-controller/src/index.ts:344），2026-12-15 逐树实读，2026-12-15 逐树实读',
      },
      '0.2.3-alpha.4': {
        variant: 'remote.models.catalog',
        basis: 'measured',
        where: '~/dsh-versions/0.2.3-alpha.4/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js'
          + '（typert 清单键 `models/catalog`；内核源坐标 packages/api/settings-controller/src/models.ts:144；旧名 grep 计数 0），2026-12-15 逐树实读，2026-12-15 逐树实读',
      },
      '0.3.0-rc.1': {
        variant: 'remote.models.catalog',
        basis: 'measured',
        where: '~/dsh-versions/0.3.0-rc.1/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js'
          + '（typert 清单键 `models/catalog`；内核源坐标 packages/api/settings-controller/src/models.ts:144；旧名 grep 计数 0），2026-12-15 逐树实读，2026-12-15 逐树实读',
      },
      '0.3.0-rc.2': {
        variant: 'remote.models.catalog',
        basis: 'measured',
        where: '~/dsh-versions/0.3.0-rc.2/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js'
          + '（typert 清单键 `models/catalog`；内核源坐标 packages/api/settings-controller/src/models.ts:144；旧名 grep 计数 0），2026-12-15 逐树实读，2026-12-15 逐树实读',
      },
      '0.3.0-rc.3': {
        variant: 'remote.models.catalog',
        basis: 'measured',
        where: '~/dsh-versions/0.3.0-rc.3/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js'
          + '（typert 清单键 `models/catalog`；内核源坐标 packages/api/settings-controller/src/models.ts:144；旧名 grep 计数 0），2026-12-17 逐树实读',
      },
      '0.3.0-rc.4': {
        variant: 'remote.models.catalog',
        basis: 'measured',
        where: '~/dsh-versions/0.3.0-rc.4/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js'
          + '（typert 清单键 `models/catalog`；内核源坐标 packages/api/settings-controller/src/models.ts:144；旧名 grep 计数 0），2026-12-22 逐树实读',
      },
      '0.3.0-rc.5': {
        variant: 'remote.models.catalog',
        basis: 'measured',
        where: '~/dsh-versions/0.3.0-rc.5/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js'
          + '（typert 清单键 `models/catalog`；内核源坐标 packages/api/settings-controller/src/models.ts:144；旧名 grep 计数 0），2026-12-25 逐树实读',
      },
      '0.4.0-alpha.1': {
        variant: 'remote.models.catalog',
        basis: 'measured',
        where: '~/dsh-versions/0.4.0-alpha.1/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js'
          + '（typert 清单键 `models/catalog`；内核源坐标 packages/api/settings-controller/src/models.ts:144；旧名 grep 计数 0），2026-12-25 逐树实读',
      },
      '0.4.0-rc.2': {
        variant: 'remote.models.catalog',
        basis: 'measured',
        where: '~/dsh-versions/0.4.0-rc.2/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js'
          + '（typert 清单键 `models/catalog`；内核源坐标 packages/api/settings-controller/src/models.ts:153；旧名 grep 计数 0），2026-12-30 逐树实读',
      },
    },
  },
];
