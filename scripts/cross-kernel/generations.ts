/**
 * 跨内核代次清单 —— 本仓**唯一**的事实来源（single source of truth）。
 *
 * ## 为什么单独一个模块
 *
 * 代次清单写两份就一定会漂：`verify-across-kernels.ts`（回归入口）与
 * `mount-run.ts` / `type-surface.ts`（逐代次明细证据）必须从**同一个数组**取代次。
 * 谁要改代次，改这里一处，三个消费者跟着动。
 *
 * ## 与 dsh-later 的关系（含一处**必须说清的事实纠正**）
 *
 * 本清单照抄 `../dsh-later` 的 7 代，但**不是** import 过来的：那两个仓各自独立发布，
 * 一个仓的 lib 产物不该是另一个仓回归门禁的依赖（`dsh-later/lib/upstream-compat.js`
 * 是构建产物，跨仓 import 会把「跑的是哪份字节」这个问题重新引进来）。
 *
 * 任务书给我的一条描述需要**当场纠正**，因为它现在与磁盘上的字节不符：
 *
 *   ❌ 任务书说：「`dsh-later` 的 `KERNEL_GENERATIONS` **没有** `0.1.7-rc.1` 条目」。
 *   ✅ 实测（2026-10-23，本次核对）：**有**。
 *      - `dsh-later/lib/upstream-compat.js:85` → `id: '0.1.7-rc.1'`（源码同处
 *        `src/upstream-compat.ts:87`，即产物与源码一致）
 *      - 该 7 代齐全：`grep -n "^        id:" lib/upstream-compat.js` 出
 *        0.1.1-rc.2 / 0.1.2-rc.1 / 0.1.5-rc.1 / 0.1.7-rc.1 / 0.1.7-rc.2 / 0.2.0-rc.2 / 0.2.1-rc.2
 *      - `package.json` 的 8 个 `@deepseek-ai/dsh-*` peer 每一项都枚举了
 *        `^0.1.7-rc.1`（`grep -c '0.1.7-rc.1' package.json` = 8，与 peer 条数一致）
 *
 *   任务书的**历史版本**是对的，只是现在已被修好：`git log -S"id: '0.1.7-rc.1'"
 *   -- lib/upstream-compat.js src/upstream-compat.ts` 只出提交 **b8e3fb1**
 *   「fix(runtime): source kind 改由内核版本判定，修 0.1.7-rc.1 上提醒 100% 不投递（issue #75）」。
 *   也就是说：在 b8e3fb1 的父提交 **48e7995** 上，`lib/upstream-compat.js` 的代次是
 *   0.1.1-rc.2 / 0.1.2-rc.1 / 0.1.5-rc.1 / **0.1.7-rc.2** / 0.2.0-rc.2 / 0.2.1-rc.2
 *   ——**确实没有 0.1.7-rc.1**，而同一时刻 `package.json` 的 peer 也只枚举到 0.1.7-rc.2。
 *   所以原始观察抓到的是一次**快照**（修复前的状态）；dsh-later 随后在修 issue #75 时
 *   把该代次**显式登记**回来了。
 *
 *   这一条留着不是抠字眼：任务书写的是「一个已发布仓的两份清单互相矛盾」，
 *   而今天磁盘上的事实是「两份清单一致」，任何照抄任务书去下游写评论/开 issue 的人
 *   都会报出一个不存在的缺陷。
 *
 * ## dsh-suggest-ghost 的 peer 没逐字写 0.1.7-rc.1 —— 但**这不是矛盾**（2026-10-26 复核推翻）
 *
 * `dsh-suggest-ghost/package.json` 的 `@deepseek-ai/dsh-*` peer 里没有任何一处
 * 逐字出现 `0.1.7-rc.1`（`grep -c '0.1.7-rc.1' package.json` = **0**）。
 *
 * ⚠️ 曾经据此写过「两份声明互相矛盾」——**那个判断是错的，已撤回**：
 * `^0.1.1-rc.2` 展开是 `>=0.1.1-rc.2 <0.2.0-0`，在 `includePrerelease: true`（内核用的正是
 * 这个口径）下**匹配** 0.1.7-rc.1。所以「逐字枚举」≠「范围匹配」，两份声明**一致**，
 * 这一代**不需要**单独补枚举。别把这条再当成缺陷报出去。
 *
 * 原文保留于此仅作方法论记录：
 * 那一个组合代上，脚踩两条船。**本模块按 7 代（含 0.1.7-rc.1）跑回归，
 * 就是要让这处矛盾在真实内核上显形，而不是靠读 package.json 猜。**
 *
 * ## 用法
 *
 *     import { KERNEL_GENERATIONS, GENERATION_IDS } from './cross-kernel/generations.ts';
 *
 * 每个条目：
 * - `id`         semver 精确版本（发布 tag）；也是 `--kernel-root/<id>` 的目录名
 * - `ceiling`    该 tuple 的显式排他上界（**可选**，见 `KernelGeneration` 的字段注释）
 * - `bootModel`  该代次树的装配形状，决定回归脚本怎么找到 boot 入口
 * - `notes`      逐代次备注（装配形状 / 已知坑），供人读与产物留痕
 *
 * ## 这里**不再有** `peerRange` 字段（Gitea #254，2026-12-25）
 *
 * 它原先写的是「该代次在 package.json 里应枚举的 caret 范围」（`^0.2.2-alpha.2` 之类），
 * 于是「哪条声明覆盖这一代」这件事有**两份**：本字段一份、`package.json` 一份，
 * 而 #254 报的正是这两份各写各的（engines 有 `>=0.3.0-rc.1 <0.4.0-0`，
 * peer 链只到 `^0.3.0-rc.1`）。现在声明面整体由 `./declaration.ts` 从 `id` + `ceiling`
 * **推导**，本字段删除；要问「某一代被哪条条款覆盖」用 `coveringClause(id)`，
 * 它给的是推导结果，不是手抄。
 *
 * ⚠️ 连带作废的还有上面那节「peer 没逐字写 0.1.7-rc.1」的**结论形态**：
 * 推导出来的 peer 是逐代条款（`>=0.1.7-rc.1 <0.1.8-0`），0.1.7-rc.1 **就在里面**，
 * 不再依赖「caret 的范围顺带匹配」。那节的历史判断仍然成立（当时确实不是缺陷），
 * 但今天它已经不是一个需要解释的现象。
 *
 * @module dsh-suggest-ghost/cross-kernel/generations
 */

/**
 * 逐代次的装配形状。
 *
 * - `app-boot`：树顶层有 `@deepseek-ai/dsh-app-boot`，可与 dsh-later 脚本一样
 *   直接 `import(<root>/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js)`。
 * - `app-boot-mismatched`：顶层**有** `dsh-app-boot`（可 import，形状没问题），
 *   但它解析到的版本与被测代次**不同版**。历史上只有 `0.1.5-rc.1` 是这种：
 *   树是 pnpm 布局，`node_modules/@deepseek-ai/dsh-app-boot` 是指向
 *   `.pnpm/@deepseek-ai+dsh-app-boot@0.1.5-rc.3_.../node_modules/@deepseek-ai/dsh-app-boot`
 *   的**软链**，内容为 **0.1.5-rc.3**，而同树 `dsh` 自己是 0.1.5-rc.1。
 *   跑得起来，但跑的是同代最新补丁的启动器——这条差异必须留痕，不能默默算同版。
 *   ⚠️ **表里当前没有条目用这一形状**：那棵 rc.1 树已在 2026-10-26 被重装成自洽的 rc.3
 *   （见 `0.1.5-rc.3` 条目与 FINDINGS §9）。这条形状留着是为了它再次出现时认得出来。
 *
 * **（一棵被三个人先后误判、且归因也判错过的树，留在这里省下下一次）**
 *
 * 事实（2026-10-23 17:3x 复核，全部用 `existsSync`/`lstatSync`/`realpathSync` 打精确路径）：
 * `0.1.5-rc.1/node_modules/@deepseek-ai/` 有 **241** 个条目，`dsh-app-boot` 与
 * `dsh-base` **在顶层确实存在**（所以「它缺 app-boot」是错的），
 * 但二者都是软链、指向 **0.1.5-rc.3**（所以「它就是 0.1.5-rc.1 的树」也是错的）；
 * 且 `.pnpm/node_modules` 这一层**不存在**（所以「靠 .pnpm/node_modules 兜底」还是错的）。
 *
 * 归因也要纠正一次：一度把"读数前后不一致"解释成**树正在被安装**（moving target）。
 * 本次复核的证据不支持该解释：`.npmrc` / `pnpm-lock.yaml` / `package.json` 的 mtime
 * 分别是 17:31:07 / 17:31:14 / 17:31:14，树根 mtime 17:33:21，而我们在 17:33 之后
 * 反复读数；两次相隔 6 秒的读数（条目 241、app-boot 目标版本 0.1.5-rc.3）**逐字相同**，
 * 且 `ps` 下没有任何 pnpm/npm 安装进程。**树读写期间是稳定的**，不一致来自探测手法，
 * 不来自并发安装。把它记成 moving target 会让人以为"等它跑完就好"，而真正该做的是
 * 换探测手法——错误归因比错误读数更贵。
 *
 * 具体的探测陷阱（三条，各自都会给出"看着像已验证"的错答案）：
 *   - `readlink -f <不存在路径>` 会**原样回显**输入路径，看着像存在；
 *   - `find node_modules -name dsh-app-boot` 会**穿进 .pnpm store**、匹配到软链目标，
 *     于是"顶层没有"这个结论其实是"我看到的是 store 里那份"；
 *   - `[ -e <断链>/ ]`（带尾斜杠）对**断链**返回 false，而不带斜杠的同一路径返回 true。
 *
 * 结论：判树形状只用精确路径的 `existsSync` + `lstatSync`(是不是软链) + `realpathSync`
 * + **把版本号一并打出来**——`existsSync` 为真只证明"有启动器"，不证明"是这一版启动器"。
 */
export interface KernelGeneration {
  /** semver 精确版本（发布 tag）；也是 `--kernel-root/<id>` 的目录名。 */
  readonly id: string;
  /** 该代次树的装配形状，决定回归脚本怎么找到 boot 入口（见本文件头的 `BootModel`）。 */
  readonly bootModel: 'app-boot' | 'app-boot-mismatched';
  readonly hasAppBoot: boolean;
  readonly hasDshBase: boolean;
  /** 现场安装后 `node_modules/@deepseek-ai` 的条目数；没量过写 `null`。 */
  readonly observedEntries: number | null;
  /**
   * 该代所在 tuple（`major.minor.patch`）的**显式排他上界**（Gitea #254）。
   *
   * 不写就是推导值「下一 patch 的 `-0`」。写了就以它为准，且**同 tuple 各代必须写同一个值**
   * （`declaration-ceiling-smoke.ts` 钉这条）。现状：`0.3.0` 段与 `0.4.0` 段都是
   * `0.5.0-0` —— 对 0.4 段而言这不是放宽而是**对齐**：它的推导值 `0.4.1-0` 比 0.3 段
   * 已声明的更窄，不写就会多出一条被整个包含的条款。
   *
   * 它同时喂 `engines.dsh` 与 6 枚 peer（见 `./declaration.ts`），所以「两侧不同源」
   * 这件事在本文件里只有一处可写。
   */
  readonly ceiling?: string;
  /** 逐代次备注（装配形状 / 已知坑），供人读与产物留痕。 */
  readonly notes: string;
}

export const KERNEL_GENERATIONS: readonly KernelGeneration[] = [
  // 0.1.1-rc.2 **已从支持列表删除**（2026-10-26）。原因不是"修不动"，而是硬约束：
  //
  // 本插件 client 的 `inject` 里有 `remote.settings`，而 0.1.1 的前端**根本没有
  // 这个服务**——`dsh-api-remotes/lib/client.js` 里 `settings` 命名空间在 0.1.2 才出现
  // （0.1.1 的官方设置 UI 走 `connection.api.settings`）。cordis 对 `inject` 是**静态
  // park**：声明了拿不到就整条 fiber 不激活，运行时降级不可行。实测加一个不存在的
  // `remote.NOPE` 得到的报错与 0.1.1 上一模一样（`pending (waiting for service: …)`）。
  //
  // 两条改法都堵死：① 去掉 `remote.settings` 的 inject ⇒ 0.2.1 上插件直接
  // `dsh-suggest-ghost: failed`（属性读被 Proxy 拦）；② 按代次声明两套 inject ⇒
  // `inject` 是模块级静态数组，做不到。
  //
  // 唯一可行的是改成注入 `connection` 再运行时择路，但那要重验另外六代的 GUI，
  // 且本机这棵树被 npm 重装过（198 → 196 包），修好也无法证明对原始 0.1.1 有效。
  // 故明确不支持，而非"待修"。
  {
    id: '0.1.2-rc.1',
    bootModel: 'app-boot',
    hasAppBoot: true,
    hasDshBase: true,
    observedEntries: 224,
    notes: '树为 npm 扁平布局，顶层 app-boot/dsh-base 齐备。',
  },
  {
    id: '0.1.5-rc.3',
    bootModel: 'app-boot',
    hasAppBoot: true,
    hasDshBase: true,
    observedEntries: 241,
    notes:
      '**完整且自洽的树：@deepseek-ai 共 241 项**，顶层 dsh / dsh-base / dsh-app-boot / ' +
      'dsh-session-projection **全部是 0.1.5-rc.3**（2026-10-26 复核）。' +
      'peer 用 `^0.1.5-rc.1`（范围在 includePrerelease 下匹配 rc.3），门禁判 MET。' +
      '⚠️ 历史：这里原本登记的是 `0.1.5-rc.1`，那是一棵**混合树**（dsh 是 rc.1、' +
      'dsh-app-boot 软链到 rc.3，241 项）。2026-10-26 在本机给该树补装依赖时被 npm ' +
      '删空、随后重建失败，rc.1 目录已不存在；现存的是自洽的 rc.3 树。' +
      '因此**该代次此前的 rc.1 结论不能直接套到 rc.3 上**，需要在 rc.3 上重跑才有结论。',
  },
  {
    id: '0.1.7-rc.1',
    bootModel: 'app-boot',
    hasAppBoot: true,
    hasDshBase: true,
    observedEntries: 278,
    notes:
      '**组合代**（dsh-later 记为 load-bearing，见其 upstream-compat 头注释与 docs/verification.md）：' +
      '本代已删消息 source.kind:"plugin"（v4 准入会 throw），但 renderEveryReminderBatchFraming ' +
      '改名与 allocateScheduleId 删除都还没发生——即「旧符号还在、旧 kind 已死」。' +
      '任何按符号存在性做的分代在这一代上必然判错。' +
      '本仓 engines.dsh 覆盖本代，但 peer 枚举**不含**本代（见文件头）。',
  },
  {
    id: '0.1.7-rc.2',
    bootModel: 'app-boot',
    hasAppBoot: true,
    hasDshBase: true,
    observedEntries: 284,
    notes: '组合代的下一格：符号改名/删除在本代落地。本仓 peer 枚举含本代。',
  },
  {
    id: '0.2.0-rc.2',
    bootModel: 'app-boot',
    hasAppBoot: true,
    hasDshBase: true,
    observedEntries: 289,
    notes:
      '本仓 devDependencies 钉的就是 0.2.0-rc.2，即「本地那一版内核」。' +
      '按 dsh-later 的判定语义，0.2.0 及以前仍只认 dsh-* peerDependencies，engines.dsh 不单独决定。',
  },
  {
    id: '0.2.1-rc.2',
    bootModel: 'app-boot',
    hasAppBoot: true,
    hasDshBase: true,
    observedEntries: 306,
    notes:
      '分水岭：0.2.1 起 engines.dsh **单独决定**准入（老内核不读它）。' +
      '注意本仓 engines.dsh 的范围 `>=0.2.0-rc.2 <0.2.2-0` 覆盖本代，peer 枚举也含本代。',
  },
  {
    // issue #121（内核 0.2.2 适配）登记。登这一代**不是**宣称"支持 0.2.2"，而是让
    // `register()` 的返回契约变化（同步 disposer → 可调用 thenable / `Promise<ProjectionHandle>`）
    // 在真内核上显形，而不是停在读 d.ts 那一层。
    id: '0.2.2-alpha.2',
    bootModel: 'app-boot',
    hasAppBoot: true,
    hasDshBase: true,
    observedEntries: 331,
    notes:
      '树为 npm 扁平布局且**自洽**：`@deepseek-ai` 共 331 项，dsh / dsh-app-boot / dsh-base / ' +
      'dsh-session / dsh-session-projection 等 11 个被测包**全部 0.2.2-alpha.2**' +
      '（2026-10-30 现场安装并逐包核对版本，非软链混版树）。' +
      '（史料，Gitea #254 之前）本条当时的 `peerRange` 写 `^0.2.0-rc.2` 不是笔误：' +
      '内核准入按 `includePrerelease: true` 匹配（`dsh-app-boot/lib/index.js` 的 `satisfies()`），' +
      '该范围**覆盖**本代——用 0.2.1-rc.4 树里那份真的 `evaluatePluginCompatibility` 跑本仓 ' +
      'manifest，0.2.1-rc.5 / 0.2.2-alpha.1 / 0.2.2-alpha.2 全判 MET。' +
      '⚠️ 但**安装面**（npm/pnpm 自己解 peer，`includePrerelease: false`）不匹配：' +
      '`^0.2.0-rc.2` 对 0.2.2-alpha.2 返回 false。这是"装不进 workspace"级的约束，' +
      '**不是**"内核拒绝装载"级的约束，两者不可混（issue #121 第 4 条只说了前一半）。' +
      '✅ 2026-11-09 修复（issue #149）：package.json peerDependencies 已补 `^0.2.2-alpha.2`，' +
      '安装面现在匹配本代。' +
      '本代是 alpha：**不构成对 0.2.2 正式版的承诺**，正式版发布后要另登一条重跑才有结论。',
  },
  {
    // issue #149（内核 0.2.2-rc.1 已是 latest，但 engines.dsh 匹配不到）登记。
    // 0.2.2-rc.1 于 2026-11-04 发布并转正 `latest`，代码已按 #121 完成适配（0.9.0），
    // 但声明面把新内核整个挡在门外。修复：engines.dsh 追加 `>=0.2.2-alpha.2 <0.2.3-0`，
    // peerDependencies 补 `^0.2.2-alpha.2`。
    id: '0.2.2-rc.1',
    bootModel: 'app-boot',
    hasAppBoot: true,
    hasDshBase: true,
    observedEntries: null, // 待现场安装后填写
    notes:
      '2026-11-04 发布，当前 `latest`。代码适配完成（0.9.0，按 #121），但 engines.dsh 旧范围' +
      ' `>=0.2.0-rc.2 <0.3.0-0` 在 node-semver 默认规则下匹配不到 0.2.2-rc.1（tuple [0,2,2] ' +
      '上没有预发布限定符），导致插件被硬 skip。' +
      '✅ 2026-11-09 修复：engines.dsh 改为 ' +
      '`>=0.1.2-rc.1 <0.2.0-0 || >=0.2.0-rc.2 <0.2.2-0 || >=0.2.2-alpha.2 <0.2.3-0`，' +
      'peerDependencies 补 `^0.2.2-alpha.2`。' +
      '本代是 rc：**不构成对 0.2.2 正式版的承诺**，正式版发布后要另登一条重跑才有结论。',
  },
  {
    // 用户在 2026-11-20 把宿主从 0.2.2-rc.4 升到 rc.5 后登记。
    //
    // 登这一代的直接理由：**默认落脚点变了**。rc.5 是当前实际在跑的宿主，
    // 而矩阵此前只到 rc.1 —— 等于"用户正在用的那一代"没有验证记录。
    // 真 GUI 面没有重跑（见 notes），所以这条 GREEN 只覆盖装配/门禁/类型/投影四面。
    id: '0.2.2-rc.5',
    bootModel: 'app-boot',
    hasAppBoot: true,
    hasDshBase: true,
    observedEntries: 338,
    notes:
      '2026-11-20 现场安装并逐包核对：`@deepseek-ai` 共 338 项，其中 **327 项为 0.2.2-rc.5**，' +
      '其余为非同族包（libreoffice-kit/libreoffice-kit-wasm 0.2.3、cordis 4.1.0、' +
      'cosmokit 1.9.0、schemastery 3.19.0 等，各按自己的版本线走，不是混版）。' +
      'dsh / dsh-app-boot / dsh-base / dsh-llm / dsh-session 五个被测包**全部 0.2.2-rc.5**。' +
      '`^0.2.2-alpha.2` 在默认与 includePrerelease 两种语义下都匹配本代（已实测）。' +
      'rc.5 的 dsh-app-boot **有** `evaluatePluginCompatibility`（4 处命中），门禁面可判。' +
      '✅ 2026-11-20 补跑**真 GUI 面**：沙箱真宿主 + 真 Chromium，发真问题 → 真模型回合 → ' +
      '幽灵真上屏（`data-shown=1`、`display=block`、文本 33 字符，截图 ' +
      '`docs/cross-kernel-shots/0.2.2-rc.5-ui-ghost.png`）。六面齐（详见 FINDINGS §22.8）。' +
      '本代是 rc：**不构成对 0.2.2 正式版的承诺**。',
  },
  {
    // Gitea #238 / #239（内核 0.2.3 适配）登记。
    //
    // 登这一代的理由与前几条不同：不是"用户在跑它"，而是**本仓代码在它上面会编译失败**。
    // 0.2.3 线删掉了 `@deepseek-ai/dsh-session` 的 `./surface` 与 `./fork` 两个子路径导出，
    // 而 `src/generate.ts` 是全工作区唯一用 `./surface` 的地方 ⇒ 放开 engines 上界即
    // **编译期硬失败**（TypeScript 解析不到模块），不是静默降级。同批还有
    // `SessionOrigin` 新增 `'side'`（静默行为漂移，见 #239）。
    //
    // ⚠️ 树是 2026-12-11 现场 `npm install` 出来的（照 0.2.3-alpha.3 那棵的依赖清单，
    // 11 个包逐个钉 0.2.3-alpha.4），不是从别处拷的。
    id: '0.2.3-alpha.4',
    bootModel: 'app-boot',
    hasAppBoot: true,
    hasDshBase: true,
    observedEntries: 381,
    notes:
      '2026-12-11 现场安装并逐包核对：`@deepseek-ai` 共 381 项，其中 **370 个 `dsh*` 包全部为 ' +
      '0.2.3-alpha.4，混版 0**（其余为非同族包：cordis / cosmokit / schemastery / zod 等，' +
      '各按自己的版本线走）。dsh / dsh-app-boot / dsh-base / dsh-llm / dsh-session 五个被测包' +
      '**全部 0.2.3-alpha.4**。' +
      '本代 dsh-app-boot **有** `evaluatePluginCompatibility`（4 处命中），门禁面可判。' +
      '两处已核的破坏面：① `dsh-session` 的 `exports` 只剩 `.` / `./types` / `./src/*` / ' +
      '`./package.json`（`./surface`、`./fork`、`./locale/*.json` 都没了），但 `deriveEventMessage` ' +
      '等符号由主入口显式重导出（`lib/types/index.d.ts:24`）⇒ 改引主入口即可（#238）；' +
      '② `SessionOrigin` 从 `\'subagent\'` 扩成 `\'subagent\' | \'side\'`' +
      '（`lib/types/types.d.ts:108`）⇒ 受众判据要跟上（#239）。' +
      '本代是 **alpha**（registry 的 `alpha` dist-tag；`latest` 仍是 0.2.2-rc.5）：' +
      '**不构成对 0.2.3 正式版的承诺**，正式版发布后要另登一条重跑才有结论。' +
      '真 GUI 面与设置面**未跑**（登记时只跑装配/门禁/类型/投影四面），别把绿读成六面齐。',
  },
  {
    // Gitea #241（内核 0.3.0 换线准备）登记。
    //
    // 登这一代的理由与前面几条都不同：**不是**代码在它上面编译失败，也不是用户正在跑它，
    // 而是**上一条已适配的那根线被上游整体改名跳过了**。0.2.3 线只发了 4 个 alpha
    // （alpha.1~alpha.4，11-22 → 12-05）就没有 rc、没有正式版，直接改叫 0.3.0
    // （0.3.0-alpha.1 12-11 → 0.3.0-rc.1 12-12，只隔一天）。于是 #240 追加的那段
    // `>=0.2.3-alpha.4 <0.2.4-0` 虽然如实覆盖了 0.2.3 线，却**挡不住 0.3.0**：
    // 实测 `0.3.0-alpha.1` / `0.3.0-rc.1` 对改前的 engines.dsh 都是 false。
    // ⇒ 缺的是**声明面把 0.3.0 放进来**，加在这一代上重跑四面；代码面 #240 已经适配完。
    //
    // ⚠️ 树是 2026-12-14 现场 `npm install` 出来的（照 0.2.3-alpha.4 那棵的依赖清单，
    // 11 个包逐个钉 0.3.0-rc.1），不是从别处拷的。安装期有一条 **EBADENGINE**：
    // `@deepseek-ai/dsh@0.3.0-rc.1` 要 `node ^24.22.3 || >=26.13.1`，本机是 v24.22.0。
    // 它只是 warn、树装全了（666 包），**但本仓 `engines.node` 写的是 `^22.19 || >=24`**
    // ——两边口径不一致这件事记在这里，别把它读成"已验证 Node 版本满足"。
    id: '0.3.0-rc.1',
    ceiling: '0.5.0-0',
    bootModel: 'app-boot',
    hasAppBoot: true,
    hasDshBase: true,
    observedEntries: 390,
    notes:
      '2026-12-14 现场安装并逐包核对：`@deepseek-ai` 共 390 项，其中 **379 个 `dsh*` 包全部为 ' +
      '0.3.0-rc.1，混版 0**（其余 11 项为非同族包：cordis / cordis-plugin-* / cosmokit / ' +
      'schemastery / libreoffice-kit* / node-addon-system*，各按自己的版本线走）。' +
      'dsh / dsh-app-boot 两个被测包**均为 0.3.0-rc.1**，`.bin/dsh` 软链在位。' +
      '本代 dsh-app-boot **有** `evaluatePluginCompatibility`（1 处命中）且**有** ' +
      '`unmetRequirements`（1 处命中）⇒ 准入口径是 `engines.dsh` 单独决定，门禁面可判。' +
      '两处已核的延续面：① `dsh-session` 的 `exports` 与 0.2.3-alpha.4 **逐字相同**' +
      '（`.` / `./types` / `./src/*` / `./package.json`，`./surface`、`./fork` 仍无）⇒ #238 的' +
      '「改引主入口」在 rc.1 上继续成立；② `dsh-settings` 的 `SettingsForms`（`:62`）仍**无** ' +
      '`register`，实例方法行号相对 alpha.4 **整体下移 2 行**（`configure:80` ' +
      '`prepareDocument:93` `describe:98` `update:104` `replace:110` `mutate:116`）⇒ ' +
      '探针 1/3 的取证坐标按 rc.1 重写，别照抄 alpha.4 的行号。' +
      '⚠️ **一处新的代次差异，本插件判据已经覆盖、但取证要重打**：`SessionOrigin` 从 ' +
      '`\'subagent\' | \'side\'` 扩成**三值** `\'subagent\' | \'side\' | \'rewind\'`' +
      '（`dsh-session/lib/types/types.d.ts:116`；校验在 `lib/index.js:362`）。' +
      '而 `rewind` 与另两个**不同构**——它是**侧栏行**：' +
      '`dsh-client-ui-workspace/src/client/tree.ts:255` 的 `sessionVisible` 只把 ' +
      '`subagent`/`side` 判 false，`dsh-api-session-controller/src/list.ts:181` 的注释原话' +
      '「Subagent children and side conversations are not sidebar rows, so they take no ' +
      'result slot; **a rewind child is one**」。⇒ `ABSENT_ORIGINS` **不该**收它：' +
      '#239 选枚举表而不是「非空即跳」时预言的「新值先放行 ⇒ 多花一次调用」正好在这里兑现，' +
      '而且放行的方向是对的（有人可能正在看这条会话）。' +
      '另注：`@deepseek-ai/dsh-client-ui-rewind` 这个 bundle 在 0.3.0-alpha.1 被**移除**' +
      '（`dsh/docs/upgrade-guide/v0.3.0-alpha.1/client-ui-rewind-removed/`），本树里' +
      '**没有任何包再创建** `origin: \'rewind\'` 的会话（`grep -RIn "origin: \'rewind\'"` 零命中）' +
      '⇒ 该值今天只存在于历史会话上。' +
      '本代是 **rc**（registry 的 `next` dist-tag；`latest` 仍是 0.2.2-rc.5）：' +
      '**不构成对 0.3.0 正式版的承诺**，正式版发布后要另登一条重跑才有结论。' +
      '真 GUI 面与设置面**未跑**（与 0.2.2-rc.1 / 0.2.3-alpha.4 同口径），别把绿读成六面齐。',
  },
  {
    // Gitea #241 续（2026-12-15）：用户把宿主重启到 0.3.0-rc.2 后登记。
    //
    // 登这一代**不需要动任何声明**：#241 那轮按"逐 tuple 显式条款"追加的
    // `>=0.3.0-rc.1 <0.4.0-0`（engines）与 `^0.3.0-rc.1`（六个 peer，展开即
    // `>=0.3.0-rc.1 <0.4.0-0`）在两种 semver 口径下都覆盖 rc.2（实测）。
    // 这正是那条决策买到的东西：换一根同元组的 rc 只花"登记 + 重跑"，不花"改声明"。
    //
    // ⚠️ 树是 2026-12-15 现场 `npm install` 出来的（照 rc.1 那棵的依赖清单，
    // 11 个包逐个钉 0.3.0-rc.2），不是从别处拷的。安装期同样有 EBADENGINE
    // （dsh@0.3.0-rc.2 要 node ^24.22.3 || >=26.13.1，本机 v24.22.0），只 warn、树装全。
    id: '0.3.0-rc.2',
    ceiling: '0.5.0-0',
    bootModel: 'app-boot',
    hasAppBoot: true,
    hasDshBase: true,
    observedEntries: 389,
    notes:
      '2026-12-15 现场安装并逐包核对：`@deepseek-ai` 共 389 项，其中 **378 个 `dsh*` 包全部为 ' +
      '0.3.0-rc.2，混版 0**（其余 11 项为非同族包：cordis / cordis-plugin-* / cosmokit / ' +
      'schemastery / libreoffice-kit* / node-addon-system*，各按自己的版本线走）。' +
      '本代 dsh-app-boot **有** `evaluatePluginCompatibility`（1 处）且**有** `unmetRequirements`' +
      '（1 处）⇒ 准入口径是 `engines.dsh` 单独决定。' +
      '**与 rc.1 在三个探针上逐格同形**（2026-12-15 实测）：' +
      '① `dsh-settings/lib/types/index.d.ts` 与 rc.1 的那份 **diff 为空**' +
      '（SettingsForms `:62`、六个实例方法 `:80/:93/:98/:104/:110/:116`，无 register）；' +
      '② `dsh-session-projection/lib/index.js` 的 `register` 在 `:100`、' +
      '`Object.assign(dispose, {then,catch,finally})` 在 `:114`，与 rc.1 同形；' +
      '③ `SessionOrigin` 仍是三值 `\'subagent\' | \'side\' | \'rewind\'`' +
      '（`dsh-session/lib/types/types.d.ts:116`），`dsh-session` 的 exports 仍是 ' +
      '`.` / `./types` / `./src/*` / `./package.json`。' +
      '⇒ 取证坐标与 rc.1 完全一致，`kernel-compat.ts` 的 rc.2 三格照 rc.1 抄、只换树路径。' +
      '本代是 **rc**（registry 的 `latest` 与 `next` 都是它）：' +
      '**不构成对 0.3.0 正式版的承诺**，正式版发布后要另登一条重跑才有结论。',
  },
  {
    // Gitea #241 三续（2026-12-17）：用户把宿主重启到 0.3.0-rc.3 后登记。
    //
    // 与 rc.2 同一条判据：**不需要动任何声明**。#241 追加的 `>=0.3.0-rc.1 <0.4.0-0`
    // （engines）与 `^0.3.0-rc.1`（六个 peer，展开即同一区间）在两种 semver 口径下
    // 都覆盖 rc.3——2026-12-17 用 **rc.3 自己的** `evaluatePluginCompatibility` 实测判 MET
    // （返回 `undefined` 即"每条要求都满足"；同一调用对 `0.4.0-rc.1` 才报 unmet）。
    // 同元组换 rc 仍然只花"登记 + 重跑"，不花"改声明"。
    //
    // ⚠️ 树是 2026-12-17 现场 `npm install` 出来的（照 rc.2 那棵的依赖清单，
    // 11 个包逐个钉 0.3.0-rc.3），不是从别处拷的。安装期同样有 EBADENGINE
    // （dsh@0.3.0-rc.3 要 node ^24.22.3 || >=26.13.1，本机 v24.22.0），只 warn、树装全。
    id: '0.3.0-rc.3',
    ceiling: '0.5.0-0',
    bootModel: 'app-boot',
    hasAppBoot: true,
    hasDshBase: true,
    observedEntries: 389,
    notes:
      '2026-12-17 现场安装并逐包核对：`@deepseek-ai` 共 389 项，其中 **378 个 `dsh*` 包全部为 ' +
      '0.3.0-rc.3，混版 0**（其余 11 项为非同族包：cordis / cordis-plugin-* / cosmokit / ' +
      'schemastery / libreoffice-kit* / node-addon-system*，各按自己的版本线走）。' +
      '`dsh` 与 `dsh-app-boot` 两个被测包**均为 0.3.0-rc.3**，`.bin/dsh` 软链在位。' +
      '本代 dsh-app-boot **有** `evaluatePluginCompatibility`（1 处），`unmetRequirements` ' +
      '在 `:1426` 定义、`:1461` 调用 ⇒ 准入口径是 `engines.dsh` 单独决定。' +
      '**与 rc.2 在四个探针上逐格同形**（2026-12-17 实测）：' +
      '① `dsh-settings/lib/types/index.d.ts` 与 rc.2 的那份 **diff 为空**' +
      '（SettingsForms `:62`、六个实例方法 `:80/:93/:98/:104/:110/:116`，无 register）；' +
      '② `dsh-session-projection/lib/index.js` 的 `register` 在 `:100`、' +
      '`Object.assign(dispose, {then,catch,finally})` 在 `:114`；' +
      '③ `SessionOrigin` 仍是三值 `\'subagent\' | \'side\' | \'rewind\'`' +
      '（`dsh-session/lib/types/types.d.ts:116`），`dsh-session` 的 exports 仍是 ' +
      '`.` / `./types` / `./src/*` / `./package.json`；' +
      '④ `dsh-api-remotes/lib/client.js` 的 typert 清单键是 `models/catalog`' +
      '（service `modelController`，内核源坐标 `packages/api/settings-controller/src/models.ts:144`），' +
      '旧名 `session/modelCatalog` grep 计数 **0**。' +
      '⇒ 取证坐标与 rc.2 完全一致，`kernel-compat.ts` 的 rc.3 四格照 rc.2 抄、只换树路径。' +
      '本代是 **rc**（registry 的 `latest` 与 `next` 都是它）：' +
      '**不构成对 0.3.0 正式版的承诺**，正式版发布后要另登一条重跑才有结论。',
  },
  {
    // Gitea #241 四续（2026-12-22）：用户把宿主重启到 0.3.0-rc.4 后登记。
    //
    // 与 rc.2 / rc.3 同一条判据：**不需要动任何声明**。#241 追加的
    // `>=0.3.0-rc.1 <0.4.0-0`（engines）与 `^0.3.0-rc.1`（六个 peer，展开即同一区间）
    // 在两种 semver 口径下都覆盖 rc.4——2026-12-22 用 **rc.4 自己的**
    // `evaluatePluginCompatibility` 实测判 MET（返回 `undefined` 即"每条要求都满足"；
    // 同一调用对 `0.4.0-rc.1` 才报 unmet）。同元组换 rc 仍然只花"登记 + 重跑"。
    //
    // ⚠️ 树是 2026-12-22 现场 `npm install` 出来的（照 rc.3 那棵的依赖清单，
    // 11 个包逐个钉 0.3.0-rc.4，树根留了 `.xk-pinned` 标记），不是从别处拷的。
    // 安装期同样有 EBADENGINE（dsh@0.3.0-rc.4 要 node ^24.22.3 || >=26.13.1，
    // 本机 v24.22.0），只 warn、树装全。
    //
    // 升级指南侧：安装包的 `docs/upgrade-guide/README.md` 索引最上一节仍是
    // `v0.3.0-rc.2`（没有 `v0.3.0-rc.3` 一节）⇒ **rc.3 → rc.4 零文档化破坏**，
    // 与四面逐格同形的实测互相印证。
    id: '0.3.0-rc.4',
    ceiling: '0.5.0-0',
    bootModel: 'app-boot',
    hasAppBoot: true,
    hasDshBase: true,
    observedEntries: 389,
    notes:
      '2026-12-22 现场安装并逐包核对：`@deepseek-ai` 共 389 项，其中 **378 个 `dsh*` 包全部为 ' +
      '0.3.0-rc.4，混版 0**（其余 11 项为非同族包：cordis / cordis-plugin-* / cosmokit / ' +
      'schemastery / libreoffice-kit* / node-addon-system*，各按自己的版本线走）。' +
      '`dsh` 与 `dsh-app-boot` 两个被测包**均为 0.3.0-rc.4**，`.bin/dsh` 软链在位。' +
      '本代 dsh-app-boot **有** `evaluatePluginCompatibility`（1 处），`unmetRequirements` ' +
      '在 `:1426` 定义、`:1461` 调用 ⇒ 准入口径是 `engines.dsh` 单独决定。' +
      '**与 rc.3 在四个探针上逐格同形**（2026-12-22 实测）：' +
      '① `dsh-settings/lib/types/index.d.ts` 与 rc.3 的那份 **diff 为空**' +
      '（SettingsForms `:62`、六个实例方法 `:80/:93/:98/:104/:110/:116`，无 register）；' +
      '② `dsh-session-projection/lib/index.js` 的 `register` 在 `:100`、' +
      '`Object.assign(dispose, {then,catch,finally})` 在 `:114`；' +
      '③ `SessionOrigin` 仍是三值 `\'subagent\' | \'side\' | \'rewind\'`' +
      '（`dsh-session/lib/types/types.d.ts:116`），`dsh-session` 的 exports 仍是 ' +
      '`.` / `./types` / `./src/*` / `./package.json`；' +
      '④ `dsh-api-remotes/lib/client.js` 的 typert 清单键是 `models/catalog`' +
      '（service `modelController`，内核源坐标 `packages/api/settings-controller/src/models.ts:144`），' +
      '旧名 `session/modelCatalog` grep 计数 **0**。' +
      '⇒ 取证坐标与 rc.3 完全一致，`kernel-compat.ts` 的 rc.4 四格照 rc.3 抄、只换树路径。' +
      '本代是 **rc**（registry 的 `latest` 与 `next` 都是它）：' +
      '**不构成对 0.3.0 正式版的承诺**，正式版发布后要另登一条重跑才有结论。',
  },
  {
    // Gitea #254（2026-12-25）登记：内核 `next` 通道已指向 0.3.0-rc.5。
    //
    // 与 rc.4 同一条判据：**不需要动任何声明**——#241 追加的 `>=0.3.0-rc.1 <0.4.0-0`
    // （engines）与 `^0.3.0-rc.1`（六枚 peer，caret 展开即同一区间）在两种 semver 口径下
    // 都覆盖 rc.5。同元组换 rc 仍然只花「登记 + 重跑」。
    //
    // ⚠️ 树是 2026-12-25 现场 `npm install` 出来的（照 rc.4 那棵的依赖清单，
    // 11 个包逐个钉 0.3.0-rc.5，树根留了 `.xk-pinned` 标记），不是从别处拷的。
    id: '0.3.0-rc.5',
    ceiling: '0.5.0-0',
    bootModel: 'app-boot',
    hasAppBoot: true,
    hasDshBase: true,
    observedEntries: 389,
    notes:
      '2026-12-25 现场安装并逐包核对：`@deepseek-ai` 共 389 项，其中 **378 个 `dsh*` 包全部为 ' +
      '0.3.0-rc.5，混版 0**（其余 11 项为非同族包：cordis 4.2.1 / cosmokit / schemastery 3.20.1 / ' +
      'libreoffice-kit* / node-addon-system*，各按自己的版本线走）。' +
      '`dsh` 与 `dsh-app-boot` 两个被测包**均为 0.3.0-rc.5**，`.bin/dsh` 软链在位。' +
      '本代 dsh-app-boot **有** `evaluatePluginCompatibility`（`lib/index.js:1458`）且**有** ' +
      '`unmetRequirements`（`:1426` 定义、`:1461` 调用）⇒ 准入口径是 `engines.dsh` 单独决定。' +
      '**与 rc.4 在四个探针上逐格同形**（2026-12-25 实测）：' +
      '① `dsh-settings/lib/types/index.d.ts` 与 rc.4 的那份 **diff 为空**' +
      '（SettingsForms `:62`、六个实例方法 `:80/:93/:98/:104/:110/:116`，无 register）；' +
      '② `dsh-session-projection/lib/index.js` 的 `register` 在 `:100`、' +
      '`Object.assign(dispose, {then,catch,finally})` 在 `:114`，与 rc.4 逐字同形；' +
      '③ `SessionOrigin` 仍是三值 `\'subagent\' | \'side\' | \'rewind\'`' +
      '（`dsh-session/lib/types/types.d.ts:116`），`dsh-session` 的 exports 仍是 ' +
      '`.` / `./types` / `./src/*` / `./package.json`；' +
      '④ `dsh-api-remotes/lib/client.js` 的 typert 清单键是 `models/catalog`（计数 1）、' +
      '旧名 `session/modelCatalog` 计数 **0**。' +
      '⇒ 取证坐标与 rc.4 完全一致，`kernel-compat.ts` 的 rc.5 四格照 rc.4 抄、只换树路径。' +
      '本代是 **rc**（registry 的 `next`；`latest` 仍是 0.3.0-rc.4）：' +
      '**不构成对 0.3.0 正式版的承诺**，正式版发布后要另登一条重跑才有结论。',
  },
  {
    // Gitea #254（2026-12-25）登记：内核 `alpha` 通道指向 0.4.0-alpha.1。
    //
    // 登这一代要**同时动声明面**，与前几条都不同：0.4 线原本被 `<0.4.0-0` 整个关在门外
    // （semver 里 `0.4.0-alpha.1 > 0.4.0-0`）。#254 的处置是把末段上界抬到 `<0.5.0-0`
    // 并把 engines / peer 收成由本表推导（见 `./declaration.ts`），于是「登记」与
    // 「放行 0.4」是同一件事的两半。
    //
    // ⚠️ 树是 2026-12-25 现场 `npm install` 出来的（照 rc.5 那棵的依赖清单，11 个包
    // 逐个钉 0.4.0-alpha.1，树根留了 `.xk-pinned` 标记），不是从别处拷的。
    id: '0.4.0-alpha.1',
    ceiling: '0.5.0-0',
    bootModel: 'app-boot',
    hasAppBoot: true,
    hasDshBase: true,
    observedEntries: 387,
    notes:
      '2026-12-25 现场安装并逐包核对：`@deepseek-ai` 共 387 项，其中 **376 个 `dsh*` 包全部为 ' +
      '0.4.0-alpha.1，混版 0**；非 dsh 的 11 项里 **cordis 4.2.2-alpha.3 / cosmokit 1.10.2-alpha.3 / ' +
      'schemastery 3.20.2-alpha.3 也走了 alpha 线**（rc.5 那棵是 4.2.1 / 3.20.1 的正式版）。' +
      '⚠️ 这条对本仓有实际影响：`@deepseek-ai/cordis` 的 peer 写 `^4.0.1`，而 npm 解 peer ' +
      '**不带** `includePrerelease` ⇒ `4.2.2-alpha.3` 对它判假。这是**安装面**的告警，' +
      '不是准入面的拒绝（门禁走 `includePrerelease: true`，且 `engines.dsh` 在场时**单独**决定）。' +
      '**包集合变了**：相对 rc.5 掉 8 个（dsh-tool-ralph / dsh-workflow / dsh-tool-workflow / ' +
      'dsh-tool-exec-host / dsh-agent-tool-presentation / dsh-client-ui-workflow-run / ' +
      'dsh-experimental-ralph-bundle / dsh-workflow-ptc）、进 6 个（dsh-auxiliary-model / ' +
      'dsh-client-ui-code-viewer / dsh-client-ui-worktree / dsh-exec-host-policy / ' +
      'dsh-progress-updates / dsh-session-environment），389 → 387。' +
      '18 个都不在本仓的 peer / 依赖面上（与 dsh-later 同一轮取证的结论一致）。' +
      '**四个探针的形状**（2026-12-25 实测）：① `dsh-settings/lib/types/index.d.ts` 与 rc.4 ' +
      '**diff 为空**（行号同 rc.4：`:62` / `:80` / `:93` / `:98` / `:104` / `:110` / `:116`）；' +
      '② `dsh-session-projection/lib/index.js` 仍是 `callable-thenable`，但**行号位移**：' +
      '`register` 在 `:88`、`Object.assign(dispose, {then,catch,finally})` 在 `:102`' +
      '（rc.4 是 `:100` / `:114`）⇒ 取证坐标必须按本代重写，别照抄；' +
      '③ `SessionOrigin` 仍是三值（`dsh-session/lib/types/types.d.ts:117`），' +
      '`dsh-session` 的 exports 仍是 `.` / `./types` / `./src/*` / `./package.json`；' +
      '④ `dsh-api-remotes/lib/client.js` 的 `models/catalog` 计数 1、旧名计数 0。' +
      '本代 dsh-app-boot **有** `evaluatePluginCompatibility`（`:1458`）与 `unmetRequirements`' +
      '（`:1426` / `:1461`）⇒ 准入口径仍是 `engines.dsh` 单独决定。' +
      '本代是 **alpha**（registry 的 `alpha` 通道）：**不构成对 0.4.0 正式版的承诺**，' +
      '正式版发布后要另登一条重跑才有结论。',
  },
  {
    // Gitea #241 五续（2026-12-30）：用户把宿主重启到 0.4.0-rc.2 后登记。
    //
    // 声明面**不需要再动**：#254 之后 engines / peer 都由本表推导（`./declaration.ts`），
    // 0.4 段的条款是 `>=0.4.0-alpha.1 <0.5.0-0`，同段折叠取下界最低的那条 ⇒ 加一行
    // 0.4.0-rc.2 折叠后**逐字不变**（`sync-declaration.ts` 跑出来与现状相同）。
    // 用 rc.2 自己的 `evaluatePluginCompatibility` 实测判 MET（对 `0.5.0-alpha.1` 才报 unmet）。
    //
    // ⚠️ 树是 2026-12-30 现场 `npm install` 出来的（照 rc.1 那棵的依赖清单，
    // 11 个包逐个钉 0.4.0-rc.2，树根留 `.xk-pinned`）。安装期同样有 EBADENGINE
    // （dsh@0.4.0-rc.2 要 node ^24.22.3 || >=26.13.1，本机 v24.22.0），只 warn、树装全。
    // 与 alpha.1 不同，这棵树的 cordis / cosmokit / schemastery 是**正式版**
    // （4.3.0 / 1.11.0 / 3.21.0），§31.4 第 2 条那条安装面告警在这里不成立。
    id: '0.4.0-rc.2',
    ceiling: '0.5.0-0',
    bootModel: 'app-boot',
    hasAppBoot: true,
    hasDshBase: true,
    observedEntries: 392,
    notes:
      '2026-12-30 现场安装并逐包核对：`@deepseek-ai` 共 392 项，其中 **381 个 `dsh*` 包全部为 ' +
      '0.4.0-rc.2，混版 0**；非 dsh 的 11 项里 cordis **4.3.0** / cosmokit **1.11.0** / ' +
      'schemastery **3.21.0** 都是正式版（alpha.1 那棵走的是 alpha 线，见上条的告警）。' +
      '`dsh` 与 `dsh-app-boot` 两个被测包**均为 0.4.0-rc.2**，`.bin/dsh` 软链在位。' +
      '本代 dsh-app-boot **有** `evaluatePluginCompatibility`（`lib/index.js:1458`）且**有** ' +
      '`unmetRequirements`（`:1426` 定义、`:1461` 调用）⇒ 准入口径是 `engines.dsh` 单独决定。' +
      '**四个探针与 alpha.1 同形、与 rc.4 相比坐标位移**（2026-12-30 实测）：' +
      '① `dsh-settings/lib/types/index.d.ts` 与 rc.1 的那份 **diff 为空**' +
      '（SettingsForms `:62`、六个实例方法 `:80/:93/:98/:104/:110/:116`，无 register）；' +
      '② `dsh-session-projection/lib/index.js` 的 `register` 在 `:88`、' +
      '`Object.assign(dispose, {then,catch,finally})` 在 `:102`——与 alpha.1 同坐标，' +
      '相对 rc.4 的 `:100`/`:114` **上移 12 行**，取证别照抄旧行号；' +
      '③ `SessionOrigin` 仍是三值 `\'subagent\' | \'side\' | \'rewind\'`' +
      '（`dsh-session/lib/types/types.d.ts:117`），`dsh-session` 的 exports 仍是 ' +
      '`.` / `./types` / `./src/*` / `./package.json`；' +
      '④ `dsh-api-remotes/lib/client.js` 的 `models/catalog` 计数 1、旧名计数 0，' +
      '但该条目的 sourceLocation 从 `models.ts:144` 移到 **`models.ts:153`**（service 仍 `modelController`）。' +
      '⇒ 形状全同、坐标按本代重写；`kernel-compat.ts` 的 rc.2 四格照 alpha.1 抄、只换树路径与行号。' +
      '本代是 **rc**（registry 的 `latest` 与 `next` 都是它；`alpha` 通道已指向 0.4.1-alpha.1）：' +
      '**不构成对 0.4.0 正式版的承诺**，正式版发布后要另登一条重跑才有结论。',
  },
];

/** 只要 id 的纯字符串数组（顺序与 KERNEL_GENERATIONS 一致，供 --versions 校验与遍历用）。 */
export const GENERATION_IDS = KERNEL_GENERATIONS.map((generation) => generation.id);

/** 按 id 取条目；取不到返回 undefined（调用方负责把「未知代次」报成未判定，不要静默塞默认值）。 */
export function generationById(id) {
  return KERNEL_GENERATIONS.find((generation) => generation.id === id);
}
