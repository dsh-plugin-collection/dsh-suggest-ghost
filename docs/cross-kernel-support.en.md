# Cross-kernel support: two calibres, the settings migration, and how to reproduce it

The support matrix itself (9 generations x 5 faces, one reading per cell) lives in
[the Compatibility section of the README](../README.en.md#compatibility). This document answers why that
table looks the way it does: the install side and the admission side run two different semver calibres,
0.1.7 replaced the settings system wholesale, and here is how to reproduce a cross-generation run.
Per-generation evidence is in `scripts/cross-kernel/FINDINGS.md`.
## Peer enumeration, and the hard gate that starts at 0.2.0

Peer deps are written as an **explicit generation list** (`^0.1.2-rc.1 || ^0.1.5-rc.1 || ^0.1.7-rc.2 ||
^0.2.0-rc.2 || ^0.2.2-alpha.2` — all six `@deepseek-ai/dsh-*` peers carry exactly this string) rather than `>=0.1.2-rc.1`.
The reason splits into two calibres, and they must not be conflated (measured 2026-10-30, FINDINGS §20.4):

- **Install side** (npm/pnpm resolving peers, no `includePrerelease`): node-semver excludes prereleases from
  every range unless a comparator carries the same `[major.minor.patch]` tuple, so `^0.1.2-rc.1` is false for
  `0.1.5-rc.1`, and so is `*` — **no range spans generations**, and every new rc needs another entry.
  ✅ Fixed 2026-11-09 (issue #149): peerDependencies now includes `^0.2.2-alpha.2`, so the install side matches 0.2.2 prereleases.
- **Admission side** (what the kernel actually runs: `semver.satisfies(v, range, { includePrerelease: true })`):
  measured, `^0.1.2-rc.1` **covers all of 0.1.x** (including `0.1.7-rc.1`), `^0.2.0-rc.2` covers everything
  in `>=0.2.0-rc.2 <0.2.2-0` (including `0.2.1-rc.5`), and `^0.2.2-alpha.2` covers everything
  in `>=0.2.2-alpha.2 <0.2.3-0` (including `0.2.2-rc.1`) — while all of those are false on npm's calibre.

⇒ **"Add an enumeration entry" is an install-side concern, not an admission requirement.** That is why this repo
did **not** widen its peer ranges for an alpha line (doing so writes an unverified generation into the support
claim). That reading has now been tested on two rc builds inside the same `[major.minor.patch]` tuple:
`0.2.2-rc.1` and `0.2.2-rc.5` were registered **without** a new peer entry (both still carry
`peerRange: ^0.2.2-alpha.2`, see `scripts/cross-kernel/generations.mjs`) and only needed "register the generation
and re-run" — nine greens (2026-11-20 / 2026-11-26, FINDINGS §22 / §23). The same will hold when `0.2.2` ships.

**At `0.2.0` this stopped being an install-time hint and became a load-time hard rejection.** While composing a profile the kernel checks each peer with `semver.satisfies(runtimeVersion, range, { includePrerelease: true })` and skips the whole bundle on a miss:

```
dsh: skipping profile bundle "dsh-suggest-ghost": Error: Plugin … is incompatible
with dsh 0.2.0-rc.2: peerDependencies {…}
```

Two details worth remembering:

- the gate passes **`includePrerelease: true`**, but that is not a blank cheque: `^0.2.0` (without the rc) is still
  false for `0.2.0-rc.2` (false under both calibres) — admitting that generation takes the rc-carrying lower bound;
- `dsh plugin allow-version` grants an **exact-version** exemption, which bypasses the check rather than fixing it.
  On the admission side the real fix is registering the generation in `scripts/cross-kernel/generations.mjs` and
  re-running it; only the install side is fixed by adding an enumeration entry.

## The 0.1.7 settings rework (the only substantial source change)

`0.1.7` removed the whole `settings.yaml` system, so the plugin's data channel had to move:

| | `0.1.5` | `0.1.7+` |
|---|---|---|
| User-editable options | `ctx.settings.register(ns, schema, …)` | per-field `.volatile()` in `Config`; the kernel projects the **plugin's own Config schema** into a form, ns = Loader entry id |
| host → client | `_push` on a `SettingsScope` | `ctx.settings.update(ns, {_push, _hot})` (both volatile: `_push` = suggestion cell, `_hot` = hotness/history cell) |
| client reads | `settingsScope.bind(ns).get()` | `remote.settings.describe()` (first read + event-driven re-read) |
| client → host | `scope.set('_ops', …)` | `remote.settings.mutate(ns, [{op:'set',path:['_ops'],…}])` |
| change signal (host) | `scope.watch` | `settings/document-updated(ns, revision)` event |
| change signal (client) | `scope.subscribe` | `remote.$on('settings/document-updated')` |

**The payload shape is unchanged** (the `_push` / `_ops` JSON, including the `suggestionSessionId` / `historySessionId` ownership guards) — only the carrier moved, so the client's parsing and ownership logic needed no rewrite.

Three details that only surface when you try them:

- **`Config` must not be marked `.volatile()` as a whole**, and `z.object({…}).volatile().dict` must not be spread back in — the former exposes the strategy parameters as form fields too, the latter drops each field's own `meta` during flattening and makes the entire form invisible. Mark **per field**.
- **A volatile field resolves to a reference** (cosmokit's `Volatile<T>`), not a bare value, so reads must go through `.get()`. `flattenConfig()` flattens those references into plain values so the rest of the plugin is generation-agnostic; it also accepts bare values, so `0.1.5` and earlier keep working.
- **`provider` / `model` changed from `z.string().min(1)` to `.default('')`**: once they are form fields, being required means the plugin "cannot start until filled in", while the intended meaning of empty is "follow the deployment default".

## Other cross-generation choices

- **No `settingsNamespace()`**: the helper was removed in `0.1.2`, and importing it at runtime makes the whole module fail to link. It only validated and returned the branded string unchanged, so the code asserts the literal instead (`'suggest-ghost' as SettingsNamespace`).
- **No `deepFreeze` import**: `0.1.1` exports it from `dsh-llm`, `0.1.2` moved it into the new `dsh-util-values` and stopped re-exporting it — and that package does not exist on `0.1.1`, so switching the import source would only break the other generation. `src/generate.ts` ships an equivalent implementation (iterative traversal, cycle-safe, skips `AbortSignal`).
- **The client bundle takes no types from `@deepseek-ai/dsh-client-runtime`**: that package is `0.1.1`-only and was split out in `0.1.2`. `lib/client.js` was measured to have zero kernel imports (only `react`), so it is generation-independent; the minimal `ctx.remote` face is declared client-side (see `RemoteLike` in `src/client/index.ts`).
- **`source.kind` is `'user'`, not `'plugin'`**: `0.1.7` dropped the `plugin` kind and the `schedule` kind it added does not exist on `0.1.5`, so the two generations have no overlap. The field only builds a one-shot LLM request payload; it is not persisted or projected.

## Known trade-offs

- **Old settings do migrate**: a value tweaked on the `0.1.5` settings page was measured restoring as-is on `0.2.0` — the profile document holds non-default values today (`historyMaxEntries: 77`, `historyCrossSession: true`), and a restart reads that persisted value rather than the previous run's memory.
- **Two host→client cells, one write**: `_push` carries only `{suggestion (+frame/final),
  suggestionSessionId, completion (+final), error}` while `_hot` carries only
  `{hot, total, history, historySessionId}`. Each cell has its own fingerprint, so a pure hotness
  change no longer rewrites the suggestion cell; when both are dirty they are merged into a single
  `settings.update`. Absent cell = keep current value, never clear (a new client on an old host
  still has no `_hot` and must not wipe the hotness list).
- **After a host upgrade, refresh the page** (no host restart needed). The client bundle is served by
  that same host (`lib/client.js`), so version skew only affects **tabs that were already open before
  the upgrade** — and the two cells behave differently there (verified against the old code, not
  assumed): the **hotness list goes empty** (the old code maps an absent `hot` to `null`,
  `src/client/index.ts:1840-1842` at `1c205d6`), while the **history ring merely stops updating**
  (the old code treats an omitted `history` as keep-current). Suggestions are unaffected — they still
  ride in `_push`. Neither means data loss: the authoritative store of the hotness table is the
  `suggest_ghost_hotness` domain (`src/hotness-store.ts:44-45`) and `_hot` is only the snapshot handed
  to the client, so a refresh brings both back.
- **Hot-cell write-coalescing window (1000 ms)**: only **hot-only** changes are coalesced (rapid
  typing, a burst of ops); the **suggestion cell is always written immediately** and is never
  delayed by the window, and **both `pull` and `complete` (the op the client sends while
  composing) yield it** — the window is abandoned exactly when someone is about to use the hot
  table. The
  post-restore re-push and plugin unload also bypass the window. **User-visible cost**: the hot
  table's **ranking** may lag by ≤1.5 s — **the suggestion itself is unaffected**. Measured on real
  session logs with the pure scoring function (**120 sessions / 8134 judgements**): the
  unconditional rate of "nothing offered this time" is ≈ **0.033 %** (3 cases), while a snapshot
  lagging a **whole turn** costs 12.6 % — the visible cost of a staleness window depends on the
  ratio *user input cadence ÷ staleness bound* (measured here: median inter-input gap 341 s, only
  0.29 % ≤ 1.5 s), **not on the window size itself**. Recompute with
  `node --experimental-strip-types scripts/hot-window-staleness.mjs` /
  `scripts/hot-window-timeline.mjs` (deliberately **not** wired into `test:smoke`). Under
  programmatic bursts (adjacent inputs ≤1.5 s) that 12.6 % becomes a real cost — see issue #63.
- **Do not treat "volatile fields are not persisted" as a guarantee**: this plugin's `_ops` / `_push` are written into the profile document, and the clear-after-consume write is refused as a nested transaction, so a payload stays on disk and a fresh instance replays it at boot (measured in an isolated instance: one leftover `complete` was consumed before any client connected). See the cold-start section above and issue #22.
- **No polling on the client**: what `0.1.7` removed along with `settingsScope` is only `scope.subscribe`. The kernel has a separate Host→client event channel — `ctx.remote.$on('settings/document-updated')`, on dsh-api-remotes' forwarding allowlist (mode `emit`). The kernel's own settings page drives `SettingsDescribeMirror` off exactly that. This plugin subscribes the same way, so `describe()` is issued only when the host actually pushes `_push`, plus once at startup and once per `connection/reset`.

How to reproduce: build an isolated profile for the kernel under test (point `$DSH_HOME` at a temp directory and hardlink its `node_modules` to that kernel tree with `cp -al`, so upward resolution cannot leak into the other generation), then check manifest composition with `dsh --profile <p> --dump-config` — **on 0.2.0 this is the step that surfaces the peer-gate rejection** — and watch plugin loading via `dsh --profile <p> "say hi"` and `dsh --profile <p> -- --no-open --port <p>`. Headless runs stop at `MISSING_CREDENTIAL` (the temp home has no credentials) — a point after plugins have loaded.

