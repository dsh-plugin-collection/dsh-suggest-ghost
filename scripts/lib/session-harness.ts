/**
 * 冒烟台架：把 0.3.0 起拆开的会话创建，补回 0.2 时代那个 `sessions.create(id, options)`。
 *
 * ## 为什么需要它
 *
 * `@deepseek-ai/dsh-session` 在 **0.3.0** 起就不再导出 `Session` / `SessionStore` /
 * `SessionPreparation`——实现搬去了新包 `@deepseek-ai/dsh-session-store`，而创建会话的
 * 入口也从「一个同步的 `create`」拆成三步（实测 0.3.0-rc.1 / rc.5 / 0.4.0-alpha.1 三棵树
 * 都是这个形状）：
 *
 * | 0.2.0-rc.2（本仓 devDeps 原先钉的那一代） | 0.3.0 起 |
 * |---|---|
 * | `store.create(id, { meta })`：同步，内部 `prepare` + `enter` + `announce` | `store.prepare(data, { mode })` → `store.enter(session)` → `store.announce(session)` |
 * | header 由 `create` 按 `meta` 拼 | `data` 要调用方自己给：`ArraySessionData(checkSessionLog(...), sessionDataService)` |
 *
 * 冒烟脚本里有 **20 处** `sessions.create(<id>, { meta: { cwd } })`，形状完全一致
 * （没有 seed 事件、没有 `eventState`、没有 `inheritedEventCount`）。与其在 20 处各写一遍
 * 三步走，不如在本文件里把那一步补回去：脚本侧只把 `new SessionStore(root)` 换成
 * `installSessionStore(root)`，调用点一行不动。
 *
 * ## 它复刻了什么、没复刻什么
 *
 * **复刻**：卸载语义。旧 `create` 是
 * `ctx.effect(function* () { yield this.enter(session); this.announce(session); })`，
 * 这里同样把 `enter` 的 disposer 交给 `root.effect`，于是 fiber 卸载时会话跟着拆
 * （`root-context-smoke` / `unload-settle-smoke` 判的就是这件事）。
 *
 * **没复刻**：旧 `create` 对 `meta.cwd` 的绝对路径校验。台架里的 cwd 都是字面量，
 * 值得校验的是宿主那条路，不是这条；id 撞车照样抛（`prepare` 自己抛）。
 *
 * ⚠️ **这是台架，不是产品代码**：`src/` 一处都没引它。产品侧拿会话走宿主的 `ctx.sessions`，
 * 本插件只读不建。
 *
 * @module dsh-suggest-ghost/scripts/lib/session-harness
 */
import { Context } from '@deepseek-ai/cordis';
import { SessionStore } from '@deepseek-ai/dsh-session-store';
import { ArraySessionData, SessionDataService } from '@deepseek-ai/dsh-session-data';
import { SESSION_FORMAT_VERSION, SessionLogOffset, checkSessionLog } from '@deepseek-ai/dsh-session';
import type { SessionHeader, SessionId, SessionOrigin, Session as SessionLike } from '@deepseek-ai/dsh-session';

/**
 * 旧 `create(id, options)` 的选项形状。
 *
 * 字段集照抄 0.2.0-rc.2 那个 `create` 从 `meta` 里读的几项（`header` 的构造逐字对应），
 * 少一项就会静默丢一个判据 —— `origin` 丢掉过一次，`audience-scope-e2e` 的 C / C2
 * 两格当场判红（子代理与侧边会话都退化成普通会话）。
 */
export interface LegacyCreateOptions {
  readonly meta?: {
    readonly cwd?: string;
    readonly parentSession?: string;
    readonly isSeeded?: boolean;
    readonly origin?: string;
    readonly delegationDepth?: number;
    readonly agentPreset?: string;
    readonly createdAt?: number;
  };
}

/** 补回 `create` 之后的 store 类型。 */
export type SessionStoreWithCreate = SessionStore & {
  create(id: string, options?: LegacyCreateOptions): SessionLike;
};

/**
 * `SessionDataService` 在 `.d.ts` 里声明成 `abstract class`，运行时却是可 new 的具体类
 * （2026-12-25 实测：`new SessionDataService(root)` 正常，`ArraySessionData` 拿它当
 * service 参数也用得上）。这是**类型面的欠准**，不是我们的用法错，所以在这里绕过而
 * 不去改上游的声明。
 */
const SessionDataServiceCtor = SessionDataService as unknown as new (ctx: Context) => SessionDataService;

/**
 * 建一个 `SessionStore` 并给它补上 `create(id, options)`。
 *
 * `SessionDataService` 与 `ArraySessionData` 都是**同步**可造的——服务上那个
 * `create(headerOrId, meta)` 才是 async（它要走持久化）。台架不走持久化，所以整条路
 * 保持同步，调用点不必 `await`。
 */
export function installSessionStore(root: Context): SessionStoreWithCreate {
  const store = new SessionStore(root) as SessionStoreWithCreate;
  const dataService = new SessionDataServiceCtor(root);

  store.create = (id: string, options: LegacyCreateOptions = {}): SessionLike => {
    const meta = options.meta ?? {};
    // 「缺席就不写键」与旧 `create` 一致：`SessionHeader` 上那些 `?` 字段写进去一个
    // `undefined` 与不写，在 JSON 落盘时不是一回事。
    const header: SessionHeader = {
      version: SESSION_FORMAT_VERSION,
      id: id as SessionId,
      createdAt: meta.createdAt ?? Date.now(),
      ...(meta.cwd === undefined ? {} : { cwd: meta.cwd }),
      ...(meta.parentSession === undefined ? {} : { parentSession: meta.parentSession as SessionId }),
      isSeeded: meta.isSeeded ?? false,
      // `LegacyCreateOptions` 故意把 origin 收成 `string`（台架的调用点都是字面量，
      // 收成联合类型会让每个调用点都多一层 as）；这里一次性收窄回 `SessionOrigin`。
      ...(meta.origin === undefined ? {} : { origin: meta.origin as SessionOrigin }),
      ...(meta.delegationDepth === undefined ? {} : { delegationDepth: meta.delegationDepth }),
      ...(meta.agentPreset === undefined ? {} : { agentPreset: meta.agentPreset }),
    };
    const log = checkSessionLog(header.id, header, [], SessionLogOffset(0), 'snapshot');
    const session = store.prepare(new ArraySessionData(log, dataService), { mode: 'create' });
    const detach = store.enter(session);
    store.announce(session);
    // `ctx.effect` 收的是「返回 effect 的函数」，不是 effect 本身。
    root.effect(() => detach, `sessions.create(${id})`);
    return session as unknown as SessionLike;
  };

  return store;
}