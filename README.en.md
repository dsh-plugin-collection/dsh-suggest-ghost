<div align="center">
  <img src="docs/banner.png?v=2" alt="dsh-suggest-ghost — ghost autocomplete for DeepSeek Harness Web"/>
</div>

# dsh-suggest-ghost

**English** | [简体中文](README.md)

[![version](https://img.shields.io/badge/version-0.17.0--beta.0-0EA5E9)](https://github.com/dsh-plugin-collection/dsh-suggest-ghost)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![DSH](https://img.shields.io/badge/DeepSeek%20Harness-0.1.2--rc.1_%E2%86%92_0.4.0--rc.2-4D6BFE)](https://github.com/deepseek-ai/deepseek-harness)

> Input prediction plugin for DeepSeek Harness Web: after each turn completes, one auxiliary LLM call predicts your next prompt and renders it as ghost text in the input box when the draft is empty; while you type, it completes from the current conversation history by prefix match. **Tab** accepts the whole suggestion, **→** accepts word by word.

## What it is

A pure plugin mount - no changes to any DSH core code. Three modes switch on the state of the draft:

- **LLM next-suggestion** (empty draft): after every completed turn, the last round of conversation is sanitized and sent to the suggestion model to produce "the sentence you are most likely to type next". With the long-session summary on (it is, by default), early goals and preferences survive transcript trimming.
- **History prefix completion** (non-empty draft): zsh-autosuggestions style - finds prefix-matching entries in conversation history, scores by recency first, with in-session frequency and cross-session hotness as secondary signals, and renders the remaining part in gray. Full/half-width punctuation, whitespace and case differences do not affect matching. Immediate, no network.
- **Pause completion** (non-empty draft): once typing pauses for `inlineDelayMs` (default 100ms) a completion request goes out and the rest of the sentence appears as ghost text at the caret; Tab accepts the whole thing, `→` accepts word by word. **Waiting expectation**: the pause only decides *when the request is sent*; the model itself takes 1-17s, so waiting right after a pause usually shows nothing yet. Typing again aborts the in-flight request and restarts it, while a completion that already arrived is still shown rather than dropped.

Ghost text is a DOM overlay that follows the input's font and scroll, with no dependency on the host's `setGhost` capability, so the experience is the same down to the oldest supported generation. Keystrokes are not intercepted during IME composition.

## Feature digest

- Predicts your next prompt after a turn and shows it as ghost text while the draft is empty
- Prefix-completes from session history while you type: zsh-autosuggestions style scoring, instant and offline
- Continues your sentence after a pause; `Tab` accepts the whole line, `→` accepts one word
- The ghost is a DOM overlay that follows the input's font and scrolling, with no dependency on the host's `setGhost`; IME composition is never intercepted
- All six key bindings are rebindable; suggestion language, streaming delivery, failure notes and hotness management live in the settings card

## Preview

![Live demo: type character by character, ghost appears, Tab to accept](docs/demo.gif)

**① History prefix completion** (non-empty draft) - the draft reads 用一句话 and the ghost paints the rest of that historical message, 说明什么是递归:

![History prefix completion screenshot](docs/mode-history-real.png)

**② LLM next-suggestion** (empty draft, auto-predicts your next step after a turn ends):

![LLM next-suggestion screenshot](docs/mode-llm-real.png)

Dark text = what you typed; gray = ghost suggestion. **Tab** accepts the whole suggestion, **→** accepts word by word. Ignore it and keep typing and it disappears.

## Installation

**From npm (recommended, prebuilt):**

```bash
dsh plugin --profile web add dsh-suggest-ghost
```

One-line install from GitHub (build artifacts are committed to the repo, no local build needed):

```bash
dsh plugin --profile web add "github:dsh-plugin-collection/dsh-suggest-ghost"
```

Or from source:

```bash
git clone https://github.com/dsh-plugin-collection/dsh-suggest-ghost.git
cd dsh-suggest-ghost && pnpm install && pnpm run build
dsh plugin --profile web add .
```

Restart dsh web and hard-refresh the page with Ctrl+Shift+R. Works out of the box with no configuration.

> Changing the code? `src/` is source, `lib/` is the build output that a rebuild overwrites - see [CONTRIBUTING.md](CONTRIBUTING.md).

## Configuration

Everything lives in the **Suggest ghost** card under Settings -> Plugins and takes effect on save. Card copy follows the host DSH interface language (Chinese and English are shipped; other host languages resolve to English).

| Group | Fields |
|---|---|
| LLM next-suggestion | enable toggle, input byte cap, max output tokens (default 1024), max suggestion chars, reference turns, transcript char budget, long-session summary (toggle + char budget), timeout (ms), provider / model route, allow inheriting the session route `inheritSessionRoute` (off by default), streaming `streamingDelivery` (off by default), suggestion reasoning effort `suggestionReasoningEffort` (empty by default = not sent), suggestion prompt `suggestionPrompt` (empty by default = built-in template), **project folders without suggestions `llmExcludeCwd` (empty by default = no limit; one full path per line, sessions in those folders stop calling the model)** |
| History prefix completion | enable toggle, cross-session search, max history entries (0 = unlimited), min input chars (default 2), **hotness table size `hotnessMaxEntries` (default 2000, range 50-10000)** |
| Pause completion | enable toggle, pause duration (default 100ms), min input chars, completion length cap, completion context cap `completionContextChars` (default 2000), completion reasoning effort `completionReasoningEffort` (empty by default = not sent), completion prompt `completionPrompt` (empty by default = built-in template) |
| Shortcuts | all six actions are rebindable: `acceptKey` (accept the next suggestion), `localAcceptKey` (accept history / pause completion, Tab by default), `wordAcceptKey` (word-by-word accept, `→` by default), `regenKey` (another suggestion, `Alt+G` by default), `dismissKey` (hide the ghost, `Esc` by default; empty = give that action up), `forgetKey` (never suggest this line again, `Alt+X` by default). The word-by-word and regenerate switches live on their own action rows |
| Reading the table | One row per action, grouped by where it takes effect: next suggestion (empty draft) / history and pause completion (while typing) / all forms. The status on the right (`off` / `not bound` / `shared key`) is computed from the current bindings, so the UI never promises a key that does nothing; a `shared key` row names the winner for that moment |
| Forget a line | With a ghost on screen, press `Alt+X` and that line leaves the candidate pool for good: it stops being completed, stops counting toward hotness (retyping it does not bring it back), and is removed from Hotness management. Restore entries one by one, or all at once, from the Ignored list in the same section |
| Appearance | key hint `showKeyHint` (off by default): while a suggestion is shown, one line above the input lists the live keys, following every change you make under Shortcuts; glow around the input box `boxGlowEnabled` and pulse the text cursor `caretGlowEnabled` (both off by default, experimental): two independent "is it still generating" indicators that simply stack when both are on; failure note `showFailureNote` (on by default): when nothing is offered, the same spot shows one line saying why (unreachable service / timeout / model error are told apart) - turning it off hides only that line; the reason is still printed to the **browser console** (F12 -> Console). These traces live in the page, not in the host log |
| Language settings | suggestion language `languageMode` (`Auto` by default, or pin it to Simplified Chinese / Traditional Chinese / English / 日本語 / 한국어 / Русский / Français / Deutsch / Español); UI language weight `uiLocaleWeight` (default 100, range 0-500): applies in Auto mode only - higher leans harder toward the interface language, `0` ignores the interface completely. This governs the language of the ghost text, not of the card copy |
| Hotness management | frequent cross-session phrases: pin (exempt from eviction, always leads candidates), delete, manual add (pinned by default), clear all - takes effect immediately, no save needed. This table has an entry cap (the `hotnessMaxEntries` above): when it is full, **one-off phrases (seen once)** are evicted first (oldest-by-recency within that tier), and only once that tier runs out do **phrases used twice or more** start leaving (same oldest-first order inside their tier). So a once-frequent phrase you have not typed in a while is not displaced by a burst of brand-new one-offs; pinned entries never leave. The upper bound is set by I/O, not by how many phrases you would like to keep: each entry costs ≈362 B on disk (measured: 2000 entries / 707 KB) and every write is a full rewrite + fsync at turn end. Only phrases seen twice or more reach disk (see [Known limitations](#known-limitations)), so the real file stays far below "entries × 362 B" |

### Which route the auxiliary calls use

Three cases for the suggestion and completion calls:

1. `provider` **and** `model` both filled - use that pair. Filling only one errors out rather than degrading silently.
2. Both empty with "allow inheriting the session route" on - follow the route this session's last request used.
3. Both empty with inheritance off (**the default**) - use the host's deployment default model.

Inheritance is off by default because following the main session lets a broken route there (401, quota spent) take suggestions and completions down with it. Turn the switch on if you want them to share the main session's model. The two dropdowns list what the host's model catalog knows; a route missing from them cannot be selected.

### How much history a continuation reads

A completion reads the **smaller** of the two: the transcript char budget (default 12000) and the completion context cap (default 2000).

That separate 2000 cap is deliberate: completions run on the path where you are waiting, and a longer context means a slower first chunk. Raise it if you want more context - more accurate, but slower. Zero or negative is rejected.

### Custom prompts

Both system prompts can be edited in the card: `suggestionPrompt` (next suggestion) and `completionPrompt` (pause completion), each a textarea, template capped at 6000 characters.

- **Empty means the built-in template** (whitespace-only counts as empty).
- Anything you type becomes the template, with three placeholders:

  | Placeholder | Expands to | Why it is there |
  |---|---|---|
  | `{{builtin}}` | the full built-in template | add your own requirements around the built-in rules without copying the whole thing |
  | `{{language}}` | the output language judged for this turn | the language still comes from the suggestion language setting |
  | `{{maxChars}}` | that path's char cap | the cap is a setting, not something to hard-code into a copied template |

  An unrecognised `{{xxx}}` is sent to the model as written.

  Example - one more rule after the built-in template:

  ```
  {{builtin}}

  One more rule: never suggest committing, pushing, or anything else not already asked for.
  ```

- **No restart needed**: the next turn already uses the new prompt.
- Output sanitising and filtering do not loosen because you wrote your own prompt: the char cap, single-line rule and echo filter still apply. It changes what you ask the model to say, not what the plugin will accept back.

### Seeding values from cordis.patch.yml

The card is the authoritative list of all fields and defaults; only the items whose behaviour you cannot guess from the name are listed here:

```yaml
- id: suggest-ghost
  config:
    provider: ""               # fill it only together with model; one of the two errors out
    model: ""                  # both empty = the deployment default, not this session
    inheritSessionRoute: false # on = follow this session's last request route
    completionContextChars: 2000  # the smaller of this and maxTranscriptChars wins; completions only
    dismissKey: "Escape"       # an empty string is a legal value = give that action up (same for forgetKey)
    forgetKey: "Alt+X"
    wordAcceptKey: Right       # the display name Right = the bare arrow key
    suggestionPrompt: ""       # empty = built-in template (whitespace-only counts as empty)
    completionPrompt: ""
    suggestionReasoningEffort: ""  # empty = not sent = the route's own default; efforts are declared per provider, per model
    completionReasoningEffort: ""
    languageMode: auto         # auto, or pin one (zh / zh-TW / en / ja / ko / ru / fr / de / es)
    uiLocaleWeight: 100        # applies in auto mode only
    hotnessMaxEntries: 2000    # hotness table entry cap (50-10000); lowering it converges at once, pinned entries are exempt
    showFailureNote: false     # off by default. on = a one-line reason above the input when nothing is offered; off only hides that line, the browser console still gets it
```

### How long generation takes

The waiting expectation for pause completion is in [What it is](#what-it-is) above. The reasoning effort defaults to empty, which means the plugin does not send the key and the route keeps its own default, because efforts are declared **per provider and per model** and sending one the route does not declare gets refused. It is not a "thinking off" switch either: only routes that explicitly declare `off` / `none` accept those values.

Switching models is the bigger lever for latency; tuning the effort is the smaller one.

<div align="center">
  <img src="docs/settings-card.png?v=4" width="640" alt="Top of the settings card: display settings plus the LLM next-suggestion section"/>
</div>

<div align="center">
  <img src="docs/settings-keybinds.png?v=1" width="640" alt="Shortcuts is a keybinding table: three groups, six rows, keycaps and switches on the right, Appearance and Language settings below"/>
</div>

Both images are the real render of this card on a real host (DSH 0.2.2-rc.1); the screenshot predates the 2026-12-23 default changes and shows the values from then.

## Security

- By default the last three turns go to the suggestion model, with common credentials masked before sending; output is purified and unqualified replies are silently discarded.
- Everything is bounded: input bytes, output tokens and timeout are capped; one generation per turn, a new turn supersedes the old result, and unmounting aborts in-flight requests.

## Supported DSH kernels

| Kernel generation | Status |
|---|---|
| `0.1.2-rc.1` | supported (one visible difference, see below) |
| `0.1.5-rc.3` | supported |
| `0.1.7-rc.1` / `0.1.7-rc.2` | supported |
| `0.2.0-rc.2` / `0.2.1-rc.2` | supported |
| `0.2.2-alpha.2` / `0.2.2-rc.1` / `0.2.2-rc.5` | supported |
| `0.2.3-alpha.4` | supported (alpha; mount / gate / type / projection faces measured, **GUI and settings faces undetermined**) |
| `0.3.0-rc.1` | supported (rc; mount / gate / type / projection faces measured, **GUI and settings faces undetermined**) |
| `0.3.0-rc.2` | supported (rc; four faces measured + **GUI face has a real-GUI screenshot**; settings face undetermined) |
| `0.3.0-rc.3` | supported (rc; four faces measured + **GUI face has a real-GUI screenshot**; settings face undetermined) |
| `0.3.0-rc.4` | supported (rc; four faces measured + **GUI face has a real-GUI screenshot**; settings face undetermined) |
| `0.3.0-rc.5` | supported (rc; four faces measured + **GUI face has a real-GUI screenshot**; settings face undetermined) |
| `0.4.0-alpha.1` | supported (**alpha**; four faces measured + **GUI face has a real-GUI screenshot**; settings face undetermined). First 0.4 prerelease — **not a commitment to `0.4.0` final** |
| `0.4.0-rc.2` | supported (rc; four faces measured + **GUI face has a real-GUI screenshot**; settings face undetermined). `latest` and `next` both point here — **not a commitment to `0.4.0` final** |

Declared in `package.json` as `engines.dsh` — **derived from the generation ledger** (`scripts/cross-kernel/generations.ts`), never hand-copied; see [docs/cross-kernel-support.md](docs/cross-kernel-support.md):

```
>=0.1.2-rc.1 <0.1.3-0 || >=0.1.5-rc.3 <0.1.6-0 || >=0.1.7-rc.1 <0.1.8-0
|| >=0.2.0-rc.2 <0.2.1-0 || >=0.2.1-rc.2 <0.2.2-0 || >=0.2.2-alpha.2 <0.2.3-0
|| >=0.2.3-alpha.4 <0.2.4-0 || >=0.3.0-rc.1 <0.5.0-0 || >=0.4.0-alpha.1 <0.5.0-0
```

Node needs `^22.19 || >=24`. The six kernel-scoped `@deepseek-ai/dsh-*` peers carry the same
derived string.

The host model catalog's **remote endpoint was renamed at `0.2.3-alpha.4`** (`remote.session.modelCatalog()` → `remote.models.catalog()`; the old name is fully removed on newer kernels). This plugin supports both and picks the endpoint by capability probe, never by version number. Per-generation evidence lives in `src/kernel-compat.ts`.

Three boundaries:

- **`0.1.1-rc.2` is not supported.** Its front end does not provide the settings service this plugin depends on, so it would install and never activate.
- **The `0.2.3` line is in scope from `alpha.4` only**: `0.2.3-alpha.1` to `alpha.3` sit below the
  verified lower bound. A `0.2.3` final release gets its own ledger entry and re-run, as every rc did.
- **`0.2.2` / `0.3.0` final** likewise need their own entries: the ledger records the rcs, and only
  a re-run on the final release counts. `0.3.0-alpha.1` is **also** out of scope (the lower bound
  is `rc.1`) — it is the revision `rc.1` superseded.
- **`0.4.0-alpha.1` is an alpha**: the first 0.4 prerelease. Registering it only stops the
  declaration face from shutting the whole 0.4 line out; it is **not a commitment to `0.4.0` final**,
  which gets its own entry and re-run.
- **Tuples that were never run are rejected**: `0.1.3` / `0.1.6` / `0.2.2-alpha.1` /
  `0.3.0-alpha.1` all judge false. That is the direct result of Gitea #254 replacing the caret
  union with per-generation clauses — the old form admitted them by accident.

One visible difference:

| Generation | What you see |
|---|---|
| `0.1.2` | Turning on "stream suggestion frames" has no effect: the suggestion still appears in one piece, because that generation does not expose the generation start/end edge. Everything else works as described |

The per-cell verification ledger (17 generations x 5 faces, including which faces cannot be judged on this machine) is in [docs/verification.md](docs/verification.md) (Chinese).

## Known limitations

- The cross-session hotness table is persisted (`~/.dsh/storages/suggest_ghost_hotness.json`), so frequencies survive a restart. On a host composition without a storage domain (a minimal headless one) it degrades to in-memory and clears on restart. **Only phrases seen twice or more (or ones you pinned) reach disk**: a line typed once is written nowhere, so it still shows up in the hotness panel **for this process** but is not restored after a restart. That costs no completion quality - a once-typed phrase cannot rank into any top-K (the panel pushes the top 50), and the text itself still lives in session history, where history prefix completion finds it.
- After a restart, history completion and the previous suggestion are available immediately; a suggestion for a **new** turn still requires that turn to finish - that is inherent to predicting the next prompt, not startup latency.
- The hotness panel shows the pushed top-50 snapshot ("N total" reports the full count); host-side search beyond the top-K is not implemented.
- Delete in that panel only clears the current tally - typing the same text again re-counts it; pin is the "never evicted" semantic. "Never suggest this line again" is the ghost's `forgetKey` (see [Configuration](#configuration)), a different action from Delete.
- LLM suggestions cover the current session only; enable "cross-session search" to include text from other sessions as candidates.
- Every completed turn triggers one suggestion model call, regardless of whether the input box has content. Turn it off in the card to save tokens.
- A fresh instance started after unmounting the plugin may replay the last leftover payload (it looks like an old suggestion appearing on page load). A refresh clears it and later generations are unaffected.

## For plugin developers

- Edit `src/`, build `lib/`, commit both. The host loads the working copy the profile symlink resolves to, which is not necessarily the one you are editing: run `node scripts/artifact-freshness.ts` before you start.
- To verify host-side changes without a restart, use `pnpm run sandbox` for an isolated instance.
- Branch, PR and comment conventions are in [docs/gitea-workflow.md](docs/gitea-workflow.md) (Chinese).

The outward contract is `EditableFields` in `src/index.ts`: the 40 `.volatile()` items the kernel projects into the settings form. What an empty value means differs per field - `provider` and `model` must be a pair, an empty `dismissKey` or `forgetKey` means "give that action up", and an empty or whitespace-only prompt means "use the built-in template".

## Technical documentation

**The full index is [`docs/README.md`](docs/README.md)** (Chinese; the first two entries have English counterparts). The most-used entries:

- [The development loop and artifact discipline](docs/development.en.md): module map, which copy the host loads, applying host-side changes without a restart, cold-start semantics
- [Cross-kernel support: two calibres, the settings migration, how to reproduce it](docs/cross-kernel-support.en.md)
- [Per-cell verification ledger](docs/verification.md) (Chinese)
- [Kernel settings-channel pitfalls](docs/internals-cordis-settings-pitfalls.md) (Chinese)
- [Gitea collaboration flow](docs/gitea-workflow.md) (Chinese)

## License

MIT (c) wujue. The security and generation pipelines were implemented with reference to [dsh-suggest-prompt](https://github.com/studyzy/dsh-suggest-prompt) (MIT).


<div align="center">
  <img src="docs/logo-peek.png?v=1" width="150" alt=""/>
</div>
