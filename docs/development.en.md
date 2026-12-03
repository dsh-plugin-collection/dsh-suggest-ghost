# The development loop and artifact discipline

One line: **edit `src/`, build `lib/`, commit both together**. The host loads `lib/` and the smoke suites
import `lib/` too, so re-running them without a rebuild tests the old bytes. Branch, PR and comment
conventions are in [gitea-workflow.md](./gitea-workflow.md) (that document is Chinese).

## Module map

```
Host side, src/*.ts (25 modules). Each file opens with its own responsibility comment, so this lists layers, not one line per file:
  entry + config  index.ts: turn/end(completed) -> bounded generation; the 40 .volatile() items of Config project into the card six sections
  generation      generate.ts (transcript -> sanitize -> routeOf -> llm.stream -> purify; flattenConfig unwraps volatile references),
                  transcript.ts, sanitize.ts, inline.ts + completion-gate.ts (pause completion), prompt-override.ts, regen.ts, forget.ts
  state + channel settings.ts (payload shapes of _push / _hot / _residual / _ops + effectiveConfig), deferred-writes.ts, live-settings.ts,
                  hotness.ts + hotness-store.ts + hotness-domain-pool.ts, coldstart.ts, domain.ts, projection.ts
  route + trace   model-catalog.ts (data behind the card two dropdowns), stream.ts + stream-service.ts,
                  trace.ts + trace-gate.ts + fault-signature.ts, text-match.ts

Client side, src/client/ (25 modules; the decision logic stays pure so it can be asserted offline):
  index.ts renders the ghost (remoteSettingsScope() adapts the minimal scope face in settings-scope.ts);
  keyspec.ts is the keybinding arbitration table (ownerOfKey / KEY_TABLES / bindingConflicts);
  accept-key / accept-guard / accept-source / yield-key decide the accept, overlay-geometry and completion-align the box and the
  alignment, history and chunk the scoring and the word split, ghost-lang the interface language,
  inline-arm-policy the armed state machine, stream-ghost and pending-* the frame painting and the in-flight indicator,
  ops-envelope / ops-write-queue / settings-result the client->host channel, failure-note the one-shot failure note,
  settings-card.tsx + styles.ts + useGhostT.ts the card, its CSS and its bilingual copy (keybinding table, Ignored list and
  hotness manager all live inside that card)

Tests, scripts/: smoke suites and session-log replay; cross-kernel/generations.mjs is the single source of truth for the generation list.
                       Chain coverage is policed by scripts/chain-coverage-smoke.mjs: every smoke/e2e/probe/replay
                       script is either wired into a chain or in a whitelist that must carry a reason
                       (key-hint-geom-e2e and stream-frames-dom-e2e need --home: manual evidence drivers, not auto chains)
```

## Read this before touching the settings channel

`_ops` / `_push` / `_hot` / `_residual` are every channel this plugin writes into settings
(`_push` and `_hot` are the two host→client cells the client reads; `_residual` is a
**host-internal** cell holding a suggestion whose session never checked in, #56 — the client
never reads it, so it stays out of the projection surface), and three separate bugs came
from that channel's semantics, not from business logic: `mutate()`'s third argument means "the
revision I read" rather than "the value I want to overwrite", so a refused write can look like a
successful one; a zod schema and a TS union are two separate truths, so adding an operation to only
one of them drops payloads in silence; and a single-slot last-wins snapshot cannot carry a payload
that exists for one moment, because the reader sees whatever was newest when it read. Three more that
bite repeatedly: a volatile reference captured by `apply(ctx, config)` freezes after the first config
write, `settings/document-updated` never reaches the plugin's own `ctx`, and any settings write issued
from inside that event callback is refused as `HMR transactions cannot be nested` (the AsyncLocalStorage
transaction survives `await`, so deferring by a tick does not escape it). A separate section there
explains why traces have to go to stdout: `ctx.logger` writes nowhere in a healthy process, so the only
runtime-visible channel is `console.log` tee'd into the host log, and this plugin tags those traces with
`[dsh-suggest-ghost][ops-trace]` to keep them distinguishable from debug noise.

That paragraph is about the host process only. `traceOnce` in `src/client/` is a **second**
channel: it runs in the page, its only sink is `console.*` (no fetch, no postMessage, no
logger), so it can **never** reach the host log - yet it reuses the same
`[dsh-suggest-ghost][ops-trace]` prefix. The level depends on the slot: fault slots outside
`ROUTINE_TRACE_SLOTS` go to `console.warn` (visible at Chrome's default level), routine
evidence slots go to `console.debug` (needs Verbose ticked). Any line that points a user at a
trace therefore has to name the **browser console**; `scripts/abandon-visibility-smoke.mjs`
asserts that row by row, with injection self-proofs for demotion and for vague copy.

Contribution flow on Gitea (the correct `tea comment` form and why the wrong one
fails silently, branch/PR rules, `lib/` and main-checkout discipline) lives in
[gitea-workflow.md](./gitea-workflow.md).

[internals-cordis-settings-pitfalls.md](./internals-cordis-settings-pitfalls.md) covers
each as symptom, root cause, correct usage, wrong usage, with file:line and commit evidence. Every
claim there is graded as fixed, awaiting a host restart, kernel contract, or plugin-local experience,
and a pre-change checklist is at the end.

## Which copy the host actually loads

**The host loads the worktree that `<profile>/node_modules/dsh-suggest-ghost` resolves to, not the one
you are editing.** On this machine:

```
~/.dsh/profiles/web/node_modules/dsh-suggest-ghost
  -> ~/workspace/dsh-plugins/dsh-suggest-ghost
```

Two related facts decide whether a verification round counts:

- `lib/` is **committed to this repository**. The host imports `lib/index.js` (`package.json` `main`)
  and `lib/client.js` (`exports["./client"]`). `src/*.ts` is only source: edit `src/`, skip the build,
  restart the host, and it loads the previous bytecode.
- Several git worktrees can exist at once (unavoidable when issues are fixed in parallel), and the
  symlink points at exactly one of them. Changes built in any other copy never reach the host.

Both checks are read-only:

```bash
node scripts/artifact-freshness.mjs   # is lib/ older than src/ (2s tolerance); which copy is deployed
node scripts/gitignore-check.mjs      # tracked files covered by an ignore rule; fatal exits non-zero
```

The second check guards a silent failure mode. `lib/` has to stay tracked, so any rule that covers it
(`build/`, `lib/`, `src/` in `.gitignore`, or a rule in `~/.config/git/ignore`) makes **newly created
files in that directory stay out of the index**. The files are on disk, the build succeeds,
`git status` looks clean, and `git checkout` cannot restore them, because git never knew they existed.
One trap in the check itself: `git check-ignore` skips tracked paths unless you pass `--no-index`,
which is precisely the case worth catching.

Order of work, so a fix is not lost between editing and verifying:

1. Change your worktree, run `pnpm run test:smoke`, continue only when it is green.
2. Run `node build.mjs` and commit `src/` and `lib/` **together**.
3. Run `node scripts/artifact-freshness.mjs` to confirm the build is current and the deployed copy is
   the one you want the host to load.
4. Only then ask for a restart. Never verify uncommitted work: concurrent sessions and external tools
   write to this working tree without warning, and committed content is the only thing that comes back.

## Applying host-side changes without a restart

After editing `src/index.ts` and running `node build.mjs`, the default configuration needs a host
restart. That is a profile setting, not a platform limit: `@deepseek-ai/dsh-hmr` reloads plugin
source, but this profile composes it as `config: { root: [] }`, and its README says an empty `root`
keeps "only explicit configuration watches", i.e. the profile's config files only.

A second reason is the one developers trip over: the default `ignored` is
`["**/node_modules", "**/.*", "cache", "data"]`, and during development this plugin lives at
`profiles/web/node_modules/dsh-suggest-ghost` (a `link:` dependency). **Even `root: ["."]` would
not watch it**, because the ignore pattern excludes that path.

To watch it, append this to the profile's `cordis.patch.yml` (keep `root` narrow so Chokidar does
not walk all of node_modules):

```yaml
- id: hmr
  disabled: false
  config:
    root:
      - node_modules/dsh-suggest-ghost/lib
    ignored: []
    debounce: 100
```

Validate the overlay without booting: `dsh --profile web --patch <file> --dump-config`, then check
that `id: hmr` carries those three keys and no other entry changed.

Once it is on, the log tells you whether a reload happened, so you never verify stale bytecode
again. Rather than doing this by hand, `pnpm run sandbox` (`scripts/dev-sandbox.mjs`) handles it: its own
`DSH_HOME`, its own copy of the plugin artifacts, automatic port avoidance, removal of leftover payloads
that would otherwise be replayed at boot, and it prints the greps worth watching. The script itself carries
no plugin-specific knowledge; that lives in this repo's `package.json` under `sandbox` (`entry`, `rewrites`,
`disable`, `greps`).

Every mount prints one line:

```
[dsh-suggest-ghost][ops-trace] apply called; artifact mtime=<mtime of the loaded lib/index.js>
```

`touch lib/index.js`, then look for that line again. A new mtime means the new build is in memory;
an unchanged mtime means the process is still running the previous bytes, so whatever the
verification shows is not about your change. Client-side work needs no host restart at all: the
browser module graph is loaded separately, so a page refresh is enough.

> Limitation: reloads run inside the kernel's `runExclusive` transaction, so settings writes the
> plugin issues from an event callback are refused during reload as well (pitfall 1.5 in
> `docs/internals-cordis-settings-pitfalls.md`). A failed `_ops` clear right after a reload is
> expected; judge the reload by the `apply called` mtime, not by that failure.

## Cold-start semantics (why it works right after a restart)

"No data after a restart" is a misreading: **history lives in the session log, and the host re-sends the suggestion after checking it semantically.**
The old design used *time* as the criterion (invalidate on restart, seed only when an event arrives), which left two gaps.
It now uses *semantics*:

- The **history ring** is a cache of the session log: on a pull miss it is recomputed from the log (`ringFor`), so there is no
  "seeding moment" and therefore no race where a pull arrives before the first event. Live sessions maintain it incrementally.
- A **suggestion** is valid iff its turn is still the session's last completed turn (`suggestionIsCurrent`). The host runs
  that check on every state assembly: still valid → restored as-is (your last suggestion is there when the page opens,
  no need to wait for a new turn); provably stale → cleared.
- All three push paths (pull reply / turn end / hotness-restore re-push) share one state assembler
  (`statePushOf`), and the client pulls at the single point where a session binding succeeds.

> **Difference from 0.1.5**: there `_push` landed in `settings.yaml`, so the previous suggestion could be read back
> after a restart. On `0.1.7+` volatile fields are not persisted, so **the last suggestion must be regenerated after a
> restart** — it returns as soon as the next turn completes. History prefix completion and the hotness panel keep working
> throughout, since they read the session log and the storage domain rather than a volatile field.
> Do not confuse this with your *settings values*, which do live in the profile document and do migrate (see Known trade-offs).

```bash
pnpm run build       # tsc compiles host + esbuild bundles client → lib/
pnpm run test:smoke  # pure-function smoke tests (incl. hotness persistence and cold-start semantics)
pnpm run test:e2e    # end-to-end over the real stacks: hotness persist→restore; cold-start reconciliation/pull
pnpm run replay      # replay the completion pipeline with real session logs
pnpm run sandbox     # boot an isolated second DSH instance (no restart; live artifacts untouched)
pnpm run sandbox:check    # composition check only; sandbox:deploy <dir> installs a build only
```

