# pi-tui upstream

The fork is the diff against the pinned upstream tree. This file records **why** those diffs exist, not where they live. Paths and function names move when upstream refactors; intents do not.

## Last Sync Point

Update this section after every sync. Do not reuse the previous range.

- **Repo:** `https://github.com/earendil-works/pi.git`
- **Subtree:** `packages/tui`
- **Commit:** `b882d08f34f8a245c8d3ea8b057759e1b8b2054c` (2026-11-25; v1.6.1 plus upstream main through this commit)
- **This commit is an upstream marker.** It may not exist in this repo's object database.

### What the `7c22a93 → b882d08` sync took

The upstream delta is 22 source files and 19 test files (44 files, +2613/−309); its `README.md`, `CHANGELOG.md` and `package.json` are intentionally not carried. Ported source: `components/{box,editor,image,markdown,mouse-region,scroll-view,select-list,settings-list,text}.ts`, `fuzzy.ts`, `index.ts`, `keybindings.ts`, `keys.ts`, `layout.ts`, `program-status.ts`, `stdin-buffer.ts`, `terminal-image.ts`, `terminal.ts`, `tui-alt-screen.ts`, `tui-main-screen.ts`, `tui.ts`, `utils.ts`. New upstream tests (`container`, `overlay-terminal-image`, `slice-graphemes`, `suspend-signal`, `text`) and the added cases in the changed test files were translated from `node:test` to `bun:test`.

Fork-only content kept, not replaced: `src/program-resume.ts` and its test, `src/terminal-sanitize.ts`, `src/animation-frame.ts`, `src/debug-log.ts`, `src/paste-burst.ts`, `native/**` (prebuilds and build scripts), `bunfig.toml`, `test/setup.ts`, `DEVELOP.md`, and the fork's own test files. `package.json` `name`, `exports`, and the `test` script stay ours; upstream's `vitest.config.ts` was not carried.

Where upstream reworked a module the fork had already extended, the merge kept the intent cards below and adopted upstream's shape: the Markdown block-reuse cache replaced the fork's per-token prefix cache, and the fullscreen renderer now reuses the previous frame's layout output for view-only frames. `Container`, `Box`, `Text`, `Markdown`, and the app components return `readonly string[]`; the fork's Markdown tokenizer, LaTeX environments, `breaks` option, and terminal sanitizers are reapplied on top of upstream's parser.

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
5. `(cd packages/pi-tui && bun run test)` passes.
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

### markdown-fork-parser-extensions — keep

**Decision:** The vendored Markdown parser adds two local extensions upstream does not have: block math environments (`\begin{equation}`/`align`/`cases`/... as display blocks) and a `breaks` option with a second parser that preserves single newlines inside paragraphs. Both are additive and default-off/backward-compatible. The fork's tokenizer also keeps balanced full-width parentheses in bare URLs and cuts at `·`/`・` as well as the other CJK punctuation.

**Why not in the app:** The `Marked` instance, its tokenizer and its extensions are module-level state inside the component. An app wrapper cannot register a block extension the component's own render path would use, and `breaks` must be applied before the component's token cache is keyed.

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

### sixel-graphics-and-probing — keep

**Decision:** Sixel-capable terminals render images through sixel — Alacritty, foot, mlterm, yaft, contour, rio, and Windows Terminal (`WT_SESSION`; its ConPTY passes the DCS through, and the startup probe cannot detect it because ConPTY mangles both the Kitty query and the DA1 reply). `ImageProtocol` gains `'sixel'`; `isImageLine` recognizes sixel DCS lines so frame truncation and normalization leave them intact; `encodeSixel` encodes RGBA8888 pixels with a fixed 240-color palette. When the capability cache was not set explicitly, `TuiBase.start()` probes unknown terminals with the Kitty graphics query plus DA1 (1s timeout; skipped under tmux/screen/Termux).

**Why not in the app:** The protocol table, the startup probe, the DCS-aware line classification, and the encoder are all inside the library's render path; the host can only hand over pre-decoded pixels.

### viewport-layout-effects — keep

**Decision:** Fullscreen hosts can register synchronous `addLayoutEffect` callbacks after layout and search reveal, before terminal output. An effect's `requestRender` coalesces into another complete layout pass without invalidating component caches; only the settled frame is written. Search keeps its selected occurrence while effect-driven layout shifts rendered rows; selections retain their content when effects only add or remove leading empty rows. Effects must converge within ten passes or rendering throws. With no effects registered, the existing rendering path is preserved.

**Why not in the app:** The settled scroll state and the opportunity to repeat layout before terminal output belong to the alternate-screen render path. Hosts cannot reach this point through component composition alone.

### title-and-osc-payload-hygiene — keep

**Decision:** Text written into an escape sequence cannot terminate it. The OSC 8 hyperlink helper refuses a URL carrying control bytes (the link degrades to plain text) and replaces unsafe bytes; `Terminal.setTitle` strips every C0/C1 byte from an OSC 0 title, folds tabs and newlines to spaces, and writes nothing at all when the sanitized title is empty.

**Why not in the app:** The sequence-building sites are inside the library (`hyperlink`, `ProcessTerminal.setTitle`, the image encoders); every host that renders model-authored text reaches them.

### autocomplete-survives-provider-failure — keep

**Decision:** A rejection from an autocomplete provider cannot poison the request chain. Every later request awaits a normalised slot, so the failure is not rethrown forever; abort-shaped rejections stay silent; a real error is reported once per error identity through the optional `onAutocompleteError` callback, and the in-flight abort controller plus the suggestions UI are cleared so no stale loading state survives.

**Why not in the app:** The request chain, the abort controller and the completion UI are editor internals; the host only sees the callback.

### paste-marker-ids-are-never-reused — keep

**Decision:** Backspacing a paste marker releases its payload only when no remaining marker references that id (the deleted segment may have been a typed copy of a live marker). Higher ids are renumbered in registry and text from one map, so the two cannot disagree; `pasteCounter` is never decremented, so an id that was released is never handed to a later paste. Ids are therefore not contiguous after a mid-list deletion: `#1 #3` is possible.

**Why not in the app:** Marker-aware segmentation, the registry and the renumbering all live in the editor's input state machine.

### undo-snapshots-share-immutable-payloads — keep

**Decision:** Undo snapshots deep-copy only the small editor state; the paste registry is shared by reference and the stack drops its oldest snapshot past `undoDepth` (default 200), so a multi-megabyte paste is not multiplied by the number of undo steps. Sound because registry entries are replaced, never mutated in place. Backspace deletion geometry is measured on the text as it stands, so a paste renumbering that shortens the line cannot leave a character behind.

**Why not in the app:** The undo stack and the deletion path are editor internals.

### clean-frames-do-not-rearm-forever — keep

**Decision:** The coalescer keeps re-arming only while frames produce output. The frame reports that through `markFrameOutput()`, set by each renderer where it emits rows (not where it writes bytes: every frame also writes the synchronized-output wrapper and cursor placement). A request raised during a frame that emitted nothing is answered at most once more, then dropped and the pending request cleared, so the next host request still schedules a frame. Without the bound, a request raised by the render pass itself — the layout walk hands components the frame's `requestRender` callback — chains frames at 62.5 Hz on a static screen, which is a permanent CPU burn with zero output. The forced path needs its own counter because it cannot reuse the output test: `requestRender(true)` empties the previous-screen caches, so a forced frame always repaints every row and always reports output, and the output test therefore cannot distinguish a runaway forced chain from live state. A forced frame is still delivered immediately, answers a request it raised itself at most once, and then drops it, so a host forced render always starts a fresh chain.

**Why not in the app:** The re-arm lives inside the render loop's timer; the host can neither observe it nor bound it from a component.

### loader-timer-is-not-a-reason-to-live — keep

**Decision:** `Loader` unrefs its animation interval, and `Loader.dispose()` stops the animation — `CancellableLoader` inherits it and no longer carries its own duplicate. A repaint loop that runs every 80 ms is not a reason for a host process to stay alive, and a component that can be spliced out of the tree needs an explicit stop edge rather than relying on the owner dropping its last reference. The constructor still arms the animation: both in-repo users (`chat-simple`, and `CancellableLoader`'s documented example) rely on construction arming and never call `start()`.

**Why not in the app:** The interval, the frame counter and the repaint call are the component's internals; the host only sees `dispose()`.

### input-reassembly-timers-are-injectable — keep

**Decision:** `StdinBuffer` and `ProcessTerminal` accept an optional timer source (default: the process timers) covering the escape-sequence reassembly window and the Kitty negotiation buffer flush. A host that owns a scheduler can then drive both, so a partial sequence resolves on that scheduler's clock instead of the process clock; nothing on the default path changes.

**Why not in the app:** Both waits happen before any host callback runs — a partial sequence has not become a key yet, and the negotiation buffer is released inside the terminal's own input path.

### shared-animation-frames — keep

**Decision:** `requestAnimationFrame` and `cancelAnimationFrame` on the TUI work like the browser's. A request runs once; every callback of a frame gets the same timestamp on the `performance.now()` clock; frames are never replayed after a late wake. By default they land on a fixed `ANIMATION_FRAME_INTERVAL_MS` grid. `setAnimationFrameRate` on `TuiBase` takes a whole number of frames per second from 1 to `MAX_ANIMATION_FRAME_RATE` and throws `RangeError` on anything else; after it, the next frame comes one new interval after the last frame. One unref'd timer serves all requests and exists only while a request is pending. A throwing callback does not stop the other callbacks or later frames, and the first error is rethrown in a microtask. `stop()` pauses frames and keeps the requests; `start()` resumes on the next frame. An optional constructor clock lets tests drive frames by hand. Without one, each scheduler keeps the global timers and `performance.now` it found when it was created, so a running frame chain never moves onto fake timers that a later test installs. With no requests, behavior matches upstream.

**Why not in the app:** Pausing and resuming must follow the renderer's own `stop()` and `start()`, which hosts such as the external editor call directly. One clock in the renderer also lets every animated component share one timer and one frame time. The host sets the frame rate there for the same reason: the timer and the grid belong to the renderer, and no component sees the others' requests.

### paste-does-not-drop-a-pending-sequence — keep

**Decision:** When a bracketed paste begins while an escape sequence is still arriving, the tail of that sequence is no longer discarded. It is held across the paste and re-fed through the buffer when the paste ends, so it either completes with the next chunk or is released by the reassembly window like any other partial sequence.

**Why not in the app:** The split happens inside `StdinBuffer`'s own paste handling, before the bytes become a key the host could see; a dropped tail is indistinguishable from the terminal never having sent it.

### alt-screen-search-bindings-and-open-search — keep

**Decision:** This card records upstream `2bb9a98f48` (#5466, 2026-11-26), a **post-v1.6.1 delta** the fork carries ahead of the Last Sync Point. Default alternate-screen search keybindings in `TUI_KEYBINDINGS` use `["ctrl+f", "ctrl+shift+f"]` for `tui.altScreen.search`, `["up", "shift+enter", "ctrl+shift+g"]` for `tui.altScreen.searchPrevious`, and `["down", "enter", "ctrl+g"]` for `tui.altScreen.searchNext`. `TuiAltScreen.openSearch(query?)` idempotently opens or refocuses transcript search (when the active layout has a searchable scroll view) and optionally prefills a single-line sanitized query with the cursor at the end via `Input.setCursor(position)` (paired with `Input.getCursor()`). When primary search navigation keys are `up`/`down`, `AltScreenSearchComponent` renders semantic `↑ Previous` and `↓ Next` labels (with the narrow fallback `↑ ↓`), and whitespace-only queries do not show `No matches`. The `tui.altScreen.search` binding requires a searchable scroll view so full-screen layout takeovers without a `ScrollView` keep their own `Ctrl+F` handling. While transcript search is active, non-wheel mouse focus transfers to a component outside the search overlay close active search before moving focus, whereas wheel events, clicking search controls, and drag-selecting transcript text keep search open; when search is inactive, wheel focus requests keep upstream semantics. The fork keeps its own `Component.ownsViewportSearchKey` check ahead of the toggle so a full-screen reader that declares the hotkey still receives it.

**Why not in the app:** Default keybindings live in `TUI_KEYBINDINGS` shared by all `pi-tui` components; search overlay lifecycle, `ActiveSearch` state, viewport key dispatch, mouse focus dispatch, search label formatting, and `Input` cursor positioning are private to `TuiAltScreen`, `AltScreenSearchComponent`, and `Input`.

**Sync note:** The Last Sync Point stays `b882d08f34f8a245c8d3ea8b057759e1b8b2054c`. A future sync must treat `keybindings.ts`, `keys.ts`, `components/input.ts`, `alt-screen-search.ts`, and `tui-alt-screen.ts` as already carrying this delta, and must not re-apply or revert it.

### kitty-caps-lock-modified-letter-normalization — keep

**Decision:** When Kitty CSI-u input reports an uppercase Latin letter (`A`–`Z`) with Caps Lock and any non-lock modifier (`ctrl`, `alt`, `super`, or `shift`) active, key matching and `parseKey` normalize the letter identity to lowercase so modified letter bindings match while plain Caps Lock uppercase text input stays unaffected.

**Why not in the app:** `KeybindingsManager`, `TuiAltScreen`, and all `pi-tui` components dispatch keybindings directly through `keys.ts` before any app component input handler runs.

### box-layout-and-borders — keep

**Decision:** This card records upstream `87058b9085` (#5588, 2026-11-27), a **post-v1.6.1 delta** the fork carries ahead of the Last Sync Point. `Box` is a layout-participating `Container` configured via `BoxOptions` (`border`, `borderStyle`, `borderColor`, `title`, `padding`), defaulting to zero padding and no border. In fullscreen layout frames it insets its child clip rectangle inside its border and padding, allocates its inner height to a single child (such as `ScrollView`) or stacks multiple children vertically, renders its frame even when empty, and paints borders outside the child clip so scrollbars and text selection stay inside the frame. The fork's version keeps the v1.6.1 `ChildLines` identity cache: `render` reuses `renderChildLines`, inline pointer dispatch reuses the child layout cached at the event width instead of re-rendering on every pointer event, and a box whose child is itself a layout node leaves pointer dispatch to the layout frame. The frame-time dispatcher consults the box node's `skipLayoutMouseDispatch` in `isPointerTarget`, because the fork indexes pointer targets once per frame rather than filtering during dispatch.

**Why not in the app:** `LAYOUT_NODE` is internal to `pi-tui`; an app-level wrapper around `ScrollView` collapses it into a leaf component without viewport clipping, scrollbar geometry, wheel routing, or offscreen text selection.

### scroll-view-on-scroll-and-overscroll-contain — keep

**Decision:** `ScrollViewOptions.onScroll` notifies callers whenever `scrollTop` changes (via `scrollTo`, `scrollBy`, `scrollToStart`, `scrollToEnd`, or layout clamping), and `TuiAltScreen.routeWheel` zeroes remaining wheel delta when stopping at a `ScrollView` with `overscroll: "contain"` so wheel overscroll does not leak to `primaryScrollView`.

**Why not in the app:** Wheel routing to `primaryScrollView` and scrollbar-drag `scrollTo` happen inside `TuiAltScreen` and `ScrollView`; intercepting `handleMouse` in the app bypassed viewport-only render caching and missed scrollbar drags.

### component-click-horizontal-cell-tolerance — keep

**Decision:** Component-handled pointer gestures synthesize `click` (and preserve consecutive `clickCount`) when the pointer stays on the pressed row and within at most 1 horizontal column (`|dx| <= 1`, `dy === 0`) between `press` and `release`, dispatching `click` at the pressed coordinates.

**Why not in the app:** `TuiAltScreen.handleMouseEvent` suppresses `click` synthesis before calling component mouse handlers whenever `mousePressMoved` flips.

**Sync note:** The Last Sync Point stays `b882d08f34f8a245c8d3ea8b057759e1b8b2054c`. A future sync must treat `components/box.ts`, `layout-node.ts`, `layout.ts`, `components/scroll-view.ts`, and `tui-alt-screen.ts` as already carrying this delta, and must not re-apply or revert it.

### alternate-screen-wheel-scroll-accelerator — keep

**Decision:** This card records upstream `8f794b0094` (#5465, 2026-11-25), a **post-v1.6.1 delta** the fork carries ahead of the Last Sync Point. `TuiAltScreenOptions.wheelScrollLines` is `WheelScrollLines` (`"auto"` or a positive integer) instead of a fixed number, and the renderer routes every wheel event through `WheelScrollAccelerator`. In `"auto"` mode a terminal that does not accelerate wheel input itself (not local macOS, and no SSH session) moves one line for an isolated notch and up to six lines for a fast spin; on an accelerating terminal and for a fixed count every event keeps its configured lines. Alt+wheel still multiplies by five after acceleration, and an omitted option keeps the upstream default of one line. `setWheelScrollLines(lines)` resets the accelerator so a host can apply a new speed live.

**Why not in the app:** Wheel events are parsed and routed inside `TuiAltScreen`'s input path, and the per-view routing, `overscroll: "contain"` handling, and viewport-only render reuse are private to it; the host cannot rescale a delta before the scroll views see it.

**Sync note:** The Last Sync Point stays `b882d08f34f8a245c8d3ea8b057759e1b8b2054c`. A future sync must treat `wheel-scroll.ts` and `tui-alt-screen.ts` as already carrying this delta, and must not re-apply or revert it.
