# 逐格验证台账：17 个代次 × 5 个验证面

面向读者的支持声明在 [README 的「支持的 DSH 内核」](../README.md#支持的-dsh-内核)。这篇记的是**验证本身**：每一代跑过哪几面、哪几面在这台机器上判不了、以及为什么总体判定不含设置面。

最近一次全量复跑：2026-12-30（登记 `0.4.0-rc.2` 时，Gitea #241 五续），明细 `../scripts/cross-kernel/out/across-kernels-2026-12-30T08-44-53-692Z.json`，逐代踩坑见 [`../scripts/cross-kernel/FINDINGS.md`](../scripts/cross-kernel/FINDINGS.md) §32。总体 **绿 17 / 红 0 / 未判定 0**（门禁分面另有 2 个未判定，与历轮同）。**前十六代的六项读数逐项核对未被本轮改动影响**（见 FINDINGS §32.3）。

上一次全量复跑：2026-12-25（**Gitea #254：声明面收口 + 登记 `0.3.0-rc.5` 与 `0.4.0-alpha.1`**），明细 `../scripts/cross-kernel/out/across-kernels-2026-12-25T06-43-57-581Z.json`，逐代踩坑见 [`../scripts/cross-kernel/FINDINGS.md`](../scripts/cross-kernel/FINDINGS.md) §31。总体 **绿 16 / 红 0 / 未判定 0**（门禁分面另有 2 个未判定，与历轮同）。**前十四代的六项读数逐项核对未被那轮改动影响**（见 FINDINGS §31.3）。那一轮与前六轮不同：**改的是声明面**——`engines.dsh` 与 6 枚 peer 从此由代次表推导。

最近一次全量复跑：2026-12-22（登记 `0.3.0-rc.4` 时，Gitea #241 四续），明细 `../scripts/cross-kernel/out/across-kernels-2026-12-22T02-25-02-305Z.json`，逐代踩坑见 [`../scripts/cross-kernel/FINDINGS.md`](../scripts/cross-kernel/FINDINGS.md) §30。总体 **绿 14 / 红 0 / 未判定 0**（门禁分面另有 2 个未判定：0.1.2-rc.1 与 0.1.5-rc.3 的 `dsh-app-boot` 不导出 `evaluatePluginCompatibility`，那两代根本没有准入闸）。**前十三代的读数已逐项核对未被本轮改动影响**（六项全等，见 FINDINGS §30.3）。

上一次全量复跑：2026-12-17（登记 `0.3.0-rc.3` 时，Gitea #241 三续），明细 `../scripts/cross-kernel/out/across-kernels-2026-12-17T11-00-38-988Z.json`，当时是 13 代 **绿 13 / 红 0 / 未判定 0**。**前十二代的读数已逐项核对未被那轮改动影响**（六项全等，见 FINDINGS §29.3）。

上一次全量复跑：2026-12-15（登记 `0.3.0-rc.2` 时，Gitea #241 续），明细 `../scripts/cross-kernel/out/across-kernels-2026-12-15T01-32-04-454Z.json`，当时是 12 代 **绿 12 / 红 0 / 未判定 0**。**前十代的读数已逐项核对未被那轮改动影响**（六项全等，见 FINDINGS §27.3）。

上一次全量复跑：2026-12-14（登记 `0.3.0-rc.1` 时，Gitea #241），明细 `../scripts/cross-kernel/out/across-kernels-2026-12-14T01-55-03-986Z.json`，当时是 11 代 **绿 11 / 红 0 / 未判定 0**。

上一次全量复跑：2026-12-11（登记 `0.2.3-alpha.4` 时），明细 `../scripts/cross-kernel/out/across-kernels-2026-12-11T09-10-01-402Z.json`，当时是 10 代 **绿 10 / 红 0 / 未判定 0**。**本轮已逐项核对前十代的读数未被量具改动影响**（`found` / `shapes` / `applyRan` / `loaderMounted` / `registrationCount` / `verdict` 六项全等，见 FINDINGS §25.3）。

再上一次：2026-11-26，明细 `../scripts/cross-kernel/out/across-kernels-2026-11-26T09-10-45-659Z.json`，当时是 9 代 **绿 9 / 红 0 / 未判定 0**。

| DSH 内核 | 准入门禁 | 装配 + 投影注册 | 类型面 | UI 面（真 GUI 有截图） | 设置面（改键能不能写进去） |
|---|---|---|---|---|---|
| `0.1.2-rc.1` | ⚪ 该代不导出 evaluator ⇒ 未判定 | ✅ | ✅ | ✅ FINDINGS §13 | ⚪ 无投影面：键不在该代注册的 schema 里，但写得进、读得回 ⇒ 改键由客户端兜底可用 |
| `0.1.5-rc.3` | ⚪ 同上 ⇒ 未判定 | ✅ | ✅ | ✅ FINDINGS §13 | ⚪ 同上 |
| `0.1.7-rc.1` | ✅ 仅 peer | ✅ | ✅ | ✅ FINDINGS §13 | 🟡 投影面已判定（三键都在设置面上），写面本 harness 测不了 |
| `0.1.7-rc.2` | ✅ 仅 peer | ✅ | ✅ | ✅ FINDINGS §8 / §12 | 🟡 同上 |
| `0.2.0-rc.2` | ✅ 仅 peer | ✅ | ✅ | ✅ FINDINGS §8 | 🟡 同上 |
| `0.2.1-rc.2` | ✅ `engines.dsh` 单独决定 | ✅ | ✅ | ✅ FINDINGS §8 / §12 | 🟡 同上 |
| `0.2.2-alpha.2` | ✅ `engines.dsh` 单独决定 | ✅ | ✅ | ⏳ 未判定（FINDINGS §20.6，别当绿） | 🟡 同上 |
| `0.2.2-rc.1` | ✅ `engines.dsh` 单独决定 | ✅ | ✅ | ⏳ 未补跑（登记时只跑四面，见 `generations.ts` 该条 notes） | 🟡 同上 |
| `0.2.2-rc.5` | ✅ `engines.dsh` 单独决定 | ✅ | ✅ | ✅ FINDINGS §22.8（`docs/cross-kernel-shots/0.2.2-rc.5-ui-ghost.png`，真宿主 + 真 Chromium 那一帧） | 🟡 同上，写面另有真实例读数（见下） |
| `0.2.3-alpha.4` | ✅ `engines.dsh` 单独决定 | ✅ | ✅ | ⏳ 未判定（登记时只跑四面，见 `generations.ts` 该条 notes） | 🟡 同上 |
| `0.3.0-rc.1` | ✅ `engines.dsh` 单独决定 | ✅ | ✅ | ✅ FINDINGS §26.6（`docs/cross-kernel-shots/0.3.0-rc.1-ui-ghost.png`，真沙箱实例 + 真 Chromium + 真模型回合，`shown=true` / 18 字符） | 🟡 同上 |
| `0.3.0-rc.2` | ✅ `engines.dsh` 单独决定 | ✅ | ✅ | ✅ FINDINGS §27.2（`docs/cross-kernel-shots/0.3.0-rc.2-ui-ghost.png`，真沙箱实例 + 真 Chromium + 真模型回合） | 🟡 同上 |
| `0.3.0-rc.3` | ✅ `engines.dsh` 单独决定 | ✅ | ✅ | ✅ FINDINGS §29.2（`docs/cross-kernel-shots/0.3.0-rc.3-ui-ghost.png`，真沙箱实例 + 真 Chromium + 真模型回合，`shown=true` / 18 字符） | 🟡 同上 |
| `0.3.0-rc.4` | ✅ `engines.dsh` 单独决定 | ✅ | ✅ | ✅ FINDINGS §30.2（`docs/cross-kernel-shots/0.3.0-rc.4-ui-ghost.png`，真沙箱实例 + 真 Chromium + 真模型回合，`shown=true` / 4 字符） | 🟡 同上 |
| `0.3.0-rc.5` | ✅ `engines.dsh` 单独决定 | ✅ | ✅ | ✅ FINDINGS §31.2（`docs/cross-kernel-shots/0.3.0-rc.5-ui-ghost.png`，真沙箱实例 + 真 Chromium + 真模型回合） | 🟡 同上 |
| `0.4.0-alpha.1` | ✅ `engines.dsh` 单独决定 | ✅ | ✅ | ✅ FINDINGS §31.2（`docs/cross-kernel-shots/0.4.0-alpha.1-ui-ghost.png`，真沙箱实例 + 真 Chromium + 真模型回合，`shown=true` / 13 字符） | 🟡 同上 |
| `0.4.0-rc.2` | ✅ `engines.dsh` 单独决定 | ✅ | ✅ | ✅ FINDINGS §32.2（`docs/cross-kernel-shots/0.4.0-rc.2-ui-ghost.png`，真沙箱实例 + 真 Chromium + 真模型回合，`shown=true` / 15 字符） | 🟡 同上 |

## 设置面那一列的 🟡 是量具边界，不是插件缺陷

跨内核回归把插件装成实体副本 + patch 条目，而内核的 `settings.write()` 要求 profile 里存在「该命名空间的可配置 bundle 条目」（`dsh-settings/lib/index.js:501-504`）。这个合成启动里没有，所以写面在这里根本测不了——连既有的 `_ops` / `acceptKey` 写也一样，不是本单引入的缺口。

## 流式逐帧（`streamingDelivery`）怎么判，以及 `0.3.0-rc.2` 的一根读数

这一面**不在上面那张表里**：表里五面回答的是"装得上吗、画得出来吗"，
而流式回答的是"建议是整块到达还是逐段到达"。判据只在**浏览器侧**，两路互相独立：

- console 留痕 `stream open` / `stream frame=N final=… chars=…`；
- DOM 侧 `#dsh-suggest-ghost-overlay` 的 `dataset.streamFrames`，与上面逐格对齐。

⚠️ **宿主日志判不了这一面**：`stream channel registered` / `stream turn closed` 都是
debug 级，默认阈值 `warn` 会吞掉 ⇒ 日志里 0 行与"没走流式"同形（FINDINGS §26.8）。

`0.3.0-rc.2` 真实例读数（2026-12-15，FINDINGS §26.8）：
`frame=1 final=0 chars=2` → **121ms 后** `frame=2 final=1 chars=4`，两帧分开到达、
DOM 与 console 四列全等；宿主端点探针对照（`ghostStream/nope` 回 `invocation-unavailable`
而 `ghostStream/suggest` 不回）证明端点真被解析到。
⇒ 通道活着：§26 那条陈旧软链的修法在宿主重启后生效。

## 第六列：输入区浮层槽位（2026-12-03 补）

键位提示与失败提示都注册在宿主槽位 `conversation.input.overlay` 上，客户端外层只有一个能力
检查 `if (ctx.slots !== undefined)`。所以这一列回答的问题是：**那两行字有没有地方可画**。

```
$ npm run verify:overlay-slot
槽位探针：conversation.input.overlay
  0.1.2-rc.1     ✅ 提供该槽 命中 4 个文件
  0.1.5-rc.3     ✅ 提供该槽 命中 5 个文件
  0.1.7-rc.1     ✅ 提供该槽 命中 5 个文件
  0.1.7-rc.2     ✅ 提供该槽 命中 5 个文件
  0.2.0-rc.2     ✅ 提供该槽 命中 5 个文件
  0.2.1-rc.2     ✅ 提供该槽 命中 5 个文件
  0.2.2-alpha.2  ✅ 提供该槽 命中 5 个文件
  0.2.2-rc.1     ✅ 提供该槽 命中 5 个文件
  0.2.2-rc.5     ✅ 提供该槽 命中 5 个文件
  0.2.3-alpha.4  ✅ 提供该槽 命中 6 个文件
  0.3.0-rc.1     ✅ 提供该槽 命中 7 个文件
  0.3.0-rc.2     ✅ 提供该槽 命中 7 个文件
合计：12 代次 | 提供 12 | 不提供 0 | 未判定 0
```

判据是**在被测代次的已安装树里找那个槽名的声明处**（只读文件，不装包、不跑内核）：
找得到 = 提供；找不到 = 不提供；树没装 = 未判定（不是通过）。声明处是
`@deepseek-ai/dsh-client-ui-input-trigger/lib/client.js`。

这一列的价值是**守卫**而不是补洞（2026-12-15 补跑 `0.3.0-rc.2`：12 代全提供）：补它之前我猜"某代次可能不提供该槽 ⇒ 失败提示静默不出现"，
实测十二个代次全提供，那个洞今天不存在。将来哪一版内核把它去掉，这里会 ❌，
而不是让用户对着一个不显示的提示行猜。

因此**总体判定只由装配面 + 投影面决定**，设置面单列一列报出去：把它计入总体会让 9 代全部从绿变"未判定"，那等于用一把测不到的尺子覆盖掉已有的信号。

写面的真实例读数目前只有一根：沙箱 web 实例（`0.2.2-rc.5`）把 `localAcceptKey` 改成 `F7` → 保存 → 硬刷新仍是 `F7`（FINDINGS §23 / PR !186 的 GUI 取证）。

## 四条读数纪律

1. **未判定 ≠ 绿**。`0.1.2` / `0.1.5` 那两代根本没有准入门禁，"装配 GREEN"不证明准入被验证过。
2. **量具测不到 ≠ 通过**。🟡 那一列既不证明改键坏了，也不证明已验证。
3. **`peerDependencies` 的逐代枚举 ≠ 内核的匹配口径**。两套口径的差别见 [cross-kernel-support.md](./cross-kernel-support.md)。
4. **UI 面是五面里唯一能回答"用户到底看见没看见"的一支**，也最容易被前四面全绿掩盖。四面全绿而真 GUI 没跑过，结论只能写到"未判定"。

## 复跑

```bash
npm run verify:kernels        # 十六代回归；代次清单只有一处事实来源：scripts/cross-kernel/generations.ts
node scripts/cross-kernel/type-surface.ts   # 类型面
node --experimental-strip-types scripts/declaration-ceiling-smoke.ts          # 声明面与代次表同源
node --experimental-strip-types scripts/kernel-compat-shape-smoke.ts          # 探针格表与代次表逐格对齐
```

新增一根内核时的动作顺序（Gitea #254 之后）：

1. 登记进 `scripts/cross-kernel/generations.ts`（含该 tuple 的 `ceiling`）；
2. `src/kernel-compat.ts` 四个探针各补一格；
3. `node --experimental-strip-types scripts/sync-declaration.ts` —— 由代次表推导
   `engines.dsh` 与 6 枚 peer，**别手抄**；
4. 复跑四面 + 上面两条闸。

**第 3 步取代了原先的「补枚举项 / 追加 tuple 条款」**。#254 之前那里写的是两条规矩：
「只有安装面需要补 peer 枚举项」与「补 `engines.dsh` 时追加新条款、不要改上一根的上界，
否则 `0.2.4` ~ `0.2.99` 这些从未发布也从未验过的版本会一起被放行」。两条都被实测推翻过：

- 「追加条款」保住了错的一侧——caret 追加同样在放行未验证的代次
  （`^0.1.2-rc.1` 把 `0.1.3` / `0.1.6` 都放行了），而 ≤0.2.0 的内核**只读 peer**；
- 「改上界」的真正代价只有一个——`<0.4.0-0` 连 `0.4.0-alpha.1` 都挡住
  （semver 里 `0.4.0-alpha.1 > 0.4.0-0`）。

现在逐代一条 `>=id <该段上界`，未验证的 tuple 照样拦得住，0.4 线也进得来。
方向判据钉在 `scripts/declaration-ceiling-smoke.ts`。

顶段上界的普查登记与 **0.4.0 换线动作清单**在
[cross-kernel-support.md](./cross-kernel-support.md#软上限普查与换线动作清单2026-12-15gitea-246)；
该清单 2026-12-25 已走完一遍，第 3 步就地改写过（原文保留在那一节里）。

逐轮踩坑见 [`../scripts/cross-kernel/FINDINGS.md`](../scripts/cross-kernel/FINDINGS.md)；本轮（登记 `0.3.0-rc.1`）是 §25，其中 §25.2 又是一条**量具欠新内核**的假红（`sessionProjections.registrations` → `viewCells` 改名），§24.4 / §24.5 是上一轮的同族两条。
