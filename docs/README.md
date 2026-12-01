# 文档索引

本目录是 `dsh-suggest-ghost` 的文档索引，按「你现在要做什么」查，不按文件编号。

用户向的安装、配置、行为与限制在仓库根的 [`README.md`](../README.md) / [`README.en.md`](../README.en.md)。

其中两篇有英文版：[development.en.md](./development.en.md) 与 [cross-kernel-support.en.md](./cross-kernel-support.en.md)；
其余文档目前只有中文，英文 README 里指向它们时会标 (Chinese)。

## 我要知道它支持哪些内核、验证到什么程度

| 文档 | 内容 |
|---|---|
| [`../README.md#支持的-dsh-内核`](../README.md#支持的-dsh-内核) | 支持声明本体：哪代支持、`engines.dsh` 声明、两条边界、一处可见差异 |
| [verification.md](./verification.md) | 逐格验证台账：9 代 × 5 面、哪些面在这台机器上判不了、四条读数纪律、怎么复跑 |
| [cross-kernel-support.md](./cross-kernel-support.md) | 那张表为什么长这样：安装面与准入面两套口径、0.2.0 起的加载期硬拒绝、0.1.7 的 settings 体系迁移、怎么自己复现一次跨代验证 |
| [`../scripts/cross-kernel/FINDINGS.md`](../scripts/cross-kernel/FINDINGS.md) | 逐代明细证据与踩坑台账（§20 起是 0.2.2 线，§22 登记 rc.5，§23 加设置面） |
| [../scripts/cross-kernel/generations.mjs](../scripts/cross-kernel/generations.mjs) | 代次清单的唯一事实来源（改代次只改这一处） |

## 我要改代码

| 文档 | 内容 |
|---|---|
| [development.md](./development.md) | 模块地图、哪份副本会被宿主加载、宿主层改动怎么不重启就生效、冷启动语义、常用命令 |
| [gitea-workflow.md](./gitea-workflow.md) | 分支与 PR 约定、评论命令的正确形式与回读、`lib/` 入库纪律（含两条会静默失败的坑） |
| [internals-cordis-settings-pitfalls.md](./internals-cordis-settings-pitfalls.md) | 内核 settings 双向通道的语义陷阱：每条按「症状 → 根因 → 正确用法 → 错误用法」写 |
| [keybinding-settings-design.md](./keybinding-settings-design.md) | 键位分区的设计：为什么从表单改成快捷键表、仲裁表怎么投影 |
| [editable-prompt-design.md](./editable-prompt-design.md) | 提示词改为「设置页可编辑 + 热生效」的设计与验收边界 |

## 我要看实测与取证

| 文档 | 内容 |
|---|---|
| [pending-indicator-measurement.md](./pending-indicator-measurement.md) | 生成中指示的真实时序（2026-11-10） |
| [real-session-harness.md](./real-session-harness.md) | 真会话 harness：在隔离沙箱里驱动一个真回合 |
| [pull-ack-investigation.md](./pull-ack-investigation.md) | pull 应答的可对账性：阶梯为什么跑满，以及最小契约改动 |
| [rewrite-p0-findings.md](./rewrite-p0-findings.md) | rewrite P0 三条核实 |
| [scaffold-input-face.md](./scaffold-input-face.md) | 起稿输入面：宿主向插件暴露不暴露 cwd / 工作区标识 |
| [shots/](./shots/) · [cross-kernel-shots/](./cross-kernel-shots/) | 真 GUI 截图证据目录 |
| [`../scripts/cross-kernel/gui-round.mjs`](../scripts/cross-kernel/gui-round.mjs) 一类 | 两张模式配图的来路：真宿主 + headless Chrome，按 `[data-composer-card]` 的元素矩形做 CDP 截图（deviceScaleFactor 2），四角是宿主自己的底色，无任何后处理 |

## 我要给上游提东西，或对外说明开发回路

| 文档 | 内容 |
|---|---|
| [upstream-feedback-settings-proxy.md](./upstream-feedback-settings-proxy.md) | 上游反馈草稿：settings 远程代理的写冲突语义，与 `document-updated` 的事务内 emit |
| [outreach-plugin-dev-loop.md](./outreach-plugin-dev-loop.md) | 面向插件作者的 DSH 插件开发回路（隔离实例 + 构建身份自证） |
| [issue-draft-overlay-mount.md](./issue-draft-overlay-mount.md) | overlay 挂载问题的原草稿，已按实测重写；留作过程记录 |
