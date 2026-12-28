# Cross-kernel support: two calibres, the settings migration, and how to reproduce it

The support matrix itself (16 generations x 5 faces, one reading per cell) lives in
[the Compatibility section of the README](../README.en.md#compatibility). This document answers why that
table looks the way it does: the install side and the admission side run two different semver calibres,
0.1.7 replaced the settings system wholesale, and here is how to reproduce a cross-generation run.
Per-generation evidence is in `scripts/cross-kernel/FINDINGS.md`.
## The declaration face: derived from the ledger, never hand-copied (Gitea #254)

Both kernel-facing declarations in `package.json` — `engines.dsh` and the six kernel-scoped
`@deepseek-ai/dsh-*` peers — are now **derived from `scripts/cross-kernel/generations.ts`**
(`scripts/cross-kernel/declaration.ts`). Adding a generation means adding one ledger row and running
`node --experimental-strip-types scripts/sync-declaration.ts`; the two sides can no longer drift apart.

Rules:

- **one peer clause per generation**, `>=<id> <segment ceiling>`, where the ceiling defaults to the
  next patch's `-0` and a ledger `ceiling` wins when present (`0.3.0` and `0.4.0` both declare
  `0.5.0-0`);
- **same-segment folding**: clauses sharing a `major.minor.patch` collapse into one, keeping the lowest
  floor. Folding **requires the same tuple** — across tuples "numerically contained" lies:
  `>=0.3.0-rc.1 <0.5.0-0` numerically contains `0.4.0-rc.1`, yet semver's default semantics do **not**
  admit it (no comparator carries the `0.4.0` tuple);
- **`engines.dsh` closes per tuple**: floor = the earliest verified generation of that tuple,
  ceiling = that segment's ceiling.

The derived string (nine clauses; engines and peers are identical today):

```
>=0.1.2-rc.1 <0.1.3-0 || >=0.1.5-rc.3 <0.1.6-0 || >=0.1.7-rc.1 <0.1.8-0
|| >=0.2.0-rc.2 <0.2.1-0 || >=0.2.1-rc.2 <0.2.2-0 || >=0.2.2-alpha.2 <0.2.3-0
|| >=0.2.3-alpha.4 <0.2.4-0 || >=0.3.0-rc.1 <0.5.0-0 || >=0.4.0-alpha.1 <0.5.0-0
```

### What the hand-written form got wrong

Before #254 the peers were a caret union
(`^0.1.2-rc.1 || … || ^0.3.0-rc.1`) and `engines.dsh` was a separate hand-written five-clause range.
Three measured defects:

1. **The ceiling was stuck.** `<0.4.0-0` shut out `0.4.0-alpha.1`, because in semver
   `0.4.0-alpha.1 > 0.4.0-0` (`-0` sorts below every prerelease of the same tuple). Measured false on
   both engines and peers. [dsh-later #17](https://github.com/dsh-plugin-collection/dsh-later/issues/17)
   hit the same wall.
2. **Carets leaked whole minors.** `^0.1.2-rc.1` expands to `>=0.1.2-rc.1 <0.2.0-0`, admitting `0.1.3`
   and `0.1.6` — generations that were **never run**. Kernels ≤0.2.0 read **peers only**, not engines,
   so tightening engines did nothing for them: peers are the only door on that side.
3. **The two sides had different sources.** engines said `>=0.3.0-rc.1 <0.4.0-0` while the peer chain
   stopped at `^0.3.0-rc.1`; rc.2–rc.5 were admitted by range semantics, not by registration.

So `0.1.3` / `0.1.6` / `0.2.2-alpha.1` / `0.3.0-alpha.1` now judge **false**, while
`0.4.0-alpha.1` / `0.4.0-rc.1` / `0.4.0` judge **true**, and `0.5.0*` takes over as the new blocking
line. Those directions are pinned in `scripts/declaration-ceiling-smoke.ts` (five injections, all turn red).

### The two calibres still hold — they just no longer depend on carets

- **Install side** (npm/pnpm resolving peers, no `includePrerelease`): node-semver excludes prereleases
  unless a comparator carries the same `[major.minor.patch]` tuple. `>=0.2.2-alpha.2 <0.2.3-0` is true
  for `0.2.2-rc.1` (the `>=` comparator carries that tuple) while `*` is still false.
  **No range spans tuples.**
- **Admission side** (`semver.satisfies(v, range, { includePrerelease: true })`): every generation is now
  covered by its own clause, with no reliance on caret side effects.

**At `0.2.0` this stopped being an install-time hint and became a load-time hard rejection.** While
composing a profile the kernel checks each requirement with
`semver.satisfies(runtimeVersion, range, { includePrerelease: true })` (`dsh-app-boot`'s
`unmetRequirements`) and skips the whole bundle on a miss:

```
dsh: skipping profile bundle "dsh-suggest-ghost": Error: Plugin … is incompatible
with dsh 0.2.0-rc.2: peerDependencies {…}
```

Three details worth remembering:

- **When `engines.dsh` is present it decides alone**: `unmetRequirements` tests
  `Object.hasOwn(engines, "dsh")` before the peer branch, so from 0.2.1 on the peers cannot affect
  admission. 0.1.7-rc.1 through 0.2.0-rc.2 read peers only and **never read engines**;
  0.1.2-rc.1 and 0.1.5-rc.3 have no gate at all (explicitly UNDETERMINED in the matrix).
- the gate passes **`includePrerelease: true`**, but that is not a blank cheque: `^0.2.0` (without the
  rc) is still false for `0.2.0-rc.2` (false under both calibres);
- `dsh plugin allow-version` grants an exact-version exemption, but that bypasses the check rather than
  fixing it — the admission-side fix is **register the generation and re-run**, and today the
  install-side fix is the same command.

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
  `node --experimental-strip-types scripts/hot-window-staleness.ts` /
  `scripts/hot-window-timeline.ts` (deliberately **not** wired into `test:smoke`). Under
  programmatic bursts (adjacent inputs ≤1.5 s) that 12.6 % becomes a real cost — see issue #63.
- **Do not treat "volatile fields are not persisted" as a guarantee**: this plugin's `_ops` / `_push` are written into the profile document, and the clear-after-consume write is refused as a nested transaction, so a payload stays on disk and a fresh instance replays it at boot (measured in an isolated instance: one leftover `complete` was consumed before any client connected). See the cold-start section above and issue #22.
- **No polling on the client**: what `0.1.7` removed along with `settingsScope` is only `scope.subscribe`. The kernel has a separate Host→client event channel — `ctx.remote.$on('settings/document-updated')`, on dsh-api-remotes' forwarding allowlist (mode `emit`). The kernel's own settings page drives `SettingsDescribeMirror` off exactly that. This plugin subscribes the same way, so `describe()` is issued only when the host actually pushes `_push`, plus once at startup and once per `connection/reset`.

How to reproduce: build an isolated profile for the kernel under test (point `$DSH_HOME` at a temp directory and hardlink its `node_modules` to that kernel tree with `cp -al`, so upward resolution cannot leak into the other generation), then check manifest composition with `dsh --profile <p> --dump-config` — **on 0.2.0 this is the step that surfaces the peer-gate rejection** — and watch plugin loading via `dsh --profile <p> "say hi"` and `dsh --profile <p> -- --no-open --port <p>`. Headless runs stop at `MISSING_CREDENTIAL` (the temp home has no credentials) — a point after plugins have loaded.
- **The caret leak is closed (Gitea #254, 2026-12-25).** The old peer union admitted unverified
  generations inside a minor (`^0.3.0-rc.1` was true for `0.3.0-rc.9`), and peers are the only door
  kernels ≤0.2.0 read. Per-generation clauses remove the cross-tuple leak (`0.1.3` / `0.1.6` /
  `0.2.2-alpha.1` / `0.3.0-alpha.1` now judge false). What remains — admitting later rcs **within the
  same tuple** — is deliberate: range syntax cannot express "only these verified versions", and doing
  so would mean a per-version list that has to be republished for every new rc.
