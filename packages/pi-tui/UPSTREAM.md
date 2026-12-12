# pi-tui upstream

The fork is the diff against the pinned upstream tree. This file records **why** those diffs exist, not where they live. Paths and function names move when upstream refactors; intents do not.

## Last Sync Point

Update this section after every sync. Do not reuse the previous range.

- **Repo:** `https://github.com/earendil-works/pi.git`
- **Subtree:** `packages/tui`
- **Commit:** `cf419553da817fefd2f86f170ff3e93eff0bfd28` (2026-11-26; v1.6.1 plus upstream main through this commit)
- **This commit is an upstream marker.** It may not exist in this repo's object database.

## Reconstruct the fork

Done when the **file list** of `packages/tui` at the Last Sync Point versus this directory is on screen, with scaffolding excluded, and every named path has been opened as a per-file diff.

```bash
sha=<sha>
tmp=$(mktemp -d)
git clone --filter=blob:none --sparse https://github.com/earendil-works/pi.git "$tmp/pi"
git -C "$tmp/pi" sparse-checkout set packages/tui
git -C "$tmp/pi" fetch --depth 1 origin "$sha"
git -C "$tmp/pi" checkout --detach FETCH_HEAD
diff -rq \
  --exclude package.json \
  --exclude AGENTS.md \
  --exclude UPSTREAM.md \
  --exclude CHANGELOG.md \
  --exclude vitest.config.ts \
  --exclude node_modules \
  --exclude dist \
  "$tmp/pi/packages/tui" packages/pi-tui
```

Run from the monorepo root. Replace `<sha>` with the Last Sync Point commit. Do not dump a recursive unified diff of the whole tree.

Then diff a named file yourself, for example:

```bash
diff -u "$tmp/pi/packages/tui/src/components/editor.ts" packages/pi-tui/src/components/editor.ts
```

The file list is an index, not the contract. Cards below are the contract: behaviors we must not lose.

For each per-file diff, decide only this:

- If it changes **behavior** already described by a card, keep it.
- If it changes **behavior** no card describes, do not keep it quietly — drop it or add a card.
- Otherwise leave it. Extra files are normal (style, identity, tests, docs). Do not invent cards for them, and do not revert them just to shrink the list.

If a `keep` card has no matching behavior left, mark it `absorbed` (do not delete the card).

## Add a local patch

Done when all of the following hold:

1. The behavior cannot live in `apps/kimi-code/src/tui`.
2. A new intent card is in this file (decision / why not in the app).
3. A test fails without the change and passes with it.
4. Reconstructing the fork shows a per-file diff this card explains.

Prefer an optional argument, callback, or default-off switch. Defaults match upstream.

## Sync from upstream

Done when all of the following hold:

1. The target upstream ref is written down before any copy.
2. Files are ported, not wholesale-copied. New upstream files are added explicitly and read.
3. `package.json` `name`, `exports`, `imports`, and the `test` script stay ours.
4. The fork is reconstructed against the **new** Last Sync Point. Every `keep` intent still has a matching per-file diff, or is marked `absorbed`.
5. `pnpm --filter @moonshot-ai/pi-tui test` passes.
6. The Last Sync Point section is updated to the new commit. Do not reuse the previous range.

When upstream reworked a module (new abstractions, renamed concepts, changed data flow), port by behavior against the intent cards. Do not merge by file identity.

## Intents

Each card: **decision** and **why not in the app**. Status is `keep` or `absorbed`.

### wide-grapheme-does-not-recurse — keep

**Decision:** A single grapheme wider than the terminal does not recurse until the stack overflows.

**Why not in the app:** Wrap lives inside the editor's line breaker, before any host render.

### non-positive-width-is-one-column — keep

**Decision:** A zero or negative reported width is treated as one column before children render.

**Why not in the app:** Width is clamped at the container entry; children never see the illegal value.

### overwide-lines-truncate — keep

**Decision:** A rendered line wider than the terminal is truncated. The renderer does not write a crash log and throw.

**Why not in the app:** The width check is on the differential render path after components return.

### negative-width-repeat-does-not-throw — keep

**Decision:** Blank lines, rules, and editor borders clamp their repeat count to ≥ 0 so a negative width does not throw.

**Why not in the app:** The `repeat` calls sit in built-in component render, not in the host.

### unchanged-lines-reuse-processed-output — keep

**Decision:** A line whose raw string is reference-identical to the previous frame reuses that frame's processed output (truncate, normalize, reset). Steady frames cost pointer compares plus work on changed lines.

**Why not in the app:** This is the main-screen render hot path. The host cannot intercept per-line processing.

### editor-history-host-hooks — keep

**Decision:** The host can filter history entries, decorate a recalled entry, and save/restore its own state next to the history draft.

**Why not in the app:** History recall mutates editor state internally; the host is not on that path unless the editor calls out.

### editor-clear-history — keep

**Decision:** `Editor.clearHistory()` clears the editor's stored prompt history and resets any in-progress history recall index, so a host switching working directories can swap in the new directory's history cleanly.

**Why not in the app:** Prompt history and its recall cursor are private fields on `Editor`; the host cannot clear or reset them without recreating the editor instance.

### unbracketed-paste-enter-is-newline — keep

**Decision:** After a rapid burst of unbracketed printable characters, Enter inserts a newline instead of submitting.

**Why not in the app:** Submit-versus-newline is decided when the editor handles Enter, before any host callback.

### set-text-can-keep-paste-markers — keep

**Decision:** Replacing editor text can keep the paste-marker registry for markers that still appear in the new text.

**Why not in the app:** Upstream `setText` always clears the registry. A subclass that rewrites the buffer cannot preserve live markers without this option.

### at-completion-searches-multiple-roots — keep

**Decision:** `@` file completion searches additional workspace roots through fd and dedupes by absolute path.

**Why not in the app:** The file walker is inside the combined autocomplete provider.

### opt-in-gitignored-at-completion — keep

**Decision:** `CombinedAutocompleteProvider` accepts a default-off `includeGitignoredFiles` option. When enabled, `@` completion scores ordinary fd matches first, supplements them with deduplicated `--no-ignore-vcs` matches unless the 20-item cap is already filled with the highest-scoring ordinary matches, and then ranks by score before ignored status. The existing signal, hidden-file arguments, `.git` exclusions, root fan-out, scoring, and 20-item cap are shared by both phases.

**Why not in the app:** The ordinary and supplemental fd walkers feed the same internal absolute-path dedupe and ranking pipeline. An app wrapper would have to replace that pipeline and could not avoid duplicate scans when the ordinary result already fills the list.

### autocomplete-preserves-literal-wrappers — keep

**Decision:** Path completion tries the prose-stripped token first, then retries the original token when no file matches. Unmatched leading wrappers in real filenames therefore remain valid path characters.

**Why not in the app:** Token extraction and file lookup both live inside the combined autocomplete provider.

### native-absolute-path-completion — keep

**Decision:** Path completion and `@` scopes treat any prefix the host platform considers absolute as absolute, and a trailing platform separator as a directory. On Windows, `C:\…`, `C:/…` and UNC prefixes list that directory instead of being joined onto the working directory. On POSIX this is the same as upstream's `/` checks.

**Why not in the app:** Prefix classification and the directory lookup both live inside the combined autocomplete provider.

### autocomplete-provider-preview-scheduling — keep

**Decision:** Providers may set `autocompleteDebounceMs` and `getAutocompletePreview`. The editor retains the last authoritative suggestions with their input context, applies a provider preview while the existing debounce timer is pending, and always runs the trailing request. Previews never replace the authoritative cache; cancellation clears it. Providers without these optional members retain the upstream 20ms debounce and no-preview behavior.

**Why not in the app:** Debounce, abort/start-token invalidation, request sequencing, and authoritative response acceptance are private editor state. An app-side timer or preview cache would create a second scheduler that could race the editor's own requests.

### opt-in-inline-slash-autocomplete — keep

**Decision:** When enabled, `/` after whitespace mid-input or at the start of a later line opens autocomplete, and further token characters refresh the in-flight request.

**Why not in the app:** Slash detection is inside the editor's input handler, before the provider runs.

### marked-completion-enter-does-not-submit — keep

**Decision:** Autocomplete items may carry opaque host data. Confirming a host-marked item with Enter applies the completion and does not submit. Unmarked slash completions still submit on Enter.

**Why not in the app:** Enter-to-submit is handled in the editor while the completion list is open.

### autolink-stops-at-cjk-punctuation — keep

**Decision:** A bare URL followed by CJK or full-width punctuation does not swallow those characters into the link text and href. Balanced full-width parentheses stay in the URL, matching GFM's ASCII-paren rule.

**Why not in the app:** Autolink matching is in the markdown tokenizer.

### fullscreen-nav-falls-through-when-idle — keep

**Decision:** Fullscreen can swap the layout root. When the primary scroll view has nothing to scroll, viewport keys go to the focused component. Terminal focus in/out reports are not consumed, so app-level listeners still see them.

**Why not in the app:** Viewport key handling and focus-report consumption sit in the alternate-screen input path.

### input-click-uses-prompt-width — keep

**Decision:** Click-to-position in `Input` subtracts the configured prompt's visible width instead of the default two columns.

**Why not in the app:** The click-to-caret mapping is inside `Input.handleMouse`, before any host callback.

### alt-screen-search-field-forwards-mouse — keep

**Decision:** The fullscreen search component forwards pointer input on its text row to the embedded `Input` with translated coordinates, so the caret can be positioned by mouse. Navigation-button hit regions are unaffected.

**Why not in the app:** The search component and the overlay mouse dispatch both live in the library; the app cannot reach the inner `Input`.

### export-mouse-dispatch-result — keep

**Decision:** The package entry exports the `TuiMouseDispatchResult` type so hosts can type components that delegate mouse events to children.

**Why not in the app:** Type-only export surface; the app cannot name the base `Container.handleMouse` return type without it.

### mouse-dispatch-accounts-for-cropped-rows — keep

**Decision:** When the layout crops an over-tall component to keep its cursor row visible, alternate-screen mouse dispatch includes the box's `lineOffset` in the local coordinate transform and uses the uncropped rendered height, so clicks map to the rows actually displayed.

**Why not in the app:** The crop offset is computed inside the layout engine and the translation happens in the alternate-screen dispatch path.

### input-scroll-origin-aligns-to-grapheme — keep

**Decision:** The cached horizontal-scroll origin used for click mapping in `Input` is the grapheme boundary actually displayed first, not the raw column the scroller chose.

**Why not in the app:** The scroll origin is computed inside `Input.render`; the click mapper only sees the cached value.

### viewport-layout-effects — keep

**Decision:** Fullscreen hosts can register synchronous `addLayoutEffect` callbacks after layout and search reveal, before terminal output. An effect's `requestRender` coalesces into another complete layout pass without invalidating component caches; only the settled frame is written. Search keeps its selected occurrence while effect-driven layout shifts rendered rows; selections retain their content when effects only add or remove leading empty rows. Effects must converge within ten passes or rendering throws. With no effects registered, the existing rendering path is preserved.

**Why not in the app:** The settled scroll state and the opportunity to repeat layout before terminal output belong to the alternate-screen render path. Hosts cannot reach this point through component composition alone.

### refocus-mouse-guard — keep

**Decision:** An optional `refocusMouseGuardMs` suppresses mouse-button gestures immediately after a terminal focus-in report, before they can activate controls, move a caret, start a selection, or open a link. The default is zero, focus reports still reach host listeners, and wheel handling is unchanged.

**Why not in the app:** The alternate-screen renderer consumes mouse input before later host listeners and owns the component, selection, and OSC 8 activation paths. The app cannot guard all of them through component composition.

### program-status-optional-capability — keep

**Decision:** `Terminal` implementations may omit `setProgramStatus`. Hosts that require reporting declare that capability locally instead of forcing every custom terminal to add a no-op method.

**Why not in the app:** The optional method belongs to the public terminal interface; changing all custom implementations in the app would not make third-party implementations compatible.

### program-status-child-records — keep

**Decision:** OSC 7501 supports `id` and `title`, caches one report per record, clears an id subtree, clears every record during direct-exit restoration, and replays every live record after terminal restart. Invalid ids throw instead of falling back to the root record.

**Why not in the app:** Record replacement, subtree clearing, capability-gated output, and restart replay share the terminal lifecycle that already owns root program status.

### program-status-multiplexer-routing — keep

**Decision:** In tmux, program-status reports and clears use DCS passthrough. Auto mode uses the Rex environment fallback and does not send a support query in tmux, screen, or zellij; explicit enablement still reports the root record.

**Why not in the app:** The terminal owns capability detection, replay, stop, and direct-exit restoration. An app wrapper around ordinary reports would leave the other lifecycle paths unwrapped.

### shared-animation-frames — keep

**Decision:** `requestAnimationFrame` and `cancelAnimationFrame` on the TUI work like the browser's. A request runs once; every callback of a frame gets the same timestamp on the `performance.now()` clock; frames are never replayed after a late wake. By default they land on a fixed `ANIMATION_FRAME_INTERVAL_MS` grid. `setAnimationFrameRate` on `TuiBase` takes a whole number of frames per second from 1 to `MAX_ANIMATION_FRAME_RATE` and throws `RangeError` on anything else; after it, the next frame comes one new interval after the last frame. One unref'd timer serves all requests and exists only while a request is pending. A throwing callback does not stop the other callbacks or later frames, and the first error is rethrown in a microtask. `stop()` pauses frames and keeps the requests; `start()` resumes on the next frame. An optional constructor clock lets tests drive frames by hand. Without one, each scheduler keeps the global timers and `performance.now` it found when it was created, so a running frame chain never moves onto fake timers that a later test installs. With no requests, behavior matches upstream.

**Why not in the app:** Pausing and resuming must follow the renderer's own `stop()` and `start()`, which hosts such as the external editor call directly. One clock in the renderer also lets every animated component share one timer and one frame time. The host sets the frame rate there for the same reason: the timer and the grid belong to the renderer, and no component sees the others' requests.

### alt-screen-search-bindings-and-open-search — keep

**Decision:** Default alternate-screen search keybindings in `TUI_KEYBINDINGS` use `["ctrl+f", "ctrl+shift+f"]` for `tui.altScreen.search`, `["up", "shift+enter", "ctrl+shift+g"]` for `tui.altScreen.searchPrevious`, and `["down", "enter", "ctrl+g"]` for `tui.altScreen.searchNext`. `TuiAltScreen.openSearch(query?)` idempotently opens or refocuses transcript search (when the active layout has a searchable scroll view) and optionally prefills a single-line sanitized query with the cursor at the end via `Input.setCursor(position)` (paired with `Input.getCursor()`). When primary search navigation keys are `up`/`down`, `AltScreenSearchComponent` renders semantic `↑ Previous` and `↓ Next` labels (with narrow fallback `↑ ↓`), and whitespace-only queries do not show `No matches`. The `tui.altScreen.search` binding requires a searchable scroll view so full-screen layout takeovers without a `ScrollView` keep their own `Ctrl+F` handling. While transcript search is active, non-wheel mouse focus transfers to a component outside the search overlay close active search before moving focus, whereas wheel events, clicking search controls, and drag-selecting transcript text keep search open; when search is inactive, wheel focus requests keep upstream semantics.

**Why not in the app:** Default keybindings live in `TUI_KEYBINDINGS` shared by all `pi-tui` components; search overlay lifecycle, `ActiveSearch` state, viewport key dispatch, mouse focus dispatch, search label formatting, and `Input` cursor positioning are private to `TuiAltScreen`, `AltScreenSearchComponent`, and `Input`.

### kitty-caps-lock-modified-letter-normalization — keep

**Decision:** When Kitty CSI-u input reports an uppercase Latin letter (`A`–`Z`) with Caps Lock and any non-lock modifier (`ctrl`, `alt`, `super`, or `shift`) active, key matching and `parseKey` normalize the letter identity to lowercase so modified letter bindings match while plain Caps Lock uppercase text input stays unaffected.

**Why not in the app:** `KeybindingsManager`, `TuiAltScreen`, and all `pi-tui` components dispatch keybindings directly through `keys.ts` before any app component input handler runs.

### box-layout-and-borders — keep

**Decision:** `Box` is a layout-participating `Container` configured via `BoxOptions` (`border`, `borderStyle`, `borderColor`, `title`, `padding`), defaulting to zero padding and no border. In fullscreen layout frames it insets its child clip rectangle inside its border and padding, allocates its inner height to a single child (such as `ScrollView`) or stacks multiple children vertically, renders its frame even when empty, and paints borders outside the child clip so scrollbars and text selection stay inside the frame.

**Why not in the app:** `LAYOUT_NODE` is internal to `pi-tui`; an app-level wrapper around `ScrollView` collapses it into a leaf component without viewport clipping, scrollbar geometry, wheel routing, or offscreen text selection.

### scroll-view-on-scroll-and-overscroll-contain — keep

**Decision:** `ScrollViewOptions.onScroll` notifies callers whenever `scrollTop` changes (via `scrollTo`, `scrollBy`, `scrollToStart`, `scrollToEnd`, or layout clamping), and `TuiAltScreen.routeWheel` zeroes remaining wheel delta when stopping at a `ScrollView` with `overscroll: "contain"` so wheel overscroll does not leak to `primaryScrollView`.

**Why not in the app:** Wheel routing to `primaryScrollView` and scrollbar-drag `scrollTo` happen inside `TuiAltScreen` and `ScrollView`; intercepting `handleMouse` in the app bypassed viewport-only render caching and missed scrollbar drags.

### component-click-horizontal-cell-tolerance — keep

**Decision:** Component-handled pointer gestures synthesize `click` (and preserve consecutive `clickCount`) when the pointer stays on the pressed row and within at most 1 horizontal column (`|dx| <= 1`, `dy === 0`) between `press` and `release`, dispatching `click` at the pressed coordinates.

**Why not in the app:** `TuiAltScreen.handleMouseEvent` suppresses `click` synthesis before calling component mouse handlers whenever `mousePressMoved` flips.

### alt-screen-mouse-tracking-after-terminal-start — keep

**Decision:** `TuiAltScreenOptions.mouseTrackingAfterTerminalStart` is a default-off switch. When omitted or `false`, `TuiAltScreen` keeps the upstream ordering and writes alternate-screen entry (`?1049h`) and the mouse-tracking DECSET burst together in `beforeTerminalStart()`. When `true`, `?1049h` stays in `beforeTerminalStart()` and the mouse-tracking burst is written in `afterTerminalStart()`, after raw mode and Windows VT input are active; on Windows (`process.platform === "win32"`), `TuiAltScreen` also schedules unref'd idempotent re-assertions at 50ms and 200ms (cleared on stop, exit restore, or restart and guarded on active alt-screen state). Windows ConPTY drops mouse-tracking modes written while stdin is still cooked (or resets them when console mode transitions), and pre-1.22 Windows Terminal (`OpenConsole.exe`) flushes `SetConsoleMode` on an asynchronous render thread that can still race a single synchronous post-start write; either failure leaves the host terminal in alternate-screen cursor-key fallback and makes the wheel recall prompt history instead of scrolling the transcript. Keeping `?1049h` before `terminal.start()` keeps the Kitty keyboard-protocol stack attached to the alternate screen. Kimi Code enables this option in `createInteractiveTui` for all fullscreen sessions and mode switches.

**Why not in the app:** The ordering between alternate-screen output, raw-mode/VT-input setup, and mouse tracking — plus cancelling delayed re-assertions across `start()`, `stop()`, and exit-restore transitions — is owned by `TuiBase` and `TuiAltScreen`; an app wrapper cannot insert or manage the mouse burst at those lifecycle points without replacing the renderer. Keeping the switch default-off preserves upstream behavior for other library consumers.
