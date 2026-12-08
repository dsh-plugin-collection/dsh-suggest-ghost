# 开发闭环与产物纪律

一句话纪律：**改 `src/`，构建出 `lib/`，两者一起提交**。宿主加载的是 profile 符号链接指向的那一份副本，
而冒烟测试导入的是 `lib/` ⇒ 不重建就重跑冒烟，测的仍是旧字节码。
协作流程（分支、PR、评论的正确形式）见 [gitea-workflow.md](./gitea-workflow.md)。

## 模块地图

```
宿主侧 src/*.ts（28 个模块，`ls src/*.ts | wc -l` 自取）。每个文件开头都有一段自己的职责注释，这里只分层，不逐条重抄：
宿主侧 src/*.ts（27 个模块）。每个文件开头都有一段自己的职责注释，这里只分层，不逐条重抄：
  入口与配置   index.ts：turn/end(completed) → 有界生成；Config 的 40 个 .volatile() 项投影成设置卡 6 个分区
  生成链       generate.ts（转录 → 脱敏 → routeOf 选路 → llm.stream → 净化，flattenConfig 拍平 volatile 引用）、
               transcript.ts、sanitize.ts、inline.ts + completion-gate.ts（停顿续写）、prompt-override.ts、regen.ts、forget.ts、
               completion-backoff.ts + network-failure.ts（自动续写的网络失败冷却，见下节）
  状态与通道   settings.ts（_push / _hot / _residual / _ops 载荷形状 + effectiveConfig）、deferred-writes.ts、live-settings.ts、
               hotness.ts + hotness-store.ts + hotness-domain-pool.ts、coldstart.ts、domain.ts、projection.ts、
               audience-scope.ts（#227：子代理会话与排除目录的「无人在场」判定，三条 LLM 路径共用）
  路由与留痕   model-catalog.ts（卡片两个下拉框的数据源）、stream.ts + stream-service.ts、
               trace.ts + trace-gate.ts + fault-signature.ts、text-match.ts

客户端 src/client/（26 个模块，判据尽量抽成纯函数以便离线断言）：
  index.ts 渲染幽灵（remoteSettingsScope() 适配 settings-scope.ts 的 scope 最小面）；
  keyspec.ts 是键位仲裁表（ownerOfKey / KEY_TABLES / bindingConflicts），accept-key / accept-guard / accept-source /
  yield-key 判采纳，overlay-geometry 与 completion-align 判几何与对齐，history 与 chunk 判打分与逐词切分，
  ghost-lang 判界面语言，inline-arm-policy 是续写 armed 状态机 + 到期现场闸（#214 R2），stream-ghost 与 pending-* 管逐帧上屏与在途指示，
  ops-envelope / ops-write-queue / settings-result 走 client→host 反向通道，failure-note 是一次性失败提示，
  settings-card.tsx + styles.ts + useGhostT.ts 是那张卡片、它的样式与双语文案（键位表、已忽略列表、热度管理都在卡片里）

测试 scripts/：冒烟与会话日志回放；cross-kernel/generations.mjs 是代次清单的唯一事实来源。
                       链覆盖由 scripts/chain-coverage-smoke.mjs 自己盯着：每个 smoke/e2e/probe/replay
                       脚本要么在链上，要么在带理由的白名单里（key-hint-geom-e2e 与 stream-frames-dom-e2e
                       需要 --home，是手动取证驱动，不进自动链）
```

## 改双向 settings 通道前必读

`_ops` / `_push` / `_hot` / `_residual` 是插件写进 settings 的全部通道（`_push` 与 `_hot`
是 host→client 的两格，客户端都读；`_residual` 是**宿主自用格**——装「读到过但所属会话始终
没进店所以判不了」的残留，#56，客户端不读它，所以它不进投影面），
改过的三个缺陷都长在通道语义上而不是业务逻辑
上：`mutate()` 的第三个参数是「我读到的 revision」而不是「我要覆盖的版本」，被拒时看起来像
写成功；zod schema 与 TS 联合类型是两份互不约束的真相，只改一边就静默丢载荷；单槽 last-wins
快照装不下「只存在一瞬间」的载荷。另外三条更容易反复踩到：`apply(ctx, config)` 捕获的
volatile 引用会在首次配置写入后冻结，`settings/document-updated` 挂在插件自己的 `ctx` 上
收不到，以及在它的回调里再发起任何 settings 写入都会被内核拒成 `HMR transactions cannot be
nested`（ALS 事务沿 `await` 传播，推迟一个 tick 不算逃出）。文档里另有一节讲清留痕为什么只能
走 stdout：`ctx.logger` 在健康进程里不落任何地方，运行期唯一可见面是 `console.log` 经宿主
tee 进日志，所以本插件用语义标记 `[dsh-suggest-ghost][ops-trace]` 把留痕与调试噪声分开。

那句只说宿主进程。`src/client/` 里的 `traceOnce` 是**第二条**通道：它跑在页面里，只有
`console.*` 一个 sink（没有 fetch / postMessage / logger 出口），**永远进不了宿主日志**，
却共用同一个 `[dsh-suggest-ghost][ops-trace]` 前缀。级别按槽分——不在 `ROUTINE_TRACE_SLOTS`
里的故障槽走 `console.warn`（Chrome 默认级别可见），常态槽走 `console.debug`（要勾 Verbose）。
所以给用户看的任何指路文案都必须点名**浏览器控制台**；这条规矩由
`scripts/abandon-visibility-smoke.mjs` 逐行断言（含"挪级 / 含糊文案"的注入自证）。

Gitea 协作流程（评论命令的正确形式与回读、分支/PR 约定、`lib/` 与主仓纪律）见
[gitea-workflow.md](./gitea-workflow.md)。

内核 settings 通道的坑见 [internals-cordis-settings-pitfalls.md](./internals-cordis-settings-pitfalls.md)：
每条按「症状 → 根因 → 正确用法 → 错误用法」写，附源码行号与 commit，并区分「已修」「待宿主
验证」「内核契约」「仅本插件经验」四档确定性，文末是改动前后的复查清单。

## 自动续写的网络失败冷却（#214 R4）

**症状**：出口不通那段时间，用户每停一下手、每切一次会话页，插件都真的再发一次续写请求
（单次实测 19~28 秒、上下文最多 12000 字），而界面上什么都不出。

**根因是缓存的形状，不是漏了一个重试上限**：`src/index.ts` 里 `cacheCompletion(...)` 坐在
`if (value.text === undefined) { …留痕…; return; }` **之后**——续写只有成功才写缓存；
而短路那条（同文件 `const cached = completionCache.get(sessionId)`）要求
`cached.draft === draft`。⇒ 失败**不产生任何缓存**，于是失败期间每一次停顿都是一次真往返。
探针（跑在未修复的产物上）：同一份草稿连发 4 次 `complete`、每次网络类失败 ⇒ `llm.stream`
被调 6 次；成功一次之后同一份草稿再发 ⇒ 增量 0 次。

**修法是熔断，不是补缓存**：同一会话自上次成功以来累计 **2** 次**网络类**失败
⇒ 之后 **30 秒**内的**自动**续写直接跳过（不发模型、不占在途位），手动触发不受约束。
判据本体是纯模块 `src/completion-backoff.ts`（时钟一律注入 ⇒ 29.9s / 30.0s 两侧边界可穷尽），
「什么叫网络类」在 `src/network-failure.ts`。三条边界各自有理由，改动前先读注释：

| 边界 | 取值 | 为什么 |
|---|---|---|
| 阈值 | 连续 2 次 | 1 次可能是抖动；第 3 次要再白等 19~28s 才可能发生 |
| 窗口 | 30s（**不是** Zed 的 10s） | 窗口必须盖得住**自己**的一次往返；取 10s 等于冷却期一过立刻再撞 |
| 计数 | 成功清零；非网络类**不计入也不清零**；出窗**不清零** | 出窗后留阈值 ⇒ 每扇窗口至多一次白等（一次探针） |

`timeout`（插件自己判的 45s 死线）**不计入**：它没有出口给的报文，判不出「不通」还是「慢」，
把慢生成熔 30 秒会造出一个更难查的假故障。已知边界，要改它得先给超时找到出口侧证据。

**留痕**：被挡下必须打一行 debug 级（带 `remainingSec=` 与失败计数），显式豁免另打一行——
本模块的全部作用就是「什么都不做」，没有这两行，「被冷却挡了」与「客户端根本没发」同形
（#17 的教训）。级别取 debug：窗口内每次停顿都命中，默认门槛不该为它出声（#98 的降噪）。

**判据**：`scripts/completion-backoff-smoke.mjs`（在链上）。正控在拦下之前——先证明同一草稿
真的反复发出过请求，再说它被拦住；另有 4 个产物变异体（从不拦 / 忽略显式 / 非网络类也计数 /
成功不清零）断言观测必须翻转。**在未修复的基线产物上它会判红**，这是这条闸有没有牙的检验。

⚠️ **新增 `_ops` 载荷键必须同时改两处**：`src/domain.ts` 的 `HotnessOp` 联合体与
`src/hotness-store.ts` 的 `opsPayloadSchema`。zod 对未声明的键是**静默剥掉**（不是拒绝），
实测 `explicit: true` 在未登记时解析结果里那个键直接消失而 `rejected` 仍是 undefined——
日志一切正常、功能是死代码。`ops-schema-coverage-smoke` 的键级判据现已同时钉
键集合相等、必填性一致、值穿过解析存活三个方向（此前只查必填键，可选键漏登记全绿）。
## 停顿续写的现场闸（Gitea #214 R2）

一次成功的续写实测 19–28 秒、带最多 12000 字上下文，所以「用户早就不在这儿了还发不发」是
一个必须回答的问题。0.5.x 之前**没有这条闸**（`grep -rn "visibilityState|activeElement|hasFocus"
src/` 当时在续写链上 0 命中，唯一的 `document.activeElement` 读点在按键支），现在补上了，形态照
`github/copilot.vim` / `Exafunction/windsurf.vim`：**计时器到点、真要发之前再读一次现场**——
`if a:bufnr !=# bufnr('') || mode() !=# 'i' | return`。

- **判据本体在纯模块**：`src/client/inline-arm-policy.ts` 的 `decideInlineSend(scene)`，两条理由
  `page-hidden` / `composer-inactive` 与 armed 状态机同一套字面量；`decideInlineArm` 也在观察值里
  吃这两格（不可见时连表都不建）。落在这里而不是内联在回调里，是为了能被 node 直接喂假读数测。
- **读数面具名 + 可注入**：`defaultPageVisible(source)` / `defaultComposerActive(source, isComposer)`
  照 `dsh-group-status` 的 `defaultCanPoll()` 的形状；index.ts 侧的 `inlineSceneNow()` 只负责
  **在调用那一刻**读 DOM，两处调用点各自现读，绝不缓存 armed 时的值。
- **读数缺省 ⇒ 放行**：`visibilityState === undefined`、没有 `document`（node 直载产物的冒烟）、
  没有 `activeElement` 这一格，一律按「可见 + 活动」处理。扣错的代价是「停顿了却再没有续写」，
  放行的代价只是一次多余请求——不对称，所以保守。**刻意不读 `document.hasFocus()`**：双屏上别的
  应用抢走焦点时 `activeElement` 仍是输入框，页面照样在用户眼前。
- **显式触发豁免**：`requestRegen`（换一条）走同一条闸但带 `explicit: true` ⇒ 恒放行。
  口径与 VS Code（只有 `triggerKind === Automatic` 才去抖）、Zed（显式请求绕过 debounce）一致：
  把用户明要点的那一下因为一次读数不齐而扣掉，等于把功能改成"看运气"。
  ⚠️ **本仓没有 `Alt+\` 这个键**：显式面就是 `regenKey`，默认 **`Alt+G`**（`src/index.ts:326`
  的 `.default('Alt+G')`、`src/client/accept-key.ts:47` 的 `DEFAULT_REGEN_KEY`）。别照着
  工单里那句 `Alt+\` 去找一个"手动续写键"——它不存在，历史上也不存在。
- **被拦必须留痕**：槽 `inline-fire-blocked`，带 `reason=`，进 `ROUTINE_TRACE_SLOTS` ⇒ `console.debug`
  （正常拦截是心跳级常态证据，不是故障；摘空它=重演 #39）。
- **判据**：`scripts/inline-fire-gate-smoke.mjs`（§0 接线 + §0-b src↔lib 分支一一对应 → §1 纯判据
  真值表 → §2 跑 `lib/client.js` 真字节的 P1–P6，含**正控**「可见时确实发出过」→ §3 注入自证）
  与 `scripts/render-storm-smoke.mjs` 第 7 节（armed 侧不变量）。
  ⚠️ §2 的作用域里，**做决定的那一条链**（`decide` / `changedDimension` / `firedMatch` /
  `initialInlineArmState` / `settleInlineTimer` / `decideInlineArm` / `decideInlineSend` /
  `isComposerElement` / `defaultPageVisible` / `defaultComposerActive` / `inlineSceneNow`）
  是**按顶层语句从产物文本抠出来求值的**，只有环境替身（假 document、假时钟、`writeOps` 记账）
  是注入的。上一版把 `decideInlineSend` 从 `src` import 进来，于是把发布物里那句
  `if (scene.pageVisible === false)` 短路成 `if (false)` 后 33 条全绿——「跑真字节」其实只跑了
  接线。现在那支变异是 §3 的 C，它必须红（并且红在 P2）；`extractDecl` 抠不到任何一条决定函数
  都当场算失败，**不许退回 `src` 的版本**。

已知边界：**被拦下的那一次不会自动补发**（没装 `visibilitychange` 监听——那等于新增一个
render 触发源，正是 #21 要治的东西）。这条口径连同它的取舍写在代码里：`src/client/index.ts`
的 `inlineTriggerTimer = setTimeout(` 上面那段注释。真 GUI 里「切走再切回来有没有续写」尚未实测。

## 改代码前：哪份副本会被宿主加载

**结论：宿主加载的是 `<profile>/node_modules/dsh-suggest-ghost` 这条符号链接解析到的工作副本，
不是你正在编辑的那一个。** 本机现状：

```
~/.dsh/profiles/web/node_modules/dsh-suggest-ghost
  -> ~/workspace/dsh-plugins/dsh-suggest-ghost
```

配套事实有两条，都会决定一轮验证算不算白跑：

- 本仓 `lib/` **纳入版本管理**，宿主 `import('dsh-suggest-ghost')` 加载的是 `lib/index.js`
  （`package.json` 的 `main`）与 `lib/client.js`（`exports["./client"]`）。`src/*.ts` 只是源，
  改完 `src/` 不重建就请求重启，加载的仍是旧字节码。
- 仓库可能同时存在多个 git worktree（并行修多个 issue 时必然如此），链接只指向其中一个。
  在别的副本里改、构建、重启，都不会生效。

开工前跑这两条，都是只读的：

```bash
node scripts/artifact-freshness.mjs   # lib 是否比 src 旧（2s 容差）；部署链接指向哪个副本
node scripts/gitignore-check.mjs      # 有没有「已跟踪却被 ignore 覆盖」的目录，fatal 退出码非 0
```

`gitignore-check` 挡的是一类静默失效：`lib/` 必须入库，所以一条盖住它的规则（`.gitignore` 里的
`build/`、`lib/`、`src/` 之类，或 `~/.config/git/ignore` 里的全局规则）会让**该目录下新建的文件
从此不进索引**。文件在盘上、构建照常、`git status` 一片干净，而 `git checkout` 恢复不出它们，
因为 git 从来不知道它们存在。这条判据本身有个易踩的坑：`git check-ignore` 默认**跳过已跟踪路径**，
必须加 `--no-index`，否则恰好查不到这种状态。

改动落盘与验证的顺序（本仓多次因为跳过后半程返工）：

1. 在你的 worktree 里改完，跑 `pnpm run test:smoke`（全绿再动下一步）；
2. `node build.mjs` 重建 `lib/`，把 `src/` 与 `lib/` **一起提交**；
3. `node scripts/artifact-freshness.mjs` 确认产物不陈旧、且指向的副本就是你要宿主加载的那份；
4. 再请求重启。未提交的改动不要拿去验证：并发会话或其他工具对工作区的写入是不可预期的，
   提交过的内容才追得回来。

## 宿主层改动怎么不重启就生效

改 `src/index.ts` → `node build.mjs` 之后，**默认配置下要重启宿主才生效**，但这是
profile 配置的结果，不是平台限制。DSH 自带插件热重载（`@deepseek-ai/dsh-hmr`），本 profile
没开它的源码监听：合成配置里那个条目是 `config: { root: [] }`，而它的 README 写明
`root` 为 `[]` 时「只保留 explicit configuration watches」，即只监听 profile 的配置文件。

第二层原因更容易踩：默认 `ignored` 是
`["**/node_modules", "**/.*", "cache", "data"]`，而开发期的本插件是以
`link:` 形式挂在 `profiles/web/node_modules/dsh-suggest-ghost` 下的。所以**即便把 `root`
配成 `["."]`，默认 ignore 规则也照样把它排除在监听之外**。

要开监听，在 profile 的 `cordis.patch.yml` 末尾加一段（`root` 收窄到本插件产物目录，
别让 chokidar 去遍历整个 node_modules）：

```yaml
- id: hmr
  disabled: false
  config:
    root:
      - node_modules/dsh-suggest-ghost/lib
    ignored: []
    debounce: 100
```

这段的合法性可以先不启动就验：`dsh --profile web --patch <这个文件> --dump-config`，
对照 `id: hmr` 是否带上这三项、其余条目行数不变。

开起来之后的判据就在日志里，不用猜：本插件每次挂载都打一行

```
[dsh-suggest-ghost][ops-trace] apply called; artifact mtime=<那份 lib/index.js 的 mtime>
```

`touch lib/index.js` 后再看这一行：mtime 变了就说明热重载把新构建换进来了；mtime 不变
就说明还在旧字节码上，此时无论验证结果如何都不作数（这正是 issue #20 那类白跑一轮）。
客户端侧不需要宿主重启：browser 侧有独立的模块加载机制，刷新页面即可。

不想手工做这些就用 `pnpm run sandbox`（`scripts/dev-sandbox.mjs`）：独立 `DSH_HOME`、独立插件产物副本、
自动避开被占用的端口、剥掉会重放的遗留载荷，并把该 grep 的留痕串打印出来。脚本本体不含任何插件专有
知识，本仓专有的值放在 `package.json` 的 `sandbox` 字段（`entry` / `rewrites` / `disable` / `greps`）。

> 限制：`hmr/change` 的重载走内核的 `runExclusive` 事务，因此**重载期间**插件在事件回调里
> 发起的 settings 写入同样会被拒（`docs/internals-cordis-settings-pitfalls.md` 陷阱 1.5）。
> 重载后第一次 `_ops` 清空失败属预期，不代表改动没生效，判据是 `apply called` 那行的 mtime。

## 冷启动语义（重启后为何立即可用）

重启后「没有数据」并非真的没数据：**历史在会话日志里，建议由 host 按语义校验后重推**。
所谓冷启动问题，本质是判据选错了——旧实现用「时间」（重启即作废、事件到达才播种）当判据，
于是留下两个空窗。现在统一改为**语义**判据：

- **历史环**是会话日志的缓存：pull 到达时未命中就从日志现算（`ringFor`），不存在「播种时机」，
  也就没有「pull 抢在首个事件之前 → 回空」的竞态。会话活跃期间由 `session/event` 增量维护。
- **建议**是否可用，取决于它对应的回合是否仍是该会话的最后一个已完成回合（`suggestionIsCurrent`）。
  host 每次组装状态都经这道校验：有效则原样恢复（打开页面即见上一轮建议，不等新回合）；
  可判定为陈旧则清场。
- 三条推送路径（pull 应答 / 回合结束 / 热度恢复补推）共用同一份状态组装（`statePushOf`），
  不再各写各的；client 侧 pull 统一在会话绑定成功处发起，冷启动、切会话、会话晚就绪三合一。
- 热度表恢复完成后（`whenReady`）补推一次完整快照，关掉「恢复窗口内推送了不完整频次」的窗口。

> 与 0.1.5 的差别：那时 `_push` 落 `settings.yaml`，重启后可回读盘上残留的上一条建议。
> `0.1.7+` 之后**别把"volatile 字段不落盘"当成保证**：本插件的 `_ops` / `_push` 实测就写在
> profile 文档里（`cordis.patch.yml` 中能看到 `_ops: '{"rev":…}'`、`_push: '{"rev":…}'` 两行），
> 而"消费后清空 `_ops`"在事件回调里会被内核按 nested transaction 拒掉，所以载荷会长期留在盘上。
> 直接后果是**新实例一启动就重放上一进程遗留的 op**（隔离实例实测：客户端还没连上就消费了一条
> `complete`）。历史前缀补全与热度面板照常可用——它们走会话日志与 storage 域。
> 注意区分：用户的**设置值**同样在 profile 文档里、照常迁移（见「已知取舍与限制」）。

```bash
pnpm run build       # tsc 编译 host + esbuild 打包 client → lib/
pnpm run test:smoke  # 纯函数冒烟测试（含热度持久化语义、冷启动语义）
pnpm run test:e2e    # 真实栈端到端：热度落盘→重启恢复；冷启动重启对账/pull 应答
pnpm run replay      # 用真实会话日志回放补全管线
pnpm run sandbox     # 起一个隔离的 DSH 第二实例（不重启，且不碰 live 要加载的产物）
pnpm run sandbox:check    # 只合成校验；sandbox:deploy <dir> 只装构建
```

