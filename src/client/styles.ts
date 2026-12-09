/**
 * SuggestGhost 设置卡片样式（裸表单 + section 分组布局）。
 *
 * 视觉对齐官方 SettingsForm（dsh-client-ui-primitives）：无卡片容器，
 * 字段按 section 分组，每组有标题，底部保存按钮。sgc- 前缀防冲突。
 *
 * 关键值从 dsh-later/styles.ts 复制（官方风格参考实现）。
 */

export const STYLE_ID = 'dsh-suggest-ghost-card-css';

const COMPONENTS = [
  /* ==================== 表单根 ==================== */
  /* 裸表单，无卡片容器（对齐官方 SettingsForm） */
  '.sgc-settings-form{display:flex;flex-direction:column}',

  /* ==================== Section 分组 ==================== */
  '.sgc-section{padding:16px 0}',
  '.sgc-section-heading{margin:0;font-size:13px;font-weight:600;line-height:1.5;color:var(--dsw-alias-label-primary)}',
  /* 实验性徽章：数值照抄 dsh-later 的 .ss-section-beta（同一视觉语言，跨插件一致）。 */
  '.sgc-beta{display:inline-flex;align-items:center;padding:1px 8px;margin-left:8px;font-size:11px;font-weight:500;line-height:17px;color:var(--dsw-alias-state-business-primary);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 10%,transparent);border-radius:999px;corner-shape:round;white-space:nowrap;vertical-align:middle}',
  '.sgc-section-fields{display:flex;flex-direction:column}',
  /* 两列并排网格（对齐 dsh-later 的 grid 布局） */
  '.sgc-section-fieldsGrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}',

  /* ==================== 字段 ==================== */
  '.sgc-field{display:flex;flex-direction:column;gap:6px;padding:12px 0}',
  // 路由三栏：provider | model | 档位（档位合法集由 model 决定 ⇒ 必须同栏）
  '.sgc-routePair{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}',
  '@media (max-width:1100px){.sgc-routePair{grid-template-columns:repeat(2,minmax(0,1fr))}}',
  '@media (max-width:720px){.sgc-routePair{grid-template-columns:minmax(0,1fr)}}',
  // 通用成对分组：两个短控件并排；中屏以下堆叠
  '.sgc-pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}',
  '@media (max-width:900px){.sgc-pair{grid-template-columns:minmax(0,1fr)}}',
  '.sgc-fieldHead{display:flex;align-items:center;gap:8px}',
  '.sgc-label-group{display:flex;align-items:center;gap:4px;flex:1;min-width:0}',
  '.sgc-label{min-width:0;color:var(--dsw-alias-label-primary);flex:1;font-size:13px;font-weight:500;line-height:1.5}',

  /* ==================== 输入框 ==================== */
  '.sgc-input{box-sizing:border-box;width:100%;min-height:36px;padding:0 12px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:1.5}',
  '.sgc-input:focus-visible{outline:none;border-color:var(--dsw-alias-state-business-primary)}',
  '.sgc-input:disabled{color:var(--dsw-alias-label-tertiary);cursor:default}',
  '.sgc-inputInvalid{border-color:var(--dsw-alias-state-error-primary)}',
  '.sgc-inputReadOnly{opacity:.6;cursor:not-allowed}',
  /* 多行提示词（Gitea #182）。必须排在 `.sgc-input` **之后**：两条选择器特异性相同，
     靠顺序覆盖 padding / min-height。等宽是因为提示词里要看占位符与换行，比例字体下
     `{{builtin}}` 这种连续花括号容易看串行。 */
  /* ⚠️ `min-height:120px` 是提示词（5 行）的缺省尺寸。目录列表只要 2 行——那个常量会把它
     撑回 120px，于是 `rows={2}` 白设（真宿主实测的形态：一个 5 行高的空框，用户反馈
     「这个输入框不太适合」）。下面那条 `.sgc-dirField .sgc-textarea` 覆盖它。 */
  '.sgc-textarea{min-height:120px;padding:8px 12px;line-height:1.6;resize:vertical;overflow:auto;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px}',

  /* ==================== 目录列表（#227 续） ==================== */
  /* 只放一两行路径 ⇒ 高度跟着 rows 走，不再被提示词的 120px 抬起来。 */
  '.sgc-dirField .sgc-textarea{min-height:0}',
  /* 按钮行：按钮左、路径右（路径用等宽小字、超长省略，点按钮前能看清加的是哪一个）。 */
  '.sgc-dirActions{display:flex;align-items:center;gap:8px;margin-top:6px}',
  /* ⚠️ token 名必须是 `bg-layer-1`/`bg-layer-2`：`bg-l0`/`bg-l1` 在本宿主里**不存在**
     （实测 getPropertyValue 返回空），写错等于没有背景色——按钮会变成纯文字。
     同一先例见 `.sgc-hotRow:hover{background:var(--dsw-alias-bg-layer-2)}`。 */
  '.sgc-dirAdd{flex:none;padding:4px 10px;border-radius:6px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:12px;cursor:pointer;transition:background-color 100ms ease}',
  '.sgc-dirAdd:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}',
  '.sgc-dirAdd:disabled{opacity:.55;cursor:default}',
  '.sgc-dirHint{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-size:12px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}',

  /* ==================== 快捷键按钮 ==================== */
  /* 键位表（Gitea #157 续的排版改版）：一行一个动作，左=动作名、中=状态、右=键帽 + ⓘ。
     为什么不用 .sgc-field 那套「标签在上、控件在下」：键帽的值只有 3~8 个字符，
     撑满 959px 的按钮等于 97% 死空间，而眼睛要从最左的值扫到最右的 ⓘ（实测 952px）。
     表格化后行高从 90px 压到 44px，扫读只走一列。 */
  '.sgc-kbGroup{margin-top:10px}',
  '.sgc-kbGroupHead{display:flex;align-items:baseline;gap:8px;margin:0 0 2px;padding:0 0 4px;border-bottom:.5px solid var(--dsw-alias-border-l2)}',
  '.sgc-kbGroupTitle{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary);letter-spacing:.02em}',
  '.sgc-kbGroupScope{font-size:11px;color:var(--dsw-alias-label-tertiary)}',
  '.sgc-kbRow{display:grid;grid-template-columns:minmax(0,1fr) 60px 36px 96px 24px;gap:10px;align-items:center;min-height:36px;padding:4px 0}',
  '.sgc-kbLabel{flex:1;min-width:0;font-size:13px;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  '.sgc-kbState{font-size:11px;color:var(--dsw-alias-label-tertiary)}',
  '.sgc-kbStateWarn{color:var(--dsw-alias-state-warn-primary)}',
  '.sgc-kbRowOff .sgc-kbLabel,.sgc-kbRowOff .sgc-key{opacity:.45}',
  '.sgc-kbSwitchSlot{width:36px;height:20px;flex:none}',
  '.sgc-kbState{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  '.sgc-key.sgc-keyCompact{width:100%;min-width:0;text-align:center;padding:0 10px;min-height:32px}',
  '.sgc-kbRow .sgc-help{grid-column:1/-1}',
  '.sgc-kbWarns{grid-column:1/-1;margin:0 0 4px;font-size:12px;color:var(--dsw-alias-state-warn-primary)}',
  '.sgc-keyRow{display:flex;gap:8px;align-items:stretch}',
  '.sgc-keyRow>.sgc-key{flex:1 1 auto;min-width:0}',
  '.sgc-keyReset{appearance:none;flex:0 0 auto;cursor:pointer;border:.5px solid var(--dsw-alias-border-l4);background:transparent;color:var(--dsw-alias-label-secondary);border-radius:var(--dsw-radius-md,8px);padding:0 10px;font-size:12px}',
  '.sgc-keyReset:hover:not(:disabled){color:var(--dsw-alias-label-primary)}',
  '.sgc-keyReject{margin:4px 0 0;font-size:12px;color:var(--dsw-alias-state-error-primary)}',
  '.sgc-keyWarn{margin:4px 0 0;font-size:12px;color:var(--dsw-alias-state-warn-primary)}',
  '.sgc-section-note{margin:0 0 10px;font-size:12px;color:var(--dsw-alias-label-secondary)}',
  '.sgc-key{box-sizing:border-box;width:100%;appearance:none;font:inherit;text-align:left;cursor:pointer;border:.5px solid var(--dsw-alias-border-l4);background:var(--dsw-alias-bg-layer-3);min-height:36px;color:var(--dsw-alias-label-primary);border-radius:var(--dsw-radius-md,8px);padding:0 12px;font-size:13px;line-height:1.5}',
  '.sgc-key:focus-visible{border-color:var(--dsw-alias-state-business-primary);outline:none}',
  '.sgc-key:disabled{color:var(--dsw-alias-label-tertiary);cursor:default}',
  '.sgc-keyCapturing,.sgc-keyCapturing:focus-visible{border-color:var(--dsw-alias-brand-primary)}',

  /* ==================== 帮助按钮 ==================== */
  '.sgc-help-btn{width:24px;height:24px;padding:0;flex:none;display:inline-flex;align-items:center;justify-content:center;background:none;border:none;border-radius:8px;cursor:pointer;color:var(--dsw-alias-label-tertiary)}',
  '.sgc-help-btn:hover,.sgc-help-btnOpen{color:var(--dsw-alias-label-secondary)}',
  '.sgc-help-btn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-1px}',

  /* ==================== 帮助展开区 ==================== */
  '.sgc-help{margin:0;padding:10px 0 0;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary)}',
  '.sgc-help p{margin:0}',

  /* ==================== Toggle 行（布尔字段） ==================== */
  '.sgc-toggle-row{display:flex;align-items:center;justify-content:space-between;gap:16px}',
  '.sgc-toggle-label{flex:1;min-width:0;font-size:13px;font-weight:500;line-height:1.5;color:var(--dsw-alias-label-primary)}',
  '.sgc-toggle-switch{position:relative;width:36px;height:20px;flex:none;background:var(--dsw-alias-bg-module-platform);border-radius:999px;cursor:pointer;transition:background var(--ds-transition-duration-fast) var(--ds-ease-in-out);border:none;padding:0}',
  '.sgc-toggle-switch[aria-checked="true"]{background:var(--dsw-alias-state-business-primary)}',
  '.sgc-toggle-switch::after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:999px;background:#fff;transition:transform var(--ds-transition-duration-fast) var(--ds-ease-in-out)}',
  '.sgc-toggle-switch[aria-checked="true"]::after{transform:translateX(16px)}',
  '.sgc-toggle-switch:disabled{opacity:0.4;cursor:default}',
  '.sgc-toggle-switch:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}',
  '.sgc-toggle-description{margin:0;padding:0 0 0;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary)}',

  /* ==================== 只读/策略字段提示 ==================== */
  '.sgc-configOnly{color:var(--dsw-alias-label-tertiary);margin:2px 0 0;font-size:11px;line-height:1.4}',
  '.sgc-invalid{color:var(--dsw-alias-state-error-primary);margin:0;font-size:12px;line-height:1.5}',
  '.sgc-hint{color:var(--dsw-alias-label-tertiary);margin:0;font-size:12px;line-height:1.5}',
  '.sgc-readOnly{color:var(--dsw-alias-label-tertiary);margin:12px 0 0;font-size:12px;line-height:1.5}',

  /* ==================== 底部操作栏 ==================== */
  // 官方 SettingsForm 的 footer 是**左对齐**（按钮在内容下方靠左），不是右下角；状态文字用 margin-left:auto 顶到最右。
  '.sgc-footer{align-items:center;gap:8px;padding-top:16px;display:flex;justify-content:flex-start;flex-wrap:wrap}',
  '.sgc-status{margin-left:auto;min-width:0;color:var(--dsw-alias-state-success-primary);font-size:12px;line-height:1.5}',
  // 底部操作栏按钮：**照官方 Button 的口径**（此前用错 token ⇒ 与官方观感不一致的根源）
  //   官方主按钮：background:--dsw-alias-button-primary-fill / color:--dsw-alias-label-primary-foreground / font-weight:500
  //   官方次按钮(ghost)：background:--dsw-alias-button-ghost-active-fill + inset 边框
  // 旧实现把 `label-primary`（正文色）当底色、`bg-layer-3` 当文字色 —— 那是反色按钮，官方不这么画；
  // 尺寸也从 13px/5px 对齐到官方 14px/22px 行高。
  '.sgc-save{appearance:none;font:inherit;cursor:pointer;border:1px solid transparent;border-radius:8px;padding:6px 14px;font-size:14px;line-height:22px;display:inline-flex;align-items:center;justify-content:center;min-height:34px}',
  '.sgc-save{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);font-weight:500}',
  '.sgc-save:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}',
  '.sgc-save:disabled{opacity:.4;cursor:default}',
  '.sgc-save:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',

  /* ==================== 折叠分组头（对齐官方 DisclosureRow） ==================== */
  /*
   * 用户反馈：「参数设置页面中这是可以点击展开的，但看起来完全没有给人可以点击展开的感觉」。
   *
   * 旧形态为什么不像可点控件：标题是 13px/600/`label-primary`（这是**正文小标题**的字重与
   * 颜色），`padding:0` 让点击区紧贴文字，且**悬停时零变化**——唯一的可点线索是
   * `cursor:pointer`，而它在触控板/截图里都看不见。
   *
   * 现在的视觉语言照官方 `@deepseek-ai/dsh-client-ui-primitives` 的 `DisclosureRow`
   * （`lib/DisclosureRow.module.css`，0.2.0-rc.2）：
   *   `.row:hover{color:secondary}` + `transition:color 100ms ease`（整行文字变亮）
   *   24px 定高 + 16px 图标位（行边界明确，不像一行散文）
   *   箭头随悬停从淡到实（官方更激进：`chevronHover{opacity:0}` 悬停才显形；
   *   这里保留一个常显的淡箭头，因为它同时是**展开态指示器**——完全隐形会让
   *   "现在是不是展开的"也无从判断）
   *
   * ⚠️ 背景用 `--dsw-alias-bg-layer-2`（与 `.sgc-hotRow:hover` 同一个 token、
   * 同一个先例）。**不许**写 `--dsw-alias-bg-l0`/`bg-l1`：那两个名字在本宿主里
   * 不存在（实测 `getPropertyValue` 返回空），写上去等于没有背景，且 `background`
   * 为空值时按钮连底色都没有（`.sgc-dirAdd` 就踩过这个）。
   */
  '.sgc-sectionBtn{appearance:none;width:100%;font:inherit;background:none;border:0;text-align:left;'
    + 'cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:8px;'
    + 'color:var(--dsw-alias-label-tertiary);font-size:13px;font-weight:500;'
    + 'line-height:24px;padding:0 8px;border-radius:6px;'
    + 'transition:color 100ms ease,background-color 100ms ease}',
  '.sgc-sectionBtn:hover{color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2)}',
  '.sgc-sectionBtn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px;border-radius:6px}',
  '.sgc-sectionBtnText{min-width:0}',
  /* 箭头：平时 .65 透明，悬停到 1（官方那套 opacity 过渡的缓和版）。 */
  '.sgc-chevron{color:inherit;opacity:.65;flex:none;transition:transform .16s,opacity 100ms ease}',
  '.sgc-sectionBtn:hover .sgc-chevron{opacity:1}',
  '.sgc-chevronOpen{transform:rotate(180deg)}',
  /* 240 缩进对齐：按钮有 8px 内padding，标题文字因此比 section 正文右移 8px；
     用负 margin 把**整行**（含背景块）拉回原左边界，视觉上标题仍在原位。 */
  '.sgc-collapsible{display:flex;flex-direction:column;margin:0 -8px}',
  '@media (prefers-reduced-motion:reduce){.sgc-sectionBtn,.sgc-chevron{transition:none}}',
  '.sgc-hotList{display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;overflow:hidden;max-height:320px;overflow-y:auto}',
  '.sgc-hotRow{display:flex;align-items:center;gap:8px;padding:6px 10px;min-width:0}',
  '.sgc-hotRow+.sgc-hotRow{border-top:1px solid var(--dsw-alias-border-l2)}',
  '.sgc-hotRow:hover{background:var(--dsw-alias-bg-layer-2)}',
  '.sgc-hotPinFlag{flex:none;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-secondary);border-radius:999px;padding:1px 7px;font-size:11px;font-weight:500;line-height:16px;white-space:nowrap}',
  '.sgc-hotText{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5}',
  '.sgc-hotCount{flex:none;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:1.5;font-variant-numeric:tabular-nums}',
  '.sgc-hotBtn{flex:none;appearance:none;font:inherit;cursor:pointer;border:1px solid var(--dsw-alias-border-l2);background:none;border-radius:6px;padding:2px 8px;font-size:12px;line-height:1.4;color:var(--dsw-alias-label-secondary)}',
  '.sgc-hotBtn:hover:not(:disabled){color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-label-dimmed)}',
  '.sgc-hotBtn:disabled{opacity:.4;cursor:default}',
  '.sgc-hotBtn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
  '.sgc-hotBtnDanger:hover:not(:disabled){color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}',
  '.sgc-hotAdd{display:flex;gap:8px;margin-top:8px}',
  '.sgc-hotAdd .sgc-input{flex:1;min-width:0;min-height:30px;height:30px;font-size:12px}',
  '.sgc-hotMeta{display:flex;justify-content:space-between;align-items:center;gap:8px;margin:8px 0 0}',
  // 「已忽略」子标题（本单）：与 `.sgc-section-heading` 同字号，加一条上分隔线区分
  // 「热度管理」与「已忽略」两块——两者语义相反（一个进候选池、一个出候选池），
  // 挤在同一块视觉里会让人以为它们是同一件事。
  '.sgc-ignoredHeading{margin-top:16px;padding-top:12px;border-top:1px solid var(--dsw-alias-border-l2)}',
].join('\n');

/** 幂等样式注入（与 dsh-later 的 injectStyles 同一模式）。 */
export function injectStyles(): () => void {
  if (typeof document === 'undefined') return () => undefined;
  if (document.querySelector(`style[data-plugin-css="${STYLE_ID}"]`) !== null) {
    return () => undefined;
  }
  const tag = document.createElement('style');
  tag.dataset.plugin = 'dsh-suggest-ghost';
  tag.dataset.pluginCss = STYLE_ID;
  tag.textContent = COMPONENTS;
  document.head.appendChild(tag);
  return () => {
    tag.remove();
  };
}
