/**
 * Visibility policy for pushed LLM suggestions and the DOM overlay.
 *
 * Pure state transitions so the multi-session and composer-remount regressions
 * can be exercised without a browser. `client/index.ts` owns the single
 * retained slot and the actual overlay; this module only decides what it means.
 */

/** The active session's latest own suggestion, retained across unrelated pushes. */
export interface RetainedOwnSuggestion<S, F> {
  readonly sessionId: string;
  readonly suggestion: S;
  readonly frame: F;
  readonly regenPending: boolean;
}

export interface IncomingOwnSuggestion<S, F> {
  readonly activeSessionId: string | undefined;
  readonly ownerSessionId: string | null;
  readonly suggestion: S | null | undefined;
  readonly frame: F;
  readonly regenPending: boolean;
}

/**
 * Fold one `_push` update into the retained slot.
 *
 * The host broadcasts the most recently completed session in a single global
 * cell. Only a payload owned by the session this client is viewing may replace
 * (or explicitly clear) its retained suggestion. Foreign sessions, and null
 * payloads without an owner, must leave it intact.
 */
export function retainedAfterPush<S, F>(
  retained: RetainedOwnSuggestion<S, F> | null,
  incoming: IncomingOwnSuggestion<S, F>,
): RetainedOwnSuggestion<S, F> | null {
  if (
    incoming.activeSessionId === undefined
    || incoming.ownerSessionId === null
    || incoming.ownerSessionId !== incoming.activeSessionId
  ) return retained;
  if (incoming.suggestion === null || incoming.suggestion === undefined) return null;
  return {
    sessionId: incoming.ownerSessionId,
    suggestion: incoming.suggestion,
    frame: incoming.frame,
    regenPending: incoming.regenPending,
  };
}

export interface DisplayedSuggestionInput<S, F> {
  readonly currentId: string | undefined;
  readonly globalSuggestion: S | null;
  readonly globalOwner: string | null;
  readonly globalFrame: F;
  readonly globalPending: boolean;
  readonly retained: RetainedOwnSuggestion<S, F> | null;
}

export interface DisplayedSuggestion<S, F> {
  readonly suggestion: S | null;
  readonly frame: F | undefined;
  readonly pending: boolean;
  readonly foreignOwned: boolean;
  readonly fromRetained: boolean;
}

/**
 * Pick the suggestion to draw for `currentId`.
 *
 * The global cell wins only while it belongs to this session. When it belongs
 * to another session (or is a null/error broadcast with no owner), fall back to
 * this session's retained payload. A session switch never reuses an entry from
 * the previous session: `resolve()` clears it before the new pull arrives.
 */
export function selectDisplayedSuggestion<S, F>(
  input: DisplayedSuggestionInput<S, F>,
): DisplayedSuggestion<S, F> {
  const retained = input.retained !== null && input.retained.sessionId === input.currentId
    ? input.retained
    : null;
  const foreignOwned = input.globalOwner !== null && input.globalOwner !== input.currentId;
  const useRetained = foreignOwned
    || input.globalSuggestion === null
    || input.globalSuggestion === undefined;
  if (useRetained) {
    return {
      suggestion: retained?.suggestion ?? null,
      frame: retained?.frame,
      pending: retained?.regenPending === true,
      foreignOwned,
      fromRetained: true,
    };
  }
  return {
    suggestion: input.globalSuggestion,
    frame: input.globalFrame,
    pending: input.globalPending,
    foreignOwned: false,
    fromRetained: false,
  };
}

/**
 * A `shown` cache entry is reusable only if the overlay is still painted.
 *
 * Composer remount calls `GhostOverlay.detach()`, which clears `painted` but
 * leaves the outer `shown` cache in place. With the same content key the old
 * guard returned early and never repainted the hidden node.
 */
export function canReusePaintedOverlay(
  shownKey: string | null | undefined,
  key: string,
  painted: boolean,
): boolean {
  return shownKey === key && painted;
}
