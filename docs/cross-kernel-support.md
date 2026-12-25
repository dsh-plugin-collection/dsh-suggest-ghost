# 跨内核支持：两套口径、通道迁移与复现方式

「支持哪几代、每一代哪一面是什么读数」那张表在 [README 的兼容性一节](../README.md#兼容性)。
本篇只回答**那张表为什么长这样**：安装面与准入面是两套口径、0.1.7 把 settings 体系整个换掉了、
以及怎么自己复现一次跨代验证。逐代明细证据在 `scripts/cross-kernel/FINDINGS.md`。
## 声明面：由代次表推导，不再手写（Gitea #254）

`package.json` 里与内核代次有关的两处声明 —— `engines.dsh` 与 6 枚 kernel-scoped
`@deepseek-ai/dsh-*` peer —— **都从 `scripts/cross-kernel/generations.ts` 推导**
（`scripts/cross-kernel/declaration.ts`）。加一代内核 = 往代次表加一行 + 跑
`node --experimental-strip-types scripts/sync-declaration.ts`；两侧不可能再各说各话。

推导规则：

- **每一代一条 peer 条款** `>=<id> <该段上界>`，上界默认是「下一 patch 的 `-0`」，
  台账带 `ceiling` 声明的 tuple 用声明值（现状：`0.3.0` 段与 `0.4.0` 段都是 `0.5.0-0`）；
- **同段折叠**：同一 `major.minor.patch` 内的多条合成一条，取最低的下界。
  折叠**要求同 tuple** —— 跨 tuple 时「数值上包含」会骗人：`>=0.3.0-rc.1 <0.5.0-0`
  数值上含 `0.4.0-rc.1`，但 semver 默认语义**不放行**它（没有 tuple 为 `0.4.0` 的比较子）；
- **engines 按 tuple 收口**：下界 = 该 tuple 里最早已验证的那一代，上界 = 该段上界。

今天推出来的是 9 段（engines 与 peer 同形）：

```
>=0.1.2-rc.1 <0.1.3-0 || >=0.1.5-rc.3 <0.1.6-0 || >=0.1.7-rc.1 <0.1.8-0
|| >=0.2.0-rc.2 <0.2.1-0 || >=0.2.1-rc.2 <0.2.2-0 || >=0.2.2-alpha.2 <0.2.3-0
|| >=0.2.3-alpha.4 <0.2.4-0 || >=0.3.0-rc.1 <0.5.0-0 || >=0.4.0-alpha.1 <0.5.0-0
```

### 它替代掉的那份手写声明，错在哪

#254 之前 peer 写的是 caret 并集
`^0.1.2-rc.1 || ^0.1.5-rc.1 || ^0.1.7-rc.2 || ^0.2.0-rc.2 || ^0.2.2-alpha.2 || ^0.2.3-alpha.4 || ^0.3.0-rc.1`，
`engines.dsh` 另写一份 5 段区间。三条实测出来的病：

1. **上界卡死**：`<0.4.0-0` 把 `0.4.0-alpha.1` 关在门外 —— semver 里
   `0.4.0-alpha.1 > 0.4.0-0`（`-0` 低于同 tuple 的任何预发布）。实测对 engines 与 peer
   **双双判假**。dsh-later 的 [#17](https://github.com/dsh-plugin-collection/dsh-later/issues/17)
   是同一堵墙。
2. **caret 漏放整条 minor**：`^0.1.2-rc.1` 展开是 `>=0.1.2-rc.1 <0.2.0-0`，于是 `0.1.3` /
   `0.1.6` 这些**从没跑过**的代次一并放行。而 ≤0.2.0 的内核**不读 engines、只读 peer**
   ⇒ 收紧 engines 对它们毫无作用，**peer 是那一侧唯一的门**。只修 engines 等于把门修在
   没人走的那一侧（dsh-later 的 issue #118 同一条结论）。
3. **两侧不同源**：engines 写着 `>=0.3.0-rc.1 <0.4.0-0`，peer 链只到 `^0.3.0-rc.1`；
   rc.2–rc.5 是靠区间语义**顺带**放行的，不是登记过的。

⇒ 现在 `0.1.3` / `0.1.6` / `0.2.2-alpha.1` / `0.3.0-alpha.1` **判假**（它们确实没跑过），
`0.4.0-alpha.1` / `0.4.0-rc.1` / `0.4.0` **判真**，`0.5.0*` 接棒成为新的拦截线。
这组方向判据被钉在 `scripts/declaration-ceiling-smoke.ts` 里（含 5 条注入自证）。

### 两套口径仍然成立，只是不再由 caret 承担

- **安装面**（npm/pnpm 解 peer，不带 `includePrerelease`）：node-semver 默认不把预发布版
  算进任何范围，只有比较符带同一 `[major.minor.patch]` 元组时才放行。
  ⇒ `>=0.2.2-alpha.2 <0.2.3-0` 对 `0.2.2-rc.1` 判真（比较子 `>=0.2.2-alpha.2` 的 tuple
  与它相同），而 `*` 同样为假。**跨 tuple 没有区间写法**，这一点没变。
- **准入口径**（内核自己判，`semver.satisfies(v, range, { includePrerelease: true })`）：
  上面每一代都被自己那条条款覆盖，不再依赖 caret 的顺带匹配。

**`0.2.0` 起这条从「安装期提示」升级为「加载期硬拒绝」**：内核在组装 profile 时逐条用
`semver.satisfies(runtimeVersion, range, { includePrerelease: true })` 校验
（`dsh-app-boot` 的 `unmetRequirements`），不满足就整个 bundle 跳过：

```
dsh: skipping profile bundle "dsh-suggest-ghost": Error: Plugin … is incompatible
with dsh 0.2.0-rc.2: peerDependencies {…}
```

三点值得记住：

- **`engines.dsh` 在场时它单独决定**：`unmetRequirements` 里 `if (Object.hasOwn(engines, "dsh"))`
  先于 peer 分支 ⇒ 0.2.1 起 peer 怎么写都不影响准入。0.1.7-rc.1 ~ 0.2.0-rc.2 只看 peer、
  **不读 engines**；0.1.2-rc.1 与 0.1.5-rc.3 两代根本没有闸（矩阵里显式 UNDETERMINED）。
- 门禁带 **`includePrerelease: true`**，但它**不是万能放行**：`^0.2.0`（不带 rc）对
  `0.2.0-rc.2` 仍然判假（实测两种口径都是 false）。
- 需要临时放行时可以用 `dsh plugin allow-version` 给**精确版本**豁免，但那是绕过检查，不是修复 ——
  准入面的正解是**代次表登记 + 重跑**，安装面的正解才是**补声明**（今天两者是同一条命令）。

## 0.1.7 的 settings 体系变更（源码里唯一的大改）

`0.1.7` 移除了整个 `settings.yaml` 体系，本插件的数据通道随之搬家：

| | `0.1.5` | `0.1.7+` |
|---|---|---|
| 用户可调项 | `ctx.settings.register(ns, schema, …)` 注册命名空间 | `Config` 里逐字段 `.volatile()`，内核把**插件自己的 Config schema** 投影成表单，ns = Loader 条目 id |
| host → client | `SettingsScope` 的 `_push` 字段 | `ctx.settings.update(ns, {_push, _hot})`（两格都标 volatile；`_push` = 建议格，`_hot` = 热度/历史格） |
| client 读取 | `settingsScope.bind(ns).get()` | `remote.settings.describe()`（首读 + 事件驱动重读）|
| client → host | `scope.set('_ops', …)` | `remote.settings.mutate(ns, [{op:'set',path:['_ops'],…}])` |
| 变更通知（host） | `scope.watch` | `settings/document-updated(ns, revision)` 事件 |
| 变更通知（client） | `scope.subscribe` | `remote.$on('settings/document-updated')` |

**载荷结构的归属守卫（`suggestionSessionId` / `historySessionId` / `completionSessionId`）
逐字未变**，变的只是载体。0.6.1 起 host → client 分**两格**：`_push` 只装
`{suggestion(+frame/final), suggestionSessionId, completion(+final), error}`，`_hot` 只装
`{hot, total, history, historySessionId}`——两格各自判重，一次纯热度变化不再连带重写建议格。
**两格都脏时合并成一次 `settings.update`**（省的是客户端一次重解析，不是「一次整档重写」：
补写泵不排队，各写各的最坏只多等一个 500ms tick）。缺省语义按格成立：整格缺席 = 保留现值，
**不是**清空——旧宿主没有 `_hot` 时客户端的热度与历史必须原样留着。

> **热度格写合并窗口（1000ms）**：只合并**纯热度**的变化（连续输入、一批多 op）；**建议格永远
> 立即写**，不被窗口拖慢；**`pull` 与 `complete`（客户端正在合成时发的那条）都会让路** —— 窗口未到期时立刻把当前
> 热度放出去，因为那正是「有人马上要用热表」的时刻。热表恢复后的那次
> 补推与插件卸载前的那一次同样绕开窗口。**用户可见代价**：热表**排序**可能滞后 ≤1.5s，
> **不影响建议本身**。实测（真实会话日志 + 纯函数判定，**120 会话 / 8134 次判定**）：
> 「这次没补出来」的无条件比例 ≈ **0.033%**（3 例）；而「落后一整个回合」的代价是 12.6% ——
> **窗口的可见代价取决于「用户输入节奏 ÷ 陈旧上界」这个比值**（本机实测相邻输入间隔
> p50 = 341 秒、≤1.5s 的仅 0.29%），**不是窗口本身多大**。复算：
> `node --experimental-strip-types scripts/hot-window-staleness.ts` 与
> `scripts/hot-window-timeline.ts`（**不接 `test:smoke` 链**，一次性量度）。
> 程序化连发（相邻输入 ≤1.5s）下这 12.6% 会变成真实代价 ⇒ 见 issue #63。

> **宿主升级后请刷新页面**（不需要重启宿主）。客户端 bundle 由同一个宿主提供（`lib/client.js`），
> 所以版本偏斜只影响**升级前就已打开的旧标签页**，而那里的现象两个格子不一样（都按旧代码实读确认）：
> **热度列表会被清成空**（旧代码对缺省的 `hot` 判成 `null`，见 `1c205d6` 的 `src/client/index.ts:1840-1842`），
> **历史环则只是停更**（旧代码对 `history` 是「省略 = 保留现值」）。建议格不受影响，它还在 `_push` 里。
> 两者都不等于丢数据：热表的权威存储是 `suggest_ghost_hotness` 域（`src/hotness-store.ts:44-45`），
> `_hot` 只是给客户端的快照，刷新后即恢复。

三处细节是踩过才知道的：

- **`Config` 不能整对象标 `.volatile()`**，也不能把 `z.object({…}).volatile().dict`
  摊平再 spread —— 前者会把策略参数一并暴露成表单，后者摊平时丢掉每个字段自己的
  `meta`，实测直接导致整张表单不可见。正确写法是**逐字段** `.volatile()`。
- **volatile 字段解析后是引用**（cosmokit 的 `Volatile<T>`），不是裸值，读值必须走
  `.get()`。因此加了一层 `flattenConfig()` 把引用拍平成裸值，上层代码对代次无感；
  它同时认得裸值形态，所以 0.1.5 及更早的代次照样工作。
- **`provider` / `model` 从 `z.string().min(1)` 改成 `.default('')`**：标进表单后
  必填会让插件「不填就不能启动」，而留空=跟随部署默认恰恰要求它是可选的。

## 其它跨代取舍

- **不用 `settingsNamespace()`**：该 helper 在 `0.1.2` 已被删除，运行时导入会让整个模块链接失败。它只是校验后原样返回 brand 字符串，故改用 `'suggest-ghost' as SettingsNamespace` 字面量断言。
- **不导入 `deepFreeze`**：`0.1.1` 由 `dsh-llm` 导出，`0.1.2` 把它迁到新增的 `dsh-util-values` 并停止转发，而该包在 `0.1.1` 内核中不存在 —— 换导入源只会反向破坏另一代，因此 `src/generate.ts` 自带一份等价实现（迭代遍历、循环引用安全、跳过 `AbortSignal`）。
- **client 端不从 `@deepseek-ai/dsh-client-runtime` 取类型**：该包是 `0.1.1` 内核特有，`0.1.2` 已拆走。`lib/client.js` 实测零内核导入（只需 `react`），跨代无关；`ctx.remote` 的最小面在 client 侧本地声明（见 `src/client/index.ts` 的 `RemoteLike`）。
- **`source.kind` 用 `'user'` 而非 `'plugin'`**：`0.1.7` 删了 `plugin` kind、新增的 `schedule` 在 `0.1.5` 又不存在，两代无交集，故取共有的 `user`。该字段只用于构造一次性 LLM 请求载荷，不参与持久化与投影。

## 已知取舍与限制

- **旧设置会迁移**：实测 `0.1.5` 时代改过的值（例如 `historyMaxEntries`）在 `0.2.0`
  上原样恢复：profile 文档里就存着非默认值（实测有 `historyMaxEntries: 77`、`historyCrossSession: true`），
  所以重启后读回的是这份持久值，而不是上一次运行的内存值。
- **client 侧无轮询**：0.1.7 随 `settingsScope` 一起移除的只是 `scope.subscribe`，
  内核另有转发给 client 的事件通道 —— `ctx.remote.$on('settings/document-updated')`
  （在 dsh-api-remotes 的转发白名单内，mode `emit`）。内核自己的设置页即用它驱动
  `SettingsDescribeMirror`。本插件同款订阅，只在 host 真推 `_push` 时才发
  `describe()`，另在首读与 `connection/reset` 时各读一次。

## 软上限普查与换线动作清单（2026-12-15，Gitea #246）

### 普查：市场上大多数插件的顶段已经松到 0.4 线前

对市场索引下载量 top-120 的 npm 插件实抓 listed 版本 manifest 的 `engines.dsh`
（2026-12-15 的普查，出处是 Gitea #241 的续单 #246；**本仓只复核自己这一份**，市场数字照抄）：

| 形态 | 家数 |
|---|---|
| 不写 `engines.dsh` | 49 |
| 单松上界 `<0.4.0-0` | 34 |
| 只有下界 | 16 |
| 停在 0.2 / 0.3 线 | 13（其中 10 家在当代内核 `0.3.0-rc.2` 上门禁不过） |
| 零散 | 8 |

当代内核（`0.3.0-rc.2`）的门禁判定：**pass 61 / fail 10 / 未声明 49**。

org `dsh-plugins` 内：dsh-later 的顶段曾是 `<0.3.1-0`
（[dsh-later #257](http://192.168.4.77:3000/dsh-plugins/dsh-later/issues/257)），**已合并**（其 #258）
⇒ 普查当时 org 五仓的顶段**全部**是 `>=0.3.0-rc.1 <0.4.0-0`。
　（**已过时**：dsh-later 随后把末段抬到 `<0.5.0-0`（其 #277），本仓在 #254 里跟上。
　「如今」这个词是 2026-12-15 写的，别拿它当现状读。）

### 本仓复核：两侧实际都松到 0.4 线前，无需改范围

> ⚠️ **这一节的结论已被 Gitea #254 推翻（2026-12-25），保留作史料。**
> 下面的读数描述的是**当时**的形状；今天 `engines.dsh` 与 6 枚 peer 都由代次表推导，
> 末段是 `>=0.3.0-rc.1 <0.5.0-0`（见本篇开头「声明面：由代次表推导」一节）。
> 被推翻的只是「无需改范围」那半句——普查数字本身没错，错在**把 caret 并集读成了
> 「松到 0.4 线前」**：它确实松，松到连 `0.1.3` / `0.1.6` 这些没跑过的代次一起放行，
> 而 ≤0.2.0 的内核只读 peer，所以那份松是实际生效的。

- `engines.dsh` 的末段：`>=0.3.0-rc.1 <0.4.0-0`。
- peer：**6 枚** kernel-scoped 的 `@deepseek-ai/dsh-*`（`dsh-llm` / `dsh-session` /
  `dsh-session-projection` / `dsh-settings` / `dsh-storage-domain` / `dsh-timeout`）
  均为 caret 并集，尾段 `^0.3.0-rc.1`；semver 下展开即 `>=0.3.0-rc.1 <0.4.0-0`。
  ⚠️ **单子写的是 7 枚，实测 6 枚**：`peerDependencies` 里以 `^0.3.0-rc.1` 收尾的就这 6 条；
  另 4 枚（`cordis` / `cosmokit` / `schemastery` / `zod`）不是代次并集，不在此列。

⇒ **结论：无需改范围。** 本条只做登记备查 + 挂下面这份换线动作清单。
（↑ 这句连同上面的读数一起作废于 #254；清单本身走到了第 8 步，见下一节。）

### 换线动作清单（0.4.0 来临时）—— 2026-12-25 走完一遍，见下

> **第 3 步已被 #254 改写。** 原文是「`engines.dsh` 追加一段 tuple 条款、6 枚 dsh peer 各追加
> 一段 caret——追加，不改上一段的上界」，理由是 #241 的判据：改上界会把从未发布也从未验过的
> 版本一起放行。#254 实测发现这条判据**保住了错的一侧**：caret 追加同样在放行未验证的代次
> （`^0.1.2-rc.1` 把 `0.1.3` / `0.1.6` 都放行了），而「改上界」真正的代价只有一个——
> `<0.4.0-0` 连 `0.4.0-alpha.1` 都挡住。于是改成**逐代条款 + 显式 `ceiling`**：
> 未验证的 tuple 照样拦得住，0.4 线也进得来。原文留在此处，别照着它再做一遍。

1. 装新代次的版本树到 `~/dsh-versions/<id>`（11 包逐个钉版，照上一代那棵的依赖清单）；
2. `scripts/cross-kernel/generations.ts` 追加条目（含 `ceiling`）+ `src/kernel-compat.ts`
   **四**探针各补一格；
3. ~~追加条款~~ → `node --experimental-strip-types scripts/sync-declaration.ts`
   （由代次表推导 `engines.dsh` 与 6 枚 peer，别手抄）；
4. 跑四面：`npm run verify:kernels` 全量、`gate-matrix`、`type-surface`、`verify:overlay-slot`，
   加 `kernel-compat-shape-smoke`（含 `--self-test`）与 `declaration-ceiling-smoke`（含 `--self-test`）；
5. UI 面 `gui-round --gen <新代>`——**第一次 FAIL 先问"是插件没出，还是驱动器没走到 composer"**
   （FINDINGS §26.6 / §27.2 连续两次同形）；
6. 自证：上一代起的所有代次，六项读数（`found` / `shapes` / `applyRan` / `loaderMounted` /
   `registrationCount` / `verdict`）逐项未变；
7. `CHANGELOG` + README ×2 + `docs/verification.md` 的表加一行；
8. 发版决策照 **工作区根**的 `RELEASE-OPS.md` §3.1 的阈值 —— 那份文件在 `dsh-plugins/`
   下、**不在本仓里**（本仓 `docs/` 下没有它，别照着相对路径找）。
   该节的判据原文：「跨越内核世代、或改动涉及 `engines.dsh`/peer 声明、或单个版本里
   `fix` ≥ 5 条时，先发 beta。其余照旧直接发 `latest`。」

### 已知取舍：caret 漏放已收（Gitea #254，2026-12-25）

原文写的是「caret 并集在**同 minor 内会放行未验证的 rc**：`^0.3.0-rc.1` 对 `0.3.0-rc.9`
判真（实测），而 peer 是 ≤0.2.0 内核唯一的门。此松是既定风格；换线时若决定收紧，**另开 issue**」。

**那张 issue 就是 #254，它已经做了。** 现在 peer 是逐代条款，`0.3.0-rc.9` 仍会被
`>=0.3.0-rc.1 <0.5.0-0` 放行（同 tuple 向后放行，这是 engines 的既定语义，收不掉），
但**跨 tuple 的漏放没了**：`0.1.3` / `0.1.6` / `0.2.2-alpha.1` / `0.3.0-alpha.1` 全部判假。
方向判据钉在 `scripts/declaration-ceiling-smoke.ts`。

剩下这条「同 tuple 向后放行」是**有意保留**的：range 语法表达不出「只认这几个已验证版本」，
要精确只能逐版本 `||` 列表，代价是每根新 rc 都要重发一次插件。

## 复现方式

为待测内核建隔离 profile（`$DSH_HOME` 指向临时目录，`node_modules` 用 `cp -al` 硬链接对应内核树，避免向上解析撞到另一代的树），先 `dsh --profile <p> --dump-config` 校验 manifest 组装 —— **这一步在 0.2.0 上就会暴露 peer 门禁的拒绝**，再 `dsh --profile <p> "say hi"` 与 `dsh --profile <p> -- --no-open --port <p>` 观察插件加载。headless 启动停在 `MISSING_CREDENTIAL`（临时 home 无凭据），该点在插件加载之后。
