<div align="center">
  <img src="docs/banner.png?v=2" alt="dsh-suggest-ghost — ghost autocomplete for DeepSeek Harness Web"/>
</div>

# dsh-suggest-ghost

[English](README.en.md) | **简体中文**

[![version](https://img.shields.io/badge/version-0.12.0-0EA5E9)](https://github.com/dsh-plugin-collection/dsh-suggest-ghost)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![DSH](https://img.shields.io/badge/DeepSeek%20Harness-0.1.2--0.2.2--rc.5-4D6BFE)](https://github.com/deepseek-ai/deepseek-harness)

> DeepSeek Harness Web 输入预测插件：回合结束后用一次辅助 LLM 调用预测你的下一条提示词，草稿为空时以幽灵文本显示在输入框里；输入过程中则从当前会话历史找前缀补全。Tab 整条采纳，→ 逐词采纳。

## 这是什么

纯插件挂载（host 监听回合事件 + client 端 DOM overlay），不改 DSH 任何核心代码。三个模式自动切换：

- **LLM 下一条建议**（草稿为空）：每个回合完成后，把最近几轮对话脱敏后发给建议模型（默认走宿主部署的默认路由，不额外配置；怎么选中那条路由见 [模型路由怎么选](#模型路由怎么选)），产出一条「你大概率会输入的下一句」——Claude Code 同款体验。长会话开启摘要后，早期目标与偏好也会保留，建议质量不随会话长度下降。
- **历史前缀补全**（草稿非空）：zsh autosuggestions 式——从会话历史找前缀命中项，按新近度为主、会话内频次与跨会话热度为辅打分取最优，灰色显示剩余部分。全/半角标点、空白、大小写差异不影响匹配。即时、无网络。
- **停顿续写**（草稿非空）：输入停 `inlineDelayMs`（默认 100ms）后发一次续写请求，把光标处的下半句以幽灵补出，Tab 整条采纳、`→` 逐词采纳。**耗时与体感预期**：`inlineDelayMs` 只决定"何时发请求"，模型返回本身实测 **1.1~17 秒**（2026-10-20 真实环境 42 次生成：最快 1100ms、中位 4900ms、最慢 16986ms），所以停顿后马上等通常看不到。期间再敲字会中止在途请求并重新开始 —— 但**已经到达的那份续写仍会按对齐判据显示**，不再被丢弃，这类中止在宿主日志里逐次可见（`completion-preempted` / `completion-aborted` / `completion-timeout`）。

幽灵文本是 DOM overlay 近似渲染（跟随输入框字体、跟随滚动），不依赖官方 `setGhost` 的输入机能力，所以最低支持代 `0.1.2-rc.1` 上也是完整体验；中文输入法组合期间不拦截按键。

## 效果预览

![实操演示：逐字输入，幽灵浮现，Tab 一键采纳](docs/demo.gif)

**① 历史前缀补全**（草稿非空）——输入到「这是用于建立历史的」，幽灵补出这条历史消息剩下的部分；上方那行小字是「外观 → 键位提示」打开后的实时键位行：

![历史前缀补全实拍](docs/mode-history-real.png)

**② LLM 下一条建议**（草稿为空，回合结束自动预测下一步）：

![LLM 下一条建议实拍](docs/mode-llm-real.png)

深色文字 = 已输入；灰色 = 幽灵建议。**Tab** 整条采纳，**→** 逐词采纳。幽灵文本跟随输入框字体与滚动渲染，不遮挡、不抢焦点；不合意就无视它，继续打字即消失——零成本。

## 安装

**npm 安装（推荐，预构建产物，无需授权）：**

```bash
dsh plugin --profile web add dsh-suggest-ghost
```

> **想改代码请从这里看起：`src/` 是源码，`lib/` 是 `npm run build` 生成的产物。**
> 直接改 `lib/` 会在下次构建时被静默覆盖 —— 细节见 [CONTRIBUTING.md](CONTRIBUTING.md)。

从 GitHub 一行安装（构建产物已随仓库提交，无需本地构建）：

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

## 配置

全部设置在 Settings → Plugins 面板的 Suggest ghost 卡片，保存后即时生效：
卡片文案（字段 label/hint、按钮、徽章）跟随宿主 DSH 界面语言。本插件收录**中文与英文**两套文案，
宿主其余各门界面语言（日语、西班牙语、法语、德语、俄语、葡萄牙语）**落到英文**——与宿主自己给这些
语言写的 `fallback: "en"` 同向，不会在日文界面上印出中文卡片；旧宿主无 locale 服务时仍回退中文。
设置页切换语言后实时跟随，无需刷新。

| 分组 | 字段 |
|---|---|
| LLM 下一条建议 | 启用开关、输入字节上限、输出令牌上限、建议字符上限、参考回合数、转录字符预算、长会话摘要（开关 + 摘要字符预算）、超时（毫秒）、provider / model 路由（**两个都留空 = 跟随部署默认**）、**允许继承会话路由 `inheritSessionRoute`（默认关）**、**流式投递 `streamingDelivery`（默认关）**、**建议推理档位 `suggestionReasoningEffort`（默认为空 = 不传）**、**建议提示词 `suggestionPrompt`（默认为空 = 内置模板）** |
| 历史前缀补全 | 启用开关、跨会话搜索、最大历史条目（0 = 不限）、最少输入字符（历史补全）。六个键位动作都在「键位」分组 |
| 停顿续写 | 启用开关、停顿时长（默认 100ms）、最少输入字符（停顿续写）、续写长度上限、**续写上下文上限 `completionContextChars`（默认 2000）**、**续写推理档位 `completionReasoningEffort`（默认为空 = 不传）**、**续写提示词 `completionPrompt`（默认为空 = 内置模板）** |
| 键位 | **六个动作全部可自定义**：`acceptKey`（下一条建议的采纳）、`localAcceptKey`（历史补全 / 停顿续写的采纳，默认 Tab）、`wordAcceptKey`（逐词采纳，默认 `→`）、`regenKey`（换一条，默认 `Alt+G`）、`dismissKey`（关闭幽灵，默认 `Esc`，**留空 = 不接管这个动作**）、`forgetKey`（**别再补这句**，默认 `Alt+X`，见下条）；另有两个开关（逐词采纳、换一条）挂在各自动作行上，「键位提示」开关在「外观」分区。 |
| 键位表怎么读 | 分区是一张**快捷键表**：一行一个动作，按「哪张仲裁表接管它」分三组（下一条建议 / 历史补全 · 停顿续写 / 所有形态）。组名不是排版选择——它由 `KEY_TABLES` 投影出来，与撞键检测读同一份数据。行右侧的状态（`已关闭` / `不接管` / `同键`）也都由那张表算出，所以界面不可能承诺一个按下去没反应的键；`同键` 的行下面会写出**胜者是谁**（由 `ownerOfKey` 判，不是文案里写死的）。这张表的实际渲染见本节末尾的配图 |
| 别再补这句 | 幽灵出现时按 `Alt+X`，当前这句就**从候选池永久移除**：之后打字不会再补出来，也不会再计入热度（**再打一次也不会复活**），同时从「热度管理」里删掉。可在同一个分区下方的「已忽略」列表里逐条恢复或全部恢复。改键、留空关闭都在 `forgetKey` 里 |
| 外观 | **键位提示 `showKeyHint`（默认关）**：建议出现时在输入框上方加一行当前键位，内容跟随你在「键位」里改过的每一个键；**生成时输入框发光 `boxGlowEnabled`（默认关，实验性）**与**生成时光标呼吸 `caretGlowEnabled`（默认关，实验性）**：回答「它到底在不在生成」的两个独立指示，同时开就是叠加；**流式投递**虽然也改观感，但挂在「LLM 下一条建议」分区里 |
| 语言设置 | **建议语言 `languageMode`（默认「自动」）**：自动按输入证据判本轮语言，界面语言作先验，也可指定简体中文 / 繁體中文 / English / 日本語 / 한국어 / Русский / Français / Deutsch / Español；**界面语言权重 `uiLocaleWeight`（默认 100，界面标注区间 0–500）**：只在「自动」下起作用，越大越贴近界面语言，`0` = 判语言时完全不看界面。这一项管的是**幽灵写什么语言**，与上面说的卡片文案语言是两件事。一条容易踩的边界：新会话第一轮没有任何可判的输入证据，此时直接取界面语言先验，**把权重调成 0 也拉不回英文分支**（权重表达的是「有证据时先验值多少」，零证据没有可比较的对象）；中文界面但习惯写英文提示词的用户，首轮会收到中文续写，第二轮起有真人证据即可被推翻，要固定就显式设 `languageMode` |
| 热度管理 | 跨会话高频短语列表：固定（不参与淘汰、候选恒置顶）、删除、手工新增（默认固定）、清空全部——即时生效，无需保存 |

上表按设置卡的分区顺序排（LLM 下一条建议 → 历史前缀补全 → 停顿续写 → 键位 → 外观 → 语言设置 → 热度管理）；「键位表怎么读」与「别再补这句」两行是键位分区的说明，不是独立分区。

**推理档位为什么默认留空**：`reasoningEffort` 是**按 provider、按 model** 声明的，不是全局开关。
本机 profile 的 18 个模型里有 9 个根本没声明 `reasoningEfforts`（efficient / fast / lite 等），
给它们带任何档位都会在**请求发出之前**被适配器拒掉（`UNSUPPORTED_REASONING_EFFORT`，
实测 0-20ms 失败）。所以默认空串 = 插件不写这个键 = 沿用该路由自己的默认档位。
填了模型没声明的档位也不会让这一轮没有建议：宿主会退一档（不带档位）重发一次，
宿主日志里记 `effort_rejected=1`。也别拿它当「关思考」用——只有显式声明了 `off` / `none`
的路由才接受这类值（qfmodel 连 `off` 都拒，profile 只声明 low/medium/xhigh）。

> 档位能省多少时间取决于模型：同一沙箱内测得 `qfmodel` 缺省 1468ms、带 `low` 828ms
> （约 1.8x），而 `efficient` 缺省就要 6238ms。**换模型比调档位是更大的杠杆（约 4x）**。
> 辅助调用的首块延迟、增量数与请求档位现在都写在留痕行里
> （`suggestion generated …` / `completion generated …`，含
> `first_text_delta_ms` / `first_reasoning_delta_ms` / `outcome=empty|filtered`）。

也可以在 cordis.patch.yml 按 id 覆盖（作为上述项的初始值）。**全 39 项与默认值的权威清单就是设置卡本身**，这里不重抄一遍，只列光看名字配不出正确行为的几项：

```yaml
- id: suggest-ghost
  config:
    provider: ""               # 与 model 成对填写；只填一个 = 半配置 ⇒ 报错，不静默降级
    model: ""                  # 两个都留空 = 跟随部署默认，而不是跟随本会话（见「模型路由怎么选」）
    inheritSessionRoute: false # 打开才跟随本会话最近一次请求的路由
    completionContextChars: 2000  # 与 maxTranscriptChars 取较小者，且只管续写
    dismissKey: "Escape"       # 空串是合法值 = 不接管这个动作（forgetKey 同理），所以别写 null
    forgetKey: "Alt+X"
    wordAcceptKey: Right       # 显示名 Right = 裸右方向键
    suggestionPrompt: ""       # 空串 = 内置模板；纯空白同样算空（见「自定义提示词」）
    completionPrompt: ""
    suggestionReasoningEffort: ""  # 空 = 不传 = 沿用路由默认；档位按 provider 按 model 声明
    completionReasoningEffort: ""
    languageMode: auto         # auto 或指定一种（zh / zh-TW / en / ja / ko / ru / fr / de / es）
    uiLocaleWeight: 100        # 只在 auto 下起作用
```

上面写的就是出厂默认（`src/index.ts` 里各字段的 `.default()`），照抄进 patch 不改变行为；要改就改值。

### 续写带多少上下文（两道上界）

停顿续写读多少历史，取**两者中较小的那个**：

- 「转录字符预算」（`maxTranscriptChars`，默认 12000）—— 两条路径共用的对话记录预算；
- 「续写上下文上限」（`completionContextChars`，默认 2000）—— 只作用于续写的一道额外上界。

为什么续写要单独设限：它跑在**你停手等待**的那条路径上（停顿默认 100ms 就触发），
上下文越长首块延迟越高，所以这道上限与「续写推理档位」是同一族延迟保护。

这道上限一直存在，只是过去藏在代码里的一个常数中。后果是：把「转录字符预算」调到 50000，
续写带回去的历史**长度不变**（实测 12000 / 50000 / 200000 三档都恒定只带约 3 条消息），
而界面上没有任何地方说明为什么。现在它是一个看得见的默认值 —— 想放宽就调这一项，
调大更准但等待更久；填 0 或负数会被拒绝（那会让续写一条上下文都不带，只会重复你的草稿）。

默认 2000 ⇒ 与调整前的行为逐字节相同。

### 模型路由怎么选

建议与续写这两次辅助调用打哪条路由，判据是 `src/generate.ts` 的 `routeOf()`，四条**只有第 3 条算「跟随」**：

1. `provider` 与 `model` **都**填了 ⇒ 用这一对。
2. 只填一个 ⇒ **报错**，不静默降级。填了一半说明有人想指定却没写完，猜另一半必然猜错。
3. 两个都留空且 `inheritSessionRoute: true` ⇒ 先试**本会话最近一次请求用的路由**，试不到退部署默认；两个都没有 ⇒ 报错，错误里写清两条出路。
4. 两个都留空且继承关着（**默认**）⇒ 用宿主的部署默认（`agentDefaultModel`）。

**为什么默认关继承**：开着它，主会话一旦切到一条坏掉的路由（401、配额耗尽），建议与停顿续写会**全部跟着漂过去**，全线哑掉而界面上看不出来。代价是「辅助调用自然跟着主会话走」这个直觉不再成立：想让它们用同一个模型，就去「LLM 下一条建议」分区把开关打开，或者把 `provider` / `model` 显式填成那一对。

设置卡里的 provider / model 是**下拉框**，候选来自宿主模型目录（`src/model-catalog.ts`）；只有目录读不到时才退成手填。两个要么都选，要么都留空。

### 自定义提示词

两条生成路径的 system 提示词都可以从设置页改：**下一条建议的提示词**（`suggestionPrompt`）
与**续写的提示词**（`completionPrompt`），各自一个多行输入框，最长 6000 字。

- **留空 = 内置模板逐字不变**。默认两键都是空串，所以不填的话行为与之前完全一致。
  纯空白同样算留空——一段只有空格换行的模板会让模型收到一句没有任何指令的提示词，
  表现为「乱答但不报错」，比回落到内置难查。
- **填了 = 用它当模板**，里面有三个占位符：

  | 占位符 | 展开成 | 为什么留这个口子 |
  |---|---|---|
  | `{{builtin}}` | 内置模板全文 | 想在内置规则**前后加自己的要求**，不必抄一份全文，也不会因为整段替换而丢掉内置那十几条禁令 |
  | `{{language}}` | 本轮判定出的输出语言 | 语言仍由「建议语言」那一项决定，不会因为自定义提示词而失效 |
  | `{{maxChars}}` | 该路径的字符上限 | 上限还是设置项（`maxSuggestionChars` / 续写长度上限），不该被写死进抄走的模板里 |

  未识别的 `{{xxx}}` **原样发给模型**：吞掉会让人以为生效了，报错会让整次生成静默失败，
  两者都比「照原样发出去」更难排查。

  例：只想在内置模板后面补一条「别建议我提交」——
  ```
  {{builtin}}

  One more rule: never suggest committing, pushing, or anything else not already asked for.
  ```

- **改完不用重启**。写入走内核的 volatile 通道，宿主收到 `settings/document-updated`
  后标脏，下一次生成前重读一次实时值 ⇒ 下一回合就是新提示词。
  生成留痕的行尾带 `prompt=custom` / `prompt=builtin`，用来回答「这一轮用的到底是哪条」
  （判据取自生成侧，不是收口时再读一次配置——那时可能已经是下一份值了）。
- 上限 6000 字判的是**模板**长度，`{{builtin}}` 展开进去的内置全文不占这个额度。
- 输出侧的净化与过滤链**不因自定义而放宽**：字符上限、单行约束、复读过滤照旧生效。
  自定义提示词改变的是"让模型说什么"，不是"允许模型说什么"。



<div align="center">
  <img src="docs/settings-card.png?v=4" width="640" alt="设置卡片顶部：显示设置 + LLM 下一条建议分区"/>
</div>

<div align="center">
  <img src="docs/settings-keybinds.png?v=1" width="640" alt="键位分区是一张快捷键表：三组六行，右侧是键帽与开关，下面接外观与语言设置"/>
</div>

> 两张图是真宿主（DSH 0.2.2-rc.1）里这张卡片的实际渲染，数值与出厂默认一致：上图是卡片顶部与「LLM 下一条建议」分区，
> 下图是「键位」分区那张快捷键表（三组六行），下面接「外观」与「语言设置」。

## 安全

- 默认取最近 3 轮对话发给建议模型，开启长会话摘要后旧消息的关键信息也会保留；发送前自动脱敏常见凭据；输出经净化，不合格回复静默丢弃
- 全程有界：输入字节 / 输出 token / 超时封顶；同回合防重入，新回合作废旧生成，卸载即中止在途请求

## 兼容性

**现状（2026-11-26 那次复跑）**：支持 **9 个代次** —— `0.1.2-rc.1 / 0.1.5-rc.3 / 0.1.7-rc.1 /
0.1.7-rc.2 / 0.2.0-rc.2 / 0.2.1-rc.2 / 0.2.2-alpha.2 / 0.2.2-rc.1 / 0.2.2-rc.5`，总体
**绿 9 / 红 0 / 未判定 0**（明细 `scripts/cross-kernel/out/across-kernels-2026-11-26T09-10-45-659Z.json`，
逐代读数与踩坑见 `scripts/cross-kernel/FINDINGS.md` §22 / §23）。整条 `0.2.2` 线**仍是预发布**：
代次表里最新一根是 `0.2.2-rc.5`（真 GUI 面 2026-11-20 补跑，见下表），这**不是对 `0.2.2`
正式版的承诺**。`engines.dsh` 的上界写成 `<0.2.3-0`，所以 `0.2.2` 正式版一出来准入面自动放行，
届时只需登记代次并重跑；`0.2.3-alpha.*` **不在支持范围**（未登记，engines 也不放行）。
`0.1.1-rc.2` 已从支持列表**删除**：它的前端没有
`remote.settings` 这个服务，而 cordis 对 `inject` 是静态 park（声明了拿不到就整条 fiber 不激活），
运行时降级做不到 —— 硬约束证据与对照实验在 `scripts/cross-kernel/FINDINGS.md` 顶部与 §20。
**下文任何提到 `0.1.1-rc.2` 的段落都是历史记录。**

| DSH 内核 | 准入门禁 | 装配 + 投影注册 | 类型面 | UI 面（真 GUI 有截图） | 设置面（改键能不能写进去） |
|---|---|---|---|---|---|
| `0.1.2-rc.1` | ⚪ 该代不导出 evaluator ⇒ **未判定** | ✅ | ✅ | ✅ FINDINGS §13 | ⚪ 无投影面（键不在该代注册的 schema 里），但写得进、读得回 ⇒ 改键由客户端兜底可用 |
| `0.1.5-rc.3` | ⚪ 同上 ⇒ **未判定** | ✅ | ✅ | ✅ FINDINGS §13 | ⚪ 同上 |
| `0.1.7-rc.1` | ✅ 仅 peer | ✅ | ✅ | ✅ FINDINGS §13 | 🟡 投影面已判定（三键都在设置面上），写面本 harness 测不了 |
| `0.1.7-rc.2` | ✅ 仅 peer | ✅ | ✅ | ✅ FINDINGS §8 / §12 | 🟡 同上 |
| `0.2.0-rc.2` | ✅ 仅 peer | ✅ | ✅ | ✅ FINDINGS §8 | 🟡 同上 |
| `0.2.1-rc.2` | ✅ `engines.dsh` 单独决定 | ✅ | ✅ | ✅ FINDINGS §8 / §12 | 🟡 同上 |
| `0.2.2-alpha.2` | ✅ `engines.dsh` 单独决定 | ✅ | ✅ | ⏳ **未判定**（FINDINGS §20.6，别当绿） | 🟡 同上 |
| `0.2.2-rc.1` | ✅ `engines.dsh` 单独决定 | ✅ | ✅ | ⏳ **未补跑**（登记时只跑四面，见 `generations.mjs` 该条 notes） | 🟡 同上 |
| `0.2.2-rc.5` | ✅ `engines.dsh` 单独决定 | ✅ | ✅ | ✅ FINDINGS §22.8（`docs/cross-kernel-shots/0.2.2-rc.5-ui-ghost.png`，真宿主 + 真 Chromium 那一帧） | 🟡 同上，写面另有真实例读数（见下） |

设置面那一列的 🟡 **不是插件缺陷，是量具的边界**：跨内核回归把插件装成实体副本 + patch 条目，
而内核的 `settings.write()` 要求 profile 里存在「该命名空间的可配置 bundle 条目」
（`dsh-settings/lib/index.js:501-504`），这个合成启动里没有 ⇒ 写面在这里**根本测不了**，
连既有的 `_ops` / `acceptKey` 写也一样。所以总体判定只由**装配面 + 投影面**决定，设置面单列一列。
写面的真实例读数只有一根：沙箱 web 实例（`0.2.2-rc.5`）把 `localAcceptKey` 改成 `F7` →
保存 → 硬刷新仍是 `F7`（FINDINGS §23 / PR !186 的 GUI 取证）。

四条读数纪律：**未判定 ≠ 绿**（前两代根本没有闸，"装配 GREEN"不证明准入验证过）；
**量具测不到 ≠ 通过**（🟡 那一列既不证明改键坏了，也不证明已验证）；
`peerDependencies` 的逐代枚举 ≠ 内核的匹配口径（两套口径的差别见 [docs/cross-kernel-support.md](docs/cross-kernel-support.md)）；
UI 面是五面里唯一能回答"用户到底看见没看见"的那一面，也是**最容易被前四面全绿掩盖**的一支。

安装面与准入面为什么是两套口径、`0.1.7` 那次 settings 体系迁移到底改了什么、以及怎么自己复现一次跨代验证，写在 [docs/cross-kernel-support.md](docs/cross-kernel-support.md)。逐代明细证据在 `scripts/cross-kernel/FINDINGS.md`；代次清单本身只有一处事实来源，就是 `scripts/cross-kernel/generations.mjs`。

## 已知限制

- 跨会话热度表已持久化（宿主 storage 域，落 `~/.dsh/storages/suggest_ghost_hotness.json`）：重启后频次恢复，不再从零累积；宿主无 storage 域（如极简 headless 组合）时自动降级为内存态，重启清零
- **别把「volatile 字段不落盘」当保证**：本插件的 `_ops` / `_push` 实测就写在 profile 文档里，而"消费后清空
  `_ops`"在事件回调里会被内核按 nested transaction 拒掉，所以载荷长期留在盘上，新实例一启动就会重放它
  （隔离实例实测：客户端还没连上就消费了一条遗留 `complete`）。详见 [docs/development.md](docs/development.md) 的冷启动一节与 issue #22
- 重启后历史补全与上一轮建议立即可用（判据是语义而非重启时机）；但**新回合**的建议仍需等该回合跑完才能生成——这是「预测下一条」的固有代价，不是启动延迟
- 热度管理面板显示并过滤的是推送的 top-K 快照（默认 50 条，「共 N 条」展示全量）；更大范围的主机侧搜索未做
- 删除只清当前统计——再次输入同文本会重新计入；「固定」才是不被淘汰的语义。要「这句话永远别再出现」用的是幽灵上的 `forgetKey`（见上表「别再补这句」），与热度面板里那行「删除」不是一件事
- LLM 建议只覆盖当前会话；把其他会话文本并作候选需开启「跨会话搜索」
- 每个完成回合都会调一次建议模型（与输入框是否有内容无关），不需要时可在设置里关闭省 token

## 给插件开发者

三句话能开工，细节都在文档里：

- **改 `src/`，构建出 `lib/`，两者一起提交**。宿主加载 `lib/`，冒烟测试也导入 `lib/` ⇒ 不重建就重跑冒烟，测的仍是旧字节码。
- 宿主加载的是 profile 符号链接指向的那一份**工作副本**，不一定是你正在编辑的那个。开工前跑两条只读的：`node scripts/artifact-freshness.mjs` 与 `node scripts/gitignore-check.mjs`。
- 想不重启就验宿主侧改动，用 `pnpm run sandbox` 起隔离实例；分支、PR 与评论的正确形式见 [docs/gitea-workflow.md](docs/gitea-workflow.md)。

对外契约只有一处：`src/index.ts` 的 `EditableFields`——39 个 `.volatile()` 可调项，由内核投影成设置页表单。**留空与空串的语义按字段不同**（provider 与 model 必须成对、`dismissKey` / `forgetKey` 的空串是「不接管这个动作」这个合法值、提示词空或纯空白都算「用内置模板」），判据见上面[配置](#配置)那节。

## 技术文档

**完整索引在 [`docs/README.md`](docs/README.md)**。常用的几篇：

- [开发闭环与产物纪律](docs/development.md)：模块地图、哪份副本会被宿主加载、宿主层改动怎么不重启就生效、冷启动语义
- [跨内核支持：两套口径、通道迁移与复现方式](docs/cross-kernel-support.md)
- [内核 settings 双向通道的语义陷阱](docs/internals-cordis-settings-pitfalls.md)
- [Gitea 协作流程](docs/gitea-workflow.md)
- [逐代验证台账 `scripts/cross-kernel/FINDINGS.md`](scripts/cross-kernel/FINDINGS.md)

## 许可

MIT © wujue。安全与生成管线参考 [dsh-suggest-prompt](https://github.com/studyzy/dsh-suggest-prompt)（MIT）实现。


<div align="center">
  <img src="docs/logo-peek.png?v=1" width="150" alt=""/>
</div>
