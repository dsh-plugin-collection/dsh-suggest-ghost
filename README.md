<div align="center">
  <img src="docs/banner.png?v=2" alt="dsh-suggest-ghost — ghost autocomplete for DeepSeek Harness Web"/>
</div>

# dsh-suggest-ghost

[English](README.en.md) | **简体中文**

[![version](https://img.shields.io/badge/version-0.17.0--beta.0-0EA5E9)](https://github.com/dsh-plugin-collection/dsh-suggest-ghost)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![DSH](https://img.shields.io/badge/DeepSeek%20Harness-0.1.2--rc.1_%E2%86%92_0.4.0--rc.2-4D6BFE)](https://github.com/deepseek-ai/deepseek-harness)

> DeepSeek Harness Web 输入预测插件：回合结束后用一次辅助 LLM 调用预测你的下一条提示词，草稿为空时以幽灵文本显示在输入框里；输入过程中则从当前会话历史找前缀补全。Tab 整条采纳，→ 逐词采纳。

## 这是什么

纯插件挂载，不改 DSH 任何核心代码。三个模式按输入框状态自动切换：

- **LLM 下一条建议**（草稿为空）：每个回合完成后，把最近几轮对话脱敏后发给建议模型，产出一条「你大概率会输入的下一句」。长会话开启摘要后，早期目标与偏好也会保留。
- **历史前缀补全**（草稿非空）：zsh autosuggestions 式——从会话历史找前缀命中项，按新近度为主、会话内频次与跨会话热度为辅打分取最优，灰色显示剩余部分。全/半角标点、空白、大小写差异不影响匹配。即时、无网络。
- **停顿续写**（草稿非空）：输入停 `inlineDelayMs`（默认 100ms）后发一次续写请求，把光标处的下半句以幽灵补出，Tab 整条采纳、`→` 逐词采纳。**等待预期**：停顿时长只决定何时发请求，模型返回本身要 1~17 秒，所以停顿后马上等通常看不到。期间再敲字会中止在途请求并重新开始；已经到达的那份续写仍会显示，不会被丢掉。

幽灵文本是 DOM overlay 渲染（跟随输入框字体与滚动），不依赖宿主的 `setGhost` 能力，因此从最低支持代起都是同一套体验；中文输入法组合期间不拦截按键。

## 功能摘要

- 回合结束后预测你的下一条提示词，草稿为空时以幽灵文本显示在输入框里
- 输入时从会话历史做前缀补全：zsh autosuggestions 式打分，即时、不走网络
- 停顿后续写：把光标处的下半句补出来，Tab 整条采纳、`→` 逐词采纳
- 幽灵是 DOM overlay，跟随输入框的字体与滚动，不依赖宿主的 `setGhost`；中文输入法组合期间不拦键
- 六个键位全部可改绑；建议语言、流式投递、失败提示与热度管理都在设置卡里

## 效果预览

![实操演示：逐字输入，幽灵浮现，Tab 一键采纳](docs/demo.gif)

**① 历史前缀补全**（草稿非空）——输入到「用一句话」，幽灵补出这条历史消息剩下的「说明什么是递归」：

![历史前缀补全实拍](docs/mode-history-real.png)

**② LLM 下一条建议**（草稿为空，回合结束自动预测下一步）：

![LLM 下一条建议实拍](docs/mode-llm-real.png)

深色文字 = 已输入；灰色 = 幽灵建议。**Tab** 整条采纳，**→** 逐词采纳。不合意就无视它，继续打字即消失。

## 安装

**npm 安装（推荐，预构建产物）：**

```bash
dsh plugin --profile web add dsh-suggest-ghost
```

从 GitHub 安装（构建产物已随仓库提交，无需本地构建）：

```bash
dsh plugin --profile web add "github:dsh-plugin-collection/dsh-suggest-ghost"
```

或者源码方式：

```bash
git clone https://github.com/dsh-plugin-collection/dsh-suggest-ghost.git
cd dsh-suggest-ghost && pnpm install && pnpm run build
dsh plugin --profile web add .
```

装完重启 dsh web，页面 Ctrl+Shift+R 硬刷新。开箱即用，无需任何配置。

> 想改代码请从这里看起：`src/` 是源码，`lib/` 是构建产物，直接改 `lib/` 会被下次构建覆盖 —— 见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 配置

全部设置在 设置 → 插件 → Suggest ghost 卡片里，保存后即时生效。卡片文案跟随宿主 DSH 的界面语言（内置中、英两套，其余语言落英文）。

| 分组 | 字段 |
|---|---|
| LLM 下一条建议 | 启用开关、输入字节上限、输出令牌上限（默认 1024）、建议字符上限、参考回合数、转录字符预算、长会话摘要（开关 + 摘要字符预算）、超时（毫秒）、provider / model 路由、允许继承会话路由 `inheritSessionRoute`（默认关）、流式投递 `streamingDelivery`（默认关）、建议推理档位 `suggestionReasoningEffort`（默认为空 = 不传）、建议提示词 `suggestionPrompt`（默认为空 = 内置模板）、**不生成建议的项目目录 `llmExcludeCwd`（默认为空 = 不限；一行一个完整路径，命中该目录的会话不再调模型）** |
| 历史前缀补全 | 启用开关、跨会话搜索、最大历史条目（0 = 不限）、最少输入字符（默认 2）、**热表条目上限 `hotnessMaxEntries`（默认 2000，区间 50–10000）** |
| 停顿续写 | 启用开关、停顿时长（默认 100ms）、最少输入字符、续写长度上限、续写上下文上限 `completionContextChars`（默认 2000）、续写推理档位 `completionReasoningEffort`（默认为空 = 不传）、续写提示词 `completionPrompt`（默认为空 = 内置模板） |
| 键位 | 六个动作全部可自定义：`acceptKey`（下一条建议的采纳）、`localAcceptKey`（历史补全 / 停顿续写的采纳，默认 Tab）、`wordAcceptKey`（逐词采纳，默认 `→`）、`regenKey`（换一条，默认 `Alt+G`）、`dismissKey`（关闭幽灵，默认 `Esc`，留空 = 不接管这个动作）、`forgetKey`（别再补这句，默认 `Alt+X`）。逐词采纳与换一条两个开关挂在各自动作行上 |
| 键位表怎么读 | 一行一个动作，按生效范围分三组：下一条建议（草稿为空时）/ 历史补全 · 停顿续写（边打字边出现）/ 所有形态。行右侧的状态（`已关闭` / `不接管` / `同键`）由当前绑定算出，所以界面不会承诺一个按下去没反应的键；`同键` 的行会写出此刻的胜者 |
| 别再补这句 | 幽灵出现时按 `Alt+X`，当前这句就从候选池永久移除：之后打字不会再补出来，也不再计入热度，同时从热度管理里删掉。可在同分区下方的「已忽略」列表里逐条恢复或全部恢复 |
| 外观 | 键位提示 `showKeyHint`（默认关）：建议出现时在输入框上方加一行当前键位，内容跟随你改过的每一个键；生成时输入框发光 `boxGlowEnabled` 与生成时光标呼吸 `caretGlowEnabled`（默认关，实验性）：回答「它到底在不在生成」的两个独立指示，同时开就是叠加；失败提示 `showFailureNote`（默认开）：这次没给出建议或续写时，在同一位置提示一句原因（连不上模型服务 / 超时 / 模型出错分得开），关掉后不再显示这行提示，但原因仍会打在**浏览器控制台**里（在界面上按 F12 → Console；这些留痕只在浏览器侧，宿主日志里没有） |
| 语言设置 | 建议语言 `languageMode`（默认「自动」，也可指定简体中文 / 繁體中文 / English / 日本語 / 한국어 / Русский / Français / Deutsch / Español）；界面语言权重 `uiLocaleWeight`（默认 100，区间 0–500）：只在「自动」下起作用，越大越贴近界面语言，`0` = 判语言时完全不看界面。这一项管的是幽灵写什么语言，与卡片文案语言是两件事 |
| 热度管理 | 跨会话高频短语列表：固定（不参与淘汰、候选恒置顶）、删除、手工新增（默认固定）、清空全部——即时生效，无需保存。这张表有条目数上限（就是上面的 `hotnessMaxEntries`）：满了先淘汰**只说过一次**的一次性短语（同层里最久没再出现的先走），一层用完才动**反复用过两次以上**的条目（这一层里同样按「最久没再出现」排）。所以一句很久没说的常用短语不会被一堆新的一次性短语顶掉；被固定的永不参与。区间的上界由 I/O 决定而不是由"想留多少"决定：每条落盘 ≈362 B（真档案 2000 条 / 707 KB 实测），而存储域每次写都是全量重写 + fsync，flush 时机是回合结束。只出现过两次以上的短语才落盘（见[已知限制](#已知限制)），所以满表时实际文件远小于「条数 × 362 B」 |

### 模型路由怎么选

辅助调用（建议与续写）打哪条路由，三种情况：

1. `provider` 与 `model` **都**填了 ⇒ 用这一对。只填一个会直接报错，不静默降级。
2. 两个都留空且打开「允许继承会话路由」⇒ 跟随本会话最近一次请求用的路由。
3. 两个都留空且继承关着（**默认**）⇒ 用宿主的部署默认模型。

默认不跟随主会话，是因为跟随会让主会话的路由故障（401、配额耗尽）连带把建议与续写一起打哑。想让辅助调用跟主会话用同一个模型，就把开关打开。两个下拉框的候选来自宿主的模型目录，选不到就说明该路由不在目录里。

### 续写带多少上下文

续写读多少历史，取两者中较小的那个：转录字符预算（默认 12000）与续写上下文上限（默认 2000）。

这道 2000 的独立上限是刻意设的——续写跑在你停手等待的那条路径上，上下文越长首块越慢。想放宽就调这一项：更准，但等得更久；填 0 或负数会被拒绝。

### 自定义提示词

两条生成路径的 system 提示词都可以在设置页改：`suggestionPrompt`（下一条建议）与 `completionPrompt`（续写），各一个多行输入框，模板最长 6000 字。

- **留空 = 用内置模板**（只有空格换行也算留空）。
- 填了就用它当模板，里面有三个占位符：

  | 占位符 | 展开成 | 用途 |
  |---|---|---|
  | `{{builtin}}` | 内置模板全文 | 在内置规则前后加自己的要求，不必抄一份全文 |
  | `{{language}}` | 本轮判定出的输出语言 | 语言仍由「建议语言」那一项决定 |
  | `{{maxChars}}` | 该路径的字符上限 | 上限是设置项，不该写死进抄走的模板 |

  未识别的 `{{xxx}}` 会原样发给模型。

  例：在内置模板后面补一条「别建议我提交」——

  ```
  {{builtin}}

  One more rule: never suggest committing, pushing, or anything else not already asked for.
  ```

- **改完不用重启**，下一回合就是新提示词。
- 输出侧的净化与过滤不因自定义而放宽：字符上限、单行约束、复读过滤照旧生效。它改变的是"让模型说什么"，不是"允许模型说什么"。

### 用 cordis.patch.yml 预置

设置卡片是全部可调项与默认值的权威清单；下面只列光看名字配不出正确行为的几项：

```yaml
- id: suggest-ghost
  config:
    provider: ""               # 与 model 成对填写；只填一个会报错
    model: ""                  # 两个都留空 = 跟随部署默认，而不是跟随本会话
    inheritSessionRoute: false # 打开才跟随本会话最近一次请求的路由
    completionContextChars: 2000  # 与 maxTranscriptChars 取较小者，且只管续写
    dismissKey: "Escape"       # 空串是合法值 = 不接管这个动作（forgetKey 同理）
    forgetKey: "Alt+X"
    wordAcceptKey: Right       # 显示名 Right = 裸右方向键
    suggestionPrompt: ""       # 空串 = 内置模板（纯空白同样算空）
    completionPrompt: ""
    suggestionReasoningEffort: ""  # 空 = 不传 = 沿用该路由的默认档位
    completionReasoningEffort: ""
    languageMode: auto         # auto 或指定一种（zh / zh-TW / en / ja / ko / ru / fr / de / es）
    uiLocaleWeight: 100        # 只在 auto 下起作用
    hotnessMaxEntries: 2000    # 热表条目上限（50–10000）；调小会当场收敛，固定条目不受影响
    showFailureNote: false     # 默认关。开=没给出建议/续写时在输入框上方提示一句原因；关也只藏那行字，原因仍打在浏览器控制台里
```

### 生成要等多久

停顿续写的等待预期见上文[这是什么](#这是什么)。推理档位（`suggestionReasoningEffort` / `completionReasoningEffort`）默认留空 = 不传 = 沿用该路由自己的默认档位，因为档位是**按 provider 按 model** 声明的，给没声明档位的路由硬带一个值会被拒。它不是「关思考」的开关：只有显式声明了 `off` / `none` 的路由才接受这类值。

省时间的主要杠杆是换模型，不是调档位。

<div align="center">
  <img src="docs/settings-card.png?v=4" width="640" alt="设置卡片顶部：显示设置 + LLM 下一条建议分区"/>
</div>

<div align="center">
  <img src="docs/settings-keybinds.png?v=1" width="640" alt="键位分区是一张快捷键表：三组六行，右侧是键帽与开关，下面接外观与语言设置"/>
</div>

两张图是真宿主（DSH 0.2.2-rc.1）里这张卡片的实际渲染（截图早于 2026-12-23 的默认值调整，图中数值以当时为准）。

## 安全

- 默认取最近 3 轮对话发给建议模型，发送前自动脱敏常见凭据；输出经净化，不合格回复静默丢弃。
- 全程有界：输入字节、输出 token、超时都封顶；同一回合防重入，新回合作废旧生成，卸载即中止在途请求。

## 支持的 DSH 内核

| 内核代次 | 状态 |
|---|---|
| `0.1.2-rc.1` | 支持（见下方一处可见差异） |
| `0.1.5-rc.3` | 支持 |
| `0.1.7-rc.1` / `0.1.7-rc.2` | 支持 |
| `0.2.0-rc.2` / `0.2.1-rc.2` | 支持 |
| `0.2.2-alpha.2` / `0.2.2-rc.1` / `0.2.2-rc.5` | 支持 |
| `0.2.3-alpha.4` | 支持（alpha；装配 / 门禁 / 类型 / 投影四面已跑，**真 GUI 面与设置面未判定**） |
| `0.3.0-rc.1` | 支持（rc；装配 / 门禁 / 类型 / 投影四面已跑，**真 GUI 面与设置面未判定**） |
| `0.3.0-rc.2` | 支持（rc；四面已跑 + **UI 面有真 GUI 截图**；设置面未判定） |
| `0.3.0-rc.3` | 支持（rc；四面已跑 + **UI 面有真 GUI 截图**；设置面未判定） |
| `0.3.0-rc.4` | 支持（rc；四面已跑 + **UI 面有真 GUI 截图**；设置面未判定） |
| `0.3.0-rc.5` | 支持（rc；四面已跑 + **UI 面有真 GUI 截图**；设置面未判定） |
| `0.4.0-alpha.1` | 支持（**alpha**；四面已跑 + **UI 面有真 GUI 截图**；设置面未判定。0.4 线的第一个预发布，**不构成对 0.4.0 正式版的承诺**） |
| `0.4.0-rc.2` | 支持（rc；四面已跑 + **UI 面有真 GUI 截图**；设置面未判定。`latest` 与 `next` 都在它上面，**不构成对 0.4.0 正式版的承诺**） |

声明在 `package.json` 的 `engines.dsh`（由 `scripts/cross-kernel/generations.ts` 的代次表**推导**，不手抄；见 [docs/cross-kernel-support.md](docs/cross-kernel-support.md)）：

```
>=0.1.2-rc.1 <0.1.3-0 || >=0.1.5-rc.3 <0.1.6-0 || >=0.1.7-rc.1 <0.1.8-0
|| >=0.2.0-rc.2 <0.2.1-0 || >=0.2.1-rc.2 <0.2.2-0 || >=0.2.2-alpha.2 <0.2.3-0
|| >=0.2.3-alpha.4 <0.2.4-0 || >=0.3.0-rc.1 <0.5.0-0 || >=0.4.0-alpha.1 <0.5.0-0
```

Node 需要 `^22.19 || >=24`。6 枚 kernel-scoped 的 `@deepseek-ai/dsh-*` peer 取同一条推导串。

宿主模型目录的**远端端点在 `0.2.3-alpha.4` 换过名**（`remote.session.modelCatalog()` → `remote.models.catalog()`，旧名在新内核里已彻底移除）。本插件两代都认：按能力探测取端点，不认版本号。逐代取证登记在 `src/kernel-compat.ts`。

三条边界：

- **`0.1.1-rc.2` 不支持。** 它的前端没有本插件依赖的那个设置服务，装上也不会激活。
- **`0.2.3` 线只从 `alpha.4` 起在范围内**：`0.2.3-alpha.1` ~ `alpha.3` 低于已验证的下界。
  `0.2.3` 正式版发布后按老规矩另登一条重跑（见 `docs/verification.md`）。
- **`0.2.2` / `0.3.0` 正式版**同样要另登一条：代次表里登记的是 rc，正式版发布后重跑才算数。
  `0.3.0-alpha.1` 也**不在**范围内（下界是 `rc.1`）——它是被 `rc.1` 取代的那一根。
- **`0.4.0-alpha.1` 是 alpha**：0.4 线的第一个预发布，登记它只为让声明面不再把整条 0.4 线
  关在门外；**不构成对 `0.4.0` 正式版的承诺**，正式版发布后另登一条重跑。
- **没跑过的 tuple 一律拦**：`0.1.3` / `0.1.6` / `0.2.2-alpha.1` / `0.3.0-alpha.1` 判假。
  这是 Gitea #254 把 caret 并集换成逐代条款的直接结果——旧写法会把它们顺带放行。

一处可见差异：

| 代次 | 表现 |
|---|---|
| `0.1.2` | 打开「流式投递建议」也不会逐帧浮现，建议仍按整段一次性出现（该代拿不到生成开始/结束的边沿）。其余功能不受影响 |

逐格验证台账（17 个代次 × 5 个验证面，含哪些面在这台机器上判不了）在 [docs/verification.md](docs/verification.md)。

## 已知限制

- 跨会话热度表已持久化（落 `~/.dsh/storages/suggest_ghost_hotness.json`）：重启后频次恢复。宿主没有存储域时（极简 headless 组合）自动降级为内存态，重启清零。**只有出现过两次以上（或被你「固定」）的短语才落盘**：只说过一次的不写入，于是它在**本进程**里照常出现在热度管理里，重启后不再恢复。这不影响补全——「只说过一次」的短语本来就排不进任何 top-K（面板推送的是前 50 条），而那句话的正文仍在会话历史里，历史前缀补全照样找得到它。
- 重启后历史补全与上一轮建议立即可用；但**新回合**的建议仍需等该回合跑完才能生成——这是「预测下一条」的固有代价，不是启动延迟。
- 热度管理面板显示的是推送的前 50 条快照（「共 N 条」展示全量）；更大范围的主机侧搜索未做。
- 面板里的「删除」只清当前统计，再次输入同文本会重新计入；「固定」才是不被淘汰的语义。要「这句永远别再出现」用的是幽灵上的 `forgetKey`（见[配置](#配置)），与「删除」不是一件事。
- LLM 建议只覆盖当前会话；把其他会话的文本也作候选，需开启「跨会话搜索」。
- 每个完成回合都会调一次建议模型（与输入框是否有内容无关）。不需要时可在设置里关闭省 token。
- 卸载插件后新起的实例可能重放上一条遗留载荷（表现为打开页面先看到一条旧建议）。刷新即恢复，不影响后续生成。

## 给插件开发者

- 改 `src/`，构建出 `lib/`，两者一起提交。宿主加载的是 profile 符号链接指向的那一份工作副本，不一定是你正在编辑的那个：开工前跑 `node scripts/artifact-freshness.ts`。
- 想不重启就验证宿主侧改动，用 `pnpm run sandbox` 起隔离实例。
- 分支、PR 与评论的正确形式见 [docs/gitea-workflow.md](docs/gitea-workflow.md)。

对外契约是 `src/index.ts` 里的 `EditableFields`：40 个 `.volatile()` 可调项，由内核投影成设置页表单。空值的含义按字段不同——`provider` 与 `model` 必须成对，`dismissKey` / `forgetKey` 的空串表示「不接管这个动作」，提示词留空或纯空白表示「用内置模板」。

## 技术文档

**完整索引在 [`docs/README.md`](docs/README.md)**。常用的几篇：

- [开发闭环与产物纪律](docs/development.md)：模块地图、哪份副本会被宿主加载、不重启生效、冷启动语义
- [跨内核支持：两套口径、通道迁移与复现方式](docs/cross-kernel-support.md)
- [逐格验证台账](docs/verification.md)
- [内核 settings 双向通道的语义陷阱](docs/internals-cordis-settings-pitfalls.md)
- [Gitea 协作流程](docs/gitea-workflow.md)

## 许可

MIT © wujue。安全与生成管线参考 [dsh-suggest-prompt](https://github.com/studyzy/dsh-suggest-prompt)（MIT）实现。


<div align="center">
  <img src="docs/logo-peek.png?v=1" width="150" alt=""/>
</div>
