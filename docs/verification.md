# 逐格验证台账：9 个代次 × 5 个验证面

面向读者的支持声明在 [README 的「支持的 DSH 内核」](../README.md#支持的-dsh-内核)。这篇记的是**验证本身**：每一代跑过哪几面、哪几面在这台机器上判不了、以及为什么总体判定不含设置面。

最近一次全量复跑：2026-11-26，明细 `../scripts/cross-kernel/out/across-kernels-2026-11-26T09-10-45-659Z.json`，逐代踩坑见 [`../scripts/cross-kernel/FINDINGS.md`](../scripts/cross-kernel/FINDINGS.md) §22 / §23。总体 **绿 9 / 红 0 / 未判定 0**。

| DSH 内核 | 准入门禁 | 装配 + 投影注册 | 类型面 | UI 面（真 GUI 有截图） | 设置面（改键能不能写进去） |
|---|---|---|---|---|---|
| `0.1.2-rc.1` | ⚪ 该代不导出 evaluator ⇒ 未判定 | ✅ | ✅ | ✅ FINDINGS §13 | ⚪ 无投影面：键不在该代注册的 schema 里，但写得进、读得回 ⇒ 改键由客户端兜底可用 |
| `0.1.5-rc.3` | ⚪ 同上 ⇒ 未判定 | ✅ | ✅ | ✅ FINDINGS §13 | ⚪ 同上 |
| `0.1.7-rc.1` | ✅ 仅 peer | ✅ | ✅ | ✅ FINDINGS §13 | 🟡 投影面已判定（三键都在设置面上），写面本 harness 测不了 |
| `0.1.7-rc.2` | ✅ 仅 peer | ✅ | ✅ | ✅ FINDINGS §8 / §12 | 🟡 同上 |
| `0.2.0-rc.2` | ✅ 仅 peer | ✅ | ✅ | ✅ FINDINGS §8 | 🟡 同上 |
| `0.2.1-rc.2` | ✅ `engines.dsh` 单独决定 | ✅ | ✅ | ✅ FINDINGS §8 / §12 | 🟡 同上 |
| `0.2.2-alpha.2` | ✅ `engines.dsh` 单独决定 | ✅ | ✅ | ⏳ 未判定（FINDINGS §20.6，别当绿） | 🟡 同上 |
| `0.2.2-rc.1` | ✅ `engines.dsh` 单独决定 | ✅ | ✅ | ⏳ 未补跑（登记时只跑四面，见 `generations.mjs` 该条 notes） | 🟡 同上 |
| `0.2.2-rc.5` | ✅ `engines.dsh` 单独决定 | ✅ | ✅ | ✅ FINDINGS §22.8（`docs/cross-kernel-shots/0.2.2-rc.5-ui-ghost.png`，真宿主 + 真 Chromium 那一帧） | 🟡 同上，写面另有真实例读数（见下） |

## 设置面那一列的 🟡 是量具边界，不是插件缺陷

跨内核回归把插件装成实体副本 + patch 条目，而内核的 `settings.write()` 要求 profile 里存在「该命名空间的可配置 bundle 条目」（`dsh-settings/lib/index.js:501-504`）。这个合成启动里没有，所以写面在这里根本测不了——连既有的 `_ops` / `acceptKey` 写也一样，不是本单引入的缺口。

因此**总体判定只由装配面 + 投影面决定**，设置面单列一列报出去：把它计入总体会让 9 代全部从绿变"未判定"，那等于用一把测不到的尺子覆盖掉已有的信号。

写面的真实例读数目前只有一根：沙箱 web 实例（`0.2.2-rc.5`）把 `localAcceptKey` 改成 `F7` → 保存 → 硬刷新仍是 `F7`（FINDINGS §23 / PR !186 的 GUI 取证）。

## 四条读数纪律

1. **未判定 ≠ 绿**。`0.1.2` / `0.1.5` 那两代根本没有准入门禁，"装配 GREEN"不证明准入被验证过。
2. **量具测不到 ≠ 通过**。🟡 那一列既不证明改键坏了，也不证明已验证。
3. **`peerDependencies` 的逐代枚举 ≠ 内核的匹配口径**。两套口径的差别见 [cross-kernel-support.md](./cross-kernel-support.md)。
4. **UI 面是五面里唯一能回答"用户到底看见没看见"的一支**，也最容易被前四面全绿掩盖。四面全绿而真 GUI 没跑过，结论只能写到"未判定"。

## 复跑

```bash
npm run verify:kernels        # 九代回归；代次清单只有一处事实来源：scripts/cross-kernel/generations.mjs
node scripts/cross-kernel/type-surface.mjs   # 类型面
```

新增一根内核时的动作顺序：登记进 `generations.mjs` → 复跑 → 只有安装面需要补 peer 枚举项（准入面不需要，理由见两套口径那节）。`0.2.2-rc.1` 与 `0.2.2-rc.5` 都没有补枚举项，只登记 + 重跑就全绿。
