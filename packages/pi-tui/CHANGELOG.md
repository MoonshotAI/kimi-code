# @moonshot-ai/pi-tui

## 0.90.0

### Minor Changes

- [#6574](https://github.com/MoonshotAI/kimi-code/pull/6574) [`bfc92de`](https://github.com/MoonshotAI/kimi-code/commit/bfc92de5135d38e17a35ab624de0729559123733) Thanks [@Grapedge](https://github.com/Grapedge)! - Colors are written down to 256 or 16 colors with chalk's conversions, and not at all in the new `none` mode; `TerminalColorMode` adds `16color` and `none`. The new fullscreen host takes the depth as its `colorMode` option.

- [#6589](https://github.com/MoonshotAI/kimi-code/pull/6589) [`723705e`](https://github.com/MoonshotAI/kimi-code/commit/723705efa5109e67e126c9da5879f888af00b73d) Thanks [@Grapedge](https://github.com/Grapedge)! - Boxes in `@moonshot-ai/pi-tui/dom` can draw and color each border side on its own, with the CSS side properties such as `borderTopStyle` and `borderTopColor`. Setting `borderStyle` or `borderColor` now clears what the sides set, as the CSS shorthands do, and corners take the color of the top or bottom side.

- [#6574](https://github.com/MoonshotAI/kimi-code/pull/6574) [`bfc92de`](https://github.com/MoonshotAI/kimi-code/commit/bfc92de5135d38e17a35ab624de0729559123733) Thanks [@Grapedge](https://github.com/Grapedge)! - Add a modal `Dialog` to `@moonshot-ai/pi-tui/dom`. `showModal()` centers it over a backdrop that fades the screen under it and keeps the pointer away from everything under it, and its own text can be selected and copied as the page's.

- [#6380](https://github.com/MoonshotAI/kimi-code/pull/6380) [`60769bf`](https://github.com/MoonshotAI/kimi-code/commit/60769bf1e5b913ed94ba8ed13668ed8472ee56f6) Thanks [@Grapedge](https://github.com/Grapedge)! - Add the `@moonshot-ai/pi-tui/dom` entry point. It exports the elements that the new fullscreen host lays out and paints, and a function that renders them as ANSI lines for the other hosts.

- [#6571](https://github.com/MoonshotAI/kimi-code/pull/6571) [`ad26d70`](https://github.com/MoonshotAI/kimi-code/commit/ad26d70cf83991a159c585faa05fa42cd8b89085) Thanks [@Grapedge](https://github.com/Grapedge)! - Add an image element to `@moonshot-ai/pi-tui/dom`. It shows a `data:` URL image at the size a browser gives an `<img>`, and its alt text on terminals without the Kitty graphics protocol.

- [#6589](https://github.com/MoonshotAI/kimi-code/pull/6589) [`723705e`](https://github.com/MoonshotAI/kimi-code/commit/723705efa5109e67e126c9da5879f888af00b73d) Thanks [@Grapedge](https://github.com/Grapedge)! - Boxes in `@moonshot-ai/pi-tui/dom` take an `opacity`, as in CSS: what a box paints mixes with the background under it, and turns faint while the terminal has not reported its background.

- [#6668](https://github.com/MoonshotAI/kimi-code/pull/6668) [`0c29704`](https://github.com/MoonshotAI/kimi-code/commit/0c29704ef811db5cbcec8e819f0b50a541a902f3) Thanks [@Grapedge](https://github.com/Grapedge)! - On the new fullscreen host, elements outside the top layer of `@moonshot-ai/pi-tui/dom` get pointer events as those in it do, and a listener that cancels one stops what the host would do with it.

- [#6525](https://github.com/MoonshotAI/kimi-code/pull/6525) [`bd17cd1`](https://github.com/MoonshotAI/kimi-code/commit/bd17cd1f5fc3338608ea095acb02591276b6d22b) Thanks [@Grapedge](https://github.com/Grapedge)! - Add popovers to `@moonshot-ai/pi-tui/dom`: panels that float over the page next to an anchor element and receive pointer events.

- [#6574](https://github.com/MoonshotAI/kimi-code/pull/6574) [`bfc92de`](https://github.com/MoonshotAI/kimi-code/commit/bfc92de5135d38e17a35ab624de0729559123733) Thanks [@Grapedge](https://github.com/Grapedge)! - Elements in `@moonshot-ai/pi-tui/dom` are positioned as CSS `position: relative` elements: `top`, `right`, `bottom` and `left` move them, and `position: "absolute"` places them from the parent's padding box, over earlier siblings and, in a plain `Box`, outside it too. Scroll views take `scrollbarWidth: "thin"`, which draws only the thumb, and report `scrollHeight` and `clientHeight`.

- [#6571](https://github.com/MoonshotAI/kimi-code/pull/6571) [`ad26d70`](https://github.com/MoonshotAI/kimi-code/commit/ad26d70cf83991a159c585faa05fa42cd8b89085) Thanks [@Grapedge](https://github.com/Grapedge)! - The mouse wheel over a popover in `@moonshot-ai/pi-tui/dom` now scrolls the page when nothing in the popover can scroll that way, as browsers chain scrolling. A scroll view whose overscroll behavior is `contain` keeps the wheel inside, as in CSS.

- [#6668](https://github.com/MoonshotAI/kimi-code/pull/6668) [`0c29704`](https://github.com/MoonshotAI/kimi-code/commit/0c29704ef811db5cbcec8e819f0b50a541a902f3) Thanks [@Grapedge](https://github.com/Grapedge)! - `ScrollView` in `@moonshot-ai/pi-tui/dom` can scroll sideways, as a browser box with `overflow-x: auto` does, and on the new fullscreen host the sideways wheel, or Shift and the wheel, scrolls it.

- [#6574](https://github.com/MoonshotAI/kimi-code/pull/6574) [`bfc92de`](https://github.com/MoonshotAI/kimi-code/commit/bfc92de5135d38e17a35ab624de0729559123733) Thanks [@Grapedge](https://github.com/Grapedge)! - Add `Theme`, `themeColor()` and `withAlpha()` to `@moonshot-ai/pi-tui/dom`. Elements can name colors that `document.theme` paints, and colors with an opacity that mix with what is under them, down to the terminal's background, which the new fullscreen host asks the terminal for.

- [#6571](https://github.com/MoonshotAI/kimi-code/pull/6571) [`ad26d70`](https://github.com/MoonshotAI/kimi-code/commit/ad26d70cf83991a159c585faa05fa42cd8b89085) Thanks [@Grapedge](https://github.com/Grapedge)! - The editor can now give the screen cell where it last drew a position of its text, so a popup can line up with that text.

### Patch Changes

- [#6525](https://github.com/MoonshotAI/kimi-code/pull/6525) [`bd17cd1`](https://github.com/MoonshotAI/kimi-code/commit/bd17cd1f5fc3338608ea095acb02591276b6d22b) Thanks [@Grapedge](https://github.com/Grapedge)! - A click on an editor autocomplete item now inserts it also when a custom list factory built the list.

- [#6525](https://github.com/MoonshotAI/kimi-code/pull/6525) [`bd17cd1`](https://github.com/MoonshotAI/kimi-code/commit/bd17cd1f5fc3338608ea095acb02591276b6d22b) Thanks [@Grapedge](https://github.com/Grapedge)! - An editor autocomplete item selected with the mouse now stays selected when more suggestions arrive, as one selected with the arrow keys does.

- [#6571](https://github.com/MoonshotAI/kimi-code/pull/6571) [`ad26d70`](https://github.com/MoonshotAI/kimi-code/commit/ad26d70cf83991a159c585faa05fa42cd8b89085) Thanks [@Grapedge](https://github.com/Grapedge)! - While the new fullscreen host is stopped, the element trees it shows leave its document, so they no longer count as connected after another host takes over.

- [#6571](https://github.com/MoonshotAI/kimi-code/pull/6571) [`ad26d70`](https://github.com/MoonshotAI/kimi-code/commit/ad26d70cf83991a159c585faa05fa42cd8b89085) Thanks [@Grapedge](https://github.com/Grapedge)! - The new fullscreen host places each image at its own cells, so text beside an image on its rows stays and overlays draw over rows that hold images.

- [#6674](https://github.com/MoonshotAI/kimi-code/pull/6674) [`2a5067f`](https://github.com/MoonshotAI/kimi-code/commit/2a5067f5a3b2e8f1c4fbbb9afcda31c153fba1a4) Thanks [@Grapedge](https://github.com/Grapedge)! - `renderElementToAnsiLines` writes colors in the `colorMode` of the `TuiDomScreen` the element is in.

- [#6611](https://github.com/MoonshotAI/kimi-code/pull/6611) [`ad98018`](https://github.com/MoonshotAI/kimi-code/commit/ad98018c7667d2ff6462ab0e1fc388e3bb06c2ba) Thanks [@Grapedge](https://github.com/Grapedge)! - Search on the new fullscreen host finds and highlights the text that elements show instead of the lines that components render, so the characters of borders, canvases and ellipses no longer match. Its box shows in the top layer, above dialogs and popovers.

- [#6685](https://github.com/MoonshotAI/kimi-code/pull/6685) [`dd0a2f9`](https://github.com/MoonshotAI/kimi-code/commit/dd0a2f9e1fe85c1bc5e569ec9f470e52d2eb8674) Thanks [@Aries-441](https://github.com/Aries-441)! - Allow hosts to recover terminal focus on a key press or bracketed paste before input listeners consume it.

- [#6473](https://github.com/MoonshotAI/kimi-code/pull/6473) [`528345e`](https://github.com/MoonshotAI/kimi-code/commit/528345eed64d752fc6e218349dd96e61088be2b0) Thanks [@Aries-441](https://github.com/Aries-441)! - Write fullscreen mouse-tracking modes after the terminal starts, and re-assert them after startup on Windows so Windows ConPTY forwards mouse reports instead of dropping them during startup.

- [#6746](https://github.com/MoonshotAI/kimi-code/pull/6746) [`46e730f`](https://github.com/MoonshotAI/kimi-code/commit/46e730f4de1cc454fc785b5e48dfebb7a4ebb1eb) Thanks [@Aries-441](https://github.com/Aries-441)! - Keep cell size replies, SGR mouse reports, and Kitty key events with colon subparameters buffered past the input sequence timeout once their report header has arrived, so a late final byte such as `t`, `u`, or `M` is no longer typed into the editor or treated as keyboard activity.

## 0.89.0

### Minor Changes

- [#6308](https://github.com/MoonshotAI/kimi-code/pull/6308) [`7ceba4f`](https://github.com/MoonshotAI/kimi-code/commit/7ceba4f3bb62f8f81a6c6dee7b329100b6d54f40) Thanks [@Grapedge](https://github.com/Grapedge)! - Add a second fullscreen host that lays out the component tree on an element tree and writes frames through a cell buffer, drawing the same screen as the existing fullscreen host. The fullscreen viewport interface gains the host methods the CLI calls, and the TUI interface reports the focused component.

### Patch Changes

- [#6258](https://github.com/MoonshotAI/kimi-code/pull/6258) [`ca80a04`](https://github.com/MoonshotAI/kimi-code/commit/ca80a04e68dab0a67f8d5dee2d4ed4a0497fe92f) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Match workspace file suggestions and opt-in terminal `@` completion case-insensitively instead of only for all-lowercase queries, and rank exact-case matches first within the same match tier.

- [#6304](https://github.com/MoonshotAI/kimi-code/pull/6304) [`7746f84`](https://github.com/MoonshotAI/kimi-code/commit/7746f84066c5d6bf53b9c0115d4ff1bb1dc916ec) Thanks [@sailist](https://github.com/sailist)! - Add an optional `onUpdate` callback to `AutocompleteProvider.getSuggestions` so streaming providers can publish intermediate suggestion lists while keeping manually navigated selections anchored.

- [#6308](https://github.com/MoonshotAI/kimi-code/pull/6308) [`7ceba4f`](https://github.com/MoonshotAI/kimi-code/commit/7ceba4f3bb62f8f81a6c6dee7b329100b6d54f40) Thanks [@Grapedge](https://github.com/Grapedge)! - End a fullscreen row cut to the terminal width with a style and hyperlink reset, so its colors, reverse video and link no longer continue into the rows below.

## 0.88.1

### Patch Changes

- [#6065](https://github.com/MoonshotAI/kimi-code/pull/6065) [`c7e276e`](https://github.com/MoonshotAI/kimi-code/commit/c7e276e2a6fa5c9e5807ee140def778d7c897022) Thanks [@RealKai42](https://github.com/RealKai42)! - Path and `@` completion treat prefixes the host platform considers absolute, such as Windows drive-letter and UNC paths, as absolute, and a trailing platform separator as a directory, instead of joining them onto the base path.

## 0.88.0

### Minor Changes

- [#5466](https://github.com/MoonshotAI/kimi-code/pull/5466) [`2bb9a98`](https://github.com/MoonshotAI/kimi-code/commit/2bb9a98f48566416bf0f6e68549b1e34c94b8bee) Thanks [@Grapedge](https://github.com/Grapedge)! - Default alternate-screen transcript search to `Ctrl+F` with `↑`/`↓` navigation, and add programmatic search opening.

- [#5588](https://github.com/MoonshotAI/kimi-code/pull/5588) [`87058b9`](https://github.com/MoonshotAI/kimi-code/commit/87058b9085560b5d165d53a55ce6e938a134d2d4) Thanks [@Grapedge](https://github.com/Grapedge)! - Replace the positional padding and background container constructor with an options-based bordered container that participates in fullscreen viewport layout, notify callers on scroll position updates, stop contained wheel scrolling from leaking to the primary viewport, and tolerate single-column horizontal drift on clicks.

- [#5571](https://github.com/MoonshotAI/kimi-code/pull/5571) [`9f18936`](https://github.com/MoonshotAI/kimi-code/commit/9f1893628c15df2c5969cbd1b774e1cc671b0c6e) Thanks [@Grapedge](https://github.com/Grapedge)! - Add OSC 7577 program resume formatting and token extraction utilities.

- [#5462](https://github.com/MoonshotAI/kimi-code/pull/5462) [`79dc02a`](https://github.com/MoonshotAI/kimi-code/commit/79dc02a98f66ca8c4ddc2fedb63f103e26d04401) Thanks [@Grapedge](https://github.com/Grapedge)! - Sync with upstream v1.6.1 plus main commit `b882d08f3` (2026-11-25): return read-only line arrays from component rendering and reuse cached layout output on scroll-only fullscreen frames, add a required SIGTSTP suspend-signal hook method to the TUI interface (implemented on the base TUI class), add viewport input capture for focused non-overlay components such as selection lists and visible autocomplete menus, strip OSC 133 prompt markers in regular mode so terminal program status stays active, omit OSC 8 hyperlink wrappers for URLs longer than 8,192 UTF-16 units, expand fullscreen double-click word joiners to match iTerm2 defaults, add block-level markdown render caching, strip HTML comments, and fall back to raw source when rendered display math exceeds content width, rank contiguous fuzzy matches ahead of earlier scattered matches, preserve Kitty images across fullscreen redraws and hide images under overlays, deduplicate non-consecutive editor history entries, keep Enter from submitting inside path and argument completion menus, support Kitty F1–F12 keys and `ESC+CR` Shift+Enter, and skip duplicate synthetic right-click paste in Tabby on Windows while retaining all local patches.

### Patch Changes

- [#5292](https://github.com/MoonshotAI/kimi-code/pull/5292) [`8286e8f`](https://github.com/MoonshotAI/kimi-code/commit/8286e8f626bf56d5d56adec1e76f8a1cfb698b73) Thanks [@Grapedge](https://github.com/Grapedge)! - Allow clearing the terminal editor's input history.

## 0.87.0

### Minor Changes

- [#4752](https://github.com/MoonshotAI/kimi-code/pull/4752) [`5aa81c5`](https://github.com/MoonshotAI/kimi-code/commit/5aa81c5e22de5a446290e33ce02ddc259b0f5c36) Thanks [@sailist](https://github.com/sailist)! - Add opt-in gitignored-file completion and provider-specific autocomplete debounce with previews for appended queries.

- [#4618](https://github.com/MoonshotAI/kimi-code/pull/4618) [`e6ae8ed`](https://github.com/MoonshotAI/kimi-code/commit/e6ae8ed4bdd0a99a3f5d4c4dc1b19b0b2f9a4a9c) Thanks [@Grapedge](https://github.com/Grapedge)! - Add browser-style animation frame requests to the TUI: every animation shares one frame clock that ticks at most every 120 ms, pauses when the TUI stops, and resumes when it starts.

### Patch Changes

- [#4870](https://github.com/MoonshotAI/kimi-code/pull/4870) [`bd75a36`](https://github.com/MoonshotAI/kimi-code/commit/bd75a36f436c343e4cb3023b6a6f1b83ccbf62eb) Thanks [@Grapedge](https://github.com/Grapedge)! - Let the host set the animation frame rate to a whole number from 1 to 60 frames per second; frames stay 120 ms apart until it does.

## 0.86.0

### Minor Changes

- [#4347](https://github.com/MoonshotAI/kimi-code/pull/4347) [`b3c6e0a`](https://github.com/MoonshotAI/kimi-code/commit/b3c6e0a75a3b1716a360a75eed7194be9b97c176) Thanks [@Grapedge](https://github.com/Grapedge)! - Support OSC 7501 child records and tmux passthrough for program-status reports.

- [#4347](https://github.com/MoonshotAI/kimi-code/pull/4347) [`b3c6e0a`](https://github.com/MoonshotAI/kimi-code/commit/b3c6e0a75a3b1716a360a75eed7194be9b97c176) Thanks [@Grapedge](https://github.com/Grapedge)! - Add terminal color utilities, program status reporting, and wheel acceleration, with upstream input and rendering fixes.

### Patch Changes

- [#4310](https://github.com/MoonshotAI/kimi-code/pull/4310) [`8df234a`](https://github.com/MoonshotAI/kimi-code/commit/8df234a618f5ba1f5261cc1696b0cf4340989f8e) Thanks [@Grapedge](https://github.com/Grapedge)! - Add an opt-in guard that ignores mouse-button gestures immediately after the terminal regains focus.

## 0.85.0

### Minor Changes

- [#4031](https://github.com/MoonshotAI/kimi-code/pull/4031) [`33e368a`](https://github.com/MoonshotAI/kimi-code/commit/33e368a1eff8d958856af8e2fb64f4db122b2247) Thanks [@Grapedge](https://github.com/Grapedge)! - Add fullscreen layout effects that settle render requests before terminal output.

## 0.84.5

### Patch Changes

- [#3780](https://github.com/MoonshotAI/kimi-code/pull/3780) [`486dcd2`](https://github.com/MoonshotAI/kimi-code/commit/486dcd26c76f2854fc351515a45d8f0fc2d31ed6) Thanks [@Grapedge](https://github.com/Grapedge)! - Re-baseline the fork on upstream pi-tui v0.85.1 plus upstream main up to `53816d7` (2026-09-14), which adds component mouse input (`handleMouse`, `MouseRegion`), a bordered fullscreen search panel with clickable navigation and a jump-to-end indicator, native clipboard helpers for darwin/win32/linux-X11 (the platform modules are renamed to `darwin-platform`, `win32-platform`, and `linux-platform-x11`), main-screen render chunking for large outputs, terminal capability overrides, and Alt-modified wheel scroll acceleration. Upstream also removed the library's own `PI_*` environment/config reads; logging destinations are now constructor-provided only. All local patches are retained: narrow-terminal hardening, overwide-line truncation, processed-line render caching, editor history hooks, the paste-burst fallback, inline slash autocomplete, host-marked completions, CJK-aware autolinks, fullscreen nav fall-through, and multi-root `@` completion.

## 0.84.4

### Patch Changes

- [#2935](https://github.com/MoonshotAI/kimi-code/pull/2935) [`44a6c70`](https://github.com/MoonshotAI/kimi-code/commit/44a6c70e66762ea9e122f8dceae16dc759086a7c) Thanks [@chengluyu](https://github.com/chengluyu)! - Add an opt-in inline slash autocomplete trigger that fires after whitespace mid-input.

## 0.84.3

### Patch Changes

- [#2917](https://github.com/MoonshotAI/kimi-code/pull/2917) [`6cf315b`](https://github.com/MoonshotAI/kimi-code/commit/6cf315b7bdea8a04cfaeba1bb8931c1730853aec) Thanks [@wbxl2000](https://github.com/wbxl2000)! - Stop GFM autolinks at CJK/full-width punctuation so a bare URL followed by CJK text no longer swallows the CJK characters into the link target.

## 0.84.2

### Patch Changes

- [#2830](https://github.com/MoonshotAI/kimi-code/pull/2830) [`ec84a6f`](https://github.com/MoonshotAI/kimi-code/commit/ec84a6f9a3eb35e1118f8a327f7a11b3978a899c) Thanks [@liruifengv](https://github.com/liruifengv)! - Add fullscreen groundwork to the alternate-screen renderer: `ScrollView.canScroll`, `TuiAltScreen.getLayoutRoot()`, and viewport navigation keys (PageUp/PageDown/Home/End and friends) now fall through to the focused component when the primary scroll view has nothing to scroll. Terminal focus in/out reports are no longer consumed by the viewport input handler, so app-level listeners (focus-aware notifications, clipboard-image hints) keep working in fullscreen.

- [#2830](https://github.com/MoonshotAI/kimi-code/pull/2830) [`ec84a6f`](https://github.com/MoonshotAI/kimi-code/commit/ec84a6f9a3eb35e1118f8a327f7a11b3978a899c) Thanks [@liruifengv](https://github.com/liruifengv)! - Re-baseline the fork on upstream pi-tui v0.84.1 plus upstream main up to `40a3d85` (2026-08-11), which adds the fullscreen transcript search (`ctrl+shift+f`), single-line scroll actions, the ~9-18x alternate-screen render-churn reduction, and an SSH-aware escape-timeout default. The upstream renderer is now split into main-screen and alternate-screen implementations (the `TUI` class is now an interface implemented by `TuiMainScreen` and `TuiAltScreen`), and the Markdown component gained opt-out LaTeX math rendering. All local patches are retained: narrow-terminal hardening, processed-line render caching, editor history hooks, the paste-burst fallback, and multi-root `@` completion. `Editor.setText` accepts a `preservePasteRegistry` option so subclasses can replace text without orphaning live paste markers (upstream resets the registry on every `setText`).

## 0.84.1

### Patch Changes

- Re-baseline the fork on upstream `@earendil-works/pi-tui` v0.84.1 plus upstream main up to `40a3d85` (2026-08-11), keeping all local patches (narrow-terminal hardening, processed-line render caching, editor history hooks, paste-burst fallback, multi-root `@` completion). The upstream renderer is now split into main-screen and alternate-screen implementations, the `TUI` class is now an interface implemented by `TuiMainScreen` and `TuiAltScreen`, and the Markdown component gained opt-out LaTeX math rendering (`renderLatex`). The post-release main merge adds the fullscreen transcript search, single-line scroll actions, the alternate-screen render-churn reduction, and the SSH-aware escape-timeout default. The version line now tracks the upstream baseline it forks from.

## 0.80.8

### Patch Changes

- [#1976](https://github.com/MoonshotAI/kimi-code/pull/1976) [`e458323`](https://github.com/MoonshotAI/kimi-code/commit/e45832398d0d9cad98dbad1cbf1e5b103a20aace) Thanks [@liruifengv](https://github.com/liruifengv)! - Speed up the terminal renderer in long sessions by reusing processed lines across frames.

## 0.80.7

### Patch Changes

- [#1408](https://github.com/MoonshotAI/kimi-code/pull/1408) [`fc259ab`](https://github.com/MoonshotAI/kimi-code/commit/fc259abdb415fe9ac10132a142bdb5ce507ccda2) Thanks [@liruifengv](https://github.com/liruifengv)! - Support searching multiple workspace roots for `@` file completion through fd, deduplicated by absolute path.

## 0.80.6

### Patch Changes

- [#1367](https://github.com/MoonshotAI/kimi-code/pull/1367) [`23daf0f`](https://github.com/MoonshotAI/kimi-code/commit/23daf0f3c199b4aaa9bd9388a2903d7827f98d32) - Revert the fork's viewport and scrollback rendering patches, restoring the upstream differential-rendering behavior. The narrow-terminal fixes (width clamping, overwide-line truncation) are kept.

## 0.80.5

### Patch Changes

- [#1305](https://github.com/MoonshotAI/kimi-code/pull/1305) [`9091627`](https://github.com/MoonshotAI/kimi-code/commit/909162725770700efd3051f4cfa68156d9b84fa8) - Add a paste-burst fallback that treats Enter as a newline during rapid non-bracketed multi-line input bursts.

- [#1353](https://github.com/MoonshotAI/kimi-code/pull/1353) [`68ad686`](https://github.com/MoonshotAI/kimi-code/commit/68ad686211760eb1c3e6b5c23eb28ace9009c17f) - Pin the viewport anchor on partial shrinks and repaint above-viewport shifts in place, so streaming shrink/grow cycles no longer stack duplicate copies of content in scrollback; only a collapse past the viewport top re-anchors the view.

## 0.80.4

### Patch Changes

- [#1315](https://github.com/MoonshotAI/kimi-code/pull/1315) [`b40bb71`](https://github.com/MoonshotAI/kimi-code/commit/b40bb7139939eb2ba734ce5dd4871b894d7033e8) - Re-anchor the viewport with an in-place repaint whenever content shrinks below the screen bottom, and clamp deleted-line clearing to the screen bottom, so large shrinks no longer blank the screen, desync the cursor, or leave the UI hovering above dead rows.

- [#1295](https://github.com/MoonshotAI/kimi-code/pull/1295) [`77eb3a9`](https://github.com/MoonshotAI/kimi-code/commit/77eb3a9fe40c93fa32e335f07160b8128355bab6) - Add history hooks to the editor so hosts can filter entries (`setHistoryFilter`), decorate recalled entries (`onRecall`), and save and restore their own state alongside the history draft (`onHistoryDraftSave` / `onHistoryDraftRestore`).

- [#1303](https://github.com/MoonshotAI/kimi-code/pull/1303) [`2639786`](https://github.com/MoonshotAI/kimi-code/commit/2639786ce578f15c020a2c11c344797dae18de61) - Fix crashes on very narrow terminals: word-wrapping wide graphemes no longer recurses infinitely at one-column width, render width is clamped to a minimum of one column, and overwide rendered lines are truncated instead of throwing.

## 0.80.3

### Patch Changes

- [#1254](https://github.com/MoonshotAI/kimi-code/pull/1254) [`7859b0a`](https://github.com/MoonshotAI/kimi-code/commit/7859b0afe8898852806e5a0c21b9dd52cb82f834) - Export the package manifest so the bundled binary can locate its native assets.

- [#1254](https://github.com/MoonshotAI/kimi-code/pull/1254) [`7859b0a`](https://github.com/MoonshotAI/kimi-code/commit/7859b0afe8898852806e5a0c21b9dd52cb82f834) - Integrate the fork into the monorepo and load it directly from source.

- [#1254](https://github.com/MoonshotAI/kimi-code/pull/1254) [`7859b0a`](https://github.com/MoonshotAI/kimi-code/commit/7859b0afe8898852806e5a0c21b9dd52cb82f834) - Clamp the differential render to the visible viewport so scrolling up during streaming no longer jumps to the top.
