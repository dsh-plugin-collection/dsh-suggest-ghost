/**
 * dsh-suggest-ghost client 端：双模式幽灵输入——
 * 1. 历史补全（草稿非空）：从当前会话历史找前缀匹配，幽灵显示剩余部分，Tab 采纳；
 * 2. LLM 预测（草稿为空）：读取 `suggestGhost` 会话投影，幽灵显示下一条建议，Tab 采纳。
 * 纯 DOM overlay 渲染（不依赖官方 setGhost 能力），零核心改动。
 *
 * 编译说明：本文件以单文件 CommonJS 打包进 __ModuleLoader__.load，
 * 运行时零依赖（所有 @deepseek-ai 引用均为 type-only）。
 *
 * rc.7 兼容性说明：DSH rc.7 的 client runner 把插件 apply 包进
 * `dynamicCordisContext` 严格门控 Proxy——`ctx` 只暴露 `ctx.on / ctx.provide /
 * ctx.effect` 等 verbs 与 `inject` 数组声明的服务，**不再提供 `ctx.inject(...)`
 * 延迟注入方法**（rc.6 遗留写法；rc.7 下访问未声明的 `ctx.inject` 会触发
 * rejectGuard 抛错、导致整个 client 插件加载失败）。本文件已改为 rc.7 写法：
 * 所需服务通过模块级 `inject` 数组声明（fiber 激活门控），apply 内直接用
 * `ctx.get(name)` 读取；设置卡片依赖的 `slots` / `settingsScope` 为可选服务，
 * 用 `ctx.get()` 可选读取，缺失时不注册卡片、不阻塞幽灵逻辑。
 *
 * 0.1.7 兼容性：`settingsScope` 服务已随 settings.yaml 体系移除。取数改为
 * `ctx.get('remote')?.settings.describe()`，写入改为 `mutate(ns, ops)`，变更通知
 * 订阅内核转发的 `settings/document-updated` 事件（**无轮询**）；设置卡片所需的
 * scope 最小面由本文件的 `remoteSettingsScope()` 适配器提供，卡片本体无需改动。
 *
 * **注意：remote 一律经 `ctx.get('remote')` 取，绝不读 `ctx.remote` 属性**，且
 * `inject` 必须同时声明 `remote.settings`（cordis reflect 把嵌套属性读拼成
 * `remote.settings` 子服务名）。详见下方 `remoteOf()`。
 * @module dsh-suggest-ghost/client
 */

import type {} from '@deepseek-ai/dsh-client-ui-conversation';
import type { Context } from '@deepseek-ai/cordis';
// `hashText32` 经 `./history.js` 的 re-export 取（它不是本地再算一遍）：宿主用摘要对齐
// 「用户眼前那条」，而本文件在浏览器里跑 ⇒ 两个运行时必须逐字同值，唯一保证是同一份源码。
import { clearNormalizeCache, commonPrefixLength, hashText32, historySuggestion, normalizeForMatch, stripCommandPrefix } from './history.js';
import {
  acceptTarget,
  buildFullAccept,
  buildWordAccept,
  commitDraftIfPristine,
  emptyFrameLedger,
  resolvePayloadFrames,
  frameHintFields,
  gateAccept,
  LEGACY_FRAME_HINT,
  readDraftSnapshot,
  wordAcceptSettled,
  wordMatchBase,
  type DraftSnapshot,
  type FrameHint,
  type FrameLedger,
} from './accept-guard.js';
import { bindingTableFor, DEFAULT_ACCEPT_KEY } from './accept-key.js';
// Gitea #166 方案 B1：采纳前校验「浮层画的那句」与「要写入的那句」同源。
import { acceptSourceVerdict } from './accept-source.js';
import { auxFailureReason } from './failure-reason.js';
import { shouldYieldKey } from './yield-key.js';
import { alignCompletion, decideCompletionReuse, decideLlmForm, hasUserDraft } from './completion-align.js';
import { buildOpsPayload, createSeqSource } from './ops-envelope.js';
import { nextAcceptChunk } from './chunk.js';
import {
  canReusePaintedOverlay,
  retainedAfterPush,
  selectDisplayedSuggestion,
  type RetainedOwnSuggestion,
} from './ghost-visibility.js';
import { overlayGeometry } from './overlay-geometry.js';
import {
  anchorMovedBeyond,
  configValuesEqual,
  decideInlineArm,
  decideInlineSend,
  decideOverlayPaint,
  defaultComposerActive,
  defaultPageVisible,
  initialInlineArmState,
  initialTallyState,
  OPS_TRACE_PREFIX,
  settleInlineTimer,
  shouldSkipDeferredRepaint,
  stepReasonGate,
  stepSlotEmit,
  initialSlotEmitGate,
  stepTally,
  type AnchorPoint,
  type InlineArmGhostKind,
  type InlineArmState,
  type InlineScene,
  type OverlayShape,
  type SlotEmitGate,
  type TallyState,
} from './inline-arm-policy.js';
import { hintSegments, keyFactsOf, ownerOfKey, specMatches, type BindingTable } from './keyspec.js';
/**
 * 远程 `mutate` 兑现值的分类与写后判定（纯函数模块）。#16 的实质就落在「兑现 ≠ 落盘」
 * 这一层判定上，所以它必须能离线驱动测试（`scripts/ops-write-verify-smoke.ts`），
 * 而不是等宿主重启后现场看日志。内核/远程层的取证清单写在 `settings-result.ts` 头注释。
 */
import {
  isConflictRefusal,
  opsConflictBackoffMs,
  opsConflictRetryAllowed,
  readRejection,
  settleWriteVerdict,
  unwrapMutateResult,
  verdictFromView,
  type WriteVerdict,
} from './settings-result.js';
import {
  createGhostStreamChannel,
  ghostStreamContribution,
  GHOST_STREAM_NAMESPACE,
} from './stream-ghost.js';
import { OpsWriteQueue, type OpsWriteKind } from './ops-write-queue.js';
import { SuggestGhostCard, type OfficialModelGroup } from './settings-card.js';
// 生成中指示（C1 光标呼吸 / V4 输入框呼吸光）。判据与两条 CSS 声明都是纯函数，
// 放在独立模块里以便 node 离线断言（4 种开关组合 × 在途/不在途）。
import {
  BOX_GLOW_RULE,
  CARET_GLOW_RULE,
  DEFAULT_PENDING_STYLE,
} from './pending-indicator.js';
import type { PendingStyleSettings } from './pending-indicator.js';
// 跨代次能力探测的**唯一落脚点**（Gitea #231 F 项）。本文件只用模型目录那一条；
// 零运行时依赖，esbuild 会把它内联进 lib/client.js。
import { modelCatalogFaceOf, type ModelCatalogFace } from '../kernel-compat.js';
// 在途状态机：本地点亮、本地熄灭，不依赖 `_push` 的时序（实测它会在终点前只亮 1~2 秒）。
import { shouldFollowHostFalse, startPending, tickPending } from './pending-clock.js';
import type { PendingState } from './pending-clock.js';

/** 宿主 `session.modelCatalog()` 的原始行（只声明要读的字段）。 */
interface RawModelCatalogModel {
  readonly id?: unknown; readonly name?: unknown;
  readonly reasoning?: {
    readonly efforts?: readonly { id?: unknown; name?: unknown; description?: unknown }[];
    readonly defaultEffort?: unknown;
  };
}
interface RawModelCatalogGroup { readonly id?: unknown; readonly name?: unknown; readonly models?: readonly RawModelCatalogModel[] }

/** 宿主目录 → 卡片最小形状（白名单：只放行 id/name/description）。 */
function mapOfficialGroups(groups: readonly RawModelCatalogGroup[] | undefined): OfficialModelGroup[] {
  const out: OfficialModelGroup[] = [];
  for (const group of groups ?? []) {
    if (typeof group.id !== 'string' || group.id === '') continue;
    const models: { id: string; name: string; reasoning?: NonNullable<OfficialModelGroup['models'][number]['reasoning']> }[] = [];
    for (const model of group.models ?? []) {
      if (typeof model.id !== 'string' || model.id === '') continue;
      const efforts = (model.reasoning?.efforts ?? []).flatMap((effort) => {
        if (typeof effort.id !== 'string' || effort.id === '') return [];
        const name = typeof effort.name === 'string' && effort.name !== '' ? effort.name : effort.id;
        return [typeof effort.description === 'string' && effort.description !== ''
          ? { id: effort.id, name, description: effort.description }
          : { id: effort.id, name }];
      });
      const defaultEffort = typeof model.reasoning?.defaultEffort === 'string' ? model.reasoning.defaultEffort : undefined;
      models.push({
        id: model.id,
        name: typeof model.name === 'string' && model.name !== '' ? model.name : model.id,
        ...(model.reasoning === undefined ? {} : { reasoning: { efforts, ...(defaultEffort === undefined ? {} : { defaultEffort }) } }),
      });
    }
    out.push({ id: group.id, name: typeof group.name === 'string' && group.name !== '' ? group.name : group.id, models });
  }
  return out;
}

/** 宿主模型目录的一发请求（两代两个名字，**载荷同形**，见 kernel-compat 的 `modelCatalogFaceOf`）。 */
type ModelCatalogRequest = () => Promise<{ ok?: boolean; value?: { groups?: readonly RawModelCatalogGroup[] } }>;

/** {@link bindModelCatalog} 给设置卡片的那三个能力（props 名与卡片侧逐字对齐）。 */
interface ModelCatalogBinding {
  readonly modelCatalog: () => readonly OfficialModelGroup[] | null;
  readonly modelCatalogDiag: () => string | null;
  readonly modelCatalogSubscribe: (listener: () => void) => () => void;
}

/**
 * 绑「官方同源模型目录」，**同时兼容两代端点**（收编 GitHub #15）。
 *
 * 端点在哪一代换的、怎么证的：登记在 `src/kernel-compat.ts` 的探针
 * {@link modelCatalogFaceOf}（12 代逐格 + 内核源坐标）。一句话版：
 * **≤0.2.2-rc.5 只有 `remote.session.modelCatalog()`，0.2.3-alpha.4 起只有
 * `remote.models.catalog()`**，而断点落在 0.2.3 系列**内部**（alpha.3 仍旧名）。
 * 两代载荷同形 ⇒ 只换取数端点，`mapOfficialGroups` 与卡片侧一律不动。
 *
 * ## 为什么是两个独立的可注入面，而不是版本号分支
 *
 * 版本号判在组合代上必然判错（0.1.7-rc.1 那条教训），而本例更糟：断点在同一 minor 里。
 * 所以这里靠 cordis 的**可选依赖**语义：`ctx.inject([面], cb)` 拿不到那个面就不执行回调，
 * 插件照常跑。**绝不能**塞进模块级 `inject` —— 老内核缺该面会把整个插件 park 死（#116 的教训）。
 *
 * ## 为什么局部变量坚持叫 `officialCatalogDiag`
 *
 * `scripts/settings-copy-smoke.ts` 的放行表按 `officialCatalogDiag = ` 这条**文本**认
 * 「这是工程读数、不是界面文案」。改名（哪怕是收口进闭包时的顺手简化）会让中文诊断串
 * 当场变成硬编码文案红一条 —— 这条闸本来就是靠文本位置约束生效的，别绕它。
 */
function bindModelCatalog(ctx: Context): ModelCatalogBinding {
  /** 官方目录缓存；加载完成前为 null。 */
  let officialGroups: readonly OfficialModelGroup[] | null = null;
  /** 目录规模诊断（直接显示在卡片上，省得用户去开 Console）：`groups/models/withReasoning`。 */
  let officialCatalogDiag: string | null = null;
  /** 在途那发请求**属于哪个端点**（防同一端点重复发；被顶掉时允许重发）。 */
  let officialCatalogInflight: ModelCatalogFace | null = null;
  /** 目录加载/刷新后通知卡片重渲染的转发器。 */
  let officialCatalogListener: (() => void) | null = null;
  /** 已绑到的端点；null = 两个面都还没有可用方法。 */
  let target: { face: ModelCatalogFace; call: ModelCatalogRequest } | null = null;
  /** 面挂上了、方法却不在的清单：只为把「未暴露」说准，别把没挂上说成没暴露。 */
  const absent: string[] = [];

  const load = (): void => {
    if (target === null) return;
    const face = target.face;
    if (officialCatalogInflight === face) return;
    const call = target.call;
    officialCatalogInflight = face;
    void (async () => {
      try {
        const response = await call();
        // 期间端点被顶掉（先 session 后 models 那条注入顺序）⇒ 这一发是旧端点的答案，丢弃。
        if (target?.face !== face) return;
        if (response?.ok !== true) {
          officialCatalogDiag = `宿主未返回目录（ok=${String(response?.ok)}）`;
          console.info(`[dsh-suggest-ghost] modelCatalog: ${officialCatalogDiag}`);
          return;
        }
        const groups = mapOfficialGroups(response.value?.groups);
        officialGroups = groups;
        const withReasoning = groups.reduce((n, g) => n + g.models.filter((m: OfficialModelGroup['models'][number]) => m.reasoning !== undefined).length, 0);
        officialCatalogDiag = `${groups.length} 组 / ${groups.reduce((n, g) => n + g.models.length, 0)} 模型 / 其中 ${withReasoning} 个带档位`;
        console.info(`[dsh-suggest-ghost] modelCatalog: ${officialCatalogDiag}`);
        officialCatalogListener?.();
      } catch (error: unknown) {
        if (target?.face !== face) return;
        // catch 分支也必须写诊断：此前只打 console ⇒ 界面上"什么都没有"，
        // 于是分不清"没数据"和"调用抛错"（我们为此多绕了一轮）。
        officialCatalogDiag = `调用失败：${String((error as Error)?.message ?? error).slice(0, 60)}`;
        console.info(`[dsh-suggest-ghost] modelCatalog failed: ${officialCatalogDiag}`);
      } finally {
        if (officialCatalogInflight === face) officialCatalogInflight = null;
      }
    })();
  };

  /**
   * 从一个远端根上定端点并绑住。两个注入回调**先后不可假设**，新名恒优先：
   * 后到的 `remote.models` 顶掉先绑上的 `remote.session`（实测有内核两个面同时可注），
   * 反过来不覆盖。顶掉时必须把上一发失败留下的诊断清掉，否则界面挂着旧端点的错话。
   */
  const bind = (remoteRoot: unknown, own: ModelCatalogFace): void => {
    if (target?.face === 'remote.models.catalog') return;
    const picked = modelCatalogFaceOf(remoteRoot);
    if (picked === null) {
      absent.push(own);
      if (target === null) officialCatalogDiag = `该内核未暴露 ${absent.join(' / ')}`;
      return;
    }
    if (target?.face === picked.face) return;
    target = { face: picked.face, call: picked.call as ModelCatalogRequest };
    officialCatalogDiag = null;
    absent.length = 0;
    load();
  };

  ctx.inject(['remote.models'], (scope) => bind(scope.get('remote') ?? remoteOf(ctx), 'remote.models.catalog'));
  ctx.inject(['remote.session'], (scope) => bind(scope.get('remote') ?? remoteOf(ctx), 'remote.session.modelCatalog'));

  ctx.effect(() => () => {
    target = null;
    officialGroups = null;
    officialCatalogDiag = null;
    officialCatalogListener = null;
  });

  return {
    modelCatalog: () => (officialGroups !== null ? officialGroups : (load(), null)),
    modelCatalogDiag: () => officialCatalogDiag,
    modelCatalogSubscribe: (listener: () => void) => {
      officialCatalogListener = listener;
      return () => { if (officialCatalogListener === listener) officialCatalogListener = null; };
    },
  };
}
import type { PluginSettingsScope } from './settings-scope.js';
import { resolveGhostLang, type GhostLang, type LocaleFaceLike } from './ghost-lang.js';
import { KeyHintBarSlot, type KeyHintInput } from './key-hint-bar.js';
import { FailureNote, type SuggestionFailureNote } from './failure-note.js';

/**
 * 宿主可观察快照的最小结构视图。不从 @deepseek-ai/dsh-client-runtime 导入：
 * 该包是 0.1.1 内核特有，0.1.2 已把快照存储拆到 dsh-client-store，这里只用到
 * getSnapshot / subscribe 两个成员，本地声明即可切断这条跨代漂移的类型依赖。
 */
interface ObservableSnapshot<T> {
  getSnapshot(): T;
  subscribe(listener: () => void): () => void;
}

/**
 * 宿主输入机在本插件用到的最小面。
 *
 * `draftRev` 是 0.2.0-rc.2 起 `InputState` 对外发布的单调编辑器修订号
 * （仅草稿投影变化时自增，纯光标移动不推进），采纳写入拿它做 CAS（#4）。
 * 声明为可选：face 较旧或非 conversation 实现时读不到，accept-guard 会
 * 退化为内容等值比对。
 */
interface InputFaceLike {
  state: ObservableSnapshot<{ draft: string; draftRev?: number | undefined }>;
  setDraft: (text: string) => void;
}

/**
 * 宿主会话列表快照的最小结构视图（只用到 `byId`）。
 *
 * 0.2.x 的 `SessionListState` 顶层只有 `ids` / `byId` / `phase` /
 * `projectionsBySession`，**没有 `current`**：当前会话建模为被 `mainView` 源
 * 保有的那一行，host 的 workspace / layout / session 包都用该判据推导 main。
 * `retainedBy` 只记正数计数，无引用的源键缺席，故必须 `?? 0`。
 */
interface SessionListSnapshotLike {
  byId: Record<string, { id: string; retainedBy?: Record<string, number | undefined> }>;
  /**
   * 当前打开的会话 id（0.1.2 / 0.1.5 的客户端快照带这个字段）。
   * 较新代次没有它——那时靠 `retainedBy.mainView` 推导，见 `currentSessionIdOf`。
   */
  current?: string | null;
}

/**
 * 宿主**客户端** sessions 服务的最小面（#81：只补类型面，不动任何判据逻辑）。
 *
 * ## 为什么在插件侧声明，而不是直接吃宿主的类型
 * `ctx.get('sessions')` 在类型上被解析成 `@deepseek-ai/dsh-session` 的**服务端**
 * `SessionStore`——那里 `list()` 是个方法、且没有 `scope`/`sessionOf`。而浏览器里运行时
 * 拿到的是宿主**客户端**服务（`@deepseek-ai/dsh-api-session-controller` 的 client sessions
 * service）。该包**不在本仓 devDeps**（实测 `require.resolve` 三个宿主客户端包全部失败），
 * 而客户端必须保持**零内核导入**（本文件头注释；`lib/client.js` 实测不含任何
 * `@deepseek-ai/*` 运行时引用）⇒ 出路只有像既有的 `RemoteLike` / `InputFaceLike` /
 * `SessionListSnapshotLike` 一样声明本地最小面。
 *
 * ## 成员出处（能实证的都给行号）
 *  - `list`        ← `…/dsh-api-session-controller/lib/types/client/sessions/service.d.ts:99`
 *                     `readonly list: SnapshotStore<SessionListState>`
 *  - `scope(id)`   ← 同文件 `:213` `scope(id: SessionId): AgentContext | undefined`
 *  - `sessionOf`   ← 同文件 `:238` `sessionOf(ctx: Context): SessionFace | undefined`
 *  - `faceOf(key)` ← `…/client/sessions/projection-store.d.ts:70`
 *                     `faceOf(key: string): ObservableSnapshot<unknown>`
 *    最后这条是关键：宿主返回的类型名**就叫 `ObservableSnapshot`**，与本文件上方那个本地
 *    接口同名同形 ⇒ 不是我把形状安到宿主头上。
 *
 * ## **推断**的部分（写明，不混进上面）
 * `SnapshotStore` / `ObservableSnapshot` 的**成员形状**（`getSnapshot()` + `subscribe(listener)`
 * 返回退订函数）读不到源：`@deepseek-ai/dsh-client-store` 在本机宿主目录与主仓
 * node_modules 里**均未找到**（查过 `.pnpm` 顶层与 `@deepseek-ai/` 目录）。两条独立佐证
 * 支撑该形状：① `bound.projectionFace` 早就是本地 `ObservableSnapshot<unknown>`，且
 * `resolve()` 里的生产路径真的对它 `.subscribe()`；② `list.subscribe` 的返回值被当退订函数
 * 成对使用（`unList()`）。⇒ 哪天宿主改了形状，这里会以**编译期报错**而不是运行时
 * `undefined` 暴露 —— 这正是本块想要的失效方向。
 *
 * **刻意只声明用到的成员**：以后要碰 `ids` / `phase` 等未声明成员会在编译期红，而不是
 * 悄悄拿到 `undefined`。
 */
interface ClientSessionsSurface {
  readonly list: ObservableSnapshot<SessionListSnapshotLike>;
  scope(id: string): ClientAgentContextLike | undefined;
  sessionOf(ctx: ClientAgentContextLike): ClientSessionFaceLike | undefined;
}

/** 会话级 fiber 上下文；本插件只用到它的 `get('conversation')`。 */
interface ClientAgentContextLike {
  get(name: 'conversation'): ClientConversationLike | undefined;
}

/** 宿主输入机所在服务；只用到 `input.for(ctx)`（返回值下游本就有 `as unknown as` 收口）。 */
interface ClientConversationLike {
  readonly input: { for(ctx: ClientAgentContextLike): unknown };
}

/** 只用到 `projections.faceOf(key)`，返回类型直接照抄宿主声明。 */
interface ClientSessionFaceLike {
  readonly projections: { faceOf(key: string): ObservableSnapshot<unknown> };
}

/**
 * 客户端连接代际事件（#81）。宿主在 `dsh-client-connection/lib/types/client/index.d.ts:12-19`
 * 就是用下面这个形状声明它的（本块与之**同形同义**，不是自创），运行时由
 * `dsh-api-gateway/lib/client.browser.js:1640` 在连接建立后 emit，宿主自家客户端包也有
 * 三处同款监听。**因此 `ctx.on('connection/reset')` 一直是合法写法** —— 它报 TS2345 只是因为
 * 那个包不在本仓 devDeps、augmentation 进不来（`require.resolve` 实测失败）。
 *
 * ⚠️ 若将来把 `@deepseek-ai/dsh-client-connection` 加进 devDeps，**删掉本块**改用宿主声明：
 * 事件表这种面一旦有两份真相，就会把「谁改了事件名」变成查不出的问题。
 */
declare module '@deepseek-ai/cordis' {
  interface Events {
    /** 一个新的连接代际建立： wire 派生的缓存必须重拉（长生命周期流自理恢复）。 */
    'connection/reset'(): void;
  }
}

/**
 * 当前（主视图）会话 id；没有会话打开时为 undefined。
 *
 * ## 两个来源，按可用性取（2026-10-26 真 GUI 实测）
 *
 * 1. **`snapshot.current`** —— 0.1.2 / 0.1.5 的客户端会话快照直接带这个字段
 *    （实测 0.1.5 的 `getSnapshot()`：`snapKeys=ids,byId,current,phase,subagentsByParent,
 *    jobsBySession,currentAddress`，`current="session-…"`，而每行**没有** `retainedBy`）。
 * 2. **`retainedBy.mainView > 0`** —— 较新代次没有 `current`，用「被主视图持有的行」
 *    表达同一个事实（本函数原先只认这条）。
 *
 * ⚠️ 只认第 2 条时，老代次上它**恒返回 undefined**：`bound` 建不起来、幽灵永不显示，
 * 而服务端一切正常（`push landed`、客户端 `parses=1 applies=1`）。现象只有一行
 * `inline-arm-cancel: reason=no-session - bound=false`，从日志几乎看不出所以然。
 */
const currentSessionIdOf = (snapshot: SessionListSnapshotLike): string | undefined => {
  const current = snapshot.current;
  if (typeof current === 'string' && current !== '') return current;
  return Object.values(snapshot.byId).find((row) => (row.retainedBy?.mainView ?? 0) > 0)?.id;
};

/**
 * 宿主 `ctx.remote` 的最小结构视图（只用到 `settings.describe` / `settings.mutate`）。
 *
 * 不从 `@deepseek-ai/dsh-client-runtime` 导入：0.1.1 内核特有、0.1.2 已拆走，
 * 0.1.7 换成了 `dsh-api-remotes`。声明本地最小面，让 client 端保持零内核导入
 * （lib/client.js 实测不 import 任何内核包），跨代无关。
 */
interface RemoteLike {
  /**
   * 订阅内核转发到 client 的宿主事件（返回 disposer）。
   * `settings/document-updated` 在 dsh-api-remotes 的转发白名单内（mode: 'emit'），
   * 内核设置页即用它驱动 `SettingsDescribeMirror` 重载。0.1.7+ 可用；更早的代次
   * 没有该服务，故按可选读取（旧宿主退化为首读一次 + 渲染兜底）。
   */
  $on?(event: string, listener: (...args: unknown[]) => void): () => void;
  settings?: {
    /**
     * 读设置文档。返回的是 **RPC 信封** `{ ok, value }`，真正的
     * `{ writable, hasDocument, namespaces }` 在 `value` 里——不是顶层。
     */
    describe(options?: { redactSecrets?: boolean }): Promise<unknown>;
    /**
     * 写设置。第三个参数 `expectedRevision` 是乐观并发控制（不匹配则整批失败，
     * 避免覆盖他人改动）：0.2.0-rc.2 的远程 schema 把它声明成
     * `undefined | number`（`dsh-api-settings-controller/lib/typert.remote-client.js:67`），
     * 但更早的代次因参数元数检查直接拒绝缺参（插件实测：
     * `settings/mutate expected 3 argument(s), got 2`，见 `dsh-api-gateway/lib/client.js:1821-1823`），
     * 故一律**显式传现值**，两种代次都安全。
     *
     * ⚠️ **兑现值不是「写成功」的凭证**：远程面把远程失败折进
     * `{ ok: false, error }` 后**照样兑现**，只有装配故障才 reject（见下方
     * `readMutateResult`）。成功时 `value` 是写后的 `SettingsNamespaceView`
     * （带 `revision` 与整份 `value`），它就是现成的写后读回凭证。
     */
    mutate(ns: string, ops: readonly SettingsPathOpLike[], expectedRevision: number): Promise<unknown>;
  };
  /**
   * 挂载一份手写的 Remote 贡献（#108 流式投递），返回 disposer。
   *
   * ⚠️ **必须可选**：老代次的宿主没有这个成员 ⇒ 取不到就是"这代没有流式通道"，
   * 功能退化成整块到达，不是失败。形状与出处：
   * `dsh-typert-protocol/lib/types/types.d.ts:525`（`$mount(contribution): Promise<TypertDisposer>`）。
   */
  $mount?(contribution: unknown): Promise<() => void>;
}

/** `remote.settings.mutate` 的路径操作（与内核 `SettingsPathOp` 同构）。 */
type SettingsPathOpLike =
  | { op: 'set'; path: readonly string[]; value: unknown }
  | { op: 'unset'; path: readonly string[] };

/** 设置文档：一个命名空间条目（`writable` 是文档级字段，不在条目上）。 */
interface SettingsDoc {
  writable?: boolean;
  hasDocument?: boolean;
  namespaces?: Array<{ ns: string; value?: unknown; revision?: number }>;
}

/**
 * 解包 `describe()` 的返回值，**不假设层数**。
 *
 * 实测踩过的坑：typert 的 RPC 响应形如
 * `{ type:'server-response', result:{ ok:true, value:{ writable, namespaces } } }`，
 * 而 client 侧的 `remote.settings.describe()` 到底返回「已解一层的文档」还是
 * 「完整 RPC 信封」取决于调用侧是否已被 transport 解包——两种都见过。按固定
 * 层数写（`described.value.namespaces` 或 `described.result.value.namespaces`）
 * 都会在另一种形状下恒为 undefined，且**静默失败**：入口直接 return，`settings`
 * 永远停在初值，表现为「插件加载了但幽灵文本从不出���」。
 *
 * 故这里逐层下探到真正带 `namespaces` 的那一层为止，两种形状都能用。
 */
function unwrapSettingsDoc(response: unknown): SettingsDoc | undefined {
let node: unknown = response;
  // 上限 4 层：足以覆盖 {doc} / {value:doc} / {result:{value:doc}} 三种形态，
  // 又不至于在异常结构里自旋。
  for (let depth = 0; depth < 4; depth += 1) {
    if (typeof node !== 'object' || node === null) return undefined;
    const record = node as Record<string, unknown>;
    if (Array.isArray(record.namespaces)) return record as SettingsDoc;
    if (record.ok === true) { node = record.value; continue; } // RPC 信封（成功）
    if ('result' in record) { node = record.result; continue; } // server-response
    if ('value' in record) { node = record.value; continue; }
    return undefined;
  }
  return undefined;
}

/**
 * `_push` 载荷解析出的结构（#38 后新增 `frame`/`final` 两个可选帧字段）。
 *
 * 必须写成**具名类型**：原先这里是 `let pushed: {…} | null = null` 配
 * `JSON.parse(...) as typeof pushed`，而 `typeof pushed` 取到的是该处**已窄化**的
 * 类型（`= null` 的初始化把它的值类型收成了 `null`），于是 `pushed` 在整个 `next`
 * 字面量里都是 `never`，每一个 `pushed?.x` 都报 TS2339——#34 那 41 条里有 18 条
 * 就是这一处派生的（诊断配置没接进构建，所以长期没人看见）。
 */
type PushedPayload = {
  suggestion?: { turn?: unknown; frame?: unknown; final?: unknown } | null;
  /**
   * `hot` / `history` / `historySessionId` 自 #36 建议 2 起住在**另一格** `_hot`
   * 里（见 {@link HotPushedPayload}）。这里仍留着这三个键只为一个理由：滚动升级期间
   * 新客户端可能连着旧宿主（旧宿主的 `_push` 里带着它们）。读到就照用，读不到就走
   * 「保留现值」——两格都不在时决不能把热度清空。
   */
  hot?: unknown;
  history?: unknown;
  historySessionId?: unknown;
  suggestionSessionId?: unknown;
  /** 建议帧字段的兜底载体（宿主若把帧号打在信封顶层）。 */
  frame?: unknown;
  final?: unknown;
  completion?: { draft?: unknown; text?: unknown; final?: unknown } | null;
  completionSessionId?: unknown;
  /**
   * 「换一条」在途（#127）。宿主**只在 true 时写**、且每次组装时现算 ⇒ 读到缺省就是
   * 「不在途」。旧宿主不给这个键 ⇒ 永远读成不在途（滚动升级期间无害）。
   */
  regenPending?: unknown;
  /**
   * 续写**在途**（生成中指示）。与 `regenPending` 同一套缺省语义：宿主只在 true 时写
   * ⇒ 读到缺省就是"不在途"；旧宿主不给这个键 ⇒ 永远读成不在途（滚动升级期间只是没有
   * 指示，不会误亮）。
   */
  completionPending?: unknown;
  /** 冷却挡下次数（宿主每次挡下都 +1；见宿主侧 `completionSkipSeq`）。 */
  completionSkipSeq?: unknown;
  /** 指示样式开关（实时值，恒写；宿主不给时按缺省：V4 开、C1 关）。 */
  caretGlow?: unknown;
  boxGlow?: unknown;
  /**
   * #165：宿主这一次生成**失败的摘要**（成功 / 无错误时不写这个键）。
   *
   * 宿主侧这个键**一直存在**（`src/index.ts` 的 `ClientPush.error`，`_push` 每次
   * 组装时拼进去），缺的一直是**客户端这一侧**：本类型过去没有声明它、也没有任何
   * 地方读它 ⇒ 诊断信息在类型层被保证丢弃，用户只看到「装了没反应」。
   *
   * 语义同其余事件型键：宿主**只在失败时写**、且每次组装载荷时现算（省略式拼装，
   * 见 `src/index.ts` 里 `error` 键上方那段 #136 的教训）⇒ 读到缺省就是「这一次
   * 没有失败」，不是「保留上一次的失败」。旧宿主不给这个键同样读成没有。
   */
  error?: unknown;
};

/**
 * `_hot` 载荷解析出的结构（#36 建议 2 拆出的**热度格**）。
 *
 * 缺省语义与建议格同规，但**按格成立**：整格缺省（旧宿主从没写过 `_hot`）= 这一格
 * 没说话 = 保留现值，绝不是「热度清空」。这一条是拆分不伤人的前提——否则旧宿主 +
 * 新客户端会因为读不到 `_hot` 而把热度列表与历史环一起清掉。
 */
type HotPushedPayload = {
  hot?: unknown;
  total?: unknown;
  history?: unknown;
  historySessionId?: unknown;
  /** 忽略表快照（「别再给我补这句」）。`null`/缺省 = 这一格没说话（保留现值）。 */
  ignored?: unknown;
  /**
   * 当前会话目录（#227 续）。**走热格而不是建议格**：
   * 它是会话侧状态、与建议内容无关，而 `locate` 恰恰发生在「建议没变」的时候——
   * 放进建议格会因指纹不变而写不出去（详见 host 侧 `HotSig.sessionCwd` 的注释）。
   */
  sessionCwd?: unknown;
};

/** 投影键（与 host 端 PROJECTION_KEY 一致）。 */
const PROJECTION_KEY = 'suggestGhost';
/** 幽灵文本的 DOM 标记，用于定位/清理。 */
const OVERLAY_ID = 'dsh-suggest-ghost-overlay';
/**
 * 生成中指示的 CSS 标记（与幽灵的样式标签分开）。
 *
 * 单独一个 `<style>` 的理由：这两条规则的**内容随设置变化**（开/关各自一条），
 * 与 overlay 构造时注入一次、内容恒定的占位让位规则生命周期不同。分开之后
 * 「改设置 ⇒ 换内容」只在 `syncPendingStyle` 里发生，不需要重建 overlay。
 */
const PENDING_STYLE_ID = 'dsh-suggest-ghost-pending-css';
// 采纳键常量与判据都搬到了 `accept-key.ts`（Gitea #167）：「这条幽灵按哪个键采纳」在
// 本文件里有**两个**消费点 —— 键位提示行的文案（render 路径）与 `onKeyDown` 的匹配。
// 常量曾留在这里、判据写两份，两者一致靠的是复制，而不是结构；一旦将来把 `acceptKey`
// 扩到 history/inline，只改行为那处就会让提示行开始说假话。现在两条路径都只经
// `bindingTableOfContent()`（判据在 `bindingTableFor`），本文件不再持有 `'Tab'` 那份字面量
// —— 兜底值也从 `accept-key.ts` 导入（`DEFAULT_ACCEPT_KEY`），见下面的 `?? DEFAULT_ACCEPT_KEY`。
/** settings 命名空间（与 host 端一致）。 */
const SETTINGS_NAMESPACE = 'suggest-ghost';
/**
 * `settings.section` 的 section id（导航标识）。
 *
 * 必须用**宿主没有的 id**：新 id 会在设置导航里并排新增一页；复用宿主已用的
 * id（如 `general` / `models` / `plugins`）会顶掉那一页。取 `suggest-ghost`
 * 与本插件命名空间一致，便于排查。
 */
const SETTINGS_SECTION_ID = 'suggest-ghost';
/** 设置页导航文案（跟随宿主界面语言；无 locale 服务时回退中文）。 */
const SECTION_LABELS = { zh: '输入预测', en: 'Input prediction' } as const;
/** 未获应答的 pull 最多重试次数（host 可能回一份不含历史的载荷；上限防自旋）。 */
const PULL_MAX_ATTEMPTS = 4;
/**
 * pull 重试的基础退避（毫秒），第 n 次退避 = 基础值 × 2^n ⇒ 600/1200/2400/4800。
 *
 * 2026-10-22 从 200 提到 600 的依据（live 实测的应答路径）：pull 落在 settings 事件
 * 回调里 ⇒ 应答的即时写**必然**被 HMR 事务拒绝 ⇒ 排进泵 ⇒ 下一个 500ms tick 才开写 ⇒
 * 单次写实测 writeMs 0.2~1.6s。也就是说**最早的一拍应答 ≈ 0.7~2.1s 后**，旧值 200ms 的
 * 头两次重试必然打空——而每次打空都是「客户端一次写 + 宿主一轮消费 + 应答/clear 至多
 * 两笔写」，revision 被自己人的重试顶高，反过来把同页/同 ns 的 complete 写撞成
 * `conflict retries exhausted`。重试不是免费的，第一次也要等得起。
 */
const PULL_RETRY_BASE_MS = 600;
/**
 * 生成中指示的最短可见时长。短于此的亮灭在观感上就是"闪了一下"，等于没有指示；
 * 宁可多亮半秒也不闪。
 */
const PENDING_MIN_VISIBLE_MS = 1200;
/**
 * 生成中指示的硬上限。略长于宿主侧续写墙钟上界（45s）：超过它还没收口，说明宿主那
 * 一边已经出问题，灯必须自己熄 —— 一盏永远亮着的灯比没有指示更糟（它在撒谎）。
 */
const PENDING_DEADLINE_MS = 60_000;

/** 插件名（与 manifest id 一致）。 */
const name = 'dsh-suggest-ghost';
/** 所需服务：会话 face + 输入机 face（幽灵必需，rc.7 fiber 激活门控）。
 *
 * `remote` 与 `remote.settings` **都必须声明**，且 `remote.settings` 才是关键：
 * 0.1.7 的 cordis reflect 在读嵌套属性时把键拼成 `` `${associate}.${prop}` ``（见
 * cordis `lib/index.js` 的 `internal/get` 路径），也就是 `ctx.get('remote').settings`
 * 实际查询的是名为 `remote.settings` 的子服务。未声明就读会抛
 * `cannot get property "remote.settings" without inject`，整个 client fiber 失败，
 * Web 启动报 `dsh-suggest-ghost: failed` 并挡住界面。内核
 * `@deepseek-ai/dsh-client-ui-settings` 的 provider 用的正是
 * `inject = ["remote", "remote.settings"]`，本插件照同一写法。
 *
 * `slots` 现在**必须**声明：设置页以 `settings.section` 槽位注册，而 section 的
 * 宿主（`@deepseek-ai/dsh-client-ui-settings-plugins` 等）自己就是
 * `inject = ["slots", "locale"]` —— `slots` 是它们提供的服务，不声明就读不到。
 * `locale` 同样需要（注册本插件的字典 + 解析 nav 文案）。二者都由
 * `package.json` 的 `dsh.client.inject` 声明了对应宿主模块，故实际可达。
 * 缺失时的后果已由「不声明 → `ctx.get('slots')` 为 undefined → 跳过设置页」
 * 退化为「声明 → 宿主若不提供则 park 整个插件」，二者不可兼得；因为
 * `dsh-client-ui-settings` 已是 manifest 依赖，park 风险为零，故选择声明。 */
const inject = ['conversation', 'sessions', 'remote', 'remote.settings', 'slots', 'locale'];

/** composer 的双代选择器：≤0.1.1 是 textarea，0.1.2 起是 Lexical contenteditable
 * （`data-composer-input` 标记，属 data-input-scroll 容器）。 */
const COMPOSER_SELECTOR = '[data-input-scroll] textarea, [data-input-scroll] [data-composer-input]';

/** 元素是否为会话输入框（textarea 或 composer contenteditable，均须位于 data-input-scroll 内）。 */
function isComposerElement(el: Element | null): boolean {
  if (el === null) return false;
  const composer = el.closest('[data-input-scroll]') !== null
    && (el.matches('textarea') || (el instanceof HTMLElement && el.isContentEditable));
  return composer;
}

/** 事件目标是否为会话输入框。 */
function isComposerTarget(target: EventTarget | null): boolean {
  return target instanceof Element && isComposerElement(target);
}

/**
 * 焦点节点是否与当前输入框同处一张 composer 卡片内（工具条那排也算）。
 *
 * `[data-input-scroll]`（滚动区）与工具条行（+ 按钮 / 访问模式 / 发送按钮所在）的
 * 公共祖先是 composer 卡片；`onKeyDown` 的放宽焦点闸用它判定「焦点还在 composer
 * 这一圈」：幽灵在画时，焦点落在卡片内的控件上（刚从输入框 Tab 出来、或点过工具条）
 * 仍算 composer 内；卡片外（侧栏、弹层、菜单）照旧让给原生焦点导航。
 */
function isWithinComposerCard(el: Element | null): boolean {
  if (el === null) return false;
  const scroll = document.querySelector('[data-input-scroll]');
  const card = scroll?.parentElement ?? null;
  return card !== null && card.contains(el);
}

/**
 * 停顿续写的**现场读数**（Gitea #214 R2）：页面可见性 + 会话输入框是否当前活动。
 *
 * 具名 + 可注入，形状照 `dsh-group-status/src/client/cross-plugin-summary.ts:73` 的
 * `defaultCanPoll()`：判据本体（`decideInlineSend` / `defaultPageVisible` /
 * `defaultComposerActive`）都在纯模块里，可被 node 直接喂假读数；本函数只负责**在调用那一刻**
 * 读一次 DOM。所以它必须被现调而不是缓存——armed 时读过一次，到期还得再读一次
 * （copilot.vim 的 `if a:bufnr !=# bufnr('') || mode() !=# 'i' | return` 正是这个形状）。
 *
 * 没有 `document`（node 侧直载产物的冒烟）⇒ 两条读数都按「一切正常」给，这条闸一个字节都不拦。
 */
function inlineSceneNow(): InlineScene {
  if (typeof document === 'undefined') return { pageVisible: true, composerActive: true };
  return {
    pageVisible: defaultPageVisible(document),
    composerActive: defaultComposerActive(document, (el) => el instanceof Element && isComposerElement(el)),
  };
}

/**
 * 把宿主推来的失败摘要归成一个**稳定的理由标签**（#165 的 `suggestion-failed` 留痕用）。
 *
 * ⚠️ 这里**不是**判据，也不该被当成判据：宿主侧的降级判据走的是错误码
 * （`src/generate.ts` 的 `isMaxTokensStop` / `isUnsupportedEffort`，口径 *never parse
 * the result; route on code*）。本函数只做**留痕的分桶**——把一句人读的摘要变成
 * 一个稳定的槽位理由，让「同一类失败只打一行」这件事可成立。
 *
 * 分桶只按**本插件自己写死的**报文前缀/错误码命名，不依赖宿主或适配器的措辞
 * （那部分不可控，故归到 `other`）。归到 `other` 的代价只是留痕更粗，不改任何行为。
 */
/**
 * 把 `_push.error` 那句摘要归一成**理由标签**（建议与续写共用这一处判据）。
 *
 * 这函数过去只服务建议路径，名字也带着那个前缀；#174 之后续写失败走同一个字段进来，
 * 所以改名成 `auxFailureReason`：辅助调用（建议 / 续写）的失败理由，一处拼写。
 *
 * ⚠️ 续写那两条必须排在通用 `timeout` 之前——`completion timeout: …` 里就含
 * `timeout` 这个词，晚一步就会被建议那桶抢走，文案跟着误指成「建议生成超时」。
 */
// 归一判据搬进了 `failure-reason.ts`（Gitea #214）：那里现在能用真实报文跑行为断言，
// 而不是只按拼法断言桶名存在。


/**
 * 光标是否位于输入框文本末尾：textarea 用 selectionStart/End，contenteditable 用 Selection API。
 *
 * 形参收 `Element | null` 而不是 `HTMLElement`：唯一的调用点在 `owner === 'word'` 那一支，
 * 它手里是 `document.activeElement`。Gitea #255 放宽焦点闸之后，那个值**可能**是工具条上的
 * 控件（也可能是 null），收窄不再跨得过去 —— 早先写成 `HTMLElement` 时这里报 TS2345，
 * 而 `client-name-check-smoke` 把它算作「新增的实参类型错」。函数体只用到 `Element`
 * 就有的成员（`textContent` / `lastChild` / `childNodes`），所以放宽不改变判定。
 */
function caretAtComposerEnd(el: Element | null): boolean {
  if (el === null) return false;
  if (el instanceof HTMLTextAreaElement) {
    return el.selectionStart === el.value.length && el.selectionEnd === el.value.length;
  }
  const selection = document.getSelection();
  if (selection === null || selection.rangeCount === 0 || !selection.isCollapsed) return false;
  if (el.textContent === '') return true; // 空编辑器：光标必然在末尾（LLM 模式场景）
  const range = selection.getRangeAt(0);
  // 编辑器最后一个文本节点末尾
  let last: Node | null = el.lastChild;
  while (last !== null && last.lastChild !== null) last = last.lastChild;
  if (range.endContainer === last) {
    return range.endOffset === (last.textContent?.length ?? 0);
  }
  // 或光标落在编辑器最后一个子节点之后（Lexical 常见形态）
  return range.endContainer === el && range.endOffset === el.childNodes.length;
}

/**
 * 快捷键匹配判据**不在本文件**。
 *
 * 旧版这里有一份 `parseAcceptKey`（自己拆 spec、自己比 `event.code` 与四个修饰键），
 * 而录制端在 `keyspec.ts`——两份实现读同一张主键表，一致性靠巧合。现在匹配也收进
 * `keyspec.ts` 的 `specMatches`，本文件只用 `ownerOfKey`（一次按键 → 至多一个动作），
 * 于是「谁处理这一键」在整个仓库里只有一处判据。
 */

/**
 * 当前应显示的幽灵内容：LLM 建议（完整文本）或历史补全（已输入前缀 + 剩余后缀）。
 *
 * 每个形态都带一份 **归一化后的帧提示** `frame`（#38）：
 *  - `llm` ← `_push.suggestion` 的 `frame`/`final`；
 *  - `inline` ← `_push.completion` 的 `final`（本期宿主不给续写出帧号，见 accept-guard.ts 末段帧判据）；
 *  - `history` ← 本地候选，不是一次「生成」，恒为 {@link LEGACY_FRAME_HINT}。
 * 采纳链（Tab / `→`）据此拒绝 provisional 帧；缺省即旧载荷行为不变。
 */
type GhostContent =
  /** `pending`：宿主正在为这个会话重出（#127）⇒ 这条是**旧**的，落地后会被换掉。 */
  | { kind: 'llm'; text: string; acceptKey: string; frame: FrameHint; pending: boolean }
  | { kind: 'history'; prefix: string; suffix: string; full: string; frame: FrameHint }
  /** 停顿续写：LLM 生成的草稿延续（prefix=当时草稿，suffix=续写文本，full=prefix+suffix）。 */
  | { kind: 'inline'; prefix: string; suffix: string; full: string; frame: FrameHint };

/**
 * 旧版这里是模块级的 `acceptKeyOfContent`（只回一个采纳键）。它现在长成作用域内的
 * {@link bindingTableOfContent}：一次按键要仲裁四个动作，而窄化 `GhostContent` 判别联合
 * 需要读到 `settings`，所以那张表只能在绑定了设置快照的作用域里组。
 */

/**
 * overlay 绘制所需的最小形状（{@link decideOverlayPaint} 的入参）。
 *
 * `anchorText` 是**几何**意义上的锚定文本（尾巴从哪起画），与形态判据无关：
 * 它相同只代表「尾巴的起点没变」，因而行尾坐标在没有滚动/尺寸事件时不可能移动。
 */
const overlayShapeOf = (content: GhostContent): OverlayShape => ({
  kind: content.kind,
  anchorText: content.kind === 'llm' ? '' : content.prefix,
  suffixText: content.kind === 'llm' ? content.text : content.suffix,
});

/**
 * 幽灵文本 overlay 管理器：在输入框（textarea / Lexical contenteditable）上
 * 创建/更新/移除灰色覆盖层。
 *
 * ## 定位契约（实测结论，勿凭直觉改符号）
 *
 * 宿主 composer 的 DOM 是**两层**，滚动发生在编辑器**外面**：
 *
 * ```
 * div[data-input-scroll]   .scroll  overflow-y:auto; max-height:336px  ← 滚动容器
 * └─ div .grow             position:relative                            ← offsetParent
 *    ├─ div[data-composer-input]                                        ← 编辑器，overflow:visible，scrollTop 恒 0
 *    └─ div[data-composer-placeholder]
 * ```
 *
 * overlay 被追加到 `.grow` 内，而 `.grow` 是滚动容器的**子节点**——也就是说
 * overlay 处在「被滚动的内容」坐标系中，滚动时与正文**一起**位移。因此
 * **不需要、也不能做滚动补偿**（这是最容易写错的一处）：
 *
 * 实测（`.grow` 上放探针，`max-height:336px`，草稿 30 行）：
 * | scrollTop | 正文 top | `offsetTop+pad` 公式 | 再减 scrollTop |
 * |---|---|---|---|
 * | 0   | 304 | 304 ✅ | 304 ✅ |
 * | 120 | 184 | 184 ✅ | 64 ❌  |
 * | 384 | -80 | -80 ✅ | -464 ❌ |
 *
 * 结论：**只用 `offsetTop + padding`**（`offsetTop` 相对 offsetParent，与滚动
 * 无关）。幽灵已随内容滚动，再减一次是**双重补偿**，会产生 `-scrollTop` 的漂移
 * ——草稿越长越明显，正是「滚动后幽灵压在别的文字上」的成因。
 * 回归测试见 `scripts/ghost-geom-smoke.ts`。
 *
 * ## 重叠防护
 *
 * 显示前做一次几何自检（见 {@link verify}）：幽灵若未落在编辑器内容原点上
 * （宿主 DOM 结构变化导致坐标系假设失效），宁可不显示，也不糊在正文上。
 */
/**
 * #113：一条帧痕迹记录。**只有四个数字，没有任何正文** —— 与 `stream frame … chars=`
 * 那条留痕完全同一口径（隐私红线：DOM 侧也不许把用户可见文本抄进属性）。
 * `final` 用 1/0 而不是 boolean：判据 1 要求与留痕**逐格对齐**，同一套字面量最省事。
 */
interface StreamFrameRecord {
  readonly frame: number;
  readonly final: 0 | 1;
  readonly chars: number;
  readonly t: number;
}

/** 草稿收尾锚点：只用到右缘/顶/高三个量（不需要完整 DOMRect，也就不用伪造 one）。 */
interface DraftEnd {
  readonly right: number;
  readonly top: number;
  readonly height: number;
}

/** 编辑器里最后一个元素子节点（Lexical 的块级 `<p>`）；没有则 null（textarea 形态）。 */
const lastElementChildOf = (host: HTMLElement): HTMLElement | null => {
  for (let i = host.children.length - 1; i >= 0; i -= 1) {
    const child = host.children[i];
    if (child instanceof HTMLElement) return child;
  }
  return null;
};

/**
 * 一个块元素**最后一行**的渲染矩形（视口坐标）。
 *
 * 为什么要 range 而不是 `block.getBoundingClientRect()`：后者量的是整个块（含全部
 * 行），多行时 `right` 是最宽那行、不是收尾那一行。`Range` 的 `getClientRects()`
 * 逐行返回，取最后一条才是「屏幕上草稿收尾的位置」。
 *
 * 为什么不用`range.selectNodeContents(editor)`：那会跨全部段落，多行时同样要自己
 * 找最后一条，而且范围更大（每次对齐都多一轮排版遍历）。
 *
 * 空块（刚按过回车、只剩一个 `<br>`）可能量不出一行 ⇒ 返回 null，调用方退回文本
 * 节点口径（与修复前行为一致，不在这里顺手改语义）。
 */
const lastLineRectOf = (block: HTMLElement): DraftEnd | null => {
  const range = document.createRange();
  range.selectNodeContents(block);
  const rects = range.getClientRects();
  for (let i = rects.length - 1; i >= 0; i -= 1) {
    const rect = rects[i];
    if (rect === undefined) continue;
    if (rect.width > 0 || rect.height > 0) {
      return { right: rect.right, top: rect.top, height: rect.height };
    }
  }
  return null;
};

/**
 * 块元素收尾处**那个东西**的渲染矩形：文本取末字符，内联原子取**它自己的盒子**。
 *
 * 为什么不能统一走 range：`Range` 只覆盖文本与它所在的盒子，**不包含空内联元素的
 * 宽度**。引用 chip 的可见盒子由 React 装饰器渲染，若此刻还没有文本节点（portal 未到 /
 * 宿主用非文本渲染），range 的最后一条矩形停在 chip **之前** —— 灰字就画在 chip 身上
 * （用户报告的重叠）。而 `Element.getBoundingClientRect()` 量的是盒子本身，与里面有没有
 * 文本节点无关。
 *
 * 块级元素（列表之类）回退到「它的最后一行」，避免拿整块宽度当收尾。
 */
const tailRectOf = (node: Node): DraftEnd | null => {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node as Text;
    const value = text.nodeValue ?? '';
    if (value.length === 0) return null;
    const range = document.createRange();
    range.setStart(text, Math.max(0, value.length - 1));
    range.setEnd(text, value.length);
    const rect = range.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0
      ? { right: rect.right, top: rect.top, height: rect.height }
      : null;
  }
  if (!(node instanceof HTMLElement)) return null;
  const display = getComputedStyle(node).display;
  // 原子（inline-flex / inline-block / inline-grid / inline-table）：引用 chip / quote 的
  // 可见内容就是它，用自己的盒子——**不能**用 range，range 会漏掉盒子的 padding，也会在
  // 「盒子里还没有文本节点」（装饰器 portal 未到）时量出空。
  if (/^inline-(block|flex|grid|table)/.test(display)) {
    const box = node.getBoundingClientRect();
    return box.width > 0 || box.height > 0
      ? { right: box.right, top: box.top, height: box.height }
      : null;
  }
  // 块级：它的最后一行。
  if (!display.startsWith('inline')) {
    const line = lastLineRectOf(node);
    if (line !== null) return line;
    const box = node.getBoundingClientRect();
    return box.width > 0 || box.height > 0
      ? { right: box.right, top: box.top, height: box.height }
      : null;
  }
  // 普通内联容器（Lexical 的格式化 <span>、chip 的外壳）：接着往**最后一颗子节点**走。
  // 直接对它取 getBoundingClientRect 会拿到跨行并集（top 落在第一行），取 range 又会漏掉
  // 原子盒子的边界 —— 只有落到子节点上，才既能是「末字符」也能是「原子盒子」。
  const kids = node.childNodes;
  for (let i = kids.length - 1; i >= 0; i -= 1) {
    const child = kids[i];
    if (child === undefined) continue;
    if (child.nodeType === Node.TEXT_NODE) {
      if (((child as Text).nodeValue ?? '').length === 0) continue;
      return tailRectOf(child);
    }
    if (child instanceof HTMLElement) return tailRectOf(child);
  }
  // 空内联容器（<br> 之类）：退回它自己的行片段 / 盒子。
  const line = lastLineRectOf(node);
  if (line !== null) return line;
  const box = node.getBoundingClientRect();
  return box.width > 0 || box.height > 0
    ? { right: box.right, top: box.top, height: box.height }
    : null;
};

class GhostOverlay {
  private readonly el: HTMLDivElement;
  private composer: HTMLElement | null = null;
  /**
   * 滚动容器（`[data-input-scroll]`）。
   *
   * 定位**不用**它（overlay 随内容自动滚动），保留它只为了挂 `scroll` 监听：
   * 滚动会使内容相对视口位移，需要触发一次重对齐与自检。
   */
  private scroller: HTMLElement | null = null;
  private readonly onScroll: () => void;
  private readonly onResize: () => void;
  /** 结构变化的合并入口（rAF 一拍只重排一次，见 {@link mutationObserver}）。 */
  private readonly onDomMutation: () => void;
  private readonly styleTag: HTMLStyleElement;
  /**
   * 生成中指示的样式标签（内容随设置变化）。
   *
   * 惰性创建：两个开关都关且从未开过时，这个节点根本不存在 ⇒ 零额外 DOM、零额外
   * 样式表。`syncPendingStyle()` 第一次真的需要时才插。
   */
  private pendingStyle: HTMLStyleElement | null = null;
  /** 尺寸变化观察者：composer 自动增高/附件行出现/字体回流都会改变内容起点。 */
  private resizeObserver: ResizeObserver | null = null;
  /**
   * 结构变化观察者：`ResizeObserver` 只看尺寸，看不到「盒子大小没变、里面换了内容」
   * 这一类变化——而引用 chip / quote 是**装饰器节点**，React portal 的提交晚于
   * Lexical 的 DOM 更新，量早一拍就会量到空盒子（锚点落到 chip 之前 ⇒ 灰字压在引用上）。
   * 回调里只标脏 + 重对齐，用 rAF 合并（一次渲染期间的多次 DOM 变更只重排一次）。
   */
  private mutationObserver: MutationObserver | null = null;
  /** rAF 合并标记（见 {@link onDomMutation}）。 */
  private mutationFrame = 0;
  /** 正在显示的内容（供 ResizeObserver 回调重对齐后重新自检）。 */
  private current: GhostContent | null = null;
  /**
   * 上一次**成功绘制**的形状（#38 快路径的输入）。与 `current` 同步更新，
   * 但 `hide()` / 自检被拦时一并清空——快路径只能在「屏幕上真有幽灵」时走。
   */
  private shape: OverlayShape | null = null;
  /** overlay 当前是否真的在绘制（`display:block` 且 `verify()` 通过、`data-shown="1"`）。 */
  private painted = false;
  /**
   * 锚点脏标记：自上次全量对齐后发生过滚动 / 尺寸变化 / 重新挂载，则行尾坐标**可能**
   * 已移动，增长帧最多只能轻量重测一次，不能零测量。
   */
  private anchorDirty = true;
  /** 上次全量对齐量到的行尾锚点（null = 没量过 / llm 形态没有行尾锚点）。 */
  private anchor: AnchorPoint | null = null;
  /** 最近一次绘制是否走了增长快路径（错峰补渲染据此跳过重复重画）。 */
  private lastPaintWasGrowth = false;
  /** 绘制计数（留痕与冒烟外部可观测；只有数字，没有正文）。 */
  private paintStats = { growth: 0, remeasure: 0, rebuild: 0 };

  /**
   * #113：把本回合的逐帧痕迹写到**既有 overlay 节点**的 dataset 上，让"回合结束之后
   * 还能不能重建这张表"有答案 —— 判据是纯读 DOM，不依赖任何 console 捕获。
   *
   * 为什么落在 overlay 而不是新开一个全局对象：全局对象要自己管生命周期，而本插件
   * 一个页面里可能有多条 fiber（热重载/多实例），全局会打架；overlay 节点随 fiber 的
   * `destroy()` 一起消失，天然对齐。
   *
   * ⚠️ 与取证脚本的约定：本属性**只由本方法写**。外部若只是清空 `textContent` /
   * 改 `display` / 重新绘制，属性不受影响（已核：`scripts/cross-kernel` 那边没有
   * 替换节点的动作）；但若谁**替换/重建 overlay 节点**，痕迹会随之消失 —— 那属于
   * 换了载体，不是本条要保的性质，别在这里偷偷兜。
   */
  setStreamFrames(list: readonly StreamFrameRecord[]): void {
    if (list.length === 0) {
      delete this.el.dataset.streamFrames;
      return;
    }
    this.el.dataset.streamFrames = JSON.stringify(list);
  }

  constructor() {
    this.el = document.createElement('div');
    this.el.id = OVERLAY_ID;
    this.el.style.cssText = [
      'position:absolute',
      'pointer-events:none',
      'white-space:pre-wrap',
      'word-break:break-word',
      // 不设 overflow:hidden：它会贴着盒子边界裁掉 text-shadow 光晕（明显切割感）；
      // 换行安全已由 pre-wrap + break-word 保证，盒子高度自适应无需纵向裁剪。
      // 对齐官方 composer placeholder 的色阶（label-caption，全透明度），
      // 而非更重的 label-secondary：保证「幽灵」比正文明显更淡。
      'color:var(--dsw-alias-label-caption, #9aa0a6)',
      // 轻微同色泛光（贴身 1px + 8px 柔光晕）：与原生 placeholder 区分，
      // 提示这是「可采纳的建议」而非占位文案；同色晕不改变色相、暗/亮主题通用。
      'text-shadow:0 0 1px var(--dsw-alias-label-caption, #9aa0a6), 0 0 8px var(--dsw-alias-label-caption, #9aa0a6)',
      'z-index:1',
      // 初值：不绘制。用 display（而非旧版的 visibility）——见下方 show()/hide()
      // 与类注释，display 让节点彻底退出渲染，避免任何过渡期双绘。
      'display:none',
    ].join(';');
    // 滚动**不重排**：overlay 挂在被滚动的内容里（见类注释的实测表格），滚动时它和正文
    // 一起位移，锚点在 offsetParent 坐标系里的数值根本没变。旧实现每收到一个 scroll 事件
    // 就跑一遍 align+verify——而 align() 是「先写样式再测量」，等于**每帧强制一次同步
    // 布局**；多行灰字正是那块最贵的被布局元素。实测真 composer（DSH 0.2.2-rc.3 + 本插件
    // 真产物）滚动 2.2s：带幽灵时帧间隔 p95 由 17.4ms 涨到 23.5ms、峰值 18→32.5ms，
    // 也就是掉帧——用户看到的「滚动时抖」。这里只标脏，交给下一次增长帧 / 尺寸变化去重测。
    this.onScroll = () => { this.anchorDirty = true; };
    this.onResize = () => { this.anchorDirty = true; this.alignAndVerify(); };
    // 结构变化用 rAF 合并：等宿主把这一帧的 DOM 提交完（装饰器 portal 也在这一帧里到）
    // 再重排，既不会量到半成品，也不会因为一次渲染里的多次变更重排多次。
    this.onDomMutation = () => {
      if (this.mutationFrame !== 0) return;
      const run = (): void => {
        this.mutationFrame = 0;
        this.anchorDirty = true;
        this.alignAndVerify();
      };
      this.mutationFrame = typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(run)
        : (setTimeout(run, 0) as unknown as number);
    };
    // 幽灵激活时隐藏原生 placeholder（二者同位置，避免重叠）。
    // 状态标记打在**我们自己的 overlay 节点**上（data-shown），经 body:has() 关联
    // 占位元素——React/Lexical 重渲染会剥掉编辑器上的外来类（实测发生过），而
    // overlay 是插件私有节点不受影响，且与 DOM 顺序、textarea/contenteditable
    // 形态无关。规则覆盖两代 composer：
    //  - textarea：原生 ::placeholder 伪元素；
    //  - contenteditable（0.1.2 Lexical）：placeholder 是 `.grow` 内的兄弟节点，
    //    带 `data-composer-placeholder` 稳定属性钩子。
    //
    // 实测要点：宿主的 placeholder 节点**仅在 `showPlaceholder` 为真时渲染**
    // （草稿非空时不渲染，实测 `querySelectorAll` 计数为 0），所以选择器在
    // 「草稿非空」这一历史补全场景下本就无处命中；真正需要它的是 LLM 建议场景
    // （草稿为空、占位文案在场）。因此三条规则都给上，任一条命中即可：
    //
    // **用 display:none / visibility:hidden，而不是旧版的 opacity:0**：opacity
    // 虽不脱离布局、但仍是绘制的一部分，且过渡期里占位与幽灵会同帧可见。旧实现
    // 只在 `[data-composer-placeholder]` 上写 opacity:0，一旦该节点尚未挂载或
    // 结构变化，规则就静默空转——这正是「幽灵叠在占位文案上」的第二个来源。
    // `[data-composer-input]` 的 `data-placeholder` 属性是宿主渲染即带的（与本
    // 插件无关），作为兜底钩子，不依赖节点的增删时机。
    this.styleTag = document.createElement('style');
    this.styleTag.dataset.pluginCss = 'dsh-suggest-ghost';
    this.styleTag.textContent = [
      // ── 让位规则：幽灵**正在显示**时，placeholder 必须让位 ──
      //
      // 判据同时要求 `data-shown="1"` **且** overlay 未被 `display:none` 隐藏。
      // 只写 `data-shown` 不够：`hide()` / 自检失败路径会把 display 置回 none，
      // 若此时仍据 `data-shown` 或「节点存在」去隐藏 placeholder，就会出现
      // 「幽灵没显示、占位文案也没了」——草稿清空后输入框一片空白（实测过）。
      // 反过来只据「节点存在」同样错：节点在首次 show 后就常驻 DOM 不移除。
      //
      // `:not([style*="display: none"])` 读的是内联 style（本插件唯一写 display
      // 的地方），故与自身写入的状态严格同步，无属性时序竞态。
      'body:has(#dsh-suggest-ghost-overlay[data-shown="1"]:not([style*="display: none"])) [data-composer-placeholder]{display:none!important}',
      'body:has(#dsh-suggest-ghost-overlay[data-shown="1"]:not([style*="display: none"])) textarea::placeholder{visibility:hidden!important}',
      // 兜底：编辑器自带 data-placeholder 属性的伪元素（部分宿主形态）以及
      // 依赖 `[data-placeholder]` 出文案的 ::before/::after 实现。
      'body:has(#dsh-suggest-ghost-overlay[data-shown="1"]:not([style*="display: none"])) [data-composer-input][data-placeholder]::before{content:none!important}',
      'body:has(#dsh-suggest-ghost-overlay[data-shown="1"]:not([style*="display: none"])) [data-composer-input][data-placeholder]::after{content:none!important}',
      // ── 折行断点：允许在灰字**第一个字之前**断行 ──
      //
      // overlay 现在是整行全宽、用 `text-indent` 让首行从草稿行尾起笔（见
      // overlay-geometry.ts）。可 CSS 有一条硬规则：一行至少要放下一个字符——
      // 行尾离内容右缘不足一个字宽时，首字会**溢出**右缘，而编辑器在同样位置会把它
      // 折到下一行（那里存在断点，因为前面已经有字）。零宽空格补上同一个断点：
      // 放得下时零宽、紧贴在首字前不着痕迹，放不下时在此断行、续行落到内容原点，
      // 与「采纳之后正文长什么样」逐行一致。
      //
      // ⚠️ 用 generated content 而不是往 textContent 里塞字符：采纳闸读的是节点上
      // 那句话（`paintedText`），多一个看不见的字符就会让「屏幕文本 ≠ 待写入文本」，
      // 那是 #166 判定链的输入，不能动。
      '#dsh-suggest-ghost-overlay::before{content:"\\200b"}',
    ].join('\n');
    if (typeof document !== 'undefined') document.head.appendChild(this.styleTag);
  }

  /** 当前绑定的输入框（未绑定时为 null）。 */
  get currentTextarea(): HTMLElement | null {
    return this.composer;
  }

  /**
   * 把 overlay 节点挂到当前 composer 的父节点（`.grow`）里。
   *
   * ## 为什么需要这一层（#152）
   *
   * 节点与「绑定」是两件事，旧实现把它们绑死在同一处：`el` 只在 `attach()`
   * 里 append。于是只要节点被别人摘走（宿主重建 `.grow` 的子节点、HMR 热替换、
   * 别的插件动了那棵子树），而 composer 引用没变，就再没有任何路径会把节点放回去。
   *
   * 本方法只负责「节点在场」，**不碰**显示状态：`display` / `data-shown` 仍由
   * 显示路径独占（见 `alignAndVerify` 的两条顺序约束）。因此调用它不会让 placeholder
   * 让位——让位规则要求 `data-shown="1"` **且** overlay 未被 `display:none` 隐藏，
   * 两个条件都不由本方法改动。
   *
   * @returns 挂好之后节点是否真的在文档里。
   */
  ensureMounted(): boolean {
    const parent = this.composer?.parentElement ?? null;
    if (parent !== null && (this.el.parentElement !== parent || !this.el.isConnected)) {
      parent.appendChild(this.el);
    }
    return this.el.isConnected;
  }

  /**
   * 绑定到当前输入框（若变化则重建对齐）。
   *
   * 短路条件里**必须带 `this.el.isConnected`**：只看 composer 引用的话，引用没变
   * 而节点已被摘走时这里会直接 return，`appendChild` 永远不执行 ⇒ 节点再也回不来。
   * 这类「不入死」由 §自愈 保证：每一次需要用到节点的地方都先走 `ensureMounted()`。
   */
  private attach(composer: HTMLElement): void {
    if (this.composer === composer && this.el.isConnected) return;
    this.detach();
    this.composer = composer;
    // 滚动容器：只为挂 scroll 监听（定位不用它，见类注释的实测表格）。
    this.scroller = composer.closest<HTMLElement>('[data-input-scroll]');
    // 挂载点：`.grow` 是宿主显式 `position:relative` 的 offsetParent，且位于滚动
    // 容器内部——overlay 放这里才能随内容一起滚动。**不再改写宿主样式**（旧实现
    // 在 static 时强写 relative，会污染宿主布局，且对已经是 relative 的 .grow
    // 毫无作用）。
    const parent = composer.parentElement;
    if (parent !== null) parent.appendChild(this.el);
    composer.addEventListener('scroll', this.onScroll, { passive: true });
    this.scroller?.addEventListener('scroll', this.onScroll, { passive: true });
    window.addEventListener('resize', this.onResize);
    // 尺寸变化（自动增高、附件行、字体回流）也会移动内容起点，必须重对齐。
    // 结构变化（装饰器 portal 晚到 / 宿主替换子树）：量到的收尾可能已经变了。
    // 观察的是 composer，而 overlay 挂在 **composer 之外**（.grow 上）⇒ 不会自我触发。
    if (typeof MutationObserver !== 'undefined') {
      this.mutationObserver = new MutationObserver(this.onDomMutation);
      this.mutationObserver.observe(composer, { childList: true, subtree: true, characterData: true });
    }
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(this.onResize);
      this.resizeObserver.observe(composer);
      if (this.scroller !== null) this.resizeObserver.observe(this.scroller);
      if (parent !== null) this.resizeObserver.observe(parent);
    }
    // 换了挂载点，坐标系整个变了：锚点必须重测，快路径在此之前不得命中。
    this.anchorDirty = true;
    this.alignAndVerify();
  }

  /**
   * 复位绘制状态（hide / detach / 自检被拦都走这里）。
   *
   * 快路径的前提是「屏幕上已经有一枚自检通过的幽灵」，所以任何让 overlay 退出绘制的
   * 动作都必须把 `painted`/`shape` 一起摘掉，否则下一帧会在没画出来的节点上只改文本。
   */
  private resetPaintState(): void {
    this.painted = false;
    this.shape = null;
    this.anchor = null;
    this.anchorDirty = true;
    this.lastPaintWasGrowth = false;
  }

  private detach(): void {
    if (this.composer !== null) {
      this.composer.removeEventListener('scroll', this.onScroll);
      this.composer = null;
    }
    if (this.scroller !== null) {
      this.scroller.removeEventListener('scroll', this.onScroll);
      this.scroller = null;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.mutationObserver?.disconnect();
    this.mutationObserver = null;
    if (this.mutationFrame !== 0) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.mutationFrame);
      else clearTimeout(this.mutationFrame);
      this.mutationFrame = 0;
    }
    this.current = null;
    this.resetPaintState();
    this.el.dataset.shown = '0';
    this.el.style.display = 'none';
    window.removeEventListener('resize', this.onResize);
    this.el.remove();
  }

  /**
   * 对齐 overlay 到输入框内容区（含 padding 起点）。
   *
   * ## 为什么**不做**滚动补偿（实测结论，勿回退）
   *
   * overlay 挂在 `.grow` 上，而 `.grow` 是滚动容器 `[data-input-scroll]` 的**子
   * 节点**——即 overlay 位于「被滚动的内容」坐标系里。滚动容器滚动时 `.grow`
   * 整体一起位移（实测 `scrollTop=120` 时 `.grow` 的 rect.top 同步上移 120），
   * 因此 overlay **自动跟随内容滚动，无需任何 scrollTop 项**。
   *
   * 实测反证（`.grow` 上的探针元素，`scrollTop=120`）：
   *  - `rect 差 - scrollTop` → 幽灵落在 `64`，正文在 `184`：**漂移 `-scrollTop`**；
   *  - `rect 差 + scrollTop` → 幽灵恒定不动，漂移 `+scrollTop`；
   *  - `offsetTop + paddingTop`（**本实现**）→ 与正文逐像素重合（5 个滚动位置全对）。
   *
   * 另注：rect 差在这里恒为 0（`.grow` 与编辑器一起移动、同点），用它会把真实的
   * 内容偏移丢掉；`offsetTop/offsetLeft` 相对 `offsetParent`，与滚动无关，才是
   * 「内容坐标系」里的正确坐标。
   */
  private align(): void {
    const ta = this.composer;
    if (ta === null) return;
    const style = getComputedStyle(ta);
    const padLeft = parseFloat(style.paddingLeft) || 0;
    const padTop = parseFloat(style.paddingTop) || 0;
    const padRight = parseFloat(style.paddingRight) || 0;
    const borderLeft = parseFloat(style.borderLeftWidth) || 0;
    const borderTop = parseFloat(style.borderTopWidth) || 0;
    // 内容起点 = 编辑器在 offsetParent（.grow）内的偏移 + border + padding。
    // offsetTop/offsetLeft 与滚动无关，正是「内容坐标系」里的正确坐标。
    const originLeft = ta.offsetLeft + borderLeft + padLeft;
    const originTop = ta.offsetTop + borderTop + padTop;
    // 宽度：编辑器内容宽 = clientWidth - 左右 padding（border-box 下 clientWidth
    // 已含 padding、不含 border）。
    const fullWidth = ta.clientWidth - padLeft - padRight;
    const contentWidth = fullWidth > 0 ? fullWidth : ta.clientWidth;

    // ── 历史补全：锚定到「DOM 量出的草稿行尾」，而非靠隐形 prefix 撑位 ─────────
    // 视口坐标下的内容原点，与 originLeft/originTop 是同一位置的不同坐标系；
    // 两者之差把 caret 的视口位置换算成 offsetParent 坐标系里的位移。
    const taRect = ta.getBoundingClientRect();
    const originViewportX = taRect.left + borderLeft + padLeft;
    const originViewportY = taRect.top + borderTop + padTop;
    const end = this.current !== null && this.current.kind !== 'llm'
      ? this.draftEndRect()
      : null;
    // 全量对齐即「锚点已知」：记下这次量到的行尾，并清掉脏标记。
    // 增长快路径据此决定要不要再测（{@link anchorMovedBeyond}）。
    this.anchor = end === null ? null : { right: end.right, top: end.top };
    this.anchorDirty = false;

    // 盒子算术（含折行口径）全在 overlay-geometry.ts：那里是纯函数，Node 可逐条钉住；
    // 这里只负责把量到的数字喂进去、把结果写回样式。
    const geometry = overlayGeometry({
      originLeft,
      originTop,
      contentWidth,
      originViewportX,
      originViewportY,
      caret: end === null ? null : { right: end.right, top: end.top, height: end.height },
      lineHeight: parseFloat(style.lineHeight),
    });
    this.el.style.left = `${geometry.left}px`;
    this.el.style.top = `${geometry.top}px`;
    this.el.style.width = `${geometry.width}px`;
    // ── 文本排版属性整组照搬 ───────────────────────────────────────────────
    // 位置已不依赖排版，但后缀**自身**的换行仍需与编辑器一致（否则长建议会溢出
    // 到错误的位置）。宿主 `overflow-wrap: anywhere` 可在拉丁词内断行，逐项复制
    // 比逐项猜测可靠。注意 `text-indent` 也在这一组里，随后由几何结果覆盖——
    // 它才是决定「续行从哪一列起排」的那个属性（见 overlay-geometry.ts）。
    const TEXT_LAYOUT_PROPS = [
      'font-family', 'font-size', 'font-style', 'font-variant', 'font-weight', 'font-stretch',
      'font-feature-settings', 'font-kerning',
      'font-variant-ligatures', 'font-variant-east-asian',
      'font-variant-caps', 'font-variant-numeric', 'font-variant-alternates', 'font-variant-position',
      'font-size-adjust', 'font-synthesis', 'font-optical-sizing',
      'line-height', 'letter-spacing', 'word-spacing',
      'white-space', 'overflow-wrap', 'word-break', 'tab-size', 'text-indent',
      'direction', 'writing-mode',
      'text-rendering', 'text-size-adjust', '-webkit-text-size-adjust',
      '-webkit-font-smoothing', '-moz-osx-font-smoothing',
    ] as const;
    for (const prop of TEXT_LAYOUT_PROPS) {
      this.el.style.setProperty(prop, style.getPropertyValue(prop));
    }
    // 必须写在上面这一组之后：宿主的 text-indent 会被整组照搬过来，而折行口径归几何。
    this.el.style.textIndent = `${geometry.textIndent}px`;
    this.el.style.boxSizing = 'border-box';
  }

  /**
   * 对齐后做几何自检：定位明显失真时宁可不显示，也绝不糊在正文上。
   *
   * ## 判据（依据实测，不是推测）
   *
   * overlay 是 `.grow` 的子节点，随内容一起滚动——所以「幽灵跑到滚动视口外」是
   * **正常且正确**的（正文也一起滚出去了，被滚动容器裁掉）。因此**不能**用
   * 「必须落在滚动视口内」当判据：实测 `scrollTop=384` 时幽灵与正文同在
   * `top=-80`，两者都被裁掉，这是正确的。
   *
   * 真正要防的是**定位失真**：overlay 没有落在编辑器内容原点上（例如宿主要
   * 在 `.grow` 与编辑器之间插入带 padding/border 的新层，或 `.grow` 不再是
   * offsetParent）。此时幽灵会浮在别的内容上——就是用户报告的重叠。
   *
   * 判据：幽灵左上角与「编辑器在 offsetParent 内的内容原点」之差必须在一个
   * 行高量级内。偏差超过一行，说明坐标系假设已被宿主破坏，放弃显示。
   */
  /**
   * 量出草稿**在屏幕上**的收尾位置（最后一行内容的右缘 + 行框顶 + 行框高）。
   *
   * ## 为什么不能量「最后一个文本节点的末字符」
   *
   * 旧口径是逐文本节点走、取最后一个非空文本节点的末字符矩形。它在纯文本草稿上
   * 成立，但只要草稿里出现**内联原子**就必然画错——DSH 的引用 chip / quote 都是
   * `contenteditable=false` 的 inline-flex 盒子，文字外面套着 `max-width` +
   * `overflow:hidden`（chip 240px、quote `min(80%,300px)`）：
   *
   *  - 文本节点的排版宽度是**未截断**的自然宽度 ⇒ 末字符矩形落在裁剪框**外面**；
   *  - 用户能看见的收尾却是裁剪框的右缘。
   *
   * 实测（真 Chromium + 0.11.2 产物，920px composer，chip 标签被 240px 截断）：
   * 可见收尾 `right=330.78`，文本节点末字符 `right=652.78` —— 差 **322px**。
   * 幽灵于是被画到草稿右侧几百像素的空地上（行末还有字时就直接压在那些字上），
   * 用户看到的就是「幽灵和引用文本之外的东西重叠」。
   *
   * ## 现在怎么量
   *
   * 量**最后一个块元素的最后一行**的 range 矩形：`range.selectNodeContents(block)`
   * 的 `getClientRects()` 逐行返回，取最后一条 ⇒ `right` 是这一行**渲染出来的**
   * 内容右缘（内联原子按它的盒子算，被截断时就是裁剪框），`top/height` 是行框。
   *
   * ⚠️ 不要退回 `range.selectNodeContents(editor)`：那会跨全部段落，多行时还要自己
   * 找最后一行（本仓库在这上面踩过两次）。这里只对**最后一个块**取 range。
   */
  private draftEndRect(): DraftEnd | null {
    const ta = this.composer;
    if (ta === null) return null;
    // ① 首选：最后一个块元素的**收尾那个东西**（文本末字符 / 内联原子的盒子）。
    const block = lastElementChildOf(ta);
    if (block !== null) {
      const tail = block.lastChild;
      if (tail !== null) {
        const rect = tailRectOf(tail);
        if (rect !== null) return rect;
      }
      // 收尾量不出来（空块 / 结构性怪形状）⇒ 退回这一块的最后一行。
      const line = lastLineRectOf(block);
      if (line !== null) return line;
    }
    // ② 退化（textarea / 结构异常 / 块量不出矩形）：仍按最后一个文本节点的末字符量。
    //    真实 composer 上几乎走不到这一支，保留它是为了不把老行为整体换掉。
    const walker = document.createTreeWalker(ta, NodeFilter.SHOW_TEXT);
    let last: Text | null = null;
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const text = node as Text;
      if (text.nodeValue && text.nodeValue.length > 0) last = text;
    }
    if (last === null) return null;
    const end = last.nodeValue.length;
    const range = document.createRange();
    range.setStart(last, Math.max(0, end - 1));
    range.setEnd(last, end);
    const rect = range.getBoundingClientRect();
    // 行尾是空白字符时矩形宽度可能为 0，但 left/right 仍有位置意义。
    return rect.width > 0 || rect.height > 0
      ? { right: rect.right, top: rect.top, height: rect.height }
      : null;
  }

  /**
   * overlay 里**第一个可见字**的矩形（视口坐标）。
   *
   * 为什么不用 `el.getBoundingClientRect()`：盒子左缘现在是内容原点（整行全宽），
   * 它已经不再等于「灰字起笔的位置」——起笔位置由 `text-indent` 决定。自检要证明的是
   * 「灰字接在草稿行尾」，只能量文字本身（量盒子等于量一个与判据无关的量）。
   *
   * 与 {@link draftEndRect} 同一口径：逐文本节点走，取第一个非空节点的**首字符**。
   */
  private firstGlyphRect(): DOMRect | null {
    const walker = document.createTreeWalker(this.el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const text = node as Text;
      const value = text.nodeValue;
      if (value === null || value.length === 0) continue;
      const range = document.createRange();
      range.setStart(text, 0);
      range.setEnd(text, 1);
      const rect = range.getBoundingClientRect();
      // 空白首字符（理论上不会出现：净化链已折叠空白）宽度可能为 0，但高仍可信。
      return rect.width > 0 || rect.height > 0 ? rect : null;
    }
    return null;
  }

  /** 记录一次自检失败的原因（留在 `data-reject` 上供现场取证）并判为不显示。 */
  private rejectAs(reason: string): false {
    this.el.dataset.reject = reason;
    return false;
  }

  /**
   * 几何自检：定位明显失真时宁可不显示，也绝不糊在正文上。
   *
   * ## 两种形态判据不同（历史补全已改为锚定，不再检查原点）
   *
   *  - **历史补全**：幽灵的左上角必须正好落在 DOM 量出的草稿行尾（±4px）。
   *    另外要求 caret 本身落在编辑器自己的盒子里——这是为了拦住「量到游离/陈旧
   *    节点」的情形：游离节点的矩形是**全 0**，若不拦，锚点会被算到屏幕左上角。
   *  - **LLM 建议**（草稿为空、整段从内容原点起）：仍按原点判据，并额外确认
   *    占位文字**确实已让位**——否则幽灵就是叠在占位文案上（用户第一张截图）。
   *
   * 失败原因写进 `data-reject`：把「偶发重叠」变成「偶发没幽灵 + 一条可读证据」。
   */
  private verify(): boolean {
    const ta = this.composer;
    if (ta === null) return false;
    const host = this.el.offsetParent;
    if (!(host instanceof HTMLElement)) return false;
    // 调用方已保证此刻元素是 `display:block`（见 alignAndVerify），此处 rect 可信。
    const ghostRect = this.el.getBoundingClientRect();
    const taRect = ta.getBoundingClientRect();
    const style = getComputedStyle(ta);
    const padLeft = parseFloat(style.paddingLeft) || 0;
    const padTop = parseFloat(style.paddingTop) || 0;
    const borderLeft = parseFloat(style.borderLeftWidth) || 0;
    const borderTop = parseFloat(style.borderTopWidth) || 0;
    const lineHeight = parseFloat(style.lineHeight);
    const tolerance = Number.isFinite(lineHeight) && lineHeight > 0 ? lineHeight : 24;

    if (this.current !== null && this.current.kind !== 'llm') {
      const end = this.draftEndRect();
      if (end === null) return this.rejectAs('no-caret');
      if (end.right < taRect.left || end.right > taRect.right + 1
        || end.top < taRect.top - 1 || end.top > taRect.bottom + 1) {
        return this.rejectAs('caret-outside-editor');
      }
      // ① 盒子左缘必须在内容原点上：折行口径改成「整行全宽 + text-indent 起笔」之后，
      //    幽灵**不再是**从行尾起笔的那一小块，它的左缘就是内容左缘。这一条仍能拦住
      //    「挂错层 / offsetParent 变化」这类坐标系失真。
      const originX = taRect.left + borderLeft + padLeft;
      const dxOrigin = Math.round(ghostRect.left - originX);
      if (Math.abs(dxOrigin) > 4) return this.rejectAs(`origin-drift-x dx=${dxOrigin}`);
      // ② 真正接在草稿行尾的是**第一个字**（由 text-indent 决定）。锚点量错时它会落到
      //    内容原点或别处，dx 立刻炸开——与旧实现量盒子左缘同一语义，被测量的对象变了。
      //
      //    这里必须接受**两种**合法落点（都是编辑器自己会做的选择）：
      //      a. 行尾还剩得下第一个字 ⇒ 就在行尾同一行起笔（最常见）；
      //      b. 行尾离右缘不足一个字宽 ⇒ 零宽断点把它整体折到下一行（见 overlay 的
      //         ::before{content:"\200b"}）：起笔落在**内容原点**、行号 +1。
      //    只认 a 会把 b 判成失真（真浏览器实测：dx=-896、灰字被拒、什么都不显示）。
      const first = this.firstGlyphRect();
      if (first === null) return this.rejectAs('no-anchor-glyph');
      const dx = Math.round(first.left - end.right);
      const sameLine = Math.abs(dx) <= 4 && Math.abs(Math.round(first.top - end.top)) <= 4;
      const wrappedToNextLine = Number.isFinite(lineHeight) && lineHeight > 0
        && Math.abs(Math.round(first.left - originX)) <= 4
        && Math.abs(Math.round(first.top - (end.top + lineHeight))) <= 4;
      if (!sameLine && !wrappedToNextLine) {
        return this.rejectAs(`anchor-drift dx=${dx} dy=${Math.round(first.top - end.top)}`);
      }
      // overlay 顶被刻意上移了行内偏移（让 overlay 内文本与正文字形同高），
      // 所以 overlay.top ≈ end.top - lineOffset，dy 会是一个约 -2px 的负值——
      // 允许 [-(lineHeight-end.height)/2 - 4, +4] 区间，仍拦住真正的坐标系错位。
      const lineOff = Number.isFinite(lineHeight) && lineHeight > 0 && end.height > 0
        ? Math.max(0, (lineHeight - end.height) / 2) : 0;
      const dy = Math.round(ghostRect.top - end.top);
      if (dy > 4 || dy < -(lineOff + 4)) {
        return this.rejectAs(`box-drift dy=${dy}`);
      }
    } else {
      if (Math.abs(ghostRect.top - (taRect.top + borderTop + padTop)) > tolerance) return this.rejectAs('origin-drift-y');
      if (Math.abs(ghostRect.left - (taRect.left + borderLeft + padLeft)) > tolerance) return this.rejectAs('origin-drift-x');
      const placeholder = document.querySelector('[data-composer-placeholder]');
      if (placeholder !== null && getComputedStyle(placeholder).display !== 'none') {
        return this.rejectAs('placeholder-visible');
      }
    }
    // host 必须仍包含编辑器（否则 overlay 挂在了不相干的层上）。
    if (!(host.contains(ta) || host === ta.parentElement)) return this.rejectAs('host-mismatch');
    delete this.el.dataset.reject;
    return true;
  }

  /**
   * 对齐 + 自检；自检失败则隐藏（保持 current 以便下次事件重试）。
   *
   * ## 两条顺序约束（都踩过坑，勿调换）
   *
   * 1. **必须先 `display:block` 再测量**：`getBoundingClientRect()` 对
   *    `display:none` 的元素恒返回全 0，先测量会把每次首帧都判为「空矩形 →
   *    不可显示」，`display` 永远停在 `none`——表现为幽灵彻底不出现。
   *
   * 2. **必须在显示之前就 `data-shown="1"`**：placeholder 的隐藏规则
   *    （`body:has(#…[data-shown="1"]) [data-composer-placeholder]{display:none}`）
   *    挂在 `data-shown` 上。若先 `display:block` 再标 `data-shown`，中间就存在
   *    一个「幽灵已可见、placeholder 还没隐藏」的窗口——两者同原点，直接重叠
   *    （实测：该窗口内 placeholder 的 computed display 仍是 block）。
   *
   * 注意两者是**不同元素上的两个开关**，互不冲突：
   *  - `data-shown` 打在 overlay 自身（控制 placeholder 是否让位）；
   *  - `display` 打在 overlay 自身（控制幽灵是否绘制）。
   * 因此正确顺序是：**先标 `data-shown` 让位 → 再 `display:block` → 测量自检
   * → 不合格则把两者一起回退**。
   */
  private alignAndVerify(): void {
    if (this.current === null) return;
    this.align();
    // ① 先让 placeholder 让位（此时幽灵尚未绘制，不会出现双绘窗口）。
    this.el.dataset.shown = '1';
    // ② 再让它参与布局，否则下一步的 rect 测量恒为 0。
    this.el.style.display = 'block';
    if (!this.verify()) {
      // ③ 自检不合格：两个开关一起回退，避免「幽灵不画但 placeholder 已让位」
      //    造成占位文案凭空消失。绘制状态同步摘掉——**增长快路径的前提就是这一位**，
      //    不摘就会在没有真的画出来的节点上只改文本（verify 的语义不许改）。
      this.painted = false;
      this.el.style.display = 'none';
      this.el.dataset.shown = '0';
      return;
    }
    this.painted = true;
  }

  /**
   * 显示幽灵内容（对齐由滚动/尺寸事件持续维护）；隐藏 placeholder 避免重叠。
   *
   * ## 两条路径（#38 第 2 条）
   *
   *  - **全量**（现状）：`textContent=''` 重建后缀 span → `align()` → `verify()`，
   *    两轮强制同步布局。形态变化、首次显示、自检被拦后的重试都走它。
   *  - **增长快路径**：同一次生成的文本变长（形态与锚定文本都没变、新后缀以旧后缀
   *    开头）**只改后缀 span 的文本**：
   *     - 锚点未脏（其间没有滚动/尺寸/重挂载事件）→ 一次测量都不做；
   *     - 锚点脏了 → 只量一次行尾，位移不超过 {@link ANCHOR_REDRAW_TOLERANCE_PX}
   *       就不重排，超了才落回全量。
   *    快路径**不碰** `display` / `data-shown`：进入它的前提是两者已一致且自检刚通过，
   *    因此上面那两条顺序约束与「verify 失败即不绘制」都原样保持。
   *
   * @param content - 本帧要显示的幽灵内容。
   */
  show(content: GhostContent): void {

    // #127：把「宿主正在重出」标在**我们自己的节点**上（不引入新样式、不动几何判据）。
    // 采信方是留痕与真 GUI 取证：`[data-regen-pending="1"]` 可纯读 DOM 判断「这条是旧的」。
    if (content.kind === 'llm' && content.pending) {
      this.el.dataset.regenPending = '1';
    } else {
      delete this.el.dataset.regenPending;
    }
    const next = overlayShapeOf(content);
    const action = decideOverlayPaint({
      prev: this.shape,
      next,
      painted: this.painted,
      anchorDirty: this.anchorDirty,
    });
    if (action !== 'rebuild' && this.applyGrowthText(content, next)) {
      this.current = content;
      this.shape = next;
      this.lastPaintWasGrowth = true;
      if (action === 'grow-only') {
        this.paintStats.growth += 1;
        return;
      }
      // 锚点脏：轻量量一次行尾（一次 Range 测量），没超阈值就不重排。
      this.paintStats.remeasure += 1;
      const rect = this.draftEndRect();
      const point: AnchorPoint | null = rect === null ? null : { right: rect.right, top: rect.top };
      if (point !== null && !anchorMovedBeyond(this.anchor, point)) {
        this.anchor = point;
        this.anchorDirty = false;
        return;
      }
      // 行尾真的移动了（或量不到）：落回全量重排。
    }
    this.rebuild(content, next);
  }

  /** 全量重建 + 对齐 + 自检（现状路径）。 */
  private rebuild(content: GhostContent, next: OverlayShape): void {
    this.el.textContent = '';
    this.buildText(content);
    this.current = content;
    this.shape = next;
    this.lastPaintWasGrowth = false;
    this.paintStats.rebuild += 1;
    // 先按当前几何定位，再由自检决定是否真的绘制（防止第一帧就糊在正文上）。
    this.alignAndVerify();
  }

  /** 全量建文本节点：llm 整段文本；其余只渲染后缀（锚定由 align() 负责）。 */
  private buildText(content: GhostContent): void {
    if (content.kind === 'llm') {
      this.el.textContent = content.text;
      return;
    }
    // 只渲染后缀。**不再**用「隐形 prefix 撑出草稿宽度」定位——那要求 overlay
    // 自己的排版与编辑器逐像素一致，一旦某帧不成立（实测：prefix 撑出 0 宽），
    // 后缀就从内容原点起画，直接压在用户草稿上。位置改由 align() 用 DOM 量出的
    // 草稿行尾锚定，与本元素的排版完全解耦。
    const suffix = document.createElement('span');
    suffix.textContent = content.suffix;
    this.el.append(suffix);
  }

  /**
   * 增长帧的文本写入：后缀 span **只改文本**，不重建节点。
   *
   * @returns false = 结构对不上（节点被外来者摘走 / 形态与节点形状不符），调用方落回全量。
   */
  private applyGrowthText(content: GhostContent, next: OverlayShape): boolean {
    if (content.kind === 'llm') {
      // llm 形态是裸文本，没有 span 结构可依赖；只要节点仍是 overlay 自己即可整段替换。
      this.el.textContent = next.suffixText;
      return true;
    }
    const holder = this.el.firstElementChild;
    if (holder === null || holder.textContent === undefined) return false;
    // 长度单调已由判据保证（同一次生成的文本只会长），这里直接改尾巴那一个节点。
    holder.textContent = next.suffixText;
    return true;
  }

  /**
   * 浮层**此刻真的画在屏幕上**的那段文本（#166 方案 B1 的判据输入）。
   *
   * ⚠️ 这不是 `this.current` 的投影，而是**从节点上读回来**的：`current` 是内部状态，
   * 采纳闸若拿它比 `accepted`，那两值都由同一份 content 推导，必然相等 —— 判据就成了
   * 同义反复（实测：把屏幕上那句改掉之后 `current.text` 仍是槽里那条，闸放行、
   * 草稿照样被整段覆盖）。读回来只碰本插件自己的节点，不是宿主 DOM 遍历。
   *
   * 口径与 {@link buildText} / {@link applyGrowthText} 的写入口一致：
   *  - `llm`：整段文本写在节点自身的 `textContent` 上；
   *  - `history` / `inline`：只把**后缀**装进第一枚子节点。
   */
  get paintedText(): string | null {
    // ⚠️ 判据只认**节点上真的写着什么**，不叠加 `painted` / `isConnected` 这类状态位：
    // 采纳那一刻节点可能恰好处在「被宿主摘走 → 下一帧 ensureMounted 挂回」的缝里，
    // 而屏幕上画的是哪句与本节点此刻有没有挂上是两件事（#166 的取证就踩过这个坑：
    // 把 `isPainted` 叠进来之后，浮层自检不过的主体上「屏幕文本」恒为 null，
    // 采纳闸一律判 not-painted —— 那不是修好，是把原来的采纳一起关掉了）。
    //
    // 「没画」由调用方用 `overlay.isPainted` 与这里返回的空串/`null` 分别表达，
    // 判定本体（accept-source.ts）只认文本。
    if (this.current !== null && this.current.kind === 'llm') return this.el.textContent ?? '';
    const holder = this.el.firstElementChild;
    return holder === null ? '' : (holder.textContent ?? '');
  }

  /** 屏幕上是否正有一枚「靠增长快路径维持」的幽灵（错峰补渲染据此让路）。 */
  get growing(): boolean {
    return this.painted && this.lastPaintWasGrowth;
  }

  /** 是否已绘制（自检通过）。 */
  get isPainted(): boolean {
    return this.painted;
  }

  /** 绘制计数（只有数字；留痕用，见 `renderTraced` 的 tally 出口）。 */
  get paints(): Readonly<{ growth: number; remeasure: number; rebuild: number }> {
    return this.paintStats;
  }

  hide(): void {
    this.current = null;
    this.resetPaintState();
    this.el.style.display = 'none';
    this.el.textContent = '';
    this.el.dataset.shown = '0';
    delete this.el.dataset.reject;
  }

  /**
   * 按「设置 + 在途位」同步生成中指示。
   *
   * 三条设计约束：
   *  1. **状态打在插件自己的节点上**（`data-caret-glow` / `data-box-glow`），宿主侧
   *     一律经 `body:has()` 命中。这是既有 `data-shown` 让位 placeholder 的同款做法：
   *     React/Lexical 重渲染会剥掉编辑器上的外来类与内联样式，而 overlay 是我们的
   *     私有节点，不受影响。
   *  2. **只增删属性，不重绘**：两个属性各自独立，改一个不碰另一个（用户要求两个
   *     选项互不影响）。样式表内容变化只在**真的变了**时重建，避免每帧重插。
   *  3. **彻底关闭时移除整个标签**：两个开关都关就让它从 DOM 里消失，不留下一条
   *     永不命中的空规则（那不是"省字节"，是让排查时看到的 DOM 与真实状态一致）。
   *
   * @param style - 两个开关的当前值。
   * @param pending - 当前会话是否有续写在途。
   */
  syncPendingStyle(style: PendingStyleSettings, pending: boolean): void {
    if (typeof document === 'undefined') return;
    // 两个开关**各自独立**判定，任何一条都不看另一条。
    const caret = style.caretGlow === true;
    const box = style.boxGlow === true;
    // 不在途时两个属性一起摘掉：它们表达的是"此刻正在生成"，与开关无关。
    const live = pending === true;
    // 先保证节点在 DOM 里再写属性（#152）。属性写在游离节点上零可观测：
    // `body:has(#…[data-caret-glow="1"])` 永远不命中，用户什么也看不到。
    // 自愈写在这里、而不是只靠调用方先调 `ensureMounted()`：`syncPendingStyle`
    // 是这两个属性的唯一写入方，它必须自己保证写入目标可被观测——否则任何绕过
    // `render()` 的新调用方都会静默复现同一个问题。
    if ((caret || box) && live) this.ensureMounted();
    if (caret && live) this.el.dataset.caretGlow = '1'; else delete this.el.dataset.caretGlow;
    if (box && live) this.el.dataset.boxGlow = '1'; else delete this.el.dataset.boxGlow;

    const css = [
      caret ? CARET_GLOW_RULE : '',
      box ? BOX_GLOW_RULE : '',
    ].filter(part => part !== '').join('\n');
    if (css === '') {
      this.pendingStyle?.remove();
      this.pendingStyle = null;
      return;
    }
    if (this.pendingStyle === null) {
      const tag = document.createElement('style');
      tag.dataset.pluginCss = PENDING_STYLE_ID;
      this.pendingStyle = tag;
      document.head.appendChild(tag);
    }
    if (this.pendingStyle.textContent !== css) this.pendingStyle.textContent = css;
  }

  dispose(): void {
    this.detach();
    this.styleTag.remove();
    // 指示的样式标签与两个属性一起收掉：插件卸载后不该在宿主 DOM 上留任何痕迹
    // （属性挂在 overlay 自身，`this.el` 会随组件一起消失；样式标签在 head 里，必须显式删）。
    this.pendingStyle?.remove();
    this.pendingStyle = null;
  }
}

/** 浏览器插件主体。 */
/**
 * 取 `remote` 服务（读 `remote.settings` 用）。
 *
 * **必须走 `ctx.get('remote')`，不能读 `ctx.remote` 属性。** 0.1.7 的 client runner
 * 用 `dynamicCordisContext` 把插件 ctx 换成严格门控 Proxy：任何非动词属性读取都走
 * `readService(prop, true)`，未在插件 `inject` 里声明就抛
 * `cannot get property "remote" without inject`，整个 client fiber 失败。
 *
 * 且 `inject` 里**必须同时声明 `remote.settings`**：cordis reflect 读嵌套属性时把键
 * 拼成 `remote.settings` 这个独立子服务名，未声明即抛
 * `cannot get property "remote.settings" without inject`（这正是本插件此前
 * `dsh-suggest-ghost: failed` 的真实原因）。
 */
const remoteOf = (ctx: Context): RemoteLike | undefined => ctx.get('remote') as RemoteLike | undefined;

/**
 * 设置 scope 的快照**信封**（卡片按此形状读取：`snap.status` / `snap.value` /
 * `snap.writable`）。见 `remoteSettingsScope()` 的说明。
 */
export interface ScopeSnapshot {
  /** `loading` = 尚未从 host 取到；`ready` = 已取到；`unavailable` = 命名空间缺失。 */
  readonly status: 'loading' | 'ready' | 'unavailable';
  /** 命名空间当前解析值（含 `_push` / `_ops` 两个 JSON 字段）。 */
  readonly value: Record<string, unknown>;
  /** host 是否允许写入（旧宿主缺省视为可写）。 */
  readonly writable: boolean;
}

/**
 * 设置页的导航文案。
 *
 * 宿主每次投影 `settings.section` 的 `label` 时都会重读这个 thunk，所以语言
 * 切换后无需重新注册 section。语言的收窄**复用 `resolveGhostLang`**，不在这里
 * 抄第二份判据：locale 服务缺席（旧宿主组合）仍是中文，宿主其余各门语言
 * （ja/es/fr/de/ru/pt）按内核自身的 `fallback: "en"` 落英文。
 * @param locale - 宿主 locale 服务；可为 undefined。
 */
const sectionLabel = (locale: LocaleFaceLike | undefined): string =>
  SECTION_LABELS[resolveGhostLang(locale?.getSnapshot().active)];

function applyInner(ctx: Context): void {
  // rc.7：所需核心服务已由 `inject` 声明，fiber 激活门控保证可用；ctx.get 可选读取。
  applyBody(ctx);
}

/** applyInner 的主体（原函数体）。 */
function applyBody(ctx: Context): void {
  /**
   * `as unknown as ClientSessionsSurface` 是**类型面**修正，不是逻辑修正（#81）：
   * 拿到的对象运行时一直是宿主客户端服务，只是 tsc 顺着内核服务映射把它读成了服务端
   * `SessionStore`。断言写在**取得这一处**而不是每个调用点，是为了让「面接错」只剩一个
   * 可审的落点；`undefined` 分支保持原样，早退判据一字未动。
   */
  const sessions = ctx.get('sessions') as unknown as ClientSessionsSurface | undefined;
  if (sessions === undefined) return;
  const overlay = new GhostOverlay();
  // 就地快捷键提示（#157）：**独立节点**，不是 overlay 的子节点 —— overlay 写死
  // `pointer-events:none` 且 `align()` 把宽度收窄成「行尾到行末」，挂进去既不可交互
  // 也会折行；`llm` 形态还没有行尾锚点。详见 key-hint.ts 模块注释。
  /**
   * 键位提示的**当前值**（Gitea #157，槽位版）。
   *
   * 从手写节点改成槽位后，这里不再持有 DOM，只持有一个可被 React 组件读到的值：
   *  - `keyHintNow()` 给槽位组件一份快照（每次渲染重算，天然是最新设置）；
   *  - `keyHintWatcher` 让「幽灵出现/消失」能主动触发一次槽位重渲染（否则组件不会自己更新）。
   * 位置由宿主 `composerStack` 的 flex 布局决定，**不再有任何几何计算**，
   * 这也是它不可能再压到正文的原因（见 key-hint-bar.ts 模块注释）。
   */
  let keyHintValue: KeyHintInput | null = null;
  /**
   * 订阅者集合（不是单个回调）。
   *
   * ⚠️ 原实现只存一个 `keyHintWatcher`，用户在真机上看到的 bug 就是它：
   * React 的 `useSyncExternalStore` 在重挂载/严格模式下会 **退订再订阅**，
   * 而 `setKeyHint()` 恰好落在"已退订、还没重新订阅"的窗口里时，通知发给了一个
   * 已经失效的回调 ⇒ **DOM 停在上一帧**（草稿清空、幽灵不在，提示行却还挂着）。
   * 单槽位 + 单回调这个结构本身就容不下这种时序，所以改成集合并逐个调用。
   */
  const keyHintSubs = new Set<() => void>();
  /** 两段提示是否等价（逐项比 action + keycap，不做字符串拼接比对）。 */
  const sameHintSegments = (
    a: readonly { action: string; keycap: string }[],
    b: readonly { action: string; keycap: string }[],
  ): boolean => a.length === b.length && a.every((seg, i) => seg.action === b[i]!.action && seg.keycap === b[i]!.keycap);
  /** 设置当前提示并通知所有订阅者（值未变则什么都不做，避免无谓渲染）。 */
  const setKeyHint = (next: KeyHintInput | null): void => {
    // 比较的是**整张键位表投影出的段序列**（`keyspec.ts` 的 `hintSegments`），不是散字段：
    // 表是提示行的唯一输入，所以「要不要通知」的判据必须与它同形。旧写法逐字段列举
    // （acceptKey/regenKey/wordAccept/regenEnabled），新增一个动作就得记得在这里加一行——
    // 漏了的表现是「改了键位、提示行停在上一帧」，而编译与冒烟都不会红。
    const same = (keyHintValue === null && next === null)
      || (keyHintValue !== null && next !== null
        && keyHintValue.kind === next.kind && keyHintValue.lang === next.lang
        && sameHintSegments(keyHintValue.segments, next.segments));
    if (same) return;
    keyHintValue = next;
    // 复制一份再遍历：订阅者在回调里退订是正常行为，直接遍历 Set 会漏掉后面的。
    for (const fn of [...keyHintSubs]) {
      try { fn(); } catch { /* 单个订阅者抛错不能影响其它订阅者，也不能中断渲染路径 */ }
    }
  };
  const keyHintNow = (): KeyHintInput | null => keyHintValue;
  // ── #165：生成失败的**一次性静默指示** ──────────────────────────────────────
  //
  // 为什么与键位提示同槽位（`conversation.input.overlay`）：那条槽位是零高度的
  // 绝对定位锚点，子项**不占垂直空间、不抢布局、不可能压到正文**，正是社区评审
  // 原则 1 要的「静默」——不弹窗、不抢焦点、不需要用户点掉。
  //
  // 「一次性」是结构性的：失败摘要来自宿主**单次** `_push`，下一次成功推送带上
  // 建议、不再带 `error` 键 ⇒ 这里被清空。它不是通知中心，也没有任何定时器。
  let failureNote: SuggestionFailureNote | null = null;
  const failureSubs = new Set<() => void>();
  const notifyFailure = (): void => {
    for (const fn of [...failureSubs]) {
      try { fn(); } catch { /* 单个订阅者抛错不能影响其它订阅者，也不能中断渲染路径 */ }
    }
  };
  /**
   * 记一次失败（理由已由 {@link auxFailureReason} 归一）。
   *
   * 值未变时**不通知**：宿主的 `_push` 是省略式拼装，同一失败可能连续出现
   * （例如某一回合的后续推送仍携带同一个 error），重复通知只是让 React 白跑。
   */
  const noteSuggestionFailure = (reason: string): void => {
    if (failureNote?.reason === reason) return;
    failureNote = { reason };
    notifyFailure();
  };
  /** 问题解除（成功推送到了）⇒ 收回指示。没有指示时什么都不做。 */
  const clearSuggestionFailure = (): void => {
    if (failureNote === null) return;
    failureNote = null;
    notifyFailure();
  };
  const failureNow = (): SuggestionFailureNote | null => failureNote;
  const subscribeFailure = (fn: () => void): (() => void) => {
    failureSubs.add(fn);
    return () => { failureSubs.delete(fn); };
  };
  /**
   * 当前界面语言（提示行文案用）。
   *
   * 写成 thunk 而不是取值快照：`locale` 的 const 声明在 render 之后（同文件既有
   * 注释解释了为什么必须那样排），而 render 只在调用期求值，thunk 天然避开 TDZ；
   * 顺带拿到「语言切换后下一次显示就是新语言」的行为。
   */
  const activeLang = (): GhostLang =>
    resolveGhostLang((ctx.get('locale') as LocaleFaceLike | undefined)?.getSnapshot().active);
  let lastSessionId: string | undefined;

  // ── localStorage 持久化：冷启动立即恢复历史/热度/建议，避免等待 host RPC ──
  const CACHE_KEY = 'dsh-suggest-ghost:cache';
  type CachedData = {
    hot?: readonly { text: string; count: number }[] | null;
    history?: readonly string[];
    historySessionId?: string | null;
    suggestion?: typeof settings.suggestion;
    /** 帧提示（#38）。旧缓存没有这一项 → 读回时按 {@link LEGACY_FRAME_HINT} 兜底。 */
    suggestionFrame?: FrameHint;
    suggestionSessionId?: string | null;
  };
  const loadFromCache = (): CachedData => {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (raw === null) return {};
      return JSON.parse(raw) as CachedData;
    } catch { return {}; }
  };
  const saveToCache = (data: CachedData): void => {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(data)); } catch { /* quota exceeded */ }
  };
  // 启动时立即从缓存恢复，让插件在 host RPC 完成前就有数据可用。
  const cached = loadFromCache();
  let bound: {
    session: ObservableSnapshot<unknown>;
    input: InputFaceLike;
    projectionFace: ObservableSnapshot<unknown>;
  } | null = null;
  /**
   * 当前显示的幽灵。`base` 是**算出这份 content 时**所用的草稿快照
   * （draft 文本 + 宿主 draftRev），两条采纳路径都以它为 CAS 基线：写入前
   * 重读快照，与 base 不一致就说明用户在此期间又打了字，本次采纳放弃（#4）。
   */
  let shown: { key: string; content: GhostContent; base: DraftSnapshot } | null = null;
  /** IME 组词进行中（compositionstart~end 之间）：组合预览文本与幽灵后缀
   * 会叠在同一位置，必须抑制幽灵显示（Cursor/VSCode 同款处理）。 */
  /** 上一次「续写不显示」的理由，用于把每帧都要跑的判定压成状态变化时一行。 */
  let lastCompletionSkip = '';
  /**
   * 帧台账（#38）：按 `(会话, turn)` 记下已见过的最大帧号，比它小的载荷整条丢弃。
   * 只在 `applySettings` 解析 `_push` 时读写，页面级、不持久化（重开页面由宿主
   * 对账推送重建，同帧重发本来就必须放行）。
   */
  let frameLedger: FrameLedger = emptyFrameLedger();
  /**
   * #39：各处「判据在跑」的留痕闸口——**按理由变化才打**。
   *
   * 每帧都跑判定是这些分支的共同点（`scheduleInlineTrigger` 由 render 首行调用、
   * 采纳闸在每次按键上评估），逐次记录就又造出 #21 那 1127 行。键名即分支名，
   * 值是该分支上一次打印过的理由（null = 闸门已重新打开）。
   */
  const traceGates: Record<string, string | null> = {
    'inline-arm-cancel': null,
    // #214 R2：到期复核把这一发扣下了（页面不可见 / 输入框不是当前活动的那个）。
    'inline-fire-blocked': null,
    'tab-abandon': null,
    'word-abandon': null,
    'accept-gate-tab': null,
    'accept-gate-word': null,
    'stale-frame': null,
    'form-hold': null,
    // #129：LLM 形态的进入判据把这一支拦掉了（草稿里有用户已输入的字符）。
    // 常态槽（`ROUTINE_TRACE_SLOTS`，debug 级）：它每帧都可能成立，不是故障。
    'llm-form-guard': null,
    // #127：换一条的两条客户端留痕。`regen-skipped` 是常态（在历史补全/续写上按 regen 键
    // 不会有任何动作，而那是设计如此），`regen-requested` 只是发出确认。
    // 两者都进常态槽（debug 级）：它们每帧都可能成立，不是故障（#97 那条反向教训：
    // 只有真正的失败才该走 warn）。
    'regen-skipped': null,
    'regen-requested': null,
    'deferred-repaint': null,
    'push-cell': null,
    // #165：宿主推来的生成失败摘要（`_push.error`）**首次出现 / 理由变化**时打一行。
    // 进故障槽（warn，默认可见）：它正是过去「整类静默全灭」时唯一该有的线索。
    // 同一理由连打由 `traceOnce` 的理由闸挡住，所以一次风暴不刷屏。
    'suggestion-failed': null,
  };
  /**
   * 槽级冷却状态（与 `traceGates` 正交：理由闸管「同理由连打」，冷却闸管「换理由连打」）。
   * 2026-10-22 现场：`push-cell` 的 hot-cell-only ↔ suggestion-cell-changed 交替把理由闸
   * 每次都被骗过，控制台又成组刷。判据本体是 `stepSlotEmit`（纯函数，trace-gate 冒烟驱动）。
   */
  const traceSlotGates: Record<string, SlotEmitGate> = {};
  /**
   * **常态证据槽**：这些行是「判据在跑、优化在场」的工作量证据（push-cell 的
   * parses/cellSkips、inline 计时器的取消理由、延迟重绘），**不是故障**。
   * 2026-10-22 二次校准：冷却闸（5s/行）钉住后它们仍在正常使用的页签里按事件节奏
   * 持续出现——对「控制台该是安静的」这个预期仍然太吵 ⇒ 出口走 `console.debug`
   * （Chrome 默认级别**不含** Verbose ⇒ 默认隐藏；devtools 勾上 Verbose 即可见，
   * 诊断能力不删只改门），冷却闸照旧（Verbose 档下也不至于刷屏）。#39 的「摘空输出」
   * 教训针对的是**故障路径不可见**，常态证据不在其列。
   *
   * 本段原先写的是「降级到 `console.log`（默认级别含 Info ⇒ 仍可见）」，而下面
   * `traceOnce` 一直走的是 `console.debug`——2026-12-03 为核 #214 续单 B1 逐行比对
   * 时按**代码**订正了说明，出口行为一个字没动（改常态槽的可见性不在本单范围内，
   * 那是 #21「每帧刷屏」那条教训管的）。
   */
  const ROUTINE_TRACE_SLOTS: ReadonlySet<string> = new Set([
    'push-cell',
    'inline-arm-cancel',
    // #214 R2：现场闸扣下一发是**常态心跳**（用户每切一次标签页就成立一次），不是故障
    // ⇒ debug（默认隐藏，Verbose 可见）。不许挪去 warn：那会让「切回来发现没续写」这种
    // 正常结果刷成一片假告警。反过来也摘不得——摘空后这条闸在观测上等于不存在。
    'inline-fire-blocked',
    'deferred-repaint',
    // #127：换一条的两条（同上，常态证据走 debug）。
    'llm-form-guard',
    'regen-skipped',
    'regen-requested',
    // #129：「非空草稿 ⇒ llm 形态不可达」在用户打字的整段时间里**每帧都成立**，
    // 属常态证据（判据把形态拦掉了），不是故障。留痕只在理由变化时打一行，
    // 通道走 debug（默认隐藏，Verbose 可见）——与 `tab-abandon` 那类失败告警相反。
    'llm-form-guard',
  ]);
  /**
   * **B1 实测结论（2026-12-03，Gitea #214 续单）**：`tab-abandon`、`word-abandon`、
   * `suggestion-failed` **都不在上面这个集合里** ⇒ 三者都走 `console.warn` ⇒ 在 Chrome
   * 默认级别（含 Warnings、不含 Verbose）下**本来就看得见**。所以屏幕上那句指路
   * 不存在"提级才能查"的问题，缺的是**说清是哪条通道**：客户端留痕只有 `console.*`
   * 一条 sink（全量 `src/client/**` 没有 fetch / postMessage / logger 出口），
   * 永远进不了宿主日志，而宿主日志里确有同前缀的 `[dsh-suggest-ghost][ops-trace]` 行
   * ——去那儿翻的人只会找错地方。文案据此改成「浏览器控制台」（见
   * `failure-note.tsx` 的 `FAILURE_NOTE_TEXT`）。
   *
   * 别把这三条挪进常态集合：它们是"用户按了键却什么都没发生"唯一的取证面。
   * 提到 warn 也不等于刷屏——理由闸（同理由连打只打第一行）+ 冷却闸（换理由
   * 每槽 5s 一行）都在 `traceOnce` 里，这两件事由 `scripts/abandon-visibility-smoke.ts`
   * 直接执行产物字节断言（含"挪进常态集合 ⇒ 闸红"的注入自证）。
   */
  /**
   * 打一行留痕（同一理由连续到达只打第一行；**不同理由也每 slot 每 5s 至多一行**，
   * 冷却期内最新一份攒成 pending、冷却结束后放行——新理由不丢，只迟到）。
   * 通道按槽分：故障槽 warn（默认可见），常态证据槽 debug（默认隐藏，见
   * {@link ROUTINE_TRACE_SLOTS}）。
   *
   * 隐私口径与 `completion not shown` 那行一致（index.ts 里既有的写法）：
   * **只打字符数与原因，不打正文**，故调用方传进来的 `fields` 不得含草稿/建议文本。
   */
  const traceOnce = (slot: string, reason: string, fields: string): void => {
    const step = stepReasonGate(traceGates[slot] ?? null, reason);
    traceGates[slot] = step.last;
    const out = stepSlotEmit(traceSlotGates[slot] ?? initialSlotEmitGate(), Date.now(), step.print, reason, fields);
    traceSlotGates[slot] = out.gate;
    if (out.emit === null) return;
    const line = `${OPS_TRACE_PREFIX} ${slot}: reason=${out.emit.reason}${out.emit.fields === '' ? '' : ` ${out.emit.fields}`}`;
    if (ROUTINE_TRACE_SLOTS.has(slot)) console.debug(line);
    else console.warn(line);
  };
  /** 判据通过 / 状态解除时重新开门（静默；攒着的 pending 一并作废——问题已解除就不该再迟到地打它）。 */
  const traceClear = (slot: string, reason: string | null): void => {
    traceGates[slot] = stepReasonGate(traceGates[slot] ?? null, reason).last;
    traceSlotGates[slot] = initialSlotEmitGate();
  };
  let composing = false;

  /** live 设置值（来自 suggest-ghost 命名空间；缺失时用默认）。 */
  let settings: {
    historyEnabled: boolean;
    historyCrossSession: boolean;
    historyMaxEntries: number;
    historyMinChars: number;
    /** 停顿续写开关。 */
    inlineEnabled: boolean;
    /** 流式投递开关（#108，默认关）：开=在回合结束边沿上开一条短流收增量帧。 */
    streamingDelivery: boolean;
    /** 停顿多久后触发续写（毫秒）。 */
    inlineDelayMs: number;
    /** 草稿至少输入多少字符才触发续写。 */
    inlineMinChars: number;
    /** 幽灵显示时允许逐词采纳（开关；键面见 `wordAcceptKey`）。 */
    wordAccept: boolean;
    /** 逐词采纳的键 spec（默认 `Right`）。 */
    wordAcceptKey: string;
    /** 历史补全 / 停顿续写的采纳键 spec（默认 `Tab`）。 */
    localAcceptKey: string;
    /** 关闭幽灵的键 spec；空串 = 不接管（唯一允许空的一项）。 */
    dismissKey: string;
    /**
     * 「别再给我补这句」的快捷键（本单，默认 `Alt+X`；空串 = 不接管）。
     *
     * 与 `dismissKey` 同一判据（空串合法、`STR(true)`），理由也一致：
     * 不接管是一个用户能明确表达的意愿，不能当成「缺失回落默认」。
     */
    forgetKey: string;
    /** 键位提示开关（#157）。 */
    showKeyHint: boolean;
    showFailureNote: boolean;
    /** #127：换一条的开关与快捷键（宿主侧 `.volatile()` ⇒ 卡片可改、即时生效）。 */
    regenEnabled: boolean;
    regenKey: string;
    /** #127：宿主在途读到的「换一条」状态（只在 true 时被宿主写进载荷）。 */
    regenPending: boolean;
    /** 续写在途（生成中指示的判据；只在 true 时被宿主写进载荷）。 */
    completionPending: boolean;
    completionSkipSeq: number;
    /** 生成中的光标呼吸（C1）。 */
    caretGlowEnabled: boolean;
    /** 生成中的输入框呼吸光（V4）。 */
    boxGlowEnabled: boolean;
    /** host 实时推送：最新 LLM 建议（rev 递增识别新值）。 */
    suggestion: {
      turn: number;
      baseSeq: number;
      text: string;
      truncated: boolean;
      acceptKey: string;
    } | null;
    /**
     * `suggestion` 的归一化帧提示（#38）。**不**挂在 suggestion 对象上，因为
     * 冷启动缓存里那份旧 suggestion 没有这两个字段，混在一个对象里会让「缺省」与
     * 「显式 false」难以区分。缺省 = {@link LEGACY_FRAME_HINT}。
     */
    suggestionFrame: FrameHint;
    /** host 实时推送：停顿续写结果（draft=生成时的草稿，文本不符则不显示）。 */
    completion: { draft: string; text: string } | null;
    /** `completion` 的归一化帧提示（本期宿主不出帧号，只可能带 `final`）。 */
    completionFrame: FrameHint;
    /** completion 所属会话；与当前会话不符时不显示。 */
    completionSessionId: string | null;
    /** host 实时推送：跨会话热度快照。 */
    hot: readonly { text: string; count: number }[] | null;
    /**
     * host 实时推送：忽略表（归一化键 + 原文）。
     *
     * 与 `hot` 同一个格（`_hot`）同一条缺省语义：**读不到就保留现值**，绝不落到「清空」。
     * 客户端只用它的 `norm` 做候选过滤（`historySuggestion` 的 `ignored`），
     * `text` 供设置卡片展示「已忽略」列表。
     */
    ignored: readonly { norm: string; text: string }[];
    /** host 实时推送：当前会话的最近用户输入文本（时间序，历史补全文本源）。 */
    history: readonly string[];
    /** history 所属会话；与当前会话不符时不做会话内补全（退化为纯热度候选）。 */
    historySessionId: string | null;
    /** 建议所属会话；与当前会话不符时隐藏 LLM 建议。 */
    suggestionSessionId: string | null;
    /**
     * 当前会话的工作目录（#227 续，给设置卡片的「加入当前项目」按钮用）。
     *
     * `null` = 该会话没有 cwd（隐掉按钮）；`undefined` = 这一格没说话（保留现值）。
     * 两个形态必须分开：合成一个会让「宿主换了会话、新会话没 cwd」与「这次推送只谈了
     * 热度」同形，前者该隐按钮、后者不该动它。
     */
    sessionCwd: string | null | undefined;
  } = {
    historyEnabled: true,
    historyCrossSession: false,
    historyMaxEntries: 50,
    historyMinChars: 2,
    inlineEnabled: true,
    streamingDelivery: false,
    inlineDelayMs: 100,
    inlineMinChars: 4,
    wordAccept: true,
    // 键位三兄弟的初值：与 `src/index.ts` 的 `.default()`、`generate.ts` 的两处
    // `readVolatile` 逐字同值（集合比对钉在 `scripts/keybinding-registration-smoke.ts`）。
    // 这一处最特殊：它是**旧宿主**（没有这三个配置键 / describe 读不到）时的兜底，
    // 写错就等于在旧内核上凭空改变键位。
    wordAcceptKey: 'Right',
    localAcceptKey: 'Tab',
    dismissKey: 'Escape',
    // 忽略键（本单）。与上面三键同款：初值与 `accept-key.ts` 的 `DEFAULT_FORGET_KEY`
    // 逐字同值（集合比对钉在 `scripts/keybinding-registration-smoke.ts` 的 ⑥）。
    forgetKey: 'Alt+X',
    // #157：幽灵显示时浮一行键位提示（默认开）。
    showKeyHint: false,
    showFailureNote: false,
    regenEnabled: true,
    regenKey: 'Alt+G',
    regenPending: false,
    completionPending: false,
    completionSkipSeq: 0,
    // 缺省与宿主 schema 逐字同值（2026-11-09 起两项都默认关，实验性）：旧宿主、
    // 载荷缺失、冷启动三种情况下客户端都按这套走，与宿主侧行为一致。
    caretGlowEnabled: false,
    boxGlowEnabled: false,
    suggestion: cached.suggestion ?? null,
    // 缓存里的建议可能来自上一进程；帧提示一起持久化，避免把 provisional 帧的
    // 建议冷启动后当成终帧采纳（读不到时按旧载荷兜底）。
    suggestionFrame: cached.suggestionFrame ?? LEGACY_FRAME_HINT,
    completion: null,
    completionFrame: LEGACY_FRAME_HINT,
    completionSessionId: null,
    hot: cached.hot ?? null,
    // 忽略表不冷启动缓存：它是用户数据、下一次 pull 就带回来；先按空表起步不会
    // 造成任何错误行为（空表 = 不过滤，与「没忽略过」同形），而缓存它要新增一份
    // 冷启动载荷字段，属于另一件事。
    ignored: [],
    // 初值 undefined = 「还没听说过」；卡片据此在第一次推送前不画按钮。
    sessionCwd: undefined,
    history: cached.history ?? [],
    historySessionId: cached.historySessionId ?? null,
    suggestionSessionId: cached.suggestionSessionId ?? null,
  };
  type PushedSuggestion = NonNullable<typeof settings.suggestion>;
  let retainedOwnSuggestion: RetainedOwnSuggestion<PushedSuggestion, FrameHint> | null = null;

  /**
   * 设置版本号：每次 applySettings 实际替换 settings 时递增。
   * 用于 ghostContent 缓存失效——避免把"草稿未变但 settings 已换"误判为命中。
   */
  /** #127：宿主文档 revision 的只读镜像（`regen` 载荷的 `basisRev` 只用于归因）。 */
  let documentRevisionSeen = -1;

  let settingsEpoch = 0;

  /**
   * 这条幽灵**此刻的键位表** —— 采纳 / 逐词 / 换一条 / 关闭四条判据的唯一出口。
   *
   * 存在的理由只是类型面：`acceptKey` 字段只长在 `llm` 那一支上，要把判别联合窄化成
   * `bindingTableFor` 的入参形状，判别动作本身得发生在有类型信息的地方。判据本体在
   * `accept-key.ts`，**只此一处**：提示行文案、`onKeyDown` 的仲裁、设置页的生效键位摘要
   * 三条路径都读它，所以「屏幕上写的键 == 真按得动的键」是结构性的，不靠两份实现对齐。
   */
  const bindingTableOfContent = (content: GhostContent): BindingTable =>
    bindingTableFor({
      kind: content.kind,
      acceptKey: content.kind === 'llm' ? content.acceptKey : undefined,
      localAcceptKey: settings.localAcceptKey,
      wordAcceptKey: settings.wordAcceptKey,
      regenKey: settings.regenKey,
      dismissKey: settings.dismissKey,
      // 忽略键（本单）：与 dismissKey 同款，空串 = 不接管。
      forgetKey: settings.forgetKey,
      wordAccept: settings.wordAccept,
      regenEnabled: settings.regenEnabled,
    });

  /** hotCounts Map 缓存：按 hot 数组引用失效，避免每次按键重建 2000 条归一化。 */
  let hotCountsCache: { src: readonly { text: string; count: number }[] | null; map: Map<string, number> | undefined } | null = null;
  /** 忽略表 Set 缓存：按 `ignored` 数组引用失效（与 `hotCountsCache` 同款）。
   *  每按键一次就会重新算幽灵，而忽略表条目最多 2000 条；不缓存等于每次按键 2000 次
   *  归一化 —— 那是比前缀匹配本身还贵的一步，且完全是重复劳动。 */
  let ignoredCache: { src: readonly { norm: string; text: string }[]; set: Set<string> } | null = null;

  /** ghostContent 结果缓存：按 (draft, settingsEpoch, composing, running, currentId) 失效。 */
  let ghostContentCache: {
    draft: string;
    settingsEpoch: number;
    composing: boolean;
    running: boolean;
    currentId: string | undefined;
    result: GhostContent | null;
    key: string | null;
  } | null = null;

  /** 解析当前会话绑定（会话切换时重建）。 */
  const resolve = (currentId: string | undefined): void => {
    const id = currentId;
    if (id === undefined) {
      bound = null;
      lastSessionId = undefined;
      return;
    }
    if (id === lastSessionId && bound !== null) return;
    const actx = sessions.scope(id);
    if (actx === undefined) return; // 会话未就绪：不推进 lastSessionId，下次列表事件重试
    const session = sessions.sessionOf(actx);
    if (session === undefined) return;
    const conversation = actx.get('conversation');
    if (conversation === undefined) return;
    const input = conversation.input.for(actx);
    if (input === undefined) return;
    lastSessionId = id;
    if (retainedOwnSuggestion !== null && retainedOwnSuggestion.sessionId !== id) retainedOwnSuggestion = null;
    bound = {
      session: session as unknown as ObservableSnapshot<unknown>,
      input: input as unknown as InputFaceLike,
      projectionFace: session.projections.faceOf(PROJECTION_KEY),
    };
    // 换绑即刻重订阅：`unsubs` 归渲染 effect 所有，这里通过钩子回调，避免旧会话的
    // 三条 store 订阅在「由 render 触发的换绑」上长期滞留（详见 resubscribeBound）。
    resubscribeBound?.();
    // 绑定成功即拉取该会话的权威状态（历史环 + 建议）：这是「会话就绪」的
    // 唯一出口，冷启动、切会话、会话晚就绪三条路径在这里汇合成一次请求，
    // 不再依赖 effect 初始化的那一拍（那时会话常常尚未就绪，请求会落空）。
    pullHistory(id);
  };

  /**
   * 计算当前应显示的幽灵内容（null = 不显示）。结果按 (draft, settingsEpoch, composing, running, currentId) 缓存。
   *
   * 返回值里的 `base` 是**本次 content 所用**的草稿快照（与 `draft` 同源于
   * 一次 `getSnapshot()`），采纳写入拿它做 CAS 基线（#4）。`content === null`
   * 或输入机未绑定时为 null——那种形态下没有采纳可言。
   */
  const ghostContent = (currentId: string | undefined): {
    content: GhostContent | null;
    key: string | null;
    base: DraftSnapshot | null;
  } => {
    // 双模式禁用：直接返回，跳过快照读取（续写开启且有载荷时不能早退）
    const hasRetained = retainedOwnSuggestion !== null && retainedOwnSuggestion.sessionId === currentId;
    if (!settings.historyEnabled && settings.suggestion === null && !hasRetained
      && (!settings.inlineEnabled || settings.completion === null)) return { content: null, key: null, base: null };
    if (bound === null) return { content: null, key: null, base: null };
    if (composing) return { content: null, key: null, base: null }; // IME 组词中：组合预览与幽灵后缀重叠，抑制显示
    // 0.1.2 会话快照只余 lifecycle 字段；本插件用到的仅剩 `running`。
    const snapshot = bound.session.getSnapshot() as { running: boolean };
    // 一次读取同时取 draft 与 draftRev：CAS 的两个量必须来自同一帧快照，
    // 分两次读会让「文本」与「版本」错配。
    const base = readDraftSnapshot(bound.input.state.getSnapshot());
    const draft = base.draft;

    // 缓存命中：所有输入维度未变 → 直接返回上次结果，跳过全部归一化与打分。
    // 命中的前提是 draft 逐字相同，故缓存结果与新鲜 base 仍指同一份草稿。
    if (ghostContentCache !== null
      && ghostContentCache.draft === draft
      && ghostContentCache.settingsEpoch === settingsEpoch
      && ghostContentCache.composing === composing
      && ghostContentCache.running === snapshot.running
      && ghostContentCache.currentId === currentId) {
      return { content: ghostContentCache.result, key: ghostContentCache.key, base };
    }

    const result = computeGhostContent(draft, snapshot, currentId);

    // 计算 content key 并与结果一起缓存，避免 render() 重复拼接字符串。
    let key: string | null = null;
    if (result !== null) {
      key = result.kind === 'llm'
        // #127：在途位进 key ⇒ 重新武装/在途开始这两个边沿都会触发重绘（#21 的判据
        // 「观察值没变就不重画」不受影响：不在途时后缀恒为空 ⇒ 与改动前逐字相同）。
        ? `llm:${result.pending ? 'pending:' : ''}${result.text}`
        : `${result.kind}:${result.prefix}|${result.suffix}`;
    }

    // 写入缓存（composing 已在函数入口早退，此处必为 false）。
    ghostContentCache = { draft, settingsEpoch, composing: false, running: snapshot.running, currentId, result, key };
    return { content: result, key, base };
  };

  /** ghostContent 的实际计算（无缓存层）。 */
  const computeGhostContent = (
    draft: string,
    snapshot: { running: boolean },
    currentId: string | undefined,
  ): GhostContent | null => {
    // 模式 1：草稿非空 → 停顿续写优先（host 推送的 LLM 续写，须与当时草稿
    // 逐字相符且属于当前会话），其次历史前缀补全（即时、无网络）。
    // 「非空草稿」三支共用一份判据（`hasUserDraft`，#129）：过去各写各的裸 trim 比较，
    // 同一份草稿在两支里得到相反结论就是这么活下来的。
    if (hasUserDraft(draft) && settings.inlineEnabled) {
      const completion = settings.completion;
      // 「宿主推了续写但本帧不显示」是 #15 验收的关键分叉：载荷没到（通道问题）、
      // 到了但归属别的会话、还是到了且属于本会话却与当前草稿不逐字相符（用户在
      // 生成期间又打了字）。三者过去在观测上完全同形 —— `6dfcd78` 删掉了那条
      // `completion not shown` 日志，只留下一个空 if 块（删输出没删判定）。
      // 本函数每帧都跑（实测一次输入会话列表就刷上百次），所以只在**理由变化时**
      // 打一行，避免又造出一个 #21。
      // 判定与显示共用同一次对齐结果 —— 早先这里把判据写了两遍（skipReason 一套、
      // 显示条件一套），改动时极易只改一处（本仓库在别处踩过"两份真相互不约束"）。
      const aligned = completion === null || completion === undefined
        || settings.completionSessionId === null
        || settings.completionSessionId !== currentId
        ? null
        : alignCompletion(draft, completion.draft, completion.text);
      const skipReason = completion === null || completion === undefined
        ? 'none'
        : settings.completionSessionId !== currentId
          ? 'other-session'
          : aligned !== null && !aligned.ok
            ? aligned.reason
            : null;
      if (skipReason !== null) {
        if (skipReason !== lastCompletionSkip) {
          lastCompletionSkip = skipReason;
          // 只按**理由变化**打（本函数每帧都跑，一次输入能刷上百次；不这么做就是重造 #21）。
          // 通道（2026-10-22 三次校准）：整行走 `console.debug`（默认隐藏，Verbose 全量
          // 可见）。上一版按「草稿够不够长」分 warn/log 被实测驳回：`draftChars=521
          // reason=none` 也刷屏——「载荷还没到」在生成耗时 1.1~17s 的现实里是**瞬态**，
          // 单条事件分不出「还没到」与「永不到」，把它标成故障级别就是噪声源。#39 的
          // 验收要的是**这行存在**（排查"停顿后没东西"时把"没到 / 别的会话 / 对不齐 /
          // 空文本"分开），不是它默认可见；理由变化闸照旧。
          // 只打字符数，不打草稿正文（与宿主侧同款隐私约束）。
          // 通道回到 warn（2026-10-23：上一轮整体降 debug 是降过头了）。判据：这条正是
          // 「幽灵为什么不出」的**第一诊断行**，且天然低频——只在理由**变化**时打一条
          // （`lastCompletionSkip` 闸），不是 push-cell 那种事件节奏刷屏。常态证据降
          // Verbose、诊断主行留 warn，两类的边界以「用户来报障时先看哪行」为准。
          // `draftIsOldPrefix`：当前草稿是否只是载荷草稿的**前缀**（用户把字往回删了）。
          // 现场 `reason=draft-mismatch draftChars=1 payloadDraftChars=15` 与「真正改坏了
          // 草稿」在旧输出里同形，人被引向「对齐判据太严」；这一位让两种情况一眼可分
          // （`=true` ⇒ 这一代作废，等下一轮；`=false` ⇒ 草稿被改坏，去查输入侧）。
          // 只放一个布尔量，不含正文（与宿主侧同款隐私约束）。
          const sink = console.warn;
          sink(
            `[dsh-suggest-ghost][ops-trace] completion not shown: reason=${skipReason}`
            + ` draftChars=${draft.length} payloadDraftChars=${completion?.draft?.length ?? -1}`
            + ` completionChars=${completion?.text?.length ?? -1}`
            + ` draftIsOldPrefix=${String(completion !== null && completion !== undefined
              && completion.draft.startsWith(draft))}`
            + ` payloadSessionMatches=${String(settings.completionSessionId === currentId)}`,
          );
        }
      } else {
        lastCompletionSkip = '';
      }
      if (aligned !== null && aligned.ok) {
        return { kind: 'inline', prefix: draft, suffix: aligned.suffix, full: aligned.full, frame: settings.completionFrame };
      }
      // #38 第 4 条：**同一次生成内形态不得翻转**。`alignCompletion` 的裁空一支
      // （载荷仍然拥有这份草稿，只是你已经把整段续写打完了，completion-align.ts:87）
      // 本身不是错误，但按本函数的分支顺序会让这一帧继续往下落到历史补全——用户看到的
      // 是「灰色尾巴无声换成另一段不相干的文字」。判据见 completion-align.ts 末段 `decideInlineForm`：它靠
      // `alignCompletion` 的归属前缀关系（#33 的「边打边等」主路径因此不受影响），
      // 不靠草稿逐字相同。
      // 入参就是**上面那一次对齐结果**（`aligned`）：早先这里把 `alignedOk` 写死成 false 再
      // 重传理由，显示判定与形态判定实际上是两份拼起来的证据。现在整帧裁决只有一处
      // （`decideCompletionReuse`），它内部复用同一个 `decideInlineForm`。
      const form = decideCompletionReuse({
        inlineEnabled: settings.inlineEnabled,
        draft,
        payload: completion,
        payloadBelongsToCurrentSession: settings.completionSessionId !== null
          && settings.completionSessionId === currentId,
        aligned,
      });
      if (form.holdHistory) {
        traceOnce('form-hold', 'inline-consumed',
          ` draftChars=${draft.length} payloadDraftChars=${completion?.draft?.length ?? -1}`
          + ` completionChars=${completion?.text?.length ?? -1} wouldBe=history`
          + ` ${frameHintFields(settings.completionFrame)}`);
        // 宁可不显示，也不在这一帧换成 history：下一次宿主出新载荷、或用户把草稿改成
        // 「不再拥有」（删字/改中间），历史补全自然回来。
        return null;
      }
      traceClear('form-hold', null);
    }
    // 模式 1：草稿非空 → 历史前缀补全（打分制：新近度为主、频次/热度为辅）。
    if (settings.historyEnabled && hasUserDraft(draft)) {
      // 能落到这里说明「续写这一路」没有把形态扣住（见上面的 form.hold），闸门重新打开。
      traceClear('form-hold', null);
      // 草稿是斜杠命令整行时（如 `/later +3m 我重新部署了…`），用命令名之后
      // 的「内容」部分去匹配历史。`/later` `recordInput:false`，历史里只有
      // 到点注入的内容部分；保留时间参数只会让所有候选 startsWith 失败。
      // 非命令整行（普通用户消息）时 stripCommandPrefix 原样返回 draft。
      const contentDraft = stripCommandPrefix(draft);
      if (contentDraft.trim() === '') return null;
      // 数据源：host 经 `_push` 推送的当前会话历史环（0.1.2 会话快照已不对
      // 插件暴露对话 nodes）。会话不符时退化为纯热度候选（跨会话模式仍有
      // 完整体验）。
      const history = settings.historySessionId !== null && settings.historySessionId === currentId
        ? settings.history
        : [];
      // C：全局热度频次始终参与打分（host 无条件推送）；「跨会话搜索」开关
      // 只决定是否把其他会话的高频文本并入候选列表。
      const hot = settings.hot;
      // hotCounts Map 缓存：按 hot 数组引用失效，避免每次按键重建 2000 条归一化。
      if (hotCountsCache === null || hotCountsCache.src !== hot) {
        const map = hot !== null && hot.length > 0
          ? new Map(hot.map(h => [normalizeForMatch(h.text), h.count] as const))
          : undefined;
        hotCountsCache = { src: hot, map };
      }
      const hotCounts = hotCountsCache.map;
      // 忽略表（本单）：直接以宿主推来的归一化键为准 —— 客户端**不再算一次归一化**，
      // 否则「宿主记的键」与「客户端算的键」就成了两份实现（两把尺子必然分叉）。
      const ignored = settings.ignored;
      if (ignoredCache === null || ignoredCache.src !== ignored) {
        ignoredCache = { src: ignored, set: new Set(ignored.map(e => e.norm)) };
      }
      const ignoredSet = ignoredCache.set;
      const full = historySuggestion(history, contentDraft, {
        minChars: settings.historyMinChars,
        maxEntries: settings.historyMaxEntries,
        hotCounts,
        ignored: ignoredSet,
        extraCandidates: settings.historyCrossSession ? hot ?? undefined : undefined,
      });
      if (full === undefined) return null; // 无候选（前缀超限/低于阈值等），本帧不显示
      // 渲染按「原始草稿 + 候选」公共前缀对齐（宽度/空白差异时仍正确）；
      // 对斜杠命令场景，prefix=draft 让幽灵对齐到已输入字符（含命令前缀），
      // suffix 从 contentDraft 与 full 的归一化匹配段截尾——见 historySuggestion。
      const common = commonPrefixLength(contentDraft, full);
      // 历史补全是**本地即时**算出的候选，不是一次「生成」，没有帧的概念：
      // 恒按终帧处理（采纳闸因此对这一形态逐字保持现状）。
      return { kind: 'history', prefix: draft, suffix: full.slice(common), full, frame: LEGACY_FRAME_HINT };
    }

    // 模式 2：草稿为空 → LLM 建议（host 实时推送）。过期判据（0.1.2 形态）：
    // agent 运行中隐藏；建议属于其他会话时隐藏（host 推送按会话标记；运行中
    // 的会话由 running 隐藏，回合结束的推送要么更新建议要么清空，无需再比
    // 对会话快照里已移除的 turnEnds）。
    //
    // #129：上面那句「草稿为空」从今往后是**判据**，不再只是注释。过去它靠隐式顺序
    // 成立——历史支在非空草稿上每条路都 `return`——于是把设置里的「启用历史补全」
    // 关掉（默认开，一次正常点击）这个前提就消失了：非空草稿直接掉进这一支。而
    // llm 形态的锚定文本是空串（`overlayShapeOf`：`anchorText: content.kind === 'llm'
    // ? '' : content.prefix`），灰字从第 0 列画出去、**压在用户正打的字上**；采纳又是
    // **整段覆盖**草稿（`accept-guard.ts` 的 `buildFullAccept` 对 llm 直接返回 `text`）
    // ⇒ 用户输入消失。CAS 救不了这一条：草稿在「算」与「写」之间没变时判据完全通过，
    // 这不是竞态，是形态可达性。
    // 判据与上面两支同源（`decideLlmForm` 内部就是 `hasUserDraft`），且**不看**
    // `historyEnabled`——可达性跟着别的功能的开关走正是缺陷本体。守卫加在本支头上，
    // 不做成「非空草稿一律不出 llm」的上层分叉：那会改变续支/历史支的相对顺序
    // （#38「同一次生成内形态不得翻转」）。冒烟：`scripts/llm-form-guard-smoke.ts`。
    const llmForm = decideLlmForm({ draft, historyEnabled: settings.historyEnabled });
    if (!llmForm.allow) {
      // 常态留痕（debug 级，见 ROUTINE_TRACE_SLOTS）：这一支在用户打字的整段时间里
      // 每帧都成立。只打字符数与开关状态，不打草稿正文（与宿主侧同款隐私约束）。
      traceOnce('llm-form-guard', llmForm.reason,
        ` draftChars=${draft.length} historyEnabled=${String(settings.historyEnabled)}`);
      return null;
    }
    traceClear('llm-form-guard', null);
    // 流式增量帧优先（#108，默认关）：帧比 `_push` 早到，这就是这条任务的全部意义。
    // **只用于视觉增长**：帧自带的 frame/final 原样交给采纳链，provisional 帧在
    // accept-guard 里本来就被拒（硬约束 3），所以这里不加任何额外闸门。
    // 终帧之后 `_push` 落地会把它清掉——权威态仍然来自 settings 面。
    const streamed = streamFrameFor(currentId);
    if (streamed !== null) {
      pushCellStats.llmGhostOffered += 1;
      return {
        kind: 'llm',
        text: streamed.text,
        acceptKey: settings.suggestion?.acceptKey ?? DEFAULT_ACCEPT_KEY,
        frame: { frame: streamed.frame, final: streamed.final },
        // 流式帧本身就是"正在增长"，与「换一条在途」是两件事：它有自己的帧号，
        // 所以这里恒为 false（在途位只由 `_push.regenPending` 驱动）。
        pending: false,
      };
    }
    // The host broadcasts one global `_push` cell, so another session can
    // replace it while this session already received its own suggestion.
    // Prefer a fresh own broadcast, otherwise keep drawing our retained own
    // payload (or hide if we have none). Retained frames/pending travel with
    // the cached payload so acceptance still checks the correct frame.
    const display = selectDisplayedSuggestion({
      currentId,
      globalSuggestion: settings.suggestion,
      globalOwner: settings.suggestionSessionId,
      globalFrame: settings.suggestionFrame,
      globalPending: settings.regenPending,
      retained: retainedOwnSuggestion,
    });
    const suggestion = display.suggestion;
    if (suggestion === null) {
      if (!snapshot.running && display.foreignOwned) pushCellStats.ownerHidden += 1;
      return null;
    }
    if (snapshot.running) return null;
    pushCellStats.llmGhostOffered += 1;
    // 帧提示随内容一起交给采纳链（#38）：provisional 帧可以显示，但不许采纳。
    return {
      kind: 'llm',
      text: suggestion.text,
      acceptKey: suggestion.acceptKey,
      frame: display.frame!,
      // #127：宿主在途 ⇒ 这条是旧的。**不在途时不带这个位**，让 key 与既有缓存逐字不变。
      pending: display.pending,
    };
  };

  /** 缓存的上一次输入框查询结果（React 可能重建节点；isConnected 校验兜底）。 */
  let cachedComposer: HTMLElement | null = null;
  /** 上次通过 isComposerElement 验证的输入框（composer 未变时跳过重复 DOM 属性检查）。 */
  let validatedComposer: HTMLElement | null = null;

  /**
   * 从 settings 提炼两个指示开关（缺省值来自纯模块，与宿主 schema 逐字同值）。
   *
   * 单独一个小函数而不是内联三目：两个开关的缺省**刻意不同**（C1 关、V4 开），
   * 散在调用处很容易被"顺手统一"成一个默认值。
   */
  const pendingStyleOf = (s: typeof settings): PendingStyleSettings => ({
    caretGlow: typeof s.caretGlowEnabled === 'boolean' ? s.caretGlowEnabled : DEFAULT_PENDING_STYLE.caretGlow,
    boxGlow: typeof s.boxGlowEnabled === 'boolean' ? s.boxGlowEnabled : DEFAULT_PENDING_STYLE.boxGlow,
  });

  /**
   * 本地在途状态（`null` = 不在途）。
   *
   * 这是指示的**主**判据：客户端在写出 `complete` 的那一刻自己点亮，收到续写或
   * 宿主宣告在途结束时自己熄灭。宿主推来的 `completionPending` 只作为佐证，不
   * 直接驱动灯 —— 实测它的时序会在终点前只亮 1~2 秒（见 `pending-clock.ts` 头）。
   */
  let localPending: PendingState = null;
  /** 最后一次见过的冷却挡下序号（0 = 从没收到过），见宿主侧 `completionSkipSeq`。 */
  let lastSkipSeq = 0;
  /** 为"最短可见时长"排的定时器（收口时清掉，避免空转）。 */
  let pendingFloorTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * 熄灭并重绘。
   *
   * `render()` 里会重新 tick 一次本地在途；这里把状态置空后直接调它，避免出现
   * "状态已变但界面还没变"的那一帧。
   */
  const settleLocalPending = (): void => {
    if (localPending === null) return;
    localPending = null;
    if (pendingFloorTimer !== null) {
      clearTimeout(pendingFloorTimer);
      pendingFloorTimer = null;
    }
    render();
  };

  /**
   * 点亮（写出 `complete` 的同时调用）。
   *
   * 同时排一个**兜底重绘**：本状态机的过期判据要求有人来 tick，而宿主侧的推送可能
   * 一次都不来（合并窗口全吞了），那时灯会一直亮到用户下一次打字才熄。这个定时器
   * 保证最迟 `PENDING_DEADLINE_MS` 后一定收口，与最短可见时长无关。
   */
  const lightLocalPending = (sessionId: string, draft: string): void => {
    localPending = startPending(sessionId, draft, Date.now());
    if (pendingFloorTimer !== null) {
      clearTimeout(pendingFloorTimer);
      pendingFloorTimer = null;
    }
    pendingFloorTimer = setTimeout(() => {
      pendingFloorTimer = null;
      // 走同一条 render：tick 会在里面判过期并就地收口。
      render();
    }, PENDING_DEADLINE_MS + 50);
    render();
  };

  /**
   * 本帧是否应当点亮指示。
   *
   * 顺序：本地在途优先；本地没有时才看宿主推来的在途位（滚动升级 / 冷启动时宿主
   * 可能已经有一份在途，而此时我们还没发过 `complete`）。
   */
  const pendingLitNow = (currentId: string | undefined, draft: string): boolean => {
    const tick = tickPending(localPending, {
      now: Date.now(),
      sessionId: currentId ?? null,
      draft,
      minVisibleMs: PENDING_MIN_VISIBLE_MS,
      deadlineMs: PENDING_DEADLINE_MS,
    });
    if (localPending !== null && !tick.lit) {
      // tick 判定的收口（过期 / 换会话 / 草稿不相干）在这里就地兑现：
      // 不等下一个事件，否则会拖到下一次打字才熄。
      localPending = null;
    }
    if (localPending !== null) return true;
    // 兜底：宿主说在途（且属于当前会话）。宿主给的是"它那边真有请求在跑"，
    // 比"我们自己发过但可能早已失败"更可信。
    return settings.completionPending === true;
  };

  /** 渲染幽灵 overlay。 */
  const render = (): void => {
    const currentId = currentSessionIdOf(sessions.list.getSnapshot());
    resolve(currentId);
    // ── 先把这个插件绑定到 composer，再写指示状态（#152）─────────────────────
    // 指示状态（`data-caret-glow` / `data-box-glow`）写在 overlay 自己的节点上，而
    // 该节点只有在知道 composer 之后才有挂载点（`.grow`）。旧顺序是「先写属性、
    // 后面才 attach」，冷启动那一帧节点还游离在内存里 ⇒ 属性写在没人能查到的节点上。
    // 这里只做**绑定 + 挂载**，不碰 display / data-shown，所以不会提前让位 placeholder
    // （让位规则要求 `data-shown="1"` 且非 `display:none`，两者都由显示路径独占）。
    //
    // 复用已绑定的输入框；仅当缓存失效（React 重建/首次）时才查询 DOM。
    // 双代选择器：textarea（≤0.1.1）或 contenteditable（0.1.2 Lexical）。
    const attachedNow = overlay.currentTextarea;
    const composerNow = attachedNow !== null && attachedNow.isConnected
      ? attachedNow
      : cachedComposer !== null && cachedComposer.isConnected
        ? cachedComposer
        : document.querySelector<HTMLElement>(COMPOSER_SELECTOR);
    if (composerNow !== null) {
      // 非编辑器形态不挂载：宿主在无工作区时会把 composer 换成「选择一个工作区开始」
      // 这类触发器按钮，那种形态上不该出现任何插件节点（理由见下方长注释）。
      if (composerNow === validatedComposer || isComposerElement(composerNow)) {
        validatedComposer = composerNow;
        cachedComposer = composerNow;
        // attach() 幂等：绑定 + 挂载（含"节点被摘走后重新 append"的自愈）。
        overlay.attach(composerNow);
        overlay.ensureMounted();
      }
    }
    // 生成中指示：**在一切早退之前**同步（这一帧可能根本没有幽灵内容——恰恰是在途
    // 期间没有幽灵，它才必须在这里）。
    //
    // 这里不新增任何 render 触发源：用的是已有的 settings（在途位 + 两个开关）与
    // 已有的 render 调用点。反过来也成立——`syncPendingStyle` 只写属性与一张样式表，
    // 不调 render、不碰幽灵缓存，所以不会像 #21 那样造出「写→推→render→再写」的回环。
    // 判据：本地在途优先，宿主在途兜底（见 `pendingLitNow`）。draft 取自本帧快照，
    // 与幽灵用同一份 —— 这样"灯说在等"和"幽灵按哪份草稿渲染"不会各说各话。
    overlay.syncPendingStyle(
      pendingStyleOf(settings),
      pendingLitNow(currentId, bound === null ? '' : readDraftSnapshot(bound.input.state.getSnapshot()).draft),
    );
    // A new turn invalidates the cached suggestion before its replacement
    // arrives. Clear it when running is observed; a failed/empty generation
    // then cannot resurrect the previous turn's text.
    if (
      currentId !== undefined
      && bound !== null
      && (bound.session.getSnapshot() as { running: boolean }).running === true
      && retainedOwnSuggestion !== null
      && retainedOwnSuggestion.sessionId === currentId
    ) retainedOwnSuggestion = null;
    // 幽灵内容先于续写调度计算：调度策略需要「当前幽灵形态」作为入参（`inline`
    // 意味着这份草稿的续写已经显示在屏幕上，不必再问一次）。ghostContent() 是
    // 纯读取 + 结果缓存，挪到前面没有副作用，也让下面的分支复用同一份结果。
    const { content, key, base } = ghostContent(currentId);
    // ── #157 修复：提示行必须**每帧先清**，不能只在"幽灵消失"那一条分支里清 ──
    //
    // 实测 bug（用户截图）：草稿为空、幽灵不在屏上，提示行却还挂着。
    // 根因是清空散落在各条早退分支里，而它们都带 `if (shown !== null)` 守卫 ——
    // 只要某帧 `shown` 恰好是 null（或已经被别的路径置空），那些 `return` 就
    // **直接跳过清空**，提示行留在 DOM 里再也没人管。
    //
    // 修法：把「本帧没有提示」当默认值，每帧无条件写一次；只有下面确认
    // 「幽灵真的画出来了」才重新设值。这样任何早退路径都不会漏清，且因为
    // `setKeyHint` 内部值相等就不通知，多写这一次**不产生额外渲染**。
    // 停顿续写调度：判据是「草稿/会话/形态/配置有没有变」，不是 render 次数
    // （debounce 语义见 scheduleInlineTrigger 与 inline-arm-policy.ts）。
    scheduleInlineTrigger(currentId, content === null ? null : content.kind);
    retryPendingPull();
    // base 与 content 同源：content 非 null 时 base 必非 null（同一帧快照读出）。
    // base 是采纳写入的 CAS 基线（#4），拿不到就不出幽灵。
    if (content === null || base === null) {
      if (shown !== null) {
        overlay.hide();
        shown = null;
      }
      // Gitea #212：这一支**必须**清提示行。过去只收幽灵、不清提示，于是「没有幽灵」
      // 与「提示行还挂着」同时成立——而失败指示与提示行都用 `top:0`，两行小字就叠成了
      // 一行（真 Chromium 截图实测；DOM 读数同样抓到：shown=0 时提示文本仍在）。
      setKeyHint(null);
      return;
    }
    // key 与 content 同步计算：content 非 null 时 key 必非 null。
    if (key === null) {
      setKeyHint(null); // 同上一条：没有可显示的键位说明，就不许留着一行旧的
      return;
    }
    // `attach()` detaches a replaced composer, which clears GhostOverlay.painted
    // but not the outer `shown` cache. Reusing that cache while detached leaves
    // the overlay display:none forever; only skip when it is still painted.
    if (canReusePaintedOverlay(shown?.key, key, overlay.isPainted)) return; // 无变化且仍已绘制
    // 输入框在帧首已经解析过（见 `composerNow`）；这里直接用同一份，不重复查询。
    if (composerNow === null) {
      setKeyHint(null); // 输入框都没挂上，提示行更不该独自留在屏幕上
      return; // 输入框尚未挂载，等待下次通知
    }
    // ── 非编辑器形态一律不出幽灵 ────────────────────────────────────────────
    // 宿主在无工作区/会话不可写时会把 composer 换成「选择一个工作区开始」这类
    // **触发器按钮**：源码里 `editor: workspaceTrigger ? null : editor`，编辑器
    // 根本不挂载，而 placeholder 文案（"选择一个工作区开始"）是该控件**唯一的
    // 可见文字**。COMPOSER_SELECTOR 只看 `[data-composer-input]` 属性、不看可编辑
    // 性，所以裸查询会在这种形态上照样命中；若此时出幽灵，我的让位规则就会把那句
    // 提示藏掉 → 输入框变成一块没有文字的空框，表现为「输入框消失了」。
    // 复用事件路径已有的 `isComposerElement` 判据（textarea 或 isContentEditable），
    // 两条路径对「什么算输入框」的定义必须一致，否则又会出现「事件侧不认、渲染侧
    // 却挂」的错配。
    // 帧首已经做过同一条判定并把结果记在 validatedComposer 上，这里只判"是否通过"。
    if (composerNow !== validatedComposer) {
      // 已经显示中的要收掉，并把指纹清空，否则回到可编辑形态时会被
      // 「key 未变化」早退挡住，幽灵再也不出现。
      if (shown !== null) {
        overlay.hide();
        shown = null;
      }
      setKeyHint(null); // 非编辑器形态：幽灵不画，提示行也不留（#212 同一条判据）
      return;
    }
    // ── #157 修复：走到这里说明**本帧确实有一条幽灵要画**，先把上一帧的提示清掉，
    // 再在下面按 `isPainted` 决定要不要重设。位置选在这里而不是帧首，是因为帧首
    // 之后还有四条早退（content/base 为空、key 为空、无变化、输入框缺失/形态不符），
    // 它们各自 `return` 时**根本不会走到显示逻辑** —— 提示行会留在 DOM 里没人管
    // （用户实测：草稿空、无幽灵，提示行还挂着）。
    //
    // 放在这四条早退**之后**、唯一的显示点之前，既保证"没有幽灵就没提示"，
    // 又不会像"帧首清空 + 后面重设"那样把自己刚设的值清掉（那一版实测提示行完全
    //
    // ⚠️ 但「放在早退之后」本身**不够**（Gitea #212）：早退自己也得清。上面四条
    // `return` 现在各带一次 `setKeyHint(null)`；而 `shown.key === key` 那条**不许清**——
    // 那一帧幽灵还挂在屏上，清了就是"帧首清空"那个老 bug 的另一种形态。
    // 判据：`scripts/key-hint-smoke.ts` 的「每条没有幽灵的早退都必须清」一组。不渲染）。
    setKeyHint(null);
    // 再挂一次（幂等）：本帧前半段可能已挂好，这里保证"显示"路径自身不依赖调用
    // 顺序——它是不自愈问题的最终兜底。attach() 内部短路已带 isConnected。
    overlay.attach(composerNow);
    overlay.show(content);
    // 提示行只在「幽灵真的在屏幕上」时出现（与 overlay 同一帧、同一份 content）：
    // 文案里的键名取自当前生效的设置，所以用户改键后下一次显示就是新键名。
    // 判据 `overlay.isPainted` 与 ghost 的绘制闸同源 —— 自检不合格时幽灵不画，
    // 提示行也不许单独留在那里说明一个不存在的建议。
    if (overlay.isPainted && settings.showKeyHint) {
      // Gitea #214：屏幕上**已经有东西可看了** ⇒ 解除失败摘要。
      // 两个理由：① 「为什么没建议」这个问题此刻已经被解答，继续挂着是噪声；
      // ② 失败指示与提示行都在同一个 `top:0` 盒子里（#212 那对叠字），解除之后不可能再撞。
      clearSuggestionFailure();
      setKeyHint({
        kind: content.kind,
        segments: hintSegments(bindingTableOfContent(content)),
        lang: activeLang(),
      });
    } else {
      setKeyHint(null);
    }
    shown = { key, content, base };
  };

  // 读取/订阅设置命名空间（可选服务；缺失时保持默认并继续幽灵逻辑）。
  // 注意：必须放在 render 等函数定义之后，否则同步调用 applySettings 会触发
  // const 函数声明前的 TDZ（原 rc.6 版靠 ctx.inject 的异步延迟规避，rc.7 下
  // 需要显式保证顺序）。

  // UI 语言服务（可选）：每次写 _ops 时捎带给 host，供语言检测做先验加成。
  const locale = ctx.get('locale') as LocaleFaceLike | undefined;

  /** `_ops` 载荷的单调序号源（页面级，刷新后从 1 重来，理由见 ops-envelope.ts）。 */
  const opsSeq = createSeqSource();

  /**
   * `_ops` 反向通道的写面（经 `remote.settings.mutate` 请求 host 推送历史环）。
   *
   * 0.1.7 里 `settingsScope.set` 已随 settings.yaml 体系退役；改写 volatile
   * 配置字段走 `remote.settings.mutate(ns, [{op:'set', path:['_ops'], value}])`。
   *
   * **返回 true 的含义是「有证据表明载荷落进了文档」，不是「RPC 调用没抛错」**（#16）。
   * 远程面把内核的冲突拒绝折成 `{ok:false, error}` 后照样兑现（见
   * `unwrapMutateResult`），所以兑现状态本身没有信息量；`settleWrite` 拿写后视图的
   * `revision` 推进 / `_ops` 值匹配当凭证。拿不到凭证、或远程明确拒绝时返回 false，
   * 并各打一条 console.warn 区分「被拒」与「没落盘」——调用方按未送达处理（pull 有
   * 退避重试兜着）。
   *
   * 每次写入自动捎带当前 UI 语言（`locale` 字段），host 据此做语言先验加成。
   */
  const writeOpsNow = (payload: string): Promise<boolean> => {
    const svc = remoteOf(ctx)?.settings;
    if (svc === undefined) return Promise.resolve(false);
    // 信封：注入进程内单调 seq，并在有值时捎带 locale。
    // 为什么必须有 seq：宿主按载荷全等给 `_ops` 去重，而「消费后清空 `_ops`」在
    // settings 事件回调里是结构性不可能的（内核 HMR 事务拒绝嵌套写），没有序号时
    // 「改走别的草稿再删回来」这类合法重发会被当成回声静默吞掉。见 ops-envelope.ts。
    const enriched = buildOpsPayload(payload, locale?.getSnapshot?.()?.active, opsSeq.next());
    // 写 CAS：先 describe 拿当前 revision，再按该 revision 提交 mutate。
    // **不能传常量 0**——文档 revision 一旦 >0，expected=0 的写入会被内核按
    // 版本冲突拒绝；若远程层不抛错则表现为「mutate OK 但值从未落盘」的假成功。
    const doWrite = (attempt: number): Promise<boolean> =>
      svc
        .describe()
        .then(
          (described) => {
            const list = unwrapSettingsDoc(described)?.namespaces ?? [];
            const row = list.find((r) => r.ns === SETTINGS_NAMESPACE) as { revision?: number } | undefined;
            const rev = typeof row?.revision === 'number' ? row.revision : 0;
            return svc
              .mutate(SETTINGS_NAMESPACE, [{ op: 'set', path: ['_ops'], value: enriched }], rev)
              .then(
                // 兑现 ≠ 落盘：远程面把冲突折成 `{ok:false,error}` 后照样兑现
                // （见 unwrapMutateResult 的源码取证）。
                (mutated: unknown) => settleWrite(mutated, rev, enriched, attempt),
                // reject 只可能是装配故障（参数元数 / 方法未挂载 / 缺 Context 适配器）。
                (error: unknown) => {
                  const rejection = readRejection(error);
                  if (opsConflictRetryAllowed(attempt) && isConflictRefusal(rejection.code, rejection.message)) {
                    return retryAfterOpsConflict(attempt);
                  }
                  console.warn(`[suggest-ghost] _ops write rejected by client api: code=${String(rejection.code)}, message=${String(rejection.message)}`);
                  return false;
                },
              );
          },
          // describe 自己失败（后端未就绪 / 连接断开）：**必须就地收住**。调用点是
          // `void writeOps(...)`，让它 reject 出去就成了 unhandled rejection；改结构前
          // 这一支由外层 onRejected 兜着，重构时很容易漏。
          (error: unknown) => {
            console.warn(`[suggest-ghost] _ops write skipped: describe() failed, ${String(error)}`);
            return false;
          },
        );

    /**
     * 写后确认（#16 的闭环）。判定本身是纯函数（`settings-result.ts` 的
     * `settleWriteVerdict`，可被 `scripts/ops-write-verify-smoke.ts` 离线驱动），
     * 这里只按结论接线：重试 / 留痕 / 兜底读回。
     *
     * 热路径成本：常规形态**零额外往返**——凭证就是 `mutate` 成功时带回的写后视图；
     * 只有这一代的返回值认不出凭证时才补**一次** describe() 读回。没有轮询、没有定时器。
     * 判据的依据（载荷仍在盘上 / revision 已动 / 两者皆无 = #16 签名）写在
     * `settings-result.ts` 的 `verdictFromView` 里，那边有单测。
     */
    const settleWrite = (mutated: unknown, rev: number, sent: string, attempt: number): Promise<boolean> => {
      const verdict = settleWriteVerdict(mutated, rev, sent);
      switch (verdict) {
        case 'landed':
          return Promise.resolve(true);
        case 'refused-conflict':
          // 版本冲突（host 自写 `_push` 会频繁推进 revision）：重取 revision 重试。
          // 注意：修复前这条分支**从来没触发过**——冲突当时被当成成功兑现了。
          if (opsConflictRetryAllowed(attempt)) return retryAfterOpsConflict(attempt);
          return reportWrite(mutated, rev, 'conflict retries exhausted');
        case 'refused-other':
          return reportWrite(mutated, rev, verdict);
        case 'unsettled':
          return reportWrite(mutated, rev, verdict);
        case 'unreadable':
          // 这一代的返回值读不出凭证：补**一次** describe() 读回（不轮询、不排定时器，
          // 0.2.x 的远程面带写后视图，常规形态根本走不到这里）。
          return readBackOnce(rev, sent).then((settled) => {
            if (settled === true) return Promise.resolve(true);
            return reportWrite(mutated, rev, verdict);
          });
      }
    };

    /**
     * 冲突重试前的退避。`settings-result.ts` 的 `opsConflictBackoffMs` 只给毫秒数
     * （纯函数、可离线断言），真等待在这里。
     *
     * **两条冲突分支共用它**（mutate reject 里 `isConflictRefusal` 命中的装配故障路径，
     * 与 `settleWrite` 的 `refused-conflict`），边界由 `opsConflictRetryAllowed` 统一判。
     * 为什么必须退避而不是立刻重试：冲突的另一方是宿主侧写入（`_push`/`_hot` 更新、
     * 宿主消费 `_ops` 后写回空值），通常就在同一个事件循环回合内完成；立即重试会拿着
     * 同一个刚被拒的 revision 再撞一次，把预算瞬间烧光（这就是用户 console 里成组
     * `conflict retries exhausted` 的直接成因）。25/50/100/200ms 的递增间隔给宿主侧
     * 写入留出落盘窗口。
     */
    const retryAfterOpsConflict = async (attempt: number): Promise<boolean> => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, opsConflictBackoffMs(attempt));
      });
      return doWrite(attempt + 1);
    };

    /**
     * 兜底的一次性读回：只服务 `unreadable` 这一分支（老代次/异常形态没带回可判别的
     * 写后视图）。**一次**，不重试、不排定时器——热路径上常规形态根本走不到这里。
     * @returns true = 拿到落盘证据；undefined = 读回也拿不到（交给调用方留痕）。
     */
    const readBackOnce = (rev: number, sent: string): Promise<boolean | undefined> =>
      svc
        .describe()
        .then((described) => {
          const row = (unwrapSettingsDoc(described)?.namespaces ?? []).find((r) => r.ns === SETTINGS_NAMESPACE);
          const verdict = verdictFromView(row, rev, sent);
          return verdict === 'landed' ? true : undefined;
        })
        .catch(() => { return undefined; });

    /**
     * 写没落地的留痕。**每条分支都至多一行，且只在失败路径上打**（成功静默），
     * 所以它不会进 render/事件高频路径。区分开「被拒」「重试耗尽」「没落盘证据」
     * 三种形态——#16 排查的第一步就是要分清「被拒」与「没到达内核」，
     * 见 docs/internals-cordis-settings-pitfalls.md 陷阱 1「尚未闭环」段。
     *
     * 通道：浏览器侧没有可用的 ctx.logger（client fiber 的 ctx 是严格门控 Proxy，
     * 未 inject 的属性读取直接抛），控制台是唯一落点，故用 console.warn——
     * 它是失败路径专用，与 main 清理掉的 console.log 调试噪声不是一类。
     */
    const preview = (value: unknown, max: number): string => {
      const s = JSON.stringify(value);
      return (s === undefined ? 'undefined' : s).slice(0, max);
    };

    const reportWrite = (mutated: unknown, rev: number, verdict: WriteVerdict | string): Promise<false> => {
      const outcome = unwrapMutateResult(mutated);
      const view = outcome.view;
      console.warn(
        `[suggest-ghost] _ops write ${String(verdict)}: expectedRevision=${rev}, `
        + `code=${String(outcome.code)}, message=${String(outcome.message).slice(0, 120)}, `
        + `revisionAfter=${String(view?.revision)}, _opsAfter=${preview(view?.value, 40)}`,
      );
      return Promise.resolve(false);
    };

    return doWrite(0);
  };

  /**
   * `_ops` 写入口（**唯一入口**）：把 {@link writeOpsNow} 包进串行队列
   * （`ops-write-queue.ts`）。本页有两个互不知情的写入源——输入停顿的 `complete`
   * 与会话对账的 `pull`——它们各自「describe 取 revision → mutate(expected)」。
   * 并发时互相把 revision 顶掉，而宿主每次消费还会把 `_ops` 写回空值（revision 再
   * +1），于是 CAS 预算被自己人烧光、`complete` 丢掉（用户 console 的成组
   * `conflict retries exhausted` + `completion not shown`）。串行化后页面内部不再
   * 互抢，剩下的冲突只来自宿主侧写入，由 {@link retryAfterOpsConflict} 的退避吸收。
   *
   * `kind` 只影响合并语义：`complete` 在**排队中** last-wins（更旧的草稿已被新的
   * 取代，未发送项兑现 false）；`pull` 不合并（每条都是独立的对账请求）。
   * 现有调用点都不依赖兑现值（`void` / 不 await），被合并掉的 `false` 不会被读成
   * 「写失败」而去重发或报错。
   */
  const opsWriteQueue = new OpsWriteQueue(writeOpsNow);
  const writeOps = (payload: string, kind: OpsWriteKind = 'pull'): Promise<boolean> =>
    opsWriteQueue.enqueue(payload, kind);
  /** 停顿续写的计时器句柄（`arm`/`reset` 建立，`skip` 绝不清动）。 */
  let inlineTriggerTimer: ReturnType<typeof setTimeout> | null = null;
  const clearInlineTimer = (): void => {
    if (inlineTriggerTimer !== null) {
      clearTimeout(inlineTriggerTimer);
      inlineTriggerTimer = null;
    }
  };
  /** armed 策略状态（纯函数状态机的当前值，见 inline-arm-policy.ts）。 */
  let armState: InlineArmState = initialInlineArmState();
  /**
   * 现场闸（Gitea #214 R2）：**真要发请求的那一刻**问一次「这一发现在该发吗」。
   *
   * 两个调用点各有分工，缺一不可：
   *  - `scheduleInlineTrigger` 的 `setTimeout` 回调 —— 这是硬闸。armed 之后用户切走标签页、
   *    输入框失焦，计时器照样会到点（后台标签页只是被节流，不是被冻结），这一发必须由
   *    **此刻**的读数扣下。形态照 `copilot.vim`：到点再读现场，不是起表时看一眼就算。
   *  - `requestRegen` —— 显式触发走**同一条闸**但带 `explicit: true`，恒放行（VS Code 的
   *    `triggerKind === Automatic` 才去抖、Zed 明文「显式请求绕过 debounce」）。这一趟不是装饰：
   *    它让「豁免」成为被执行过的判据，哪天有人把闸收紧到不看 `explicit`，
   *    `scripts/inline-fire-gate-smoke.ts` 的 P6/变异 D 当场红。
   *
   * 留痕：被拦时**必须**打一行，别静默 return（#39 的教训：判据在跑而留痕被摘空，
   * 与「根本没这条判据」在观测上完全同形）。通道走 `console.debug`——正常拦截是心跳级
   * 常态证据，不是故障，故 {@link ROUTINE_TRACE_SLOTS} 收了这一格。字段只放字符数与
   * 读数，不放草稿正文（与既有留痕同一套隐私口径）。
   */
  const inlineFireAllowed = (explicit: boolean, fields: string): boolean => {
    const verdict = decideInlineSend({ ...inlineSceneNow(), explicit });
    if (verdict.send) {
      traceClear('inline-fire-blocked', null);
      return true;
    }
    traceOnce('inline-fire-blocked', verdict.reason, ` ${fields}`);
    return false;
  };
  /**
   * #21 待查项 1 的定位探针：按**来源**统计 render 被调用的次数。
   *
   * 风暴的直接成因已确认是「每个来源都调 render × 每次 render 都重置计时器」，前半句
   * 到底是哪个来源在刷还需要运行时计数才能定论，故这里按来源分别累加。
   * `other` = 会话列表 / 设置事件 / IME 组合等零散来源（错峰补渲染现在被增长快路径
   * 让路，跳过次数单独计数）。
   *
   * ⚠️ 这组计数此前**只累加、从不打印**——注释里写的「只在 armed 那一行汇总打印」指的
   * 是早已摘空的日志（#39 的典型形态：判据在跑、留痕被摘空）。现在由
   * {@link stepTally} 给一个**按归因理由变化才打**的出口：占大头的来源变了、
   * 且距上次打印已累计 ≥ {@link TALLY_MIN_INTERVAL_RENDERS} 次 render，才出一行。
   */
  const renderHits = { session: 0, input: 0, face: 0, other: 0 };
  /** tally 打印状态（理由 + 上次打印时的总数）。 */
  let tallyState: TallyState = initialTallyState();
  /** 被增长快路径让路、没有执行的错峰补渲染次数。 */
  let deferredRepaintSkips = 0;
  /** 计一次来源、必要时打一行 tally，然后渲染（所有 render 调用都走这里）。 */
  const renderTraced = (source: keyof typeof renderHits): void => {
    renderHits[source] += 1;
    const tally = stepTally(tallyState, renderHits);
    if (tally.print) {
      tallyState = tally.state;
      // 常态证据走 debug（Chrome 默认级别含 Info，log 仍可见；debug 才是默认隐藏的档）——与 `ROUTINE_TRACE_SLOTS` 同一
      // 判据：render 归因 tally 是「工作量在场」的证据，不是故障（2026-10-22 校准）。
      console.debug(`${OPS_TRACE_PREFIX} render-source: reason=${tally.state.reason ?? 'none'}`
        + ` ${tally.line.replace('render tally: ', '')} deferredSkipped=${deferredRepaintSkips}`);
    }
    render();
  };
  /**
   * `bound` 换绑之后的重订阅钩子，由渲染 effect 注入（effect 卸载时置回 null）。
   *
   * #21 待查项 1 的**订阅泄漏点**：`resolve()` 也会被 `render()` 调用，而它能就地
   * 把 `bound` 换成另一条会话（晚就绪的会话走的正是这条路，见 resolve 末尾注释）。
   * 三个 store 订阅句柄存在 effect 的局部变量里，只有 `rebind()` 会退订它们；于是
   * 经由 render 换绑时，**旧会话的那三条订阅一直挂着**（旧会话若仍在跑，它每推一次
   * 快照就多打一次 render），直到下一次真正的会话切换才被顺手清掉。换绑即重订阅。
   */
  let resubscribeBound: (() => void) | null = null;

  /**
   * 停顿续写调度：草稿非空且达到阈值时，停止输入 inlineDelayMs 后向 host 发送
   * `complete` op（携带当时草稿），host 生成续写并经 `_push` 推回 completion。
   *
   * **0.5.2 起 debounce 的判据从「render 次数」换成「观察值变化」**（issue #21）：
   * 本函数由 `render()` 首行调用，而 render 的来源远不止按键（三个 store 订阅、
   * 会话列表、设置事件、错峰补渲染……）。旧实现每次都 `clearTimeout` + 重新
   * `setTimeout`，等价于「距上一次 render 多久」，于是一次 40 字符输入实测打出
   * 1127 次 armed，停顿计时器被永远推倒重来。现在「该不该重新计时」全部交给纯函数
   * {@link decideInlineArm}（见 inline-arm-policy.ts），本处只执行它的决策：
   * `skip` 完全不动计时器（到期时刻保持不变）、`cancel` 清表不重排、`arm`/`reset`
   * 才真的建定时器。
   *
   * @param currentId - 本次 render 认定的当前会话 id（无 bound 时策略视为未绑定）。
   * @param ghostKind - 本次 render 算出的幽灵形态；`inline` 表示该草稿的续写已在
   *                    屏幕上，没有再问一次的必要（也是写→推→render→再写的回环出口）。
   */
  /**
   * 请求宿主**重出**当前这条建议（#127）。
   *
   * 载荷只放**摘要与 rev**，不放正文：`_ops` 会落进 profile 文档，而「消费后清空」在事件
   * 回调里历史上几乎必然被 nested transaction 拒 ⇒ 把模型产出抄进这条长期留盘的通道，
   * 等于新增一类留在盘上的生成内容。宿主内存里本来就有本会话那条建议（`suggestionBySession`），
   * 用摘要对齐即可；对不上时宿主走「盲重出」并留一行 `regen-no-basis`，不静默。
   *
   * `basisRev` 同理**只用于归因**（宿主重启后两侧计数器不可比，拿它当判据就成了
   * 「因一次重启而拒绝服务」）。
   *
   * @param content - 当前在屏的 llm 形态（`text` 是用户眼前那条正文）。
   * @param base - 与它同源的草稿快照（本函数不读它，保留参数是为了与采纳链共用同一份基线语义）。
   */
  const requestRegen = (content: Extract<GhostContent, { kind: 'llm' }>, base: { readonly draft: string }): void => {
    const sessionId = currentSessionIdOf(sessions.list.getSnapshot());
    if (sessionId === undefined) {
      traceOnce('regen-skipped', 'no-session', ` shownChars=${content.text.length} draftChars=${base.draft.length}`);
      return;
    }
    // #214 R2：显式触发（换一条，默认 `Alt+G`）走**同一条**现场闸，但带豁免位 ⇒ 恒放行。
    // 这趟不是装饰：它让「显式豁免」成为产物字节里被执行过的判据。哪天有人把闸收紧到
    // 不看 `explicit`（或把这段挪到 `writeOps` 后面去追平自动支），屏幕上立刻少一次用户
    // 明要的请求，而 `scripts/inline-fire-gate-smoke.ts` 的 P6 / 变异 D 当场红。
    if (!inlineFireAllowed(true,
      `trigger=explicit shownChars=${content.text.length} draftChars=${base.draft.length}`)) return;
    regenRev += 1;
    traceOnce('regen-requested', 'sent', ` shownChars=${content.text.length} draftChars=${base.draft.length}`);
    traceClear('regen-requested', null);
    void writeOps(
      JSON.stringify({
        rev: regenRev,
        ops: [{ op: 'regen', sessionId, basisRev: documentRevisionSeen, shownHash: hashText32(content.text) }],
      }),
      'regen',
    );
  };

  /**
   * 「别再给我补这句」（本单）：把当前幽灵的**目标文本**发给宿主，记进忽略表。
   *
   * ## 为什么要发 `acceptTarget(content)` 而不是屏幕上那段尾巴
   *
   * 忽略表按**完整文本**记账（用户下次打前缀时，要比对的正是完整候选）。幽灵只画出
   * 尾巴（`suffix`），拼回完整文本这件事已经有唯一实现（`acceptTarget`），所以这里
   * 直接复用——顺手还能保证「按忽略键记下的那句」与「按采纳键会写进去的那句」逐字相同。
   * 另外两种形态（`history` / `inline`）的 `full` 含命令前缀回填，这条一致性同样成立。
   *
   * ## 为什么不做本地乐观更新
   *
   * 忽略表的权威态在宿主（它也落盘）。客户端本地先删一遍能让幽灵立刻消失，但那会让
   * `_push` 回来时出现「本地已删 / 宿主仍在」的短暂分叉，而这条通道的既有判重是按
   * 载荷内容做的 ⇒ 分叉会被下一次无关推送抹平，用户看到的是「闪了一下又回来」。
   * 所以这里**只发不猜**：宿主落定后会推一份带新 `ignored` 的载荷（`changed > 0` 时
   * 立刻回推，见 `consumeOps`），幽灵在那一帧消失。代价是一个往返（实测几十毫秒到
   * 数百毫秒），换来的是「不会闪回来」。
   *
   * ## 为什么顺手关掉浮层
   *
   * 用户按这个键的意图是「这条我不要了」。若等宿主往返再消失，中间那段里那条幽灵
   * 仍然挂在输入框上、**还按得动 Tab**——那是一次「你以为已经删掉的采纳」。
   * 所以立刻 `overlay.hide()` + `shown = null`（与 dismiss 同款零副作用），
   * 下一个触发点若宿主还没落定，会重新算一次而忽略表尚未生效 ⇒ 可能再出现一次；
   * 那也比「按得动」安全，且实测往返很短。
   */
  const requestForget = (content: GhostContent): void => {
    const target = acceptTarget(content);
    if (target.trim() === '') return;
    forgetRev += 1;
    traceOnce('forget-requested', 'sent', ` kind=${content.kind} chars=${target.length}`);
    void writeOps(
      JSON.stringify({ rev: forgetRev, ops: [{ op: 'forget', text: target }] }),
      'forget',
    );
    overlay.hide();
    setKeyHint(null);
    shown = null;
  };

  const scheduleInlineTrigger = (currentId: string | undefined, ghostKind: InlineArmGhostKind): void => {
    const sessionId = bound === null ? null : currentId ?? null;
    // 现场两格（#214 R2）：**现调**而不是缓存 —— armed 与到期各读一次，读的是各自那一刻的 DOM。
    const scene = inlineSceneNow();
    const obs = {
      now: Date.now(),
      draft: bound === null ? '' : bound.input.state.getSnapshot().draft,
      sessionId,
      ghostKind,
      enabled: settings.inlineEnabled,
      minChars: settings.inlineMinChars,
      delayMs: settings.inlineDelayMs,
      composing,
      pageVisible: scene.pageVisible,
      composerActive: scene.composerActive,
    };
    const outcome = decideInlineArm(armState, obs);
    armState = outcome.state;
    const { decision } = outcome;
    if (decision.action === 'skip') return; // 同一次观察的重复送达：计时器一律不动
    clearInlineTimer();
    // 旧实现在这里的四道串行早退（开关/绑定/阈值/会话）已全部下沉为
    // decideInlineArm 的 cancel 理由，由策略统一判定（#21）。
    if (decision.action === 'cancel') {
      // 不合格形态（开关关闭 / 无会话 / 未达阈值 / 组词中 / 已有续写）：清表不重排。
      // 两条既有的 `inline skip` 诊断保留，但**只在形态变化时**打印：它们在风暴里会
      // 长期成立，逐次记录就又变成 #21 的那 1127 行。`below-min-chars` 等旧实现本就静默，
      // 继续静默。
      // #39：这两支曾经「判据在跑、留痕被摘空」——只剩两个空 if 块，于是「续写开关被
      // 关了」与「没有绑定会话」与「一切正常只是没到阈值」在观测上完全同形。
      // 现在补回一行，走统一的 reason-change 闸门（`lastSkipReason` 那套手写门因此退役，
      // 判定本身没动，只是留痕有了出口）。
      if (decision.reason === 'disabled' || decision.reason === 'no-session'
        || decision.reason === 'page-hidden' || decision.reason === 'composer-inactive') {
        // #214 R2：`page-hidden` / `composer-inactive` 也进这一支 —— 现场拦下属于
        // 「用户看不懂的『按了没反应』」唯一的取证面，静默 return 就是重演 #39 的摘空。
        traceOnce('inline-arm-cancel', decision.reason,
          ` draftChars=${obs.draft.length} minChars=${obs.minChars}`
          + ` bound=${String(bound !== null)} enabled=${String(obs.enabled)}`
          + ` pageVisible=${String(obs.pageVisible)} composerActive=${String(obs.composerActive)}`);
      } else {
        // `below-min-chars` / `composing` / `already-inline` 旧实现本就静默，继续静默。
        traceClear('inline-arm-cancel', null);
      }
      return;
    }
    traceClear('inline-arm-cancel', null);
    const armedSessionId = decision.sessionId as string;

    inlineTriggerTimer = setTimeout(() => {
      inlineTriggerTimer = null;
      // ⚠️ 这一发被现场闸扣下后**不会自动补发**，这是刻意的：本插件不监听 `visibilitychange`
      // 也不监听 `focus`，因为那等于给 `render()` 新增一条触发源，而 #21 治的正是「触发源
      // 太多把停顿计时器永远推倒重来」。用户切回标签页后，下一次 render（打字、宿主推事件、
      // 会话列表变化）会重新起表 —— 所以这里必须 `settleInlineTimer(armState, null)` 而不是
      // 记去重键：记了就成了「切出去一次，这份草稿再也问不出续写」。
      // 判据 `scripts/inline-fire-gate-smoke.ts` 的 P5（切回来仍可发出）与 render-storm 第 7 节。
      // 到期时再校验一次：草稿可能在 armed 之后被别的路径改掉（改掉会另起一张表，
      // 这张表随之被清掉，所以走到这里通常仍是同一份草稿）。
      const draftNow = bound?.input.state.getSnapshot().draft ?? '';
      if (bound === null || draftNow.trim().length < settings.inlineMinChars) {
        // 没发出去 → 不记去重键，草稿之后的变化仍可重新计时。
        armState = settleInlineTimer(armState, null);
        return;
      }
      // ── #214 R2 现场闸（硬闸，落点在「要发」这一刻）───────────────────────
      // 草稿复核管的是「这份草稿还值不值得问」，这一道管的是「这会儿问给谁看」。
      // 后台标签页的 setTimeout 只是被节流、不会被冻结 ⇒ 走到这里时用户可能早已切走，
      // 而 armed 时那次读数对此一无所知 —— 所以必须现读。
      if (!inlineFireAllowed(false,
        `trigger=automatic draftChars=${draftNow.length} delayMs=${settings.inlineDelayMs}`)) {
        // 拦下 = 这一发没打出去 ⇒ 同样不记去重键：用户切回来、下一次 render 仍能为
        // 这份草稿重新计时（记了就等价于「因为切走一次而永久不再问」）。
        armState = settleInlineTimer(armState, null);
        return;
      }
      armState = settleInlineTimer(armState, { sessionId: armedSessionId, draft: draftNow });

      // 点亮指示：**在写出的同一刻**，不等任何网络往返。这是 A 方案的全部要点 ——
      // 实测宿主推来的在途位会在终点前才到，靠它驱动就是"闪一下"。
      lightLocalPending(armedSessionId, draftNow);
      // `'complete'` 参与队列的「排队中 last-wins」：用户继续打字后，这条尚未发出的
      // 旧草稿会被下一条 complete 取代（兑现 false = 未发送，不是写失败）。
      void writeOps(
        JSON.stringify({ rev: 0, ops: [{ op: 'complete', sessionId: armedSessionId, draft: draftNow }] }),
        'complete',
      );
    }, Math.max(0, decision.dueAt! - obs.now));
  };
  let pullRev = 0;
  /** #127：换一条的写序号（与 pull 分开，便于留痕里区分两类写入）。 */
  let regenRev = 0;
  /** 本单：忽略 / 恢复的写序号（与其它两类分开，留痕里能分辨）。 */
  let forgetRev = 0;
  let lastPulledSessionId: string | undefined;
  /** 尚未确认收到应答的 pull（见 retryPendingPull）；null = 无待确认请求。 */
  let pendingPull: { sessionId: string; attempts: number } | null = null;
  /** 待确认 pull 的退避定时器（仅在有 pendingPull 时存在）。 */
  let pullRetryTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * 请求 host 推送某会话的权威状态（历史环 + 建议 + 热度）——这也是 host 侧的
   * **对账请求**：本页打开后该会话收到过什么，只有 host 说了算。
   *
   * 因此判据是「本次页面生命周期内是否已为本会话请求过」（lastPulledSessionId），
   * 而**不能**拿本地残留的 `settings.historySessionId` 当「已经有了」的证据：
   * 那份数据可能来自上一个进程，而 host 这次可能因为「会话尚未进店」而整个跳过
   * 了启动对账推送（见 index.ts），此时若据此跳过请求，就再也没有对账机会了。
   *
   * 若写入抢跑在 host 的 `_ops` 监听注册之前，host 启动对账会补消费这条遗留
   * 请求（consumeOps 的遗留补跑），不会丢。
   */
  const pullHistory = (sessionId: string): void => {
    if (sessionId === lastPulledSessionId) return;
    lastPulledSessionId = sessionId;
    pendingPull = { sessionId, attempts: 0 };
    pullRev += 1;
    void writeOps(JSON.stringify({ rev: pullRev, ops: [{ op: 'pull', sessionId }] }));
    schedulePullRetry(); // 未被应答时按退避重试（见 retryPendingPull）
  };

  /**
   * 未得到应答的 pull 重试：host 可能因「会话尚未进店 / 环尚不可得」而只回了一
   * 份不含历史的载荷，而请求本身已被消费（`_ops` 被清空）——没有重试就再没有
   * 对账机会。用退避定时器驱动（render 不保证还会被触发），上限
   * {@link PULL_MAX_ATTEMPTS} 次后放弃，避免会话真的不存在时自旋。
   */
  const retryPendingPull = (): void => {
    const pending = pendingPull;
    if (pending === null) return;
    // 只有当前仍绑定该会话时才值得重试（切走后由新会话的 pull 接管）。
    if (lastSessionId !== pending.sessionId) {
      pendingPull = null;
      return;
    }
    if (settings.historySessionId === pending.sessionId) {
      pendingPull = null; // 已收到该会话的权威状态，对账完成
      return;
    }
    if (pending.attempts >= PULL_MAX_ATTEMPTS) {
      pendingPull = null;
      return;
    }
    pending.attempts += 1;
    pullRev += 1;
    void writeOps(JSON.stringify({ rev: pullRev, ops: [{ op: 'pull', sessionId: pending.sessionId }] }));
    schedulePullRetry();
  };

  /** 为待确认的 pull 排下一次退避重试（已存在定时器时不重复排）。 */
  const schedulePullRetry = (): void => {
    if (pendingPull === null || pullRetryTimer !== null) return;
    const delay = PULL_RETRY_BASE_MS * 2 ** pendingPull.attempts;
    pullRetryTimer = setTimeout(() => {
      pullRetryTimer = null;
      retryPendingPull();
    }, delay);
  };
  /**
   * 读取本插件的 settings 命名空间并订阅变更。
   *
   * 0.1.7 变更：`settingsScope` 服务已从内核移除（随 settings.yaml 体系一起
   * 退役），本插件的命名空间改由 `ctx.remote.settings` 读写：
   *  - 读：`remote.settings.describe()` → 解包 RPC 信封 → 按 ns 找 `namespaces[]`；
   *  - 变更：`remote.$on('settings/document-updated')` —— 该事件在内核的转发
   *    白名单里（dsh-api-remotes 的 `API_REMOTE_FORWARDED_EVENTS`，mode: 'emit'），
   *    内核自己的设置页也是这么订阅的（见 dsh-client-ui-settings 的
   *    `SettingsDescribeMirror`）。**无轮询**：host 推 `_push` 必然改 revision，
   *    于是事件只在真实推送时到达。
   *
   * 载荷结构与 0.1.5 时代完全一致（`_push` / `_ops` 仍是 JSON 字符串），故下面
   * 的解析与 `*SessionId` 归属守卫逐字保留。
   */
  // ── 流式投递（#108 决策 ①，默认关）───────────────────────────────────────
  // 增量帧**只在内存里走这条通道**：不写 settings、不落盘（验收硬判据：增量帧的
  // `push landed` 计数恒为 0）。终帧之后那次 `_push` 照旧发生，那才是权威态。
  const GHOST_STREAM_INJECT_KEY = `remote.${GHOST_STREAM_NAMESPACE}`;
  /**
   * #113：本回合的帧痕迹（DOM 侧可读的副本）。
   *  - 上限钉死：正常一回合的帧数由宿主限频窗口决定，远到不了 64；钉上限是为了
   *    "无界增长"这种错法不可能发生，而不是为了省内存。
   *  - 换**会话或换回合**都清空（键里带 sessionId：只看 turn 的话，切到一个 turn 号
   *    相同的会话会把上一会话的痕迹当成同回合续下去）。
   */
  const STREAM_FRAMES_MAX = 64;
  let streamFramesLog: StreamFrameRecord[] = [];
  let streamFramesKey = '';
  /** 当前在显示的增量帧（null = 没有；换会话/改草稿/终帧落地都会清）。 */
  let streamedFrame: { sessionId: string; text: string; frame: number; final: boolean; turn: number } | null = null;
  /** 上一次看到的会话 running 值（抓 true→false 那个边沿用）。 */
  let lastRunning = false;
  /** 懒注入完成后回填的命名服务对象；未回填前一切按"通道不可用"处理。 */
  let ghostStreamNamespace: { suggest?: (id: string, signal: AbortSignal) => AsyncIterable<never> & { dispose?: () => void } } | undefined;
  /** 低频诊断行（每回合几条）：走 console.debug，默认阈值下不刷屏，TRACE=debug 可见。 */
  const streamTrace = (msg: string): void => {
    console.debug(`[dsh-suggest-ghost][ops-trace] ${msg}`);
  };
  const ghostStream = createGhostStreamChannel({
    // **必须是 getter**：命名空间要等懒注入完成后才回填，静态取值会永远拿到 undefined。
    get namespace() {
      return ghostStreamNamespace as never;
    },
    onFrame: (frame, sessionId) => {
      // 每帧一行（带页内时刻 t=）：这是"帧到没到、彼此隔多久"的唯一直接证据。宿主侧只能
      // 看到 subs>0；而 15ms 的页外轮询会把挤在一起的两帧读成"一次变化"，所以提前量必须
      // 由这些 t= 值算，不能靠采样。
      streamTrace(`stream frame=${frame.frame} final=${frame.final ? 1 : 0} chars=${frame.text.length} turn=${frame.turn} t=${Math.round(performance.now())}`);
      // #113：DOM 侧痕迹。**必须紧跟在 streamTrace 之后、下面两道防御过滤之前** ——
      // 判据 1 要的是"与 `stream frame … t=` 逐格对齐"，放到过滤之后就变成两套真相
      //（被丢的乱序旧帧留痕里有、DOM 里没有，两条来源就互相校验不起来了）。
      const framesKey = `${sessionId}|${frame.turn}`;
      if (streamFramesKey !== framesKey) {
        streamFramesKey = framesKey;
        streamFramesLog = [];
      }
      streamFramesLog.push({
        frame: frame.frame, final: frame.final ? 1 : 0,
        chars: frame.text.length, t: Math.round(performance.now()),
      });
      if (streamFramesLog.length > STREAM_FRAMES_MAX) {
        streamFramesLog.splice(0, streamFramesLog.length - STREAM_FRAMES_MAX);
      }
      overlay.setStreamFrames(streamFramesLog);
      if (streamedFrame !== null && streamedFrame.sessionId !== sessionId) return;
      // 帧号单调：乱序或重放的旧帧直接丢（宿主限频窗口已保证单调，这里是防御）。
      if (streamedFrame !== null && streamedFrame.turn === frame.turn && frame.frame < streamedFrame.frame) return;
      streamedFrame = { sessionId, text: frame.text, frame: frame.frame, final: frame.final, turn: frame.turn };
      render();
    },
    onState: (state, sessionId, note) => {
      streamTrace(`stream ${state} session=${sessionId.slice(0, 12)}${note === '' ? '' : ' note=' + note}`);
      if ((state === 'closed' || state === 'unavailable') && streamedFrame?.sessionId === sessionId) {
        streamedFrame = null;
      }
    },
  });
  /** 取当前会话可显示的增量帧（开关关 / 归属不符 / 没有 = null）。 */
  const streamFrameFor = (currentId: string | undefined) => (
    settings.streamingDelivery && streamedFrame !== null && streamedFrame.sessionId === currentId
      ? streamedFrame
      : null
  );
  const remote = remoteOf(ctx);
  if (remote?.settings !== undefined) {
    let lastRevision = -1;
    let describeInFlight = false;
    /**
     * 上一次**解析过的 `_push` 原文**与它的解析产物（#36 建议 2 的读侧收益）。
     *
     * 为什么存原文而不是对象：宿主拆格之后，一次纯热度变化只动 `_hot`，`_push` 那串
     * 字节**逐字不变**。拿原文当判据就能整段跳过建议格的重复工作——重复 `JSON.parse`、
     * 重复走一遍帧判据（`resolvePayloadFrames` 会读写台账），以及由此产生的
     * 「建议对象换了一个新引用」。三者都是一次纯热度变化**不该**触发的。
     *
     * 陈旧帧被拒时同样先把原文记下来：处理它 = 丢弃它，重复投递不该再处理一遍。
     */
    let lastPushRaw = '\u0000'; // 哨兵：保证第一次必然解析
    let lastPushed: PushedPayload | null = null;
    let lastFrames: ReturnType<typeof resolvePayloadFrames> | null = null;
    const applySettings = (): void => {
      void (async () => {
        if (describeInFlight) return;
        describeInFlight = true;
        try {
          const described = await remote.settings!.describe();
          const list = unwrapSettingsDoc(described)?.namespaces ?? [];
          const entry = list.find((row) => row.ns === SETTINGS_NAMESPACE);
          if (entry === undefined) return;
          // revision 未变说明没人改过（事件可能因其他命名空间的写入而到达）。
          const rev = typeof entry.revision === 'number' ? entry.revision : 0;
          if (rev === lastRevision) return;
          lastRevision = rev;
          documentRevisionSeen = rev;
          pushCellStats.applies += 1;
          const v = (entry.value ?? {}) as Record<string, unknown>;
          const pushRaw = typeof v._push === 'string' ? v._push : '';
          const pushCellChanged = pushRaw !== lastPushRaw;
          let pushed: PushedPayload | null;
          if (pushCellChanged) {
            pushCellStats.parses += 1;
            lastPushRaw = pushRaw;
            pushed = null;
            if (pushRaw !== '') {
              try {
                pushed = JSON.parse(pushRaw) as PushedPayload;
              } catch {
                pushed = null;
              }
            }
            lastPushed = pushed;
          } else {
            // 建议格逐字未变 ⇒ 连 parse 都不做，直接沿用上次的产物（对象引用也不换）。
            pushCellStats.cellSkips += 1;
            pushed = lastPushed;
          }
          // 热度格（`_hot`）：与 `_push` **各自解析、各自判变**。解析失败/整格缺省都
          // 按「这一格没说话」处理（下面每个字段都回落到 `settings.x` 现值），
          // 绝不落到「清空」——那是把宿主的读失败放大成用户数据丢失。
          let hotPushed: HotPushedPayload | null = null;
          if (typeof v._hot === 'string' && v._hot !== '') {
            try {
              hotPushed = JSON.parse(v._hot) as HotPushedPayload;
            } catch {
              hotPushed = null;
            }
          }
          // 一格一个来源：新宿主写 `_hot`，旧宿主把热度塞在 `_push` 里。两处的键
          // 都读，优先用新格（新宿主两格都写时不会互相覆盖）。
          const hotSource: HotPushedPayload = hotPushed ?? pushed ?? {};
          // ── #38：帧号与终态判据（载荷解析处，越靠前越好：陈旧帧根本不该进入状态）──
          //
          // 判据本体在 `accept-guard.ts` 的 {@link resolvePayloadFrames}（纯函数，可被
          // `scripts/frame-monotonic-smoke.ts` / `scripts/legacy-payload-smoke.ts` 离线
          // 驱动）。这里只接线，三条结论：
          //  - `accept === false` → 陈旧帧，整条载荷作废（不改 settings、不刷缓存、不 render）；
          //  - `suggestionFrame` → 交给采纳链（Tab / `→` 只认终帧）；
          //  - `completionFrame` → 省略=保留现值、显式 null=归回缺省，与 completion 本体同款。
          //
          // 台账 `frameLedger` **独立于文档 revision**：上面 `rev === lastRevision` 是文档级
          // 相等早退（载荷自带的 `rev` 客户端从不读），两者不共用判据，否则宿主一次自写就会
          // 把终帧判成「没变化」而丢掉。
          let frames: ReturnType<typeof resolvePayloadFrames>;
          if (pushCellChanged || lastFrames === null) {
            pushCellStats.frameRuns += 1;
            frames = resolvePayloadFrames({
              ledger: frameLedger,
              pushed,
              prevCompletionFrame: settings.completionFrame,
            });
            frameLedger = frames.ledger;
            lastFrames = frames;
          } else {
            // 建议格没变 ⇒ 帧判据一行都不重跑（台账不动、对象引用不换、`traceClear` 不触发）。
            frames = lastFrames;
          }
          // 读侧工作量的现场证据：只在**理由变化**时打一行，且只打次数（无正文）。
          traceOnce('push-cell', pushCellChanged ? 'suggestion-cell-changed' : 'hot-cell-only',
            ` parses=${pushCellStats.parses} frameRuns=${pushCellStats.frameRuns}`
            + ` cellSkips=${pushCellStats.cellSkips} applies=${pushCellStats.applies}`);
          if (!frames.accept) {
            traceOnce('stale-frame', frames.outcome,
              ` bucket=${String(frames.bucket)} ${frameHintFields(frames.suggestionFrame)}`
              + ` seen=${String(frames.seen)} dropped=${frames.ledger.dropped}`);
            return;
          }
          // 建议在场且不是旧载荷、或建议被显式作废：都是「判据在正常跑」的证据，闸门重新开门。
          if (frames.outcome !== 'legacy') traceClear('stale-frame', null);
          retainedOwnSuggestion = retainedAfterPush(retainedOwnSuggestion, {
            activeSessionId: currentSessionIdOf(sessions.list.getSnapshot()),
            ownerSessionId: typeof pushed?.suggestionSessionId === 'string' ? pushed.suggestionSessionId : null,
            suggestion: pushed?.suggestion,
            frame: frames.suggestionFrame,
            regenPending: pushed?.regenPending === true,
          });
          const next: typeof settings = {
            historyEnabled: typeof v.historyEnabled === 'boolean' ? v.historyEnabled : true,
            historyCrossSession: typeof v.historyCrossSession === 'boolean' ? v.historyCrossSession : false,
            historyMaxEntries: typeof v.historyMaxEntries === 'number' ? v.historyMaxEntries : 50,
            historyMinChars: typeof v.historyMinChars === 'number' ? v.historyMinChars : 2,
            inlineEnabled: typeof v.inlineEnabled === 'boolean' ? v.inlineEnabled : true,
            streamingDelivery: typeof v.streamingDelivery === 'boolean' ? v.streamingDelivery : false,
            inlineDelayMs: typeof v.inlineDelayMs === 'number' ? v.inlineDelayMs : 100,
            inlineMinChars: typeof v.inlineMinChars === 'number' ? v.inlineMinChars : 4,
            wordAccept: typeof v.wordAccept === 'boolean' ? v.wordAccept : true,
            wordAcceptKey: typeof v.wordAcceptKey === 'string' && v.wordAcceptKey.trim() !== ''
              ? v.wordAcceptKey : 'Right',
            localAcceptKey: typeof v.localAcceptKey === 'string' && v.localAcceptKey.trim() !== ''
              ? v.localAcceptKey : 'Tab',
            // `dismissKey` 与上面两键**不同判据**：空串是合法值（= 不接管关闭动作），
            // 所以这里只判类型、不把空串当缺失。`?? 'Escape'` 只在键缺席（旧宿主）时兜底。
            dismissKey: typeof v.dismissKey === 'string' ? v.dismissKey : 'Escape',
            // 与 dismissKey 同一条判据：空串合法（= 不接管），只判类型。
            // 兜底写成字面量（与 `DEFAULT_FORGET_KEY` 同值，由
            // `scripts/keybinding-registration-smoke.ts` 的 ⑥ 逐字比对钉住）：
            // 那一道闸读的就是客户端里的字面量，写成常量会让它「找不到兜底」。
            forgetKey: typeof v.forgetKey === 'string' ? v.forgetKey : 'Alt+X',
            showFailureNote: typeof v.showFailureNote === 'boolean' ? v.showFailureNote : false,
            showKeyHint: typeof v.showKeyHint === 'boolean' ? v.showKeyHint : false,
            regenEnabled: typeof v.regenEnabled === 'boolean' ? v.regenEnabled : true,
            regenKey: typeof v.regenKey === 'string' && v.regenKey.trim().length > 0 ? v.regenKey : 'Alt+G',
            suggestion: pushed?.suggestion === null || pushed?.suggestion === undefined
              ? null
              : (pushed.suggestion as typeof settings.suggestion),
            // 归一化后的帧提示（#38）：作废/缺省都由判据本身回 {@link LEGACY_FRAME_HINT}。
            suggestionFrame: frames.suggestionFrame,
            // 热度快照：显式 null = 宿主说「没有热度」；缺省 = 这一格没说话 ⇒ 保留现值。
            // （旧实现里缺省会被判成 null，两格拆开之后这个区别第一次变得可观测。）
            hot: hotSource.hot === null || hotSource.hot === undefined
              ? (hotPushed === null && pushed?.hot === undefined ? settings.hot : null)
              : (hotSource.hot as typeof settings.hot),
            // 忽略表：与 `hot` **同一条缺省判据**（这一格没说话 ⇒ 保留现值），
            // 但**多一层**：`null` 在宿主侧是有意义的值（「没有忽略条目」），
            // 所以这里显式 `null` ⇒ `[]`，不能走「保留现值」那一支——否则用户
            // 点完「全部恢复」后列表永远停在旧内容。
            ignored: hotSource.ignored === undefined
              ? settings.ignored
              : Array.isArray(hotSource.ignored)
                ? (hotSource.ignored as unknown[]).filter(
                  (e): e is { norm: string; text: string } =>
                    typeof e === 'object' && e !== null
                    && typeof (e as { norm?: unknown }).norm === 'string'
                    && typeof (e as { text?: unknown }).text === 'string')
                : [],
            // history 省略 = host 本次推送不携带历史（保留现值）。启动对账推送正是
            // 这种形态：它只负责恢复建议，历史留给紧随其后的 pull 应答，此时若把
            // 本地历史清成 [] 会把「切回会话仍有历史」的体验一起清掉。
            history: Array.isArray(hotSource.history)
              ? (hotSource.history as unknown[]).filter((t): t is string => typeof t === 'string')
              : settings.history,
            historySessionId: Array.isArray(hotSource.history)
              ? (typeof hotSource.historySessionId === 'string' ? hotSource.historySessionId : null)
              : settings.historySessionId,
            suggestionSessionId: typeof pushed?.suggestionSessionId === 'string' ? pushed.suggestionSessionId : null,
            // #227 续：三态解析，**从热格读**（`_push` 里没有这个键）。
            // 省略 = 「这一格没说话」⇒ 保留现值；显式 null = 该会话没有 cwd ⇒ 记 null；
            // 字符串 ⇒ 记下来。
            sessionCwd: hotSource === null || hotSource === undefined || !('sessionCwd' in hotSource)
              ? settings.sessionCwd
              : (typeof hotSource.sessionCwd === 'string' ? hotSource.sessionCwd : null),
            // #127：宿主只在 true 时写 ⇒ 缺省即「不在途」。旧宿主不给键也读 false（升级期无害）。
            regenPending: pushed?.regenPending === true,
            // 续写在途：同一套缺省语义（宿主只在 true 时写）。
            completionPending: pushed?.completionPending === true,
            completionSkipSeq: typeof pushed?.completionSkipSeq === 'number' ? pushed.completionSkipSeq : 0,
            // 指示样式：两键**恒写**（配置语义，不是事件），所以只认真正的布尔值；
            // 缺失（旧宿主 / 载荷没带）时沿用现值——现值已经与宿主 schema 同缺省。
            caretGlowEnabled: typeof pushed?.caretGlow === 'boolean'
              ? pushed.caretGlow
              : settings.caretGlowEnabled,
            boxGlowEnabled: typeof pushed?.boxGlow === 'boolean'
              ? pushed.boxGlow
              : settings.boxGlowEnabled,
            // 续写：载荷省略 = host 未更新（保留现值，显示时仍以 draft 全等校验兜底）；
            // 显式 null = host 作废（切会话/回合结束清理）。
            completion: pushed?.completion === undefined
              ? settings.completion
              : (pushed.completion as typeof settings.completion),
            // 续写的帧提示（#38）：本期宿主不出帧号，这里只可能带 `final`。
            completionFrame: frames.completionFrame,
            completionSessionId: pushed?.completion === undefined
              ? settings.completionSessionId
              : (typeof pushed.completionSessionId === 'string' ? pushed.completionSessionId : null),
          };
          // ── #165：把宿主早已推过来的失败摘要**读出来**。──────────────
          //
          // 位置在这里、而不是 `next` 的某个字段里：失败摘要不是配置值，进 `next`
          // 就会参与 `configValuesEqual` 的深比较，于是「同一句错误从两次相邻推送
          // 各来一遍」会变成两次 settingsEpoch++（正是 #21 那条读侧放大）。
          //
          // 三件事，都只读不写：
          //  1. `traceOnce('suggestion-failed', …)` —— 按**理由变化**才打；
          //  2. 一次性静默指示（`noteSuggestionFailure`，不弹窗、不抢焦点）；
          //  3. 没有失败键时把指示与槽位一起复位（问题解除 ⇒ 下一次失败能再打一行）。
          const pushError = typeof pushed?.error === 'string' && pushed.error.trim() !== ''
            ? pushed.error.trim()
            : null;
          if (pushError !== null) {
            const reason = auxFailureReason(pushError);
            // 留痕**不受开关影响**：诊断面与提示面是两件事，关掉提示不该让人查不到。
            traceOnce('suggestion-failed', reason, ` chars=${pushError.length}`);
            // Gitea #214 续单：关掉时不只是"不记新的"，还要把已经挂着的那行摘掉——
            // 否则用户关了开关屏幕上还留着上一次失败的提示，比不关更误导。
            if (settings.showFailureNote) noteSuggestionFailure(reason);
            else clearSuggestionFailure();
          } else {
            // 只在这一格确实被重读过时才复位（`pushCellChanged`）：未变的建议格
            // 沿用的是上一次的解析结果，拿它当「这次没失败」会把指示误清。
            if (pushCellChanged) clearSuggestionFailure();
            traceClear('suggestion-failed', null);
          }
          // **值未变则整条链路止步**（#21 待查项 2 的读侧放大）：内核事件只带
          // `(ns, revision)`，revision 推进不代表本插件关心的东西变了——host 每分钟
          // 数十次的 `_push` 里大部分字段常年不变，而旧代码无条件替换 `settings` 对象
          // 引用，于是 settingsEpoch++ → 归一化/打分/幽灵三处缓存全废 → render() →
          // 又一次 armed。深比较用 configValuesEqual（先比引用再递归，`history` 省略时
          // 保留的就是同一个数组引用，一次比较即命中）。
          if (configValuesEqual(next, settings)) return;
          // settings 实际变更 → 失效所有归一化/打分缓存，避免返回陈旧结果。
          // 纯读比较：新对象里的建议是不是同一个引用（不动任何判据分支）。
          if (next.suggestion !== settings.suggestion) pushCellStats.suggestionRefSwaps += 1;
          settingsEpoch++;
          clearNormalizeCache();
          hotCountsCache = null;
          ignoredCache = null;
          ghostContentCache = null;
          settings = next;
          // ── 熄灭（A 方案的收口侧）─────────────────────────────────
          // 三种"这次生成已经结束"的信号，任一满足就熄：
          //  ① 宿主给了续写（无论最终显不显示 —— 灯的任务是"它在生成"，
          //     生成完了就该灭；出现与否由幽灵自己的判据负责）；
          //  ② 宿主明确说不在途，且我们没有更新的本地在途；
          //  ③ 本地在途已被 tick 判死（过期/换会话/草稿不相干）。
          //
          // `shouldFollowHostFalse` 的取舍：宿主说 `false` 时，只有在本地也空着才采信。
          // 本地还亮着说明我们刚发过 `complete`，宿主的 `false` 很可能是上一个请求的
          // 陈旧回声（`_push` 有合并窗口）——采信早了就是"发出去立刻被自己按灭"。
          // 冷却挡下的序号比上次见过的大 ⇒ 宿主明确答复「这一发没发起」，允许越过
          // 「本地有在途就不采信」那条（#174 的闪烁修复针对的是陈旧回声，不是这种）。
          const skipSeqSeen = lastSkipSeq;
          if (next.completionSkipSeq > lastSkipSeq) lastSkipSeq = next.completionSkipSeq;
          if (localPending !== null
            && (next.completion !== null || shouldFollowHostFalse(localPending, next.completionPending, skipSeqSeen < next.completionSkipSeq))) {
            localPending = null;
            if (pendingFloorTimer !== null) { clearTimeout(pendingFloorTimer); pendingFloorTimer = null; }
          }
          // 收到 host 新鲜数据后立即持久化，下次冷启动可立即恢复。
          saveToCache({
            hot: settings.hot,
            history: settings.history,
            historySessionId: settings.historySessionId,
            suggestion: settings.suggestion,
            // 帧提示一起持久化：冷启动恢复出的建议不能是「provisional 却被当成终帧采纳」。
            suggestionFrame: settings.suggestionFrame,
            suggestionSessionId: settings.suggestionSessionId,
          });
          renderTraced('other');
        } catch {
          // describe 失败（网络抖动/后端未就绪）时保留现值，等下一个事件或重连。
        } finally {
          describeInFlight = false;
        }
      })();
    };
    // 首读一次（事件只推增量），此后由内核的事件驱动——无轮询。
    // `connection/reset` 后需重新首读：那之前的订阅与缓存都可能已失效。
    //
    // **按命名空间过滤**（#21 待查项 2）。内核事件签名是
    // `settings/document-updated(ns, revision)`，任何插件条目自己的表单值/schema/页面
    // 策略变化都会广播这一条；旧 handler 忽略入参，于是别的命名空间每写一次，本插件
    // 就多一次 describe 往返。这不只是浪费：内核的 `describe()` 自身会在 raw 发生变化的
    // 条目上 emit 本事件（@deepseek-ai/dsh-settings `lib/index.js` 的 describe 体内
    // `emit("settings/document-updated", …)`，同文件 `write()` 又反过来调 `describe()`），
    // 即「一次读可能再喂出一条事件」。读↔事件互相喂火的环要靠这个闸口切断。
    // 载荷不带 ns 的宿主（签名变化/远端信封剥掉了参数）退化成原样处理，由下游的
    // revision 相等早退 + 值深比较兜底，不会因此漏更新。
    const onDocumentUpdated = (...args: unknown[]): void => {
      const ns = typeof args[0] === 'string' ? args[0] : undefined;
      if (ns !== undefined && ns !== SETTINGS_NAMESPACE) return;
      applySettings();
    };
    const offUpdated = remote.$on?.('settings/document-updated', onDocumentUpdated);
    // 流式通道挂载。**先 $mount 再懒 ctx.inject**：`remote.<ns>` 是子服务键，直接
    // 属性访问会抛 cannot get property "remote.ghostStream" without inject（与本文件
    // 上方 remote.settings 那条是同一条 cordis reflect 规则）；而把它写进模块级 inject
    // 又会在挂载之前就把整条 fiber park 死 —— 两种错法都要避开。
    // 形状照官方先例 dsh-experimental-client-ui-cot-translation/lib/client.js:1027-1029。
    if (typeof remote.$mount === 'function') {
      void Promise.resolve()
        .then(async () => {
          const unmount = await remote.$mount!(ghostStreamContribution());
          void ctx.inject([GHOST_STREAM_INJECT_KEY], (child: Context) => {
            // 注入回来的 child 是宿主 Context；本插件保持零内核导入，所以这里一次性
            // 走 unknown 收口，形状由 stream-ghost.ts 的本地最小面负责。
            const childRemote = (child as unknown as { remote?: Record<string, unknown> }).remote;
            ghostStreamNamespace = childRemote?.[GHOST_STREAM_NAMESPACE] as typeof ghostStreamNamespace;
            streamTrace('stream namespace bound');
            return () => undefined;
          });
          return unmount;
        })
        .then((unmount) => { ctx.effect(() => unmount, 'suggest-ghost: stream mount'); })
        .catch((error: unknown) => {
          // 挂不上 = 这代次没有这条通道：留一行 warn（用户来报障时先看的那行），
          // 功能自动退化成"整块到达"，不影响任何既有判据。
          console.warn(`[dsh-suggest-ghost][ops-trace] stream unavailable, falling back to whole-block push: ${String(error instanceof Error ? error.message : error).slice(0, 160)}`);
        });
    }
    const offReset = ctx.on('connection/reset', () => applySettings());
    ctx.effect(() => () => {
      offUpdated?.();
      offReset();
    });
    applySettings();
  }

  /**
   * Tab（或配置键）整条采纳；幽灵显示时裸 → 逐词采纳。
   *
   * ## 按键所有权（Gitea #166 方案 A）
   *
   * 本处理器注册在**冒泡阶段**（见下方的 `addEventListener`），不是 window 捕获。
   * 语义因此从「**Tab 永远采纳**」降级为「**没有别人认领 Tab 时才采纳**」：
   *
   *  - 冒泡阶段意味着宿主 composer 与其它插件的 target/bubble 处理器**先跑**；
   *    任一方对 Tab/`→` 调过 `preventDefault()`（弹层确认、候选采纳、插入制表符…），
   *    这里第一句 `defaultPrevented` 就 return——不写草稿、不 stopPropagation、
   *    也不代它 preventDefault（那个键归它，默认动作由它决定）。
   *  - 代价（如实记）：若其它插件在 **window 捕获**阶段抢跑，本改动不解决它们的抢占
   *    ——那是它们不守 `defaultPrevented` 契约，不该由本插件的捕获来对冲（#166 方案 A）。
   *  - 反向风险：宿主 composer 自己在**冒泡**里 `stopPropagation()` ⇒ 本处理器拿不到事件
   *    ⇒ 采纳彻底失效。这一条是迁移前必须实测定量的东西，证据见
   *    `scripts/tab-ownership-smoke.ts` 与 PR 描述。
   *  - 焦点闸（本单放宽）：幽灵在画时 Tab 同样归采纳 —— 焦点落在同一张 composer 卡片
   *    内的控件上（+ / 访问模式 / 发送按钮那一排），或根本没有焦点，都照采纳；卡片外
   *    （侧栏、弹层、菜单）的焦点才让给原生遍历。判据见 `onKeyDown` 与
   *    `isWithinComposerCard`。
   *
   * composition 事件仍走捕获（`:3180` 那条成文理由只对 composition 成立），见注册处。
   */
  const onKeyDown = (event: KeyboardEvent): void => {
    // ── #166 让路优先 ────────────────────────────────────────────────────────
    // 必须排在最前：放在 `isComposing`/`shown` 之后也"能用"，但那会让一次别人已认领
    // 的按键走进下面的焦点判定，读起来像本插件还在处理它。先声明立场再谈条件。
    if (shouldYieldKey(event)) return;
    if (event.isComposing) return;
    if (shown === null) return;
    // ── 焦点闸（本单放宽）────────────────────────────────────────────────────
    // 旧判据：activeElement 必须是输入框本体（textarea / contenteditable）。于是
    // 焦点一旦落在工具条上（Tab 从输入框跳去、或点过 + 之后焦点归还到触发器），
    // 这一键就整条让给原生焦点遍历 —— 幽灵还挂在屏幕上，Tab 却把焦点带走了，
    // 用户看到的是「按 Tab 不是补全」。
    // 新判据：幽灵在画时，Tab 归采纳，焦点导航让位：
    //  a) 输入框本体（同旧）；
    //  b) 同一张 composer 卡片内的任何控件（见 {@link isWithinComposerCard}）；
    //  c) 没有焦点（body / null）——幽灵在画而键盘还没进输入框，同样归采纳。
    // 卡片外（侧栏、弹层、菜单里的焦点）仍让给原生遍历：那些地方的 Tab 是导航。
    const focused = document.activeElement;
    const onEditable = (focused instanceof HTMLTextAreaElement)
      || (focused instanceof HTMLElement && focused.isContentEditable);
    if (onEditable) {
      if (!isComposerTarget(focused)) return;
    } else if (focused !== null && focused !== document.body) {
      if (!isWithinComposerCard(focused)) return;
    }
    const content = shown.content;
    // CAS 基线：这份 content **计算时**所用的草稿快照（文本 + 宿主 draftRev）。
    const base = shown.base;
    // ── 键位归属：一次按键最多归一个动作 ────────────────────────────────────
    // 表由 `bindingTableOfContent` 组（判据本体在 `accept-key.ts`），缺席的格子 = 这一帧
    // 该动作根本不接管任何键。`ownerOfKey` 按 `KEY_ACTION_PRIORITY`（采纳 → 逐词 → 换一条
    // → 关闭）取第一个命中的，于是「同键谁赢」第一次只有一处答案。
    //
    // 旧写法是三段散判据串在一块（regen 用 `settings.regenKey` 配、采纳用 `acceptKey` 配、
    // 逐词硬比 `event.code === 'ArrowRight'`），谁写在前面谁就赢。那有两个后果：
    //  ① `index.ts` 里那句注释「同键时采纳优先（Tab 永远采纳）」与执行顺序**相反**——
    //    regen 写在最前，实际是重出优先；
    //  ② 更糟的是非 llm 那一支：它命中 regen 键后直接 `return`，于是把写在它后面的
    //    采纳支整条挡死 ⇒ 用户在设置页把「换一条」设成 `Tab`，历史补全 / 停顿续写的
    //    `Tab` 采纳就**静默失效**。现在按优先级仲裁，同键时采纳赢，那条失效路径构造性消失。
    const table = bindingTableOfContent(content);
    const facts = keyFactsOf(event);
    const owner = ownerOfKey(table, facts);
    if (owner === null) {
      // 观测面（Gitea #168）：这一键**确实配过** regen，但被形态挡在表外 —— 与「根本没配这个键」
      // 是两件事，排查时必须分得开。这条留痕是那一支唯一的观测面。
      // ⚠️ 这里**绝不** `preventDefault` / `stopPropagation`：不执行动作就把键吞掉，
      // 副作用只是从「落到原生动作」变成「什么都不发生」，后者并不更安全，只是更难诊断。
      if (settings.regenEnabled && specMatches(facts, settings.regenKey) && content.kind !== 'llm') {
        traceOnce('regen-skipped', 'not-llm', ` kind=${content.kind}`);
      }
      return;
    }
    // ── 关闭幽灵（dismiss）──────────────────────────────────────────────────
    // 兑现提示行那句「Esc 关闭」：旧代码里**没有任何 Escape 分支**，那行字承诺的是一个
    // 不由本插件实现的键（`docs/keybinding-settings-design.md` §1.4-1）。
    // 零副作用：只藏浮层，**不写草稿、不 abort 在途生成**，下一个触发点照样重画。
    if (owner === 'dismiss') {
      event.preventDefault();
      event.stopPropagation();
      overlay.hide();
      setKeyHint(null);
      shown = null;
      traceOnce('ghost-dismissed', 'key', ` kind=${content.kind}`);
      return;
    }
    // ── 换一条（regen）──────────────────────────────────────────────────────
    // 能走到这里说明表里有 `regen` 这一格，而 `bindingTableFor` 只在 `llm` 形态且开关
    // 开着时才给（非 llm 的处置见上面那条留痕）。与采纳键不同，这一支在**真的要执行动作**
    // 时吞按键：否则 `Alt+G` 在某些宿主组合上会落到浏览器 / 系统的原生动作上（带 Alt 的
    // 菜单快捷键），那是用户没要的副作用。
    if (owner === 'regen') {
      event.preventDefault();
      event.stopPropagation();
      requestRegen(content, base);
      return;
    }
    // ── 忽略这条（forget，本单新增）────────────────────────────────────────
    // 排在最末（`KEY_ACTION_PRIORITY` 里也是最后一个）：这一格是本表里**代价最大**的动作
    // ——它会持久改变「以后补什么」，要用户去设置页才能恢复；而 dismiss 只关一次浮层。
    // 所以同键竞争时，任何别的动作都该赢。
    if (owner === 'forget') {
      event.preventDefault();
      event.stopPropagation();
      requestForget(content);
      return;
    }
    if (owner === 'accept') {
      // ── #38 采纳闸（整条）：只认终帧 ─────────────────────────────────────────
      // provisional 帧（宿主显式带 `final: false`）上**直接放弃**：不写一个字符。
      // 也**不吞按键**（不 preventDefault）——这一支等价于「此刻没有可采纳的幽灵」，
      // Tab 就此回到浏览器原生行为（插入制表符/移焦点），比「按了没反应」诚实。
      // 缺字段一律视为终帧（旧载荷行为逐字不变），判据见 accept-guard.ts 的 `gateAccept`。
      const gate = gateAccept(content.frame);
      if (!gate.allow) {
        traceOnce('accept-gate-tab', gate.reason,
          ` kind=${content.kind} ${frameHintFields(content.frame)}`
          + ` ghostChars=${acceptTarget(content).length} draftChars=${base.draft.length}`);
        // 帧闸拒绝时**不写**，但键仍然吞下：这一帧的 Tab 已经归幽灵（焦点闸上面刚
        // 判过「幽灵在画」），交还给原生焦点遍历就是「焦点跳走、幽灵还在」的那次报修。
        // 理由留在 trace 里，键位语义见 #38 与 docs/keybinding-settings-design.md。
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      traceClear('accept-gate-tab', null);
      // ── #166 方案 B1：同源闸（屏幕上的那句 vs 要写入的那句）──────────────────
      // 排在帧闸之后、`preventDefault` 与 CAS **之前**，理由与 #38 那条一模一样：
      // 判据不通过时这一下按键归回浏览器（不吞键、不写字），比「按了没反应」诚实。
      //
      // 它拦的场景是 #166 的正体：浮层画的 X 与槽里的 content Y 不是同一份时（第三方
      // 输入预测插件的候选被本插件整段覆盖、`overlay.current` 与 `shown` 错帧、自检
      // 之后又换了内容……），采纳 Y 就是把用户没看见的句子写进输入框。判据本体在
      // `accept-source.ts`（纯逻辑、零 DOM）；这里只负责在同一时点取两份值。
      //
      // ⚠️ 两条值必须来自**两条独立的路径**：`accepted` 由 `content` + `base.draft`
      // 推导，而「画的那句」从**节点上读回来**（`overlay.paintedText`）。拿 `shown.content`
      // 去比就是同义反复 —— 那是本站真踩过的一次（见 `paintedText` 的注释）。
      const accepted = buildFullAccept(content, base.draft);
      const source = acceptSourceVerdict({
        // ⚠️ 取**节点上真画出来的那段**（`paintedText`），不是内部状态 `shown.content`：
        // 后者与 `accepted` 同源推导，拿它比等于同义反复（#166 B1 的本意是校验
        // 「屏幕上的那句是不是我要写的那句」）。
        paintedText: overlay.paintedText,
        paintedContent: shown.content,
        accepted,
      });
      if (!source.allow) {
        traceOnce('tab-abandon', source.reason ?? 'unknown',
          ` kind=${content.kind} paintedChars=${source.paintedChars}`
          + ` acceptedChars=${source.acceptedChars} draftChars=${base.draft.length}`
          + ` ${frameHintFields(content.frame)}`);
        // 同源闸同上：不写、但吞键（理由与 #38 帧闸那条注释相同）。
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      traceClear('tab-abandon', null);
      event.preventDefault();
      event.stopPropagation();
      if (bound !== null) {
        // LLM 下一条建议：直接覆盖草稿（用户空草稿时按 Tab，本就无前缀）。
        // 历史补全：若草稿是斜杠命令整行（如 `/later +3m 我`），`full` 是历史
        // 里的「内容」部分（命令 `recordInput:false`，不含命令名+参数）。
        // 此时采纳必须把命令前缀一并回填，否则用户命令意图被破坏——只剩
        // 内容部分，需要重新键入 `/later +3m ` 才能执行。
        //
        // 读-改-写竞态（Gitea #4）：accepted 完全由 base.draft 推导，故写入前
        // 重读宿主快照并与 base 比对（有 draftRev 按版本号，没有则退化为内容
        // 等值，判据见 accept-guard.ts）。一旦漂移，说明用户在这两步之间又打
        // 了字——本次采纳**整段放弃**，一个字符都不写，新输入原样留在草稿里；
        // 幽灵照旧收掉（下一次 render 会按新草稿重新出建议）。
        // `accepted` 已在同源闸之前算好（同一个 `base.draft`，逐字等价）。
        const input = bound.input;
        const outcome = commitDraftIfPristine(
          base,
          readDraftSnapshot(input.state.getSnapshot()),
          () => { input.setDraft(accepted); },
        );
        if (!outcome.committed) {
          // #39：这条分支「判据在跑、留痕被摘空」了很久——CAS 放弃与采纳成功在观测上
          // 同形，用户报「按了 Tab 我打的字没了/没反应」时客户端无从分辨。补回一行，
          // 依旧**按理由变化才打**（同一次风暴里 rev 反复漂移不会刷屏）。
          // 只打字符数：采纳目标文本、草稿正文都不进日志。
          traceOnce('tab-abandon', outcome.reason ?? 'unknown',
            ` kind=${content.kind} acceptedChars=${accepted.length}`
            + ` baseDraftChars=${base.draft.length} baseRev=${String(base.rev)}`
            + ` ${frameHintFields(content.frame)}`);
        } else {
          traceClear('tab-abandon', null);
        }
      }
      overlay.hide();
      setKeyHint(null);
      shown = null;
      return;
    }
    // 逐词采纳：裸右方向键、光标位于草稿末尾时每次前进一个分词片段。
    // 其余情况一律不拦截（保留浏览器光标移动/焦点行为）；草稿与建议原文
    // 字面分歧（归一化等价但字符不同）时也不劫持，避免拼接出重复片段。
    // 历史补全下若草稿是斜杠命令整行（如 `/later +3m 我`），命令名+参数段
    // 不在候选 `full` 里，要用剥前缀后的 contentDraft 做前缀匹配；采纳后
    // 把命令前缀段（含时间参数）一并保留，避免命令意图被破坏。
    // ── 逐词采纳（word）──────────────────────────────────────────────────────
    // 旧写法在这里硬比 `event.code === 'ArrowRight'` 加四个修饰键取反，既不认设置项
    // （`wordAcceptKey`）也**没有形态判据**：`llm` 形态按裸 `→` 之所以不吃字，靠的是
    // #166 同源闸把 `accepted.endsWith(painted)` 判否——巧合，不是结构。
    // 现在键面与形态都由 `bindingTableFor` 决定（`word` 只在 `history`/`inline` 进表，
    // 开关关掉同样不给这一格），这里只问归属。
    if (owner === 'word') {
      const ta = focused;
      const full = acceptTarget(content);
      // ── #38 采纳闸（逐词）：只认终帧 ─────────────────────────────────────────
      // 与整条采纳同一条判据，放在所有会吞按键的动作**之前**：provisional 帧上
      // `→` 回到原生的光标移动，一个字符都不写。
      const wordGate = gateAccept(content.frame);
      if (!wordGate.allow) {
        traceOnce('accept-gate-word', wordGate.reason,
          ` kind=${content.kind} ${frameHintFields(content.frame)}`
          + ` ghostChars=${full.length} draftChars=${base.draft.length}`);
        return;
      }
      traceClear('accept-gate-word', null);
      // 光标必须在草稿末尾：textarea 用 selectionStart/End，contenteditable
      // 用 Selection API（caretAtComposerEnd 统一两代）。
      if (!caretAtComposerEnd(ta)) return;
      const matchBase = wordMatchBase(content, base.draft);
      if (!full.startsWith(matchBase) || matchBase.length >= full.length) return;
      const chunk = nextAcceptChunk(full.slice(matchBase.length));
      if (chunk === '') return;
      // ── #166 方案 B1：逐词路径同一条同源闸 ──────────────────────────────────
      // 同一个道理，且这一支的**新增字符**（`chunk`）同样可能来自一条屏幕上看不见的
      // 后缀，所以它必须过**同一道闸**（一处判据，禁止两份拼写）——但过的是同一道闸的
      // **逐词粒度**：`mode: 'chunk'` 判的是「这次写进去的那段是不是屏幕上那句的前缀」。
      //
      // ⚠️ 这里原本写的是「`buildWordAccept(...)` 的结果必然以 `full` 收尾」，那是**假前提**
      // （它只以 `chunk` 收尾，见 `accept-guard.ts:188`），于是整条后缀永远对不上
      // `endsWith` ⇒ 每次按 `→` 都被判 `painted-mismatch`、一个字符都不写（Gitea #185）。
      // 关系是成立的：`full = prefix + suffix`，`chunk` 取自 `full.slice(matchBase.length)`，
      // 而浮层画的正是 `suffix` ⇒ `chunk` 必然是 `paintedText` 的前缀。
      const accepted = buildWordAccept(content, base.draft, matchBase, chunk);
      const wordSource = acceptSourceVerdict({
        paintedText: overlay.paintedText,
        paintedContent: shown.content,
        accepted,
        mode: 'chunk',
        chunk,
      });
      if (!wordSource.allow) {
        traceOnce('word-abandon', wordSource.reason ?? 'unknown',
          ` kind=${content.kind} chunkChars=${chunk.length}`
          + ` paintedChars=${wordSource.paintedChars} acceptedChars=${wordSource.acceptedChars}`
          + ` draftChars=${base.draft.length} ${frameHintFields(content.frame)}`);
        return;
      }
      traceClear('word-abandon', null);
      event.preventDefault();
      event.stopPropagation();
      if (bound !== null) {
        // 与整条采纳同一条 CAS 判据（#4）：草稿在计算与写入之间被改过就放弃，
        // 不写任何字符，并收掉幽灵。
        const input = bound.input;
        const outcome = commitDraftIfPristine(
          base,
          readDraftSnapshot(input.state.getSnapshot()),
          () => { input.setDraft(accepted); },
        );
        if (!outcome.committed) {
          // #39：与整条采纳同款留痕（此前这里也是一支空块——判据在跑、输出被摘空）。
          traceOnce('word-abandon', outcome.reason ?? 'unknown',
            ` kind=${content.kind} chunkChars=${chunk.length} acceptedChars=${accepted.length}`
            + ` baseDraftChars=${base.draft.length} baseRev=${String(base.rev)}`
            + ` ${frameHintFields(content.frame)}`);
          overlay.hide();
          setKeyHint(null);
          shown = null;
          return;
        }
        traceClear('word-abandon', null);
      }
      if (wordAcceptSettled(content, accepted)) {
        overlay.hide();
        setKeyHint(null);
        shown = null;
      }
    }
  };

  ctx.effect(() => {
      // 订阅：会话列表（切换信号）、会话快照、输入草稿、投影值。
    let unsubs: Array<() => void> = [];
    let deferredRenders: Array<ReturnType<typeof setTimeout>> = [];
    const scheduleDeferredRenders = (): void => {
      for (const t of deferredRenders) clearTimeout(t);
      // React 提交会话视图晚于 list store 更新：rebind 时 composer 可能尚未
      // 挂载，show() 会找不到编辑器；错峰补渲染覆盖这个竞态（幽灵显示后
      // 幂等，重复渲染无副作用）。
      //
      // #38：增长期间让路。这三个定时器的职责只有「覆盖挂载竞态」；幽灵既然已经画在
      // 屏幕上、又正处在一枚同代增长的帧流里，补渲染就只是把同一段文本再重画一遍
      // （顺带把 ghostContent 缓存之外的 render 全链跑一次）。判据在
      // {@link shouldSkipDeferredRepaint}，跳过次数进 tally。
      deferredRenders = [60, 300, 900].map((ms) => setTimeout(() => {
        if (shouldSkipDeferredRepaint({ painted: overlay.isPainted, growing: overlay.growing })) {
          deferredRepaintSkips += 1;
          traceOnce('deferred-repaint', 'growth-streak',
            ` skipped=${deferredRepaintSkips} paints=growth:${overlay.paints.growth}`
            + `/remeasure:${overlay.paints.remeasure}/rebuild:${overlay.paints.rebuild}`);
          return;
        }
        traceClear('deferred-repaint', null);
        renderTraced('other');
      }, ms));
    };
    /**
     * 退订当前 `bound` 的三条 store 订阅并按当前 `bound` 重新订阅。
     *
     * 单一出口：`rebind()` 与 `resolve()` 的换绑路径都走这里，`unsubs` 因此始终与
     * `bound` 一一对应（旧实现里 resolve 换绑不重订阅，旧会话订阅会一直挂着）。
     */
    const subscribeBound = (): void => {
      for (const un of unsubs) un();
      unsubs = [];
      if (bound === null) return;
      // 回调里不能直接读 bound：它是可重新赋值的闭包变量，TS 无法把
      // 「if (bound === null) return」的收窄带到异步回调里 ⇒ 先抓一份局部常量。
      const b = bound;
      unsubs.push(
        b.session.subscribe(() => {
          // 回合结束边沿（running: true → false）就是"该开流了"的信号。
          // 生成是宿主在 turn/end 触发的，客户端拿不到回合号，但拿得到这个边沿
          // ⇒ 零往返、零落盘。（不选"常驻一条流"：要为每个会话养一条跨回合存活的
          //  sink，还得处理僵尸流与在途旧帧；不选"宿主发开始信号"：settings 面发一个
          //  信号 = 一次整档重写，实测 writeMs 361–2260ms，反而把首帧推后。）
          const running = (b.session.getSnapshot() as { running?: boolean }).running === true;
          if (lastRunning && !running && settings.streamingDelivery) {
            const id = currentSessionIdOf(sessions.list.getSnapshot());
            if (id !== undefined) ghostStream.open(id);
          }
          lastRunning = running;
          renderTraced('session');
        }),
        b.input.state.subscribe(() => {
          // 用户改草稿 = 这一帧之后都不该再显示 ⇒ 撤帧。**用 dispose 不用 abort**
          // （实测 abort 会在迭代里抛一次异常再被吞，留下一条看起来像失败的痕迹）。
          if (readDraftSnapshot(b.input.state.getSnapshot()).draft.trim() !== '') ghostStream.close('draft-changed');
          renderTraced('input');
        }),
        bound.projectionFace.subscribe(() => renderTraced('face')),
      );
    };
    const rebind = (knownId?: string | undefined): void => {
      // 先摘钩子：resolve() 换绑时它本会重订阅，而下面无条件再调一次，两次会
      // 「订完立刻退」空转一遍；这里由 rebind 独占重订阅。
      const hook = resubscribeBound;
      resubscribeBound = null;
      try {
        resolve(knownId ?? currentSessionIdOf(sessions.list.getSnapshot()));
      } finally {
        resubscribeBound = hook;
      }
      subscribeBound();
      scheduleDeferredRenders();
    };
    resubscribeBound = subscribeBound;
    rebind();
    renderTraced('other'); // 初始渲染：不依赖订阅触发（修复：会话打开即检查幽灵）
    // 历史环的拉取在 resolve() 绑定成功处统一发起（冷启动经上面的 rebind），
    // 这里不再补发——旧的「初始化时拉一次」在会话尚未就绪时必然落空。
    const onList = (): void => {
      // 会话切换（mainView 保有者变化）→ 重绑订阅（resolve 内即发起 pull）；否则仅渲染。
      const id = currentSessionIdOf(sessions.list.getSnapshot());
      if (id !== lastSessionId) rebind(id);
      renderTraced('other');
    };
    const unList = sessions.list.subscribe(onList);
    // IME 组词抑制：**捕获**监听（编辑器内组合事件会冒泡到 window）。组词开始
    // 立即隐藏幽灵；结束（候选上屏）后按已提交草稿重新渲染。
    //
    // ⚠️ 这条捕获标记只对 **composition** 成立，别拿它给 keydown 背书（Gitea #166 证据 2）。
    // composition 事件在某些 IME/宿主组合上会在编辑器内被 `stopPropagation` 截住，
    // 而「组词期间不许画幽灵」是**我们自己的状态**，必须在最外层确知——晚了就是一帧
    // 组词文本被当成草稿画上灰字。keydown 相反：它要**让路**，所以走冒泡（见下）。
    const onCompositionStart = (): void => {
      composing = true;
      renderTraced('other');
    };
    const onCompositionEnd = (): void => {
      composing = false;
      renderTraced('other');
    };
    // ── Gitea #166 方案 A：keydown 从 window **捕获**改到 window **冒泡** ──────
    //
    // 旧的 `addEventListener('keydown', onKeyDown, true)` 让本插件跑在宿主与所有
    // 其它插件之前，且当时全仓没有 `defaultPrevented` 判据 ⇒ 第三方输入预测弹层
    // 刚把候选「认领」走，Tab 照样被本插件抢去采纳自己槽里那条，整段覆盖输入框。
    //
    // 改到冒泡后：事件先经宿主 composer 与其它插件的 target/bubble 处理器，本处理器
    // 最后跑（此时 `defaultPrevented` 才有意义，见 `onKeyDown` 第一句）。
    // 冒泡按「由内向外」传递，诉求是「按内层 owner → 外层插件」的顺序，冒泡正是那个顺序；
    // 注册在 window 而不是编辑器节点上，是因为编辑器节点会被宿主重建（引用会漂）；
    // window 直接子级的 `stopPropagation` 会**先于**本处理器挡住它。这就是本改动
    // 唯一的高风险面，已由 `scripts/tab-ownership-smoke.ts` 的 C/D 段逐条实测。
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('compositionstart', onCompositionStart, true);
    window.addEventListener('compositionend', onCompositionEnd, true);
    return () => {
      unList();
      for (const un of unsubs) un();
      unsubs = [];
      resubscribeBound = null;
      for (const t of deferredRenders) clearTimeout(t);
      if (pullRetryTimer !== null) clearTimeout(pullRetryTimer);
      pullRetryTimer = null;
      pendingPull = null;
      clearInlineTimer();
      // 计时器句柄已清，策略状态必须同步归零：留着旧 ticket 会让重绑后的第一帧
      // 把「同键观察」判成 skip，于是再也不 armed。
      armState = initialInlineArmState();
      // 留痕闸门同样归零：重绑后第一条 cancel 必须能再打出一行（否则跨会话的同理由
      // 会被上一轮的 last 吃掉，现场看不到）。
      traceClear('inline-arm-cancel', null);
      traceClear('form-hold', null);
      traceClear('deferred-repaint', null);
      // ⚠️ 第三个参数必须与注册处**逐字一致**：`removeEventListener` 只按
      // (type, listener, capture标志) 匹配，标志不同的移除是**静默空操作**。
      // 这里少了 `true` 的话冒泡监听会一直挂着（路由切换后重复消费同一个键）。
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('compositionstart', onCompositionStart, true);
      window.removeEventListener('compositionend', onCompositionEnd, true);
      overlay.dispose();
    };
  }, 'dsh-suggest-ghost: composer ghost render');

  // 设置界面：往 `settings.section` 注册一个**独立设置页**。
  //
  // 槽位名必须是宿主真实存在的那个：`settings.section`（`kind: 'list'`、
  // `scope: 'root'`，每个 list entry 一页设置）。注册项靠 `id` 作导航标识、
  // `order` 定位置、`label` 出导航文案。
  //
  // **不要用 `settings.plugin.item`**：那个名字在 DSH 0.1.7-rc.2 与 0.2.0-rc.2
  // 里都不存在（全仓 grep 零命中）。往不存在的槽位注册不会报错，只是永远没人
  // 消费——表现为「服务都拿到了、注册也执行了、界面就是不画」，极难排查。
  // 宿主实际提供的相关槽位是 `settings.section` / `settings.plugins` /
  // `settings.plugins.tab` / `settings.general.item`。
  //
  // `label` 传 thunk：宿主每次投影都会重读，语言切换后无需重新注册。文案走本文件
  // 的 SECTION_LABELS + locale 快照（`sectionLabel()`），不依赖 locale/ 资源文件
  // ——`settings.section` 的 `label` 是普通函数，不是内核 locale 目录查找。

  // 插件详情页卡片（0.1.7+ / 0.2.0+）：configForms 表单 + `plugins.bundle.config` 卡片。
  // 寻址键是条目 id（`cordis.patch.yml` 的 `id: suggest-ghost`），不是 settings namespace。
  // 注意：configForms 不在顶层 inject，用嵌套 ctx.inject 按需等待（与 later 插件一致）。
  // 必须在提前返回之前注册，否则 remote.settings 缺失时卡片不会显示。
  const ENTRY_ID = 'suggest-ghost';
  // 官方同源模型目录：两个入口（详情页 / 设置页）**共用同一份绑定**，
  // 端点按代次能力选（`remote.models.catalog` ↔ `remote.session.modelCatalog`），见函数头。
  const catalog = bindModelCatalog(ctx);

  // 必须用 ctx.slots（不是 ctx.get('slots')），两者在 0.2.0 中是不同的对象。
  // later 插件直接用 ctx.slots.inject / ctx.slots.register 才能正确注册到宿主。
  // key 必须是**插件包名**（dsh-suggest-ghost）：宿主按
  // `ledger.bundles.has(pkg.name)` 判断是否渲染配置区，
  // key 不匹配 → configured=false → 卡片静默不渲染。
  // 寻址键（entryId）只用于 configForms.get()，与此无关。
  if ((ctx as any).slots !== undefined) {
    ctx.inject(['configForms'], () => {
      const forms = ctx.get('configForms') as any;
      if (forms === undefined || typeof forms.get !== 'function' || typeof forms.whileServed !== 'function') return;
      const formScope = forms.get(ENTRY_ID);
      ctx.effect(
        () =>
          forms.whileServed([ENTRY_ID], () =>
            (ctx as any).slots.inject('plugins.bundle.config', () =>
              (ctx as any).slots.register({
                name: 'plugins.bundle.config',
                key: 'dsh-suggest-ghost',
                locale: 'dsh-suggest-ghost',
                // ⚠️ 两个入口（详情页 / 设置对话框）必须传同样的一组目录能力：
                // 只给其中一个传过 ⇒ 另一个入口会静默退回 HTTP 目录（此前详情页就是这样，
                // 表现为"档位永远文本框，而且连诊断都不显示"）。
                inject: () => ({
                  scope: formScope, locale, surface: 'detail' as const,
                  // #227 续：当前会话目录（`_push` 带下来的）。返回 null = 说不出（卡片隐按钮）。
                  currentSessionCwd: () => {
                    // 每次被调用都可能是一次渲染；`requestSessionCwd` 内部按会话去重。
                    requestSessionCwd();
                    return settings.sessionCwd ?? null;
                  },
                  ...catalog,
                }),
              }, SuggestGhostCard),
            ),
          ),
        'dsh-suggest-ghost: plugins-page card',
      );
    });
  }

  // 设置对话框中的设置页：默认不显示，由插件详情页的开关控制。
  // 开关状态存储在 localStorage 中，key 为 'dsh-suggest-ghost:show-settings-section'。
  // ── 键位提示的槽位注册（Gitea #157）──
  //
  // **必须在下面那些早退之前**：它们只和设置卡片有关，而提示行是无条件要显示的。
  //
  // ## 为什么是 `conversation.input.overlay` 而不是 `conversation.input.dock`
  //
  // 先试过 `dock`（宿主自己的 QueueDock / TodoDock 也在那里），实测定性不对：
  //  - `dock` 是 `composerStack` 里的**真实 flex 子项**，会给提示行一个独立行位；
  //  - 但它原本的语义是「**任务状态区**」（待办清单、排队消息），用户看到的效果是
  //    「排队消息旁边多了一行没人认领的灰字」，而且宽屏下还要自己算宽度才能与卡片对齐。
  //
  // `overlay` 则天然合适，宿主源码里它是：
  //
  //     <div className={overlayAnchor} data-composer-overlay>
  //       {renderSlot("conversation.input.overlay", {})}
  //     </div>
  //
  // 而 `.overlayAnchor{position:absolute;inset:0 0 auto;height:0}` —— **零高度的
  // 绝对定位锚点**，挂在输入卡片顶部、不参与布局:
  //  - 不占垂直空间（不是 flex 子项，`gap` 也不会为它留位）；
  //  - 横向自动卡片的宽度（父级就是卡片），不需要自己算 --dsh-composer-card-max-width；
  //  - 不与对话正文相交（它在卡片边界内）。
  //
  // 唯一的活是**纵向**：锚点高度为 0，提示行要往上提一行，才不会压在卡片第一行草稿上。
  // 这由组件自己的 `position:absolute; bottom:100%` 完成 —— 一行 CSS，不是几何计算。
  if ((ctx as any).slots !== undefined) {
    const disposeKeyHint = (ctx as any).slots.inject('conversation.input.overlay', () =>
      (ctx as any).slots.register({
        name: 'conversation.input.overlay',
        id: 'suggest-ghost-keyhint',
        // 参考实现（dsh-input-assist）在同一槽位用 200；取相近量级，
        // 保证排在别人的输入区浮层之后/之前有可调余量。
        order: 200,
        // 组件只读这一个 thunk；`subscribe` 让「幽灵出现/消失」能推动重渲染。
        inject: () => ({
          keyHintNow,
          subscribe: (fn: () => void) => {
            keyHintSubs.add(fn);
            return () => { keyHintSubs.delete(fn); };
          },
        }),
      }, KeyHintBarSlot),
    );
    ctx.effect(() => disposeKeyHint, 'dsh-suggest-ghost: input overlay key hint');
    // #165：失败指示注册在**同一条槽位**上，`id` / `order` 与键位提示错开。
    // ⚠️ 下一句原先写的是「两者互斥是结构性的，天然不会叠在一起」——已被真 Chromium
    // 截图证伪（Gitea #212）：两者都是 `top:0`，而提示行曾在「没有幽灵」的帧里残留，
    // 于是两行小字叠成一行。互斥靠的是 `render()` 在每条「本帧没有幽灵」的早退里清掉
    // 提示行，不靠槽位顺序，也不是天然成立。用不同 id 只是让 DOM 里可分辨。
    const disposeFailureNote = (ctx as any).slots.inject('conversation.input.overlay', () =>
      (ctx as any).slots.register({
        name: 'conversation.input.overlay',
        id: 'suggest-ghost-failure-note',
        // 键位提示是 200；失败指示排在它之前（更靠锚点内侧），即使两者同时在场
        // 也不会互相覆盖（两者都是 `top:0`，所以顺序只影响无障碍读取次序）。
        order: 199,
        inject: () => ({
          failureNow,
          subscribe: subscribeFailure,
          // 语言随帧现读：与键位提示同规，改界面语言后下一次推送就是新文案。
          get lang() { return activeLang(); },
        }),
      }, FailureNote),
    );
    ctx.effect(() => disposeFailureNote, 'dsh-suggest-ghost: input overlay failure note');
  }

  /**
   * #227 续：让宿主把这个会话的目录送下来（应答走既有的 `_push.sessionCwd`）。
   *
   * ## 为什么卡片要「问一次」而不是等推送
   * `sessionCwd` 随 `statePushOf` 播报，而后者只在**有会话活动**时发生（pull / 回合结束）。
   * 用户常常是在别处打开插件详情页配这一项 —— 那时没有任何会话活动，卡片永远等不到值，
   * 「加入当前项目」按钮就画不出来（真宿主实测：`hasAddBtn: false`）。
   *
   * ## 节流与去重
   * 卡片每次渲染都会调 `currentSessionCwd()`，不节流就是每个帧一次 settings 写
   * （`_ops` 会落进 profile 文档）。这里按**会话 id** 去重：问过就不再问，
   * 直到那个会话换掉。宿主那边没会话时答 `null`，卡片据此隐按钮，不会反复问。
   */
  let locateAskedFor: string | null = null;
  /** `locate` 的 rev 计数（与 `_ops` 其它写入共用通道；宿主不去重，各记各的）。 */
  let locateRev = 0;
  const requestSessionCwd = (): void => {
    const sessionId = currentSessionIdOf(sessions.list.getSnapshot());
    if (sessionId === undefined || sessionId === locateAskedFor) return;
    locateAskedFor = sessionId;
    locateRev += 1;
    void writeOps(
      JSON.stringify({ rev: locateRev, ops: [{ op: 'locate', sessionId }] }),
      'pull',
    );
  };

  const remoteForCard = remoteOf(ctx);
  if ((ctx as any).slots === undefined || remoteForCard?.settings === undefined) return;

  const SHOW_SETTINGS_KEY = 'dsh-suggest-ghost:show-settings-section';
  const showSettingsSection = typeof localStorage !== 'undefined' && localStorage.getItem(SHOW_SETTINGS_KEY) === 'true';

  if (!showSettingsSection) return;

  // scope **只建一次**并挂在注册表上：
  //  - 在 `inject` 里现建会让每次渲染都换一个新 scope（新的事件订阅 + 空快照），
  //    卡片拿到的永远是 `status: 'loading'`；
  //  - 生命周期由槽位 disposer 负责（卸载时退订），与卡片的订阅互不干扰。
  const cardScope = remoteSettingsScope(remoteForCard, SETTINGS_NAMESPACE);
  const disposeSection = (ctx as any).slots.inject('settings.section', () => (ctx as any).slots.register({
    name: 'settings.section',
    // 自有 id：用宿主没有的 id 才会「并排新增一页」，复用宿主 id 会顶掉那一页。
    id: SETTINGS_SECTION_ID,
    order: 40,
    label: () => sectionLabel(locale),
    // 卡片只依赖 scope 的 get/subscribe/set 三个成员（见 settings-card.tsx 的
    // PluginSettingsScope），这里用 remote.settings 适配出同形状的最小面：
    // 0.1.7 已无 settingsScope 服务，而卡片逻辑（读快照 / 订阅变更 / 写字段）
    // 与代次无关，不必改卡片本体。
    inject: () => ({
      scope: cardScope, locale, surface: 'settings' as const,
      // 同详情页那一处：两个入口必须传同一组能力（否则一个入口有按钮、另一个没有）。
      currentSessionCwd: () => {
                    // 每次被调用都可能是一次渲染；`requestSessionCwd` 内部按会话去重。
                    requestSessionCwd();
                    return settings.sessionCwd ?? null;
                  },
      ...catalog,
    }),
  }, SuggestGhostCard));
  if (typeof disposeSection === 'function') {
    ctx.effect(() => () => {
      disposeSection();
      cardScope.dispose();
    });
  }
}

/**
 * 把 `remote.settings` 适配成设置卡片要用的 scope 最小面（store 形状：
 * getSnapshot / subscribe / set）。
 *
 * 这是 0.1.7 的替代品：旧 `settingsScope.bind({namespace})` 返回的对象直接给
 * `SuggestGhostCard`。**形状以卡片的实际调用为准**（settings-card.tsx）：
 *  - getSnapshot：返回 {@link ScopeSnapshot} **信封**（`status` / `value` /
 *    `writable`），引用稳定——卡片拿它当 `useState` 初值，返回新对象会每次订阅
 *    都重渲染；
 *  - subscribe：内核转发 `settings/document-updated` 事件即通知（回调不传参，
 *    调用方重读快照）；
 *  - set：经 `mutate` 写单个 volatile 字段，返回 Promise 供卡片 `await`。
 *
 * ⚠️ **信封而非裸值**：卡片读的是 `snap.status` / `snap.value` / `snap.writable`，
 * 直接返回 `entry.value` 会让 `status` 恒 undefined、`writable` 恒 falsy——表现为
 * 设置页所有控件虽渲染但显示「当前部署不可写（内存模式）」、保存必然失败。
 * 两边都标注成 `Record<string, unknown>`（索引签名把两种形状都吞了），所以
 * TypeScript 不会替你发现这个错配，改动此处务必对照卡片源码。
 */
function remoteSettingsScope(
  remote: RemoteLike,
  ns: string,
): PluginSettingsScope<ScopeSnapshot> {
  // 快照引用稳定：只在 describe 真正拿到新 revision 时整体替换。
  let snapshot: ScopeSnapshot = { status: 'loading', value: {}, writable: false };
  let revision = -1;
  const listeners: Array<() => void> = [];
  let disposed = false;

  const notify = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // 单个订阅者抛错不牵连其余（与内核 store 的订阅语义一致）。
      }
    }
  };

  const readValue = (): void => {
    void (async () => {
      if (disposed) return;
      try {
        const described = await remote.settings?.describe();
        const doc = unwrapSettingsDoc(described);
        const entry = (doc?.namespaces ?? []).find((row) => row.ns === ns);
        if (entry === undefined) return;
        const rev = typeof entry.revision === 'number' ? entry.revision : 0;
        if (rev === revision) return;
        revision = rev;
        snapshot = {
          status: 'ready',
          value: (entry.value ?? {}) as Record<string, unknown>,
          // `writable` 是 describe() 的**外层**字段（整个设置文档可否写），
          // 不是命名空间条目的字段。缺省视为可写（旧宿主不带该字段）。
          writable: doc?.writable !== false,
        };
        notify();
      } catch {
        // 后端未就绪时保留现值，等下一个事件或调用方重试。
      }
    })();
  };

  // 启动即读一次（卡片 mount 时就能拿到真值，不必等首个事件）。
  readValue();
  // 此后由内核转发的设置变更事件驱动——**无轮询**。`$on` 返回的 disposer 归
  // `dispose()` 管（scope 与订阅者是多对一：单个订阅者退订不销毁 scope）。
  // 同 applySettings：只认本命名空间的文档更新，别的条目写入不打到这里（省一次
  // describe 往返，也断掉「describe 内 emit → 再 describe」的喂火环）。
  const offUpdated = remote.$on?.('settings/document-updated', (...args: unknown[]) => {
    const evNs = typeof args[0] === 'string' ? args[0] : undefined;
    if (evNs !== undefined && evNs !== ns) return;
    readValue();
  });

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.push(listener);
      // 退订**只移除这一个监听者**，绝不销毁 scope 本身。
      //
      // 踩过的坑：这里原本在退订时销毁了 scope（停掉其变更订阅），结果 React 卸载卡片时
      // （StrictMode 的挂载→卸载→再挂载、或用户切走设置页）scope 会永久失效，
      // `getSnapshot()` 永远停在 `status: 'loading'`、初始空值上——表现为所有控件
      // 都渲染成「当前部署不可写（内存模式）」且不显示任何真实取值。
      // scope 与订阅者是多对一关系，退订一个订阅者无权销毁它。
      return () => {
        const i = listeners.indexOf(listener);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
    set: async (key, next) => {
      const svc = remote.settings;
      if (svc === undefined) return;
      // 冲突重试 + 退避 + **失败必须可见**（2026-10-23 修复：旧实现是「单次 mutate + 空
      // catch」，在宿主每秒数笔 `_push`/`_hot`/`_ops` 写顶 revision 的现实下几乎必然冲突，
      // 而失败被静默吞掉——现场证据：用户把「最少输入字符」改成 3，profile 里始终没有这个
      // 键，用户以为生效了）。每轮用**最新** revision（闭包变量由 document-updated 事件
      // 刷新），冲突按 `_ops` 写同款预算与退避重试（`opsConflictRetryAllowed` /
      // `opsConflictBackoffMs`，边界只有一份）；非冲突拒绝与预算耗尽都 warn——
      // 设置保存是低频显式动作，「没存上」必须让用户看见，不许静默。
      for (let attempt = 0; ; attempt += 1) {
        const expected = revision < 0 ? 0 : revision;
        let landedOk = true;
        let refusal: { code: string | undefined; message: string | undefined } | null = null;
        try {
          const mutated = await svc.mutate(ns, [{ op: 'set', path: [key], value: next }], expected);
          const outcome = unwrapMutateResult(mutated);
          if (outcome.ok === false) {
            landedOk = false;
            refusal = { code: outcome.code, message: outcome.message };
          }
        } catch (error) {
          landedOk = false;
          refusal = readRejection(error);
        }
        if (landedOk) {
          readValue();
          return;
        }
        if (refusal !== null && !isConflictRefusal(refusal.code, refusal.message)) {
          console.warn(`[suggest-ghost] settings save refused: key=${key} code=${String(refusal.code)} message=${String(refusal.message).slice(0, 140)}`);
          return;
        }
        if (!opsConflictRetryAllowed(attempt)) {
          console.warn(`[suggest-ghost] settings save conflict retries exhausted: key=${key} expectedRevision=${String(expected)} — 设置未持久化，请重试`);
          return;
        }
        await new Promise<void>((resolve) => {
          setTimeout(resolve, opsConflictBackoffMs(attempt));
        });
      }
    },
    dispose: () => {
      disposed = true;
      offUpdated?.();
      listeners.length = 0;
    },
  };
}

function apply(ctx: Context): void {
  applyInner(ctx);
}

/**
 * 建议格（`_push`）的**读侧工作量计数**（Gitea #54）。
 *
 * ## 为什么要有它
 *
 * #36 建议 2 把 `_push` 拆成两格之后，唯一还没被行为侧证过的收益就是：
 * 「一次纯热度变化不该让建议格重新解析一遍、重跑一遍帧判据、动一次帧台账、
 * 换一次建议对象引用」。这句话要能被**证伪**，就得有个可数的东西。
 *
 * ## 为什么不能用 `renderHits`
 *
 * 幽灵内容的重算缓存条件是 `(draft, settingsEpoch, composing, running, currentId)` 全等，
 * 而热度列表与历史环**本来就参与**候选排序（`computeGhostContent` 的 history 分支与打分），
 * 所以热度一变 ⇒ `configValuesEqual` 为假 ⇒ `settingsEpoch++` ⇒ 缓存失效 ⇒ 幽灵重算。
 * **那是语义上正确的行为**，不是缺陷。用它当证据就会把「正确的重算」和「不该发生的重复解析」
 * 混成一团（这条口径 lead 在 #41 与 CHANGELOG 上公开更正过）。
 *
 * ## 三条设计约束
 *
 *  1. **只增不减**：断言比较的是差值（before/after），不是绝对值；重启页面才归零。
 *  2. **计数器打在决策分支上，不打在结果上**：`parses` 只在 `pushCellChanged` 那一支加，
 *     `frameRuns` 只在真的调用 `resolvePayloadFrames` 那一支加。改判据语义做不到「顺手」
 *     把计数加对——这正是可证伪性的来源。
 *  3. **留痕只打次数与原因，不打正文**（与 `#39` 的隐私口径一致，见 `traceOnce`）。
 *
 * `cellSkips` = 文档 revision 变了、但 `_push` 原文逐字没变的那几次——
 * 现场形态就是「只有热度格 `_hot` 在动」。
 */
export const pushCellStats = {
  /** 走进解析段的次数（`rev !== lastRevision` 之后、按格判重之前）。 */
  applies: 0,
  /** 真的对 `_push` 做了 `JSON.parse` 的次数。 */
  parses: 0,
  /** 真的重跑 `resolvePayloadFrames`（含读写帧台账）的次数。 */
  frameRuns: 0,
  /** 建议格原文未变 ⇒ 整段跳过解析与帧判定的次数。 */
  cellSkips: 0,
  /**
   * 建议对象的**引用**被换掉的次数。
   *
   * 这一条才配得上「不换建议对象引用」那句收益：`parses` 归零只证明没重新 parse，
   * 引用没换才是「下游拿到的还是同一个对象」（`ghostContent` 的缓存与 `saveToCache`
   * 都按引用读它）。判据是一次纯读比较，不动任何决策分支。
   */
  suggestionRefSwaps: 0,
  /**
   * 一条建议**因为归属不是当前会话**而被隐藏的次数（#56 的观测点）。
   *
   * 这条计数存在的唯一理由：载荷里**可以**带着别的会话的建议（`suggestionFieldsFor` 的
   * 既设计），而 #56 之后它更常出现——未判定的残留就是「归属还没判」的那一种。要让
   * 「B 在场时隐藏 A 的残留、切回 A 立即可用」这条**可断言**，就得有个能数的东西；
   * 只读 `settings.suggestionSessionId` 与 `currentId` 的关系，不改判据。
   *
   * 与 `llmGhostOffered` 配对读：一场「带归属别的会话的建议」应当是
   * `ownerHidden +1 且 llmGhostOffered +0`；切到那个会话之后应当反过来。
   */
  ownerHidden: 0,
  /** 建议格真的产出一条可显示的 LLM 幽灵的次数（`ownerHidden` 的反向观测点）。 */
  llmGhostOffered: 0,
};

export { apply, inject, name };
