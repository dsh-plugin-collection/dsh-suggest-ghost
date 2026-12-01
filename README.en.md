<div align="center">
  <img src="docs/banner.png?v=2" alt="dsh-suggest-ghost — ghost autocomplete for DeepSeek Harness Web"/>
</div>

# dsh-suggest-ghost

**English** | [简体中文](README.md)

[![version](https://img.shields.io/badge/version-0.12.0-0EA5E9)](https://github.com/dsh-plugin-collection/dsh-suggest-ghost)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![DSH](https://img.shields.io/badge/DeepSeek%20Harness-0.1.2--0.2.2--rc.5-4D6BFE)](https://github.com/deepseek-ai/deepseek-harness)

> Input prediction plugin for DeepSeek Harness Web: after each turn completes, one auxiliary LLM call predicts your next prompt and renders it as ghost text in the input box when the draft is empty; while you type, it completes from the current conversation history by prefix match. **Tab** accepts the whole suggestion, **→** accepts word by word.

## What it is

A pure plugin mount (host listens to turn events + client-side DOM overlay) — no changes to any DSH core code. Three modes switch automatically:

- **LLM next-suggestion** (empty draft): after every completed turn, the last round of conversation is sanitized and sent to the suggestion model (by default it uses the host's deployment default route, no extra config; see [Which route the auxiliary calls use](#which-route-the-auxiliary-calls-use)) to produce "the sentence you are most likely to type next" — the same experience as Claude Code. With the long-session summary on (it is, by default), early goals and preferences survive transcript trimming, so suggestion quality does not decay with session length.
- **History prefix completion** (non-empty draft): zsh-autosuggestions style — finds prefix-matching entries in conversation history, scores by recency first, with in-session frequency and cross-session hotness as secondary signals, and renders the remaining part in gray. Full/half-width punctuation, whitespace, and case differences do not affect matching. Immediate, no network.
- **Pause completion** (non-empty draft): once typing pauses for `inlineDelayMs` (default 100ms) a completion request goes out and the rest of the sentence appears as ghost text at the caret; Tab accepts the whole thing, `→` accepts word by word. **Latency expectation**: `inlineDelayMs` only decides *when the request is sent*; the model itself measured **1.1-17s** (42 generations in the real environment on 2026-10-20: fastest 1100ms, median 4900ms, slowest 16986ms), so waiting a moment after pausing usually shows nothing yet. Typing again aborts the in-flight request and restarts it - and a completion that already arrived is still shown per the alignment rule, not dropped; every such outcome is visible in the host log (`completion-preempted` / `completion-aborted` / `completion-timeout`).

Ghost text is rendered as a DOM overlay approximation (follows the input's font and scroll), not depending on the official `setGhost` input capability, so it gives the full experience on the oldest supported generation, `0.1.2-rc.1`; keystrokes are not intercepted during IME composition.

## Preview

![Live demo: type character by character, ghost appears, Tab to accept](docs/demo.gif)

**① History prefix completion** (non-empty draft) — the draft reads 这是用于建立历史的 and the ghost paints the rest of that historical message; the small line above the input is the live key-hint line (Appearance → Key hint):

![History prefix completion screenshot](docs/mode-history-real.png)

**② LLM next-suggestion** (empty draft, auto-predicts your next step after a turn ends):

![LLM next-suggestion screenshot](docs/mode-llm-real.png)

Dark text = what you typed; gray = ghost suggestion. **Tab** accepts the whole suggestion, **→** accepts word by word. Ghost text follows the input's font and scroll rendering — it never overlaps or steals focus; if you don't like it, just ignore it and keep typing and it disappears — zero cost.

## Installation

**From npm (recommended — prebuilt, no approval needed):**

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

After installing, restart dsh web and hard-refresh the page with Ctrl+Shift+R. Works out of the box with no configuration required.

## Configuration

All settings live in the **Suggest ghost** card in Settings → Plugins and take effect immediately after saving:
card copy (field labels/hints, buttons, badges) follows the host DSH UI language. This plugin ships **Chinese and English** copy only; the host's other UI languages (Japanese, Spanish, French, German, Russian, Portuguese) **resolve to English** — the same direction the host itself declares for those locales via `fallback: "en"`, so a Japanese interface never gets handed a Chinese card. Hosts without a locale service still fall back to Chinese. Updates in real time when the language is switched in Settings, without a refresh.

| Group | Fields |
|---|---|
| LLM next-suggestion | enable toggle, input byte cap, max output tokens, max suggestion chars, reference turns, transcript char budget, long-session summary (toggle + char budget), timeout (ms), provider / model route (**both empty = follow the deployment default**), **allow inheriting the session route `inheritSessionRoute` (off by default)**, **streaming `streamingDelivery` (off by default)**, **suggestion reasoning effort `suggestionReasoningEffort` (empty by default = not sent)**, **suggestion prompt `suggestionPrompt` (empty by default = built-in template)** |
| History prefix completion | enable toggle, cross-session search, max history entries (0 = unlimited), min input chars (history). All six key actions live under Shortcuts |
| Pause completion | enable toggle, pause duration (default 100ms), min input chars (pause), completion length cap, **completion context cap `completionContextChars` (default 2000)**, **completion reasoning effort `completionReasoningEffort` (empty by default = not sent)**, **completion prompt `completionPrompt` (empty by default = built-in template)** |
| Shortcuts | **all six actions are rebindable**: `acceptKey` (accept the next suggestion), `localAcceptKey` (accept history / pause completion, Tab by default), `wordAcceptKey` (word-by-word accept, `→` by default), `regenKey` (another suggestion, `Alt+G` by default), `dismissKey` (hide the ghost, `Esc` by default; **empty = give the action up**), `forgetKey` (**never suggest this line again**, `Alt+X` by default; see below), plus two action switches that live on their own rows; the hint-line switch sits under Appearance. |
| Reading the table | One row per action, grouped by **which arbitration table owns it** (next suggestion / history · pause completion / all forms). The grouping is projected from `KEY_TABLES`, the same data the conflict check reads — it is not a layout choice. The status on the right (`off` / `not bound` / `shared key`) is also computed from that table, so the UI cannot promise a key that does nothing; a `shared key` row names the winner, as `ownerOfKey` decides it rather than as fixed copy. The real render of that table is the second screenshot at the end of this section. |
| Forget a line | With a ghost on screen, press `Alt+X` and that line leaves the candidate pool for good: it stops being completed and stops counting toward hotness (**retyping it does not bring it back**), and it is removed from Hotness management. Restore entries one by one — or all at once — from the Ignored list in the same section |
| Appearance | **key hint `showKeyHint` (off by default)**: while a suggestion is shown, one line above the input lists the live keys, following every change you make under Shortcuts; **glow around the input box `boxGlowEnabled`** and **pulse the text cursor `caretGlowEnabled`** (both off by default, experimental): two independent "is it still generating" indicators — switching both on simply stacks them |
| Language settings | **suggestion language `languageMode` (`Auto` by default)**, or pin it to Simplified Chinese / Traditional Chinese / English / 日本語 / 한국어 / Русский / Français / Deutsch / Español; in Auto the language is judged from what you typed, with the interface language as a prior, whose weight is **`uiLocaleWeight` (default 100, the card labels the range 0-500)** — higher leans harder toward the interface language, `0` ignores the interface completely. This item governs the language of the ghost text, not of the card copy (see the top of this section). One edge worth knowing: a session with **no evidence at all** (the first turn of a new conversation, no user message to judge from) takes the interface-language prior directly, and setting the weight to 0 does **not** pull that branch back to English — the weight says how much the prior counts *when there is* evidence, and there is nothing to compare against. If you read the interface in Chinese but write prompts in English, expect the first completion in Chinese; from the second turn real evidence can override it, and pinning `languageMode` is the way to fix it |
| Hotness management | frequent cross-session phrases list: pin (exempt from eviction, always leads candidates), delete, manual add (pinned by default), clear all — takes effect immediately, no save needed |

The table above follows the card's own section order (LLM next-suggestion -> History prefix completion -> Pause completion -> Shortcuts -> Appearance -> Language settings -> Hotness management); the "Reading the table" and "Forget a line" rows explain the Shortcuts section, they are not separate sections.

**Why the effort defaults to empty**: `reasoningEffort` is declared **per provider and per model**, it is not a global switch. 9 of the 18 models in this profile declare no `reasoningEfforts` at all (efficient / fast / lite, …), and sending any effort to those is rejected by the adapter **before the request goes out** (`UNSUPPORTED_REASONING_EFFORT`, measured 0-20ms). So an empty string means the plugin does not write the key and the route keeps its own default. An effort the model does not declare still does not cost you the suggestion: the host retries once without it and logs `effort_rejected=1`. Do not use it as a "thinking off" switch either — only routes that explicitly declare `off` / `none` accept those values (qfmodel rejects even `off`; its profile declares low/medium/xhigh).

> How much time an effort saves depends on the model: measured in one sandbox, `qfmodel` took 1468ms by default and 828ms with `low` (≈1.8x), while `efficient` takes 6238ms by default. **Switching the model is the bigger lever (≈4x).** First-delta latency, delta counts and the requested effort are now on the trace lines (`suggestion generated …` / `completion generated …`, carrying `first_text_delta_ms` / `first_reasoning_delta_ms` / `outcome=empty|filtered`).

You can also override by id in cordis.patch.yml (as initial values for the above). **The card itself is the authoritative list of all 39 items and their defaults**, so it is not copied here; only the items whose behaviour you cannot guess from the name are listed:

```yaml
- id: suggest-ghost
  config:
    provider: ""               # filled only together with model; one of the two = half-configured => it errors, it does not degrade
    model: ""                  # both empty = the deployment default, not this session (see "Which route the auxiliary calls use")
    inheritSessionRoute: false # on = follow this session last request route
    completionContextChars: 2000  # the smaller of this and maxTranscriptChars wins, and it applies to completions only
    dismissKey: "Escape"       # an empty string is a legal value = give the action up (same for forgetKey), so do not write null
    forgetKey: "Alt+X"
    wordAcceptKey: Right       # the display name Right = the bare arrow key
    suggestionPrompt: ""       # empty = built-in template; whitespace-only counts as empty (see "Custom prompts")
    completionPrompt: ""
    suggestionReasoningEffort: ""  # empty = not sent = the route own default; efforts are declared per provider, per model
    completionReasoningEffort: ""
    languageMode: auto         # auto, or pin one (zh / zh-TW / en / ja / ko / ru / fr / de / es)
    uiLocaleWeight: 100        # applies in auto mode only
```

What is written above is the factory default (the `.default()` of each field in `src/index.ts`), so copying it into a patch changes nothing; edit the values to change behaviour.

### How much history a continuation reads (two caps)

The pause-completion path reads the **smaller** of:

- *Transcript character budget* (`maxTranscriptChars`, default 12000) — shared by both generation paths;
- *Completion context cap* (`completionContextChars`, default 2000) — an extra ceiling on completions only.

Why completions need their own cap: they run on the path where **you are waiting** (they fire after a
100 ms pause by default), and a longer context means a slower first chunk — so this cap belongs to the
same family of latency guards as the completion reasoning effort.

The cap always existed; it was just a constant buried in the code. The consequence: raising the
transcript budget to 50000 left the history a continuation reads **unchanged** (measured: 12000 /
50000 / 200000 all yielded roughly 3 messages), and nothing in the UI explained why. It is now a
visible default — raise it if you want more context; larger is more accurate but slower. Zero or
negative values are rejected, since they would leave the continuation with no context at all and it
would only echo your draft.

The default of 2000 keeps behaviour byte-for-byte identical to before.

### Which route the auxiliary calls use

`routeOf()` in `src/generate.ts` decides which model route the suggestion and completion calls take.
Four rules, and **only the third one is "follow the session"**:

1. `provider` **and** `model` both filled ⇒ use that pair.
2. Only one of them filled ⇒ **error**, no silent fallback. Half a configuration means somebody meant
   to pin a route and stopped short; guessing which half they wanted is always wrong.
3. Both empty and `inheritSessionRoute: true` ⇒ try **the route this session's last request used**,
   fall back to the deployment default, and error if neither exists (the message names both ways out).
4. Both empty and inheritance off (**the default**) ⇒ use the host's deployment default
   (`agentDefaultModel`).

**Why inheritance is off by default**: with it on, the moment the main session switches to a broken
route (401, quota spent), suggestions and pause completions **drift along with it** and go quiet
everywhere, which the interface does not show. The cost is that the intuition "the auxiliary calls
follow the main session" no longer holds: if you want that, turn the switch on or pin the pair yourself.

In the card, provider / model are **dropdowns** fed by the host's model catalog
(`src/model-catalog.ts`); they fall back to free text only when that catalog cannot be read. Pick both
or neither.

### Custom prompts

Both generation paths expose their system prompt in the settings card —
**Suggestion prompt** (`suggestionPrompt`) and **Completion prompt** (`completionPrompt`),
one multi-line box each, up to 6000 characters.

- **Empty means the built-in template, byte for byte.** Both keys default to empty, so leaving
  them alone changes nothing about today's behaviour. Whitespace-only counts as empty too: a
  template of spaces and newlines hands the model a prompt with no instruction at all, which
  shows up as "it rambles but nothing failed" — harder to diagnose than falling back.
- **Any text you type becomes the template**, with three placeholders:

  | Placeholder | Expands to | Why it is there |
  |---|---|---|
  | `{{builtin}}` | the whole built-in template | add your own rules **around** the built-in ones without copying a full prompt, and without losing its dozen prohibitions by replacing it wholesale |
  | `{{language}}` | the output language detected for this turn | the language still comes from the *Suggestion language* setting; a custom prompt does not override it |
  | `{{maxChars}}` | that path's character cap | the cap stays a setting (`maxSuggestionChars` / completion length cap) instead of getting baked into a copied template |

  An unrecognised `{{xxx}}` is **sent as-is**: silently dropping it would look like it worked,
  and throwing would fail the whole generation in silence — both are harder to debug than
  passing it through.

  Example — keep the built-in rules and add one of your own:
  ```
  {{builtin}}

  One more rule: never suggest committing, pushing, or anything else not already asked for.
  ```

- **No restart needed.** The write goes through the kernel's volatile channel; the host marks
  its live view dirty on `settings/document-updated` and re-reads it before the next generation,
  so the very next turn uses the new prompt. The trace lines end with `prompt=custom` /
  `prompt=builtin` to answer "which one did this turn use" — that reading comes from the
  generation itself, not from re-reading the config when it lands (by then it may be a newer value).
- The 6000-character cap measures the **template**; what `{{builtin}}` expands to is not counted
  against it.
- **Output sanitising and filtering do not loosen** because you wrote your own prompt: the
  character caps, the single-line rule and the echo filter still apply. A custom prompt changes
  what the model is asked for, not what it is allowed to output.



<div align="center">
  <img src="docs/settings-card.png?v=4" width="640" alt="Top of the settings card: display settings plus the LLM next-suggestion section"/>
</div>

<div align="center">
  <img src="docs/settings-keybinds.png?v=1" width="640" alt="Shortcuts is a keybinding table: three groups, six rows, keycaps and switches on the right, Appearance and Language settings below"/>
</div>

> Both images are the real render of this card on a real host (DSH 0.2.2-rc.1), and the values shown
> are the factory defaults. The first frame is the top of the card with the LLM next-suggestion
> section; the second is the Shortcuts keybinding table (three groups, six rows), followed by the
> Appearance and Language settings sections.

## Security

- Only the last round of conversation is sent to the suggestion model, with common credentials auto-masked before sending; output is purified and unqualified replies are silently discarded
- Fully bounded end to end: input bytes / output tokens / timeout capped; re-entry guarded within the same turn, new turns invalidate stale generations, unloading aborts in-flight requests

## Compatibility

**Current status (the 2026-11-26 re-run)**: **nine generations are supported** — `0.1.2-rc.1 /
0.1.5-rc.3 / 0.1.7-rc.1 / 0.1.7-rc.2 / 0.2.0-rc.2 / 0.2.1-rc.2 / 0.2.2-alpha.2 / 0.2.2-rc.1 /
0.2.2-rc.5`, overall **9 green / 0 red / 0 undetermined** (details:
`scripts/cross-kernel/out/across-kernels-2026-11-26T09-10-45-659Z.json`; per-generation readings and
the traps live in `scripts/cross-kernel/FINDINGS.md` §22 / §23). The whole `0.2.2` line is **still a
prerelease**: the newest registered entry is `0.2.2-rc.5` (its real GUI face was added on 2026-11-20,
see the table), which is **not a promise about `0.2.2` proper**. `engines.dsh` caps at `<0.2.3-0`, so
once `0.2.2` ships, admission covers it automatically and all that is left is registering the
generation and re-running; `0.2.3-alpha.*` is **out of scope** (not registered, and engines refuses it
too). `0.1.1-rc.2` was **dropped**: its front end has no
`remote.settings` service, and cordis parks a whole fiber when a declared inject cannot be resolved —
the hard-constraint evidence and the control experiment live in `scripts/cross-kernel/FINDINGS.md`.
Everything below that mentions `0.1.1-rc.2` is historical.

| DSH kernel | admission gate | assembly + projection | type face | UI face (real GUI screenshot) | settings face (can a rebound key be written?) |
|---|---|---|---|---|---|
| `0.1.2-rc.1` | ⚪ no evaluator in this generation ⇒ **undetermined** | ✅ | ✅ | ✅ FINDINGS §13 | ⚪ no projected surface (the keys are not in the schema that generation registers), but the write is accepted and reads back ⇒ rebinding works through the client-side fallback |
| `0.1.5-rc.3` | ⚪ same ⇒ **undetermined** | ✅ | ✅ | ✅ FINDINGS §13 | ⚪ same |
| `0.1.7-rc.1` | ✅ peers only | ✅ | ✅ | ✅ FINDINGS §13 | 🟡 projection judged (all three keys are on the surface), the write cannot be judged by this harness |
| `0.1.7-rc.2` | ✅ peers only | ✅ | ✅ | ✅ FINDINGS §8 / §12 | 🟡 same |
| `0.2.0-rc.2` | ✅ peers only | ✅ | ✅ | ✅ FINDINGS §8 | 🟡 same |
| `0.2.1-rc.2` | ✅ `engines.dsh` decides alone | ✅ | ✅ | ✅ FINDINGS §8 / §12 | 🟡 same |
| `0.2.2-alpha.2` | ✅ `engines.dsh` decides alone | ✅ | ✅ | ⏳ **undetermined** (FINDINGS §20.6 — not green) | 🟡 same |
| `0.2.2-rc.1` | ✅ `engines.dsh` decides alone | ✅ | ✅ | ⏳ **never re-run** (registered on four faces only, see its notes in `generations.mjs`) | 🟡 same |
| `0.2.2-rc.5` | ✅ `engines.dsh` decides alone | ✅ | ✅ | ✅ FINDINGS §22.8 (`docs/cross-kernel-shots/0.2.2-rc.5-ui-ghost.png`, real host + real Chromium, that actual frame) | 🟡 same, with one real-instance reading (below) |

The 🟡 in that last column **is a limit of the measuring rig, not a plugin defect**: the cross-kernel
run installs the plugin as a materialised copy plus a patch entry, while the kernel's
`settings.write()` requires a configurable bundle entry for that namespace in the profile
(`dsh-settings/lib/index.js:501-504`), and the synthetic boot has none — so the write face **cannot be
tested there at all**, not even the pre-existing `_ops` / `acceptKey` writes. That is why the overall
verdict is decided by the assembly and projection faces alone and the settings face stays its own
column. The one real-instance reading: in a sandbox web host on `0.2.2-rc.5`, `localAcceptKey` was set
to `F7`, saved, and was still `F7` after a hard refresh (FINDINGS §23 / the PR !186 GUI evidence).

Four reading rules: **undetermined ≠ green** (the first two generations have no gate at all, so an
assembly GREEN does not prove admission was verified); **unmeasurable ≠ passed** (the 🟡 column proves
neither that rebinding is broken nor that it was verified); an enumerated peer list ≠ the kernel's
matching rule (see the two-calibre note below); and the UI face is the only one of the five that
answers "did the user actually see it" — it is also the one the other four most easily hide.

### Peer enumeration, and the hard gate that starts at 0.2.0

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

### The 0.1.7 settings rework (the only substantial source change)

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

### Other cross-generation choices

- **No `settingsNamespace()`**: the helper was removed in `0.1.2`, and importing it at runtime makes the whole module fail to link. It only validated and returned the branded string unchanged, so the code asserts the literal instead (`'suggest-ghost' as SettingsNamespace`).
- **No `deepFreeze` import**: `0.1.1` exports it from `dsh-llm`, `0.1.2` moved it into the new `dsh-util-values` and stopped re-exporting it — and that package does not exist on `0.1.1`, so switching the import source would only break the other generation. `src/generate.ts` ships an equivalent implementation (iterative traversal, cycle-safe, skips `AbortSignal`).
- **The client bundle takes no types from `@deepseek-ai/dsh-client-runtime`**: that package is `0.1.1`-only and was split out in `0.1.2`. `lib/client.js` was measured to have zero kernel imports (only `react`), so it is generation-independent; the minimal `ctx.remote` face is declared client-side (see `RemoteLike` in `src/client/index.ts`).
- **`source.kind` is `'user'`, not `'plugin'`**: `0.1.7` dropped the `plugin` kind and the `schedule` kind it added does not exist on `0.1.5`, so the two generations have no overlap. The field only builds a one-shot LLM request payload; it is not persisted or projected.

### Known trade-offs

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

## Development

```
Host side, src/*.ts (25 modules). Each file opens with its own responsibility comment, so this lists layers, not one line per file:
  entry + config  index.ts: turn/end(completed) -> bounded generation; the 39 .volatile() items of Config project into the card six sections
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

Tests, scripts/: smoke suites and session-log replay; cross-kernel/generations.mjs is the single source of truth for the generation list
```

### Read this before touching the settings channel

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

Contribution flow on Gitea (the correct `tea comment` form and why the wrong one
fails silently, branch/PR rules, `lib/` and main-checkout discipline) lives in
[docs/gitea-workflow.md](docs/gitea-workflow.md).

[docs/internals-cordis-settings-pitfalls.md](docs/internals-cordis-settings-pitfalls.md) covers
each as symptom, root cause, correct usage, wrong usage, with file:line and commit evidence. Every
claim there is graded as fixed, awaiting a host restart, kernel contract, or plugin-local experience,
and a pre-change checklist is at the end.

### Which copy the host actually loads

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

### Applying host-side changes without a restart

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

### Cold-start semantics (why it works right after a restart)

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

## Known limitations

- The cross-session hotness table is now persisted (host storage domain, lands in `~/.dsh/storages/suggest_ghost_hotness.json`): frequencies survive restarts instead of accumulating from zero. The storage-domain peer is optional, so a host composition without it (a minimal headless one, for instance) degrades to in-memory automatically and clears on restart
- After a restart, history completion and the previous suggestion are available immediately (the criterion is semantic, not restart timing); a suggestion for a **new** turn still requires that turn to finish — that is inherent to "predict the next prompt", not a startup delay
- The management panel lists and filters the pushed top-K snapshot (50 entries by default; "N total" shows the full count); host-side search beyond the top-K is not implemented
- - Delete only clears the current tally — typing the same text again re-counts; pin is the "never evicted" semantic. "Make this line go away forever" is the ghost's `forgetKey` (see *Forget a line* above), which is a different action from the Delete button in the hotness panel
- LLM suggestions cover only the current session; to include text from other sessions as candidates, enable "cross-session search"
- Every completed turn triggers one suggestion model call (regardless of whether the input box has content); disable it in settings to save tokens if not needed

## License

MIT © wujue. The security and generation pipelines are implemented with reference to [dsh-suggest-prompt](https://github.com/studyzy/dsh-suggest-prompt) (MIT).


<div align="center">
  <img src="docs/logo-peek.png?v=1" width="150" alt=""/>
</div>
