# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

### 新增

- **发版命令面收口：`npm run verify:all` 与 `npm run check:release`**（Gitea #271）。二十几道闸的
  入口此前散在 package.json、`docs/verification.md` 的「复跑」小节与各人的肌肉记忆里，
  「发版前跑过哪些」没有任何一处能机械核对。`verify:all` 把七组闸按依赖顺序串成一条
  （声明面同源 → 方向闸 → 探针格表 → 四面 → 单测冒烟 → 台账纪律 → 徽章），**跑完再报**：
  收集每条命令的退出码与判据摘要，末尾一张表。`check:release` 是它的秒级子集，只核台账互引
  ——CHANGELOG 每版中英条数对等、README ×2 徽章 == 代次台账首末、`docs/verification.md`
  逐格表逐行对上 `GENERATION_IDS`、文档里「N 个代次」字样、`engines.dsh` == 推导值 ——
  进 CI 第 4 步；`verify:all` 贵（四面 + 97 段链），留在发版前手动跑，支持 `--steps` 挑子集。
  三条容错值得记：① 缺失的 npm 键记 `SKIPPED(missing)` 而**不判红**（#270 未合时本 PR 照样绿，
  且 SKIPPED 在表里单列、不冒充通过）；② 每条命令带自己的退出码**基线**（`type-surface` 今天退 1
  是主线上既有的 7 代 TS2742、`gate-matrix` 退 2 是那两代不导出 evaluator），比基线差才判红，
  既有未判定单列一栏；③ 比基线好记 `IMPROVED` 并点名要求收紧基线，否则基线会沦为谁也不敢动的常量。
- **纯函数单测层：`tests/` + `scripts/run-tests.ts`**（Gitea #270）。`npm test` 从
  「build + 冒烟链」变成「build + 单测 + 冒烟链」：新增的 `test:unit` 把 `tests/*.test.ts`
  展开成显式列表喂 `node --test`，口径移植 sibling 仓 dsh-later 的 `run-tests.ts`，三条
  反空跑断言都在——glob 零匹配 ⇒ throw 不启动；传播子进程退出码；从 stdout 解析 pass
  计数，exit 0 而 pass=0 也判红。三条各配一条注入用例证明可证伪（照
  `kernel-compat-shape-smoke --self-test` 的风格，落在 `tests/run-tests.test.ts`）。
  第一批 **10 个文件 / 179 个用例**，只覆盖纯函数与历史误读点：sanitize（密钥形状、
  词边界截断、回显窗口）、text-match（五条归一化正则、FNV 黄金向量、缓存淘汰上界）、
  hotness（cap/evict/snapshot-memo——含 `-∞` 的 NaN 陷阱与饱和回退的死锁豁免）、
  completion-gate（融合信号归属：上游 arm 时已中止，timer 照样到点）、keyspec（仲裁
  优先级与安全键判据）、audience-scope（SessionOrigin 枚举的放行方向与 rewind 格）、
  live-settings（白名单提炼与 allowEmpty 的两值语义）、kernel-compat（探针格表与
  `GENERATION_IDS` 逐项相等）、chrome-bin（revision 数字段序：999 不得排在 1248 后）。
  **98 段冒烟链不逐段配孪生**；需要内核或浏览器的断言留在冒烟与 e2e。变异检验：
  `evictionTier` 的 `>=` 改 `>` 恰好红一条用例（边界格），恢复后全绿。
- **内核 `0.4.0-rc.2` 登记进代次表**（Gitea #241 五续，2026-12-30）。宿主把 `latest` 与 `next`
  都指到了 rc.2；声明面**不需要再动**——#254 之后 engines / peer 都由代次表推导，0.4 段的条款
  是同段折叠取最低下界，加一行 rc.2 折叠后逐字不变（`sync-declaration.ts` 跑出来与现状相同）。
  用 rc.2 自己的 `evaluatePluginCompatibility` 实测判 MET。只花"登记 + 重跑"：
  代次表 +1 代、四探针各补一格（4 探针 × 17 代 = **68 格**，形状闸与 8 条注入自证全过），
  四面重跑 **绿 17 / 红 0 / 未判定 0**，UI 面 `gui-round --gen 0.4.0-rc.2` **verdict PASS**
  （`shown=true` / 15 字符，截图 `docs/cross-kernel-shots/0.4.0-rc.2-ui-ghost.png`）。
  四个探针形状与 alpha.1 同形（projection 坐标 `:88` / `:102`、sourceLocation 移到 `models.ts:153`），
  前十六代六项读数逐项未变。

- **UI 面矩阵入口 `npm run verify:ui`**（Gitea #269）：把「逐代手跑 gui-round」收成一条命令。
  逐代起沙箱（dev-sandbox 建 home → `prune-bundles --tree` → 注入模型路由 → 等日志里**最后一条**
  `dsh web:` URL+token），shell 现有 `scripts/cross-kernel/gui-round.ts` 并解析它的 verdict JSON
  （**聚合而不重写**，单代行为不变），补设置卡截图与 console 账目（`scripts/ui-matrix/capture.ts`），
  落 `.verify/ui-matrix/{matrix.json,matrix.html}`。判据是结构性的：幽灵 overlay `data-shown=1`
  且 `display≠none` 且文本非空、设置卡打开、控制台零错误（已知噪声白名单）；结论单点
  `rowVerdict`，matrix.json / matrix.html / 退出码三处同源，退出码 0 全绿 / 1 有红 / 2 有未判定。
  四个历史坑编进代码（§30.4 provider 块声明方与引用方、§32.4 chrome 解析口、§29.4 submit 读数
  不进判据、URL 取最后一条），本轮另踩三个新坑（§34.3：qwen4-proxy 的端口占用检查、picker 看不见
  点目录里的工作区、会话默认模型必须钉）。CI 新增第二条 workflow
  `.gitea/workflows/kernels-ui.yml`（只跑三代：最老声明代 / 上一个有 UI 截图的代 / 当代；
  chromium provisioning 复用 ci.yml 第 2.5 步），全 17 代留本地。读数：
  `--versions 0.3.0-rc.4,0.4.0-rc.2` 两代全绿 exit 0；反证——删掉沙箱 patch 里的
  qwen4-local provider 块后该行判红（`suggestion generated = 0`）。

### 验收（2026-12-30 登记 `0.4.0-rc.2`；2026-12-25 那轮的读数被本表取代）

| 命令 | 读数 |
|---|---|
| `npm run verify:kernels` | **绿 17 / 红 0 / 未判定 0**；门禁分面红 0 / 未判定 2（既有） |
| `node scripts/cross-kernel/gate-matrix.ts` | `0.4.0-rc.2` **GREEN**（`engines.dsh` 单独决定） |
| `node scripts/cross-kernel/type-surface.ts` | FACE A：rc.2 的 2 条 TS2742 与 `0.2.3-alpha.4`~`0.3.0-rc.5` 六代**同形**（pnpm 里 schemastery 双身份），**主线上既有**、非本代引入；FACE B 未判定为既有形态 |
| `npm run verify:overlay-slot` | 17 代全提供该槽（`0.4.0-rc.2` 命中 7 个文件） |
| `node scripts/kernel-compat-shape-smoke.ts` | 4 探针 × 17 代 = **68 格**逐格对齐；`--self-test` 8 条注入全部变红 |
| `node scripts/declaration-ceiling-smoke.ts` | 全绿；`sync-declaration.ts` 跑出来 package.json 逐字不变 |
| `node scripts/cross-kernel/gui-round.ts --gen 0.4.0-rc.2` | **verdict PASS**：`shown=true` / 15 字符；截图 `docs/cross-kernel-shots/0.4.0-rc.2-ui-ghost.png`（822×232 / 15634 B，含正文） |
| 量具改动自证 | 前十六代的 `found`/`shapes`/`applyRan`/`loaderMounted`/`registrationCount`/`verdict` 六项与 2026-12-25 全量产物**逐项相同**；`registrationCount` rc.2 = 30（与 alpha.1 同，内核侧多注册一个） |

### 修复

- **19 处 `chromium-1248` 硬编码换成扫缓存的解析口**（`scripts/lib/chrome-bin.ts`）。playwright
  的浏览器缓存按 revision 命名，升级或清理就会删掉旧 revision：2026-12-30 实测缓存里只剩
  1208 / 1232 / 1259，于是 `gui-round` 零截图退出 1、`test:smoke` 的 regen-pending 段报红，
  两者都长得像"被测代次坏了"（FINDINGS §32.4 第 2 条）。解析口与 CI 第 2.5 步同序：
  `CHROME_BIN` 优先，否则扫 `~/.cache/ms-playwright` 取 revision 最高的 `chromium-<n>`
  （完整 chromium 优先、headless shell 兜底；revision 按数字段比，不做字符串比）。
  要"缺失就报红 / NOT-COVERED"的两个冒烟走 `chromeBinOrNull()`，其余走 `resolveChromeBin()`；
  候选数组式的三个探针走 `findChromeInCache()`。验证：不带 `CHROME_BIN` 跑全链 `test:smoke`
  绿（202 ✅ / 0 ❌），regen-pending 单跑 20/20。

### English

- **Release command surface consolidated** (Gitea #271): `npm run verify:all` runs seven gate groups in dependency order and reports **every** exit code in one closing table instead of stopping at the first red; `npm run check:release` is its seconds-long subset (CHANGELOG cn/en parity, README badges vs the generation ledger, the per-cell table, "N generations" phrasing, derived `engines.dsh`) and runs as CI step 4. Three tolerances: a missing npm key records `SKIPPED(missing)` rather than red, every command carries its own exit-code **baseline** so pre-existing readings are reported rather than hidden, and beating a baseline is called out so baselines cannot rot into untouchable constants.
- **A unit-test layer for the pure functions** (Gitea #270): `npm test` is now build + unit + smoke. `scripts/run-tests.ts` expands `tests/*.test.ts` into an explicit file list for `node --test`, porting dsh-later's three anti-vacuous-run assertions (zero-match throws before spawning, the child exit code propagates, the pass count is parsed from stdout — each proven falsifiable by an injection case). First batch: 10 files / 179 cases over sanitize, text-match, hotness, completion-gate, keyspec, audience-scope, live-settings, kernel-compat and chrome-bin; no twin is added to the 98-segment smoke chain. Mutation check: `>=`→`>` in `evictionTier` reddens exactly one case.
- **Kernel `0.4.0-rc.2` registered** (Gitea #241, fifth continuation): the derived declaration is unchanged (same-tuple folding), the four faces rerun green 17 / 0 / 0, and the GUI face passes with a real screenshot.
- **The 19 hardcoded `chromium-1248` paths now resolve from the browser cache** (`scripts/lib/chrome-bin.ts`): `CHROME_BIN` first, else the highest-revision `chromium-<n>` under `~/.cache/ms-playwright`, so a cache upgrade no longer breaks `gui-round` or the smoke chain.
- **One-command UI matrix (`npm run verify:ui`)** (Gitea #269): per generation it sandboxes the kernel, shells out to the existing `gui-round.ts` and aggregates its verdict (the driver is never rewritten), captures the settings card and console, and writes `matrix.json` / `matrix.html`; a single `rowVerdict` feeds both pages and the exit code (0/1/2). CI runs three generations via `.gitea/workflows/kernels-ui.yml`.

## [0.17.0-beta.0] - 2026-12-25

### 发布摘要

- **feat** **声明面收口：`engines.dsh` 与 6 枚 peer 改由代次表推导，末段上界抬到 `<0.5.0-0`**（Gitea #254，提交 [`e2d2b39`](https://github.com/dsh-plugin-collection/dsh-suggest-ghost/commit/e2d2b39)）。此前两处都是手写的：上界卡在 `<0.4.0-0` 把整条 0.4 线关在门外，caret 并集又漏放 `0.1.3` / `0.1.6` 这些没跑过的代次，而 ≤0.2.0 的内核**只读 peer** ⇒ 只修 engines 等于把门修在没人走的那一侧。现在两侧同出一份推导，方向判据钉进闸里。
- **feat** **登记 `0.3.0-rc.5` 与 `0.4.0-alpha.1`**。rc.5 与 rc.4 逐格同形；0.4 是换线，三个探针形状不变但取证行号要重写。四面重跑 **绿 16 / 红 0 / 未判定 0**，两代 UI 面均 verdict PASS，前十四代六项读数逐项未变。
- **fix** **幽灵在画时 Tab 被焦点导航抢走**（Gitea #255，提交 [`f20b361`](https://github.com/dsh-plugin-collection/dsh-suggest-ghost/commit/f20b361)）。焦点闸原先只认输入框本体，焦点落到工具条控件上时按 Tab 只移动焦点、建议补不进去。现在焦点在同一张 composer 卡片内（或根本没有焦点）都算数，帧闸/同源闸判否时也吞键不写字。
- **chore** **本地工具链基线抬到 `0.4.0-alpha.1`**（提交 [`58d4521`](https://github.com/dsh-plugin-collection/dsh-suggest-ghost/commit/58d4521)）。**产物逐字不变**——`build.ts` 用 `packages: 'external'`，node_modules 一律不进包；这条只影响本地类型面与冒烟台架。

### English

- **Declaration face derived from the ledger** ([e2d2b39](https://github.com/dsh-plugin-collection/dsh-suggest-ghost/commit/e2d2b39), Gitea #254): the hand-written `engines.dsh` and six peers had drifted — `<0.4.0-0` shut out the 0.4 line, the caret union admitted never-run generations. Both now come from one derivation.
- **`0.3.0-rc.5` and `0.4.0-alpha.1` registered**: rc.5 is cell-for-cell identical to rc.4; 0.4 is a line change whose probe shapes hold but whose evidence line numbers move. Four faces rerun green 16 / red 0 / undetermined 0, and the GUI face passes on both.
- **fix** **Tab was stolen by focus navigation while a ghost was on screen** ([f20b361](https://github.com/dsh-plugin-collection/dsh-suggest-ghost/commit/f20b361), Gitea #255). The gate only accepted the input itself; focus inside the same composer card now counts, and a failed gate swallows the key.
- **chore** **The local toolchain baseline moves to `0.4.0-alpha.1`** ([58d4521](https://github.com/dsh-plugin-collection/dsh-suggest-ghost/commit/58d4521)). **The artifact is byte-identical** — `build.ts` uses `packages: 'external'`, so this only moves the local type surface and the smoke harness.

## [0.16.0] - 2026-12-23

### 新增

- **内核 `0.3.0-rc.4` 登记进代次表**（对应提交 [`8196413`](https://github.com/dsh-plugin-collection/dsh-suggest-ghost/commit/8196413)，2026-12-22）。宿主把 `latest` 与 `next`
  都指到了 rc.4；**同元组换 rc 不需要动任何声明**——`engines.dsh` 的 `>=0.3.0-rc.1 <0.4.0-0`
  与六枚 peer 的 `^0.3.0-rc.1` 在两种 semver 口径下都覆盖它（用 rc.4 自己的
  `evaluatePluginCompatibility` 实测判 MET）。升级指南索引的最上一节仍是 `v0.3.0-rc.2`
  ⇒ **rc.3 → rc.4 零文档化破坏**，与四面逐格同形的实测互相印证。只花"登记 + 重跑"：
  代次表 +1 代、四探针各补一格（4 探针 × 14 代 = **56 格**，形状闸与 8 条注入自证全过），
  四面重跑 **绿 14 / 红 0 / 未判定 0**，UI 面 `gui-round --gen 0.3.0-rc.4` **verdict PASS**
  （`shown=true` / 4 字符，截图 `docs/cross-kernel-shots/0.3.0-rc.4-ui-ghost.png`）。
  四个探针面与 rc.3 **逐格同形**，前十三代六项读数逐项未变。

### 验收（2026-12-22 登记 `0.3.0-rc.4`；2026-12-17 那轮的读数被本表取代）

| 命令 | 读数 |
|---|---|
| `npm run verify:kernels` | **绿 14 / 红 0 / 未判定 0**；门禁分面红 0 / 未判定 2（既有） |
| `node scripts/cross-kernel/gate-matrix.ts` | `0.3.0-rc.4` **GREEN**（`engines.dsh` 单独决定） |
| `node scripts/cross-kernel/type-surface.ts` | 十四代 host `+new = 0`、client `+new = 0`（`red = []`）；FACE B 未判定五代含 rc.4（宿主 web-frontend 产物不可用，既有形态） |
| `npm run verify:overlay-slot` | 14 代全提供该槽（`0.3.0-rc.4` 命中 7 个文件，与 rc.1~rc.3 同） |
| `node scripts/kernel-compat-shape-smoke.ts` | 4 探针 × 14 代 = **56 格**逐格对齐；`--self-test` 8 条注入全部变红 |
| `node scripts/declaration-ceiling-smoke.ts` | 三条断言全绿（顶段仍是 `<0.4.0-0`） |
| `node scripts/cross-kernel/gui-round.ts --gen 0.3.0-rc.4` | **verdict PASS**：`shown=true` / 4 字符；截图 `docs/cross-kernel-shots/0.3.0-rc.4-ui-ghost.png`（822×232 / 12744 B，含正文） |
| 量具改动自证 | 前十三代的 `found`/`shapes`/`applyRan`/`loaderMounted`/`registrationCount`/`verdict` 六项与 2026-12-17 全量产物**逐项相同**；`registrationCount` rc.4 = 29 |

### 修复

- **Cordis 4.2 上取不到应用根上下文**（对应提交 [`6ad28fc`](https://github.com/dsh-plugin-collection/dsh-suggest-ghost/commit/6ad28fc)）。Cordis 4.2（随 DSH `0.3.0-rc.4` 一起来）只通过 `Context.root` 暴露应用根，`ctx.root` 不再是它；改用 Cordis 符号取。修前在 Cordis 4.2.1 上 `root-context-smoke` 2/2 红、`pump-hmr-escape-smoke` 4/5。

- **切到别的会话再切回来，本会话的建议文字被顶掉**（对应提交 [`1674b62`](https://github.com/dsh-plugin-collection/dsh-suggest-ghost/commit/1674b62)）。单个全局 `_push` cell 广播给每个 client，别的会话完成时会覆盖本会话的 ghost；改为按会话归位。另要求 `overlay.isPainted` 才复用已显示内容键 —— composer 重挂载会把 overlay 摘掉。修前 4 组红、修后 6 组绿。

### 变更

- **默认参数调整**（2026-12-23）：`maxOutputTokens` 默认值 512 → 1024、`historyMinChars` 默认值 1 → 2。
  `maxOutputTokens` 提到 1024 后，推理模型从默认预算起步最多两跳到 4096（不再是 512 起步的三跳）；
  `historyMinChars` 提到 2 后，输入一个字符不再触发历史前缀补全。宿主 schema、`generate.ts` 的
  `readVolatile` 兜底、客户端 boot 与解析兜底同步更新，冒烟钉住各处的默认值一致。

### 致谢

- **[@SparklingAstronaut](https://github.com/SparklingAstronaut)**：本版的两个修复都由其提出 —— PR #16（Cordis root 符号，修 `_ops` 消费与 HMR 补写退路）与 PR #17（多会话保留本会话幽灵、输入框重挂载后重绘）。收编时作者保留。
- **[@Bozhu12](https://github.com/Bozhu12)**：本版收掉的 #5 由其报出（改采纳键后 Tab 仍吞 skill 菜单）；键位跟随与让路判据落在 0.12.0 / 0.13.0-beta.0，吞键收紧落在本版。

### English

- **Kernel `0.3.0-rc.4` registered** ([`8196413`](https://github.com/dsh-plugin-collection/dsh-suggest-ghost/commit/8196413)): a same-tuple rc needs no declaration change, the four faces rerun green 14 / 0 / 0, and the GUI face passes with a real screenshot.
- **fix** **Root context on Cordis 4.2**. Cordis 4.2 (shipped with DSH `0.3.0-rc.4`) exposes the application root only through `Context.root`; the plugin now resolves it through the Cordis symbol. `root-context-smoke` was 2/2 red before the fix.
- **fix** **A session's own ghost text survives switching sessions**. A single global `_push` cell was broadcast to every client, so another session completing replaced this one's suggestion; it is now per-session. Reusing the shown content key also requires `overlay.isPainted`.
- **[@SparklingAstronaut](https://github.com/SparklingAstronaut)** proposed both fixes in this release — PR #16 (the Cordis root symbol, fixing `_ops` consumption and the HMR re-write fallback) and PR #17 (keeping this session's ghost across sessions, and repainting after a composer remount). Authorship kept on cherry-pick.
- **[@Bozhu12](https://github.com/Bozhu12)** reported #5 (Tab still swallowed by the ghost while the skill menu was open after remapping the accept key); the key-binding follow-through and the yield rule landed in 0.12.0 / 0.13.0-beta.0, and the swallow-key tightening in this release.
- **Default changes: `maxOutputTokens` 512 → 1024 and `historyMinChars` 1 → 2** (2026-12-23). Reasoning models now start from 1024 tokens (at most two escalations to 4096 instead of three), and one-character drafts no longer trigger history completion.

## [0.15.0] - 2026-12-17

### 新增

- **内核 `0.3.0-rc.3` 登记进代次表**（对应提交 [`db59f6b`](https://github.com/dsh-plugin-collection/dsh-suggest-ghost/commit/db59f6b)，2026-12-17）。宿主把 `latest` 与 `next`
  都指到了 rc.3；**同元组换 rc 不需要动任何声明**——`engines.dsh` 的 `>=0.3.0-rc.1 <0.4.0-0`
  与六枚 peer 的 `^0.3.0-rc.1` 在两种 semver 口径下都覆盖它（用 rc.3 自己的
  `evaluatePluginCompatibility` 实测判 MET，对 `0.4.0-rc.1` 才报 unmet）。只花"登记 + 重跑"：
  代次表 +1 代、四探针各补一格（4 探针 × 13 代 = **52 格**，形状闸与 8 条注入自证全过），
  四面重跑 **绿 13 / 红 0 / 未判定 0**，UI 面 `gui-round --gen 0.3.0-rc.3` **verdict PASS**
  （`shown=true` / 18 字符，截图 `docs/cross-kernel-shots/0.3.0-rc.3-ui-ghost.png`）。
  四个探针面与 rc.2 **逐格同形**（settings 声明 diff 为空 / projection `:100`+`:114` /
  `SessionOrigin` 三值 / `models/catalog` 新端点），前十二代六项读数逐项未变。

### 验收（2026-12-17 登记 `0.3.0-rc.3`；2026-12-15 那轮的读数被本表取代）

| 命令 | 读数 |
|---|---|
| `npm run verify:kernels` | **绿 13 / 红 0 / 未判定 0**；门禁分面红 0 / 未判定 2（既有） |
| `node scripts/cross-kernel/gate-matrix.ts` | `0.3.0-rc.3` **GREEN**（`engines.dsh` 单独决定） |
| `node scripts/cross-kernel/type-surface.ts` | 十三代 host `+new = 0`、client `+new = 0`（`red = []`）；FACE B 未判定四代 = `0.2.3-alpha.4` / `0.3.0-rc.1` / `0.3.0-rc.2` / `0.3.0-rc.3`（宿主 web-frontend 产物不可用，既有形态） |
| `npm run verify:overlay-slot` | 13 代全提供该槽（`0.3.0-rc.3` 命中 7 个文件，与 rc.1 / rc.2 同） |
| `node scripts/kernel-compat-shape-smoke.ts` | 4 探针 × 13 代 = **52 格**逐格对齐；`--self-test` 8 条注入全部变红 |
| `node scripts/declaration-ceiling-smoke.ts` | 三条断言全绿（顶段仍是 `<0.4.0-0`） |
| `node scripts/cross-kernel/gui-round.ts --gen 0.3.0-rc.3` | **verdict PASS**：`shown=true` / 18 字符；截图 `docs/cross-kernel-shots/0.3.0-rc.3-ui-ghost.png`（822×232 / 16786 B，含正文） |
| 量具改动自证 | 前十二代的 `found`/`shapes`/`applyRan`/`loaderMounted`/`registrationCount`/`verdict` 六项与 2026-12-15 全量产物**逐项相同**；`registrationCount` rc.3 = 29（与 rc.1 / rc.2 同） |

### English

- **Kernel `0.3.0-rc.3` registered** ([`db59f6b`](https://github.com/dsh-plugin-collection/dsh-suggest-ghost/commit/db59f6b)): a same-tuple rc needs no declaration change, the four faces rerun green 13 / 0 / 0, and the GUI face passes with a real screenshot.

## [0.14.0] - 2026-12-15

### 发布摘要

- **fix** **设置卡的模型目录在新内核上拿不到了**（收编 GitHub #15）。宿主从 `0.2.3-alpha.4` 起把远端方法整条换了命名空间（`session/modelCatalog` → `models/catalog`），旧名在新内核里 grep 计数为 0；原先接线只注 `remote.session`，在已声明支持的三代内核上目录是空的。现在两个端点都认。
- **fix** **官方目录比 HTTP 目录晚到时，卡片不再停在 HTTP 那份**。官方目录原先只在挂载时取一次，晚到就永远错过；现在晚到的官方目录照样顶替。
- **chore** **软上限普查登记 + 把顶段声明钉住的闸**（对应提交 [`58234ee`](https://github.com/dsh-plugin-collection/dsh-suggest-ghost/commit/58234ee)）。市场普查（top-120）确认顶段 `<0.4.0-0` 是主流口径；新增 `declaration-ceiling-smoke` 接进 `test:smoke` 链，钉住顶段不再被顺手收窄——内核出 0.3.x 补丁线时插件不会整行消失。

### 新增

- **软上限普查登记 + 0.4.0 换线动作清单**（对应提交 [`58234ee`](https://github.com/dsh-plugin-collection/dsh-suggest-ghost/commit/58234ee)）。市场普查（top-120 下载量的 npm 插件
  实抓 `engines.dsh`：49 不写 / 34 单松上界 `<0.4.0-0` / 16 只有下界 / 13 停在 0.2/0.3 线
  （其中 10 家在当代内核上门禁不过）/ 8 零散；当代内核判定 pass 61 / fail 10 / 未声明 49）
  与本仓复核指向同一结论：**engines 与 peer 两侧实际都松到 0.4 线前，无需改范围**。
  登记进 `docs/cross-kernel-support.md`，并挂一份八步换线清单。
  ⚠️ 复核纠正了单子的一处计数：kernel-scoped 的代次并集 peer 是 **6 枚**不是 7 枚
  （`dsh-llm` / `dsh-session` / `dsh-session-projection` / `dsh-settings` /
  `dsh-storage-domain` / `dsh-timeout`；另 4 枚 peer 不是代次并集，不在此列）。
  ⚠️ dsh-later 的 [#257](http://192.168.4.77:3000/dsh-plugins/dsh-later/issues/257) **已合并**（其 #258）
  ⇒ org 五仓的顶段现已**全部**是 `>=0.3.0-rc.1 <0.4.0-0`，单子里"除 dsh-later 外"的表述已过期。

- **`declaration-ceiling-smoke`**：把顶段声明钉住的闸（接进 `test:smoke` 链）。三条断言：
  ① `engines.dsh` 末段上界 == `<0.4.0-0`——这是**有意会被打破**的换线信号，报错文案直接指向清单；
  ② 6 枚 peer 的尾段 caret 与 engines 末段**比较符集合逐字相同**（安装口径与准入口径不许说两句话）；
  ③ 代次表末代在三处都判真、且其 `peerRange` 逐字等于某枚 peer 的尾段（台账与声明不许各写一份）。
  `--self-test` 的三条注入各对应一条断言、全部变红，另加反向对照（原样注入全绿）。

### 新增

- **`modelCatalogFaceOf`：官方模型目录端点的跨代探针**（第 4 个探针，`split: true`）。
  12 代逐格齐（9 代旧名 / 3 代新名，逐棵树 `grep` 实读 + 内核源坐标），
  `kernel-compat-shape-smoke` 报「4 探针 × 12 代（48 格）」。
- **`model-catalog-smoke` 第 5 节：详情页目录端点从**产物**里判**。用假宿主载 `lib/client.js`，
  把详情页那份 props 取出来，四个形状各判一次（只旧面 / 只新面 / 两面都有×两种注入先后），
  断言最终作答的是新端点、档位没丢、订阅只通知一次、同一端点在途不重复发。
  两次变异各自变红：把探针优先级反过来 ⇒ 「两面都有」两例红；摘掉 `remote.models` 注入
  （即改动前的接线）⇒ 「只注到新端点」那例红。

### 修复

- **官方同源模型目录在 `0.2.3-alpha.4` 起拿不到**（收编 [GitHub #15](https://github.com/dsh-plugin-collection/dsh-suggest-ghost/pull/15)，作者 idealoclover）。
  宿主把这条远端方法**整条换了命名空间**：`session/modelCatalog`（service `sessionController`）→
  `models/catalog`（service `modelController`），旧名在新内核里 grep 计数为 **0**——不是留了兼容壳。
  原先接线只注 `remote.session` ⇒ 在**已声明支持**的 `0.2.3-alpha.4` / `0.3.0-rc.1` / `0.3.0-rc.2` 三档上
  官方目录恒拿不到：详情页的 provider / model / 每模型档位退回自建 HTTP 路由，而装配 / 门禁 / 类型 /
  投影四面全绿。修法：`src/client/index.ts` 的五个模块级目录变量收进 `bindModelCatalog(ctx)`，
  两个面各注一次（都走 cordis 的**可选依赖**语义，绝不进模块级 `inject`——#116 的教训），
  端点判定落在新探针 `modelCatalogFaceOf`（12 代逐格取证 + 内核源坐标）。
  ⚠️ 断点在 `0.2.3` **系列内部**：同机 `0.2.3-alpha.3` 仍是旧名，`alpha.4` 才是新名。
- **官方目录比 HTTP 目录晚到时，卡片停在 HTTP 那份**（同一来源）。设置卡片原先在**挂载时**把官方目录
  灌进 `catalogProviders` / `catalogModels` / `catalogEfforts` 就完事，而依赖数组是 `[]`；官方目录是异步的，
  晚到时灌进去的是空值，之后订阅只重渲染、effect 不再跑 ⇒ 每模型档位一直缺。改成把官方面当第一等数据源
  **在 render 里现读**（`hasOfficial` / `officialModels` / `officialReasoning`），HTTP 只作回退；
  「目录不可用」也拆成 `httpUnavailable` 与合成后的 `catalogUnavailable` 两件事。

- **闸里不再信 `semver.toComparators` 的文档形状**（FINDINGS §28.5）。本仓与内核树各装着一份
  semver（7.8.5 / 7.8.6，实测两边同形），它返回 `[["<op><ver>","<op><ver>"]]`——**没有 `.set`**。
  第一版按文档写 `.set.map(...)` 当场 `Cannot read properties of undefined`。
  改成走一遍捞字符串并排序（同一区间内比较符顺序不算差异）。


### English

- **The settings card's model catalog came up empty on new kernels** (adapted from GitHub #15): both endpoints are recognised now.
- **A late-arriving official catalog now replaces the HTTP one** instead of the card keeping the HTTP copy fetched at mount time.
- **Ceiling survey registered, plus a gate that pins the top clause** ([`58234ee`](https://github.com/dsh-plugin-collection/dsh-suggest-ghost/commit/58234ee)); the new smoke prevents accidental narrowing.

- **[@idealclover](https://github.com/idealclover)** proposed the model-catalog two-endpoint fix first (GitHub #15); both fixes and the real-host readings come from that PR.
### 致谢

- **[@idealclover](https://github.com/idealclover)**：本版的模型目录双端点修复由其提出并提交（GitHub #15），收编时作者保留；两条修复与真宿主读数都出自这份 PR。

## [0.13.0] - 2026-12-15

### 发布摘要

- **feat** **内核 `0.3.0` 线进入支持范围**（从 `0.3.0-rc.1` 起，登记到 `0.3.0-rc.2`）（Gitea #241）。此前 `engines.dsh` 的尾条款止于 `0.2.2-rc.5`，而内核已把 `latest` 指到 `0.3.0-rc.1` —— 不补这段声明，插件在新内核上会被直接 skip。
- **feat** **内核 `0.2.3` 线进入支持范围**（从 `0.2.3-alpha.4` 起）（Gitea #238 / #239）。这条线跨了元组（`[0,2,3]`），安装面不带 `includePrerelease`，所以六个 `dsh-*` peer 各补了一个枚举项，不能只改 `engines.dsh`。
- **fix** **`streamingDelivery` 的静默降级修掉了**。真宿主里 `@deepseek-ai/dsh-typert-protocol` 经解析命中了仓库里一条 2026-10-29 留下的软链（指着 `0.2.1-rc.5` 的 npx 安装），在 0.3.0 上抛 `cannot get property "root" without inject`，幽灵退回整块到达。⚠️ 修法是一行软链重指，**必须整进程重启**，HMR 不够。
- **fix** **侧边会话也计入「无人在场」**（Gitea #239）。`SessionHeader.origin` 扩成 `'subagent' | 'side'` 后，受众判据只认前者会让侧边会话照发一次模型调用。判据改成枚举表，留痕打 origin 原值以便区分。

### 新增

- **内核 `0.3.0-rc.2` 进入支持范围**（Gitea #241 续）。代次表登记第 12 代，
  `src/kernel-compat.ts` 三个探针各补一格（3 × 12 = 36 格）。
  **声明面一行没动**：#241 那轮按"逐 tuple 显式条款"追加的 `>=0.3.0-rc.1 <0.4.0-0` 与
  `^0.3.0-rc.1` 在两种 semver 口径下都已覆盖 rc.2（实测）——换一根同元组的 rc
  只花"登记 + 重跑"，不花"改声明"。这正是那条决策（追加条款而不改上界）买到的东西。
  四面全绿 + UI 面有真 GUI 截图（`docs/cross-kernel-shots/0.3.0-rc.2-ui-ghost.png`）：
  `verify:kernels` **绿 12 / 红 0 / 未判定 0**、gate-matrix GREEN、type-surface 十二代
  host/client `+new = 0`、overlay-slot 12 代全提供、形状闸 36 格对齐且 8 条注入全红。
  ⚠️ rc.2 与 rc.1 在三个探针上**逐格同形**（settings 类型 diff 为空、projection 行号相同、
  `SessionOrigin` 仍三值）⇒ 三格取证照 rc.1 抄、只换树路径。
  ⚠️ UI 面又是"第一次 FAIL、第二次 PASS"，与 FINDINGS §26.6 坑 1 同形：
  第一次 FAIL 的原因在驱动器（工作区选择器没关掉），不在插件。

- **内核 `0.2.3` 线进入支持范围（从 `0.2.3-alpha.4` 起）**（Gitea #238 / #239）。
  `engines.dsh` 追加 `>=0.2.3-alpha.4 <0.2.4-0`，六个 `@deepseek-ai/dsh-*` peer 各追加
  `^0.2.3-alpha.4`；代次表登记第 10 代，`src/kernel-compat.ts` 三个探针各补一格
  （3 探针 × 10 代 = 30 格，形状闸 `kernel-compat-shape-smoke` 逐格对齐）。
  ⚠️ 这一代是 **alpha**：registry 的 `alpha` dist-tag 是它，`latest` 仍是 `0.2.2-rc.5`。
  登记它**不构成**对 `0.2.3` 正式版的承诺，正式版发布后要另登一条重跑才算数。
  真 GUI 面与设置写面**未判定**（登记时只跑四面，与 `0.2.2-rc.1` 同口径）。
  为什么这一次要补 peer 枚举项、而 `0.2.2-rc.1` / `0.2.2-rc.5` 不用：那两代与
  `^0.2.2-alpha.2` 同属 `[0,2,2]` 元组，本代跨到了 `[0,2,3]`，安装面
  （npm/pnpm 解 peer，不带 `includePrerelease`）对旧枚举判假。

- **DSH 升到 `0.3.0-rc.1` 之后的真宿主核查**：插件装得上、出得了建议，但**流式投递那一路是死的**，
  死因是一条 **2026-10-29 留下的陈旧软链**（FINDINGS §26）。
  `@deepseek-ai/dsh-typert-protocol` 不在本包任何依赖字段里（#110 的硬约束），运行时靠**解析**拿包；
  真宿主里插件是 `link:` 进 profile 的 ⇒ 解析命中仓库自己的 `node_modules`，
  而那条软链一直指着 dsh `0.2.1-rc.5` 的 npx 安装。那一份的 `provideInvocationAccessor`
  读**字符串** `ctx.root`，cordis 的 `ReflectService` 对未声明 inject 的属性直接抛
  `cannot get property "root" without inject`；`0.3.0-rc.1` 那一份改读
  `ctx[Context.root]`（**symbol**）⇒ 不抛。用户开着 `streamingDelivery: true`
  ⇒ 这是**用户可见的静默降级**（幽灵退回整块到达）。
  ⚠️ **十代矩阵从未看见过它**：`verify-across-kernels.ts` 拷插件副本时不拷 `node_modules`
  ⇒ 每一代都解析到自己树里那份协议包。"矩阵绿"与"真宿主好"问的是**两个解析根**。
  修法是一行软链重指，但 **HMR 不够、必须整进程重启**（动态 import 在旧进程里已被缓存，
  实测热重载后栈仍指向旧 npx 目录）。

- **`0.3.0-rc.1` 的 UI 面补测通过：幽灵真的上屏**（FINDINGS §26.6）。用本仓已有的
  `scripts/cross-kernel/gui-round.ts`（真沙箱实例 + 真 Chromium + 真模型回合）补测，
  读数 `shown=true` / `display=block` / 18 字符正文，截图
  `docs/cross-kernel-shots/0.3.0-rc.1-ui-ghost.png`。⇒ 台账的 UI 面那一列从 ⏳ 未判定改成 ✅。
  ⚠️ 第一次跑是 **FAIL 而原因在驱动器不在插件**（工作区选择器没关掉，三轮问题全打进列表），
  第二次跑同一命令就 PASS；且宿主日志那 10 行判据全是 0 而 verdict 是 PASS——
  那些行都是 debug 级、沙箱跑在默认 warn ⇒ 决定性判据在浏览器侧。

- **`stream-register-failed` 现在带栈**（与 §24.4 给设置写面补 `settings.writeStack` 同一条理由）。
  只凭那句 message 认不出成因——`cannot get property "root" without inject` 在 30 个包里都能发生；
  是栈把它指向 `dsh-typert-protocol` 的 `provideInvocationAccessor`，才顺着解析路径发现陈旧软链。
  取 4 帧：这条留痕每次 apply 最多一行，栈太长会把日志冲掉。

- **内核 `0.3.0` 线进入支持范围（从 `0.3.0-rc.1` 起）**（Gitea #241）。
  `engines.dsh` 追加 `>=0.3.0-rc.1 <0.4.0-0`，六个 `@deepseek-ai/dsh-*` peer 各追加
  `^0.3.0-rc.1`；代次表登记第 11 代，`src/kernel-compat.ts` 三个探针各补一格
  （3 探针 × 11 代 = 33 格，形状闸 `kernel-compat-shape-smoke` 逐格对齐，
  8 条注入自证全部变红）。
  **代码面零适配**，这是本条与 #238/#239 那轮最大的不同：#240 已经把 0.2.3 线适配完，
  而 0.2.3 线被上游**整体改名跳过**——只发过 `alpha.1`~`alpha.4`（11-22 → 12-05），
  没有 rc、没有正式版，直接改叫 `0.3.0`（`0.3.0-alpha.1` 12-11 → `0.3.0-rc.1` 12-12）。
  于是 #240 追加的那段 `>=0.2.3-alpha.4 <0.2.4-0` 虽然如实覆盖了 0.2.3 线，
  却**挡不住 0.3.0**（实测 `0.3.0-alpha.1` / `0.3.0-rc.1` 对改前的 engines 都是 false）
  ⇒ 缺的只有**声明面**。
  ⚠️ 这一代是 **rc**：registry 的 `next` dist-tag 是它，`latest` 仍是 `0.2.2-rc.5`。
  登记它**不构成**对 `0.3.0` 正式版的承诺；`0.3.0-alpha.1` 也**不在**范围内
  （下界是 `rc.1`，它是被 `rc.1` 取代的那一根）。
  真 GUI 面与设置写面**未判定**（与 `0.2.2-rc.1` / `0.2.3-alpha.4` 同口径）。
  **#241 的决策点已定：`>=0.2.3-alpha.4 <0.2.4-0` 那一段保留**，不精简。
  三条依据（FINDINGS §25.8）：台账"入表即保留"的惯例（删一代要走六步清单）；
  那棵树还在 `~/dsh-versions/` 上、本轮仍是 GREEN 的第 10 代；
  且保留**没有**放行任何没验过的版本——`0.2.4` 在 engines 上判假。

- **侧边会话也计入「无人在场」**（Gitea #239）。内核 0.2.3 把 `SessionHeader.origin`
  从 `'subagent'` 扩成 `'subagent' | 'side'`（`dsh-session/lib/types/types.d.ts:108`），
  而受众判据只认前者 ⇒ 升到 0.2.3 之后侧边会话会继续走「普通会话」路径：没人看也照发
  一次模型调用。现在判据是 `ABSENT_ORIGINS = ['subagent', 'side']`，留痕打 **origin 原值**
  （`audience=subagent` / `audience=side`）——两种派生会话的留痕必须可区分，否则日志里
  分不出是谁被跳过。
  ⚠️ 判据是**枚举表**，不是「origin 非空即跳过」：表外的值一律放行。内核明天加第三个值时，
  前者先多花一次调用（用户最多觉得建议多了），后者静默少给建议、而日志里还写着一条
  看似合理的归因——更难发现。反向验证 R7 / R8 各钉这一条。
  ⚠️ 已知代价，别读成「side 永远没人看」：侧边标签页里**确实有 composer**
  （`dsh-client-ui-sidechat/src/client/views.tsx:39,51`），但本插件的客户端只把幽灵绑到
  `retainedBy.mainView > 0` 那一行（`src/client/index.ts:303`），而 `/side` 的子会话是以
  `source: 'sidechat'` 持有的（`dsh-client-ui-sidechat/src/client/resource.ts:72`）
  ⇒ 那种形态下为它生成的建议会因归属不符（`src/client/index.ts:2415`）被丢掉。

### 修复

- **跨内核 harness 又欠新内核：`sessionProjections.registrations` → `viewCells`**
  （FINDINGS §25.2）。登记 `0.3.0-rc.1` 后第一次跑，该代判 **RED**，而插件没问题：
  内核 0.3.0 把那张注册表从 `registrations` 改名成 `viewCells`
  （`dsh-session-projection/lib/index.js:54`/`:61` → `:74`，两代都是 **private** 字段，
  语义与值形状不变）。harness 只读旧名 ⇒ 整代假红。
  **还有第二处，更隐蔽**：`acquire()` 存进注册表的 `def` 在 0.3.0 上不再带
  `stateSchema` / `init` / `apply`——状态定义改由 `ctx.sessionData` 持有
  （`lib/index.js:151` → `dsh-session-data/lib/index.js:83-90`）。只改字段名的话，
  `hasStateSchema` 会变假、`modernShape` 跟着变假，那一格从"假红"变成**假绿里的假阴**，
  比红更难发现。
  修法与 §24.4 同一条：**两个读法都给，并把命中记进产物**
  （`registered.registryField` = `registrations` | `viewCells`，
  `registered.stateSchemaAt` = `projection` | `sessionData` | `absent`）。
  修完该代 GREEN，读数 `{viewCells, sessionData, modernShape: true, stateVersion: 2}`
  与 `0.2.3-alpha.4` 的 `{registrations, projection, modernShape: true, stateVersion: 2}`
  **结论相同、出处不同**。
  ⚠️ **这是同一条教训的第二次**：§24.4 说的是"整代突然 RED 而插件没动时，先去看 worker
  **拼**的对象"，这次要改的是 worker **读**的对象 ⇒ 判据扩成"先列一遍 worker 读与写的
  每一个内核字段名，逐个在被测树里 grep 确认它还在"。
  ⚠️ 量具改动必须自证没动别人的结论：2026-12-11 与本轮两份全量产物逐代比
  `found` / `shapes` / `applyRan` / `loaderMounted` / `registrationCount` / `verdict`
  六项，**前十代逐项相同**（FINDINGS §25.3）。

- **`SessionOrigin` 的第三个值 `'rewind'` 明确**不**入「无人在场」表**（Gitea #241）。
  内核 0.3.0 把它从 `'subagent' | 'side'` 扩成三值
  （`dsh-session/lib/types/types.d.ts:116`，校验在 `lib/index.js:362`），
  而 #239 把判据写成**枚举表**时预言的正是这一刻：「内核明天加第三个值时，前者先多花
  一次调用，后者静默少给建议、而日志里还写着一条看似合理的归因」。
  实测 `rewind` 与表里那两个**不同构**——它是**侧栏行**：
  `dsh-client-ui-workspace/src/client/tree.ts:255` 的 `sessionVisible` 只把
  `subagent`/`side` 判 false，`dsh-api-session-controller/src/list.ts:181` 的注释原话
  「… a rewind child is **one**」⇒ **放行是对的**，收进表里才是错的。
  断言加在 `scripts/audience-scope-smoke.ts` 的 ④c 格。
  ⚠️ 别把这条读成「rewind 会话很多」：`@deepseek-ai/dsh-client-ui-rewind` 这个 bundle
  在 0.3.0-alpha.1 被**移除**，0.3.0-rc.1 树里没有任何包再创建该值的会话
  ⇒ 它今天只存在于历史会话上。这一格断言的是**判据**，不是"这类会话常见"。

- **`deriveEventMessage` 改从 `dsh-session` 主入口引**（Gitea #238）。0.2.3 线把
  `@deepseek-ai/dsh-session` 的 `./surface` 与 `./fork` 两个子路径从 `exports` 里删掉了，
  而 `src/generate.ts:16` 是全工作区唯一用 `./surface` 的地方 ⇒ 放开上界即**编译期硬失败**
  （不是静默降级）。符号没丢：主入口显式重导出（alpha.4 的 `lib/types/index.d.ts:24`）。
  **变异自证**：把该代的类型 overlay 拷出本仓再跑同一条 `tsc -p tsconfig.json --noEmit`，
  写回子路径 ⇒ `TS2307: Cannot find module '@deepseek-ai/dsh-session/surface'`（exit 2），
  改引主入口 ⇒ 0 行输出（exit 0）。另逐代 `import()` 实测：主入口在 0.1.2-rc.1 /
  0.1.5-rc.3 / 0.1.7-rc.2 / 0.2.0-rc.2 / 0.2.2-rc.5 上都是 `function`。
  ⚠️ 差点读反的一次，值得单记：在 worktree 里直接跑那份 overlay 时 `--traceResolution` 显示
  子路径**解析到了主仓的 0.2.0-rc.2**（overlay 内解析不到 ⇒ 向上走穿到软链的 `node_modules`），
  于是「0 错」是**假绿**。拷到 `/tmp` 再跑才拿到上面那个 TS2307。

- **跨内核 harness 欠新内核：`ProfileContext.overlays` → `overlayPaths`**（FINDINGS §24.4）。
  worker 手工拼的 `profileContext` 只给旧名，而 0.2.3 把该字段改名成 `overlayPaths`
  （`dsh-app-boot/lib/index.js:9726` 的 `context.overlayPaths.flatMap`）⇒ 抛
  `Cannot read properties of undefined`⇒ 设置写面判 BROKEN ⇒ 整代**假红**，而插件没问题。
  现在两个键都给（多一个没人读的死键，换十代共用同一段 worker）。
  ⚠️ 这条**不会在类型面上显形**（worker 是 `String.raw` 模板里的 JS，不过 tsc），
  只会在运行时以一句与成因无关的 message 出现 ⇒ 给写面探针补了栈留痕
  （`settings.writeStack`），只凭那句 message 是认不出来的。

- **`chain-coverage-smoke` 的白名单补两个页内脚本**（既有红，由 `1665871` 引入）。
  `ghost-{anchor,scroll}-probe.page.js` 转成 `.page.ts` 之后才落进那道闸的扫描范围
  （过滤器只看 `.ts`），而它们不是入口——是驱动脚本 `transformSync` 剥类型后
  `evaluate` 进浏览器的页内一半，单独跑没有断言。后果不是"少一道闸"而是**链在第 4 段就断**，
  后面 110 段一行没跑。现在进白名单并各带理由。

### 变更

- **一棵版本树被重装过，让一个「支持了半年」的代次突然变红**（FINDINGS §24.5；修在机器侧，
  不入库）。`~/dsh-versions/0.1.5-rc.3` 在 2026-12-09 被重装，schemastery 变成 **3.18.2**，
  低于本插件 peer 的下界 `^3.18.3`——`.volatile()` 是 3.18.3 才加进 schemastery 的，
  旧版上是**模块求值期**的硬失败（整个插件条目加载不了）。修法
  `npm i @deepseek-ai/schemastery@3.18.3`：`@deepseek-ai` 条目 **241 → 241**、
  cordis 4.0.2 / cosmokit 1.9.0 未变，该代立刻 GREEN 且读数与 2026-11-26 那条逐字相同。
  ⇒ 记一条判据：**版本树是环境的一部分，不是只读事实**。见到这种红先比
  `treeStampBefore.mtimeMs` 与上一次全绿那次是不是同一个值。

### 验收（本轮实跑，2026-12-15 登记 `0.3.0-rc.2`；2026-12-14 那轮的读数被本表取代）

| 命令 | 读数 |
|---|---|
| `npm run test:smoke` | exit 0，114 段链全过（199 个 ✅） |
| `npm run test:e2e` | exit 0（`audience-scope-e2e` 的 C2 仍是 NOT-COVERED，原因见下） |
| `node scripts/cross-kernel/type-surface.ts` | 十一代 host `+new = 0`、client `+new = 0`；`0.2.3-alpha.4` 与 `0.3.0-rc.1` 的 FACE B 因宿主 web-frontend 产物不可用而记未判定（`red = []`） |
| `node scripts/cross-kernel/gate-matrix.ts` | `0.3.0-rc.1` **GREEN**（`engines.dsh` 单独决定）；EXIT 2 = 两个老代次没有 evaluator |
| `npm run verify:kernels` | **绿 12 / 红 0 / 未判定 0**（门禁分面另有 2 个未判定） |
| `npm run verify:overlay-slot` | 12 代全提供该槽（`0.3.0-rc.2` 命中 7 个文件） |
| `node scripts/kernel-compat-shape-smoke.ts` | 3 探针 × 12 代 = 36 格逐格对齐；`--self-test` 的 8 条注入全部变红 |
| `node scripts/cross-kernel/gui-round.ts --gen 0.3.0-rc.2` | **verdict PASS**：`shown=true` / 24 字符；截图 `docs/cross-kernel-shots/0.3.0-rc.2-ui-ghost.png`（822×232 / 17615 B，含正文） |
| 量具改动自证 | 前十代的 `found`/`shapes`/`applyRan`/`loaderMounted`/`registrationCount`/`verdict` 六项与 2026-12-11 全量产物**逐项相同** |
| 门禁可证伪 | 上一轮做过：删掉 `engines.dsh` 的 `0.2.3` 段 ⇒ 该代 evaluator 返回 unmet requirement，加回去 ⇒ `undefined`（met）。本轮同一条由 `gate-matrix` 的对照突变体继续守 |
| `audience-scope-e2e` 的 C2 | **NOT-COVERED**，原文：「本代 SessionStore 拒绝 `origin='side'`（session header origin must be "subagent"）」——dev 线仍钉 `0.2.0-rc.2`，**别把它读成通过** |

### English

- **Support for the kernel's `0.3.0` line** (from `0.3.0-rc.1`, registered through `0.3.0-rc.2`) (Gitea #241). The `engines.dsh` tail previously stopped at `0.2.2-rc.5` while the kernel had already moved `latest` to `0.3.0-rc.1` — without this clause the plugin is skipped outright on the new kernel.
- **Support for the kernel's `0.2.3` line** (from `0.2.3-alpha.4`) (Gitea #238 / #239). That line crosses a tuple boundary (`[0,2,3]`) and install-time peer resolution runs without `includePrerelease`, so each of the six `dsh-*` peers needed a new enumeration entry — changing `engines.dsh` alone is not enough.
- **The `streamingDelivery` silent degradation is fixed.** In a real host, `@deepseek-ai/dsh-typert-protocol` resolved through a stale symlink left in the repo on 2026-10-29 (pointing at the `0.2.1-rc.5` npx install), which throws `cannot get property "root" without inject` on 0.3.0 and makes the ghost arrive as one block. The fix is a one-line symlink retarget, and **it needs a full process restart** — HMR is not enough.
- **Side sessions now count as "nobody present"** (Gitea #239). After `SessionHeader.origin` widened to `'subagent' | 'side'`, an audience check that only recognised the former still made one model call for side sessions. The check is now an enumeration table, and traces record the raw origin so the two kinds stay distinguishable.

## [0.13.0-beta.0] - 2026-12-09

### 发布摘要

- **feat** **「不生成建议的项目目录」现在能一键加入当前项目**（Gitea #227 续）：输入框也回到 2 行，不再被目录列表挤高。
- **fix** **目录列表的超限话术与上限都独立了**（Gitea #227）：不再借用提示词那句「最多 N 字」，超限提示只说目录这件事，上限可单独配。
- **fix** **热表的内存泄漏修掉了两处**（Gitea #152）：`lazy` 堆在表没满时无限膨胀、重启后存量被一次性清空。顺带落盘裁剪 `count<2` 的非固定条目，每条体积从 230 B 实测到 362 B。
- **feat** **热表上限可以调了**（`hotnessMaxEntries`，默认 2000）：调小之后能真正收敛，不再是「进一条踢一条」的单向修剪。
- **feat** **无人在场的会话不再调模型**（Gitea #227）：新增 `llmExcludeCwd`，目录里没人的会话直接跳过，省掉一次模型往返。
- **feat** **失败理由分得清「连不上」与「模型出错」**（Gitea #214）：提示行还点名了去哪里看详情，并把「详见控制台留痕」这句查不到的话改掉。
- **feat** **连续网络失败后自动续写冷却 30 秒**（Gitea #214 R4）：冷却挡下时那盏「生成中」的灯立刻熄灭，不再白亮 60 秒。
- **fix** **卸载之后不再摸服务**（Gitea #218）：堵住了一条能把整个 `dsh web` 进程带下去的异步尾部。

### 新增

- **「不生成建议的项目目录」现在能一键加入当前项目，输入框也回到正常大小**（Gitea #227 续）。
  这一项原本只有一个 5 行高的空文本框，要求用户**手敲绝对路径**——路径几十个字符，错一个字符
  规则就静默不生效，而界面上看不出任何区别；5 行的高度还是从提示词字段继承来的，空着就占掉
  一大块版面（用户原话：「这个输入框不太适合」）。
  现在：目录框是 2 行（`min-height` 也一起放开，否则 `rows` 会被撑回 120px）；框下多一颗
  **「加入当前项目」**——把你此刻所在会话的目录一次点进列表，已在列表里时置灰显示「已在这个
  列表里」。当前会话没有工作目录时**不画这颗按钮**（画一个点了没反应的比没有更糟）。
  目录来自宿主侧 `session.header.cwd`（客户端链路拿不到它），所以卡片会用一个新增的
  `locate` op 向宿主问一次；应答复用既有的热格载荷，不新增通道。
  ⚠️ 实现上钉住两条：这一支**必须排在同为 `textarea` 的提示词分支之前**（否则永远轮不到，
  表现为"按钮和高都不出现"）；`sessionCwd` 的指纹必须在**热格**里（放建议格会因 `locate`
  时建议内容没变而一次都写不出去）。

- **热表条目上限改成可配的 `hotnessMaxEntries`，默认 2000 ⇒ 默认行为逐字节不变**。这个数原本
  写死在 `src/hotness.ts`，同时被四处引用：三处淘汰判据、落盘截断（`slice(0, 2000)`）、脏标记
  护栏（`2 × 2000`）。设置页看不到它，后果是面板的「共 N 条」在 2000 处**饱和**——用户只看到
  数字不再涨了，界面上没有任何地方解释为什么（本机那份热表实测正好 2000 条 = 461,344 字节）。
  区间 **50–10000**：下界 = 热度面板的 top-K（再小面板会显示得比表多）；上界由实测决定——
  每条落盘 ≈230 B，而存储域每次写都是**全量重写 + fsync + 目录 fsync**
  （`dsh-storage-json` 的 `writeAtomic`），flush 时机是回合结束 ⇒ 2000 条 ≈ 每回合重写 450 KB，
  10000 条 ≈ 2.3 MB。上限走**求值器**注入而不是构造时取值：热表是长驻对象，取一次值的写法
  要么让用户改完必须重启，要么读到一个过期数字（判据 ③b/④ 组）。
  登记点七处：schema、`generate.ts` 的 Config / FlatConfig / `flattenConfig` / `mergeLiveConfig`、
  `live-settings.ts` 键表、设置卡、两份 README；由新闸 `scripts/hotness-cap-smoke.ts`（10 组）
  钉住，并登记进 `completion-pipeline-smoke.ts` 的字段基线（39 → 40 项）。
- **链覆盖闸 `scripts/chain-coverage-smoke.ts`**（Gitea #178 / #90）：`test:smoke` 是一条手写 `&&` 链，
  它的失败模式不是"跑不过"而是**漏掉一段还全绿**——#90 报过一次，#178 又报一次。现在每个
  `smoke/e2e/probe/replay` 脚本要么在链上，要么在**带理由**的白名单里（理由敷衍或条目空转都会红），
  链上引用不存在的脚本也算红，并且它自己配了注入自证（新造一个未接线脚本必须被抓到）。
  实测当场抓到 2 个真孤儿：`forget-smoke`（29 项，直跑 rc=0）与 `pull-ack-smoke`（22 组，直跑 rc=0），
  已分别接在 `hotness-consume-smoke` 与 `deferred-writes-smoke` 之后；链从 72 段变 75 段。
  另两个未接线的 `key-hint-geom-e2e` / `stream-frames-dom-e2e` 不是漏，它们是**需要 `--home` 的手动取证驱动**
  （缺参数即抛），进白名单并写明原因。
- **辅助调用的失败理由现在分得清「连不上」与「模型出错」**（Gitea #214）。
  实测起因：屏幕上「续写生成失败（详见控制台留痕）」，而真实原因是出口链路超时
  （`OpenDesign transport failure: … connect ETIMEDOUT 104.21.45.58:443`，5 次、3 个会话）。
  那句话用户做不了任何事。新增 `completion-network` / `network` 两个桶，文案改成
  「连不上模型服务，这次没续写 / 没给建议」；判据认**错误码族**而不是某句报文（换 provider 不瞎）。
  归一逻辑同时从客户端入口搬进纯模块 `src/client/failure-reason.ts`——搬之前谁都调不到它，
  只能按拼法断言"桶名存在"，而这次真正会坏的是**顺序**（`ETIMEDOUT` 含 `time`，
  排在通用 `timeout` 之后就串桶）。新闸 `scripts/failure-reason-smoke.ts`：12 条报文（第一条是从
  live 日志抄的真实失败）+ 顺序陷阱 + 「不许匹配 provider 名字」+ 怪输入不抛。
- **新的幽灵画出来就解除失败摘要**（Gitea #214）。两个理由：①「为什么没建议」此刻已被解答，
  继续挂着是噪声；② 摘要与键位提示都在同一个 `top:0` 盒子里（#212 那对叠字），解除之后不可能再撞。
- **失败提示行有了开关 `showFailureNote`（默认开）**（Gitea #214 续单）。此前那行字与
  `boxGlowEnabled` / `caretGlowEnabled` / `showKeyHint` 不同，**没有任何设置项管它**——
  `EditableFields` 里含 fail 的键为 0，组件内部也没有 `Enabled` 判断，注册外层只有
  `if (ctx.slots !== undefined)` 那一条能力检查。现在补齐对称性：关掉只藏屏幕上那行字，
  `traceOnce('suggestion-failed')` 留在开关**之外**（诊断面与提示面是两件事，关掉提示不该
  让人连日志都没有）；关掉时还会把**已经挂着**的那行摘掉——只"不记新的"会让人关了开关
  仍看见上一次失败的提示，比不关更误导。默认 `true`：失败不可见是 #139/#174 花力气治过的病。
- **跨代台账补第六列：输入区浮层槽位**（`npm run verify:overlay-slot`）。键位提示与失败提示
  都画在宿主槽位 `conversation.input.overlay` 上，而矩阵里此前**没有任何一列**记录该槽是否
  存在（核过 9 代次结果 JSON：`overlay` / `slot` / `conversation.input` 命中数全为 0）。
  实测结论：九个代次**全部提供**该槽，0 个缺失 ⇒ 我原先"某代次不提供 ⇒ 提示静默不出现"的
  假设不成立，这一列是**守卫**而不是补洞：将来内核去掉它，这里会 ❌，而不是让用户猜。

### 变更

- **「失败提示」默认改为关闭**（用户要求）。没给出建议或续写时，输入框上方那行原因（如
  「连不上模型服务，这次没续写」）此前默认开、现在默认关；设置页「外观」分区的开关仍可
  随时打开，已显式存过 `showFailureNote: true` 的配置**不受影响**（存过的值优先于默认值）。
  ⚠️ 关掉的只是**屏幕上那行字**：`traceOnce('suggestion-failed', …)` 与浏览器控制台留痕
  一律照旧（判据 ③ 断言留痕在开关判断**之外**），诊断能力一个字没删。
  这个默认值散在四处（宿主 schema、`generate.ts` 的 `readVolatile` 兜底、客户端 boot 默认、
  客户端实时值兜底），`failure-note-switch-smoke` 的「四处同值」断言已同步改为 `false`
  并做了两轮变异（任改回一处即红）。

### 修复

- **「跑完了没有」从「看耗时」变成可执行判据**（Gitea #231 A）。上面那条 unref 的副作用是
  「进程退了」不再等价于「判据跑完了」，所以配了一道守卫 `scripts/lib/smoke-guard.ts`：
  以 0 退出时，若最后一屏里没有收尾语（汇总/判定/全绿/passed…）就判红。
  口径是标定出来的，不是拍的：回溯窗口排除产品 trace 行（`[dsh-suggest-ghost][ops-trace]`
  在汇总之后还会打），并区分**缩进的逐条断言**与**落款**（`✓ 载荷不是对象时…` 与收尾语
  长得一样，光靠正则会把「跑到第 3 条就死于 unref」判成绿）。另配**空转闸**：打印完到退出
  超过 5s 即红（改前 59.6s、改后毫秒级，两侧差一个数量级）。
  ⚠️ 收尾闸**不是全链无条件挂载**：标定 85 段后发现 **20+ 段的成功路径本来就不打印汇总**
  （`frame-monotonic` / `overlay-growth` / `trace-gate` 那一族以 `process.exit(failed===0?0:1)`
  收尾）。无条件上会 10+ 段假红 ⇒ 改成按「本进程建过 ≥5000ms 定时器」挂载，只对真正制造了
  空转风险的进程多这条义务。
  自证 `scripts/smoke-guard-selftest.ts`（5 条，读真子进程退出码，含「把守卫关掉跑同一夹具
  必须是绿的」这条断点对照）。

- **`document-updated` 之外的两处同义实现合一，能力探测收口**（Gitea #231 F）。新建
  `src/kernel-compat.ts`（**零运行时依赖**，因为 `live-settings.ts` 被冒烟以 TS 源码直载，
  strip-only 不做 `.js → .ts` 回退）：`canRegisterSettingsNamespace`（0.1.2/0.1.5 老
  SettingsRegistry vs 0.1.7+ SettingsForms）、`namespaceRowsOf`（数组 / `{namespaces}` / Map
  三形状，原先在 `index.ts` 里有两份同义实现）、`projectionRegisterMode`（≤0.2.1-rc.5 同步
  disposer vs 0.2.2-alpha.2 可调用 thenable，**只分类不分支**）。
  与 `scripts/cross-kernel/generations.ts` 建立机械联系：`KERNEL_COMPAT_PROBES` 逐代次一格，
  闸 `scripts/kernel-compat-shape-smoke.ts` 断言「格集与代次表逐项相等 / 每个导出都登记 /
  `measured` 的格必须带 `文件:行` 坐标」，缺一格即红（8 条注入自证全部变红，含「把实测坐标
  概括成『某版本』」那条）。
  **明确没搬的**（模块头逐条登记了理由，免得下一个人重搬）：`resolveModelInfo ?? resolveModel`
  （实测每代都走真名，且被 `model-catalog-smoke` 3c 按文本钉在调用点，搬走会当场打红）、
  `stream-service` 的动态 import（FINDINGS §14.1「不是代次问题」）、`describe` 存在性检查
  （普通 null 守卫）。
  ⚠️ `index.ts` 用 `ns ?? name`、`live-settings.ts` 只认 `ns`：这是**既有**口径差异（前者兼容
  0.1.x 老行形状），闸把它钉成**双向**断言，谁顺手抹平就红。

- **链级注入真的生效变成判据**（Gitea #231 A，解冲突时踩出来的）。`test:smoke` 链头用
  `export NODE_OPTIONS="…--import=$PWD/…"` 给每个 `node` 子进程预加载守卫。第一次写成**单引号**
  ⇒ `$PWD` 是字面量 ⇒ 链上**每一个**子进程 `ERR_MODULE_NOT_FOUND` 退出 1。而守卫自证当时是绿的，
  因为它自己拼了绝对路径，**绕过了坏注入**。新增 `scripts/chain-inject-smoke.ts` 5 条（双引号
  形状、真跑链头读子进程环境、`import()` 真能解析、无未展开字面量、全局标记已置位），单引号下
  5 条全红、双引号下全绿。合分支时同一个坑以另一种形态复发（解冲突用 `JSON.stringify` 整段包装，
  把 `"` 转义成 `\"`），这条闸当场抓到并指名到路径。

- **批量插 import 把 `ghost-frame-e2e.ts` 插进多行 `import {` 里**（Gitea #231 A，自证过程带出）。
  它属于 `test:e2e`，于是 **smoke 链全绿而它 SyntaxError 退出 1**。已修，并新增
  `scripts/script-syntax-smoke.ts` 用 esbuild 批量解析 `scripts/**.ts`，同类形态不再靠人眼。

- **守卫的判红会被脚本自己的 `exit` 监听盖掉**（Gitea #231 A，自证过程带出）。守卫原版把 `exit`
  处理器注册得最早，脚本随后注册的 `exit` 会把 `exitCode` 改回 0 ⇒ 判红静默失效。改成包一层
  `process.on`：脚本每注册一个 `exit` 监听，就把守卫摘掉重挂到最后。
- **冷却挡下之后，那盏「生成中」的灯立刻熄灭**（Gitea #214 R4 的收口侧）。这是 R4 自己
  引入的倒退，不修就等于「省了 token、换来一盏永远不会有结果的灯」：客户端在发出
  `complete` 的那一刻就乐观点亮灯，而冷却那一支原本**直接 `return`、什么都没推**，
  于是灯只能等自己的 60 秒兜底。修法不是放宽 #174 那条「本地有在途就不采信宿主的
  `false`」（它防的是陈旧回声造成的闪烁），而是给宿主一个**明确答复**的通道：
  `completionSkipSeq` 按会话递增，客户端见过新序号才允许越过那条判据
  （`shouldFollowHostFalse(local, hostPending, hostSkipped)`）。
  **序号而不是布尔**，原因实测过：挡下那一次的载荷与上一次失败收口那次内容完全相同
  （建议格/续写格没变、`error` 还粘着、在途位都是无）⇒ 被 `fingerprintOfPush` 判重吃掉，
  **连第一次都送不出去**。变异实测：把序号摘出指纹 ⇒ ⑪ 组红的第一句就是
  「第一次挡下没写 `_push`」。判据另钉一条：留痕仍走 `every: 20` 的理由闸（#98 的降噪
  成果，不许为了这条判据去摘），所以熄灭信号必须与留痕节流无关——它走 `_push`。
  新判据两组：`completion-backoff-smoke` ⑪（连续两次挡下各写一次、载荷不同、序号递增、
  不带在途位）与 ⑫（宿主写、客户端读、纯函数那支都还在，src↔lib 不分叉）。

- **重启后热表被一份会话一次性清空**（Gitea #152）。淘汰堆的比较键是 `(seq, count)` ——
  **seq 先行**，count 只在其上做同 seq 的次级排序。而 `restoreEntry` 把所有恢复条目的
  `lastSeq` 一律设为 `-∞`，于是重启后**全部存量条目并列在同一个 seq 上**，任何 live 条目
  （seq ≥ 0）在比较里都比它们「新」：每句新话（哪怕 `count=1`）都优先吃掉存量条目，而且
  从最老的那条开始吃。0.4.1 的 CHANGELOG 写过「高频条目保留更久（×21 的常用短语比单次条目
  存活更久）」—— 那句承诺从来没生效过，这条把它兑现。
  改成 **count 分层**：比较键 `(tier, seq, count)`，`tier = count >= 2 ? 1 : 0`。
  淘汰优先级从高到低 = `count=1` 未固定（层内 `lastSeq` 最旧先走）→ `count>=2` 未固定
  （同样层内最旧先走）→ 固定条目（永不淘汰）。⚠️ 是**分层**不是「全局 count 优先」：
  `count>=2` 内部仍然纯按最近性淘汰，表照样会学新东西。
  真档案实测（202 条 `count>=2` 非固定条目，重启后灌入一次性新话）：

  | 说完 N 句一次性新话 | 修复前幸存 | 分层后 |
  |---|---|---|
  | 1800 | 200 | **202** |
  | 3000 | **0** | **202** |
  | 10000 | **0** | **202** |

  三处**必须同时**改到位，漏一处就是「同一条目在堆里有不同 tier 的陈旧版本」（validator 只
  比 seq 抓不到）：所有 `heap.push` 调用点（记账新条目、记账 lazy 更新、恢复插入、恢复合并、
  `compactHeap()` 重建）都带 tier；并且 **validator 用表内当前 `count` 重算 tier**，
  不能相信堆项里那份快照。
  ⚠️ **两个易漏点**（各自都有判据）：
  1. `count` 是无条件 +1 的，而 push 原本只在 `seq > lastSeq` 时发生。**跨会话**的 seq 不可比
     （B 会话 seq=3 打到 A 会话 seq=5 的条目上），于是「表里 count=2、堆里还是 count=1」
     成为常态 —— 若只看 seq，这条已升层的条目会被当成一次性短语淘汰。现在 **tier 跨边界时
     一定 push**。
  2. 比较函数里 `-∞ - (-∞) = NaN`，`NaN <= 0` 为假 ⇒ 上浮循环不提前 break，同 seq 的堆项
     互相越位。改成逐字段 `<` / `>` 比较（这条在只有一层时坏得隐蔽，分层后直接破坏
     「层内按 lastSeq 最旧先走」）。
  **饱和回退**（只做分层会引入一个新死锁，必须一起修）：表被 `count>=2` 占满、且
  `size` 已到上限时，新短语以 `count=1` 进来，而它是表里**唯一**的 tier=0 候选 ⇒
  `trimToCap()` 把它自己踢掉 ⇒ count 永远停在 1 ⇒ 永远升不了层 ⇒ **表永久冻结**。
  实测 cap=50、表内 50 条全 tier=1 时，连说 5 句新话，5 句**全被自己淘汰**、一句都没留下
  （淘汰序列 `新话0,新话1,新话2,新话3,新话4`，`size` 恒为 50，表里一条新内容都没有）。
  可达性：真档案 `count>=2 或 pinned` 有 **204 条**，而 `hotnessMaxEntries` 的区间下界
  正是 **50** ⇒ 用户把上限调小到 50/100/200 就可达（默认 2000 不触发）。这是设置卡片
  上的常规操作，不是边角。
  修法是**三轮候选选择**：① tier=0 且**不是刚插入的那条** → ② tier=1（饱和回退）
  → ③ 刚插入的那条自己（连 tier=1 也没有可踢的，例如固定数已超过上限，就把它退回去，
  保住「固定数 + 1 不继续长」的既有行为）。第 ② 轮**只在第 ① 轮完全没有候选时**发生
  ⇒ #152 修复的性质原样保留。
  判据：新闸 `scripts/hotness-evict-tier-smoke.ts`（13 组，含重启场景（真实档案规模：
  cap=2000 / 202 条存量 / 3000 与 10000 句浪潮）、跨 tier 边界、跨会话升层、
  固定豁免与「固定数 > 上限」、饱和不冻结 ⑪、饱和后仍能学习 ⑫、
  **反向对照安全绳 ⑬**（非饱和时 tier=1 一条都不许少 —— 证明回退只在饱和时放开））。
  ⚠️ 那个插入顺序也有讲究：新条目必须**先收敛、再入堆**。若先入堆、再在候选选择里
  「排除刚插入者」，`popValid` 会把排除项当**陈旧项丢弃**，这条条目此后再也不在堆里
  （永远轮不到被淘汰，等于漏一次内存）。实测过这个形态。
  `hotness-cap-smoke` 第 ⑨ 组原本断言「count=5 的老高频**必须**先走」—— 那是把缺陷当预期
  钉着；改成 (a) 老高频必须活过一轮一次性新话，(b) **保留**一条层内最近性断言（层内
  `lastSeq` 更旧的先走），证明分层没把最近性整个废掉。两种变异实测各红一片：tier 改回常量
  `0`（= 回到现状）⇒ 重启场景红；tier 顺序反了 ⇒ 一次性优先那条红。
  两份 README 的「热度管理」行同步改成准确的分层表述。

- **无人在场的会话不再调模型（Gitea #227）**。`handleTurnEnd` / `handleComplete` /
  `handleRegen` 三条 LLM 路径的入口闸此前只有全局开关，于是**输入框前面根本没人的会话**
  每跑完一轮也发一次辅助请求，生成出来再按会话归属丢掉。实测读数（只读会话日志）：
  `~/.dsh/sessions/--home-wujue-workspace-apbot-broadcast--` 下 1932 个会话（其中 1875 个是
  `webhook-*`）、累计 **4071 个 `turn/end(completed)`**。
  两处改动：
  1. **子代理会话无条件跳过**（`session.header.origin === 'subagent'`）。这是结构性事实而非
     用户偏好，所以**刻意不给开关**——做成配置项等于让用户能"打开"一个永远没人看的会话。
  2. 新增 **`llmExcludeCwd`**（默认空串 = 不排除任何人）：一行一个完整路径，按
     `session.header.cwd` 的**目录边界**匹配，命中即跳过上述三条模型路径；历史前缀补全与
     热度统计照常（它们不花钱）。
  判据本体抽成纯函数 `src/audience-scope.ts`（理由与 `completion-gate.ts` 同一条：判据长在
  async 闭包里就离线测不到，「为什么这次没生成」只能靠猜）。三条**顺序**判据都由断言钉住：
  - 子代理先于目录被归因（反过来用户会照着日志去改配置，改完发现仍不出东西）；
  - 建议侧排在全局 `llmEnabled` **之后**（反过来会「省了 token、留下写入」）；
  - 三条路径的闸都在发起调用**之前**（放到之后等于先花钱再丢掉）。
  ⚠️ **目录边界不是裸前缀**：`/a/app` 不命中 `/a/app2`。这是本功能最容易长成的错形态，变异
  实测变红（`scripts/audience-scope-smoke.ts` R1）。
  ⚠️ **留痕不含路径正文**（日志落盘）：只报规则序号（1 起，与用户在编辑器里数的一致）。
  三条路径各留一行，`debug` 级——被排除的目录命中是用户自己配的常态，不是故障。
  **行为面另有真接线层取证**：新 e2e `scripts/audience-scope-e2e.ts`（真 `Context` + 真
  `dsh-session` + 假 llm 服务 + 真 `turn/end`），5 格逐格断言「发了没发、归因到哪一条」。
  四条变异实测各自只红对应那一格（删闸 → B/C 红；换归因顺序 → 只有 C 红；裸前缀 → 只有 B2 红；
  规则号 0 起 → B 红）⇒ 红的位置能指出坏在哪，不是整条链一起坏。

- **热表的 lazy 堆在「表没满」时无限膨胀（内存泄漏，Gitea #152 续单查出）**。
  `compactHeap()` 原先只在 `evictLeastRecent()` 末尾判膨胀，而那个方法**只有表超过上限时**
  才被调用（`trimToCap()` 的 while 循环）。于是表一旦在上限以下（新装、或被删干净、或
  上限调大之后），堆就**永久失去压缩机会**；而记账路径每次 `seq` 前进都会 push 一个新
  版本（lazy 删除靠 pop 时判过期）⇒ 「表不大、同一批短语被反复说」这个长驻进程常态
  会让堆线性膨胀。实测（main 分支同款代码）：10 条短语 × 5 万轮 ⇒ 表 10 条、**堆 50 万节点**；
  500 条 × 150 万次记账 ⇒ **堆 150 万节点、内存 +148.9 MB**。
  修法是把判据抽成 `maybeCompactHeaps()`，改由新增的 `pushHeap()` **每次入堆后**判一次
  —— 判据本身（`表×4 + 64` + 「堆被弹空但表非空」）一字未改，只是不再依赖「恰好发生过
  一次淘汰」这个前置条件。修复后同一场景堆 730 节点、内存 +5.7 MB。
  判据：`hotness-evict-tier-smoke` 第 ⑭ 组（表 10 条 / 上限 2000，从未触发淘汰，断言堆
  不超 `表×4+64` 的两倍）；变异（把压缩从 `pushHeap` 里拿掉）实测变红。

- **宿主会「跑着跑着自动断掉」：插件在卸载之后还在摸服务，把整个 `dsh web` 进程带下去**
  （Gitea #219，2026-12-03 live 实测）。现场是 `~/.dsh/dsh-web.log` 末尾一行
  `dsh: fatal load failure: Error: cannot get required service "sessions" in inactive context`，
  栈为 `currentSuggestionFor → statePushOf → onSettle → settle → run.generate().then(...)`。
  这不是网络问题（同一段日志里那些 `OpenDesign connect ETIMEDOUT` / wakatime 超时只是
  **让失败落地得更晚**），而是**一条异步尾部踩在已经卸干净的服务面上**：cordis 的
  `_unload()` 先把 `fiber.store` 摘空、**之后**才跑各 effect 的 disposer（实测：disposer
  里读服务仍成功，disposer 返回之后才抛），于是「卸载时 abort 在途续写 → 底层请求稍后才
  reject / 墙钟上界稍后才到点 → settle → onSettle → pushToClient(statePushOf(id)) →
  currentSuggestionFor → `ctx.sessions.get`」里那个 `get` 必然抛；throw 发生在 `.then`
     反应里 ⇒ `unhandledRejection` ⇒ `dsh-app-boot` 的 `installFailLoud` 走 `process.exit(1)`
  （它给这条拒绝打的标签恰好是 `fatal load failure`，看着像装机失败）。重载越频繁
  （unlag 刷新 / HMR / 设置写入）越容易撞上，因为撞上只需「卸载时有在途生成、且它晚于卸载落定」。
  修法是**一处判据**而不是逐点 try/catch：`apply()` 里加 `disposed`，`ctx.effect` 的
  disposer **第一行**置位（早于 abort，保证被唤醒的续体看到确定值），然后所有会摸服务的
  入口（`handleComplete`、`handleRegen`、`currentSuggestionFor`、`ringFor`、`statePushOf`、
  `pushToClient`、`flushPush`、`judgePersistedPush` 的两个回调）在入口即返回；生成层
  （`src/generate.ts`）另加 `liveService()`：`ctx.llm` **只在入口取一次**，重试循环里不再
  逐轮取服务。**卸载期唯一允许的写**（task-16 判据 4 的「把挂起热度刷出去」）走
  `runFlush` 裸调用，不进 `pushToClient` 的闸门——刻意不开 `unload` 选项：那个入口会重算
  指纹并用空快照覆盖 `pendingPushPayload`，等于把一笔真挂起的建议换成 null。
  顺带补上 `SessionState.regen` 的漏中止：`src/index.ts` 的注释一直写着「卸载路径与
  `pending` 一起中止」，但代码历史上只 abort 了 `pending`，于是按过「换一条」之后撞上重载
  是同一个死法（第二条入口）。
  判据 `scripts/unload-settle-smoke.ts`（4 组，真 `lib/` 产物 + 真 cordis `Context` +
  真 `fiber.dispose()`）：**修复前它必须红**，实测报出
  `unhandledRejection: cannot get required service "sessions" in inactive context`
  （与 live 逐字同形），修复后 0 条逃逸。文件里三处「假绿」形态已各自留注释并被断言钉住：
  ① 少了 `inject` ⇒ `settings` 不注入、`complete` 永不消费；② `inlineDelayMs: 10` 低于
  schema 下界 100 ⇒ `apply()` 根本没跑、fiber 停在 FAILED；③ 假 llm 若「abort 时立刻
  reject」⇒ settle 落在 store 还在的窗口里，缺陷完全不触发。另加一条**反向自证**：
  注入一条明确的 `unhandledRejection` 必须被捕获面抓到，否则上面几条「空」是假绿。

- **逐词采纳（`→`）此前在多数候选上恒被放弃，一个字符都不写**（Gitea #185）。根因是 #166 那道
  「采纳前同源闸」的判据被两支共用成了同一个命题：整条采纳比 `accepted.endsWith(painted)` 是对的
  （草稿在前、后缀接在后），但逐词支写入的是 `draft + 一个片段`，它**永远不可能**以整条后缀收尾
  ——除非后缀恰好只剩一个片段。中文候选几乎必然被 `nextAcceptChunk` 切成多片（CJK 连写限长 2），
  所以 README 与键位提示行宣传的「→ 逐词采纳」在中文场景下一直是空转的，而留痕是 debug 级、
  现场只剩"按了没反应"。
  代码里那句前提「`buildWordAccept(...)` 的结果必然以 `full` 收尾」是**假的**（它只以 `chunk` 收尾），
  已更正。
  修法不是放宽判据，而是**按粒度分开判**：`acceptSourceVerdict` 增加 `mode: 'chunk'` + `chunk`，
  逐词比 `paintedText.startsWith(chunk)` 且 `accepted.endsWith(chunk)`；`not-painted`（没画就不写）
  那条一字未动 ⇒ #166 的本意没有松。两支仍共用同一个函数，没有第二份拼写。
  判据：`tab-ownership-smoke` 的 `I6ctl` 从**已知缺陷绊线**升级为正面断言（吞键 + 只前进一个片段），
  `I6`（`wordAcceptKey=Up`）从 NOT-COVERED 升级为真断言，新增 `I6rev` 反向对照（屏幕上是第三方候选
  那句 ⇒ 按 `→` 必须不写字）；纯逻辑层补三条：includes 陷阱、`chunk` 与写入不自洽、过期 painted。
  行为段汇总由 `PASS 29 / NOT-COVERED 1`（判定"不得写成通过"）变为 `PASS 31 / NOT-COVERED 0`。


- **调小上限之后表不收敛**。记账路径原本是「进一条踢一条」的单向修剪：上限从 2000 调到 50 时
  每进一条只踢一条，**净变化 0**，表会永远停在新上限之上。改成 `trimToCap()` 循环收敛，
  并以「无进展即停」作退出条件——固定条目不参与淘汰，所以固定数 ≥ 上限时表合法地留在上限之上
  （那是「固定」语义的必然结果，不是漏洞）。判据在 `hotness-cap-smoke` 第 ④⑦⑧ 组。
  设置页改完由 `index.ts` 的 `onRefresh` 当场 `enforceCap()` + flush，不必等下一个回合。
- **`client-name-check-smoke` 少一类判据：语法错误会让整个文件的语义检查静默失效**。
  实测经过：往 `GHOST_FIELDS` 插字段时切错边界，`settings-card.tsx` 报 TS1136，于是
  「未定义标识符」那组**照样全绿**（该文件的语义检查整轮没跑），反倒是它的注入自证红了
  ——删掉 import 后 tsc 一声不响。真问题被当成了"闸坏了"。现补第 0 组专盯 `TS1xxx`，
  并验证过可证伪（注入 `const brokenSyntax = { ;` 必红）。
- **`client-name-check-smoke` 的红法**：在 worktree（本仓规定的开发场地，`docs/gitea-workflow.md` §4）里跑它，
  三条判据全红，报的都是「…下没有 tsc（软链没建？）」——与真缺陷同形，读的人会以为代码坏了。现在环境
  不满足走 `⚪ NOT-COVERED`（退出码 0，收尾明写「这不是通过」并给出拿到覆盖的办法）；可证伪性实测保留：
  在有 node_modules 的目录里删掉 `bindingTableFor` 的 import，仍然红两条。
- **续写失败/超时对用户完全不可见，且失败摘要会被下一次无关推送抹掉**（Gitea #174 / #139）。
  续写的四种收口（交付 / 超时 / 被抢先 / 失败）过去只有 `traceFault` 一条出口，`_push.error`
  只由建议路径写——于是「为什么停顿后没接出下半句」在界面上与「模型确实没话说」同形。
  现在 `onSettle` 带上收口理由与报错摘要，新增两个纯函数 `completionFailureSummary` /
  `isCompletionFailureVisible`：`failed` 与 `timeout` 算用户可见失败，`superseded`（被新草稿
  抢先）与 `aborted` 是常态、不推失败。载荷**复用** `error` 字段（它的文档语义本就是
  「本次生成失败的摘要」，形态无关），但摘要带 `completion ` 稳定前缀，客户端
  `suggestionFailureReason` 随之改名 `auxFailureReason` 并新增 `completion-timeout` /
  `completion-failed` 两个桶——**排在通用 `timeout` 之前**，否则 `completion timeout: …`
  会被建议那桶抢走、显示成「建议生成超时」；`failure-note` 的文案也各自分开。

- **粘性摘要**：失败记进按会话的 `auxFailure`，由 `statePushOf` 现算投影成 `error`，
  **成功一次才清除**。这不是顺手加的：先写成"失败那一支推一次就过去"时，
  `hot-yield-smoke` 第 5 组当场抓到两个后果——指示闪一下就没了（#139 换个形态复发），
  且每次面板刷新都白白重写一格 `_push`（#179 那族写放大）。

- **三条按拼法写的判据被这次改动证明太脆**，已改成按语义断言：`pending-indicator-smoke`
  的「onSettle 紧跟 pending.delete」（入参加了一个参数就红）与「onSettle 接到推一次状态」
  （函数体多两行就红）、`max-tokens-smoke` 的「摘要写进 `_push.error`」（改成断言
  记进粘性表 + 由 `statePushOf` 投影 + 两支成功都能清除）。
- **中文元回答 `(无建议)` / `无建议` / `无需补充` 此前不被过滤，被当成建议画进输入框，
  按 Tab 会把这句拒绝写进草稿**（Gitea #208）。根因是提示词用英文要求 `reply with nothing`、
  又用 `OUTPUT LANGUAGE` 强制中文输出，模型于是把那句指令**翻译**成一句拒绝；而丢弃元回答的
  `META_RE` 五个备选全是英文。修法是按粒度补一条 `META_CJK_RE`（整串等值，允许外层括号/引号包裹），
  两支函数（下一条建议 / 停顿续写）统一走新增的 `isMetaAnswer()`，不留第二份正则。
  **刻意不用子串**：`(无建议)` 一旦画进输入框，用户下一句最可能就是「刚才那个（无建议）是什么」，
  子串过滤会连这条真实追问一起杀掉。判据：`sanitize-smoke` 与 `completion-answer-filter-smoke`
  各补中文正例与反例，先跑在改前产物上确认红再修；`sanitize-monotonic-smoke` 的模块头锚点表
  当场抓到插入 40 行顶偏的 13 处 `L行:标记`。
- **幽灵消失的那一帧不清提示行 ⇒ 提示行与失败指示叠成一行**（Gitea #212，真 Chromium 实测）。
  `render()` 里 `setKeyHint(null)` 排在四条早退**之后**，而 `content === null` 那条早退只
  `overlay.hide()` 就 `return` 了——于是「没有幽灵」与「提示行还挂着」同时成立，两者都是
  `top:0`，屏幕上输入框上方出现一行互相穿插的糊字。修法不是把清空挪到帧首（那一版会把
  「幽灵没变化」那一帧的提示也清掉，#157 的老 bug 换形态回来），而是**四条无幽灵早退各自清**：
  `content/base 为空`、`key 为空`、`输入框未挂载`、`非编辑器形态`；`shown.key === key`
  那一支**不许清**，并由判据钉住。两处声称「互斥是结构性的、天然不会叠在一起」的注释已被
  实测证伪，改成带出处的更正。
  判据两半：`key-hint-smoke` 26/26（含两个方向的可证伪实测）+ `key-hint-geom-e2e` 新增 ③f
  （修后 `hintExists:false` PASS / 基线 `hintExists:true` FAIL，各自全新沙箱 home）。
- **「详见控制台留痕」是一句查不到的指路**（Gitea #214 续单 B）。客户端留痕
  （`tab-abandon` / `word-abandon` / `suggestion-failed`）只有 `console.*` 一条 sink，永远进不了
  宿主日志，而两侧共用 `[dsh-suggest-ghost][ops-trace]` 前缀 ⇒ 去宿主日志里翻的人看到同前缀
  的行、却找不到这三条。文案改为点名**浏览器控制台**（中英两套），README 与开发文档里
  「日志」与「浏览器控制台」两条通道也分清。
  **顺带核清一件事并纠正了任务书里的错前提**：那三个槽**不在** `ROUTINE_TRACE_SLOTS` 里
  （集合成员只有 push-cell / inline-arm-cancel / deferred-repaint / llm-form-guard /
  regen-skipped / regen-requested），所以它们走 `console.warn`、默认级别本来就能看见——
  缺陷是通道指认，不是级别，本次**既未提级也未降级**。另订正该集合说明段里
  「降级到 `console.log`」与实现（`console.debug`）不符的一句，仅注释。
  判据：新闸 `scripts/abandon-visibility-smoke.ts`（25 条断言，直接执行产物里真的 `traceOnce`
  函数体与真的常态集合；7 支判据变异 + 2 支真文件注入实测 rc=1）。
  写闸时自查出并修掉两个没牙点：解析器漏掉裸写的 `other` 行（改为"声明数≠解析数即红"）、
  两处永真断言。

- **建议生成的失败留痕终于到得了用户侧**（Gitea #214 A）。`src/index.ts` 的
  `suggestion failed session=…` 此前与心跳共用 `traceOps`，而 `src/trace.ts:101` 把 `traceOps`
  定成 `traceAt('debug')`、`:61` 未设 `DSH_SUGGEST_GHOST_TRACE` 时门槛就是 `warn` ⇒ 调用点上面
  那句「失败也留一行」只是一件默认没人看得见的事：留痕确实打了，日志里没有。现在走
  `traceAt('warn', …)`（报文一字未动，前缀与键序照旧，`sandbox.greps` 继续命中）。
  **只提了这一条**：入口三条 skip、`superseded` / `aborted`、三条产出行仍是 debug（#98 的降噪成果），
  新闸 `scripts/failure-trace-level-smoke.ts` 的 ② 与静态场景把这八条钉在"不许变吵"那一侧。
- **续写出口表里写的 `level` 现在真的传到底**（Gitea #214 A）。`src/completion-gate.ts` 的
  settle 段 `traceExit()` 只传 `(kind, message, every)`，而宿主注入的 `traceFault` 默认
  `level = 'warn'` ⇒ 表里 `'superseded' / 'aborted': level "debug"` 是空头支票：沙箱实测一次
  「改草稿把在途那份抢先」，默认门槛下就在 `console.warn` 上刷一行——而「被抢先」是每次改草稿
  都可能命中的常态出口。补第四参后表与行为一致（入口三条一直带 level，没这个问题）。
  副作用：`sandbox.greps` 里 `completion preempted` 现在需要 `DSH_SUGGEST_GHOST_TRACE=debug`
  才抓得到（与同列的 `completion skip` 一致）。
- **连续网络类失败后，自动续写冷却 30 秒**（Gitea #214 R4）。根因是**失败不产生缓存**：
  `cacheCompletion` 只坐在交付成功那一支之后（`src/index.ts:1827`，前面 `:1817` 遇到
  `value.text === undefined` 就 `return`），而发前的短路要求 `cached.draft === draft`
  （`:1736`）⇒ 出口不通时缓存永远是空的，用户每切一次会话页、每停一下手都**真的**再发一次
  19–28 秒、最多带 12000 字上下文的请求。这条不是推演：在未修改的入库产物上量过——同一份草稿
  连发 4 次 `complete`、每次网络类失败 ⇒ `llm.stream` 被调 6 次，一次都没被短路；成功一次之后再发
  ⇒ 增量 0 次。
  现在同一会话自上次成功以来累计 **2 次传输层失败**（`ETIMEDOUT` / `ECONNREFUSED` / `ECONNRESET` /
  `ENOTFOUND` / `EHOSTUNREACH` / `ENETUNREACH` / `transport failure` / `fetch failed`）即进入
  **30 秒**窗口，窗口内的**自动**续写直接跳过（不发模型、不占在途位）；任何一次成功立即解除。
  形态照 Zed 的 `REQUEST_TIMEOUT_BACKOFF` + `request_backoff_active()`（"skipping them avoids
  futile round trips"），窗口取 30 秒而非 Zed 的 10 秒：一次往返实测 19–28 秒，比单次请求还短的
  冷却等于"一过就再撞"。**模型 400、配置错、插件自己判的 45 秒死线一律不计入**——那是配置或慢的
  问题，熔掉只会让它更难查（判据 ⑥ 专门钉这条）。墙钟超时同样不计入：`reason==='timeout'` 没有
  出口报文可判，判据不许猜。
  被挡下与人工豁免各留一行 debug 级留痕（带剩余秒数与失败计数），默认门槛不出声。
  判据：新闸 `scripts/completion-backoff-smoke.ts`（21 组，时钟全注入、无 sleep；含正控
  "不冷却时同一草稿真的发出过"、两侧边界 `+29_999ms 仍挡 / +30_000ms 放行`、跨会话不串、
  4 个变异体）。传输层判据在宿主侧是一份**显式声明的临时副本**（`src/network-failure.ts`），
  与客户端那份的一致性由 ⑧ 组用 17 串真实报文做**行为**比对（不只比字符串）——单一真源收口待做。
  ⚠️ 已知未闭合：`complete` 载荷已支持可选 `explicit` 键（`domain.ts` + `hotness-store.ts`，
  并给 `ops-schema-coverage-smoke` 补了"可选键也要钉"的牙——它原先 `if (field.optional) continue`，
  任何可选键漏登记都全绿），**但客户端目前没有"手动发起续写"的入口**（`op:'complete'` 只有自动
  那一处），所以这条豁免今天不可达，需要另单补一个手动键。

- **停顿续写不再打给不在场的页面**（Gitea #214 R2）。此前客户端唯一的自动续写出口
  （armed 计时器到期）只复核「草稿够不够长」：`grep visibilityState / document.hidden / hasFocus`
  在 `src/**` 上 **0 命中**。于是一发实测 19–28 秒、带最多 12000 字上下文的请求，会在用户早已
  切走的标签页里照常打出去。现在照 `copilot.vim` 的形态——**计时器到点、真要发之前**再读一次
  现场（不是 armed 时看一眼就算；后台标签页的 `setTimeout` 只是被节流、不会被冻结），判据
  `document.hidden || !composerHasFocus`，两条理由 `page-hidden` / `composer-inactive` 与 armed
  状态机同处纯模块 `inline-arm-policy.ts`；读数具名可注入且**读不到一律放行**
  （`visibilityState === undefined` ⇒ 视为可见，宁可多发一次也不误伤）；刻意不读 `hasFocus()`
  ——双屏上别的应用抢走焦点时页面照样在眼前。
  用户按键的「换一条」（默认 `Alt+G`；**本仓没有 `Alt+\` 这个键**，那是业界的叫法）走同一条闸
  但恒豁免。被拦时打一行 `inline-fire-blocked: reason=…`（`console.debug`，Verbose 可见），
  不静默 return（#17 教训）。被拦那一次**不自动补发**：装 `visibilitychange` 监听等于新增一个
  render 触发源，正是 #21 要治的东西，故切回来后靠下一次 render 重新计时。
  判据：新闸 `scripts/inline-fire-gate-smoke.ts`（33 条）。**决定链全部从入库产物
  `lib/client.js` 的字节里抠出来执行**，不从源码 import——上一版这里留过一个洞：周边函数从
  lib 切、而真正做决定的 `decideInlineSend` 从 src 注，于是「产物里的判据被改坏」30 条断言
  一条都不红（lead 独立变异实测复现）。现在抠不到就当场 error，无 fallback；另有 src↔lib
  三条分支一一对应的形状判据，以及 7 支**打在产物文本上**的注入自证。

### 性能

- **热表 `snapshot()` 按版本记忆化，同版本返回同一引用**（Gitea #231 C）。`snapshot(limit)`
  每次都做全表拷贝 + 两次 filter + sort：2000 条表实测 **0.204–0.241 ms/次**，而调用点有 6
  处，其中 `statePushOf` 那条是「每次推送」。加了内容版本号 `rev`（**每个改表语句后面紧跟
  一次 `touch()`**，不变量是「Map 变了 ⇒ rev 变了」，而不是「我记得的那几个入口都 +1」），
  按 `(limit, rev)` 记忆化、最多 2 格（推送 K 与回合 K 各一格）。
  读数（2000 条、连续 100 次同版本 `snapshot(300)`）：**0.2414 ms/次 → 0.0002 ms/次**
  （≈1600×，另一次测量口径下 767×）；miss 路径 0.1504 ms/次（`Object.freeze` 的对价，
  每次真实变更只付一次）。返回值冻结数组与元素 —— 复用引用之后一次 `.push()` 就会污染
  所有人的快照，`readonly` 只在类型层管不住。
  判据 `scripts/hotness-snapshot-memo-smoke.ts`（第 ④ 组逐入口表驱动、第 ⑤ 组源码级接线
  扫描：逐处抽掉 `touch()` 必须报红，一次抽光只能证明总数会少）。

- **传输载体读面按刷新代合并为一次 `describe()`**（Gitea #231 B）。`readChannel()` 为取一个字
  符串字段，每次调用都把整个 profile `describe()` 一遍（本机 26k–34k 字符、58 个命名空间），
  而启动期 `readPush`/`readResidual`/`readHot`/`readOps` 连着读四次、`document-updated` 处理里
  还要读两三次。改成取 `liveSettings.describeOnce()`，与 `effective()` 共用同一刷新代的结果。
  实测（内存 settings 服务，数的是宿主真正付掉的次数）：**启动突发 6 → 1**；一次 pull 事件
  **4 → 3**、一次 locate 事件 **3 → 2**（均等于刷新代数，无额外多付）。
  ⚠️ 新鲜性靠刷新代而不是这个缓存：`invalidate()`（`document-updated` 事件里、以及我们自己
  `settings.update` 成功之后）开新一代，下一次读先现 `describe` 再取行；`describeOnce()` 返回
  `undefined` 时 `readChannel` **自己兜底再 describe 一次** —— 这条路径宁可多花一次遍历，也不
  返回可能陈旧的行（历史故障形态：陈旧 `_ops` ⇒ complete 永远到不了宿主）。
  判据 `scripts/describe-once-smoke.ts`。

- **冒烟链的长定时器不再占住事件循环**（Gitea #231 A）。`lib/client.js` 里生成中指示排了一个
  `setTimeout(..., PENDING_DEADLINE_MS + 50)`（60s+50ms）——它本身是**产品语义**（指示的硬上限，
  值未改动），但离线驱动没人 await 它，判据早就跑完了，事件循环还被按着。
  读数：`tab-ownership-smoke` **62.8s → 5.0s**（判据 3s 就跑完，~59s 是纯空转）；全链
  `test:smoke` **160.8s → 106s**（三次 102.6 / 103.3 / 108.4）。
  ⚠️ **只对 `ms >= 5000` 的定时器 unref**：短定时器是判据正在取的样（`sleep(40)`、inline trigger
  的 60/300/900ms），抽走它们在**判据没跑完时就把事件循环抽空** —— 实测全 unref 后
  `tab-ownership` 在 **0.12s 以「绿」退出**，一行判据都没打印。那比慢 60s 危险得多。

- **热表落盘减重 + flush 写次数守卫（Gitea #152）**。热表落在 storage-json 的 `single`
  layout 域上，而那个 layout **每次 put/delete 都整档重写整个文件**（临时文件 + fsync +
  rename + 目录 fsync）。真档案 2000 条 / 705 KB 时，一次回合结束的 flush（16 条脏）实测
  **91 ms**；表上限 10000 时 361 ms，其中 `JSON.stringify` 是同步的、直接占主线程
  （2000 条 2.7 ms / 次 × 16 次 = 43 ms 卡顿）。三处改动：
  1. **落盘裁剪**：只写 `count >= 2` 或 `pinned` 的记录（`PERSIST_MIN_COUNT = 2`）。依据是
     实测而非偏好——真档案 1796/2000 是 `count=1`（90%），而 `count=1` 的条目**在 top-50
     里一条都没有**（top-50 最低 count 是 5）；把这批全删掉再取 top-50，与删前**逐条相同**。
  2. **去重复正文**：value 里不再重复存 `text`（键就是文本），真档案 **46% 的字节是重复的**。
     读侧回落 `record.text ?? key`，`HotEntryRecord.text` 与 zod schema 的 `text` 改 optional。
     **不 bump 版本**：旧介质（带 text）与新介质（不带 text）在同一个 v1 域里双向兼容，由
     `hotness-persist-slim-smoke` 的两个方向钉住。
  3. **flush 写守卫**：`put` 只在「应当落盘」且介质里 `(count, pinned)` 不同值时才发；`delete`
     只在介质里确实存在该键时才发。判据用 `KvTable.get()` 的**同步**读（介质表在 domain open
     时已被 `loadAll()` 灌满，写入才走异步写链）⇒ 守卫比的是**内容**而不是「存在」，否则
     count 的增长永远不落盘。满表后每进一条淘汰一条，被淘汰的绝大多数是**从未落过盘**的
     count=1 条目 ⇒ 那些 delete 是纯白写，现在一笔都不发。
  实测（同形 2000 条：60 高频 + 144 条 count=2 + 1796 条 count=1）：介质 **2000 条 /
  153,220 B → 204 条 / 9,820 B**；一回合 16 条脏的写次数 **16 → 8**。真档案存量上
  写次数减半、flush 耗时约降 40%（存量 count=1 不自动清理，理由见下条）。
  判据：新闸 `scripts/hotness-persist-slim-smoke.ts`（真 storage 栈 + 写次数计数桩，7 组），
  三条变异实测变红（`PERSIST_MIN_COUNT=1` / 去掉 delete 守卫 / 守卫只比存在）。
  ⚠️ **用户可见的语义变化只有一条**：只说过一次的短语仍在**本进程**的热度管理里，重启后
  不再恢复。它排不进任何 top-K（面板推的是前 50 条），正文也仍在会话历史里、历史前缀补全
  照旧能补 ⇒ 对补全质量零影响；两份 README 的「已知限制」各补了一句。
  ⚠️ **存量不自动清理**：旧介质里已有的 1796 条 count=1 会一直留着直到被正常淘汰——一次性
  清掉它们是 1796 次整档重写（几十秒阻塞），比现状更糟。要清应当是「下一次 flush 顺带清一批」
  （有界、可断点），属于另一个单子。
- **归一化缓存到点不再整体清空（Gitea #152）**。`src/text-match.ts` 的 `NORMALIZE_CACHE_MAX`
  （4096）到点原本执行 `normalizeCache.clear()` ⇒ **整库失效**。客户端每一按键都把候选全量
  归一化一遍，于是候选一旦超过 4096，就是**每按键全表重算**：4100 条实测 **3.42 ms/按键**
  （不是平滑退化，是掉崖），10000 条 8.98 ms。
  改成**分批淘汰 + 低频轮换**：满时默认淘汰队尾（最新插入），每 16 次把一次淘汰改成队首。
  ⚠️ **不是「留较新一半」**——那条直觉方案在本调用方下实测**命中率 0.00%**：调用方按同一
  数组顺序回扫，缓存插入序 ≈ 扫描序，淘汰最旧一半删掉的正是下一轮最先扫到的那批（教科书式
  循环扫描抖动）。同场景矩阵实测：`clear()` 0% / 留较新一半 0% / 淘汰最新一半 49.95% /
  MRU 99.90%。纯 MRU 又有「新文本永远进不来」的退化（每轮换血 5% 时 0%），所以加了每 16 次
  的队首轮换（K=16 是演化场景 42% 与稳定大集合 15.8% 两头的折中）。
  实测每按键耗时（稳态、同序全扫）：**4100 条 4.002 → 0.095 ms（42x）**、10000 条（现实最坏，
  = 历史环 300 + 热表上限 10000）**8.773 → 6.311 ms（1.39x）**。3900 条那格 0.075 → 0.122 ms
  是**代价**（那格旧实现本来就 100% 命中，新策略只多付顺序表的维护费），已在注释里如实写出。
  判据：新闸 `scripts/normalize-cache-smoke.ts`（13 组），命中率下界写成**可推导的** `C/W × 0.9`
  （不是魔数），并断言「现实最坏工作集 ≤ 10300」这条由 `HISTORY_PUSH_CAP=300` 与
  `HOT_TABLE_MAX_ENTRIES_LIMIT=10000` 推导的上界。两种变异实测变红（改回 `clear()` ⇒ 命中率
  断言红；去掉淘汰 ⇒ 上界断言红）。
  ⚠️ 前提是「插入序 ≈ 扫描序」，调用方改成乱序/并行分片时 MRU 的前提就没了，须重新实测。

### English

- **Excluded project directories can be added to the current project in one click** (Gitea #227 follow-up). The input box also returns to two rows instead of being squeezed by the directory list.
- **The directory cap and its over-limit copy are now independent** (Gitea #227). The message no longer borrows the prompt-length wording, and the cap is configurable on its own.
- **Two hotness-table memory leaks fixed** (Gitea #152): the `lazy` heap grew without bound while the table was below its limit, and the stored table was wiped on restart. Non-fixed entries with `count<2` are now trimmed on flush; measured footprint per entry corrected from 230 B to 362 B.
- **The hotness-table cap is configurable** (`hotnessMaxEntries`, default 2000). Lowering it now converges instead of trimming one entry per insert.
- **Sessions with nobody present no longer call the model** (Gitea #227). New `llmExcludeCwd` skips them outright, saving a model round trip.
- **Failure reasons now distinguish "cannot connect" from "model error"** (Gitea #214). The note also says where to look, replacing the old "see console traces" that pointed nowhere.
- **Automatic completion cools down for 30s after repeated network failures** (Gitea #214 R4). The "generating" light goes out immediately instead of burning for the full 60s.
- **Nothing touches the service after unload** (Gitea #218). This closes an async tail that could take the whole `dsh web` process down.

## [0.12.0] - 2026-11-30

### 新增

- **提示词现在能在设置页改，改完立刻生效**（Gitea #182）。两条生成路径的 system 提示词此前
  只能改源码：`systemPrompt()` 与 `inlinePrompt()` 是硬编码函数，设置页也没有对应的配置项。
  新增 `suggestionPrompt` / `completionPrompt` 两个配置项。**留空 = 内置模板逐字不变**
  （`resolveSystemPrompt` 在留空时返回内置模板同一份引用，不是拷贝后相等），所以默认发布
  形态的生成结果与今天逐字节一致。占位符语义见 `docs/prompt-override.md`。

- **五个按键动作全部可改键**（Gitea #157）。之前只有 `acceptKey` 能改。新增 `localAcceptKey`
  （历史补全 / 停顿续写，默认 Tab）、`wordAcceptKey`（逐词采纳）、`dismissKey`（关闭幽灵，
  默认 Escape，允许留空 = 不绑定）。核心不是加字段，而是把散在三处的键位判断收成一张仲裁表
  （`keyspec.ts` 的 `ownerOfKey` / `KEY_ACTION_PRIORITY` / `bindingConflicts`），
  `bindingTableFor()` 成为「这条幽灵此刻哪个键做哪件事」的唯一判据。

- **幽灵提示可以就地「别再补这句」**（Gitea #188）。之前只能去设置页的热度管理里删那一行 ——
  那条路径要求你先知道幽灵从哪来（屏幕上那句几乎都来自会话历史环，不是热表），而且删完
  并不保证不再出现。现在新增忽略表与 `forgetKey`，就地关掉。三组对照实测：只删热表条目
  ⇒ 幽灵照旧出现；只过滤候选 ⇒ 界面安静但再打一次那句就以 ×1 复活；忽略表把两条都堵住。

- **续写上下文上限改成可配的 `completionContextChars`，默认 2000 = 逐字节不变**
  （Gitea #190）。这个上限原本是 `Math.min(config.maxTranscriptChars, 2000)` 里的裸魔数：
  没有注释、没有命名常量、两份 README 都没提。而它绑住的 `maxTranscriptChars` 正是设置页
  公开暴露的那一项，卡片写着「送进模型的对话记录最多 N 字」——**对续写不成立**（实测预算
  12000 / 50000 / 200000 三档，续写侧恒定只取约 3 条消息）。现在两道上界分开、优先级写进
  两份 README。

- **设置页的键位分区从表单改成快捷键表**（Gitea #193）。1280 视口实测：分区总高
  **853px → 431px**（−49%），键帽宽度 904px（里面装着 “Tab”）→ 96px 统一列宽，相邻键帽
  相距 159px → 对齐的列。行状态判据从 `.tsx` 挪进可测模块。

### 修复

- **历史补全的次级信号被稀释**（Gitea #189）。打分里的 `localFreq` / `hotFreq` 分母原本
  取自整个窗口与整张热表 —— 两者都含大量与本次选择无关的条目，于是这两个次级信号随
  窗口/热表规模漂移。改成分母取候选集内。

- **多行幽灵滚动时掉帧**（[GitHub #13](https://github.com/dsh-plugin-collection/dsh-suggest-ghost/issues/13)）。
  `onScroll` 每收到一个 scroll 事件就跑一遍 `alignAndVerify()`，而 `align()` 是「先写样式
  再回读」，等于**每帧强制一次同步布局**，多行灰字正是那块最贵的被布局元素。真
  composer 实测（滚轮连续滚动 2.2s）：修前带幽灵的帧间隔 p95 23.5ms、峰值 32.5ms，
  同页摘掉幽灵节点 p95 17.4ms。现在滚动不再每帧重排。

- **引用 chip / quote 上的幽灵会叠字**（[GitHub #11](https://github.com/dsh-plugin-collection/dsh-suggest-ghost/issues/11)）。
  锚点原本量「最后一个非空文本节点的末字符」，但 DSH 的引用是内联原子盒子
  （`contenteditable=false` 的 inline-flex，文字外套 `max-width + overflow:hidden`，
  chip 240px / quote min(80%,300px)），文本节点的排版宽度是**未截断**的。另外 Lexical
  把文字包在跨行 inline span 里，`getBoundingClientRect()` 返回的是**所有行框的并集**
  （top 落在第一行、right 取最宽那行），拿它当收尾必然画错。现在按「收尾那颗子节点」
  递归分类，锚点改为量**渲染收尾**。

### 其他

- 跨内核矩阵加了**设置面**（Gitea #187），并登记它此前从未覆盖设置写入这件事。
- 目录路由路径改用 `model-catalog` 导出的常量，消除第二份字面量（零行为变化）。
- 更正三处已被实测证伪的自述注释（零行为变化）。
- `docs/design` 修订 §5.1 那条已被推翻的判断，后续项登记进 §9。
- 记下「`test:smoke` 与 `test:e2e` 不能并发跑」，并如实写明机理未归因。

### 致谢

- **[@Kane-LI-0114](https://github.com/Kane-LI-0114)**：本版 #11（引用 chip / quote 收尾时锚点量取未截断文本）、#13（`onScroll` 每帧强制同步布局导致掉帧）由其提出，对应的修复与真 Chromium 探针亦由其提交；#9（0.11.2，长建议折行后未回内容左缘）同源，该版发布时未列署名，于此处补记。


## [0.12.0-beta.0] - 2026-11-27

### 新增

- **提示词现在能在设置页改，改完立刻生效**（Gitea #182）。两条生成路径的 system 提示词此前
  只能改源码：`systemPrompt()` 与 `inlinePrompt()` 是硬编码函数，设置页也没有对应的配置项。
  新增 `suggestionPrompt` / `completionPrompt` 两个配置项。**留空 = 内置模板逐字不变**
  （`resolveSystemPrompt` 在留空时返回内置模板同一份引用，不是拷贝后相等），所以默认发布
  形态的生成结果与今天逐字节一致。占位符语义见 `docs/prompt-override.md`。

- **五个按键动作全部可改键**（Gitea #157）。之前只有 `acceptKey` 能改。新增 `localAcceptKey`
  （历史补全 / 停顿续写，默认 Tab）、`wordAcceptKey`（逐词采纳）、`dismissKey`（关闭幽灵，
  默认 Escape，允许留空 = 不绑定）。核心不是加字段，而是把散在三处的键位判断收成一张仲裁表
  （`keyspec.ts` 的 `ownerOfKey` / `KEY_ACTION_PRIORITY` / `bindingConflicts`），
  `bindingTableFor()` 成为「这条幽灵此刻哪个键做哪件事」的唯一判据。

- **幽灵提示可以就地「别再补这句」**（Gitea #188）。之前只能去设置页的热度管理里删那一行 ——
  那条路径要求你先知道幽灵从哪来（屏幕上那句几乎都来自会话历史环，不是热表），而且删完
  并不保证不再出现。现在新增忽略表与 `forgetKey`，就地关掉。三组对照实测：只删热表条目
  ⇒ 幽灵照旧出现；只过滤候选 ⇒ 界面安静但再打一次那句就以 ×1 复活；忽略表把两条都堵住。

- **续写上下文上限改成可配的 `completionContextChars`，默认 2000 = 逐字节不变**
  （Gitea #190）。这个上限原本是 `Math.min(config.maxTranscriptChars, 2000)` 里的裸魔数：
  没有注释、没有命名常量、两份 README 都没提。而它绑住的 `maxTranscriptChars` 正是设置页
  公开暴露的那一项，卡片写着「送进模型的对话记录最多 N 字」——**对续写不成立**（实测预算
  12000 / 50000 / 200000 三档，续写侧恒定只取约 3 条消息）。现在两道上界分开、优先级写进
  两份 README。

- **设置页的键位分区从表单改成快捷键表**（Gitea #193）。1280 视口实测：分区总高
  **853px → 431px**（−49%），键帽宽度 904px（里面装着 “Tab”）→ 96px 统一列宽，相邻键帽
  相距 159px → 对齐的列。行状态判据从 `.tsx` 挪进可测模块。

### 修复

- **历史补全的次级信号被稀释**（Gitea #189）。打分里的 `localFreq` / `hotFreq` 分母原本
  取自整个窗口与整张热表 —— 两者都含大量与本次选择无关的条目，于是这两个次级信号随
  窗口/热表规模漂移。改成分母取候选集内。

- **多行幽灵滚动时掉帧**（[GitHub #13](https://github.com/dsh-plugin-collection/dsh-suggest-ghost/issues/13)）。
  `onScroll` 每收到一个 scroll 事件就跑一遍 `alignAndVerify()`，而 `align()` 是「先写样式
  再回读」，等于**每帧强制一次同步布局**，多行灰字正是那块最贵的被布局元素。真
  composer 实测（滚轮连续滚动 2.2s）：修前带幽灵的帧间隔 p95 23.5ms、峰值 32.5ms，
  同页摘掉幽灵节点 p95 17.4ms。现在滚动不再每帧重排。

- **引用 chip / quote 上的幽灵会叠字**（[GitHub #11](https://github.com/dsh-plugin-collection/dsh-suggest-ghost/issues/11)）。
  锚点原本量「最后一个非空文本节点的末字符」，但 DSH 的引用是内联原子盒子
  （`contenteditable=false` 的 inline-flex，文字外套 `max-width + overflow:hidden`，
  chip 240px / quote min(80%,300px)），文本节点的排版宽度是**未截断**的。另外 Lexical
  把文字包在跨行 inline span 里，`getBoundingClientRect()` 返回的是**所有行框的并集**
  （top 落在第一行、right 取最宽那行），拿它当收尾必然画错。现在按「收尾那颗子节点」
  递归分类，锚点改为量**渲染收尾**。

### 其他

- 跨内核矩阵加了**设置面**（Gitea #187），并登记它此前从未覆盖设置写入这件事。
- 目录路由路径改用 `model-catalog` 导出的常量，消除第二份字面量（零行为变化）。
- 更正三处已被实测证伪的自述注释（零行为变化）。
- `docs/design` 修订 §5.1 那条已被推翻的判断，后续项登记进 §9。
- 记下「`test:smoke` 与 `test:e2e` 不能并发跑」，并如实写明机理未归因。

### 致谢

- **[@Kane-LI-0114](https://github.com/Kane-LI-0114)**：本版 #11（引用 chip / quote 收尾时锚点量取未截断文本）、#13（`onScroll` 每帧强制同步布局导致掉帧）由其提出，对应的修复与真 Chromium 探针亦由其提交；#9（0.11.2，长建议折行后未回内容左缘）同源，该版发布时未列署名，于此处补记。

## [0.11.2] - 2026-11-23

### 修复

- **热度管理里「删除」点了没反应，再点一次更是彻底无效**（#179）。设置卡的「热门短语表」每一行
  都有「固定 / 删除」，但删完之后界面**一动不动**：`consumeOps` 把 op 交给
  `persistence.applyOps`（宿主内存与盘上的 `suggest_ghost_hotness.json` 都真的删了）、
  随后 `flush` 收工——**没有任何回推**。卡片只按 `_hot` 推送渲染（`settings-card.tsx` 的
  `HotnessSection` 读 `hotRaw`），于是它继续显示旧的那一份；用户再点同一行的删除，那已经是
  **no-op**（`HotnessTable.deleteEntry` 对表里没有的文本直接返回 false，`changed=0`），
  于是「第一次点了像没生效、第二次点确定没生效」。修法：`changed > 0` 时立刻
  `pushToClient(statePushOf(会话), { hotNow: true })` —— 带 `hotNow` 是因为用户刚按了按钮，
  这一次刷新不该再被 1s 合并窗口压住；`changed > 0` 这道闸门则保证**重复点击不写**（no-op 没有
  新信息，写一次只是白顶一格 revision）。
  **回推用的会话取自 `statePushOf` 真正被调过的那个**（新增 `lastActiveSession`），不是
  「最近产出建议的会话」：热表 op 不带会话 id，而历史环按会话物化，拿建议会话会在建议为空
  时**省略** `history`，于是同一份热表写出两个不同字节的载荷（带环 / 不带环），下一条 `complete`
  的回推又判成「内容变了」而多写一格（实测 add → delete → complete 三次操作写出 5 格、
  其中两格内容逐字相同）。启动期的遗留补消费传 `hotRefresh: false`：那一刻热表可能还没恢复，
  推出去的是不完整快照，修正留给既有的 `whenReady` 补推。
  判据钉在 `scripts/hot-yield-smoke.ts` 的 5 / 5b / 5c / 5d 四组：`add` 立刻回推且那一笔
  **只带 `_hot`**（建议格一字未动就不该写）、`delete` 回推的载荷里**不再有**被删的那条、
  **重复删除不写**、热表没再变时紧跟的 `complete` **不重写任何一格**。同组的断言 6 也换了口径：
  上界不能再拿「不同快照数」判（面板 add → delete 会把热表带回先前状态，A→B→A 是两次真实变化
  但只有两份不同快照），改成「每一次带 `_hot` 的写都与上一次的内容不同」，仍挡住「每键一次写」。
  `scripts/hot-throttle-smoke.ts`、`scripts/hot-yield-ratio.ts` 与
  `docs/real-session-harness.md` 里「面板 op 不产生推送」那句已按本条更正（它们当时是对的）。

- **长建议在输入框右侧折成窄栏：折行后的续行不再跟着「行尾那一列」走**
  （[GitHub #9](https://github.com/dsh-plugin-collection/dsh-suggest-ghost/issues/9)，PR
  [#10](https://github.com/dsh-plugin-collection/dsh-suggest-ghost/pull/10)）。
  输入框已有草稿时，历史补全的灰字第一行接在光标后是对的，但折行之后的每一行都从光标那一列起排，
  在右侧挤成窄栏；按 Tab 采纳后同一段文字却折回内容左缘。根因在 `GhostOverlay.align()` 的盒子口径：
  overlay 被摆在草稿行尾、宽度只取「行尾到行末」那一段，于是它自己折出来的每一行都从行尾那一列起排
  ——而编辑器会把续行折回**内容左缘**、用满整行。后果不只是难看：灰字比采纳后的正文**多占一行**
  （实测 3 行 → 2 行），行尾离右缘只剩 2px 时一段建议会被折成 32 行、每行 2px 宽。
  修法：盒子改成整行全宽（left = 内容原点、width = 内容宽），首行用 `text-indent` 顶到草稿行尾；
  盒子算术抽成纯函数 `src/client/overlay-geometry.ts`（`align()` 只喂测量值、写样式）；
  自检改量**第一个字**而不是盒子左缘，并接受「贴边整体折到下一行」这一合法落点；
  overlay 加 `::before{content:"\200b"}`，补上 CSS「一行至少放一个字符」缺的那个断点
  （用 generated content 而非往 `textContent` 塞字符：采纳闸读的「屏幕上那句话」不能多一个看不见的字符）。
  验证：新增 `scripts/overlay-geometry-smoke.ts`（纯函数 7 条，含反向守卫「行尾越靠右，盒子不得越窄」）
  进 `test:smoke`；新增 `scripts/ghost-wrap-probe.ts`（真产物 + 真 Chromium，与「同一段文字真的插进
  编辑器之后」逐行比对行首）进 `test:e2e`，找不到 Chrome 时报 NOT-COVERED 而不是 PASS。
  **先红后绿两次读数**：同一份探针 `--bundle` 指向修复前的 `lib/client.js` ⇒
  `2 通过, 3 失败`（A 场景第 2 行灰字 `left=601.64` / 采纳后 `left=14`；贴边场景 32 行、盒子宽 2）；
  指向修复后 ⇒ `5 通过, 0 失败`（盒子宽 898 = 内容宽 898，`text-indent` 541.56）。
  顺带修掉 `scripts/regen-pending-smoke.ts` 的一条假红：杀 Chrome 后立刻 `rmSync` 会撞 ENOTEMPTY，
  而它抛在 `finally` 里被记成「行为对照未能运行」——改成带重试的删除，判据一行没动。

## [0.11.1] - 2026-11-19

### 新增

- **生成中的两个独立指示**（Gitea #147）：框呼吸光（V4）与光标呼吸（C1）。生成期间过去完全静默，
  「未触发 / 在途未回 / 答了被丢弃 / 上界判死」四种情形在界面上**同形**。两个开关互不影响、
  可同时开启，四种组合 × 在途/不在途由 `scripts/pending-indicator-smoke.ts` 逐格断言。
  **默认值见下一条**（#151 之后两项都改为默认关）。
- **两个指示改为默认关，并标「实验性」**（照 dsh-later「高级语法」的同一口径：默认关 + 标题挂胶囊徽章，
  想用的人自己在设置里开）。理由不是「没做完」，而是观感与干扰程度要拿真实使用去观察——在途时长
  **随路由与网络条件大幅波动**（历史上测到 19~28 秒，2026-11-10 的干净样本约 4 秒；两组数字的条件见
  `docs/pending-indicator-measurement.md`）。设置卡文案明说是实验性功能、默认关闭；两个键
  （`boxGlowEnabled` / `caretGlowEnabled`）各自独立成条，四种组合 × 在途/不在途仍由
  `scripts/pending-indicator-smoke.ts` 逐格断言。上一条记的「V4 默认开 / C1 默认关」已被本条取代。
- **A 方案：客户端在途状态机（`src/client/pending-clock.ts`）**。起因是宿主推来的在途位**时序不可靠**：
  `_push` 走的「指纹判重 + 合并窗口 + settings 写盘」会跳过中间态，一次写入可能根本没落盘、
  或被紧随其后的状态覆盖。真实 GUI 采样 40 秒看到的形态是
  `+25s 亮 1s → +26s 灭 → +29s 亮 2s → +31s 灭 → +33s 出字`——那一次的在途是**十几秒量级**，
  指示只在终点前闪了 1~2 秒。（在途越短，这个缺陷越不可见；A 方案不依赖在途时长，所以两种情况都成立。）让一个 1.6 秒的呼吸动画去承受这种时序噪声，用户看到的就是闪烁，
  而不是「思考中」。所以判据搬回客户端：**我们自己在什么时候发了 `complete`，自己最清楚**，
  写完 `complete` 的那一刻点亮（`startPending`），不等任何网络往返；宿主推送降级为**佐证**——
  它说的 `false` 只在本地**没有**在途时才采信（`shouldFollowHostFalse`）；否则那是上一个请求的
  陈旧回声，采信早了等于「发出去立刻被自己按灭」。三条不变量：① **起点精确**——写 `complete` 即亮，
  不依赖往返；② **终点及时**——收到续写 / 在途被抢先 / 判死，一律立刻熄；③ **两端兜底**——
  最短可见 **1200ms**（`PENDING_MIN_VISIBLE_MS`，防闪一下就灭）与硬上限 **60s**
  （`PENDING_DEADLINE_MS`，防宿主挂住时灯跟着挂住）。收口优先级是「过期 > 换会话 > 草稿不相干 >
  最短时长 > 继续亮」：最短时长只推迟**本来就会收口**的情形，**绝不拦截真正的收口理由**
  （否则换会话后还留一盏属于旧会话的灯）。「草稿只是变长」不算收口——那是 #33 的「边打边等」，
  两边判据必须一致。判据由纯函数 `scripts/pending-clock-smoke.ts` 钉住（17 项，含「点亮必须挂在
  写出 `complete` 的同一处，熄灭挂在载荷应用处」这两条接线守卫）。

- **在途指示把 #36 拆两格的收益还了回去**（本 Unreleased 第一版的回归，合并后才发现）：
  两个**样式开关**（`caretGlow` / `boxGlow`）被放进了**建议格**指纹，于是任何一次推送只要
  「此刻开关值与上次指纹里那份不同」就把建议格判脏 ⇒ 一次纯热度变化也重写建议格，实测形态是
  `cells=both`（`payload-split-smoke` 的 ②/⑤ 两组变红）。现在它们**不进指纹**：它们是随载荷
  播报的配置值，不是内容变更信号。代价与 `error` 键同性质——改开关要等下一次真正的变化才播报。
  反向验证：把样式位塞回指纹，新断言变红；还原后变绿。
- **生成中指示的观感仍未收口：「灯亮但没字」的现象本身还在**（如实记边界，不当成已解决）。
  现在能确认的只有两件事：① 指示从「写完 `complete`」这一刻点亮（客户端本地状态机），亮到宿主回结果为止；
  ② 本环境实测的干净样本是 **0.5s 点亮 → 4.5s 出现幽灵 → 灯熄灭**（采集方法、原始读数与已知缺口见 `docs/pending-indicator-measurement.md`）。
  幽灵之外的那段在途期仍然是「亮着但什么都没有」。根治需要 **B 方案（失效即重排一次 complete）**，
  按拍板单独立项，**本轮未做**。另需注意：本轮排查一度推断「`complete` 没送达宿主」，
  该判断**已被抓包证伪**（`mutate` 返回 `result.ok:true`、`revision` 前进），不要据此再去查送达链路。
- **在途判定分两档：`payload-superseded` 与 `draft-mismatch`**（`alignCompletion` / `decideCompletionReuse`）。
  用户打完字停顿（发出 `complete`）→ 生成期间又**往回删字** → 宿主 4 秒后推回**旧草稿**的续写。
  这条序列**确定性可复现**（不是竞态）。丢弃旧载荷本身是对的——旧答案配新草稿就是标签错位；
  错的是把两种情形记成同一个理由，排查时方向是反的。现在拆开：`cur` 是 `payloadDraft` 的**真前缀**
  ⇒ `payload-superseded`（这一代作废）；改中间 / 换内容 / 首字符就不同 ⇒ `draft-mismatch`（草稿被改坏）。
  两者都**不显示**，只分理由；留痕行补 `draftIsOldPrefix` 布尔量（无正文），让两者第一次可区分。
  **刻意不销毁载荷**：续写载荷里没有 rev/seq/帧号 ⇒ 判不出代次；`pull` 会把 `completionCache`
  里那一份原样重推，而 `completionKey` 进载荷指纹 ⇒ 同一份内容不会再推。客户端销毁它 = 销毁一份
  宿主随时会再送的权威状态，且**不会自愈**。代价如实记：**「灯亮但没字」本身还在**，
  本档只把诊断方向掰正，根治仍要 B 方案（失效即重排 complete），**尚未做**。

- **幽灵文本出现时，输入框下方浮一行「当前键位」提示**（Gitea #157）。
  此前快捷键说明只写在设置页的字段描述里（`acceptKey` / `regenKey` / `wordAccept` 三处），
  **用户不点进设置就看不到**；而这三项都是可配置的，改过键的用户尤其容易忘了自己改成了什么。
  现在幽灵真的画在屏幕上时（判据复用 `overlay.isPainted`，与绘制闸同源），于编辑器正下方浮一行小字：
  `Tab 采纳 · → 逐词 · Esc 关闭`（`llm` 形态多一段 `Alt+G 换一条`）。
  文案**由当前生效的设置动态拼出**：把 `acceptKey` 改成 `F2`，下一次显示就是 `F2 采纳`；语言跟随宿主界面语言。
  **不是**把说明从设置页搬走——两处都在，设置页仍是完整说明。
  三条形态判据各有对应行为差异：`→` 只在 `history` / `inline` 形态出现（`llm` 形态下裸 `→` 走原生光标移动，
  写上去就是错的说明），且要求 `wordAccept` 开启；「换一条」只在 `llm` 形态且 `regenEnabled` 开启时出现。
  实现选型：**独立节点**挂在 overlay 同一个父（`.grow`），不塞进 overlay——overlay 写死 `pointer-events:none`、
  `align()` 又把宽度收窄成「行尾到行末」，且 `llm` 形态没有行尾锚点，三条任一条都让「挂在 overlay 里」不可行。
  自愈复用 #156 那套判据（`isConnected` 而非引用比对）。新增开关 `showKeyHint`（默认**开**，关掉回到只看设置页）。
  覆盖面如实记：**节点行为只在纯 Node 侧测了文案拼装**（`scripts/key-hint-smoke.ts`，12 条，含两条变异自证：
  去掉「llm 形态不出 →」判据 ⇒ 2 条红；把 `acceptKey` 硬编码成 `Tab` ⇒ 3 条红）；真宿主里的几何位置
  （「输入框下方」这一条）**尚未做 GUI 取证**，记为遗留项。

### 修复

- **overlay 节点被摘走后不会自愈，且指示钩子挂在「只在需要显示时才存在」的节点上**（#152）。
  `GhostOverlay.attach()` 过去用 **composer 引用**做短路（`if (this.composer === composer) return;`），
  于是只要节点被摘走（宿主重建 `.grow` 的子节点、HMR、别的插件动了那棵子树）而 composer 引用未变，
  `appendChild` 就永不执行，**节点再也回不来**——实测摘掉后连续真实键盘输入，`exists` 恒为 false。
  同时 `syncPendingStyle()` 写的是 `this.el.dataset`，而 `el` 只在 `attach()` 里挂载，
  游离节点上的写入**零可观测**（`body:has()` 规则永不命中）⇒ 冷启动期间即使开了指示开关也不会亮。
  修法：① `attach()` 的短路加上 `this.el.isConnected`；② 新增 `ensureMounted()` 并在 `render()`
  帧首调用，把「挂载」与「显示」解耦——节点常驻但 `display:none`、`data-shown` 保持 `0`，
  让位规则要求的两条都不满足，**不会误伤 placeholder**（真 GUI 实测：`overlayDisplay:none`、
  `placeholderDisplay:block`）；③ `syncPendingStyle()` 写入前自己调 `ensureMounted()`
  （自愈写在唯一写入方，而不是把责任丢给每个调用方）。
  边界如实记：**摘节点是人为构造的复现**，宿主在什么真实操作下会「保 composer 引用但换掉 `.grow` 内容」
  未定位；修的是「一旦发生就永不自愈」这个性质，不是修某个已知触发路径。
- **`regen-pending-smoke` 从源码正则升级成真跑 DOM**（同 #152）。它原先只做 `assert.match(bundle, …)`
  （`:81-83`），从不运行 DOM ⇒ 「指示钩子挂在哪」这一维度**从未被覆盖**，正是 CONTRIBUTING 警告的
  「形状断言不配行为对照」。另把 `ghost-geom-smoke` 里一条绑定变量名的断言（`isComposerElement(composer)`）
  改成不绑定变量名——#152 的重构把 `composer` 改名成 `composerNow`，旧正则红了一条**功能仍在**的断言。

- **engines.dsh 与 peerDependencies 匹配 0.2.2-rc.1（Gitea #149）**：内核 0.2.2-rc.1 于 2026-11-04 发布并转正 `latest`，
  代码已按 #121 完成 0.2.2 契约适配（0.9.0），但声明面把新内核整个挡在门外——`engines.dsh` 旧范围 `>=0.2.0-rc.2 <0.3.0-0`
  在 node-semver 默认规则下匹配不到 `0.2.2-rc.1`（tuple `[0,2,2]` 上没有预发布限定符），导致插件被硬 skip。
  修复：`engines.dsh` 改为 `>=0.1.2-rc.1 <0.2.0-0 || >=0.2.0-rc.2 <0.2.2-0 || >=0.2.2-alpha.2 <0.2.3-0`，
  `peerDependencies` 各 dsh-* 包补 `^0.2.2-alpha.2`。

- **宿主界面语言已不止中英，本插件把非中英文案的方向从「折成中文」改为「落英文」**（Gitea #163）。
  宿主 `@deepseek-ai/dsh-client-locale` 0.2.x 的 `lib/client.js:1806` 用 `addLanguage` 在 `zh`/`en` 之外
  **又注册了 6 门**（ja/es/fr/de/ru/pt），且每一门写的都是 `fallback: "en"`；内核的 `assertFallbackChain`
  还强制「任何一门的完整回退链必须抵达英文」，抵达不了就拒绝注册。也就是说宿主对非中文用户已经明确
  决定落到英文。本插件只有中英两套文案，旧实现（`active === 'en' ? … : 'zh'`）却把这 6 门**全部折成中文**
  ——日文、俄文用户打开设置看到的是一张中文卡片，等于把宿主已经做对的事改错了。
  修法是把判据收成一份纯函数 `resolveGhostLang`（新增 `src/client/ghost-lang.ts`），三种输入三种语义：
  `undefined`（locale 服务缺席 = 旧宿主组合，那批宿主本身没有多语言界面）→ 中文，保持 README 既有承诺；
  `zh*` → 中文；其余一切（含 `en-US` 这类带区域子标签的读法与未收录 id）→ 英文。
  原先这条判断散在三处（设置卡片 `useGhostT` / 设置页导航条目名 `sectionLabel` / 幽灵键位提示 `activeLang`），
  三处各抄一遍 ⇒ 修一处漏两处，现在三处同源。
  **没有补 6 门翻译**（那是 `dsh-later` 的解法：8 门字典齐备）；在只有两套文案时，落英文是唯一正确选项。
  新增 `scripts/ghost-lang-smoke.ts`（6 条）：四档回退各一条，外加两条结构闸——
  判据不许被抄回任何 `src/client/**` 文件（**已做变异自证**：在 `key-hint-bar.tsx` 注入
  `active === 'en' ? 'en' : 'zh'` ⇒ 该条当场红，还原即绿），以及调用次数 ≥3 的反向守卫
  （防「为消灭重复而把三处合并成写死不读语言」这种前一条照样绿的改法）。
  结构闸扫的是**剥掉注释之后的代码**：第一版没剥注释，把 `useGhostT.ts` 里一句「别再抄这段判据」的
  说明文字判成了违规——骗人的结构闸比没有闸更贵，因为下一个人会去改注释而不是改代码。

- **`auto` 语言判定不再把日文判成简体中文**（Gitea #163，与上一条同源：宿主注册了 `ja` 之后这条才成为用户可见缺陷）。
  `countScripts` 原本把假名与汉字合进同一个 `cjk` 桶，于是日文（汉字 + 假名混排）必然命中「CJK 证据占优 ⇒ `简体中文`」
  那一支，`日本語` 在 `auto` 下**永远选不出来**——而 `LANGUAGE_NAMES` 一直有 `ja: '日本語'` 这一项，等于死代码。
  修法是把假名（`\u3040-\u30ff`）拆成独立的 `kana` 桶，判据依据的是**文字系统的排他性**：
  假名在**中文明文里一个字符都不会出现**，所以足量假名是「这不是中文」的结构性证据，而不是「中文侧分数不够高」；
  反过来汉字是中日共用的，单看汉字分永远区分不出两者。日文分支因此排在汉字分支**之前**、且排在
  `uiLocaleWeight` 界面先验加成**之前**（先验加成多少都不该把真人假名证据压回中文），也不带英文覆盖支
  ——那一支的语义是「真人证据推翻界面先验」，而日文结论本身就不是先验推出来的，无先验可推翻。
  `kanaScore >= cjkScore * 0.25` 这个下限是防反向误伤的：长中文提示词里粘一句日文报错摘录（真实形态占比通常 <10%）
  仍然判中文。新增 5 组用例（`scripts/suggestion-language-smoke.ts` 第 24-28 组，共 28 组全绿）：
  汉字混排日文、纯片假名句、中文主导 + 日文摘录、zh 先验提到 500 也不翻盘，
  以及第 28 组**如实记录上界**——全汉字零假名的日文句（`会議資料確認作業本日中`）仍落简体中文，
  这不是待修 bug 而是判据的已知边界：假名是唯一的中日排他证据，要精确日文请显式设 `languageMode: 'ja'`。
  零证据早退（`uiPriorLanguage`）与西里尔/拉丁分支的行为一字未改，原有 23 组用例全部原样通过。


- **推理模型下建议整类静默失败：撞顶即逐跳放大预算直到 4096，失败不再静默**（Gitea #165）。
  推理模型会把默认 512 的输出预算花在思考上，终止帧 `max-tokens` 过去走常规重试链，
  同一份预算白烧三趟，而界面上什么都没发生（用户视角「装了、也启用了，就是没反应」）。
  现在撞顶会在同一回合内把预算 ×2 连续放大并立刻重发——不退避、不占常规重试预算，
  到 4096 上限或放大不再增长才报错。
  **为什么不是「只放大一次」**：实测（盒子上 `deepseek-v4.1-flash` + `reasoningEffort: high`，
  直连 provider 只改 `max_tokens`）512/1024/2048 全部 `choices: []`（推理吃光预算时连一个 choice
  都拼不出来），**只有 4096 能出结果**；旧实现「只放大一次」到 1024 就停，救不回来。
  终止性由**结构**给出而非次数常数：预算整数 + 每次至少 +1 + ceiling 封顶 ⇒ 从 512 起恰好 3 跳。
  代价是最坏情况多烧 1024+2048 两趟推理请求。建议与停顿续写两条路径都已覆盖。
  判据只认稳定 code（`SUGGEST_GHOST_MAX_TOKENS`），不认报文文本。
- **模型目录的档位列表不再恒为空**（Gitea #175）：`?efforts=<provider>|<model>` 的接线过去调的是
  `resolveModel`（**LlmAdapter 基类**上的方法），而 `ctx.llm` 是**服务**对象、只有 `resolveModelInfo`。
  可选链短路 + `?? null` ⇒ 恒返回 `[]`，**且全链路一声 warn 都没有**（安全口径只对"源抛错"留痕，
  静默 undefined 不算抛错）；表现是 GUI 档位选择器正常（宿主自己读 adapter）而插件目录把六个模型的
  档位全报成空。改用 `resolveModelInfo` 并保留 `resolveModel` 作回落（排在真名之后）。
  补了接线级回归闸：此前 4a–4d 全绿却**完全看不到方法名**（它们直接喂 `sources.efforts`，绕过了接线）。
- **失败诊断不再在类型层被丢弃**（Gitea #165）：客户端补上对宿主**既有** `_push.error` 键的读取
  （此前类型里没声明、也没有任何地方消费），失败时打一条 `suggestion-failed` 留痕并在输入框上方给
  一次弱化提示（不弹窗、不抢焦点、下一次成功推送自动收回）。**建议成功路径的留痕逐字未变。**
  如实记：该指示在真实 GUI 里的可见性记为 **NOT-COVERED**（缺前置：`conversation.input.overlay` slot
  能挂上插件组件 —— main 上既有的键位提示 slot 同样为空），组件逻辑本身已由离线驱动逐桶验证。
- **Tab 按键所有权：不再抢占别人的候选，采纳前先确认「屏幕上那句」就是要写的那句**（Gitea #166）。
  keydown 从 window 捕获改到冒泡，并在别人已 `preventDefault()` 时让路。
- **采纳快捷键的文案现在如实描述它的作用范围**（Gitea #167）：该设置项一直**只对 LLM 下一条建议生效**，
  历史前缀补全与停顿续写固定用 `Tab`。**不是渲染 bug** —— 键位提示行一直显示的就是真实生效的键，
  撞到的是「设置项语义与其作用范围不一致」。因此**用户可观察行为在改动前后逐字相同**，唯一变化是文案更诚实。
- **非 llm 形态下按「换一条」键不再吞键**（Gitea #168）。

### 行为变更（需进发布说明）

- ⚠️ **「Tab 永远采纳」→「没有别人认领 Tab 时才采纳」**（Gitea #166）。
  其它插件/宿主对 Tab 或 `→` 调过 `preventDefault()` 时，本插件不再采纳、不写草稿、也不代它吞键。
  这是辅助输入功能应有的位置（不喧宾夺主），但对老用户是可感知的行为变化。
  回退手段是 `git revert`（**刻意不提供设置开关**）：宿主若在冒泡里 `stopPropagation()`，采纳会彻底失效
  —— 这个面由开关消除不了，开关只把决定推给没信息做决定的用户。
  如实记：与 `@michengai/dsh-codex-ui` 同装的现场复现记为 **NOT-COVERED**（该插件本机未安装）。
- ⚠️ **非 llm 形态下 Alt+G（换一条）现在会落到浏览器/宿主原生行为**（Gitea #168），不再被静默吞掉。
  原生动作面在 headless 下记为 **NOT-COVERED**（受信任按键投递不稳），需上线前在真 GUI 确认一次。

### 文档与读数更正

- **`CHANGELOG.md` 自愈判据的出处 `#152` → `#156`**（Gitea #166 顺带查出）。
  `#152` 是「包与数据面减重总账」，不含自愈；真正的出处是 `#156`（`fix(overlay): 节点被摘走后自愈…`）。
  错引链条：commit `5a8715a` message 写成（#152）→ 本文件照抄。**commit 历史不改写。**
- `tsconfig.client.json` 的条数自述「7」已过期，实测 **11**（#165 新增 `failure-note.tsx` 使 TS6142 由 ×2 变 ×3），
  按该文件自己的口径更新数字；两个哨兵（TS2341 / TS18047）仍在，未被掩盖。

### 修复（上一条的验证过程中查出的既有漏网）

- **设置卡片里 7 处硬编码中文文案收进字典**（Gitea #163）。
  回退方向改成落英文之后，在日文宿主里实拍卡片，看到 `Suggestion reasoning effort` 的选中项仍然是
  `（不传，沿用模型默认）` —— 英文卡片里夹一个中文选项。顺着查出来同一族共 7 处，全部是
  **写在渲染路径里、从来没走 `t` 字典**的字符串：目录型下拉框的三个占位项
  （`（跟随部署默认）` / `（不传，沿用模型默认）` / `（先选 provider）`）、档位目录的两个行内标记
  （`（默认）` / `（不在当前目录里）`）、以及档位不可用时的两条诊断说明（含 `｜目录 …` 尾巴）。
  **这不是回退修正造出来的**：英文界面下它们本来就漏，只是宿主注册了 `ja` 等六门、回退方向一改，
  破洞从「英文卡片里 7 个中文词」变成「日文宿主 + 英文卡片 + 中文选项」才在实拍里被撞见。
  修法：8 个键进 `zhStrings`/`enStrings`（en 侧由映射类型锁键集 ⇒ 漏译直接编译不过）。
  新增 `scripts/copy-source-check.ts` + `settings-copy-smoke.ts` 两条 check 防回归，扫的是
  **整个 `src/client/**`** 而不只设置卡片。判据不是「grep 一下有没有中文」——那样第一版报 11 处假阳性
  （行尾/块/JSX 注释、双语值的 `+ '…'` 续行），第二版又把 `history.ts` 正则字符类里的 `^\d+月` 当文案。
  三步收窄：① 剥注释并掩掉源字典与 `{ zh, en }` 双语字面量（花括号配平，掩码保留换行 ⇒ 行号不漂）；
  ② 只认**字符串字面量**里的 CJK（模板 `${}` 内递归），正则与注释不算；
  ③ 非界面文本按**带理由的放行表**放行（`key-hint-text.ts` 的 lang 分支 = 双语的第 ③ 种写法、
  `stream-ghost.ts` 的工具参数 description 读者是模型、`index.ts` 的目录诊断与 console 读数）。
  第二条 check 反向钉这张表：**条目一旦不再命中任何行就红**（文案双语化了、或文件改名了），
  否则放行表会烂成「预先给未来的中文文案开的后门」。
  两条都做了变异自证：往 `key-hint-bar.tsx` 注入 `const leak = '这段是硬编码中文文案'` ⇒ 第一条红；
  删掉一处已收编的中文 ⇒ 第二条红。

## [0.9.0] - 2026-11-06

### 修复

- **LLM 形态不再能在非空草稿上出现（Gitea #129，PR #134）**。`computeGhostContent` 的 LLM 支过去
  **没有**「草稿为空」的判据，它的成立全靠上游两支的 `return null`（分支顺序：续写 → 历史 → LLM）。
  而历史支的进入条件是 `settings.historyEnabled && draft.trim() !== ''` ⇒ 用户关掉「启用历史补全」
  （默认开）之后，非空草稿会直接掉进 LLM 支：该形态的 `anchorText` 是空串（锚在编辑器内容原点，
  `verify()` 的 llm 支也只校原点），于是**灰字压在用户已输入的文字上**；而采纳是 `buildFullAccept`
  的 `return content.text`，即**整段覆盖草稿** ⇒ 用户打了一半的话被一条本来不该出现的建议换掉。
  草稿 CAS 救不了这一条（计算与写入之间草稿没变，判据完全通过；这不是竞态，是形态可达性）。
  现在守卫加在**该支自己头上**（`decideLlmForm`，不看 `historyEnabled`），「空 / 非空」收敛成
  `hasUserDraft` 一份拼写、三支共用；命令前缀草稿（`/later +3m `）判为**非空**，依据是历史支今天的
  实际行为就是「命令前缀段不算可匹配文本、`stripCommandPrefix` 剥完为空即整支终止」，而不是新语义。
  判据与行为由新冒烟 `scripts/llm-form-guard-smoke.ts` 钉住（14 条判据 + 4 档行为，跑真 `lib/client.js`
  配最小 DOM/宿主替身）；三条变异各自打红，其中「把守卫搬到历史支之前」会让**对照场景当场坏掉**
  （历史补全再也不出东西）⇒ 「守卫必须在这支头上」是行为约束，不是风格。
  副作用如实记：关掉历史补全 + 草稿非空的用户从此看不到任何建议，这是正确行为（那条建议本来会
  覆盖他们的输入）。真 GUI 那一档**保持 NOT-COVERED**（沙箱拿不到一条真实建议，见 #136/#139），
  没有用形状闸冒充行为验证。
- **零证据会话里语言判定不再自带 `English`（Gitea #125，PR #133）**。`suggestionLanguage` 的两处
  「无任何证据」早退（无用户消息、以及去噪后全空且无助手回合可回退）过去直接 `return 'English'`，
  而 UI 语言先验的加成发生在它们**之后** ⇒ 先验在零证据分支上是死代码。新会话必然走这条：
  `buildTranscript` 在 `lastTurn === 0` 时返回 `undefined`，续写调用侧传的是 `?? []` ⇒
  **中文界面的新会话里，停顿续写恒出英文**。现在两处早退交给与 `hasUiPrior` 同源的
  `uiPriorLanguage`（先验命中即返回该语言），并在注释里钉住一条误读出口：`uiLocaleWeight`
  表达的是「**有**证据时先验值多少」，零证据没有可比较的对象，**把它调成 0 拉不回 English**。
  代价如实记：界面语言与输入语言不一致的用户（中文界面、习惯写英文提示词）在新会话首轮会收到中文
  续写，第二轮起有真人证据即可被推翻；显式出路是设 `languageMode`。
  `scripts/suggestion-language-smoke.ts` 17 → 23 组，「改前那条必须红」由把早退突变回
  `return 'English'` 复现（`'English' !== '简体中文'` 当场报原因）。

### 新增

- **`scripts/commit-msg-gate.ts`（Gitea #128）**：拦 `closes/fixes/resolves/fix/closed` + `#N` 这类
  **关键字引用**，接进 `check:loop` 第三项。起因是跨仓编号撞车的实测事故：`e1fd49e` 的
  `(closes #3)` 指的是 Gitea #3（长会话上下文摘要），而该 commit 经镜像进入 `github/main` 后，
  GitHub 按自己的编号序列把同号的一条**用户功能建议**关成了 completed。闸支持 `--message` /
  `--range`（范围判据，非「只查末条」）/ `--self-test`，退出码 `0/1/2` 把「违规」与「闸坏了」分开；
  四条注入断言 + 三个突变（判据永不命中、命中也 `return 0`、只查末条）各自可证伪。
  历史条目**一条未改写**：全量扫 `425c2ce..HEAD`（392 条）命中 6 条 commit，其中一条是
  merge commit ⇒ 关键字还有一个「PR 标题」入口，本仓此前没人知道。
- **`scripts/scaffold-opener-hitrate.ts`（Gitea #124 的 P0 离线量度）**：判「拿别的会话的第一句
  当空草稿起稿候选」这条零 token 路 **FAIL**，本机全量 2403 会话 / 8752 条真人消息：
  top-1 前缀命中 **4.0%**、top-10 11.3%、**opener 新颖率上界 14.6%**（数据上限，与候选排序/宽度无关）、
  跨项目污染 52.0%、环截断偏差 0%。**故意不接 `test:smoke`**（读真实用户日志、非确定性、分钟级耗时；
  与 `hot-window-staleness.ts` 同族处置）。全程只读、只打聚合数与长度分位数，不含任何会话正文。
  阈值（top-1 ≥ 20%、top-10 ≥ 50%）先写进头注释再看数，防事后挑数；并如实声明本仓**没有采纳率遥测**，
  20% 是提案线不是实证。
- **三份核实文档**：`docs/rewrite-p0-findings.md`（#126 的 P0 三条核实：无幽灵按键通道的真实改造面、
  宿主 composer 槽位面逐代次、候选键真 GUI 实测矩阵）；`docs/scaffold-input-face.md`（#124 的 P1 准入
  核查：插件可达面只有 `session.header.cwd?: string`，七代次可达链逐字同构 ⇒ 判 CONDITIONAL 放行，
  并给出「宿主侧分桶、模型不见路径」的最小暴露形态）。

### 文档与读数更正

- `docs/gitea-workflow.md` §2 落三条工单引用纪律（裸 `#N`；要表达「已完成」写 `Gitea #N` 明文 +
  在 issue 里留带 commit 短链的评论，**评论是关联的权威点，commit 不是**；引用外部仓写全 URL），
  §4 勘误一条（历史上让人在主仓内建 `wt/`，而 `.gitignore` 没有该条目 ⇒ 未跟踪目录留在 live 副本里，
  正好叠在「不许 `git add -A`」那条已知风险上），§6 补**第三种**「某串没出现」的失效方式：
  **遍历方式本身能让整棵目录树隐形**（`grep -r` 不跟随符号链接，而 `~/dsh-versions/<代>` 里
  `@deepseek-ai/*` 软链与真目录混排；0.1.5-rc.3 上同一字符串 `grep -rl` 得 0、`grep -Rl` 得 4，
  lead 由此差点登记「那一代宿主没有这个槽」）。同族一条读法坑：分支落后 main 时
  `git diff origin/main..HEAD` 会把别人已合入的文件列成本分支差异（实测某条只动 4 个文件的分支显示 9 个）
  ⇒ 判改动面一律用 `git diff <base>..HEAD`。
- `tsconfig.client.json` 头注释的条数自述过期（写 8、实测 7），按该注释自己定的规矩处理
  （数字对不上先跑命令，是注释过期不是判据变了）。**归因也一并改对**：TS7016 是随 `@types/react`
  进 devDeps 自然消失的（#85 那条排产决定的后果），而 **TS6142 与装没装它无关**，是这份诊断配置
  刻意没开 `--jsx`（开了会照出 30 条真实问题，#87）。

### 已知未修（本轮判出、故意留给后续工单）

- **辅助调用失败对用户完全不可见（Gitea #139）**：停顿续写那条路径**连交付出口都没有**
  （`decideCompletionSettle` 的失败支 trace 后直接 return，deps 只有 `trace`/`deliver` 两个出口）；
  下一条建议那条路径**写了 `error` 而客户端不读**（`PushedPayload` 里根本没有这个键）。
  并且 `_push` 是省略式拼装 ⇒ **`error` 键会被下一次无关推送抹掉，不能当「最近一次失败」的状态源**。
- **live 的 ghost 路由 12 次调用 12 次被服务端 HTTP 400 拒、零成功（Gitea #136）**：配置面写死了
  一条不可用的 provider/model；同 boot 另有 2 次是连接超时。建议路径是否存在「一次都没被尝试」的
  独立问题尚未判死（默认阈值 warn 会把 `suggestion generated/dropped` 静音，"日志里没有"不构成证据）。
- **语言判定的入参与结论零留痕（Gitea #137）**：`uiLocale` 的「从未捎带 / 上次值残留 / 本次未到」
  三种形态在现有留痕下同形 ⇒ GUI 不是语言判定的合法代理。

## [0.8.1] - 2026-11-02
### 清理（合并 #121 之后的一轮，纯文档与注释，功能字节未变）

- **README 那条 peer 例子是过期的**：正文写的是 `^0.1.1-rc.2 || …`，而 `package.json` 里 6 个
  `@deepseek-ai/dsh-*` peer 今天实际是 `^0.1.2-rc.1 || ^0.1.5-rc.1 || ^0.1.7-rc.2 || ^0.2.0-rc.2`。
  改成真串，并把**两套口径**分开写清（逐条实测，非推断）：安装面（npm 解 peer，无 `includePrerelease`）
  下 `^0.1.2-rc.1` 对 `0.1.5-rc.1`、`*` 对 `0.1.2-rc.1` 全是 false；准入面（内核带 `includePrerelease: true`）
  下 `^0.1.2-rc.1` **覆盖 0.1.x 全部**、`^0.2.0-rc.2` **覆盖 `>=0.2.0-rc.2 <0.3.0-0` 全部**。
  ⇒ "每发布一根新 rc 就补一个枚举项"由此降级为**只对安装面成立**；原来那句"正式做法仍是补枚举项"
  在准入面是错的，正解是代次表登记 + 重跑。中英两份同步改。
- **FINDINGS 三处过期读数**：顶部被测版本 `0.7.0` → `0.8.0`（并注明 §8–§19 是 0.7.0 的段）；
  "当前支持 6 代"里 `0.1.5-rc.1` → `0.1.5-rc.**3**`（rc.1 那棵树 2026-10-26 已不存在，§9 记着）；
  §1 那句"7 个代次里只有 1 个读 `engines.dsh` / 6/7 上不可执行"补今天的分布
  （**读 engines.dsh 2 个 / 仅 peer 3 个 / 根本没有闸 2 个**，逐代与 `gate-matrix` 一致）。
  顺手修一处我自己造成的**排版破损**：§1 的更正块引原来插在句子中间，把"在 0.1.1/0.1.2/0.1.5 上
  连 evaluator 都没有"截断了 —— 现在段落完整、更正另起块引。
- **`generations.ts`**：`bootModel` 文档里 `- app-boot：` 那条**重复了两遍**（逐字相同），删一条；
  `app-boot-mismatched` 加注"表里当前没有条目用它"（rc.1 那棵混版树已被重装成自洽 rc.3），
  免得后来人照着找一个不存在的形状。
- **注释里不再写死代次条数**：`src/index.ts` 的"回归：verify:kernels（七个代次…）"与
  `verify-across-kernels.ts` 用法行的"全部 7 代"都改成指向代次表本身（条目数会变，注释不该跟着漂）。
- 仓库卫生：删掉已合并的 `fix/issue-121-projection-register-await`（origin + 本地）；
  清 `scripts/cross-kernel/.work/`（type-surface 的逐代 overlay，**334 MB**，忽略目录但占盘）；
  删空的 `wt/`。**`github` 镜像上 `fix/issue-25-reportwrite-crash` 与 `perf/p1b-cache-key` 两条
  早已并入 main 的分支没动** —— 按本仓规矩不碰镜像，要清请明说。
- **功能字节未变**（可复核）：`git diff` 里 `src/index.ts` 与 `lib/index.js` 的增删行
  **全部是注释行**（剥掉 `//` 与 `*` 开头的行后 diff 为空）⇒ 上一轮的 `verify:kernels` 7/7 GREEN
  仍然是本轮的验收证据，不必重跑。
### 变更

- **内核 0.2.2 线适配（#121）：投影注册改成 `await`，并把这个契约用运行时断言钉住**
  - 事实来源是发布产物逐行核对（`@deepseek-ai/dsh-session-projection`）：`0.2.1-rc.5` 及更早
    `register(def): () => void`；`0.2.2-alpha.2` 起 `register(def): Promise<ProjectionHandle<S>>`，
    文档新写「Callers must await registration before publishing consumers; registration may perform
    asynchronous work.」，而实现返回的是**一个可调用 thenable**（函数体 = 老 disposer，
    `then/catch/finally` 转发到 `ready`，`lib/index.js:80-105`）——**不是**纯粹的 promise
  - 改法（`src/index.ts` 投影注册处，仓库内**只此一处**，`grep -rn sessionProjections src/` 可核）：
    `ctx.inject(['sessionProjections'], async (c) => { await registry.register({…}) })`，
    结构强转的返回类型改成 `(() => void) | Promise<unknown>`。**不按代次分叉**：
    `await` 一个函数会原样拿到它、不产生调用（新断言 4 实测 `typeof(awaited)=function`、disposer 调用次数 0）
  - 新增 `npm run verify:register-shape`（`scripts/cross-kernel/projection-register-shape.ts`）：直接实例化**被测树里那份真 `SessionProjectionRegistry`**，量"返回值是不是可调用 thenable / `await` **之前** `registrations.has(key)` 是不是已经为真 / `await` 给回的是不是 handle / 注册生命周期是不是内核自己挂 `ctx.effect`"。四代实测（alpha.2 退出 0，0.2.1-rc.2 / 0.2.0-rc.2 / 0.1.7-rc.2 各退出 2=不拿 alpha 预期量它）：**四代都是同步可见** ⇒ issue 那句"会短暂读到 undefined"在任何一代都不是既有行为
  - 两条"顺手会写错"的路现在有反证（新增 `scripts/projection-register-contract-smoke.ts`，
    跑的是**本仓那份 cordis 的真 fiber 生命周期**，不是 mock；`test:smoke` 链 **50 → 51**）：
    ① 把 `await` 的结果 `return` 出去 ⇒ cordis `safeCollect` 对"非函数且非 nullish 的对象"抛
    `Invalid effect`、fiber 转 error 态（**插件直接掉线**，断言 3）⇒ 统一 return 空；
    ② 不 await ⇒ 注册拒绝只以"未处理拒绝"出现、fiber 仍是就绪态（**问题被藏住**，断言 5a/5b）
  - **下修 issue 第 1 条的影响评估**（别照抄那句"客户端会短暂读到 undefined"）：alpha.2 的单元在进入
    `await` **之前**就同步进了 `registrations`（`ctx.effect(...)` 体在 `lib/index.js:127-151`，
    之后才有 `await Promise.resolve()` ⇒ `:152`），所以 map 层面的缺口只有**一个 microtask**；
    `await` 真正买到的是**拒绝可见性**与 fiber 就绪时序。新断言 2 用 60ms 只是为了把缺口放大到可观测
  - **`wire.summary: false` 不采纳**（issue 第 3 条）：客户端历史前缀补全要从这份摘要里读到 `hot`，
    排除出摘要就是砍掉热路径的数据源。要改必须先量过一次会话列表 payload 体积，而不是照搬"视图很小"的猜测
  - **`peerDependencies` / `engines.dsh` 都不改**（issue 第 4 条按实测改写，见 FINDINGS §20.4）：
    内核准入按 `includePrerelease: true`（`dsh-app-boot/lib/index.js` 的 `satisfies()`），
    `^0.2.0-rc.2` **已覆盖** 0.2.2-alpha.2 —— 用 0.2.1-rc.4 树里那份真的
    `evaluatePluginCompatibility` 跑本仓 manifest，0.2.1-rc.5 / 0.2.2-alpha.1 / 0.2.2-alpha.2 **全判 MET**；
    不匹配的只是 **npm 安装面**（`includePrerelease: false`），而 `0.2.2` **正式版**在安装面也匹配。
    为一根 alpha 线永久放宽 peer，等于把"未验证的代次"写进支持声明
  - **修掉回归脚本一条会误标的判据**：`verify-across-kernels.ts` 原来用
    `runtime.startsWith('0.2.1')` 标准入语义 ⇒ 0.2.2-alpha.2 会被标成 `peer-only`，而它实际读
    `engines.dsh`。改成与 `gate-matrix.ts` **同一个源码信号**（`function unmetRequirements(` 是否存在），
    读不到就标 `unknown` 并落进 note —— 不再按字符串前缀猜语义
  - 跨代次回归 `npm run verify:kernels`（`--no-install --kernel-root ~/dsh-versions`）：
    **7 代全 GREEN**（0.1.2-rc.1 / 0.1.5-rc.3 / 0.1.7-rc.1 / 0.1.7-rc.2 / 0.2.0-rc.2 / 0.2.1-rc.2 /
    **0.2.2-alpha.2 新登**），门禁分面 `[GREEN] 0.2.2-alpha.2`；命令退出 2 只来自
    0.1.2-rc.1 / 0.1.5-rc.3「该代 app-boot 不导出 evaluator ⇒ 未判定」，属**既有状态**、非本次引入
  - 对照证据（真宿主，不是推断）：0.2.2-alpha.2 冷启动实例里本插件被**装载并 apply**
    （`apply called; artifact mtime=2026-10-30T09:05:20.793Z`），而**同一次启动**里
    `dsh-later@1.10.0` 与两条 `@deepseek-ai/dsh-webhook*@0.2.1-rc.5` 被内核**拒绝装载**
    ⇒ 那道闸是活的，本插件被放行的原因是 `engines.dsh` 上界 `<0.3.0-0`
  - **未覆盖（别当绿）**：0.2.2 **正式版**未判定（alpha 不代表 GA，正式版发布后要另登代次重跑）；
    UI 面（真 GUI"用户看见没看见"）在 0.2.2-alpha.2 上**未判定 —— 卡在模型侧，不在插件**：按 §13.2 完整配方
    （`--live-nm` 指被测树 + `prune-bundles` + `--deploy` 冷启动）跑三轮，`apply called` ×3、
    **`Invalid effect` 0**（⇒ §20.3 那条 `await` 在真 alpha.2 宿主上确实没踩 cordis 那个雷）、
    `hotness restored n=3` 跨重启、`hot push landed` ×17；但 7 次续写全失败
    （6× `Insufficient Balance` + 1× `no adapter "commandcode"`）⇒ 回合以 `reason.kind='error'` 收场，
    而建议只在 `turn/end … completed` 时生成（`src/index.ts:2979`）⇒ **建议格一行日志都没有是必然**
    （`turn/end` 那行属执行者观测、不在保留切片内，切片里可复核的是 `completion failed` ×7 与
    唯一那次 `push landed rev=1 carriedCompletion=0`＝初始空推），
    判据①（幽灵文字）与②（真建议 `_push`）**没测到**。物证三张
    `docs/cross-kernel-shots/0.2.2-alpha.2-UNDET-*.png`（来源与判定都标了，没有 PASS 图就别声称有），
    复跑配方与**新发现的那一步**（`prune-bundles` 会丢掉第三方 provider，但保留条目仍钉着它 ⇒ 必然 NO_ADAPTER）
    在同目录 README；`test:e2e` 全链本轮未跑
  - 类型面 `node scripts/cross-kernel/type-surface.ts`（FACE A host+client tsc / FACE B 客户端导入可用性，
    复核物 `out/type.json`）：**7 代全 GREEN**（`red=[] undetermined=[]`）。
    `0.2.2-alpha.2` host 面 0 错、`novelVsBaseline=[]`；client 面 6 条**逐条都是 baseline（0.2.0-rc.2）就有的种类**
    （判红条件"出现 baseline 没有的错误种类"，不是"错误数为 0"——别把这两列看反）；另用"整目录换代"口径独立复现一次（`node_modules/@deepseek-ai` 整条软链到
    0.2.2-alpha.2 那份树：cordis 4.0.6-alpha.1 / cosmokit 1.8.7-alpha.1 / schemastery 3.18.6-alpha.1）
    ⇒ `tsc -p tsconfig.json --noEmit` 0 错 + `build.ts` + 两条 client 面 smoke 全过
    ⇒ issue 第 1/2 条那句"编译当前不 break"是**正面确认**的。
    ⚠️ 读数纪律（本次真错过一次）：`tsconfig.json` **exclude 了 `src/client`**，手工单跑
    `tsconfig.client.json` 会报 `TS5097 / --jsx is not set` 一类，**连本仓 baseline 也一样**
    ——那是调用方式错，不是类型漂移；类型面只认 `type-surface.ts` 那份 overlay
  - 记一条**探针自己的坑**（同一个脚本的第一版给出的错答案）：stub 里只 `fn()` 一次就记账，而那三代
    `register()` 走 `ctx.effect(function* () {…})` —— **生成器调用只得到迭代器、函数体一行没跑**，
    于是三代全被量成"await 前查不到 key"，恰好"证实"了 issue 那句猜测。照 cordis `_execute()` 的
    四条分支（函数 / nullish / thenable / `Symbol.iterator`，`lib/index.js:1134-1144`）补上同步 drain
    之后结论翻转 ⇒ **探针的 stub 少对齐一条分支，量到的就是 stub 自己**（FINDINGS §20.1b）


## [0.8.0] - 2026-10-30
### 新增

- **流式的"中间帧有没有上屏"落成负数结论**（task-47，台账 FINDINGS §19）：把观测换成**两条独立通道**
  （8ms tick 直接读 `overlay.textContent` + 挂在 `documentElement` 的 MutationObserver），且**在发问之前**就打开
  —— §18 只挂了一个 observer、还挂在 overlay 自己身上等它出现才装（`moLog` 恒为 1），所以"中间那一格当时是不是这几个字"
  在 §18 里是**假设**不是观测。实测 11 回合（交付 4 回合 + 同会话复用对照 3 回合 + 旧脚本 4 回合）：
  - **F（`data-stream-frames` × console 留痕）11/11 逐格全等**（`chars` 相等、`t` 差 ≤5ms）⇒ #113 那条留痕判据继续成立
  - **F2（DOM 帧 × 观测样本）0/11**：中间帧的 `chars` 在样本里**一次都没出现** —— 新会话的回合里帧窗口内 overlay 处于
    `absent`（元素还没进文档）；同会话复用的回合里显示的是**上一轮的旧建议**
  - **G（中间帧 = 终态前缀）不是观测**：观测到的非空文本**恒为终态全文**，中间长度出现 0 次
    ⇒ §18 那张 GIF 的中间格只能算"产品渲染能力 + 实测 chars 的**重建**"，不是当时的屏幕（`final-prefix` 兜底没被证伪，但也从未被观测到）
  - 首绘落后终帧 **177–375ms**、而帧间隔只有 **31–333ms** ⇒ 首绘必然晚于最后一帧
  - `absent`（不在文档里）与 `''`（在文档里但没字）**分开记** ⇒ 这条结论成立的前提；装置同批更新
    `scripts/cross-kernel/stream-replay-{measure.py,record.ts,gif.py}`
- **设置卡的 Provider / Model 改成下拉框**（#116 / PR #119），数据来自宿主 llm 服务的
  `listProviders()` / `listModels(provider)`；模型列表**按 provider 懒加载**（选谁才拉谁）。
  - 宿主侧路由 `GET /api/suggest-ghost/options` → `{version,providers}`；`?models=<p>` → `{version,models}`；
    非 GET/HEAD ⇒ **405**；`cache-control: no-store`；**不回显入参**；入参过与 id 同一套字符集约束
    （不合法当没传 ⇒ 退化成 provider 目录，而不是 500）；源抛错 ⇒ 空数组 + 200 + 一行日志，**响应体不含错误文本**
  - **接线单独 `ctx.inject(['webServer'])`，不加进模块级 inject** —— 模块级少一个服务会把**整个插件** park 死
    （#116 那次整页 `Failed to load plugins` 就是 inject 失败被提升成致命），而 0.1.x 可能没有 `webServer`
    ⇒ 拿不到就**降级成自由文本输入框**，绝不拖垮插件
  - 卡片：空目录/拿不到 ⇒ 退回文本框；**当前值不在目录里也保留成选项**（不静默丢用户配置）
  - **安全（这条路由不经鉴权，#40 第 6 条）**：三层断言都做了逐层变异 ——
    ① **白名单投影**：源返回带 `draft`/`sessionId`/热表短语的行 ⇒ 响应里一个都没有（每行只放行 id/name，
    宿主以后加字段也吐不出去）② **访问记录**：Proxy 包住源，handler 只许调 providers/models
    （**比读取次数不比结果**）③ **接线静态闸**：产物里只接两个 llm 方法，剥掉注释后不得出现
    hotness/`_push`/`_hot`/`snapshot(`/`draft`/`sessionId`/`sessions.`
  - 真宿主 curl 取证（**先证明 canary 真在进程里**再测外泄，不拿"日志没出现"当证据）：
    providers 541B / `?models=` 794B / 坏参数 541B（退化不 500）/ POST 405，**三个 canary 命中 0**；
    变异副本（源侧投毒 + handler 多吐一个字段）⇒ **三个 canary 全部命中 1**，重建后回到 0 ⇒ 那个 0 不是空跑
  - 回归 `scripts/model-catalog-smoke.ts` 14 条进 `test:smoke`（链 **48 → 49**）
  - **未覆盖（别当绿）**：下拉框在**真浏览器里的交互**（懒加载/当前值保留/退化文本框）只有代码路径与构建验证，
    没有断言；0.1.x 上 `webServer` 是否存在未实测，"拿不到就降级"是设计推断

- **流式的逐帧痕迹现在回合结束后仍可从 DOM 读到**（#113 / PR #114）：overlay 上写 `data-stream-frames` =
  `[{frame, final, chars, t}]` —— **四个数字、零正文**（隐私口径与既有留痕一致），上限 64，换会话或换回合清空
  （键是 `sessionId|turn`，只看 turn 会把"切到 turn 号相同的另一个会话"误当成同一回合续写）
  - 落在**既有 overlay 节点**上（不新开全局对象，避免与 fiber 生命周期打架）；写入点刻意放在 `streamTrace(...)`
    **之后、两道防御过滤之前** —— 放后面 DOM 与留痕就成了两套真相
  - ⇒ 这条补上的是"中间态可观测性"：此前帧数据只进 `console.debug`，回合结束 DOM 清空后**事后无从重建**
    （task-43/44 录 GIF 时正是卡在这，只能靠"置空 overlay + 按留痕重绘"绕）
  - 判据（真 GUI、0.2.1-rc.2、真回合）：**纯读 DOM 重建的表与 `stream frame … t=` 留痕逐格全等**
    （DOM 走 `evaluate`、留痕走 `consoleAPICalled`，两条独立通道互不依赖 ⇒ 这本身就是回归）；
    回合结束、DOM 空闲后仍可读（`1→4字, 2→11字(终)`，间隔 215ms）；开启时**不新增写盘**
    （`(?<!hot )push landed` = 0）；默认关时该属性不存在 ⇒ 由常驻链上的新断言守住（`ghost-frame-cell-e2e` PASS 11 / FAIL 0）
  - 驱动 `scripts/stream-frames-dom-e2e.ts`（要真模型真回合 ⇒ **不进测试链**，`--streaming on|off`）

- **流式投递（幽灵文字逐帧增长）**（#108 / PR #109）：新增设置项 `streamingDelivery`（**默认 `false`**，volatile）。
  开启后建议正文经**插件自带的 typert 流**逐帧推给浏览器，**增量帧不落盘、不走 `configEditor.edit`**
  （#36 的验收硬判据：增量帧的 `push landed` 计数恒为 0）；**终帧仍写一次 `_push`** —— 权威态与冷启动/重连/
  重启语义都挂在这次写上（#56/#88/#93 那一族），不许"顺手优化"掉
  - 设计选型是 **(c) 客户端自触发的短流**：`running: true→false` 边沿就是开始信号（客户端本来就订阅了会话快照）
    ⇒ **零往返信令、零落盘**。任务书里 lead 给的 (a)/(b) 两条都没选：(b) 的"开始信号"没有便宜通道
    （settings 一发就是整档重写 361–2260ms，反而推后首帧），且**客户端拿不到 turn 号** ⇒ 键只到 `sessionId`，
    回合号由帧带出做归属校验
  - ⚠️ **一条反直觉的竞态**（第一版实测 7 轮全 0 提前量才抓到）：宿主在本地 `turn/end` **立刻**开始生成，
    客户端要等会话快照过一趟网络才看到边沿 ⇒ **开流必然晚于 `beginTurn`**。⇒ 所以"此刻没人听"**不能当放弃条件**；
    正确形状是「**盖章不当闸门 + 晚到者补发当前前缀 + 宽限期挡白算**」，并有冒烟回归钉住
  - **中间帧只用于视觉增长**：净化走 `prefixSafeClean()` 那一组（`finalOnly` 判据只在终帧成立）⇒
    **中途显示的内容允许被终帧丢弃**；**采纳只认终帧**（`accept-guard` 不变）
  - **实测提前量**（0.2.1-rc.2 沙箱、真 GUI、真模型、12 轮、未挑 prompt）：同轮「首帧→终帧」页内时刻差
    **中位 152ms / p90 529ms**，分布 `55,68,86,116,135,152,156,231,237,529`；每轮帧数 `[2,2,1,2,3,2,3,3,2,2,5]`
    ⇒ 多帧轮 10/11（1 轮模型空返回不计、1 轮 `content_deltas=1` ⇒ 流式零增益）。对照 task-30 预测的 91ms：**中位略高、方差大**
  - **写放大未判定**：`writeMs` p90 766(ON) vs 773(OFF) 持平、中位 352 vs 292、建议格写次数 28 vs 23（各 10 次生成）
    ⇒ n≈10 不足以归因，**既没证明引入也没排除**
  - ⚠️ **启用前置（决定用户看不看得见）**：**开发态软链安装下通道必然注册失败** —— 动态
    `import('@deepseek-ai/dsh-typert-protocol')` 按 **realpath** 解析，而宿主树里插件是软链 ⇒ `ERR_MODULE_NOT_FOUND`；
    **只有打包安装（实体目录在树内）可用**。⇒ 不满足时**不静默**：warn 一行 + 生成行尾 `streaming=1 ready=0 on=1 subs=0`
  - 护栏进工具：`scripts/stream-leadtime-measure.ts` 开头断言 `/proc/<pid>/environ` 的 `DSH_HOME` 等于 `--home`
    否则**拒绝测量**（防误连 live），测量结束再断言真实 `~/.dsh` 内本次痕迹为 0 ⇒ 越界在同一支脚本里当场暴露
  - 回归：`scripts/stream-hub-smoke.ts`（13 条断言，含那条竞态）⇒ `test:smoke` 链长 **46 → 47**；
    `test:e2e` 11 条不退步；client tsc 7 = 基线（**未加 `jsx`、未扩 `include`**，`settings-card.tsx` 的 30 条盲区仍归 #87）

### 修复
- **辅助调用不再跟着主会话的模型路由漂**（#116 / PR #118）：补全"完全不触发"的真因是路由漂移 ——
  旧 `routeOf` 在未配置 `provider`/`model` 时**继承该会话最近一次请求的路由** ⇒ 主会话切到一条
  401 的路由后，建议/补全的辅助调用全线哑掉（日志：`llm-commandcode … rejected with 401`、
  `no logged request route is available`），而 UI 完全无感知
  - 新优先级：**显式配置 →（新开关 `inheritSessionRoute` 开着时）会话路由 → 部署默认 → 抛错并点名两条出路**；
    开关**默认关**，所以默认行为是"跟随部署默认"
  - ⚠️ 实现上与 `dsh-gitea-dispatch` 有一处必须翻译：它走"建会话"，`request.model` 可省略；
    本插件直接调 `ctx.llm.generate`，而 **`GenerateOptions.provider`/`.model` 是必填**
    （`dsh-llm/lib/types/types.d.ts:508-509`）⇒ "不传=跟随默认"在本插件里必须实现成**主动读部署默认**
    （`agentDefaultModel.get()`），照字面抄会做出一个传 `undefined` 的调用
  - 设置卡修了两条**在骗人**的 hint：provider/model 原文写"留空继承主请求路由"，那正是被移除的故障语义，
    现改为"留空 = 跟随部署默认（不跟随主会话当前路由）"；并新增 `inheritSessionRoute` 开关
  - 回归 `scripts/model-route-smoke.ts` **10 条断言进 `test:smoke`（链 47 → 48）**；关键一条不比结果、
    比**读取次数**：未配置时 `session.requestHeader()` **必须一次都不读**（读了但结果碰巧相同也照样红）。
    变异自证：换回旧优先级 ⇒ 5 条转红，还原 ⇒ 全绿
  - **未判定**：「主会话在会 401 的路由 + 插件显式配好 ⇒ 真回合补全仍成功」的现场版**没跑**（纯函数侧已覆盖
    "根本不读会话路由"），等真实例 + 一条坏路由时补

- **修回"插件在三个代次上整个不装载"**（#110 / PR #112，回归由 #109 引入）：`@deepseek-ai/dsh-typert-protocol`
  被写进 `peerDependencies`（并在 `peerDependenciesMeta` 标了 `optional: true`），而 **≤0.2.0 的准入门禁是
  peers-only 语义 —— 只读 `peerDependencies` 的范围、不看 `optional` 元数据** ⇒ 一个"可选"声明被当**硬要求**执行
  ⇒ **0.1.7-rc.1 / 0.1.7-rc.2 / 0.2.0-rc.2 上幽灵、补全、热度一起没**
  - 修法是把协议包**移出 peer 声明面**（不用通配放宽），运行侧维持 #109 的「动态 import + 拿不到即降级」
    ⇒ **零兼容面变化、实现逻辑一字未动**（`src/stream-service.ts` 只多了一段"别再犯第二次"的注释）
  - ⚠️ **0.1.2-rc.1 / 0.1.5-rc.3 能装载不算设计正确** —— 那两代**不定义准入门禁**，所以既不会红也不会绿，
    诚实结论是 **UNDETERMINED**（`verify:kernels` 因此必然 EXIT 2；判据是「**红 0 且 EXIT ≤ 2**」，不是"EXIT 必须 0"）
  - **根因比"lead 没跑门禁"更深**：`verify:kernels` 当时的 verdict 只量**装配 + 投影**，**不调**
    `evaluatePluginCompatibility` ⇒ **就算跑了也不会红**。⇒ 真正修的是把**准入分面接进那条合并入口**
    （现在它作为子进程被调用），并钉住退出码优先级：**红(1) 压过 未判定(2) 压过 全绿(0)** —— 之前"红 3"会被
    合成出 EXIT 2，把"有红"读成"只是没测到"
  - 可证伪的闸：`gate-matrix --self-test` 六条，含两条新的 —— ① 真实 manifest 里**没有**该 peer 声明；
    ② **把它原样加回去必须被 0.1.7-rc.1 拒绝**（② 才要紧：谁把 ① 改成"数条目数"，② 立刻 FAIL）
  - 运行时复核（不是只停在声明面）：**0.1.7-rc.2 零豁免** ⇒ `skipping=0`、`apply called`、`stream channel registered`、
    真回合出幽灵 18 字；**0.1.2-rc.1** ⇒ 仍装载且出**整块**幽灵 16 字（没把不支持流式的老路径带坏）；
    **0.2.1-rc.2** ⇒ 开关开、`subs=1`、4/4 流帧序通过、提前量 29–145ms（中位 104ms）
  - 纪律进文档：`docs/gitea-workflow.md` 新 §9 —— **改 `peerDependencies` / `peerDependenciesMeta` / `dependencies`
    任一项的 PR，合并前必须跑 `npm run verify:kernels` 并把逐代次结果原样贴进 PR**
    （**入口存在 ≠ 入口覆盖了这个面**）
  - 两处被撤回的错判（写进台账 §14.10，防复用）：**`row-missing` 是驱动缺陷不是装载回归**（新工作区不在
    picker 的"最近用过"里，又漏了"关掉重开再判"）；**"无终帧"是合法行为不是帧序违规**（改草稿即撤流 ⇒
    一条流可以提前收尾，权威态仍来自那一次 `_push`），现在只判"收过终帧的流"，无终帧记 `earlyClose`


## [0.7.0] - 2026-10-27

**本版是行为版**（不是补丁版）：一轮针对「幽灵文本一次性呈现」的链路改造 —— 终帧契约 / 载荷按格拆分 / 热度格写合并窗口 / 让路 / 未判定残留载体 / 冷启动回读。其中含客户端判据与传输载荷形状的变化，升级后建议按 `docs/real-session-harness.md` 的口径复验一轮真实回合。


### 新增

- **幽灵文本的「终态帧」契约与客户端判据**（#38 #39）。`_push` 的 suggestion 载荷新增 `frame`
  （number，`>=1`，单次生成内单调）与 `final`（boolean，终帧为 true）；`completion` 本期**不带帧号**、
  只带 `final`。两字段缺省按 `frame=0` / `final=true` 处理，旧载荷行为逐字不变。契约与取舍记在
  #41 的评论里。客户端把这两个字段变成三条能判的判据：
  - **陈旧帧整条作废**：按 `(会话, turn)` 分桶，帧号**严格小于**已见值才丢；相等必须放行（会话切回
    时的对账 `pull` 会把同一份建议原样再推一次，丢掉它就没有建议也没有历史环）。台账独立于文档级
    `rev === lastRevision` 早退（`src/client/index.ts:1502` 那条，载荷自带的 `rev` 客户端从不读），
    两者若共用判据，宿主一次自写就会把终帧判成「没变化」而丢掉
  - **采纳只认终帧**：Tab 整条与 `→` 逐词在 `final === false` 的帧上一字符不写、且**不吞按键**
    （不 `preventDefault`）。显示不归这条判据管：provisional 帧即便显示也只是中间态，**采纳才是
    不可逆动作**
  - **幽灵形态在单次生成内不得翻转**：`alignCompletion` 裁空那一支（`src/client/completion-align.ts:87`）
    原本会让本帧从 `inline` 掉到 `history`，灰色尾巴无声换成另一段不相干的文字。判据用
    `alignCompletion` 自己的归属前缀关系（`draft === payload.draft || draft.startsWith(payload.draft)`）
    当「这次生成仍在场」的证据，不靠草稿逐字相同，因此与 #33 的「边打边等」不打架。取舍是
    `consumed` 时**本帧不显示**而不是回落 history（少一次补全可接受，显错形态不可接受），纯判据、
    无内部状态，六条出口各有断言

- **overlay 的「同一次生成文本增长」快路径**（#38）。`GhostOverlay.show()` 原本每次都
  `textContent = ''` 整棵重建后缀 span，再跑两轮强制同步布局（`align()` 的 `getComputedStyle` +
  `offsetTop/clientWidth` + rect + 约 35 项排版属性复制，`verify()` 的再一次 rect + `querySelector`）。
  快路径条件是「同形态 + 同锚定文本 + 新后缀以旧后缀开头」：锚点未脏时**一次测量都不做**；锚点脏了
  只量一次行尾，位移 ≤ 1px 就不重排，越界才落回全量。实测模型：40 帧流式增长从 **80 次强制同步布局
  降到 0 次**（掺滚动事件时 8 次）。增长期间 `[60,300,900]` 三次错峰补渲染让路（它们的职责只是覆盖
  rebind 时 composer 尚未挂载的竞态，幽灵已在屏幕上时补渲染只是把同一段文本再画一遍）。两条硬约束
  一字未动：先标 `data-shown="1"` 再 `display:block`、必须 `display:block` 才能测量；`verify()` 失败
  即不绘制的语义原样保持

- **客户端留痕的出口补齐**（#39）。三处「判据在跑、输出被摘空」的分支补回留痕槽位：inline armed 的
  `disabled` / `no-session`（`inline-arm-cancel`）、Tab 采纳被草稿 CAS 放弃（`tab-abandon`）、`→` 逐词
  采纳被 CAS 放弃（`word-abandon`）；另加本轮新增的 `stale-frame`、`accept-gate-tab` /
  `accept-gate-word`、`form-hold`。长期只累加不打印的 `renderHits` 有了出口（`render-source`）：两把
  闸——同一理由 500 次到达只出 1 行；归因来源**切换**且距上次打印已累计 50 次 render 才打一行（纯
  计数节流、无计时器，离线可测也不受标签页冻结影响）。#21 现场 1127 次 render 回放 = **1 行**。
  隐私沿用既有口径：只打字符数与原因，不打正文

- **新冒烟 6 条**（`frame-monotonic` 12 / `provisional-accept` 14 / `legacy-payload` 13 / `form-flip` 15
  / `overlay-growth` 13 / `trace-gate` 10，共 77 项断言），只加在 `test:smoke` 链尾；`ghost-geom` /
  `accept-cas` / `render-storm` / `completion-align` 四条既有回归预言**一字未改**

- **端到端验收脚本 `scripts/ghost-frame-e2e.ts`**（进程内 harness + 假 llm 服务）：把「宿主出终帧 →
  载荷 → 客户端判据」三条线的接缝跑成一条命令。harness 用真 Context + 真 dsh-session + 本仓
  `lib/generate.js`，假 llm 只实现 `ctx.llm.stream` 的异步迭代（即 `src/generate.ts` 真正读的那一个
  成员），流形状写死 3×`reasoning-delta` + 5×`text-delta` + `finish stop`，因此留痕数值可精确断言。
  断言分三档输出 PASS / FAIL / **NOT-COVERED**，未覆盖项必须写清「为什么没覆盖」且不影响退出码 0
  ——**没验到的不得写成通过**（(b) 项在拿不到盘上 `_push` 时，证据源退化到「宿主产物真正产出的对象」，
  脚本自己写的契约样本只喂 (c) 并在输出首行标注来源）。假流形状有三处坑留在注释里：增量字段名是
  `text`、`finish.reason` 必须是对象 `{kind:'stop'}`（写字符串会抛 unsupported finish reason，现象与
  「模型没话说」同形）、assistant/message 数据形状是 `{turn,step,message,stream}` 且带 `surfaceOp`

- **写失败不再是「一种」**（#36 复核产物）。此前只按 `/cannot be nested/i` 一条正则分诊，于是另一类失败
  ——**写锁等待超时**（`atomic-write: timed out waiting for the writer lock`，上限 2000ms，
  `dsh-config-editor` 取锁不传 options 所以调用方改不了）——落到 `push-failed` 分支被判成**终局丢弃**：
  载荷不入补写队列，客户端收不到幽灵，只留一条被节流的留痕。现在按三类分诊（`src/deferred-writes.ts`
  新增纯函数 `triageWriteFailure(error, channel)`，零 runtime import，可离线驱动）：
  - `structural-refusal`（nested）→ 进补写队列，kind 沿用 `push-nested` / `ops-clear-nested` /
    `deferred-*-nested`
  - `retryable-contention`（锁超时）→ **也进补写队列**，新增 kind `push-lock-timeout` /
    `ops-clear-lock-timeout` / `deferred-*-lock-timeout`
  - `unknown` → 丢弃但留痕带「unknown failure class」，kind `push-failed` / `ops-clear-failed` /
    `deferred-*-failed`

  三类 kind 两两不同 ⇒「哪种失败吃掉了几次」可统计，不再靠一条正则兜着。顺带修了 `errorText` 在
  「抛的不是 Error 实例」时退化成 `[object Object]` 的老坑

- **三类写不再自己争同一把锁**（#36 复核产物）。补写泵、即时写 `_push`、消费后 `_ops` 清空共用一把
  profile 锁，此前没有互斥：补写泵在有写在途时也会取槽抢锁，于是自己把自己的写卡到超时。现在补写泵在
  `anyWriteInFlight()` 时**不取槽、不抢锁**（留痕 `deferred-wait … waitedMs=N`，按 kind 分桶、第一条
  必报、之后每 50 次一条带计数、不带正文）；即时写在补写/清空占锁时排队等落地，排队期间**不放指纹**
  （载荷一直挂在 pending 上，落地后由 `retryFlushAfterWrite` 唤醒）

- **两处依据订正**（#36 复核产物）：`dsh-hmr` 的行号补上代次锚点（0.2.0-rc.2 `:271`/`:280`/`:283` ↔
  0.2.1-rc.2 `:736`/`:749`/`:752`，两代逐条核对过；原文的 `:270`/`:284` 是错的），`dsh-settings` 的
  `:510` → `:509`；内嵌的两处 PROBE 五行换成复核评论的 A/B 实测表（原文「差别在上下文在哪儿建立」只
  覆盖了两种成因里的一种）；补写泵 500ms 间隔的依据注释改成实测值（单次写 191-332ms、首笔 2.2-2.5s ⇒
  「500ms ≈ 生成耗时 1/4~1/3」不成立）。**泵间隔本轮未动**：间隔变小会加剧本仓锁竞争，等互斥修完、
  有新失败率数据再定

- **新冒烟 `scripts/push-failure-triage-smoke.ts`（25 组）**，`test:smoke` 链现 35 项

- **`test:e2e` 两条既有脚本迁到 0.2.x 的宿主面**（#49）。此前整条链在本机**跑不起来**：`coldstart-e2e` 崩在
  `root.settings.register`（0.2.x 里 `SettingsForms` 本身就是注册名 settings 的 Service，旧脚本
  `extends SettingsProvider` + `load()/persist()` 那套 provider 面已不存在；`ctx.settings.register()` 与
  `settings.registrations` 在 0.1.7 被内核删除），`hotness-persist-e2e` 崩在摘要文案的深比较。现在：
  - `coldstart-e2e` 按真实面装内存 `Service('settings')`（`describe()` 行 `{ns,revision,value}` +
    `update(ns,patch)` + 写后 emit `document-updated`），**五个小节的断言本体一字未改**，只补一步 client
    冷启动 `pull`（0.1.7 起对账入口是 pull）——**这一步是断言的内容来源而不是放宽**：去掉它小节 2
    反而**假绿**（读回的是自己塞进介质的 fixture），装上它才红
  - `hotness-persist-e2e` 的根因是**本仓 API 形状漂移**（`parseHotnessOps` 在 v0.5.0 从数组换成信封
    `{ops, rejected?}`，理由见 `src/hotness-store.ts:243-254`），不是持久化逻辑坏（同脚本其余三段全绿）；
    断言取信封对应的一格并**就地加严**（畸形 JSON 必须 `rejected.kind='json'` 且 `bytes>0`、空载荷必须
    不留痕、未知 op 必须 `kind='schema'`），口径与 `ops-schema-coverage-smoke` 第 5/6/7 段一致
  - 链首 `pnpm build` 换成 `./node_modules/.bin/tsc -p tsconfig.json && node build.ts`（worktree 里
    node_modules 是软链，pnpm 的依赖一致性检查会让整条 e2e 起不来），同一口径写进两条脚本文件头
  - **这条链当时是红的，红得有意义**：`coldstart-e2e` 小节 2「重启对账：盘上残留的上一条建议应被恢复」
    失败，根因是 `parsePersistedPush`（`src/coldstart.ts:109`）**全仓零生产调用点**（`e853d1e` 加、
    `c3b6a80` 删、之后没接回来），且客户端第一次 pull 会把还能救的残留盖掉（#50）。断言**没有放宽**、
    没有报成 NOT-COVERED：红的小节要跟着产品语义走，不能用放宽换绿。**#50 已由 PR #55 修好，整条链现在
    全绿**（见下面「重启恢复盘上残留建议」一条）

- **辅助调用的推理档位可配**（#35）。新增 `suggestionReasoningEffort` / `completionReasoningEffort` 两个
  volatile 设置项，**默认空串 = 不往请求上写 `reasoningEffort` = 沿用该模型自己的默认档位**。默认值不是
  `low` 而是空串：档位按 provider、按 model 声明，本机 qoder-route 18 个模型里有 9 个没声明
  （efficient `:456` / fast `:468` / lite `:427`），给它们带任何档位会在**请求发出之前**被拒
  （`UNSUPPORTED_REASONING_EFFORT`，实测 0-20ms），非空默认值等于把整条建议路径配成必然失败。也不提供
  「传 off/none 关思考」的语义（qfmodel 连 `off` 都拒）。档位 id 不由本插件校验（插件无法预知模型声明了
  哪些档位），所以改成**失败即降级一次**：第一次带档位发，被拒则当场撤掉档位、不退避地重发一次，不占
  常规重试预算（`attempts` 仍是 1），留痕记 `effort_rejected=1`。留痕里的键叫 `effort_requested`（**请求**的
  档位）而不是「生效档位」：终值由宿主决定，插件侧不可观测。档位是 1.8x 量级的杠杆（同沙箱实测 qfmodel
  缺省 1468ms → 带 low 828ms），而**换模型/换路由是 4x 量级**（efficient 缺省 6238ms），所以它的定位是
  「可选的下调手段」，默认一律不动

- **辅助调用的留痕补全**（#39）。`first_text_delta_ms` 与 `first_reasoning_delta_ms` **分开报**：推理模型
  先出 reasoning、很久之后才出正文，合成一个「首块」会把「用户在干等」记成正常（实测 qfmodel 带 medium：
  推理 2072ms、正文 4235ms；efficient 缺省：推理 1443ms、**正文到死都没出**）。另加 `content_deltas` /
  `content_chars` / `reasoning_deltas` / `reasoning_chars` / `finish_kind` / `attempts_outer`（只算外层重试；路由内部自重放不可观测、不计入）/
  `effort_requested` / `effort_rejected` / `outcome`。无产出的两种病因终于是分开的：模型一个字没吐 =
  `outcome=empty`（指向提示词/档位/路由），吐了字但被净化链丢掉 = `outcome=filtered`（指向 sanitize 那
  一侧）。`src/generate.ts` 那条注释早就声称有「归因日志」而代码里一个字都没有，这次兑现。「下一条建议」
  路径此前**一条耗时留痕都没有**（只有续写有），现在补了三行新前缀：`suggestion generated` /
  `suggestion dropped (empty or filtered)` / `suggestion failed`。续写两条既有留痕行的前缀与既有键
  **逐字未动**，新键一律追加在行尾

- **`push landed` / `deferred push landed` 行尾新增 `writeMs=`**：`after=` 是「入队到落盘」（等泵 + 写），
  `writeMs=` 只是那一次 `settings.update` 自己，两者一减才是「等 500ms 泵」占了多少。没有这个数就分不出
  该降泵间隔、该用 `hmr.executing.exit`、还是该换通道

- **实测：投递尾延迟的大头是「写本身」，不是「等泵」**。隔离沙箱 5 个 `writeMs` 样本：**361 / 389 / 626 /
  776 / 2260ms**；两条 deferred 的 `after − writeMs` = **3ms 与 1ms**。排在槽里的载荷几乎没等泵，落那一次
  盘自己要 0.36-2.26s。三段拆开：① 事务内即时写被拒→入队 = 同步（`after=1ms`）；② 泵等待 = 上界 500ms 的
  随机量（本次两条恰好只有 1-3ms；对照 `_ops` 清空那几条 `after=501/508/536ms` 那才是等了一整个泵周期）；
  ③ 写落盘 = **361-2260ms（中位数 626ms）**。落盘之后到客户端可见那一段（`document-updated` 扇出 + 一次
  describe RTT + 渲染）**本期没测到**，不据此下结论

- **实测：建议路径在 `efficient` 上是「只有推理、没有正文」**（两次 `outcome=empty`，
  `first_text_delta_ms=-1`，`reasoning_chars=8354/4143`，耗时 29771ms / 15557ms）。这正是 #35 想要的
  可观测面：不拆两个首块延迟，这轮看起来是「1443ms 出首块，挺快」，实际用户等了 30 秒然后什么都没得到

- **已知缺口**：`parsePersistedPush` 在 `src/` 里**没有任何调用方**（只有冒烟在用），所以「重启后建议还在
  不在」实际靠的是客户端 localStorage；`src/index.ts:529` 一带「`_push` 是建议唯一的持久载体」那段自述
  与实现对不上。已在 #50 立号，修法排在 host 侧回读那条线上

- **端到端脚本把「留痕对不对」拆成四条独立断言**（#39 收口）。原来那项「留痕键与数值」是 NOT-COVERED，根因是
  harness 直接调 `generateSuggestion` / `generateCompletion`，而留痕行由**接线层**（`src/index.ts`）打印，
  `apply()` 不在场 ⇒ 捕获 0 行是必然。现在四条断言各有独立证据源：
  - (a1) **数值层**：直接导入 `createStreamMetrics` / `observeChunk` / `formatStreamMetrics` 三个纯函数
    （产物里已存在：`lib/generate.js:302`/`:326`/`:359`），喂脚本写死的假流形状与假时钟 ⇒ 11 个键全在场 +
    5 个数值精确相等
  - (a1b) **同源旁证**：`generateCompletion` 返回体的 metrics 必须与 (a1) 计数一致（证明真流循环确实调了
    `observeChunk`，不是格式化函数自己算对）
  - (a2) **接线层在场**：静态断言 `lib/index.js` 里 4 个 `traceOps` 打点齐备、每条模板带 `${stream}`、且有
    `const stream = formatStreamMetrics(...)`
  - (a3) **本次运行是否真的打出这一行**：需要一次真实回合，本轮标 NOT-COVERED 并写明原因，另立 issue

  ⇒ 三种状态结构上就分得开了：**产物没构建 → NOT-COVERED / 判据算错或打点丢失 → FAIL / 需要真实回合 →
  NOT-COVERED**。变异测试验过 FAIL 路真会红（改坏期望值 + 改坏一个打点前缀 ⇒ FAIL 3、退出码 1）。(a1)/(a2)
  的输出里都明写「这不等于本次运行打出了这一行」

- **端到端链的顺序修了**：`ghost-frame-e2e` 原先排在 `coldstart-e2e` 后面，而后者因 #50 故意留红 ⇒ 整条链
  里 ghost-frame **一行都不跑**。现在挪到紧跟构建之后（`tsc && build && ghost-frame && hotness && coldstart`），
  其余两条顺序原样、coldstart 的断言一字未放宽；链仍会在 coldstart 小节 2 停住（设计如此，见 #50），脚本
  文件头写明单独跑的方式

- **端到端脚本补上「没有正文的终帧」这一组判据**（#39 收口追加）。真实环境里**没有正文**比「有正文」更常见
  （host-latency 在 efficient 路由上两次实测 `content_deltas=0 / outcome=empty`、`reasoning_chars=8354`、
  耗时 29771ms / 15557ms），而原来的假流永远有正文 ⇒ 只覆盖了较少见的那一半。现在四条新断言、全走真判据、
  零 DOM 零接线层：
  - 空正文**续写**终帧 → 不显示 inline、**允许**回落历史、`hold=null`
  - **成对**的对照：同一次生成内被裁空 → 扣住（`hold=inline-consumed`）、不回落 history。**1/2 必须成对钉**，
    因为「空正文=放行 / 裁空=扣住」单独任一条都能被写反
  - 空正文**建议**终帧 → 帧判据只看 `final`、不看正文长度，写成**事实断言**（不主张空正文应当被采纳或被渲染）
  - 空正文建议的**实际渲染结果** → NOT-COVERED（判定在 `computeGhostContent` / `GhostOverlay.show()`，需要 DOM
    与接线层）

  判据归属也钉住了：`outcome` 由调用方在**净化之后**写（`src/generate.ts:819`/`:834`/`:963`/`:966`），纯函数层
  那个 `outcome=empty` 只代表「这层不拥有这个判定」，不代表「模型一个字没吐」。变异测试验过 FAIL 路真会红
  （把放行与扣住各写反 ⇒ FAIL 2、退出码 1）。脚本现状 **PASS 11 · FAIL 0 · NOT-COVERED 2**，两条 NOT-COVERED
  分别是「缺真实回合」与「缺 DOM/接线层」，都不是原因不明

- **重启后盘上残留的建议恢复回来了**（#50）。此前这条语义**在实现里没有**：`parsePersistedPush`
  （`src/coldstart.ts:109`）是 `e853d1e` 加的、`c3b6a80`（0.1.7 volatile 适配）删掉的，之后再没接回来 ——
  有定义、有单测，但**全仓零生产调用点**。实测后果比「不恢复」更糟：boot 后残留没被清盘（安全约束还在），
  但**也没被恢复**；随后客户端第一次 pull 用内存里的空把它盖掉（`fingerprintOf` 对「空建议」与「有建议」是
  两个指纹，空载荷被当成新值写下去）。现在：
  - 新增纯判定 `decidePersistedPush(raw, ctx)`（`src/coldstart.ts`，零 runtime import、可离线驱动），四档
    处置分得清：`restore` / `stale-turn`（回合已过时）/ `session-unavailable`（会话还没进店，判不了，留给
    该会话第一次 pull 补判）/ `session-mismatch`（归属不上）/ `corrupt-payload`（载荷坏了）
  - **启动期回读**（只读不写不推）：回读时把盘上那份的**指纹与 rev 一并并进本进程状态** ⇒ 恢复之后
    **第一次 pull 零写**（应答被指纹判重跳过，盘上 `_push` 的内容与 rev 都不变，e2e 直接断言
    `after === before`）。启动期推一次则 client 可能收到两份内容相同、rev 不同的载荷
  - **该会话第一次 pull 时补判**：启动那一刻会话常常还没进店（懒恢复）判不了新旧，pull 时它一定在店了
    才判；判出可恢复就接回追踪态 ⇒ **这次 pull 的应答自然带上它**，不需要额外推一次
  - 三个不变量各有断言：旧载荷不得盖掉更新的载荷（本会话已有建议 ⇒ reason=superseded，不接回）／归属
    未确认时不得清盘或推残留（会话未进店 ⇒ 盘上残留原样保留 + 启动期零写）／不得因为回读多推一次
  - 留痕 `persisted push read|restored|skipped|deferred source=startup|pull … turn= baseSeq= chars=`，**不打正文、
    不打会话 id**（会话 id 属可回推的标识）。其中 `deferred` 专门表示**「读到了却判不了」**（会话还没进店）
    ——它与「判废」是两回事，若只靠 `read` 那行撑着，日志里会看起来像「读到了、然后什么也没发生」
  - 顺带修了一个被掩盖的问题：cordis 4.0.1 的 `Context` **没有** dispose/stop/`Symbol.asyncDispose` 面 ⇒
    e2e 脚本里的 `root[Symbol.asyncDispose]?.()` 是空操作 ⇒ 插件的排水定时器一直 ref 着、进程退不出去。
    此前只因「小节 2 红 ⇒ `process.exit(1)`」才看起来正常，#50 修好后成功路径第一次被走到就挂住了
    （timeout 124）⇒ 成功路径补 `process.exit(0)`

- **`_push` 拆成两格：建议与热度/历史环分开**（#36 建议 2）。新增第三个 volatile 载体
  **`_hot` = `{hot, total, history, historySessionId}`**，`_push` 只剩建议相关四元组
  （`suggestion` / `suggestionSessionId` / `completion` / `completionSessionId`，`frame` / `final` 字段名与语义
  未动）。理由不是「载荷变小」：热度每次用户输入就变、环每回合变，而建议每回合最多一次，挤在同一格里会互相
  牵着走
  - **一格一把指纹**（`src/index.ts` 的 `fingerprintOfPush` / `fingerprintOfHot`）：sig 函数吃的是「**将要序列化
    的载荷对象**」⇒ 内存里算的与盘上那份走同一段代码（#50「零写」的前提）。**这里是本条最容易做漏的一处**：
    格子拆开、指纹还算整体，收益就归零，而 `bytes=` 照样降 ⇒ **看着像成功**
  - **合并写**：同一次 flush 里两格都脏 ⇒ 一次 `settings.update(ns, {_push, _hot})`（一次整档重写，#47 的写入
    互斥与三态分诊照旧复用，两格各有在途标记）；只有一格脏就只写那一格；**补写泵永远只带一格**（多键补丁
    无法回滚半笔）
  - **客户端按格判重**：`_push` 原文未变 ⇒ 不 `JSON.parse`、不重跑 `resolvePayloadFrames`、不动帧台账、不换
    建议对象引用（`lastPushRaw` 按原文比，而不是比解析后的结构）
  - `_hot` 进 `src/live-settings.ts` 的 `TRANSPORT_KEYS` 白名单（它是传输载体不是配置值，漏登记会被当配置值读进
    `effective()`）；`src/projection.ts` **刻意不动**（热度的投影来源是会话事件 `hot-index`，不是这个载体）

- **可量（同一份 `scripts/payload-split-smoke.ts`，换的是产物不是代码；旧产物自动降级为「只打印不判定」）**：
  写次数 **4 / 4 持平**（每回合 1 次写，piggyback 让拆分**没有**让写变多）、**建议格被重写 4 → 2**、建议格字节
  **235–313 → 153–159 B**。真实量级核对（live 日志 124 个样本）：`bytes=` p50 = 3,121 / max 8,585 B ⇒
  夹具**低估**了拆分效果，真机上建议格只占整包约 5–6%

- **一条收益口径的更正（重要）**：拆分**不会**让「客户端幽灵内容重算」减少 —— 热度列表与历史环**本来就参与**
  幽灵候选的排序（`computeGhostContent` 的 history 分支与打分），所以 `settingsEpoch` 递增、归一化/打分/幽灵三处
  缓存失效是**语义上正确**的，不是缺陷。拆分真正省下的是：**建议格的解析与帧判定**（不 parse、不重跑帧判据、
  不换建议对象引用）＋ **建议格不再被热度变化连带重写**

- **本条是「下一步那把刀」的使能步骤**：把写次数真正打下来的刀是 **`_hot` 侧的节流/合并**（建议窗口 1000ms
  ＝约一个回合间隔，摊薄到约 0.25 次/回合），代价是客户端热度列表最长滞后一个窗口、且 `pull` 应答必须仍带
  当前热度否则切会话「先旧后新」比滞后更难看。节流引入的是**产品取舍**，本条**不实现**，方案与实测的每回合写
  次数写在 PR body 的下一步建议里

- **滚动升级顺序**：宿主先于/同步于客户端升级；**宿主升级后请刷新页面**（客户端 bundle 由同一宿主提供，
  版本偏斜只影响升级前就已打开的旧标签页）。旧标签页的现象**两格不一样**（按 #57 合并前的旧客户端代码实读）：
  **热度列表会被清成空**（旧代码把缺省的 `hot` 判成 `null`），**历史环则只是停更**（旧代码对 `history` 是
  「省略 = 保留现值」）；建议格不受影响，它还在 `_push` 里。两者都**不等于丢数据**：热表的权威存储是
  `suggest_ghost_hotness` 域（`src/hotness-store.ts:44-45`），`_hot` 只是给客户端的快照，刷新后即恢复。
  **不加**「把热度回写进 `_push`」的兼容开关 —— 那个开关会把拆分收益抹掉一半

- **`after=` 这个留痕键加了两道护栏**（事故复核增量）。它是「被拒留痕」的唯一时长信息，而它的谓词
  原先有**两个静默空洞**：**键整个消失时**（谓词在 `after=` 不存在时返回 false ⇒「留痕把 after= 弄丢」
  被读成通过 —— 而这条断言存在的理由恰恰是「after= 得有信息量」）、以及**负值**（`Number('-5') > 10_000`
  为假 ⇒ 起点被写成未来时刻时也是绿的）。两条都补上了
  - 顺带一条**变异方法论**（已写进注释）：测「有没有界」要用**显著量级的偏移**，不是符号翻转 ——
    把 `Date.now() - pushStartedAt` 翻成 `pushStartedAt - Date.now()` 在这一拍**不会红**（真实耗时 0–1ms，
    翻转后是 0 或 -1，而 `-0` 不匹配负号）⇒ 那一轮「断言没红」根本不构成变异
  - 口径也校准过一次：要求「所有 refused 行都带 after=」会把**合法行**判成红 —— `after=` 只属于即时写被拒的
    两种形态，而节流行的 `push-nested #N` 与泵侧的 `deferred hot push refused` 量的是别的东西
  - 复现这类循环**只能用 `AsyncLocalStorage`**：同步布尔标志会假阴性（`.finally` 的重试在 microtask 续体里，
    标志早已复位 ⇒ 看起来「修好了/复现不出来」）。独立复现量到：修复前**同一拍 398 次**被拒并立刻重试，
    修复后**1 次**即落地

- **热度格的写合并窗口**（#36 建议 2 第二步）：`HOT_PUSH_WINDOW_MS = 1000` + 纯函数
  `decideHotPush(now, lastWriteAt, window)`（放在 `src/deferred-writes.ts`，与 pump 常量同处，可假时钟离线断言）。
  **计时起点取「上一次写出去」而不是「第一次待写」**（后者在连续输入下会饥饿）⇒ 陈旧度有硬上界 =
  窗口 + 一个泵间隔（**≤ 1.5s**）
  - **只合并「纯热度」的变化**：建议格的变化**永远立即写**，绝不被窗口拖慢；被拒时 `disarmHotWindow()`
    交回 #47 的有界重试（窗口不该变成「把没写成功的东西再多扣一会儿」）
  - **pull 必须让路**：窗口未到期而用户 pull 时，pull 的应答带**当前**热度（必要时立即写一次热度格）——
    切会话时「先旧后新」比滞后更难看
  - 实测：5 个「只热度变」回合 ⇒ 含 `_hot` 的写 **5 → 3**；**携带建议格的写仍是 1 次即时**（未被拖慢）
  - **用户可见代价**（README 中英都写了）：热表**排序**可能滞后 ≤1.5s；**不影响建议本身**
- **一条目标口径的更正（板上的数字作废，理由是前提被否）**：原验收写「每回合写次数 1 → ≤0.45」，它的
  前提是「窗口 ≈ 一个回合间隔」—— 实测否掉了：一次建议生成本身就要 **4.26s / 15.56s / 29.77s**（#51 沙箱
  留痕）⇒ **回合驱动的热度变化各自独占一个窗口，合并不掉**。而它本来就**piggyback 在建议格那一次写上**
  （#57）⇒ 边际成本≈0 ⇒ 没有可省的。**能被合并的只有同一窗口内的高频抖动**（连续快速输入、一批多 op、
  回合结束但 `outcome=empty` 不碰建议格的时刻）⇒ 改按「**纯热度抖动的写次数下降** + **每回合总写次数不
  上升** + **建议格写次数不上升且不被拖慢**」验收。**没有把 0.6 说成 0.45**
- **顺带记一条量口径的陷阱**：「载荷字节与上次落盘逐字相同」这个口径**恒等于 0%** —— `rev` 每写一次就 +1，
  拿原始字节比原始字节，任何两次写都「不一样」，于是这个数会被读成「没有浪费」（**假阴性**）。要比必须
  **先剥掉 `rev`**；剥掉后是 0/6 格次，而那恰好是**按格判重的自证**（成立时必须是 0），**不是收益上界**
- **断言口径的一处移动（已报备）**：`hmr-write-loop-smoke` 的 B1 从 `== 1+上限` 改成 `≤1+上限 且 ≥1` ——
  上界一侧（紧循环护栏）照旧钉死；改的原因是窗口落地后首次变化可能落在前一场留下的**开口窗口**里
  （少一次 leading 写，4→3，这是节流的预期行为），保留等式等于**用测试禁止节流**

- **别的会话的一次 pull / 一次停顿续写 / 一次回合结束，不再盖掉盘上未判定的残留**（#56）。「未判定的
  残留」＝宿主重启后从盘上读到、但**判不了**的那条建议（它的会话还没进店 ⇒ `judgePersistedPush` 回
  `session-unavailable`）。此前别的会话的任何一个动作都会把 `_push` **整格**覆盖成自己的视角 ⇒ 残留丢
  （同进程内还能靠内存里的原文救回来，**重启才真丢**）
  - **新增传输载体格 `_residual`**（`{suggestion, sessionId}`，至多一条；**客户端不读**）：别的会话的动作
    只写 `_push` / `_hot`，**不碰 `_residual`** ⇒ 保护是**构造性的**，不依赖「写的时候记得带上残留」这种
    人工纪律 ⇒ **三条覆盖路径同时闭合**（pull、停顿续写、**回合结束** —— 最后这条最常见：B 跑一轮就抹了）
  - **懒搬迁**：启动期**一字不写**（「启动只读不写不推」那条不变量原样保住）⇒ 下一次写 `_push` 时同批带上
    `_residual`；崩溃/重启发生在懒写之前 ⇒ 盘上残留本就在 ⇒ 两条都闭合
  - **一条必须成立的不变式**：**每一次写 `_push` 的路径都在同一笔 patch 里带上 `_residual`** —— 补写泵那笔
    尤其要紧：第一笔写被拒 → 入队 → 队列里那份载荷不含 `_residual` → 泵 flush 时**两条一起丢**
  - 字节形状与 `_push` 的建议部分**同形** ⇒ 判定复用 `decidePersistedPush` / `parsePersistedPush`，
    **没有第二套「什么算可恢复」的判据**；了结挂在 restore / stale-turn / superseded / corrupt 四个终判出口
    （`session-unavailable`、`session-mismatch` 不算收敛 ⇒「跨会话不恢复也不清」原样）；清空**绝不碰 `_push`**
  - 一格一指纹（`residualSigOf` + `residualFingerprintOfPersisted`）；**`_push` 的三处 sig 一字未动** ⇒
    「字节变了但指纹没变 ⇒ 该写不写」那个坑**从路径上消失**；`_residual` 与 `_push` 同批写 ⇒ 被拒时两格都
    不落地 ⇒ 不会留半更新状态 ⇒ **不需要第三个补写槽**
  - 回归：`scripts/residual-carry-smoke.ts` 10 场，**同一个文件、同一套期望**，改前 4 红 → 改后全绿；那条
    不变式由**行为钉**（三处写点各覆盖：即时写 / 补写泵 / 只需清空那笔），并用变异自证（删掉
    `attachResidualCell(drainedPatch)` ⇒ 补写泵那条当场红）
  - 客户端只加两个**只读**计数（`ownerHidden` / `llmGhostOffered`）与一条归属守卫场景（B 在场隐藏 A 的残留、
    切回 A 立即可用且**不重推**）⇒ 判据语义未动

- **新增 `docs/gitea-workflow.md`**：本仓交付路径上的**两条会静默失败的坑**与协作约定。① **发评论的正确形式是
  `tea comment -r <repo> <编号> "<正文>"`**，错误形式 `tea issues comment add …` 在本机 tea 上**退出码 0**、
  把 issue 列表当结果打出来、**评论没进服务器** ⇒ 这条形式**不能靠「跑一遍看有没有报错」验证**（报错本来
  就不是它的失败模式）；且**发完必须回读**，唯一可靠的回读是 API（`tea issues -o json` 的 `comments` 字段恒为
  空数组，用它复核会得出**反向**的错误结论）。② **`lib/` 是入库产物**（多分支各自重建必然冲突 ⇒ 由 lead 在
  main 上统一重建）⇒ **冒烟导入的是 `lib/` 不是 `src/`**，「变异没让断言变红」多半是忘了重建，而不是断言无效
  （本仓这两天真实踩过两次）。另含：origin-only / 禁 `git add -A` / 主仓是 live 那份 / worktree 里 pnpm 不可用
  的替代命令 / `dev-sandbox.ts` 无参即启动实例 / 回收 worktree 时 cherry-pick 分支要用**空 diff** 判等价 /
  断言三态口径（NOT-COVERED 不许写成通过）与两条变异口径

- **热度格的让路触发面从 `pull` 扩到 `complete`**（#63）。`complete` 是客户端合成时发的那条信号
  （打够 `inlineMinChars` 并停顿），这是宿主能拿到的最早「有人马上要用热表」的时机；这一刻把挂起的
  热度快照放出去，客户端后续按键读到的就是**当前**热表。`HOT_PUSH_WINDOW_MS` **一字未动**（仍是
  1000），并有一条断言直接钉住这个常量，防止以后把「修让路」做成「缩窗口」
  - **让路不产生额外写**：`pushToClient` 按格判重，**没有待合并的热度变化时一个字节都不写**
  - 放出的那一份内容是**当前**热表（含刚被合并掉的那条输入），不是提前写了个旧的
  - 真人输入下的合并收益不降：纯热度抖动的写次数仍是 5→3
  - **诚实的边界**：宿主**看不见按键**（会话事件面没有任何 draft/typing 通道）⇒「burst 内第一次合成的
    首字符」那 ≤1.5s 切片**这条救不了**，救的是这次合成里后续按键与其后所有合成；要覆盖那一段只能让
    客户端在首字符时发一条信号给宿主，而那等于每轮连发多一次写，正是这个窗口省掉的东西 ⇒ 该取舍
    **另立**，本条没有替人决定

- **`docs/real-session-harness.md`**：在隔离沙箱里驱动一个真回合的配方与实测结果（#69）。含三个此前
  没写下来的事实：
  - **挂插件要三个前置，不是两个**：profile 的 `package.json → dsh.profile.bundles` 里要有该插件、profile
    的 `node_modules` 要能解析到它、`--patch` **只用于改配置、不能新增条目**（实测：无 patch 98 个顶层条目、
    带 patch 仍 98 个，`id: suggest-ghost` 零命中）
  - **headless 测不到「写」**：它自述即 “flushes its Session, prints the final assistant text, and exits”
    （`dsh-headless/lib/index.js:28-34`，config 无 keep-alive）⇒ `turn/end` 之后进程立刻退出 ⇒ 插件回合后
    那次异步调用拿不到执行时间（探针实测：`HT ENTER` 进了，`push landed` 一条没有，盘上三格计数全 0）
  - **端口以日志里那行 `dsh web:` 为准**：`--rewrite` 改的是 profile 里那条，不是实例实际服务的端口
- **「空正文的终帧」是**双重不可达**（#67 / #53 的 DOM 项已收口）：产出侧 `generateSuggestion` 在空或被过滤时
  返回 `suggestion: undefined` ⇒ `buildPushPayload` 写 `suggestion: null` ⇒ 宿主**永远不发**空正文终帧；
  回读侧把 `text === ''` 判成「无建议」⇒ `persisted push skipped … reason=corrupt-payload`，不动盘。
  真实 DOM 实测：overlay 节点根本没挂、placeholder 仍是 `display=flow-root / visibility=visible /
  opacity=1`、插件相关 console error 0 ⇒ 担心的「幽灵没画、占位文案被藏」的空白输入框**没有出现**
  - **端口以日志里那行 `dsh web:` 为准**：`--rewrite` 改的是 profile 里那条，不是实例实际服务的端口

- **`scripts/hot-yield-ratio.ts`**：零依赖的真会话驱动（自己起沙箱、自己读 `logs/sbx.log` 取 URL+token、
  **同进程内用 CDP**（Node 内置 WebSocket）操作 headless chromium）⇒ **token 明文彻底不进 transcript**
  （输出全过 `redact()`，并自打「明文进 stdout 次数 = 0」）。**不接测试链**（它要花真回合）。
  实测结论见 #63：**让路在单人流量下没有分母** —— 真实读数 `pull 19 / complete 3 / push landed 18 /
  hot push landed 11`，而 **`hot push coalesced = 0`、`hot push yielded on input = 0`**（这一批读数；后续批次里
  该路径**首次真实执行**，见下一条），且**每一行落地留痕
  都带 `coalesced=0`** ⇒ 让路的触发条件（「窗口开着且本可推迟」**且**「此刻热表相对上次写是脏的」**且**
  「这一拍是 `complete`」）在单人节奏下很少同时成立 ⇒ 「应当让路的次数」为 0 ⇒ 性质那半句
  （让路写次数 ≤ 待写变化数）在真实宿主里同样成立（0 让路、0 多余写）
  - 顺带记下五个驱动真坑：`--patch` 加不了插件条目、首屏引导模态叠多层盖住工作区、全局找「打开」会命中侧栏
    「余额 打开 DeepSeek 充值页」、受控路径框吃不下合成事件与 `insertText`（改点目录行）、Lexical 只认 `char` 事件
  - 一条清理教训：**`pkill -f` 的模式串不得与执行它的命令行共串**（否则会把自己的 shell 杀掉）

- **让路这条路径第一次在真实宿主里真的执行了**（#63 / #69）：真实读数 `hot push yielded on input`
  **累计 6 次**（此前恒 0）⇒ 那条此前只由离线断言覆盖的分支，在真实宿主里走通了；现场也核了性质那半句
  （让路 6 ≤ 同段热度写增量 8）⇒ **性质在真实宿主里同样成立**
  - **归因（对照实验，#78）更正那 6 次的窗口来源**：`auto-continue` 在 composed 配置里是**顶层条目**
    （`--dump-config` 第 1883 行）⇒ profile 层可盖。盖掉之后连跑 12 轮：开着 **+6 次 → 关掉 0 次**
    （`coalesced` 反而 1→4）⇒ **那 6 次的窗口是 auto-continue 开的，不是编排开的**
  - 但那条更正同时是**一条正面结论**：`auto-continue` 本身就是「会改热表、又需要新鲜热度的另一个消费者」⇒
    让路在它开的窗口上照样触发，**正是这段代码该有的行为**（不管谁开窗口，下一个读热表的人都该拿到当前值）
  - **编排归因的比例仍未取得**：逐轮实测 `arm→complete ≈ 2655/2666/2675/2655/2655 ms`，全部超出 1000ms
    窗口；而**唯一一次 97ms 发生在会话空闲时** ⇒ 那 2.6s 是「页面流式输出期间每步 CDP 往返 ≈600ms」的量，
    而让会话一直流式的正是 auto-continue ⇒ 关掉它重跑是本条的下一步
  - **但比例仍报不出来**，两处错都在度量方法上：`complete` 异步落进 `_ops` ⇒ 跨轮串味（按轮算分母会算出
    `3/2 = 1.50` 这种不可能的数）；沙箱 bundle 带进来的 `auto-continue` 插件会自己发「继续」、它的回合末尾同样
    写热度、同样开窗口 ⇒ 观测到的窗口并非本次编排开的 ⇒ 按「**已执行 ≠ 已归因**」如实收口，**不把 6 当命中率报**

- **留痕把「正文为空」与「载荷损坏」分档**（#73）：此前 `corrupt-payload` 同时描述两种性质不同的情况
  （JSON 解析不了/字段类型不对；以及**结构合法、只是正文为空** ⇒ `src/coldstart.ts` 把 `text === ''`
  判成「无建议」）⇒ 读到它的人会去怀疑写盘路径（实测排障时真的被误导过一次：沙箱里手写 `text:""` 的终帧
  ⇒ 留痕看着像盘上载荷坏了）
  - **分档而不改名**：真损坏保持 `corrupt-payload`（旧留痕的检索习惯不动）；正文为空得到 **`empty-text`**；
    **处置一字未动**（不恢复、不动盘）；三档优先级也保持原样（`sessionId === null` 仍**先**判
    `session-mismatch`，否则「归属不上的空正文」会从旧档漂到新档）
  - **`empty-text` 的留痕带定位**：`turn` / `baseSeq` / `chars` / `session`（**不打正文**）⇒
    三条实测：空正文 `turn=2 baseSeq=3 chars=0`；真损坏 `turn=n/a baseSeq=n/a chars=n/a`；残留格同档
  - **「两格同一档」是构造性的**：分类只做在 `parsePersistedPush` 一处、以**数据**返回
    （新增 `emptyText: {turn, baseSeq} | null`），`decidePersistedPush` 只映射 reason ⇒ `_push` 与 `_residual`
    共用同一条链，**不靠人记住别写第二套校验**
  - 回归：`coldstart-smoke` 第 12 节 + `coldstart-e2e` 新增小节 7（三次独立 boot 逐字比留痕）；三档都断言
    「不动建议格」（写次数为 0 且盘上原文逐字未变）；变异自证的特异性也对（并回两档 ⇒ 冒烟+e2e 红；
    不打定位 ⇒ 只有 e2e 红）

- **沙箱不再往 `--home` 外面漏目录**（#72）：`dev-sandbox` 原先把插件工作区副本默认建在
  `~/dsh-sbx-<entry>-ws`（家目录直下）⇒ `rm -rf <沙箱>` 带不走它 ⇒ **每次用完都留一个含凭据副本的目录**，
  这就是「残留清掉了还会再长出来」的根因。现在**默认收进沙箱目录内部**（`<home>/ws`）⇒ 删沙箱目录就一并带走；
  显式 `--ws <dir>` 的用法不变（`hot-yield-ratio.ts` 就是显式传参的那个）
  - 依据：全仓核过 `WS` **只有三处引用**（定义 / `mkdirSync` / `git init` 建空仓），**没有任何地方读它**，
    且 `--deploy` 全程只在 `--home` 内活动 ⇒ 收进沙箱目录不会把「用户指定的部署源」与沙箱副本混在一棵树里
  - **新增一条命令的收尾**：`node scripts/dev-sandbox.ts --cleanup`（停实例 → 体检并删工作区 → 删沙箱目录 →
    两处残留自检），输出**逐处**说明动了哪里；另有只读的 `--residual`
  - **删除闸门是 fail-closed 的，两道闸**：① 确实是本沙箱建的（标记文件，或**空 git 仓签名**）② 干净
    （`git status --porcelain` 为空，标记文件本身按 basename 精确排除）。过不了 ⇒ 不动、明确报出、**退出码 1**
    - **「空仓/有提交/有远端」一律用文件系统判定**（`readdirSync` / `refs/heads` / `packed-refs` / `config`），
      **不拿 git 的失败当"没有"**：`status` 抛错（索引不可读 / 权限 / 索引损坏）⇒ 判「无法确认」⇒ 拒绝删除。
      附带：`.git` 是**文件**（worktree 指针，可能连着别的仓）⇒ 同样拒删
    - **工作区在沙箱内部 ⇒ 它脏时连沙箱目录也不删**（否则等于间接删掉别人的工作区）
  - **删除护栏**（`--cleanup` 与启动期重建两处 `rmSync` 之前，且放在最前面）：目标不得是主目录本身、
    不得是 `~/.dsh`、不得是 `~/.dsh` 的**祖先**、不得是仓库目录；且要么 `--home` 显式给出、要么正好等于
    默认的 `~/dsh-sbx-<entry>` ⇒ **实测 `--home ~/.dsh` 拒绝、退出码 1、`~/.dsh` 条目数 151→151（一个字没删）**

### 修复

- **「这组宿主根本没有持久层」从此默认可见**（#88 / PR #104）：`hotness persistence absent: no storageDomain service after 5000ms`
  走 `warn`（不读阈值 ⇒ 默认必可见）。原先那条 `domain unavailable` 是**运行时不可达的死码**——它在
  `ctx.inject(['storageDomain'])` 回调里，没有该服务时回调根本不跑 ⇒ 提了级也永远不会出现。
  现在把判定挪出回调（`injectFired` 在入口置位，宽限期到点若从未被叫到就发 warn），5s 兜底覆盖两支：
  `pending` 卡住（原有）+ 从未被叫到（新增）
  - `hotness dirty cap cleared` 同步提 `warn`，带 `n=` / `clears=` / `droppedTotal=`，并与
    `persistence.dirtyCapCleared` 对账 ⇒ **留痕与真实丢弃必须同源**（未就绪期间静默丢累积不再是无声的）
  - **反向有闸**：静态闸把 warn 集合钉成**恰好 5 条**（多提级即红）+ 场景 4 要求正常 boot 时
    warn/info/debug 三通道都没有状态行 ⇒ #98 建立的「健康进程 0 行」不受影响
  - 顺手修了**闸自己的洞**：原扫描按单行匹配 `'warn')` ⇒ **一次换行就能绕过**；改成整调用（含续行）匹配
  - ⚠️ **`whenReady` 不许被兑现**已写成断言（附因果注释）：兑现它会触发 `index.ts` 消费点的一次 `hotNow`
    补推 ⇒ 宽限期到点**凭空多写一次热度格**（`hot-throttle-smoke` 场景 5 实测拦住）。最终形态是「只开口、不改写时序」
  - 回归：同一份冒烟**改前 3 FAIL → 改后全 PASS**；#101 那五条留痕的级别一字未动

- **热表恢复流程的两条失败告警不再被默认留痕阈值静音**（#97 / PR #101）：`hotness restore FAILED`（`src/hotness-store.ts:393`）
  与 `hotness domain unavailable`（`:317`）改走 `warn`（`traceAt` 对 `warn` 不读阈值 ⇒ 配置弄不丢），默认阈值下即可到达用户侧；
  四条状态迁移（`domain opened` / `restored` / `ready` / `busy, retrying`）**保持 `info`** ⇒ #98 建立的「健康进程 0 行」不受影响
  - 做法是加**可选级别参数、默认值仍是 `info`** ⇒ 其余 8 个调用点一字未动，`src/trace.ts` 未改，`lib/client.js` 未变（客户端面零影响）
  - 回归 `scripts/hotness-trace-level-smoke.ts`（5 场景，`test:smoke` 链长 **45 → 46**）：**三向都测**——失败必须在 warn、正常 boot 不得出现状态行（不许变吵）、`=debug` 四条状态行必须齐全（不许删信息）；脚本自己 `delete process.env.DSH_SUGGEST_GHOST_TRACE`（否则从设过 debug 的 shell 跑会假绿），并**分通道**捕获 warn/info/debug
  - 一条测试方法论（变异实测逼出来的）：**静态闸要钉默认值**——只数"显式传 `warn` 的调用点"的静态断言，对"把整组默认档翻成 `warn`"这种最省事、最糟的改法**完全失明**；补上"两个默认值必须仍是 `info`"才闭合
  - **未闭合的那半**（归 #88）：`domain unavailable` 运行时**不可达**（在无 `storageDomain` 的栈上回调根本不跑、`restoreStatus` 停在初始值、5s 兜底也被 `pending` 判断挡掉）⇒ "这组宿主根本没有持久层"在默认阈值下**仍然看不见**；同族的 `dirty cap cleared`（未就绪期间静默丢累积）也未提级

- **HMR 事务内写失败退化成微任务紧循环（2026-10-22 事故：tee 日志 23 GB、事件循环卡死）**。
  现场链路：client 一条 `pull` 写进 `_ops` → 内核在 settings 写入事务里就地 emit
  `settings/document-updated`（`dsh-settings/lib/index.js:435`）→ 宿主的 `consumeOps` 回调整个跑在
  HMR 事务内 → 应答 pull 要推 `_hot`（历史环/热度）→ 被 `HMR transactions cannot be nested` 拒 →
  #57 拆分后的失败分支把载荷放回 `pendingHotPayload`，`.finally` 见热度槽非空**又立刻
  `flushPush()`**。事务内的拒绝是同步零副作用的 `Promise.reject`，于是「失败 → 重排 → 再写」全在
  微任务里打转：事件循环拿不回控制权（timer / I/O 全饿死），每圈还打一行 `hot write refused`。
  **为什么以前没撞上**：拆格之前失败分支不把载荷放回 `pendingPushPayload`（只入补写队列），
  所以 `.finally` 的续写条件不会成立；拆格给热度格加了「放回」却没给它独立的出口，才把
  微任务链闭合。**为什么 `_ops` 一直留在盘上**：同一个事务里那次「消费后清空」也被拒，只是
  进了补写槽——而紧循环让 500ms 的泵永远轮不到。
  - **`.finally` 只续写建议格**（`pendingPushPayload`）。热度格被拒后**不再**立即 re-flush；
    载荷留在槽里，由事务外锚点 `drainDeferred` 新增的 `drainHotFromPump` 补写。
  - **热度格补写有界**：新增 `HOT_DRAIN_MAX_ATTEMPTS = 3`（每次失败计数，到点丢弃 + 放开
    `lastHotFingerprint`，下一次状态推送重建一份**当前**快照）。它不共用 `deferred` 的两槽：
    热度是整份快照、无 CAS 语义，但同样只能从事务外写，且不该和「用户刚等的东西」抢锁。
  - **在途更新不倒退**：失败放回/泵失败放回都只在槽空着时做——写入期间若已排进更新的热度，
    旧字节不许盖新状态。
  - **留痕有界**：`hot write refused` 从无条件 `traceOps` 改成 `traceFault`（同类第一条 + 每
    20 条带计数）；泵内失败按 `deferred-hot-*` 分 kind，到上限留 `hot-drain-exhausted`。
  - **顺带修 `after=` 失去信息量**：#57 重构把 `pushStartedAt` 的赋值弄丢了，被拒留痕里出现过
    `after=1792631248119ms`（从 epoch 起算）。现在 `pushToClient` 进入合并缓冲时赋值。
  - **回归**：新增 `scripts/hmr-write-loop-smoke.ts`（11 组，A1–A6 / B1–B5，已进 `test:e2e`
    构建之后）。A 组复刻事故原路径（事务内 pull）并断言：留痕 ≤ 40 行、**夹具侧确有 `_hot`/`_ops`
    写落在事务内被 nested 拒**（下界，防止「这一拍不脏/写成功」式假绿）、`hot write refused` 1–2 次、
    `after=` < 10s、`_ops` 被事务外泵清成 `null`、`_hot` 落盘且历史环含本会话那句话、事务外写 ≤ 8 次。
    B 组把所有宿主写入都拒掉（锁超时）后**数写面而不是数被节流的日志**：`_hot` 写入次数必须等于
    `1 + HOT_DRAIN_MAX_ATTEMPTS`、再等 1.6s 不得有新增、`hot-drain-exhausted` 的 `attempts=` 必须等于
    上限、总留痕 ≤ 120 行、2.2s 等待按时结束（timer 没被饿死）。脚本自带 2000 行保险丝（越过即
    `exit 99`），修复前构建下它 **339ms 触发**；修复后整场峰值 17 行。
    `scripts/deferred-writes-smoke.ts` 补三条静态守卫：`.finally` 里不得出现「因热度槽再 flush」、
    热度补写必须走 `drainHotFromPump` 且引用 `HOT_DRAIN_MAX_ATTEMPTS`、`pushStartedAt` 必须在
    `pushToClient` 入口（no-dirty 早退之前）赋值

- **客户端类型检查基线里 18 条是同一个 bug 的产物**（#34）。`src/client/index.ts` 里 `_push` 的解析
  结果声明成 `let pushed: {…} | null = null` 再用 `as typeof pushed` 断言，而 `typeof` 在该处取到的是
  **已被窄化过的 `null`**，于是每个 `pushed?.x` 都报 `TS2339 … on type 'never'`。改成具名
  `type PushedPayload` 后这 18 条整片消失：`tsc -p tsconfig.client.json --noEmit` 从 **41 条降到 23 条**，
  本次改动**新增 0 条**。即 #34 正文里的「基线 40 条」应重新表述为「约 23 条真错 + 18 条同源假错」，
  清零路径因此短了一截。诊断配置仍未开 `allowImportingTsExtensions`（本包 NodeNext 相对导入必须带
  扩展名，每新增一个 `src/client` 下的文件就多一条 TS5097），所以本轮的客户端判据**折进既有文件**
  （`accept-guard.ts` / `completion-align.ts` / `inline-arm-policy.ts` 末段）而不是新增 4 个文件；
  是否开该选项归 #34 定

- **净化链的判据显式分成「只看前缀能定论」与「只能在终帧定论」两组**（#37）。这是为将来的逐帧呈现
  做的前置：现有六个净化函数里至少 6 处判据依赖**结尾**或**总长**（围栏尾行、尾引号、尾随空白、
  `>200`、尾问句、`<40` 与「草稿 ×3」比值、回声窗口按全长算、`maxChars` 词边界截断），中途看前缀
  判不出来，于是**中途放行 ≠ 终态放行**。现在 `src/sanitize.ts` 模块头有两张带行号的表
  （表 A prefixSafe 六条、表 B finalOnly 九条，26 个 `L行:标记` 锚点由新冒烟逐条核对，改代码不改表
  就先红），六个对外函数只做命名化拆分，**链序与常量一字未动**
  - 新增导出 `prefixSafeClean(text, draft, maxChars)`：finalOnly 判据一律不判，改成「把可能被终态
    改写的最短尾段扣住不输出」——**只会让文本晚一帧出现，永不撤回已显示的字符**
  - `src/inline.ts` 补链序/分组注释，并预留出口 `sanitizeCompletionFrame()`（**未接进宿主投递**）
  - 行为不变的证据是差分参照而不是既有冒烟：把 #37 之前的六个函数逐字抄一份，对 3286 条输入 ×
    全部 `maxChars`/草稿组合断言完全相等（含整条 `sanitizeCompletion` 链）；单调性 1,535,356 帧 /
    124,936 个终态 **0 违规**，另加两条活性断言防止「每帧返回空串」把单调性白骗过去；变异测试证伪
    三条（帧上改跑 `cleanSuggestion` → 单调性红、退化成空串 → 活性红、终态 `0.3` 改 `0.5` →
    差分参照红）
  - 三类反例已被冒烟钉住「当前会被误放行」：围栏尾行误剥（帧 `x```keep` → `"x"`，而终态是
    `"x```keepmore"`）、`>200` 与「草稿 ×3」中途放行、回声窗口按总长误判（帧 `"xyabc"` 根本不是终态
    `"xy def gh ij kl mn op"` 的前缀，`prefixSafeClean` 同帧给 `"xy"` 扣住）
  - 顺带修正 `src/sanitize.ts:242` 与 `src/inline.ts:102` 两处既有注释笔误（写「× 5」而常量是 3），
    只动注释

- **中文会话里蹦出英文建议**（三处修，缺一不可）。根因是一条链：语言推断被喂了「按 UTF-8 输入预算裁剪
  后的转录」→ 回退证据用了**原文** → 推翻先验用的是**绝对阈值**。默认 `maxInputBytes=4096` 下，「长中文
  助手回复 + 几条短用户消息」这个最常见组合会把 `我合并了` / `我重启DSH了` 整批挤掉，只剩一条纯 URL；
  `stripNoise` 把 URL 删空后触发「回退到最后一条 assistant」，而中文调试报告里的标识符、`IP:端口`、
  Markdown 表格把 `latinScore` 顶到 195，越过 `uiLocaleWeight(100)`，于是那条本为「用户持续用英文推翻
  界面语言」设计的覆盖判据被**助手文本**触发。反直觉之处在于：只有 `zh` / `ru` 界面会翻车（`en` 或无 UI
  先验走不到那个分支，同一份转录反而判出简体中文）。实测复现于 `session-47dc0add…` 回合 22，判出的英文
  建议即 `yes, go ahead and change that line`。

  - **① 证据窗口与输入预算解耦**：`buildTranscript` 额外给出未经裁剪的 `evidencePairs`（排除合成的
    `[Earlier context summary]` 伪 user 对），suggest 与 inline 两条路径的语言判定都改用它；送给模型的
    `pairs` 一字不改 → token 成本与裁剪行为零影响。顺带给证据文本加 `EVIDENCE_TEXT_CAP_CHARS=4000`
    上界：证据不再由输入预算兜住，得自缚一个界，防用户粘贴的巨型日志把 `stripNoise` 的正则成本放大成
    整轮瓶颈
  - **② 覆盖判据加 `fromAssistantFallback` 门控**：助手文本不代表用户，无资格推翻 UI 先验
  - **③ 绝对阈值改相对比较**：`latinScore > uiLocaleWeight` → `latinScore > cjkScore`（该语言侧含先验
    的总证据；西里尔分支同理）。单条消息得分上限 60×6=360，绝对阈值 100 等于「去噪后拉丁占比 >27.8%
    就翻」，而「中文但混满路径与仓库名」的任务提示词占比普遍 52%-61%——**做完 ①② 之后这批仍全被判成
    英文**，因为那时证据已是真人消息、② 的门不再拦。`uiLocaleWeight` 由此回归单一职责（只是该语言侧的
    加成），与设置页文案「值越大越倾向界面语言」一致

  38 个真实会话末回合复算（判 English 的数量）：**线上 14 → ①② 10 → ①②③ 0**。① 单独只救回 6 条，
  还会打破 2 条本来靠「裁剪 → 回退到中文助手简报」歪打正着判对的会话；③ 把这 2 条一并收回。边界探针
  确认覆盖判据没被改成死代码（三条长英文提示仍判 English）。同源缺口**未**在本次处理：停顿续写的草稿
  本身仍不参与语言判定（中文会话里打英文草稿会被判成中文续写），`src/generate.ts` 的注释已改为如实说明。

  回归：`scripts/suggestion-language-smoke.ts` 用例 11–17（11/12 钉 ②、14/15 钉 ③，四例在对应修复前
  实测均返回 English；16 摘自语料 A，17 是英文探针），新增 `scripts/language-evidence-smoke.ts` 端到端
  钉 ①（修复前实测 TypeError），两者均已入 `test:smoke` 链（现 27 项）

### 日志

- **留痕默认静默：健康进程从 9294 行降到 0 行，只有告警/错误到达用户侧。**
  此前所有常态留痕（`push landed` / `hot push landed` / `ops consumed` / `fiber=N …` /
  已被补救的 `HMR nested` 拒绝等）都走 `console.log`，用户开着终端或看
  `~/.dsh/dsh-web.log` 时，这些行把真正需要看的东西埋掉了。实测一次健康长跑：
  **9294 行 / 单一实例**，其中 59% 是「一切正常」的确认心跳与「已成功补救」的中间态。

  新增 `src/trace.ts` 做分级投递（**不是**删日志）：

  | 级别 | 默认 | 内容 |
  |---|---|---|
  | `warn` / `error` | **永远打印** | 真故障、补救失败、丢数据；不受任何开关影响 |
  | `info` | 静默 | 状态迁移（apply、fiber 就位、域开关/恢复） |
  | `debug` | 静默 | 心跳与中间态 |

  开关：`DSH_SUGGEST_GHOST_TRACE=debug`（全量）/ `info` / `warn`（=默认）/ `off`。
  未设或无法识别一律等于 `warn`。**默认静默用 `console.debug` 实现、不 `return`**，
  所以信息没被删掉，开 `debug` 能原样拿回全部留痕（实测启动 0 行 ↔ debug 档 5 行）。

  几处判据（都是实测定的，不是偏好）：

  - `HMR nested` 拒绝 / `ops-clear-nested` / `hot-write-refused` / `deferred-wait` ——
    **已入补写队列、会被补写**的中间态，降 `debug`。实测 953 次 nested 拒绝对应
    960 次 deferred 落地、**0 次耗尽**，它全部被补回来了。真补救失败走
    `dropped reason=attempts-exhausted`，那条仍是 `warn`。
  - `ops-clear-landed`（成功清空）、`completion-inflight-extends`（草稿变长）、
    `completion-aborted`（用户中断）——正常出口，降 `debug`。
  - 完成链 7 个出口逐个标了 `level`，不再靠「默认 warn」兜底：
    `timeout` / `failed` 是 `warn`（真挂住 / 真失败），其余五个是 `debug`。
  - `traceFault` 改成 level-aware（默认 `warn`）——否则分级会**连故障一起静默**。

  配套：12 个靠抓 `[ops-trace]` 文本断言的脚本补了 `console.debug/info/warn` 捕获
  （只挂 `console.log` 会把「打到别的流」误判成「留痕没出现」），并在加载插件前
  显式开档——**测试自己开档，不改生产默认**。

### 度量

- **`pull-ack-split` 的归类名把「宿主写了凭证」说成「客户端确认了」**（#91 落地后 16:20
  自查，同一份表我先信了一遍）。原判据只是「窗口里出现过一笔带 `ackSession=<本会话>` 的
  落地写」，那是**宿主的写**；从它到「客户端停止要账」中间隔着三件这张表**看不见**的事：
  事件有没有到达那一页、那一页的 `frames.accept` 有没有把整条载荷丢掉
  （`docs/pull-ack-investigation.md` 待办第 4 条，明确标注未验证）、以及**这条 pull 是不是
  同一个页签发的**——`_ops` 里没有页标识，两个页签各 pull 同一会话一次，会被宿主侧
  `PULL_REPEAT_TRACE_EVERY` 的连续计数串成「一个阶梯跑满」。改名
  `凭证已落地(≠已确认)` / `窗口内零凭证`，并把三条不可见写进文件头与表尾读法。
  - 顺带撤掉一条我自己算出来的**假数据**：想用「凭证落地时刻 vs pull 时刻」的毫秒滞后判
    「应答来晚了还是没确认」，做法是给没有 `at=` 的 pull 行取**后一个**锚点的时间——锚点稀疏时
    它给出 1,164,316ms 这种荒谬值（≈19 分钟），说明量法本身不成立。**这份数没有进任何结论**，
    留在这里是因为「算出一个大数」比「算不出来」更容易被当成证据。
  - 表的新读数（窗口 = 补键后，覆盖率 6%）：**17 个会话全部有凭证落地，零凭证 0 个**。也就是说
    这一窗口里 B（字段缺席）与 D/E（判重吞掉整笔）**都没在咬**——与那条待验证假设一致：本进程
    热表因 #89 的 `restore FAILED` 从 0 重新累积，每次 pull 的热度快照都在变 ⇒ 跨会话指纹必然
    不同 ⇒ 每轮都写。**可证伪的预言**：等热表稳定（或重启后 restore 成功、`tableSize` 恒定），
    「零凭证」那一档应当回来；回来之前不许说"D/E 不是主因"。

### 修复

- **`open()` 成功到注册释放钩子之间有一段可以抛的窗口，踩到就把域名永久占死**
  （2026-10-23，用户选了「先查 storage domain 泄漏」）。现场：live 进程 42 行 `apply called`、
  `hotness domain opened` **0 行**、`hotness restore FAILED` 若干，而盘上
  `~/.dsh/storages/suggest_ghost_hotness.json` 仍有 2000 条 / 570KB —— 也就是**这个进程的持久化
  是断的**，每次挂载都从空表重新累积（现场 `tableSize` 从 0 涨到 14），#88 想防的「共 0 条」
  症状在真正意义上发生。
  - **先杀死的是我自己的假设**。我原来写成「宿主 partialReload 不回收旧 fiber 的 `ctx.effect`
    disposer（与 #17 僵尸 root 监听同族）」，两条实测把它推翻了：
    ① 沙箱（`dev-sandbox --watch` + 真改 `lib/` 内容触发一笔干净重载）的顺序是
    `ready → hotness domain closed released=1 → apply called(新 mtime) → opened attempt=1`
    ⇒ **disposer 会跑，而且跑在新 fiber 重试之前**；
    ② 补上「进入即留痕」的 `close requested` 之后 live 依然 0 行 —— 不是钩子跑了没输出，
    而是**那个持有者根本没有钩子可跑**。
  - **根因是顺序，在本仓这一侧**：`open()` 一返回，名字就归本 fiber 所有，而旧实现要等
    读完表、解析完 record、合并进活表之后才 `ctx.effect(() => close())`。中间任何一步抛
    ⇒ 被外层 catch 接住、降级成「staying in-memory」⇒ 域名被一个**无人认领**的句柄永久占住。
    宿主那侧的释放语义是对的（`dsh-storage-domain/lib/index.js:385-386`：构造 Domain 时把
    `domains.delete + reserved.delete` 作为 `onClosed` 传入，`close()` 幂等）。
  - 修复（**只改注册时机；状态机 / 发布口径 / `ready` 时机一字未动**）：`open()` 成功后立刻
    `domain = opened` + `ctx.effect(..., 'hotness domain close')`，再做任何可能抛的事。带名字
    注册是为了让诊断面认得出是谁挂的钩子，也让测试能只挑自己那一个。
  - 补的留痕（三条，都是这次调查的仪器）：`fiber=<n>` 前缀（42 行一模一样的 `apply called`
    之间分不清「谁开的、谁关的、谁卡住」；序号在模块顶层，partialReload 会重新求值模块，
    所以它是**每模块实例**递增，跨重载配对要连 `mtime` 一起看）、`close requested owned=…`
    （进入即打：上一行 `closed` 在 `finally` 里，「一次都没出现」对「没跑」与「跑了但卡在
    flush/写链」两种成因同形）、以及修正 `HOTNESS_OPEN_RETRY_MS` 上方那段引用旧探针读数的
    时序注释（当时 `close()` 那侧没有任何留痕，那个先后关系**测不准**，不该继续当依据引用）。
  - 回归：`hotness-reload-restore-smoke` 4 → **5 组**，第 5 组两半都要过（钩子已注册 **且**
    跑完后名字真能腾出来——只断言前者会放过「注册了但 close 坏掉」）。**变异自证**：把
    `domain = opened` + 注册挪回恢复之后 ⇒ 只有第 5 组红、其余四组全绿，rc=1。
  - ⚠️ 这条回归写了三版才真红过，两版都是**夹具自己的错**，记下来免得下次再犯：
    ① 夹具把 `d.table` 永久替换成抛错，而宿主 `runClose()` 内部也要取表 ⇒ 连 `close()` 都被
    夹具弄坏，测的是夹具不是产品；改成只炸第一口、把真实实现留给 close。
    ② cordis 的 `ctx.effect(factory)` 是**注册当场调用 factory、拿返回值当 disposer**；
    第一版收的是 factory 本身，于是「跑钩子」只是又跑一次工厂、`close` 一次都没被调用，
    把正确的产品代码读成「注册了却腾不出名字」。
  - **live 那个已经卡死的持有者不会自愈**：它产生于新留痕装上**之前**，所以「它是没注册钩子」
    还是「注册了但 disposer 没跑」**已经无法证实**——能证实的只有「新代码里这段窗口不存在了」。
    要清掉现场那个，要么重启进程，要么另做「重试到上限后经 `facility.get(name)` 认领那个无人
    认领的句柄」的兜底（宿主把该方法标为 diagnostic surface，属另一条设计取舍，本轮不偷偷做）。

- **热重载不再把"没恢复成的空热表"当权威发布**（#88）：宿主侧插件被 HMR 热重载时，`dsh-storage-domain`
  的**同名域独占**会让新 fiber 的 `open()` 直接被拒（`domain 'suggest_ghost_hotness' is already open`），
  旧实现是 `catch` 一把抓住就 `settleReady()` ⇒ `ready=true` 且表是空的 ⇒ 卡片显示「共 0 条」，而这份空表
  还会被当权威写进 `_hot` 格（**症状与"数据被清了"完全同形，实际盘上 2000 条一条不少**）
  - `open` 被拒改为**有界重试**（150ms × 40 ≈ 6s，每轮 await timer —— 沿用 23 GB 日志那次的护栏口径），
    到上限才降级
  - 新增**三态 `status`**：默认 `unavailable`（没有恢复流程在跑 ⇒ 内存态就是权威、格子照发；`pending`
    只能由"真的拿到 facility"进入，否则无存储域的组合会把格子**永久扣住** —— 这条默认值是被
    `payload-split-smoke` 的 4 组红教回来的）；拿到 facility 才 `pending`；成功 `restored`；放弃 `unavailable`；
    另有 5s 兜底（`unref`）防 `pending` 卡死
  - **`pending` 期间不写 `_hot`**（闸门在 `src/index.ts`），被扣住时打 `hot push withheld`
  - **恢复流程全程正面留痕**：`hotness domain opened attempt=N` / `hotness restored n=N tableSize=M` /
    `hotness ready dirty=N restored=bool`，以及 `domain busy, retrying` / `restore FAILED` / `domain unavailable`
    ⇒ 上线 4 分钟就在生产环境抓到了真因（`busy, retrying` ×40 → `restore FAILED`），此前它是静默的
  - 脏上限那条护栏不再静默：清空保留，但留痕带 `n=` 与累计 `clears=` / `droppedTotal=`
  - 回归：`scripts/hotness-reload-restore-smoke.ts`（同文件**改前 4 红 → 改后 4 绿**，已接进 `test:smoke`，
    44 → 45 项）；夹具只假在"open 被拒"这一层，重试/状态/留痕/上限计数全是被测真代码

### 修复
- **宿主留痕仍占满终端：一次数行数的复算 + 两处形状修正**（2026-10-23，用户「你看看现在
  这个插件依然有很多的日志」）。`~/.dsh/dsh-web.log` 665 行里本插件占约 600 行，按形态数：

  | 留痕 | 行数 | 这次动没动 |
  | --- | --- | --- |
  | `ops consumed: pull …` | **229** | 加同会话重复闸（`#1` + 每 5 条一行带计数） |
  | `push write refused …` | **107**（= 54 次被拒 × 2 行） | 合并成一行 |
  | `hot push landed via deferred pump` | 88 | 未动（见下面的「没动的三条」） |
  | `ops consumed: complete …` | 60 | 未动（三个 harness 按每 op 一行断言） |
  | `deferred push landed rev=…` | 54 | 未动（与上面 54 次被拒一一对应） |

  - **`ops consumed: pull` 的 229 行是同一句话的复读**：18 个会话、每个会话连着 **5 条**，
    正好是客户端一个完整的退避阶梯（`PULL_MAX_ATTEMPTS=4` + 首发），而**一个阶梯里只有
    第 1 条前后有写落地**，后面 4 条宿主一个字节都不写（按格判重：载荷内容没变）。中间
    那 3 条在宿主侧的动作逐字相同 ⇒ 判据从「每条 pull 一行」改成「同会话连续重复只留
    头尾」，闸门本体抽成纯函数 `src/trace-gate.ts` 的 `stepRepeatTrace`（与客户端
    `stepReasonGate` 同族）。**重复变成报文里的计数而不是静音**（#17 的口径）：
    `[pulls=5：客户端未确认对账]` 这一行比原来 5 行更好读，而 `#1` 无条件放行 ⇒ 三个按
    「每 op 一行」断言的 harness 载体不丢。
  - **一次被拒打两行**（54 次 = 107 行）：`traceOps` 那行带 `after=…ms`（#39 时长合法性
    断言要它），`traceFault` 那行带 `kind #N` 计数桶，两行说的是同一件事。合并进
    `traceFault` 一条，两个要件都保住（`carriedCompletion=1 after=…ms` 进报文、
    `every=1` 继续不节流——带续写的丢弃恰恰不能等 50 次才记，#15 的教训）。
  - 回归：`trace-gate-smoke` 从 14 组加到 **20 组**（量纲锚点 `PULL_REPEAT_TRACE_EVERY
    === PULL_MAX_ATTEMPTS + 1`、一个阶梯 5 条 ⇒ 2 行、`every=1` 的**变异自证**回到 5 行、
    key 变化必开门、229 行现场回放 ≤ 一半、以及「`ops consumed: pull` 字面串在宿主源码里
    只许出现一处」）。最后这条是本轮**自己踩出来的**：`hot-throttle-smoke` 用
    `indexOf('ops consumed: pull') + 700` 定位应答让路那段，我把这条串写进注释 ⇒ 锚点落到
    注释上、判据空转；固定字符窗本身也是同一类脆断（新留痕行让 `hotNow` 刚好滑到 702
    字符处），已把那处改成「留痕行之后的**第一笔** `pushToClient`」的语义锚点。
  - **没动的三条，因为它们不是留痕问题**：`hot push landed via deferred pump`(88) +
    `deferred push landed`(54) 是「即时写被 HMR 事务拒绝 ⇒ 由事务外泵补写」这条链的**成功**
    半边，压掉它们就把 #15/#18 的验收证据一起压掉；真正的上游是**应答写建在事务内**
    （每次 pull 应答先被拒、再等 500ms 泵 + 0.2~1.6s 写，客户端因此必然打空重试）与
    **pull 的应答确认契约**（客户端只认 `historySessionId === pending.sessionId`）。
  - **现场复测（宿主 15:01 热重载后的窗口，389 行）**：旧的第二行形态 **0 条**；`pull` 行
    64 条里 29 条带计数 ⇒ 同一阶梯的复读确实被压掉了（换成旧形态约 180 条）。但**总行率
    没降**：同一窗口里 `hot push landed via deferred pump` 57 + `push write refused` 52 +
    `deferred push landed` 52 = 161 行，全在「即时写被事务拒 → 泵补写」那条链上。本轮只把
    日志形状改对，没把噪声源关掉——这话说在前面，免得下一轮又按「降噪」去找新闸。
  - 上游三条已由 `scripts/pull-ack-smoke.ts`（六场景 22 组 + 变异对照）与
    `docs/pull-ack-investigation.md` 钉死，**都成立、互不蕴含**：
    **B** `ctx.sessions.get` 只认 `enter()` 过的活会话（侧栏/懒恢复的查不到）⇒ 应答里
    `history` 与 `historySessionId` 两键一起缺席 ⇒ 按现判据永不收敛；
    **D/E** `hotSigOf` 的 `historyKey` 把「无环」与「空环」都折成 `∅` ⇒ 两份应答指纹逐字
    相同 `<HOT>∅<T>0<HIST>∅` ⇒ **换会话一个字节都不写**（B 缺的是载荷字段，D/E 缺的是那次写）；
    **F** #89 的 `hotUsable` 在恢复 pending 期把**整格** `_hot` 扣住，而 ack 的 `history`
    就住在这格。修法是最小契约的两半（载荷里带会话身份 + 判重认这个身份，pull 应答绕过按格
    判重）——「只做一半」已被变异实测否掉：M2 单独只红 B、M4 单独只红 E。三条各自是行为
    改造，不在本条偷偷做；本轮让 `pulls=5` 先当上游问题的现场计数器。

- **落地留痕补 `hasHistory=` / `ackSession=`，把「三条成因各占多少」变成可算的数**
  （2026-10-23，用户选的第一步：先量出来再动契约）。上一条目自己写了「三条成因在日志里
  同形」，这条把那句话变成可判据：`hotBytes=` 分不出「2000 条热度但没带对账凭证」与
  「什么都没带」，所以四行落地留痕（`push landed` / `hot push landed` /
  `deferred push landed` / `hot push landed via deferred pump`）各补两个键，读的是
  **落盘那串字节**而不是闭包里的意图（`src/trace-gate.ts` 的 `hotAckFields`）。
  - **必须是三态不是布尔**：`1` 带凭证（含**空数组**——客户端判据是 `Array.isArray`，
    空环同样可以确认）、`0` 这格写出去了但没带（场景 B）、`-` 这一笔根本不含热度格
    （`cells=push` 与永远单格的补写）。布尔会把 `-` 吞成 `0`，「这一笔没带热格」就伪装成
    「带了但没历史」——`trace-gate-smoke` 新增一条专门的**变异断言**把这件事钉住
    （14 → 20 → **23 组**）。另两条断言钉「正文里出现 `"history":[` 不算带凭证」（靠 JSON
    转义把键位与正文分开）与「正文伪造 `ackSession` 命不中」，否则统计可被内容污染。
  - `scripts/pull-ack-split.ts`：把每个会话的 pull 与「有没有一笔写带走 `ackSession=<本会话>`」
    join 成占比表。**它的第一版是我自己错的**：按整份日志统计 ⇒ 22/24 个会话被判成
    「D/E 整笔被吞」，而真实原因是那 593 条落地行来自补键**之前**、它们的 ack 根本没法看见
    ——**缺席被当成了证据**。现在统计窗口从第一条带键的落地行起算，并把窗口外的量单独报成
    覆盖率。这条正是本仓那条口径的现场版：判据变瞎要靠自己注入进去验，不是靠数行数。
  - **现场首测（16:0x 宿主热重载后，覆盖率 1%，还不能给占比）**：窗口内 4 个会话
    7 行 pull，**全部** `A 可确认`（`hasHistory=1 ackSession=<本会话>` 各 1/3/1/6 笔）；
    `hot push withheld` 窗口内 0 行。探针另测到一条**机制串联**：同一进程里先 pull 一个
    空环会话（写出 `hasHistory=1`）、紧接着 pull 一个解析不到的会话 ⇒ 后者**一行落地都没有**
    ——B 的应答被 D/E 的判重吞掉了，两条成因在真实进程里是串联而不是并列。
  - 因此记一条**待验证的假设**（不是结论）：D/E 的可见度可能取决于热表是否在变——本进程
    热表从 0 重新累积（见 #89 那条 `restore FAILED`），每次 pull 的热度快照都不同 ⇒ 指纹必变
    ⇒ 每轮都有写；而旧日志里 `tableSize=2000` 恒定那一段，跨会话指纹逐字相同 ⇒ 换会话零写。
    验法：等窗口攒到 ≥50% 覆盖率再跑一次这张表，并对 `tableSize` 恒定/在涨两段分别统计。
    占比出来之前，"哪条是主因"不许写进任何结论。

- **设置卡两个「最少输入字符」同名，用户与排障者都读错了对象**（2026-10-23，用户指出
  「一个 3 一个 4，你看不到吗」——我上一条回复把它误诊成「3 没保存」）。卡片里
  `historyMinChars`（历史前缀补全阈值）与 `inlineMinChars`（停顿续写阈值）共用 label
  「最少输入字符」，分属两个 section 各出现一次；用户存的 3 是**历史补全**那个（profile 里
  `historyMinChars: 3` 一直在，保存成功过），续写仍按默认 4 判定——「我重新」3 字不触发的
  真正解释。修法：label 带模式名（「最少输入字符（历史补全）/（停顿续写）」），hint 同步写明
  「两者各自独立」；README 表格跟着消歧。上一条「3 从未写进 profile」的诊断**只对了一半**
  （`inlineMinChars` 确实不在盘上，但那是用户没改过它，不是保存失败）——保存静默失败的
  修复本身仍成立（冲突是常态，空 catch 是真实缺陷），但触发这次排查的现象另有其人，记在此处。

- **设置卡保存静默失败：「最少输入字符 = 3」从未写进 profile**（2026-10-23，用户报「停顿后
  补充没生效」时顺带挖出）。`remoteSettingsScope.set` 是**单次 mutate + 空 catch**：宿主每
  秒数笔 `_push`/`_hot`/`_ops` 写顶 revision，卡片拿的 revision 发出时几乎必然过期 ⇒ 冲突
  拒绝 ⇒ 被 catch 吞掉（注释还写着「宿主随后推来的事件会带回真值」——带回的是**旧**真值，
  用户以为存上了）。现场证据：profile 的 config 段里根本没有 `inlineMinChars` 键，宿主一直
  按默认 4 判定，用户 3 字的草稿因此不触发。
  - 修复：set 改**冲突重试环**——每轮现取最新 revision（闭包变量由 document-updated 刷新）、
    与 `_ops` 写共用同一份预算/退避（`opsConflictRetryAllowed` / `opsConflictBackoffMs`，
    边界不写第二份）；非冲突拒绝与预算耗尽都 `console.warn`——设置保存是低频显式动作，
    「没存上」必须可见。
  - 回归：`ops-write-verify-smoke` 新增 5 钉静态守卫（async 重试环 / 两条 warn 串 /
    共用边界 / 现取 revision），剥注释后查码（删码留评会假绿，先堵上）。

- **「幽灵永不出」的最终根因：HMR reload 后 root 监听器不随旧 fiber 回收，僵尸 handler
  抢事件并在 inactive context 上抛穿**（2026-10-22 live）。链路：`settings/document-updated`
  必须监听 root（cordis 事件只向上传播），而 loader 的 `partialReload` **不会**回收旧 fiber
  经 `root.on` 挂上的 handler（probe 实测：手动 `fiber.dispose()` 会回收，reload 路径不回收
  ——两条路径语义不一致本身就是上游问题）。今天 28 次重载后，每条 `_ops` 写入被**最早的
  僵尸**先消费：它的 `lastOpsPayload` 守卫是旧闭包、判不出「已被新 fiber 消费」，走到
  `handleComplete → ctx.sessions.get` 抛 `cannot get required service "sessions" in
  inactive context`，批次就地中断——`hotness ops applied`/`_ops cleared`/一切 settle 行
  消失、`_ops` 滞留盘上、新 fiber 永远收不到 complete。现场签名：`ops consumed: complete`
  之后**没有任何后续行**。
  - 修复：`eventCtx.on(...)` 的 **off 接住并挂进 `ctx.effect` 的清理**（effect disposer 在
    reload/dispose 两条路径都跑）；handler 里的 `consumeOps` 包 **try/catch + `ops-consume-threw`
    留痕**（毒丸不许炸穿事件分发，也不许静默）。
  - ⚠️ **修复只约束新注册的 handler——已经挂上 root 的僵尸只能靠重启宿主清除**。这就是
    「需要我重启 DSH 不」这个问题在 20:20 之后的正确答案：**要**，一次。
  - 回归：`deferred-writes-smoke` 静态守卫（off 接住 / effect 清理 / try-catch / 留痕四钉）。
    行为级 harness 做不了——probe 证明「手动 extend+dispose」与 loader reload 的 inject
    调度语义不同（前者会让后续 fiber 的 inject 永不触发），拿它当「reload 的等价类」会测
    一个不存在的行为。**假设有据可查比有脚本更重要**，这条边界记在这里。
  - 上游反馈：`docs/upstream-feedback-settings-proxy.md` 补第三条诉求（root 监听的
    reload 回收语义与 dispose 对齐）。

- **连打期续写永不出结果（`completion generated` 整段为 0）——单飞抢占改成前缀豁免**
  （2026-10-22，用户报「输入词汇没有任何幽灵文本」）。旧行为：每条新 `complete` 无条件
  `abort()` 同会话在途生成。实测一次续写生成要 **5~10s**，而 `inlineDelayMs=100` 下连打时
  每 1~3 个字符就来一条新 complete ⇒ 在途生成**永远**在出结果前被中止——live 现场
  `completion generated` 自 17:30 起为 0，只剩 `preempted`/`aborted`。CHANGELOG 早前预言的
  那条（「若 preempted 暴增而 generated 未涨，应回调」）成真；**修的不是延迟值，是抢占判据**：
  - `decideInflightPreemption(inflightDraft, draft)`（纯函数，`src/completion-gate.ts`）：
    草稿只是**变长**（用户在追加）⇒ `keep`——让在途那份对着旧草稿跑完，客户端 #33
    「边打边等」的对齐判据本来就接受 `payload.draft` 是当前草稿的前缀，结果由对齐取舍；
    草稿**非前缀**变化（删/改/替换）⇒ `preempt`（旧行为）；在途草稿读不到 ⇒ `preempt`
    （宁可多中止一次，不让「判不了」变成「永远 keep」）。
  - `handleComplete` 接线：`keep` 时不 abort、不另起（单飞不变：至多一个在途），并留
    `completion skip: draft only grew`（traceFault 每 20 条——这条 complete 被消费但不产生
    生成动作，#17 教训：不许静默）。`completionInflightDraft` 与 pending 槽配对记录发起时
    的草稿；settle 后残留串永不参与判定（读方先查活 controller）。
  - 为什么冲突风暴期间没暴露：并发丢包**顺带节流**了 complete（丢掉的不会抢占）；队列把
    投递修可靠之后，「每击键必达 ⇒ 每击键必抢」的饥饿才显形——本条是上一轮修复的**直接
    后果**，记在这里是为了不让下一次「修好一条链、引爆另一条」再写成意外。
  - 回归：`completion-pipeline-smoke` 新增 2 组（判据穷尽 keep/preempt 边界 + 接线在场），
    现 43 组。另注：`我重新` 只有 3 字，低于 `inlineMinChars=4` 的触发阈值——那是设计，
    用户可在设置卡调低阈值；本条修的是**够长之后依然不出**的那一半。

- **`--cleanup` 现在能清掉「工作区在沙箱目录之外」的残留**（#83）：原先只认 `<home>/ws` ⇒ 历史遗留的
  `~/dsh-sbx-<entry>-ws` 或显式 `--ws` 指到别处时，它会**把残留报出来、然后删不掉** ⇒ 使用者看到
  「有残留」的报告配上「清理成功」的退出码，两者互相矛盾。现在三处一起补：建沙箱时把 `WS` 的实际值写进
  **沙箱目录**里的 `.dsh-sandbox-home`（写在沙箱目录而不是工作区里是关键：否则就成了「要先知道路径才能读到路径」）、
  枚举额外扫 `~/dsh-sbx-*-ws`、**每一处没删掉的东西都写明「这条命令不会删它，原因 X，删除方式 Y」**
  - 删除闸门与护栏**一条都没放松**：通配扫到的每一处都过同一道闸门（标记文件或空 git 仓签名 + 干净 + 无提交 +
    无远端 + 无凭据）⇒ 脏的/认不出的**不删、报出、退出码 1**。护栏拆成「判据（不退出）」与「断言（die）」两版：
    通配命中的一处不合格，正确反应是「**这一处**不删 + 报出来」，而不是让整条命令死掉（那样后面几处永远看不到）
  - `--residual` 与 `--cleanup` **共用同一份枚举与判定** ⇒ 逐行输出与退出码一致（只读模式只说「会删（`--cleanup` 时）」）

### 修复

- **HMR `partialReload` 在配置事务里重跑 `apply()` → 补写泵被毒化，pull 应答/续写/清空全丢**
  （0.7.1 现场，2026-10-22）。`drainDeferred` 的定时器在 `apply()` 的同步续体里建立、靠「建它时
  `AsyncLocalStorage` 的 store 是 undefined」拿到事务外锚点；但 agent 改插件源码、重建 `lib/` 会触发
  HMR 重载，**那次 apply 本身跑在配置写入事务里** ⇒ 新定时器继承 `store=true`，此后每笔补写都被
  `HMR transactions cannot be nested` 拒绝（现场留痕：`deferred push write refused again in the
  apply()-time pump`、`deferred hot push dropped reason=attempts-exhausted`）。后果不是日志（有界重试
  已经限住），而是**功能全断**：pull 应答、续写、`_ops` 清空都补不进去；客户端拿不到应答就反复重发
  pull，`_ops` 写入本身成功、revision 一路涨；再叠加客户端并发的 complete 写，就出现用户看到的
  `_ops write conflict retries exhausted` 与 `completion not shown: payloadDraftChars=-1`。
  - **建泵那一拍切出事务**：若宿主提供 `root.get('hmr').executing`（内核的 `AsyncLocalStorage`），
    用它的 `exit(cb)` 建 `setInterval`（`runOutsideHmrTransaction`，取不到就原样建，不依赖私有面）。
    实测同一沙箱的退路表：`executing.exit(() => 写)` OK、bump revision。
  - **兜底重建**：取不到手腕的宿主上，泵写拿到结构性拒绝即标记 `deferredPumpPoisoned`；下一次
    **可证明在事务外**的回调（`session/event`、任何即时写成功、`persistence.whenReady`）重建定时器，
    留痕 `deferred pump re-armed outside the HMR transaction`。**不在失败回调里重建**——那只会捕获
    同一个 `store=true`，再造一个同样失败的泵。
  - 回归：`scripts/pump-hmr-escape-smoke.ts`（5 组：有 `executing.exit` 时「事务内 boot 后第一次
    pull 就补写成功」，无需任何恢复事件）；`scripts/pump-rearm-smoke.ts`（7 组：无手腕时先毒化、
    会话事件重建、之后 push/`_hot`/`_ops` 清空全部真实落盘）。两条都进 `test:e2e`（构建之后）。

- **客户端 `_ops` 写在同页内自抢 revision，冲突预算被烧光、`complete` 丢失**。`writeOps` 是
  「describe 取 revision → mutate(expected)」CAS，而同一页有两条互不知情的写入源：每次输入停顿的
  `complete` 与会话切换/未应答重试的 `pull`。并发时 A 的 describe 与 mutate 之间被 B 插队；宿主每消费
  一次还会把 `_ops` 写回空值（revision 再 +1）⇒ 旧实现 3 次预算几乎必然耗尽，console 成组刷
  `_ops write conflict retries exhausted: expectedRevision=N ... now N+1`，`complete` 丢掉后就是
  `completion not shown`。
  - 新增 `src/client/ops-write-queue.ts`：**串行队列**（至多一个 describe→mutate 在途、FIFO）；
    `complete` 在排队中 **last-wins**（被取代者兑现 `false` = 未发送，在途不取消）；`pull` 不合并
    （每条核对账独立）；`run` 抛错该项 `false` 且队列继续。写面唯一入口 `writeOps(payload, kind)`。
  - 冲突重试从「立即重试、共 3 次」改成 **5 次 + 25/50/100/200ms 退避**（`OPS_WRITE_MAX_ATTEMPTS` /
    `opsConflictBackoffMs` / `opsConflictRetryAllowed`，两条冲突分支共用同一份边界）。剩下的冲突只来自
    宿主侧写入，退避给它让出落盘窗口。
  - **单项 8s 看门狗**（`OpsWriteQueue` 的 `itemTimeoutMs`）：串行化把「一条 RPC 永不兑现」从
    「丢一条写」升级成「整条通道卡死」（唯一在途槽被永久占住）。超时项判 `false`、放行后续；
    迟到兑现被丢弃、不翻转结果。代价是超时瞬间可能与迟到 run 短暂并发——迟到的是旧载荷，
    宿主按全等去重 + `seq` 单调 + pull 幂等，不产生错误状态。
  - 回归：`scripts/ops-write-queue-smoke.ts`（8 组：串行/FIFO、complete last-wins、在途不可取代、
    pull 不合并、异常续跑、退避序列与上限、重试边界、看门狗放行），接进 `test:smoke`。

- **`_hot` 被 clearOps 槽饿死的宿主侧活锁**（2026-10-22 live 现场，客户端「控制台一直刷」的
  第三个上游，比客户端两个问题更根本）。泵每 tick 只补一个槽，旧规则「热度格只有
  `deferred` 队列空着才轮得到」；而 pull 洪水（客户端每 200/400/800ms 重试 + 每次输入停顿
  的 complete）让 clearOps 槽**永远有下一条** ⇒ `_hot`（应答的历史环/热度）永不落地 ⇒ 客户端
  `historySessionId` 对不上 ⇒ `pendingPull` 判不出「已对账」继续重试 ⇒ 洪水由饥饿本身维持。
  循环的每一环单独看都「有界」，合起来是永不收敛的活锁——日志表现为同几个会话的
  `ops consumed: pull` 无休无止。
  - 修复：新增 `tryDrainHotPayload()`（判据：有写面、无在途写、槽里压着热度、合并窗口
    到期），调用点恰好 3 处——泵 tick 空窗 + pump push **与** clear 的**写成功 finally**。
    「写成功」本身证明当下上下文在事务外，搭便车是安全的；不要求队列空（那正是被饿死的
    条件本身）。**`drainHotFromPump` 自己的 finally 不加**——「失败重排 + finally 再写」就是
    上一次 23 GB 微任务紧循环的原始形状；`flushPush` 的 finally 也不加（它可能在事务内，
    搭上去等于烧热度预算并误标毒化）。
  - 回归：`scripts/hot-starvation-smoke.ts`（4 组；3 条 150ms 间隔的 pull 造出「连续两拍队列
    非空」窗口，断言 `_hot` 落地**前至多一笔**非热写——修复后 1 笔、旧规则 2 笔；变异自证：
    删掉两处 finally 搭便车 ⇒ S2 报红且其余全绿）。`scripts/deferred-writes-smoke.ts` 加静态
    守卫（调用恰好 3 处、`drainHotFromPump` 体内禁止出现）。两条都进链（前者 `test:e2e`）。

- **客户端留痕的「交替刷屏」**（2026-10-22，用户刷新后仍报"控制台在刷"的剩余来源之一）。#39 的
  理由闸只防「同理由连打」，对 `hot-cell-only ↔ suggestion-cell-changed` 这种**来回交替**每次
  都放行——宿主两格高频交替写时 `push-cell:` 黄线又成串。补第二把闸：`stepSlotEmit` 槽级冷却
  （同一 slot 每 5s 至多一行；冷却期内最新理由攒成 pending，冷却结束后下一次调用放行——
  **新理由不丢只迟到**，无定时器驱动）。`traceClear` 连 pending 一起作废。冒烟新增 4 组
  （交替 100 次只出 1 行 / pending 放行 / 5000ms 边界与 last-wins / 非 print 不产生 pending），
  `trace-gate-smoke` 现 14 组；写第一版时第 4 组当场抓到「`lastEmitAt: 0` 哨兵撞假时钟」的
  实现 bug（首次必打不能依赖时钟量级巧合，改 `null` 哨兵）。`ghost-frame-cell-e2e` 的
  push-cell 字面断言按新口径更新（<5s 的 harness 里只该看到 ≤2 行；「两种理由各自成立」
  的性质移交 trace-gate 的确定性假时钟断言，不是删断言）。

- **常态证据留痕降级到 Verbose 通道**（2026-10-22 第三次校准，用户「刷新后控制台还在刷」的
  最后一条；含一次**自我驳回**：先降到 `console.log` 被实测打回——**Chrome 默认级别包含
  Info**，log 并不隐藏，默认视图里真正关着的只有 Verbose 档 = `console.debug`）。冷却闸
  生效后 `push-cell` 已经降到每 5s 一行，但**正常使用**的页签里事件流不停（agent 会话每回合
  都有推送），5s 一行对「控制台默认该是安静的」这个预期仍然吵。按「是不是故障」分通道：
  `push-cell` / `inline-arm-cancel` / `deferred-repaint` / `render-source` 是「判据在跑、
  优化在场」的**工作量证据**，不是故障 ⇒ `console.debug`（默认隐藏，devtools 勾 Verbose
  全量可见，诊断能力不删只改门）；故障槽（`stale-frame`、`tab-abandon`、`accept-gate-*`、
  `conflict exhausted`）保持 `console.warn`。`completion not shown` **整行**降 debug：
  上一版按「草稿够不够长」分 warn/log 也被 `draftChars=521 reason=none` 驳回——生成耗时
  1.1~17s 的现实里「载荷还没到」是瞬态，单条事件分不出「还没到」与「永不到」，标故障级别
  就是噪声源；#39 要的是**这行存在**，不是默认可见。冷却闸与理由闸对所有通道照旧。
  `ghost-frame-cell-e2e` 的 console 捕获补上 debug 通道（不补就是「采集不到 = 没打」的
  harness 瞎，不是产品回归——留痕断言当场会红）。


- **冲突退避与 pull 重试的量纲校准**（2026-10-22 第三次现场，用户刷新后仍见
  `conflict retries exhausted: expected 733, now 734`）。串行队列消掉页面自抢后，剩下的冲突来自
  **宿主每批消费写 2~3 笔**（应答 `_push`/`_hot` + `_ops` 清空）与其它页签的同 ns 写入。旧参数被
  live 栈证伪：冲突只落后**一笔** revision，而宿主单笔写的实测在途是 **0.2~1.6s**（writeMs）——
  客户端总退避 375ms **比一次在途写还短**，5 连败是必然而不是运气。同理 pull：应答路径 =
  事务拒绝 → 泵 500ms tick → 写 0.2~1.6s ⇒ 最早一拍应答 ≈0.7~2.1s 后，旧值 200ms 的头两次重试
  必然打空，而**每次打空又是一轮「客户端写 + 宿主消费 + 至多两笔应答/清空写」**——重试洪水自己
  就是 revision 顶升器（live 计数：8 分钟 285 批 pull、其中同一会话 35+ 次）。
  - `_ops` 冲突重试：`OPS_WRITE_MAX_ATTEMPTS` 5→8，退避 25/50/100/200 → **100/200/400/800/1600**
    （总窗口 ≈5.9s，覆盖 2~3 个宿主写窗口；封顶后持平是设计，冒烟断言跟着改成「封顶前严格递增」）。
  - pull 重试：`PULL_RETRY_BASE_MS` 200→**600**（600/1200/2400/4800，第一次就要等得起应答路径），
    `PULL_MAX_ATTEMPTS` 5→4（总窗口没缩短，砍的全是注定打空的前几枪）。
  - 结构性欠账（本轮没做，记为下一步）：**把「应答写」与「`_ops` 清空」合并成一笔**——宿主每批
    消费从 2~3 笔写降到 1~2 笔，revision 顶升与整档重写同时减半；清空带 CAS（盘上载荷不等就放弃
    搭载），零写批仍由泵单独清。那才是把冲突概率从根上砍掉的修法，退避只是让它不再必然发生。

- **pull 对账的「每批固定三行」压成一行**（2026-10-22，用户重启后仍报终端噪音——这次数的是
  行数：每条 pull 对账 = `ops batch received` + `ops consumed: pull` + `deferred _ops cleared`
  三行起步，链路已经健康，噪音是留痕形状本身）。三处：
  - `ops batch received` 只为**异常批**保留（多 op 批、整批被拒——#17 取证链要「输入证据」）；
    单 op 正常批的输入证据由逐 op 的 `ops consumed: …` 行覆盖，那行同时带会话与动作。
  - 两条「清空成功」行（`_ops cleared after consume` / `deferred _ops cleared …`）走
    `traceFault('ops-clear-landed', …, 20)`：首次必打（证明补清空链在通），之后每 20 次一行
    带计数。成功清空是常态；**refused/failed 行一字未动**（那些才是要看的）。
  - 回归不受影响：`deferred-writes-smoke` 的静态断言查的是串在场（节流不改串）；
    `hmr-write-loop` / `pump-rearm` / `hot-starvation` 的留痕峰值当场变矮
    （17→14 / 21→17 / 20→14 行）——降噪效果由既有断言的余量直接可见。

- **宿主侧 tee 日志的两条零信息留痕**（2026-10-22，用户问「终端那边是不是也刷」——实测
  `dsh-web-now.log` 90% 行是本插件的，其中两条纯回声）。判据都从「每次写都打」改成「状态
  变化才打」：
  - `live settings refreshed`：**125 行全部 `applied=25` 原样重复**——旧判据「revision 变了
    就打」把宿主自己每次 `_push`/`_hot`/`_ops` 写的回声都打了出来。#19 的验收判据是「设置页
    改了有没有被重新读到」，它等价于 **applied 变了**（改开关 ⇒ 生效键数必动），所以判据换成
    applied 变化：不丢验收信息，只丢回声。
  - `hotness ops applied`：**71 行全部 `changed=0` 且 tableSize 恒定**——`changed=0` 且表大小
    没动时这行是 `ops batch received` 的复读。改成「changed>0 或 tableSize 变 ⇒ 必打；否则
    攒计数，第 1 次 + 每 20 批并一行带 `[unchanged #N]`」。#17 的「客户端写了、宿主没动」
    诊断路径不受影响（received 行恒打，applied 变化必打）。
  - `ops consumed: complete` / `pull` **一字未动**：3 个 harness 按「每 op 一行」断言，且
    #15 的现场判据（complete 之后日志一片空白）依赖逐行在场。洪水线数（received+consumed
    每批两行）会随客户端串行化落地自然回落——那是上游修复的效果，不靠再关这里的闸。

- **客户端的类型检查覆盖面显著增强**（#34 / #81，**过渡件**）：`client tsc` **23 → 8**，分三个 commit 各自实测（每步**新增 0 条**）
  - ① **带扩展名的相对说明符统一成宿主侧的 `.js`**（账是 **19 处 = 会报的 13 + 永不报的 6**，其中 6 处是
    `import type`、被擦除故不报 TS5097）⇒ 23 → 15（TS5097 9→1，剩下的是下面那处白名单例外）
  - ② **`tsconfig.client.json` 头部两处失真修掉**：「当前报 31 条」⇒ 23；以及那句
    「`connection/reset` 不是合法事件名」**是错的**（宿主在 emit、类型面有声明、宿主自家客户端包同款监听 3 处）
    ⇒ 不改它，下一个人会照错结论去"修"一行**本来正确**的代码
  - ③ **用本地镜像面纠正了「接错」**（15 → 8，消掉 6×TS2339 + 1×TS2345）：此前 tsc 把 `ctx.get('sessions')`
    解析成**服务端** `SessionStore`，而运行时是宿主**客户端**服务 ⇒ 那 7 条一直是"类型面在骗人"
  - **`lib/client.js` 与发布前逐字节相同**（134,880 字节）⇒ **本组改动无运行时行为变化**，升级后不需要复验真实回合
  - ⚠️ **它是断言、不是验证**：取得点写 `as unknown as ClientSessionsSurface`，此后按本地镜像检查。⇒
    **耐久形态是把 `@types/react` 与两个宿主客户端包排进 devDependencies**、让 tsc 直接对着宿主真面查、
    **把整块镜像删掉**（见 #85，待用户拍）。本条措辞一律写「已用本地镜像面纠正接错、等依赖收口」，
    **不写成"客户端类型面已接对"**
  - **两道闸接进 `test:smoke`（41 → 43 项），都由机器守**：
    - **白名单闸**钉「文件 + 行号 + 目标说明符」三者：唯一例外 `accept-guard.ts:51 → './history.ts'`
      必须保持 `.ts` —— Node 的 type-stripping **不做** `.js→.ts` 回退（实测 `ERR_MODULE_NOT_FOUND`），而
      5 条链上脚本**故意按 TS 源码直载**（防「产物陈旧会假绿」）。四个失效方向实测全红，包括
      **"把这条例外顺手修好"** ⇒ 命中 0 也红，并提示去查那 5 条有没有被改成载 `lib/`（那是禁止方向）
    - **漂移闸**逐个成员名回宿主 d.ts 核存在性，**且把边界写进脚本输出**：
      「**绿 ≠ 镜像正确，只 = 这些名字还在宿主面上**」⇒ 抓得到改名/删除，**抓不到签名与语义变化**

## [0.6.0] - 2026-10-20

### 修复

- **`_ops` 写入此前必然被版本冲突拒绝**：client 侧 `remote.settings.mutate(ns, ops, expectedRevision)`
  的第三个参数是 CAS 的期望版本，此前固定传 `0`。`revision` 每次该命名空间内容变化都会推进（宿主自己
  写 `_push`、消费后清空 `_ops` 都算），所以启动后的第一次写入之后，每一次 `expected=0` 的写入都被内核
  拒绝，而客户端只看 Promise 状态，表现为「resolve 了但什么都没写」。现在改为先 `describe()` 取真实
  revision 再提交，冲突时重取 revision 重试（上限 2 次）（#16，`a864545`）
- **`complete` 操作被 zod 整批拒绝**：`opsPayloadSchema` 的 `discriminatedUnion('op', …)` 缺少 `complete`
  变体，而 `HotnessOp` 的 TS 类型里有；校验失败会让**整批** ops 一起被丢弃，停顿续写因此从不触发（#17，
  `8e2e5c0`）。两份声明互不约束，编译器不会报这种漂移
- **停顿续写推送到客户端总是丢失**：`_push` 是单槽 last-wins 快照，续写载荷只存在一瞬间，随后任何其他
  会话的 pull 应答都会重写它；客户端是「事件 → 异步 `describe()`」的快照式读取，读不到被覆盖的中间值。
  宿主现在全局追踪 `lastCompletion {sessionId, completion}`，并在目标会话缓存未命中时持续捎带最近一次续写；
  跨会话误显示由客户端既有的 `completionSessionId` + `draft` 全等双校验兜住（#18，`bceac31`）。
  ⚠️ 该方案**不充分**：它只解决「瞬时载荷被 last-wins 覆盖」，没解决「载荷写不进盘」。真实根因与
  修复见下面 #22 那条（事务外排水锚点），已端到端验到幽灵可见
- **采纳建议会吞掉用户刚打的字**（#4，`3a06a6b`）：Tab 整条采纳与 `→` 逐词采纳都是
  「读草稿快照 → 拼 `accepted` → `setDraft`」，两步之间没有任何校验。原生输入先于 React 渲染
  到达宿主草稿存储，所以用户在这两步之内打的字会被整段覆盖。现在以 `ghostContent()` 同一帧
  读出的 `{draft, draftRev}` 为 CAS 基线，写入前重读比对：宿主 `InputState.draftRev`
  （`@deepseek-ai/dsh-client-ui-conversation@0.2.0-rc.2`，实测仅在草稿投影内容变化时 +1，
  **纯光标移动不推进**，故不会因挪动光标而误放弃）不等或文本不等，就一个字符都不写、幽灵照旧
  收掉。判据与 `accepted` 构造抽在 `src/client/accept-guard.ts`，两条路径共用；历史补全的斜杠
  命令整行还原逐字搬入，并由 `scripts/accept-cas-smoke.ts` 用旧实现作回归预言逐字符比对
- **一次输入刷出上千次 armed，停顿计时器永远被推倒重来**（#21，`580e76f`）：旧
  `scheduleInlineTrigger()` 首行就 `clearInlineTimer()`，而每个 `render()` 都调它 —— debounce
  度量的其实是「距上次 render」。判据改为纯函数状态机 `decideInlineArm`（观察值 = 草稿/会话/
  幽灵形态/开关/组词），同一观察的重复送达一次都不清表；到期时刻按绝对 `dueAt` 结算，回到
  「最后一次按键 + 800ms」的真实停顿点。顺带修掉一条真实的退订泄漏：`resolve()` 也会被 render
  调用并就地换掉 `bound`（会话晚就绪），旧会话的三条 store 订阅此前一直挂到下次真切换才清，
  现在退订/订阅收敛到 `subscribeBound` 单一出口。虚拟时钟对照：armed 行数 1999 → 37、
  `setTimeout` 调用 1999 → 37、complete op 触发时刻 24780ms → 4700ms
  （`scripts/render-storm-smoke.ts`）。**浏览器内归因已实测完成**：`renders{session=146,
  input=7,face=0,other=80}` —— 洪水来自 `sessions.list` 订阅（`onList`，未切会话时也无条件
  render）与错峰补渲染定时器，**不是**原推测的 `input.state.subscribe`；一次上百次 render 只产生
  一次 armed，修复在真实环境成立
- **设置页改开关在运行中不生效**（#19 遗留，`95994d6`）：`liveSettings = flattenConfig(resolved)`
  与 `effective()` 的两个入参同源，读的都是 `apply(ctx, config)` 首次解析并 `deepFreeze` 的时刻
  快照，内核重解析永不回填。新增 `src/live-settings.ts` 做「事件驱动标脏 + 下一次读才
  `describe()` + 5s TTL 兜底」的实时读源，`bootSettings` 降级为默认层，实时覆盖值按
  `keyof FlatConfig` 键表逐键取（`_ops`/`_push` 在类型层就落不进设置）。隔离实例已实测到
  `live settings refreshed rev=… applied=23`（按 revision 变化去重），即"改了能被重新读到"第一次
  成为可直接观察的事实；设置页各开关的逐项人工确认仍待 live 宿主重启（issue #19 验收清单）

- **同一个草稿再停顿多少次都不出续写**：宿主按载荷字符串全等给 `_ops` 去重，而「消费后清空
  `_ops`」在 `settings/document-updated` 回调里是**结构性不可能**的——那次写入落在内核 HMR 的
  `AsyncLocalStorage` 事务内，`runExclusive` 直接拒（`@deepseek-ai/dsh-hmr/lib/index.js:279-281`，
  本机一个进程实测 `HMR transactions cannot be nested` 372/373 次）。两件事实叠起来等于
  「同一份载荷永远只会被消费一次」：`pull` 因 `rev` 自增侥幸躲过，`complete` 的载荷
  `{rev:0, ops:[{op:'complete', sessionId, draft}]}` 逐字节由草稿决定，于是
  「输入 A → 停顿 → 改成 B → 删回 A → 再停顿」这条合法重发被当成回声静默丢弃。现在每次写入自带
  进程内单调 `seq`（新增 `src/client/ops-envelope.ts`，纯函数，locale 捎带一并收进来），
  去重回到它本来的职责。`scripts/ops-envelope-smoke.ts` 断言不变量，并断言新增顶层键不会被宿主
  拒（`opsPayloadSchema` 非 strict；反向验过未知 op 仍被拒，判据不是永真）

- **故障留痕的节流按 kind 计数会吞掉新故障**：`traceFault` 原先用 `kind` 做计数键，于是
  「路由缺失」报出第一条之后，同一 50 次窗口里混进来的**任何不同性质**的新故障（写锁超时、
  模型 4xx、投影服务缺失）都被同一个计数器一起丢弃——等于主动重犯 #17 批评的静默丢弃。现在计数键
  改成 `kind + 归一化签名`（新增 `src/fault-signature.ts`）：同类只报计数，新类必定独立报出
  第一条。归一化只抹「每条都不同但显然同类」的部分（会话 id、`after Nms`、任意数字），
  原因文本保留，所以签名不会退化成常量。`scripts/fault-signature-smoke.ts` 六组断言里
  最关键的一组就是「四类不同故障必须落在四个桶」
- **停顿续写的投递被内核事务拒绝，幽灵永远不出现**（#22，同时也是 #18 未修的那一半）：宿主消费
  `complete` → 生成续写成功 → 在 `await` 之后的续体里写 `_push` → 内核拒 `HMR transactions cannot be
  nested`（判据是 `dsh-hmr/lib/index.js:271,280,284` 的 `AsyncLocalStorage.getStore()`；ALS 沿
  await / microtask / **事务内建立的 timer** 传播，所以"推迟一个 tick"不逃逸）。实测五种写上下文
  后确定：**只有 `apply()` 期建立的异步上下文在事务外**（`boot-setInterval` 写入 OK 147ms，而
  completion 续体内的写入 1ms 即被拒）。新增 `src/deferred-writes.ts`（push/clearOps 两槽队列、
  时间与次数淘汰、`decidePushDrain`/`decideClearOpsDrain` 两个可离线证伪的判定）与 apply() 期
  `setInterval` 排水 pump，两个 nested 拒绝分支由"丢弃"改为"排队补写"。两条安全约束：带续写的载荷
  超 8s 丢弃（续写只对其所属草稿有意义，不做无界补投）；补做 `_ops` 清空前先比对盘上现值与入队时
  同步捕获的那份，不等就放弃（否则会吃掉未消费的新 op）。隔离实例端到端实测：
  `push refused … queued carriedCompletion=1` → `deferred push landed rev=3 carriedCompletion=1
  after=301ms attempts=1`，客户端 `#dsh-suggest-ghost-overlay[data-shown="1"]` 首次真的显示出续写；
  `_ops` 清空也开始成功（连带缓解"载荷长期滞留盘上、重启即被重放"）。**热重载不能用来验这条**：
  HMR 重建的 pump 仍带 `store=true`，部署必须整进程重启

- **续写的五个静默出口全部留痕 + 生成链加墙钟上界**（#22 的后续；`aa146b8` + `58feb39`）：
  `handleComplete` 原先在 `inlineEnabled=false` / 草稿太短 / 会话不存在 / 槽位被更新草稿接管
  （then 与 catch 两处）/ 请求被 abort 这五处**直接 return 不打任何痕迹**；而 `generateCompletion` 无超时，一次挂住就永久静默。实测比例：live 一个进程里
  `ops consumed: complete` 30 次只对应 5 次 `completion generated`，**25 次消失在无痕迹的分支里**。
  现在七条出口各有独立 kind/reason、报文只含字符数，纯判定抽到 `src/completion-gate.ts`。
- **超时留痕被自家节流吞掉**（同一轮里我自己造的第二个观测缺陷）：`traceFault` 按
  `kind + faultSignature` 分桶，而签名**刻意**把 `session-<hex>` 折成 `session` → 所有会话共用
  同一个 timeout 桶，`every: 5` 于是把第 2~4 次超时全部静音。现场表现正是"第二次停顿零痕迹"，
  极易被误读成"上界没触发"。timeout 改为 `every: 1` 逐次必报（每次都是用户白等一整轮；
  同一会话每个上界周期最多一条，量天然有界）。同一沙箱、同一配方、只改这一个数字做了单变量
  反证：`every:5` 复现零痕迹，`every:1` 打出 `#1` 与 `#2`。
- **上界监听挂错 signal**（第二条独立缺陷）：原先挂在 `deadline(upstream, …)` 的**融合** signal 上，
  于是"复用一个已 aborted 的 controller"会让融合 signal 一出生就是 aborted → 被判成"这不是我们的
  超时"→ **顺手撤掉 timer**，那次调用再也没有界（比原缺陷更糟：兜底被关掉）。融合 signal 中止后
  不再发第二次事件，"上游先中止 + 底层随后卡死"同样无界。现在超时权威是独立的 timer signal，
  交给生成链的才是 `AbortSignal.any([upstream, timer.signal])`，归属不再事后判断。

- **续写"变成回答"**（用户报：续写有时候怎么变成回答了）。两个成因叠加，各修一处：
  - *成因一（治本）*：`generateCompletion` 把「最近几轮对话 + 当前草稿」一起喂给模型，而
    `inlinePrompt` 只说 "predict the natural continuation"，模型把「上下文 + 用户刚说的话」
    读成「轮到我回应了」，于是去回答草稿里的问题。现在把三条生命周期事实**显式命名**：
    草稿是用户**尚未发出**的文字、上下文**只用于对齐术语与语气**、**绝不回答**其中的问题
    （新增 C6/C7/C8 条款；C1-C5 为既有五条约束，语义逐条保留）。条款改为 `C1.`-`C8.`
    编号锚点，`scripts/inline-prompt-smoke.ts` 用集合精确比较把「一条都没被删」变成可断言。
  - *成因二（兜底）*：`shouldFilterCompletion` **刻意放行**问句与助手口吻（其注释与
    `inline-smoke` 的断言都钉着这个决定），所以回答在链路上无拦截。新增
    `shouldFilterCompletionFor(text, draft)`：原语义过滤 + 形态兜底
    （输出 ≥40 字 **且** > 草稿 × 3 → 判为对话式回答丢弃），单参版语义不变。
- 阈值不是拍的，两次都被自己的冒烟/复核抓回来：
  首版 8x → 冒烟当场漏掉实测的 `6→46`（7.7x）；改 5x 后复核发现仍漏 `16→67`（4.2x）、
  `34→135`（4.0x）、`22→79`（3.6x），且 `18→54` 恰好卡在等号上被 `>` 漏掉；取 3x 后
  拦下 8/42（5x 时 5/42）且正例全安全。数据源是同一次会话的 42 次 `completion generated`，
  字段只有长度（正文受隐私约束不落盘）：输出 min=2 中位=31.5 p90=67 max=135。
- 两条边界**明确留在"不拦"侧**并写进断言：输出 < 40 字不参与形态判定（`4→25` 这类 6.3x 放行，
  25 字中文完全可能是把半句写完）；恰好等于 3 倍不拦（等比例延伸是正常形态，不该因差一个字翻面）。
  取舍理由是不对称代价：漏拦可见、误杀与"没生成"同形（本仓库反复踩过的那类难查问题）。

- **「边打边等」不再被判失效**（用户实测：46 次停顿里 **45 次草稿长度都不同**）。原判据是
  `completion.draft === draft`（逐字全等），而续写是接在草稿后面的半句，用户在生成期间
  （中位 4.9 秒、最慢 17 秒）继续打字是最常见的用法 —— 全等判据把主路径整个判成了失效，
  用户看到的就是"等很久也不出东西"。用户当时靠**把等待时间调短**绕过，这是绕过不是修好。
  现在改为 `alignCompletion`：草稿未变或**以载荷草稿为前缀**都显示，并把你在末尾新打的、
  与续写开头重合的部分裁掉（已打出「构」→ 幽灵只补「建流程」）。
  只接受"你没改前面"的形态；**改中间/换内容/删末尾仍丢弃**（删字后光标位置无从得知，
  贴上可能错位 —— 宁可少显示，不可显错）。
- 判定与显示改为**共用同一次对齐结果**：早先这两处各写了一遍条件（`skipReason` 一套、
  显示分支一套），改动时极易只改一处（本仓库在别处踩过"两份真相互不约束"）。

### 文档

- 新增 `docs/internals-cordis-settings-pitfalls.md`：settings 双向通道与 volatile 引用的五条内核语义陷阱
  （`mutate` 的期望版本、TS 类型与 zod schema 漂移、单槽快照装不下一次性载荷、`apply(ctx, config)` 捕获的
  引用冻结、cordis 事件只向父传播），每条按「症状 → 根因 → 正确用法 → 错误用法 → 出处」写，并区分
  「已修」「待宿主验证」「内核契约」「仅本插件经验」
- 新增 `docs/upstream-feedback-settings-proxy.md`：#16 遗留思考的上游反馈草稿，**尚未提交给内核维护者**
- README.md / README.en.md 的「开发」章节各加一节「改双向 settings 通道前必读」，指向上面两篇文档

### 开发工具

- 新增 `scripts/artifact-freshness.ts`：报告 `lib/` 是否比 `src/` 旧（2s 容差，避开 checkout 的
  毫秒级假阳性），以及 `<profile>/node_modules/dsh-suggest-ghost` 这条部署符号链接解析到哪个工作副本。
  多 worktree 并行时，只有链接指向的那一份会被宿主加载
- 新增 `scripts/gitignore-check.ts`：查出「已被跟踪、但被 ignore 规则覆盖」的目录。这类目录里的新文件
  从此不进索引：文件在盘上、构建照常、`git status` 干净，而 `git checkout` 恢复不出来。判据用
  `git check-ignore --no-index`，缺 `--no-index` 时 git 会跳过已跟踪路径、恰好查不到这种状态
- 新增 `pnpm run check:loop`（两条体检一起跑）；`scripts/dev-loop-smoke.ts` 用一次性 git 仓库断言
  上述判据，含「新文件 add 不进去」这条事故机制本身
- README.md / README.en.md 的「开发」章节各加一节，写清宿主加载哪份副本、以及改动到重启之间的落盘顺序

- README 中英版各加一节「宿主层改动怎么不重启就生效」：本 profile 把 `hmr.config.root` 合成成
  `[]`（只监听配置文件），而默认 `ignored` 里的 `**/node_modules` 又把 `link:` 形态的本插件排除掉，
  两层原因叠起来才造成「改宿主代码必须重启」。附可直接用的 `root/ignored/debounce` 片段、
  `--patch … --dump-config` 的免启动校验法，以及判据：`apply called; artifact mtime=…`
- `src/index.ts` 里「volatile 字段不落盘，故内存里没有跨进程残留」这条断言**是错的**，已按观测更正：
  `_ops`/`_push` 实际写在 profile 文档里，且一个复制该 profile 的新实例在没有任何客户端连接时就
  重放了遗留 `complete` 载荷。连带说明「消费后清空」为何长期失败、代价是什么

- 新增 `scripts/dev-sandbox.ts`：一条命令拉起**隔离的第二个 DSH 实例**用于验证宿主层改动
  （`pnpm run sandbox` / `sandbox:check`）。隔离做在两层：`DSH_HOME` 独立（`sessions`/`storages`/
  `logs` 全部落沙箱），以及**插件产物独立**（私有 `lib/` 副本，其余依赖逐条软链，不跑 install）。
  后者是必须的：否则往沙箱里放未验证构建，会污染 live 宿主下次重启真正加载的那份 `lib/`。
  实测：父进程退出后子进程存活，改 `lib/index.js` 内容触发重新 apply（`apply called` 的 mtime 变）。
- 过程中钉住三件事：① profile 里 `dsh-host-webserver` 的 `port: 3081` 必须换掉，`--port 0`
  只管主 GUI 端口（不换会 `EADDRINUSE` → `webServer` 缺失 → 实例跑第一个 agent 回合时自行退出，
  我一度误判成"热重载杀进程"）；② `_push` 是跨 16 行的单引号标量，按行删会把它改坏（
  `stripKeyBlock` 按缩进整块删，`scripts/dev-sandbox-smoke.ts` 反向验过：退化成按行删即报红）；
  ③ group 成员无法用 `--patch` 叠加层禁用（`webhook-webserver` 嵌在 `webhook-listener` 的
  `config:` 列表里，overlay 指 group 或叶子都不生效），所以走换端口而不是禁用
- 另两处自记的坑也写进了脚本注释：日志 fd 必须归子进程（父进程接管道则它退出后子进程写日志
  吃 EPIPE 而死）；`pkill -f` 的模式串会匹配到调用方自己的命令行

- 新增 `scripts/completion-align-smoke.ts`（11 组）。写它的时候**连续抓到自己三处错**：
  ① `overlap` 计算里 `Math.min` 套 `Math.max` 无意义；② 多乘了一维"cur 与 cur+text 的公共
  前缀"，在"你打的字与续写无关"和"载荷草稿为空"两种情况下会误裁（冒烟当场抓到）；
  ③ 两条断言构造错误 —— 把"用户多打了一个与续写不重合的字"写成了"应当裁掉续写首字"，
  实际不裁才是对的。这三处都是实现/断言写错，不是需求变更。
- 顺带查实一个观测缺口：`src/client` 被根 `tsconfig.json` exclude，客户端走 esbuild
  **只转译不检查类型**，所以 `pnpm typecheck` 对客户端代码**没有任何约束**。
  `tsconfig.client.json` 是既有的诊断配置（注释里已写明"补齐两个 devDep 后可当门禁"），
  当前基线 40 条错误、尚未接入。本轮新代码在它下面只多出 1 条 **TS5097**（`.ts` 后缀导入），
  与同目录既有 9 处 import 完全同类，属既有配置缺陷的复制、非新类型问题。

### 变更

- `scripts/dev-sandbox.ts` **通用化**：脚本本体不再含任何插件/本机专有字面量（代码区命中 0 处）。
  插件身份从 `package.json` 的 `name` 推导、profile 条目 id 用 `name: <包名>` 反查；原先硬编码的
  三样东西分别变成 `sandbox.rewrites`（整行替换 + 0 命中即拒启动 + 端口占用扫描）、
  `sandbox.disable`（顶层条目；group 成员无效这点写进 help）、`sandbox.greps`（验收读法）。
  易失载荷剥离也从"全局删 `_ops`/`_push`"改为**只删本插件条目名下的 `_` 前缀键** —— 全局删会
  顺手改掉别人条目的状态。`dev-sandbox-smoke` 从 5 组扩到 14 组，并做了两轮变异验证：忽略 entryId、
  把整行匹配放宽成包含匹配，都能报红（第一处变异起初漏抓，原因是 fixture 把别人条目排在了后面）

- **`inlineDelayMs` 默认值 800 → 100**（用户要求）。这个字段只决定"何时发请求"，不决定等多久：
  总等待 ≈ `inlineDelayMs` + 生成耗时。真实环境实测生成 **1.1~17 秒**（42 次：最快 1100ms、
  中位 4900ms、最慢 16986ms），所以 0.7 秒的差别在总时长里占比很小；代价是中文打字间隔常在
  0.1~0.3 秒，降到 100 后**几乎每敲一个字都触发一次 complete**，而单飞机制会 abort 掉在途生成
  （重启前实测：46 次停顿只产出 26 次生成）。**该值未经 A/B 对照实测**，是按要求改的产品决定；
  若后续发现 `completion preempted` 暴增而 `generated` 未涨，应回调。
- 该默认值**散在 5 处**（宿主 schema、宿主两处 `readVolatile`、客户端字面量与解析兜底）外加中英
  两处文档，各自写死、单独看都合法。新增 `scripts/inline-default-smoke.ts`（3 组）把它们的一致性
  变成可断言的事：任一处单独改动即红（两个方向都做了变异验证）。它**不测"默认值应该是几"**
  （那是产品决定），只测几处彼此一致。
- 顺带修正 README 里两处**我此前写错的数字**：原文说生成"要 19~28 秒（隔离实例量到
  18971/24217/27793ms）"，那是**沙箱里另一个模型**的数字，被我拿去解释了真实环境。真实环境是
  1.1~17 秒。同时补上"已经到达的那份续写仍会按对齐判据显示，不再被丢弃"（#33 的行为）。

### 验证

- **#22 在 live 宿主结项**（2026-10-20 08:48 重启后，`apply called; artifact mtime=` 证明加载的是
  19 日 16:35 那份构建）。完整链路在真实环境读到：`completion generated` → `push refused inside
  settings transaction … queued carriedCompletion=1` → `deferred push landed … attempts=1`
  （37 次带续写的补写成功，平均 +1.2s，全部首次尝试即落）。`deferred _ops cleared after consume`
  85 次成功，而 live 旧行为是 0 次 —— 载荷不再长期滞留盘上。`live settings refreshed rev=…`
  也出现了（#19 的"改了有没有被重新读到"第一次在真实环境可观测）。
  唯一未补回的 `rev=41` 无用户可见影响：`bceac31` 的持续捎带让后续任何一次推送都自带同一份续写
  （其后 13 次补写落地、盘上 `_push` 现含 completion），等于这条通道对**单次推送丢失是自愈的**。
  这层作用是本次实测才发现的，此前文档只把捎带写成"解决瞬时载荷被覆盖"。
- 新增一节「内核代次与锚点位置」：本机内核已从 `0.2.0-rc.2` 升到 `0.2.1-rc.2`，两处锚点行号漂移
  （`dsh-hmr` 的 ALS 三处 271/280/284 → 736/749/752；`dsh-app-boot` 的 exporter 4053-4066 →
  4513-4515），另三处未变（`dsh-settings` 435/509/511、`bin.js` 158）。因此本文与代码注释改为
  **按符号引用**，行号只在那一节维护一份。

### 实测事实（会改变结论的那条）

- **续写的耗时：两个环境差一个量级，别拿一个环境的数字解释另一个。**
  - 真实环境（2026-10-20，42 次生成）：**1.1~17 秒**，最快 1100ms、中位 4900ms、最慢 16986ms。
    这是用户实际体感的依据。
  - 沙箱隔离实例（同一台机器、另一个模型路由）量到 `in 18971ms` / `24217ms` / `27793ms`。
    **本文档早前把这三个数字当成"本环境的健康耗时"并据此解释用户现象，是错的** ——
    用一个环境的数字解释另一个环境，方向就偏了。
  - 20s 上界在沙箱环境确属**误杀**（现场出现过 `no settle within 20000ms … after 20001ms`，
    那是一次本来会成功的生成），故按沙箱实测最慢 ×1.5 取 **45s**，仍紧于内层单 attempt 的 60s。
  - 耗时与输出字数**不成正比**（132 字比 109 字快），固定开销主导，所以"按吞吐外推"这类取值
    算术作废。
  - live 那 25 次"消失"的主桶是 `completion-preempted`：在途生成（当时以为 19~28s）长于连续
    打字时两次停顿的间隔，每次新停顿都会中止上一次的请求 —— 真实环境虽只有 1.1~17s，
    但玩家边打边等时这个竞争依然存在，这正是后续改用**前缀对齐**（见「修复」）而非放宽阈值的原因。

### 已知缺口

按当前代码状态核对过；下面每条都还成立（原先列在这里的四项已关掉，故移除：「#17 留痕被删」与「#16 写后读回」
由 `89d3a1a`/`81778cf` 完成、「schema 变体覆盖无断言」由 `b947977` 的冒烟挡住、
「#21 运行时归因」由隔离实例实测完成 —— 它是测量结果不是代码改动，所以没有对应 commit）：

- **宿主侧 settings 写面普遍没有 CAS**：`ctx.settings.update(ns, patch)` 的第三参
  `expectedRevision` 在本插件所有调用点都没传，而内核判据是 `expected !== void 0`
  （`dsh-settings/lib/index.js:511`）——`expected` 缺省时**整段冲突校验被跳过**，调用必然"成功"。
  唯一带真实 CAS 的是 `remote.settings.mutate` 那一次 `_ops` 写。设置卡片的
  `remoteSettingsScope().set`（`src/client/index.ts`）同样忽略 `mutate` 的 `ok`：保存冲突时卡片
  显示成功，随后被下一次 `readValue()` 静默改回
- **续写投递是"排队补写"而不是根治**：被事务拒绝的写入交给 apply() 期 pump 补投（最坏 +500ms），
  根治要内核提供事务外退出（`executing.exit()` 一类）或把 `document-updated` 改成事务外 emit，
  见 `docs/upstream-feedback-settings-proxy.md` 第二诉求。另有一个未修的 sub-tick 竞态：pump 取走
  旧载荷在途时来了更新载荷，旧的仍会落一次盘再被新的覆盖；根除需要 `_push` 写入带 revision CAS
- **#4 的残余窗口**：宿主把编辑器提交批处理在 store 发布之前时，`draft` 与 `draftRev` 会一起是
  旧值，内容/版本比对都看不出漂移。闭合要宿主把 `captureInsertion()` + `insertText(text, span)`
  交到插件手上（采纳是整段替换，用 span 反而引入新的坐标系假设，理由写在 `accept-guard.ts`）
- **`GhostPushPayload` 是第二份会漂移的真相**：它从未被用作类型约束（全仓只在注释里出现），要让它
  受编译器管得先把 `src/index.ts` 里那个局部 `ClientPush` 提升为导出类型再派生 —— 跨 3 个文件的
  结构性改动，且会立刻把"宿主写 `error` 字段、客户端解析结构里没有它"变成显式契约问题
- **#19 的逐项人工确认**：`live settings refreshed` 已实测到，但设置页各开关（停顿续写 / LLM 建议 /
  阈值 / top-K 含 0=不限 / 冷启动对账 / 热度面板）仍需 live 宿主重启后按 issue #19 清单逐项过一遍
- **运行期日志通道只有 stdout**：健康进程里 `ctx.logger` 不落任何地方（exporter 只收 warn/error，
  且 `startupLogs` 只在启动失败时写盘），而 `console.log` 又是 `6dfcd78` 那类"清理调试噪声"的
  删除目标。本插件用固定标记 `[dsh-suggest-ghost][ops-trace]` 区分语义留痕与调试噪声，但通道本身
  的缺失是平台问题，语义留痕长期该有正式落点

- **排水锚点不是无条件可靠**：live 出现 3 次 `deferred push write refused again in the apply()-time
  pump … pump context is inside a transaction`，其中 2 个载荷 8 次尝试耗尽后丢弃（都是
  `carriedCompletion=0`，即非续写载荷）。含义：`apply()` 期建定时器"在事务外"这个前提在**内核反复
  重载 profile 条目**时会失效（本机同时刷了 2290 行 `webhook@0.2.0-rc.2 incompatible with
  dsh 0.2.1-rc.2` → 条目被反复禁用/重载）。所以锚点只在干净 boot 后稳定，靠它兜住一切写入是过度信任；
  根治仍是诉求二（`document-updated` 改到事务外 emit）

## [0.5.0] - 2026-10-10

### 新增

- **语言检测增强**：`suggestionLanguage` 先去噪（移除代码块/URL/路径），再按文字系统字符数统计主导语言，避免代码里的 CJK 字符误导判断
- **历史补全定位改进**：锚定到 DOM 量出的草稿行尾，修复垂直偏移（行高居中补偿）
- **设置卡片增强**：新增 `select` 控件类型、`language` section、更多可调字段（`maxInputBytes`、`maxOutputTokens` 等改为 writable）

### 改进

- **配置重构**：`StrategyFields` 合并到 `EditableFields`，全部标 `.volatile()`，统一走 WebUI 表单
- **热度淘汰优化**：`MinSeqHeap` 按 `(seq, count)` 双键排序，高频条目保留更久（如 ×21 的常用短语比单次条目存活更久）
- **文本排版属性**：ghost overlay 完整复制 30+ 项 CSS 排版属性（font-variant-*, text-rendering 等），长建议换行与编辑器一致

## [0.4.1] - 2026-10-10

### 修复

- **建议语言支持西里尔文字（俄语等）**：`suggestionLanguage` 新增 `hasCyrillic` 检测，俄语用户不再收到英文建议（[GitHub #1](https://github.com/dsh-plugins/dsh-suggest-ghost/issues/1)）
- 非 CJK/非西里尔文字回退到「镜像用户语言」指令，覆盖所有文字系统（法语、德语、西班牙语、阿拉伯语等）
- 新增冒烟测试覆盖多语言场景

## [0.4.0] - 2026-09-29

### 重大变更

- **适配 DSH 0.1.7+ volatile 配置体系**：`settings.yaml` 已被上游移除，本插件改用 `ctx.settings.update` + `settings/document-updated` 事件通道；策略字段（`maxInputBytes`、`maxOutputTokens` 等）保留在 Config 中由 `cordis.patch.yml` 控制，可调字段改走 volatile 存储
- **支持五代内核**：peer 依赖从两代扩展到五代（`0.1.1-rc.2`、`0.1.2-rc.1`、`0.1.5-rc.3`、`0.1.7-rc.2`、`0.2.0-rc.2`）；`0.2.0` 起 peer 不满足会在加载期硬拒绝，必须枚举对应代次

### 新增

- 设置卡片改为 section 分组表单布局（LLM / 历史 / 热度管理），对齐官方 SettingsForm 视觉
- 新增「在设置中显示」开关（仅详情页），控制设置对话框中是否出现本插件设置页
- 新增帮助按钮（字段级说明，aria-expanded 切换）
- 新增 `icon.svg` 插件图标
- 新增 `ghost-geom-smoke.ts` 冒烟测试（overlay 定位几何验证）
- 新增 `settings-scope.ts`（client 侧 scope 最小面类型，适配 0.1.7 移除的旧 scope）
- 新增 `styles.ts`（样式从卡片组件抽取，`sgc-` 前缀防冲突）
- 每会话建议表（`suggestionBySession`）替代单槽，多开会话互不干扰
- 新增 `cosmokit` 依赖（上游 settings 事件类型来源）

### 修复

- 设置卡片「显示设置」section 补上 i18n（中英双字典），英文界面不再残留中文

### 已知取舍

- 升级到 `0.1.7+` 后旧设置不自动迁移（volatile 字段不落盘），需按默认值重设一次
- 重启后上一条建议需要重新生成（新回合跑完即恢复）；历史前缀补全与热度面板照常可用

## [0.3.0] - 2026-09-16

### 新增

- **冷启动语义改造**：重启后不再「没有数据」
  - 改「时间」判据为**语义**判据：启动时回读盘上残留并校验，有效则原样恢复
  - 可判定为陈旧则清场；会话尚未进店时不猜测、不覆盖
  - 会话活跃期间由 `session/event` 增量维护
- 日志取环种子、回合语义校验、`_push` 回读
- 热度持久化语义（storage 域、回合边界合并落盘、重启恢复合并）
- 双语 README 重写（提升插件商城可发现性）
- AppStore 风格截图声明

## [0.2.1] - 2026-09-14

### 修复

- 修复幽灵文本重叠问题
- 修复 placeholder 让位逻辑

## [0.2.0] - 2026-09-04

### 新增

- 初始发布：LLM 下一条建议 + 历史前缀补全
- 热度管理（跨会话高频短语）
- 设置卡片（中英双语）
