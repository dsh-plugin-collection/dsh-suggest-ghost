# Gitea 协作流程（本仓的实际约定，含两条会静默失败的坑）

**结论先行**：这个仓的交付路径上有两处**「看起来成功了其实没成功」**的地方 —— 评论命令写错形式
（退出码 0、打印 issue 列表、评论没进去）与 `lib/` 是入库产物（多分支各自重建必然冲突）。
两条都在 2026-10-21/22 这两天真实踩过并留下了证据，所以这页存在。

---

## 1. 发评论：`tea comment`，且**发完必须回读**

### 正确形式

```bash
tea comment -r dsh-plugins/dsh-suggest-ghost <编号> "$(cat /tmp/comment.md)"
```

### 错误形式（本仓任务书以前写的是这个，别再抄）

```bash
tea issues comment add -r dsh-plugins/dsh-suggest-ghost 36 -m "…"   # ❌
```

**实测行为**（2026-10-22，本机 tea）：

| 观察项 | 结果 |
|---|---|
| 退出码 | **0**（不是报错） |
| 标准输出 | **整个 issue 列表**（`tea` 把无法识别的子命令当成 `issues list` 跑了） |
| 评论是否写进服务器 | **没有** |

`tea --help` 的 `COMMANDS → ENTITIES` 里只有顶层的 `comment, c`；`tea issues comment` 没有帮助主题
（`Error: No help topic for 'comment'`）。⇒ **这条命令的形式不能靠"跑一遍看有没有报错"验证**，
报错本来就不是它的失败模式。

### 回读复核（唯一可靠的确认方式）

```bash
tea api "/repos/<owner>/<repo>/issues/<编号>/comments?limit=100" \
  | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{
      const a=JSON.parse(d);
      console.log('评论总数=',a.length,'| 最后一条=',a[a.length-1].user.login, a[a.length-1].created_at);
    });"
```

⚠️ **不要用 `tea issues -o json` 的 `comments` 字段做回读**：实测那个字段恒为空数组，
用它复核会得出"评论没发出去"的错误结论（反过来也验证不了发出去了）。只有 API 那条路径可信。

⚠️ **也别"顺手改精确"成 `/pulls/<编号>/comments`**：本机 Gitea 上那个路径实测返回
`{"message":"not found"}`（2026-10-23，回读 PR #93 的评论时踩的）。PR 的评论仍然读上面那条
`/issues/<编号>/comments`——这台实例上 PR 编号与 issue 编号同一套。**注意它的失败形态**：
用 pulls 路径回读会得到 404，而评论其实已经发出去了；拿"回读失败"当"发送失败"就是二次误判。

---

## 2. 分支与 PR

- **只推 `origin`（Gitea），绝不推 `github` remote**。本仓配了两个远端，github 那边是镜像；
  推上去会污染镜像且拿不到 CI/评审。推完确认：`git log --oneline -1 origin/<分支>`。
- **引用工单一律写裸 `#N`（Gitea 序列），禁用 `closes` / `closed` / `fixes` / `fix` / `resolves` 关键字形式**。
  commit message 与 **PR 标题**都算 —— Gitea 拿 PR 标题生成 merge commit，实测 `34694d7` 就是这样把
  `closes #3` 带进 main 的。这道判据已做成闸：`scripts/commit-msg-gate.mjs`，接在 `check:loop` 里扫
  `origin/main..HEAD`（**范围**判据，不是只查末条 commit）。
- **要表达「这条工单已完成」⇒ 写 `Gitea #N` 明文 + 在 issue 里留一条带 commit 短链的评论**。
  评论是本仓关联的**权威点**，commit 不是：commit 会离开本仓的编号空间，评论不会。
- **引用外部仓（GitHub）的 issue 必须写全 URL**，不写裸编号 —— 裸 `#N` 在两个仓里指向**不同的工单**。

  **这三条的依据**（#128 的根因结论）：两仓工单编号是**两套独立序列**，而 commit 会经镜像传播到
  另一个编号空间 ⇒ 任何「靠关键字自动关联」的做法在这个拓扑下都不可靠。实测事故：`e1fd49e`
  写 `(closes #3)` 指的是 Gitea #3「长会话上下文能力」，落到 GitHub 镜像上把同号的 GitHub #3
  （一条从未实现的功能建议）关成了 `closed this as completed in e1fd49e`。
  闸只拦**新提交**：全量扫 `425c2ce..HEAD` 共 392 条 commit（根提交除外）命中 6 处、分布在 6 条 commit 上
  （`34694d7`、`e1fd49e`、`b7a6c1e`、`3a06a6b`、`303ab9c`、`f5dc602`，都在 2026-10-14~20 那几天）
  ⇒ **历史条目不可变，那 6 处不改写**；
  判据本身由 `--self-test` 注入自证（见 §6），没有自证的闸不许合。
- **开 PR 用 `tea pulls create --remote origin --repo <owner>/<repo> --head <分支> --base main`**。
  `--remote origin` 不是可选的：tea 会按 remote 反查登录，缺了它可能挑到另一个 login。
- **逐条 `git add <文件>`，不许 `git add -A`**：worktree 里的 `node_modules` 是指向主仓的**软链**，
  `-A` 会把它连带进索引（`.gitignore` 挡的是目录内容，不保证挡得住已经被解析成路径条目的东西）。
  提交前跑一次 `git status --short` 数一下条目，与本任务的写范围对齐。
- PR body 必须含三件：**CHANGELOG 条目草稿**（lead 统一落仓，你只交草稿）、**验收命令的真实输出**、
  **遗留风险**。结论措辞按实测量级写，不要用"感觉变快了"替代数字。

---

## 3. 产物纪律：`lib/` 由 lead 在 main 上统一重建

`lib/` 是**入库产物**（宿主直接加载它，见 `docs/internals-cordis-settings-pitfalls.md`），
所以：

- 多条分支各自 `tsc && node build.mjs` ⇒ `lib/*.js` 必然冲突，而且冲突发生在**生成物**上，
  人工解冲突等于在猜编译器的输出；
- 约定：**你在自己的 worktree 里构建只为跑冒烟**（冒烟导入的是 `lib/`，见第 4 节），
  **提交时把 `lib/` 一起提**，由 lead 顺序合并后在 main 上统一重建一次收口；
- `CHANGELOG.md` 与 `package.json` 的 `version` **由 lead 写**，协作者只交草稿（第 2 节）。

⚠️ 一条推论：**冒烟导入的是 `lib/` 而不是 `src/`** ⇒ 改了 `src/` 不重建 `lib/` 就重跑冒烟，
测的还是旧字节码，"变异没让断言变红"很可能是这个原因而不是断言无效。
本次实测踩过：变异 `src/index.ts` 后直接跑冒烟全绿，补上
`./node_modules/.bin/tsc -p tsconfig.json && node build.mjs` 之后才如预期变红。

⚠️ **另一条同族推论：`test:smoke` 与 `test:e2e` 不能并发跑。** `test:e2e` 的头两段就是
`tsc && build.mjs`，两条链共用同一棵 `lib/`。2026-11-27 实测现场：并发跑时全量冒烟
**退出码 0**，但新加的那条闸（链上第 21/70 位）在日志里**一行输出都没有**，
前后两项（第 20、22 位）的输出紧挨着出现；等 e2e 结束后无并发重跑，它在正确位置出现并全绿。
⇒ 结论只能下到这里：**并发跑会让"某条闸到底跑没跑"变得不可信**，所以串行跑。
至于"零输出 + 链仍返回 0"这个组合的机理，本轮**没有归因成功**（按 `&&` 语义它不该出现：
要么打印、要么非零退出）。不编一个解释写在这里——写个错的比不写更害人。
要复现或深挖，判据是同一条：日志里有没有那条闸自己的收尾行。

---

## 4. 主仓纪律与 worktree 构建

- **主仓目录是 live 宿主正在加载的那一份** ⇒ 不在里面改代码、不在里面构建。
  要改就开 worktree：

  ```bash
  git -C <主仓> worktree add -b <分支> wt/<名字> origin/main
  ln -s <主仓>/node_modules wt/<名字>/node_modules
  ```

  ⚠️ **worktree 目录不入库**（#128 的 §4 勘误）：上面这条让人在主仓**内部**建 `wt/<名字>`，
  而 `.gitignore` 历史上**没有** `wt/` 条目（只有 `node_modules/`、`*.tgz`、`preview/`、
  `scripts/cross-kernel/.work/`）⇒ 那棵 worktree 以**未跟踪目录**留在 live 主仓里，正好叠在 §2
  「不许 `git add -A`」那条已知风险上 —— 任何一次 `-A` 都可能把整棵嵌套 worktree 连带进索引。
  现已补上 `wt/`。本轮实测改用**兄弟目录** `<repo>/../wt/<名字>` 亦可，好处是它根本不在 live 主仓的
  路径下面，`-A` 那条风险对它天然不成立。

- **worktree 里 `pnpm` 不可用**（软链的 `node_modules` 过不了它的依赖检查），改用直接调二进制：

  ```bash
  ./node_modules/.bin/tsc -p tsconfig.json --noEmit          # 类型检查
  ./node_modules/.bin/tsc -p tsconfig.json && node build.mjs  # 构建 lib/
  bash -c "$(node -p "require('./package.json').scripts['test:smoke']")"
  bash -c "$(node -p "require('./package.json').scripts['test:e2e']")"
  ./node_modules/.bin/tsc -p tsconfig.client.json --noEmit | grep -c "error TS"   # 客户端基线数
  ```

  ⚠️ **这条比「不可用」更严重，2026-12-01 实测**：在链接了 `node_modules` 的 worktree 里跑过一次包管理器之后，
  主仓 `node_modules/@deepseek-ai/*` 的 **19 条符号链接被改写成指向 `wt/<名字>/node_modules/.pnpm/…`**；
  worktree 一删就成 19 条断链，冒烟当场 `ERR_MODULE_NOT_FOUND`（`lib/generate.js` 找不到
  `@deepseek-ai/dsh-llm`），而 live 宿主加载的正是这一份副本。
  根因：`wt/<名字>/node_modules` 是指向主仓 `node_modules` 的软链，pnpm 在 worktree 里解析时把 `.pnpm`
  建到了软链的**目标**里，再把主仓的链接指回 `wt/...` 这条**路径**——两边看起来各自正常，实际是同一棵树。
  修复：`pnpm install --offline`（store 还在，只重建链接；本次 `pnpm-lock.yaml` 与 `git status` 均未变化）。
  预防：**别在链接了 `node_modules` 的 worktree 里跑任何包管理器**（`pnpm install` / `pnpm add` 都不行），
  只按上面那样直接调二进制。开工前查一遍：
  `for l in node_modules/@deepseek-ai/*; do [ -e "$l" ] || echo "DANGLING $l"; done`。

- **隔离实例**用 `node scripts/dev-sandbox.mjs --home ~/dsh-sbx-<名字> --rewrite 'port: 3983=port: 41NN'`。
  两条它自带的坑：
  1. **它无参数即创建并启动一个实例**（不是校验脚本）⇒ 批量挑脚本跑之前先排掉非 `*-smoke.mjs`；
  2. `pkill -f <模式>` 的模式串会匹配到调用方自己的命令行 ⇒ 会把自己那条命令杀掉。
  用完**一条命令**收尾（停实例 → 体检并删工作区 → 删沙箱目录 → 两处残留自检）：

  ```bash
  node scripts/dev-sandbox.mjs --cleanup
  ```

  它删**两处**：沙箱目录 `--home`（**里面有一份 `.credentials.yaml` 副本**，凭据留在磁盘上比删掉更糟）
  与**工作区** `--ws`（默认 `<--home>/ws`；旧默认在 `~/dsh-sbx-<entry>-ws`、**不在** `--home` 里 ⇒
  手工 `rm -rf` 沙箱带不走它 ⇒ 每次用完都残留一个目录，**里面可能有凭据副本**，Gitea #72）。
  ⚠️ **工作区不一定在 `<home>` 里**（历史遗留位置、或显式 `--ws <dir>`）⇒ 收尾命令按**三处
  来源**找它：沙箱目录里 `.dsh-sandbox-home` 记着的真实路径、`<--home>/ws`、以及家目录下
  `~/dsh-sbx-*-ws` 的通配兜底 ⇒ **每一处都过同一道闸门与护栏**（#83）。
  工作区脏了（`git status --porcelain` 非空）或认不出是本沙箱建的 ⇒ **不删并明确报出来**
  （退出码 1）；工作区默认在沙箱目录内部 ⇒ 它脏的时候**连沙箱目录也不删**。
  ⚠️ **报告与能力一致**：没删掉的每一处都写「**这条命令不会删它**，原因 X，删除方式 Y」
  ⇒ 不许留「报了残留却退出码 0」的形态；`--residual` 与 `--cleanup` 共用同一份枚举。
  ⚠️ **fail-closed**：任何**查不出来**的情况（`git status` 抛错、目录读不出、`.git` 是
  worktree 指针）一律判「无法确认 ⇒ 拒绝删除」——删的可是带凭据副本的目录，方向只能是
  「多留一个目录」。⚠️ **删除护栏**：`--home` 指向主目录本身、`~/.dsh`（含其祖先）或仓库目录
  ⇒ **直接拒绝、一个字都不删**（退出码非 0）。
  只看残留不删东西：`node scripts/dev-sandbox.mjs --residual`（`~/dsh-sbx*` 与 `~/dsh-sbx-*-ws` 两处都查）。

- **回收 worktree 前要确认两件事**：工作树干净，且**内容**已进 main。
  cherry-pick 进去的分支不是 main 的祖先，`merge-base --is-ancestor` 会判"未合并"，
  这时用 `git diff origin/main <分支>` 打出**空 diff** 才算内容等价。

---

## 5. 断言与冒烟的两条口径（本仓特有）

- **没验到的不得写成通过**：区分 `PASS / FAIL / NOT-COVERED` 三态，NOT-COVERED 必须写清
  缺哪个前置（见 `scripts/ghost-frame-e2e.mjs` 的收尾说明）。基线产物跑同一份脚本时，
  脚本要**自动降级成"只打印不判定"**，而不是把判定跳过当成通过。
- **形状断言 vs 语义断言**：形状（"某句必须是函数第一句"）**可以严格蕴含**语义
  （"守卫前不得有任何 IO"），而且比 token 名单强 —— 改名能绕过 token 名单，绕不过位置约束。
  想把形状改成语义之前，**先拿变异证明语义版更强**，别默认"语义一定更好"
  （本仓有一次 lead 的这类指示被实测驳回，见 `scripts/deferred-writes-smoke.mjs` 里那条注释）。
- **变异必须数值上可分辨**：真实耗时是 0~1ms 时，把 `Date.now() - t0` 翻转成 `t0 - Date.now()`
  **不构成变异**（`-0` 不匹配负号），"断言没红"在这个前提下不说明任何事。测边界要用显著量级偏移。

## 6. 「检查有没有变瞎」的判据：注入，不是数文件

比较两次 `tsc` 的条数时，**条数变少不等于检查变少**（类型塌成 `any` 时条数也会少）。本仓的判据：

```bash
# ❌ 假信号：tsc --listFiles 会把【错误行】也打到 stdout
tsc -p tsconfig.client.json --listFiles | wc -l          # 基线 35 = 12 个文件 + 23 行错误
# ✓ 滤掉错误行才是文件集（真值 12 → 12）
tsc -p tsconfig.client.json --listFiles | grep src/client | grep -v 'error TS' | wc -l
```

**但文件集不变也不能证明检查还活着**（塌成 `any` 时文件数一样）。
**加一道闸之前，先证这道闸本身是活的**，而且证据必须是**实跑输出**、不是「退出码非 0」：

- 闸脚本自己的失败模式是**静默的**：锚点写错的字符串替换是**空操作**，`git commit` 照样通过 ⇒
  提交说明里"已接进 test:smoke"当场成假话；`node --check | grep` 这类坏管道会把**真有语法错**的文件判成 ✓；
  在 JSDoc 里写 `~/.npm/_npx/*/node_modules` 时那个 `*/` 会**提前闭合注释**、整个脚本语法崩 ⇒
  那四轮"全红"其实是脚本坏，不是断言生效（本仓三条都真实发生过，见 #86）
- 正确做法：**注入一个应当让闸红的场景，并读到它打出来的那句原因**；以及**从被改文件里读出真实末项**
  当锚点，而不是硬编码一个可能已经变了的字符串。要验某条分支（如"宿主不可达"）时，**先把挡住它的
  硬编码绝对路径去掉**，否则那条分支永远测不到
**决定性判据是注入**：往被测文件末尾加一行故意的类型错误（例如 `const _probe: 1 = someValue;`），跑 tsc **看它报不报**；
报 ⇒ 量具在检查那块代码；不报 ⇒ 检查变瞎，**这条改动不许合**。

⚠️ 探针本身也有失效方式：插进 **JSDoc 注释块里**的探针不会被检查，那轮"没报"是**探针无效**而不是"检查在"（本仓实测踩过一次，改用文件末尾重做才有效）。

### 补一条（#102 的代价：同一条判据我自己在两天内踩了两次）

**「某字符串没出现在日志里」有两种独立的失效方式，缺一不可地排除：**

1. **阈值**：分级留痕下 `debug`/`info` 默认可能被静音（本仓默认 `warn`，开关 `DSH_SUGGEST_GHOST_TRACE`）
2. **通道**：同一行可能从 `console.log` 改投到 `console.warn` / `console.info` / `console.debug`
   ⇒ **测试脚本只挂 `console.log` 时，开了阈值也什么都捕不到**

⇒ 实测事故：`a608e4f`（#98「留痕默认静默」）把 `traceAt` 的出口改成 `warn/info/debug`（`src/trace.ts:85,93,94`，**没有一行再走 `console.log`**），
而 5 个冒烟只挂 `console.log` ⇒ 五条 e2e 红。lead 当时用「设 `debug` 档照红」**证伪了"是 #98 造成的"这个假设**，
而那次证伪本身就是错的：开档只放开级别、不改通道 ⇒ **误判成"排除"**，把方向带偏了一轮。
⇒ 规矩：**要么"它发生了就一定被打印"两问都过（阈值 + 通道），要么干脆别用"没出现"当证据**，改用注入（见上）。

### 第三次踩同一条：**状态字段会自清空，"没看到记录"可能是"记录本来就不留"**

2026-11-10 排查「生成中是静默的」时，又用了一次"日志里没有 X ⇒ X 没发生"，这次是两个字段同时骗人：

| 我看到的 | 我推断的 | 实际 |
|---|---|---|
| `grep -ac "ops consumed" ~/.dsh/dsh-web.log` = **0** | 宿主没消费到 complete op | 该行是 **debug** 级，默认门槛 `warn` ⇒ 健康进程本来就 **0 行** |
| `describe()` 里 `_ops` 永远是 `"null"` | 写入没落盘 | `_ops` 是**状态字段，宿主消费完就写回 `"null"`** ⇒ 看它永远看不到历史 |

两条一起把我推向"请求没送达"，于是去查 HMR 嵌套、查冲突重试——**方向错了一整轮**。
真相由抓包给出：`mutate set _ops expectedRevision=1745 → result.ok:true, revision→1747`，
**一次就成功，没有任何失败码**。

⇒ 规矩（与上面两条合并成一句）：**验证一个"事件发生了没有"，不要看日志，去看会随事件变化的量**——
- revision 是否前进；
- 状态字段是否从 A 变成 B（注意自清空的字段不能当历史用）；
- 抓包看 `result.ok`（HTTP 200 无信息量，成败在响应体里）。

⇒ 还有一个更省事的判据：**先问"这条路径健康时该打几行"**。本仓默认配置下健康路径就是 0 行
（#98 的设计目标），所以 0 行既可能是正常也可能是故障，**必须靠上面的状态量二选一**。

### 第四次踩同一条：**用「计数为 0」当级别证据**（#214 A）

同一份 live 日志里我数到 `suggestion failed` 0 次、`completion dropped` 0 次，就写成「失败发生了而日志一个字没有」。
把同一份日志再数一遍：

| 串 | 计数 | 读法 |
|---|---|---|
| `completion failed` | 4 | warn 级 ⇒ 出现过就一定数得到 |
| `suggestion failed` | 0 | 当时是 debug 级 ⇒ 0 与「没发生」**同形**，它证不了任何一边 |
| `suggestion generated` | 0 | debug 级的**正常**产出 ⇒ 0 是本来就有的形态 |
| `completion generated` | 0 | 同上 |

⇒ 两条 `generated` 也是 0，而它们不是故障。所以 **0 次同时兼容两种解释**：「被级别过滤」与「这段时间压根没发生」。
把它当级别证据，等于在两种成因之间掷硬币——本单恰好猜对了，猜错的下一单就会去改不该改的东西。

⇒ 规矩：**级别结论一律以代码为据**（`src/trace.ts` 的门槛默认值 + 那条留痕走哪个包装函数），
要以现场为据就**自己造一次真的**：沙箱化 boot 真 `apply()` + 假 `llm` 服务，同一段场景分别在
默认门槛与 `DSH_SUGGEST_GHOST_TRACE=debug` 下各跑一次（判据本体见
`scripts/failure-trace-level-smoke.mjs` / `scripts/hotness-trace-level-smoke.mjs`；
造真传输层故障另有一条 `--blackhole` 的路子，见 `scripts/dev-sandbox.mjs`）。
**顺序必须是先正控再缺席**：`=debug` 下它出现了，才轮到「默认下没出现 ⇒ 被过滤」这句话成立。

### 再补一条同一族的第三种失效方式：**遍历方式本身能让整棵目录树隐形**

「`grep -r` 搜不到」不等于「没有」。`grep -r` **不跟随符号链接**，而 `~/dsh-versions/<代次>/node_modules/@deepseek-ai/*` 的布局是**混的**：

| 代次 | `@deepseek-ai/<pkg>` 的形态 | 同一字符串 `grep -rl` | `grep -Rl` |
|---|---|---|---|
| 0.1.5-rc.3 | 指向 `.pnpm` store 的**软链** | **0** | **4** |
| 0.1.7-rc.2 | **真目录** | 6 | 6 |

实测事故（本轮，Gitea #126/#128 取证时）：lead 用 `grep -rl "conversation.composer.dock"` 数 0.1.5-rc.3 得 **0 命中**，
差一点登记成「那一代宿主没有这个槽」——而那个文件里明明有 2 处（`grep -R` 得 4）。
`inv-126` 在同一棵树上独立复现了同一条（它的口径下是 0 vs 16）。

⇒ 规矩：**跨代次取证一律 `grep -R`（或 `find -L`），并在证据行注明遍历方式**。
自检只要三条命令：同一棵树分别跑 `grep -rl` 与 `grep -Rl`，**数目不等就说明有软链**，
此前所有 `-r` 结论一律作废重跑。这与 §9 那条「入口存在 ≠ 入口覆盖了这个面」是同一味道：
**工具跑通了 ≠ 工具看全了**。

同族还有一条读法上的坑（本轮也差点中招）：分支落后于 main 时，`git diff origin/main..HEAD` 会把
**别人已合入的文件**列成差异（本轮实测：某人只动 4 个文件，那条命令显示 9 个，多出来的正是
同期合入的 #128/#124）。判「这个 PR 改了什么」要用 **`git diff <base>..HEAD`**（base 取分支创建点），
或先看 `git log --oneline 9724539..origin/main` 确认 main 前进了几条。**空 diff 与满屏 diff 都可能与内容无关。**

## 7. 发布前自检：「部署链正确」不等于「运行态是它」

核「用户是不是在跑这份代码」要核**两件事**，只看一件会得出反向结论：

1. **部署链**：`~/.dsh/profiles/web/node_modules/<pkg>` 是否解析到这份工作副本（软链）
2. **条目是否启用**：`~/.dsh/profiles/web/cordis.patch.yml` 里该 `- id:` 有没有 `disabled: true`

```bash
# 两条都要看，缺一不可
ls -l ~/.dsh/profiles/web/node_modules/dsh-suggest-ghost
grep -n -A3 '^- id: suggest-ghost$' ~/.dsh/profiles/web/cordis.patch.yml
```

⚠️ **只核第 1 条会把「延迟失真」读成「正在失真」**：链对但条目禁用 ⇒ 用户**没在**跑这些代码，只是**下一次启用那一刻**会立刻拿到一批没有版本记录的行
为。⇒ 这条判据直接影响发布决定与发布说明的措辞（本仓 2026-10-22 就这么错过一次：拿部署链 + 产物比 src 新，论证「用户已在跑未发布行为」，
而 `:712` 是 `disabled: true`）。

**同一条自检还该看产物是否嵌版本号**：本仓 `lib/index.js` 里 `0.6.0` 命中 **0 处** ⇒ 版本 bump **不触发**产物重建；但 `lib/` 整体仍是
入库产物（见 §3），改了 `src/**` 就必须重建再跑 `check:loop`，否则「版本号改了、产物还是旧的」会被那道门禁拦住。

### 再补一条（#146 的代价）：**形状断言必须配一个行为对照，否则它连自己也证不了**

2026-11-05 我在 #146 上犯了一次完整的错，值得单列：

1. 看到宿主产物里有 `data-composer-chip` / `data-composer-command` 属性名，**推断**命令 chip 是
   「内部无可遍历文本的不透明元素」；
2. 据此写了一个「修复」，配 7 条**形状断言**（源码里有没有 `SHOW_TEXT | SHOW_ELEMENT`、
   有没有出现被禁的 `selectNodeContents`），并做了 4 组突变自证 —— 全绿；
3. 做对照实验（**把 `origin/main` 的旧产物换回沙箱、跑同一套用例**）时发现：
   **改前改后逐字相同，`dx` 都是 0**；
4. 再直接读 DOM 才知道真结构：`<span data-composer-command="later"><span class="…chip">
   <span class="…label">/later</span></span></span>` —— **命令文本就在文本节点里**，
   旧的 `SHOW_TEXT` 遍历本来就走得进去。**根因判断从第一步就是错的。**

三条可复用的规矩：

- **属性名存在 ≠ 结构如此。** 判「某个元素里有没有可遍历内容」，只认在真宿主里读出来的 DOM，
  不认宿主产物里的属性名（那是实现细节，而且换一个宿主版本就可能变）。
- **形状断言只能证明「写法变了」，证明不了「行为错了」。** 它适合钉「不许退化到某个已知的坑」
  （如 `selectNodeContents` 那条本仓踩过两次的），**不适合**作为「这个 bug 已修」的证据。
  拿它当证据就是自我循环：断言与实现共享同一个前提，前提错了两边一起绿。
- **`supersedes` 式对照是唯一能把两者绑起来的手段**：同一套用例，分别在「修复版」与「改动前产物」
  上各跑一次。**两次读数一致 ⇒ 修复无效**（哪怕新冒烟全绿）。这一步很便宜（换产物 + 重启沙箱），
  却是我这次唯一抓到错的环节 —— **修行为类 bug 时，它应当是必做项，不是可选项。**

配套处置（照 #146 实做）：错误修复**不提交**、`git stash drop`；误报的驱动与证据文件**一并删除**
（留着会误导下一个读它的人）；把「根因已证伪」写成 issue 评论并把标题改成废弃原判。

## 8. 「工具自己会咬人」：三条实测踩出来的操作纪律

写复现/验收手段之前，**先跑一遍那个手段自己**（本仓这条规则被验证过多次，包括 lead 自己）。三条具体的：

1. **heredoc 的定界符不得出现在正文里**。实测：commit message 用 `<<'MSG'` 写，正文末尾正好含 `MSG` ⇒
   heredoc 没闭合 ⇒ 整条命令（含 `git commit`、`git push`）**一条都没执行**，而 shell 不报错。
   ⇒ 提交说明一律走文件：`git commit -F /tmp/msg.txt`
2. **`pkill -f` 的模式串不得与执行它的命令行共串**。实测：清理脚本里 `pkill -f "cdp-yield"`，而这条命令自身的
   cmdline 就含该串 ⇒ **把自己的 shell 杀了**，后面两条命令没跑完。⇒ 用 `[_]` 锚之类的"不可能匹配自身"写法
3. **取退出码不要在管道后面读 `$?`**。实测：`node x | head -3; echo $?` 读到的是 `head` 的 0 ⇒ 差点把
   「护栏没生效」当成「通过」记进发布说明。⇒ `cmd > file 2>&1; echo $?` 或 `${PIPESTATUS[0]}`

同族还有一条判据类的：**「某字符串没出现」不能直接当缺陷证据**（阈值与通道两种失效方式，见 §6），
以及**「某人没兑现某 promise」要先问它是不是设计**（#104：兑现 `whenReady` 会凭空多写一次热度格）。

### 排产时：lead 写的假设必须标「未验证」，且**不许指定成因方向**

本轮有 **5 个 lead 前提被实测打掉**（"5.5x"、"每回合 ≤0.45 次写"、"降档 −82%"、"`ready` 永不兑现 ⇒ `flush()` 直接 return"、"快照形状 `current` vs `retainedBy.mainView` 是 0.1.7 建不起对照组的成因"）。
后两条不只是数字错：**它们被写进任务书，直接消耗了实现人一轮真实工作** ——
一个去兑现 `whenReady`，结果凭空多写一次热度格，被 `hot-throttle-smoke` 当场拦下；
一个照着"快照形状"去查，而真因是三条工具缺陷（中文「继续」模态没关、Node 常量写进页内脚本、目录列表竞态）。

⇒ 规矩：任务书里只给三样 —— **判据（可证伪的）+ 物证要求（哪些数必须打出来）+ 已知事实（带 `file:line` 或实测出处）**。
⇒ 若必须写假设，**显式标注「未验证，不许按它动手」**；**成因让实现人自己判**，判不出来就说"判不出 + 缺什么"。
⇒ 反过来，实现人纠正 lead 的前提是**预期行为**，不是越界：#104 与 #105 两次都是先纠正提问/前提，再答题。

### 注入类脚本（CDP / `page.evaluate`）两条附加纪律

1. **判定必须用实跑输出**，并且**把每个 `evaluate` 注入体单独抽出来做语法检查**。
   实测：模板字符串里写反引号会**提前闭合模板**、JSDoc 里写 `*/` 会**提前闭合注释**、模板里写 `/\n/g` 会被解成真换行。
   ⇒ 这类自毁**不一定让脚本失败**，它可能让脚本崩在捕获里 ⇒ 表现为"四个失效方向全红"，其实是**没跑成**。
   ⇒ 一条自动语法检查就能一次定位到唯一坏块（本轮实测如此）。
2. **命令没有输出 ≠ 成功**。实测：`git merge-base --is-ancestor A B` 没打印**就是没通过**，
   而它被转述成"是祖先 ⇒ 无冲突" —— 同一次 tea 报的冲突才是对的。
   ⇒ 与 §8 第 3 条同源：**决定性判据是退出码**，不是有没有打印东西。


## 9. 依赖与 peer 面：合并前必须跑的那道闸（#110 的代价）

**硬要求**：改动 `package.json` 的 `dependencies` / `peerDependencies` / `peerDependenciesMeta`
中**任一项**的 PR，合并前必须跑 `npm run verify:kernels`，并把**逐代次结果**原样贴进 PR 描述。

这条为什么值得单列一节：#109 把 `@deepseek-ai/dsh-typert-protocol` 写成
`peerDependencies` + `peerDependenciesMeta.optional = true`，本意是"可选，拿不到就降级"。
但 **≤0.2.0 的准入门禁是 peers-only 语义，只看 `peerDependencies` 的范围、不看 `optional` 标记**
⇒ 一个"可选"声明被当**硬要求**执行，插件在 **0.1.7-rc.1 / 0.1.7-rc.2 / 0.2.0-rc.2** 上
**整个不装载**（不是流式没了，是幽灵、补全、热度一起没）。三道 RED 静默进了 main。

⚠️ **一句必须写清的事实纠正**（lead 的自我归因只对了一半）：
`verify:kernels` 当时的 verdict 量的是**装配 + 投影**，它**不调** `evaluatePluginCompatibility`
⇒ **就算当时跑了也不会红**。真正看得见这件事的是 `scripts/cross-kernel/gate-matrix.mjs`。
所以修的不只是"没跑"，而是**把门禁分面接进那条合并入口**：现在 `verify:kernels` 会跑 gate-matrix，
并把它的 RED/UNDETERMINED 并进总退出码。⇒ **入口存在 ≠ 入口覆盖了这个面**，这两件事要分别核。

两条判据：

1. **0.1.2-rc.1 / 0.1.5-rc.3 这两代"能装载"不是设计正确** —— 它们的 `dsh-app-boot` 不定义
   `evaluatePluginCompatibility`（矩阵里显式 `UNDETERMINED`）。拿"最老那代还能跑"去论证兼容性是错的：
   **那两代根本没有闸**。
2. **闸必须可证伪**。`node scripts/cross-kernel/gate-matrix.mjs --self-test` 现在断言两件事：
   ① 真实 manifest 的 `peerDependencies` 里**没有** `dsh-typert-protocol`；
   ② **把同一条声明原样加回去 ⇒ 0.1.7-rc.1 的门禁必须拒绝**。
   ② 才是要紧的那条：哪天有人把 ① 改成"数 peer 条目数"这种空闸，② 会立刻 FAIL。
   实测（2026-10-28，task-41）：加回去 ⇒ `[RED] ×3`；移出 ⇒ `0.1.7-rc.1 / 0.1.7-rc.2 /
   0.2.0-rc.2 / 0.2.1-rc.2 = GREEN`、`0.1.2-rc.1 / 0.1.5-rc.3 = UNDETERMINED`（EXIT 2，
   口径 0 全绿 / 1 有红 / 2 有未判定见技能 §2）。

**不许用的修法**：把 `^0.2.1-rc.2` 放宽成 `*`。那等于把"不支持"说成"支持" ——
正是 #96 删 0.1.1 时明确反对的那类含糊话。要么让它**不出现在被门禁读取的字段里**
（运行时本来就是动态 import + 失败降级，声明面不需要它出现），要么按逐代**如实枚举**范围。

