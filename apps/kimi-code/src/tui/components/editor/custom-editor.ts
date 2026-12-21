import {
  decodeKittyPrintable,
  Editor,
  FAKE_CURSOR_END,
  FAKE_CURSOR_START,
  getKeybindings,
  isKeyRelease,
  isViewportTUI,
  Key,
  matchesKey,
  normalizeCapsLockedCtrl,
  SelectList,
  truncateToWidth,
  TuiDomScreen,
  visibleWidth,
  type SelectItem,
  type TUI,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import {
  DOM_ELEMENT,
  type Box,
  type DomComponent,
  type TextArea,
  type TuiKeyboardEvent,
  type TuiPasteEvent,
} from '@moonshot-ai/pi-tui/dom';

import type { SubmitKey } from '#/tui/config';
import { currentTheme } from '#/tui/theme';
import { createEditorTheme } from '#/tui/theme/pi-tui-theme';
import { printableChar } from '#/tui/utils/printable-key';

import { findInlineSkillTokens } from '../../utils/inline-skill-tokens';
import { CompletionList, type CompletionMenuEditor } from './completion-menu';
import {
  createEditorDomElements,
  cursorToOffset,
  EDITOR_TEXT_AREA,
  offsetToCursor,
  syncEditorDomChrome,
  syncEditorSyntaxMarks,
  type EditorDomElements,
  type EditorTextAreaHost,
  type HighlightSpanRange,
} from './editor-frame';
import { extractAtPrefix } from './file-mention-provider';
import { WrappingSelectList } from './wrapping-select-list';

const ANSI_NON_VISIBLE = /\u001B\[[0-9;]*m|\u001B_[^\u0007\u001B]*(?:\u0007|\u001B\\)/g;

const PASTE_MARKER_RE = /\[paste #(\d+)(?: (?:\+\d+ lines|\d+ chars))?\]/g;
const PASTE_ID_PREFIX_RE = /^\[paste #(\d+)/;
const CSI_U_CTRL_BYTE_RE = /\u001B\[(\d+);5u/g;
const BRACKET_PASTE_START = '\u001B[200~';
const BRACKET_PASTE_END = '\u001B[201~';

export { normalizeCapsLockedCtrl };

interface PasteBurstInternals {
  onPlainChar(now: number): void;
  shouldInsertNewlineInsteadOfSubmit(now: number): boolean;
  extendWindow(now: number): void;
  reset(): void;
}

interface BaseEditorState {
  lines: string[];
  cursorLine: number;
  cursorCol: number;
}

interface BaseEditorInternals {
  state: BaseEditorState;
  pastes: Map<number, string>;
  pasteCounter: number;
  historyIndex: number;
  lastAction: string | null;
  readonly undoStack: {
    clear(): void;
    readonly length: number;
  };
  disablePasteBurst: boolean;
  inlineSlashTrigger: boolean;
  readonly pasteBurst: PasteBurstInternals;
  readonly autocompleteAbort?: AbortController;
  readonly autocompleteDebounceTimer?: ReturnType<typeof setTimeout>;
  readonly autocompleteList?: SelectList;
  readonly autocompletePrefix: string;
  readonly autocompleteProvider?: {
    applyCompletion(
      lines: string[],
      cursorLine: number,
      cursorCol: number,
      item: SelectItem,
      prefix: string,
    ): { lines: string[]; cursorLine: number; cursorCol: number };
  };
  readonly autocompleteTriggerCharacters: string[];
  readonly autocompleteTriggerPattern: RegExp;
  pushUndoSnapshot(): void;
  cancelAutocomplete(): void;
  requestAutocomplete(options: { force: boolean; explicitTab: boolean }): void;
  tryTriggerAutocomplete(explicitTab?: boolean): void;
  updateAutocomplete(): void;
  navigateHistory(direction: 1 | -1): void;
  exitHistoryBrowsing(): void;
  isAtStartOfMessage(): boolean;
  isAtInlineSlashTrigger(): boolean;
  isInSlashCommandContext(textBeforeCursor: string): boolean;
  isInSlashCommandNameContext(textBeforeCursor: string): boolean;
  isInInlineSlashContext(textBeforeCursor: string): boolean;
}

interface AutocompleteListFactoryInternals {
  createAutocompleteList?: (prefix: string, items: SelectItem[]) => SelectList;
}

const SLASH_COMMAND_SELECT_LIST_LAYOUT = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 32,
} as const;

function mapVisibleIdxToRaw(line: string, visibleIdx: number): number {
  let visibleCount = 0;
  let i = 0;
  const re = new RegExp(ANSI_NON_VISIBLE.source, 'y');
  while (i < line.length && visibleCount < visibleIdx) {
    re.lastIndex = i;
    const m = re.exec(line);
    if (m !== null && m.index === i) {
      i += m[0].length;
    } else {
      visibleCount++;
      i++;
    }
  }
  return i;
}

function stripNonVisibleSequences(s: string): string {
  return s.replace(ANSI_NON_VISIBLE, '');
}

function alternateSubmitKey(data: string): Exclude<SubmitKey, 'enter'> | undefined {
  if (matchesKey(data, 'ctrl+enter') || matchesKey(data, 'super+enter')) return 'mod-enter';
  if (matchesKey(data, Key.ctrl('q'))) return 'ctrl-q';
  return undefined;
}

function decodeDomPrintable(
  sequence: string,
  event: Pick<TuiKeyboardEvent, 'ctrlKey' | 'altKey' | 'metaKey'>,
): string | undefined {
  if (matchesKey(sequence, 'shift+space')) return ' ';
  const kitty = decodeKittyPrintable(sequence);
  if (kitty !== undefined) return kitty;
  if (event.ctrlKey || event.altKey || event.metaKey) return undefined;
  if (sequence.length === 0 || sequence.startsWith('\u001B')) return undefined;
  const code = sequence.charCodeAt(0);
  if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) return undefined;
  return sequence;
}

function sanitizeDomPastedText(pastedText: string): string {
  const decoded = pastedText.replace(CSI_U_CTRL_BYTE_RE, (match, code) => {
    const cp = Number(code);
    if (cp >= 97 && cp <= 122) return String.fromCharCode(cp - 96);
    if (cp >= 65 && cp <= 90) return String.fromCharCode(cp - 64);
    return match;
  });
  const normalized = decoded
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n')
    .replaceAll('\t', '    ');
  let clean = '';
  for (const ch of normalized) {
    const code = ch.charCodeAt(0);
    if (ch === '\n' || (code >= 0x20 && code !== 0x7f && (code < 0x80 || code > 0x9f))) {
      clean += ch;
    }
  }
  return clean;
}

interface CustomEditorOptions {
  disablePasteBurst?: boolean;
}

type DomKeyEditKind =
  | { readonly kind: 'printable'; readonly text: string }
  | { readonly kind: 'delete' }
  | { readonly kind: 'yank' }
  | { readonly kind: 'undo' }
  | { readonly kind: 'redo' }
  | { readonly kind: 'other' };

const BLOCK_CURSOR = /\u001B\[7m(.*?)\u001B\[0m/u;
const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export class CustomEditor
  extends Editor
  implements CompletionMenuEditor, DomComponent, EditorTextAreaHost
{
  public onEscape?: () => void;
  public onNonEscapeInput?: () => void;
  public onPreInput?: (data: string) => boolean;
  public onCtrlD?: () => void;
  public onCtrlC?: () => void;
  public onToggleToolExpand?: () => void;
  public onOpenExternalEditor?: () => void;
  public onCtrlS?: () => void;
  public onCtrlB?: () => boolean;
  public onPageNotify?: () => boolean;
  public onUndo?: () => void;
  public onTextPaste?: () => void;
  public onUpArrowEmpty?: () => boolean;
  public onDownArrowEmpty?: () => boolean;
  public onShiftTab?: () => void;
  public onInputModeChange?: (mode: 'prompt' | 'bash') => void;
  public onPasteImage?: () => Promise<boolean>;
  public onClick?: () => void;

  private currentInputMode: 'prompt' | 'bash' = 'prompt';
  private isConnectedAbove = false;
  private isBorderHighlighted = false;
  private isTerminalFocused = true;
  private readonly defaultBorderColor: (s: string) => string;

  private pasted: string | undefined;
  private consumingPaste = false;
  private consumeBuffer = '';
  private pasteInFlight = false;
  private readonly pasteInputQueue: Array<{ readonly data: string; readonly dom: boolean }> = [];
  private argumentHints: ReadonlyMap<string, string> = new Map();
  private skillCommandNames: ReadonlySet<string> = new Set();
  private promptPrediction: string | undefined;
  private promptPredictionPlaceholder: (() => string | undefined) | undefined;
  private currentSubmitKey: SubmitKey = 'enter';
  private floatingAutocomplete = false;

  private dom: EditorDomElements | undefined;
  private domPasteCounter = 0;
  private domPasteMarkSeq = 0;
  private domHistoryDraftPastes: Map<number, string> | undefined;
  private domHistoryHasUndoCheckpoint = false;
  private domHistoryRedoGuardDepth: number | null = null;
  private domJumpMode: 'forward' | 'backward' | null = null;
  private syncingDom = false;
  private lastDomKeyEdit: DomKeyEditKind | undefined;
  private boundLayoutEffectHost: object | undefined;
  private disposeLayoutEffect: (() => void) | undefined;

  get inputMode(): 'prompt' | 'bash' {
    return this.currentInputMode;
  }

  set inputMode(mode: 'prompt' | 'bash') {
    if (this.currentInputMode === mode) return;
    this.currentInputMode = mode;
    this.refreshDomDecorations();
  }

  get connectedAbove(): boolean {
    return this.isConnectedAbove;
  }

  set connectedAbove(value: boolean) {
    if (this.isConnectedAbove === value) return;
    this.isConnectedAbove = value;
    this.refreshDomDecorations();
  }

  get borderHighlighted(): boolean {
    return this.isBorderHighlighted;
  }

  set borderHighlighted(value: boolean) {
    if (this.isBorderHighlighted === value) return;
    this.isBorderHighlighted = value;
    this.refreshDomDecorations();
  }

  get terminalFocused(): boolean {
    return this.isTerminalFocused;
  }

  set terminalFocused(value: boolean) {
    if (this.isTerminalFocused === value) return;
    this.isTerminalFocused = value;
    if (this.dom !== undefined) {
      this.dom.textArea.autoFocus = value;
      if (!value && this.dom.textArea.isFocused) {
        this.dom.textArea.blur();
      } else if (value && this.focused && this.dom.textArea.isConnected && !this.dom.textArea.isFocused) {
        this.dom.textArea.focus();
      }
      this.refreshDomDecorations();
    }
  }

  get submitKey(): SubmitKey {
    return this.currentSubmitKey;
  }

  get pastedText(): string | undefined {
    return this.pasted;
  }

  private internals(): BaseEditorInternals {
    return this as unknown as BaseEditorInternals;
  }

  private isDomActive(): boolean {
    return this.dom?.root.isConnected === true;
  }

  private activeDom(): EditorDomElements | undefined {
    return this.dom?.root.isConnected === true ? this.dom : undefined;
  }

  public disposeDomLayoutEffect(): void {
    this.disposeLayoutEffect?.();
    this.disposeLayoutEffect = undefined;
    this.boundLayoutEffectHost = undefined;
    this.internals().lastAction = null;
  }

  [EDITOR_TEXT_AREA](): TextArea | undefined {
    return this.dom?.textArea;
  }

  [DOM_ELEMENT](): Box {
    if (this.dom === undefined) {
      const dom = createEditorDomElements();
      dom.textArea.autoFocus = this.isTerminalFocused;
      this.dom = dom;
      this.bindDomEvents(dom);
      this.syncDomFromBaseState();
    } else if (!this.dom.root.isConnected) {
      this.syncDomFromBaseState({ preserveUndo: true });
    } else {
      this.refreshDomDecorations();
    }
    this.ensureDomLayoutEffect();
    return this.dom.root;
  }

  override getText(): string {
    const dom = this.activeDom();
    if (dom !== undefined) {
      return dom.textArea.value;
    }
    return super.getText();
  }

  override getExpandedText(): string {
    const dom = this.activeDom();
    if (dom !== undefined) {
      return dom.textArea.getExpandedValue();
    }
    return super.getExpandedText();
  }

  override getLines(): string[] {
    const dom = this.activeDom();
    if (dom !== undefined) {
      return dom.textArea.value.split('\n');
    }
    return super.getLines();
  }

  override getCursor(): { line: number; col: number } {
    const dom = this.activeDom();
    if (dom !== undefined) {
      return offsetToCursor(dom.textArea.value, dom.textArea.selectionEnd);
    }
    return super.getCursor();
  }

  private exitDomHistoryBrowsing(preserveRedoGuard = false): void {
    this.domHistoryDraftPastes = undefined;
    this.domHistoryHasUndoCheckpoint = false;
    if (!preserveRedoGuard) {
      this.domHistoryRedoGuardDepth = null;
    }
    this.internals().exitHistoryBrowsing();
  }

  private restoreDomHistoryDraftPastes(): void {
    const internals = this.internals();
    internals.pastes.clear();
    if (this.domHistoryDraftPastes !== undefined) {
      for (const [pasteId, content] of this.domHistoryDraftPastes) {
        internals.pastes.set(pasteId, content);
      }
      this.domHistoryDraftPastes = undefined;
    }
  }

  private restoreDomFromHistoryCheckpoint(): void {
    if (this.domHistoryHasUndoCheckpoint && this.dom !== undefined) {
      this.domHistoryHasUndoCheckpoint = false;
      this.syncingDom = true;
      try {
        if (this.dom.textArea.undo()) {
          this.domHistoryRedoGuardDepth = 0;
        }
      } finally {
        this.syncingDom = false;
      }
      this.refreshDomDecorations();
      return;
    }
    this.domHistoryHasUndoCheckpoint = false;
    this.syncDomFromBaseState({ preserveUndo: true });
  }

  private runBaseEditorMutation<T>(
    mutate: () => T,
    syncOptions?: {
      readonly preserveUndo?: boolean;
      readonly resetPasteCounter?: boolean;
      readonly shouldSyncDom?: () => boolean;
      readonly syncDom?: () => void;
    },
  ): T {
    if (this.isDomActive()) {
      this.syncBaseStateFromDom();
    }
    const originalOnChange = this.onChange;
    let notified = false;
    if (originalOnChange !== undefined) {
      this.onChange = () => {
        notified = true;
      };
    }
    let result!: T;
    try {
      result = mutate();
      if (this.dom !== undefined && (syncOptions?.shouldSyncDom?.() ?? true)) {
        if (syncOptions?.resetPasteCounter === true) {
          this.domPasteCounter = 0;
        }
        if (syncOptions?.syncDom !== undefined) {
          syncOptions.syncDom();
        } else {
          this.syncDomFromBaseState(
            syncOptions?.preserveUndo === true ? { preserveUndo: true } : undefined,
          );
        }
      }
    } finally {
      this.onChange = originalOnChange;
    }
    if (notified) {
      originalOnChange?.(this.getText());
    }
    return result;
  }

  override setText(text: string, options?: { preservePasteRegistry?: boolean }): void {
    this.domHistoryHasUndoCheckpoint = false;
    this.domHistoryRedoGuardDepth = null;
    this.runBaseEditorMutation(
      () => {
        if (options?.preservePasteRegistry && this.domHistoryDraftPastes !== undefined) {
          this.restoreDomHistoryDraftPastes();
        } else if (!options?.preservePasteRegistry) {
          this.domHistoryDraftPastes = undefined;
        }
        super.setText(text, options);
      },
      {
        preserveUndo: true,
        resetPasteCounter: !options?.preservePasteRegistry,
      },
    );
  }

  override clearHistory(): void {
    const internals = this.internals();
    let restoredFromHistory = false;
    this.runBaseEditorMutation(
      () => {
        restoredFromHistory = internals.historyIndex !== -1;
        if (restoredFromHistory) {
          this.restoreDomHistoryDraftPastes();
        } else {
          this.domHistoryDraftPastes = undefined;
        }
        super.clearHistory();
      },
      {
        shouldSyncDom: () => restoredFromHistory,
        syncDom: () => {
          this.restoreDomFromHistoryCheckpoint();
        },
      },
    );
    if (!restoredFromHistory) {
      this.domHistoryHasUndoCheckpoint = false;
    }
  }

  override insertTextAtCursor(text: string): void {
    const dom = this.activeDom();
    if (dom !== undefined) {
      const normalized = text
        .replaceAll('\r\n', '\n')
        .replaceAll('\r', '\n')
        .replaceAll('\t', '    ');
      if (normalized.length === 0) return;
      this.cancelAutocompleteActivity();
      this.exitDomHistoryBrowsing();
      this.syncingDom = true;
      try {
        dom.textArea.setRangeText(
          normalized,
          dom.textArea.selectionStart,
          dom.textArea.selectionEnd,
          'end',
        );
      } finally {
        this.syncingDom = false;
      }
      if (this.pasteInFlight) this.pasted = text;
      this.syncBaseStateFromDom();
      this.refreshDomDecorations();
      this.onChange?.(this.getText());
      this.tui.requestRender();
      return;
    }
    super.insertTextAtCursor(text);
    if (this.pasteInFlight) this.pasted = text;
    if (this.dom !== undefined) {
      this.syncDomFromBaseState({ preserveUndo: true });
    }
  }

  override cellAt(line: number, col: number): { x: number; y: number } | undefined {
    const dom = this.activeDom();
    if (dom !== undefined) {
      const lines = this.getLines();
      const lineText = lines[line];
      if (lineText === undefined || col < 0 || col > lineText.length) return undefined;
      const offset = cursorToOffset(lines, line, col);
      const rect = dom.textArea.getClientRects(offset, offset)[0];
      if (rect === undefined) return undefined;
      const rootRect = dom.root.getBoundingClientRect();
      return { x: rect.x - rootRect.x, y: rect.y - rootRect.y };
    }
    return super.cellAt(line, col);
  }

  override handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type === 'click' && event.button === 'left') {
      this.pasted = undefined;
      this.onClick?.();
    }
    return super.handleMouse(event);
  }

  setArgumentHints(hints: ReadonlyMap<string, string>): void {
    this.argumentHints = hints;
    this.refreshDomDecorations();
  }

  setSkillCommandNames(names: ReadonlySet<string>): void {
    this.skillCommandNames = names;
    this.refreshDomDecorations();
  }

  setPromptPrediction(text: string | undefined): void {
    this.promptPrediction = text;
    this.refreshDomDecorations();
  }

  setPromptPredictionPlaceholder(provider: (() => string | undefined) | undefined): void {
    this.promptPredictionPlaceholder = provider;
    this.refreshDomDecorations();
  }

  getPromptPrediction(): string | undefined {
    return this.promptPrediction;
  }

  acceptPromptPrediction(): boolean {
    const text = this.promptPrediction;
    if (text === undefined || this.getText().trim().length > 0) return false;
    this.promptPrediction = undefined;
    this.setText(text);
    return true;
  }

  constructor(tui: TUI, options: CustomEditorOptions = {}) {
    const theme = createEditorTheme();
    super(tui, theme, {
      paddingX: 4,
      disablePasteBurst: options.disablePasteBurst,
      inlineSlashTrigger: true,
    });
    this.defaultBorderColor = this.borderColor;

    (this as unknown as AutocompleteListFactoryInternals).createAutocompleteList = (
      prefix,
      items,
    ) => {
      if (this.floatingAutocomplete) return new CompletionList(prefix, items, theme.selectList);
      if (prefix.startsWith('/')) {
        return new WrappingSelectList(
          items,
          this.getAutocompleteMaxVisible(),
          theme.selectList,
          SLASH_COMMAND_SELECT_LIST_LAYOUT,
        );
      }
      return new SelectList(items, this.getAutocompleteMaxVisible(), theme.selectList);
    };

    const triggerInternals = this.internals();
    triggerInternals.tryTriggerAutocomplete = (explicitTab = false) => {
      triggerInternals.requestAutocomplete({ force: this.inputMode === 'bash', explicitTab });
    };
  }

  override setDisablePasteBurst(disabled: boolean): void {
    super.setDisablePasteBurst(disabled);
  }

  public setInputMode(mode: 'prompt' | 'bash'): void {
    if (this.inputMode === mode) return;
    this.inputMode = mode;
    this.onInputModeChange?.(mode);
  }

  private expandPasteMarkerAtCursor(): boolean {
    const { line, col } = this.getCursor();
    const lines = this.getLines();
    const currentLine = lines[line] ?? '';

    for (const match of currentLine.matchAll(PASTE_MARKER_RE)) {
      const start = match.index;
      const end = start + match[0].length;
      if (col < start || col > end) continue;

      const pasteId = Number(match[1]);
      const pastes = this.internals().pastes;
      const content = pastes.get(pasteId);
      if (content === undefined) return false;

      const text = this.getText();
      const offset = lines.slice(0, line).reduce((sum, l) => sum + l.length + 1, 0) + start;
      const newText = text.slice(0, offset) + content + text.slice(offset + match[0].length);
      this.setText(newText, { preservePasteRegistry: true });
      return true;
    }
    return false;
  }

  private expandDomPasteMarkerAtCursor(): boolean {
    const dom = this.dom;
    if (dom === undefined) return false;
    const { textArea } = dom;
    if (textArea.selectionStart !== textArea.selectionEnd) return false;
    const caret = textArea.selectionEnd;
    const targetMark = textArea.marks.find(
      (mark) =>
        mark.atomic &&
        mark.expandedText !== undefined &&
        mark.start <= caret &&
        caret <= mark.end,
    );
    if (targetMark?.expandedText === undefined) return false;
    this.syncingDom = true;
    try {
      textArea.setRangeText(targetMark.expandedText, targetMark.start, targetMark.end, 'end');
    } finally {
      this.syncingDom = false;
    }
    this.exitDomHistoryBrowsing();
    this.syncBaseStateFromDom();
    this.refreshDomDecorations();
    this.onChange?.(this.getText());
    this.tui.requestRender();
    return true;
  }

  public hasAutocompleteActivity(): boolean {
    const autocomplete = this.internals();
    return (
      this.isShowingAutocomplete() ||
      autocomplete.autocompleteAbort !== undefined ||
      autocomplete.autocompleteDebounceTimer !== undefined
    );
  }

  private cancelAutocompleteActivity(): void {
    this.internals().cancelAutocomplete();
  }

  setFloatingAutocomplete(floating: boolean): void {
    if (this.floatingAutocomplete === floating) return;
    this.cancelAutocompleteActivity();
    this.floatingAutocomplete = floating;
  }

  getAutocompleteList(): CompletionList | undefined {
    const list = this.internals().autocompleteList;
    return this.isShowingAutocomplete() && list instanceof CompletionList ? list : undefined;
  }

  closeAutocomplete(): void {
    this.cancelAutocompleteActivity();
    this.tui.requestRender();
  }

  protected override acceptAutocompleteItem(item: SelectItem): void {
    this.runBaseEditorMutation(
      () => {
        super.acceptAutocompleteItem(item);
      },
      { preserveUndo: true },
    );
    this.reopenAutocompleteAfterInput();
  }

  override render(width: number): string[] {
    if (this.isDomActive()) {
      this.syncBaseStateFromDom();
    }
    const lines = super.render(width);
    if (lines.length < 3) return lines;
    const firstContentIdx = 1;
    const isBash = this.inputMode === 'bash';
    const text = this.getText().trimStart();
    if (!isBash) {
      const original = lines[firstContentIdx];
      if (original !== undefined) {
        let highlighted = original;
        let leadingRange: { start: number; end: number } | null = null;
        if (text.startsWith('/')) {
          leadingRange = leadingSlashTokenRange(stripNonVisibleSequences(original));
          const leading = highlightFirstSlashToken(original, 'primary');
          if (leading !== undefined) {
            highlighted = leading;
          }
        }
        const inline = highlightInlineSkillTokens(
          highlighted,
          this.skillCommandNames,
          leadingRange,
          'primary',
        );
        if (inline !== undefined) {
          highlighted = inline;
        }
        if (highlighted !== original) {
          lines[firstContentIdx] = highlighted;
        }
      }
      for (let i = firstContentIdx + 1; i < lines.length - 1; i++) {
        const original = lines[i];
        if (original === undefined) continue;
        const inline = highlightInlineSkillTokens(
          original,
          this.skillCommandNames,
          null,
          'primary',
        );
        if (inline !== undefined) {
          lines[i] = inline;
        }
      }
    }
    const hint = this.computeArgumentHint();
    if (hint !== undefined) {
      const line = lines[firstContentIdx];
      if (line !== undefined) {
        lines[firstContentIdx] = injectArgumentHint(line, hint, this.getText().length, width);
      }
    }
    const predictionPlaceholder = this.promptPredictionPlaceholder?.();
    if (
      predictionPlaceholder !== undefined &&
      this.inputMode === 'prompt' &&
      this.getText().trim().length === 0 &&
      !this.hasAutocompleteActivity()
    ) {
      const line = lines[firstContentIdx];
      if (line !== undefined) {
        lines[firstContentIdx] = injectPromptPrediction(line, predictionPlaceholder, width);
      }
    }
    const firstContent = lines[firstContentIdx];
    if (firstContent !== undefined) {
      const withPrompt = injectPromptSymbol(
        firstContent,
        isBash ? '!' : '>',
        isBash ? (s) => this.borderColor(s) : undefined,
      );
      if (withPrompt !== undefined) {
        lines[firstContentIdx] = withPrompt;
      }
    }
    const inactive = !this.focused || !this.terminalFocused;
    const framed = wrapWithSideBorders(
      inactive
        ? lines.map((line) =>
            line
              .replace(BLOCK_CURSOR, '$1')
              .replaceAll(FAKE_CURSOR_START, '')
              .replaceAll(FAKE_CURSOR_END, ''),
          )
        : lines,
      (s: string) => this.borderColor(s),
      {
        connectedAbove: this.connectedAbove && !this.borderHighlighted,
        label: isBash ? ` ${currentTheme.boldFg('shellMode', '! shell mode')} ` : undefined,
      },
    );
    return inactive ? framed.map((line) => currentTheme.fade(line)) : framed;
  }

  private computeArgumentHint(): string | undefined {
    if (this.inputMode === 'bash') return undefined;
    const text = this.getText();
    const match = /^\/(\S+)( ?)$/.exec(text);
    if (match === null) return undefined;
    const cmd = match[1];
    const trailingSpace = match[2] ?? '';
    if (cmd === undefined) return undefined;
    const hint = this.argumentHints.get(cmd);
    if (hint === undefined) return undefined;
    const { line, col } = this.getCursor();
    if (line !== 0) return undefined;
    const currentLine = this.getLines()[0] ?? '';
    if (col !== currentLine.length) return undefined;
    return trailingSpace.length > 0 ? hint : ` ${hint}`;
  }

  private computeDomGhostState(): {
    readonly ghostText: string;
    readonly ghostTone: 'textDim' | 'textMuted';
  } {
    const argHint = this.computeArgumentHint();
    if (argHint !== undefined) {
      return { ghostText: argHint, ghostTone: 'textDim' };
    }
    const prediction = this.promptPredictionPlaceholder?.();
    if (
      prediction !== undefined &&
      this.inputMode === 'prompt' &&
      this.getText().trim().length === 0 &&
      !this.hasAutocompleteActivity()
    ) {
      const preview = prediction.replaceAll(/\s+/g, ' ').trim();
      const innerWidth = (this.dom?.textArea.clientWidth ?? 0) - 4;
      const shown = innerWidth > 0 ? truncateToWidth(preview, innerWidth, '…') : preview;
      return { ghostText: shown, ghostTone: 'textMuted' };
    }
    return { ghostText: '', ghostTone: 'textDim' };
  }

  private computeDomSyntaxRanges(text: string): readonly HighlightSpanRange[] {
    if (this.inputMode === 'bash' || text.length === 0) return [];
    const lines = text.split('\n');
    const ranges: HighlightSpanRange[] = [];
    let leadingCommandRange: HighlightSpanRange | null = null;

    if (text.trimStart().startsWith('/')) {
      const firstLine = lines[0] ?? '';
      leadingCommandRange = leadingSlashTokenRange(firstLine);
      if (leadingCommandRange !== null) {
        ranges.push(leadingCommandRange);
        if (firstLine.slice(leadingCommandRange.start, leadingCommandRange.end) === '/goal') {
          ranges.push(...goalCommandPathRanges(firstLine, leadingCommandRange.end));
        }
      }
    }

    if (this.skillCommandNames.size > 0) {
      let lineOffset = 0;
      for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
        const lineText = lines[lineIdx] ?? '';
        const exclude = lineIdx === 0 ? leadingCommandRange : null;
        const skillRanges = findInlineSkillTokens(lineText, {
          isKnownSkill: (commandName) =>
            this.skillCommandNames.has(commandName) ||
            this.skillCommandNames.has(`skill:${commandName}`),
          includeLeading: true,
        });
        for (const token of skillRanges) {
          if (exclude !== null && token.start < exclude.end && token.end > exclude.start) {
            continue;
          }
          ranges.push({ start: lineOffset + token.start, end: lineOffset + token.end });
        }
        lineOffset += lineText.length + 1;
      }
    }

    ranges.sort((a, b) => a.start - b.start);
    return ranges;
  }

  private refreshDomDecorations(): void {
    const dom = this.dom;
    if (dom === undefined) return;
    syncEditorSyntaxMarks(dom, this.computeDomSyntaxRanges(dom.textArea.value));
    const { ghostText, ghostTone } = this.computeDomGhostState();
    syncEditorDomChrome(dom, {
      inputMode: this.currentInputMode,
      borderHighlighted: this.isBorderHighlighted,
      connectedAbove: this.isConnectedAbove,
      focused: this.focused,
      terminalFocused: this.isTerminalFocused,
      terminalRows: this.tui.terminal.rows,
      terminalColumns: this.tui.terminal.columns,
      borderColor: this.borderColor,
      defaultBorderColor: this.defaultBorderColor,
      ghostText,
      ghostTone,
    });
  }

  private ensureDomLayoutEffect(): void {
    if (!isViewportTUI(this.tui)) return;
    const effectTarget = this.tui instanceof TuiDomScreen ? this.tui.document : this.tui;
    if (this.boundLayoutEffectHost === effectTarget && this.disposeLayoutEffect !== undefined) {
      return;
    }
    this.disposeLayoutEffect?.();
    const host = this.tui;
    this.boundLayoutEffectHost = effectTarget;
    this.disposeLayoutEffect = host.addLayoutEffect(() => {
      if (!this.isDomActive()) return;
      this.refreshDomDecorations();
    });
  }

  private syncBaseStateFromDom(editKind?: DomKeyEditKind): void {
    const dom = this.dom;
    if (dom === undefined) return;
    const internals = this.internals();
    const prevText = internals.state.lines.join('\n');
    const value = dom.textArea.value;
    const lines = value.split('\n');
    const cursor = offsetToCursor(value, dom.textArea.selectionEnd);
    if (prevText !== value) {
      const isPrintable = editKind?.kind === 'printable';
      const hasWhitespace = isPrintable && /\s/u.test(editKind.text);
      if (!isPrintable || hasWhitespace || internals.lastAction !== 'type-word') {
        internals.pushUndoSnapshot?.();
      }
      internals.lastAction = isPrintable ? 'type-word' : null;
    } else if (
      cursor.line !== internals.state.cursorLine ||
      cursor.col !== internals.state.cursorCol
    ) {
      internals.lastAction = null;
    }
    internals.state.lines = lines.length === 0 ? [''] : lines;
    internals.state.cursorLine = cursor.line;
    internals.state.cursorCol = cursor.col;

    let maxPasteId = 0;
    for (const id of internals.pastes.keys()) {
      if (id > maxPasteId) maxPasteId = id;
    }
    for (const mark of dom.textArea.marks) {
      if (!mark.atomic || mark.expandedText === undefined) continue;
      const slice = value.slice(mark.start, mark.end);
      const idMatch = PASTE_ID_PREFIX_RE.exec(slice);
      if (idMatch !== null) {
        const id = Number(idMatch[1]);
        internals.pastes.set(id, mark.expandedText);
        if (id > maxPasteId) maxPasteId = id;
      }
    }
    this.domPasteCounter = Math.max(this.domPasteCounter, maxPasteId);
    internals.pasteCounter = this.domPasteCounter;
  }

  private syncDomFromBaseState(options?: {
    readonly preserveUndo?: boolean;
    readonly forceUndoSnapshot?: boolean;
  }): void {
    const dom = this.dom;
    if (dom === undefined) return;
    const internals = this.internals();
    const text = internals.state.lines.join('\n');
    const targetOffset = cursorToOffset(
      internals.state.lines,
      internals.state.cursorLine,
      internals.state.cursorCol,
    );
    this.syncingDom = true;
    try {
      if (options?.preserveUndo === true) {
        if (options.forceUndoSnapshot === true || dom.textArea.value !== text) {
          dom.textArea.setRangeText(text, 0, dom.textArea.value.length, 'end');
          this.domHistoryRedoGuardDepth = null;
        }
      } else if (dom.textArea.value !== text) {
        dom.textArea.value = text;
        this.domHistoryHasUndoCheckpoint = false;
        this.domHistoryRedoGuardDepth = null;
      } else {
        for (const mark of dom.textArea.marks) {
          if (mark.atomic) dom.textArea.removeMark(mark.id);
        }
      }

      if (internals.pastes.size > 0 && text.includes('[paste #')) {
        for (const mark of dom.textArea.marks) {
          if (mark.atomic) dom.textArea.removeMark(mark.id);
        }
        for (const match of text.matchAll(PASTE_MARKER_RE)) {
          const pasteId = Number(match[1]);
          const expandedText = internals.pastes.get(pasteId);
          if (expandedText !== undefined) {
            dom.textArea.addMark({
              id: `paste-${String(++this.domPasteMarkSeq)}`,
              start: match.index,
              end: match.index + match[0].length,
              atomic: true,
              expandedText,
            });
          }
        }
      }
      this.domPasteCounter = Math.max(this.domPasteCounter, internals.pasteCounter);
      if (
        dom.textArea.selectionStart !== targetOffset ||
        dom.textArea.selectionEnd !== targetOffset
      ) {
        dom.textArea.setSelectionRange(targetOffset, targetOffset);
      }
    } finally {
      this.syncingDom = false;
    }
    this.refreshDomDecorations();
  }

  private bindDomEvents(dom: EditorDomElements): void {
    const { root, textArea } = dom;

    textArea.addEventListener('focus', () => {
      this.refreshDomDecorations();
    });
    textArea.addEventListener('blur', () => {
      this.domJumpMode = null;
      this.refreshDomDecorations();
    });

    root.addEventListener('pointerdown', (event) => {
      if (event.button !== 'left') return;
      if (event.target !== textArea && this.isTerminalFocused && textArea.isConnected) {
        textArea.focus();
      }
    });

    root.addEventListener('click', (event) => {
      if (event.button !== 'left') return;
      this.pasted = undefined;
      this.exitDomHistoryBrowsing();
      this.syncBaseStateFromDom();
      this.refreshDomDecorations();
      if (this.isShowingAutocomplete()) {
        this.internals().updateAutocomplete();
      }
      this.onClick?.();
      this.tui.requestRender();
    });

    textArea.addEventListener(
      'paste',
      (event: TuiPasteEvent) => {
        event.preventDefault();
        this.pasted = undefined;
        if (this.pasteInFlight) {
          this.pasteInputQueue.push({
            data: `${BRACKET_PASTE_START}${event.text}${BRACKET_PASTE_END}`,
            dom: true,
          });
          return;
        }
        this.onNonEscapeInput?.();
        const bracketed = `${BRACKET_PASTE_START}${event.text}${BRACKET_PASTE_END}`;
        if (this.onPreInput?.(bracketed) === true) return;
        this.applyDomPaste(event.text);
      },
      { capture: true },
    );

    textArea.addEventListener(
      'keydown',
      (event: TuiKeyboardEvent) => {
        this.handleDomKeydown(event);
      },
      { capture: true },
    );

    textArea.addEventListener('input', () => {
      if (this.syncingDom) return;
      const editKind = this.lastDomKeyEdit;
      this.lastDomKeyEdit = undefined;
      this.afterDomTextEdited(editKind);
    });
  }

  private applyDomPaste(rawPastedText: string): void {
    const dom = this.dom;
    if (dom === undefined) return;
    const { textArea } = dom;
    const internals = this.internals();
    internals.pasteBurst.reset();

    if (this.expandDomPasteMarkerAtCursor()) {
      return;
    }

    this.cancelAutocompleteActivity();
    this.exitDomHistoryBrowsing();

    const emptyPromptBeforePaste =
      this.inputMode === 'prompt' && textArea.value.length === 0;
    let filteredText = sanitizeDomPastedText(rawPastedText);

    if (/^[/~.]/.test(filteredText)) {
      const insertAt = textArea.selectionStart;
      const beforeChar = insertAt > 0 ? (textArea.value[insertAt - 1] ?? '') : '';
      if (beforeChar.length > 0 && /\w/.test(beforeChar)) {
        filteredText = ` ${filteredText}`;
      }
    }

    if (filteredText.length === 0 && textArea.selectionStart === textArea.selectionEnd) {
      return;
    }

    const pastedLines = filteredText.split('\n');
    const totalChars = filteredText.length;

    this.syncingDom = true;
    try {
      if (pastedLines.length > 10 || totalChars > 1000) {
        const pasteId = ++this.domPasteCounter;
        internals.pasteCounter = this.domPasteCounter;
        const marker =
          pastedLines.length > 10
            ? `[paste #${String(pasteId)} +${String(pastedLines.length)} lines]`
            : `[paste #${String(pasteId)} ${String(totalChars)} chars]`;
        const start = textArea.selectionStart;
        const end = textArea.selectionEnd;
        textArea.setRangeText(marker, start, end, 'end');
        textArea.addMark({
          id: `paste-${String(++this.domPasteMarkSeq)}`,
          start,
          end: start + marker.length,
          atomic: true,
          expandedText: filteredText,
        });
      } else if (emptyPromptBeforePaste && filteredText.startsWith('!')) {
        this.currentInputMode = 'bash';
        this.onInputModeChange?.('bash');
        const stripped = filteredText.slice(1);
        if (stripped.length > 0) {
          textArea.setRangeText(stripped, 0, textArea.value.length, 'end');
        }
      } else {
        textArea.setRangeText(
          filteredText,
          textArea.selectionStart,
          textArea.selectionEnd,
          'end',
        );
      }
    } finally {
      this.syncingDom = false;
    }
    this.domHistoryRedoGuardDepth = null;

    this.syncBaseStateFromDom();
    this.refreshDomDecorations();
    this.onChange?.(this.getText());
    this.reopenAutocompleteAfterInput();
    this.tui.requestRender();
  }

  private handleDomKeydown(event: TuiKeyboardEvent): void {
    const dom = this.dom;
    if (dom === undefined) return;
    const { textArea } = dom;
    const internals = this.internals();
    const seq = normalizeCapsLockedCtrl(event.sequence);
    const kb = getKeybindings();

    this.pasted = undefined;
    this.lastDomKeyEdit = undefined;

    if (this.pasteInFlight) {
      event.preventDefault();
      this.pasteInputQueue.push({ data: seq, dom: true });
      return;
    }

    if (!matchesKey(seq, Key.escape)) {
      this.onNonEscapeInput?.();
    }

    if (this.onPreInput?.(seq) === true) {
      event.preventDefault();
      return;
    }

    if (this.domJumpMode !== null) {
      if (
        kb.matches(seq, 'tui.editor.jumpForward') ||
        kb.matches(seq, 'tui.editor.jumpBackward')
      ) {
        this.domJumpMode = null;
        event.preventDefault();
        return;
      }
      const jumpChar = decodeDomPrintable(seq, event);
      if (jumpChar !== undefined) {
        const direction = this.domJumpMode;
        this.domJumpMode = null;
        event.preventDefault();
        this.jumpDomToChar(jumpChar, direction);
        return;
      }
      this.domJumpMode = null;
    }

    const altSubmit = alternateSubmitKey(seq);
    const isSubmitKey =
      altSubmit !== undefined || (seq !== '\n' && kb.matches(seq, 'tui.input.submit'));
    const printable = decodeDomPrintable(seq, event);
    if (!internals.disablePasteBurst && !isSubmitKey && printable === undefined) {
      internals.pasteBurst.reset();
    }

    const pasteKey = process.platform === 'win32' ? 'alt+v' : Key.ctrl('v');
    if (matchesKey(seq, pasteKey)) {
      event.preventDefault();
      if (!this.expandDomPasteMarkerAtCursor()) {
        this.startImagePaste(() => {
          this.onTextPaste?.();
        });
      }
      return;
    }

    const hasSelection = textArea.selectionStart < textArea.selectionEnd;
    if (matchesKey(seq, Key.ctrl('c'))) {
      if (!hasSelection) {
        event.preventDefault();
        this.onCtrlC?.();
      }
      return;
    }

    if (this.dispatchSharedShortcut(seq, textArea.value.length === 0)) {
      event.preventDefault();
      this.tui.requestRender();
      return;
    }

    if (kb.matches(seq, 'tui.editor.undo')) {
      event.preventDefault();
      this.onUndo?.();
      this.lastDomKeyEdit = { kind: 'undo' };
      const undone = textArea.undo();
      if (undone && this.domHistoryRedoGuardDepth !== null) {
        this.domHistoryRedoGuardDepth += 1;
      }
      if (undone && this.lastDomKeyEdit !== undefined) {
        this.lastDomKeyEdit = undefined;
        this.exitDomHistoryBrowsing(true);
        this.syncBaseStateFromDom({ kind: 'undo' });
        this.refreshDomDecorations();
      } else {
        this.lastDomKeyEdit = undefined;
      }
      return;
    }

    if (kb.matches(seq, 'tui.editor.redo')) {
      event.preventDefault();
      if (this.domHistoryRedoGuardDepth !== null) {
        if (this.domHistoryRedoGuardDepth <= 0) {
          return;
        }
        this.domHistoryRedoGuardDepth -= 1;
      }
      this.lastDomKeyEdit = { kind: 'redo' };
      const redone = textArea.redo();
      if (redone && this.lastDomKeyEdit !== undefined) {
        this.lastDomKeyEdit = undefined;
        this.exitDomHistoryBrowsing(true);
        this.syncBaseStateFromDom({ kind: 'redo' });
        this.refreshDomDecorations();
      } else {
        this.lastDomKeyEdit = undefined;
      }
      return;
    }

    if (matchesKey(seq, Key.escape)) {
      if (this.hasAutocompleteActivity()) {
        event.preventDefault();
        this.cancelAutocompleteActivity();
        this.tui.requestRender();
        return;
      }
      const hostHasSelection = isViewportTUI(this.tui) && this.tui.hasActiveSelection();
      if (hasSelection || hostHasSelection) {
        return;
      }
      event.preventDefault();
      this.onEscape?.();
      return;
    }

    if (this.isShowingAutocomplete() && internals.autocompleteList !== undefined) {
      const list = internals.autocompleteList;
      if (kb.matches(seq, 'tui.select.cancel')) {
        event.preventDefault();
        this.cancelAutocompleteActivity();
        this.tui.requestRender();
        return;
      }
      if (
        kb.matches(seq, 'tui.select.up') ||
        kb.matches(seq, 'tui.select.down') ||
        kb.matches(seq, 'tui.select.pageUp') ||
        kb.matches(seq, 'tui.select.pageDown')
      ) {
        event.preventDefault();
        this.syncBaseStateFromDom();
        super.handleInput(seq);
        this.tui.requestRender();
        return;
      }
      if (kb.matches(seq, 'tui.input.tab')) {
        event.preventDefault();
        const selected = list.getSelectedItem();
        if (selected !== null) {
          this.acceptAutocompleteItem(selected);
        }
        this.tui.requestRender();
        return;
      }
      if (isSubmitKey || kb.matches(seq, 'tui.select.confirm')) {
        const selected = list.getSelectedItem();
        if (selected !== null && internals.autocompleteProvider !== undefined) {
          event.preventDefault();
          this.confirmDomAutocomplete(selected, altSubmit ?? 'enter');
          return;
        }
      }
    }

    if (matchesKey(seq, Key.tab) && !this.isShowingAutocomplete()) {
      event.preventDefault();
      return;
    }

    if (
      this.inputMode === 'prompt' &&
      printableChar(seq) === '!' &&
      textArea.value.length === 0
    ) {
      event.preventDefault();
      this.setInputMode('bash');
      this.tui.requestRender();
      return;
    }

    if (kb.matches(seq, 'tui.editor.historyPrevious')) {
      event.preventDefault();
      this.navigateDomHistory(-1);
      return;
    }
    if (kb.matches(seq, 'tui.editor.historyNext')) {
      event.preventDefault();
      this.navigateDomHistory(1);
      return;
    }

    if (
      !event.shiftKey &&
      !hasSelection &&
      kb.matches(seq, 'tui.editor.cursorUp') &&
      textArea.getCaretPosition().line === 0 &&
      (textArea.value.length === 0 ||
        internals.historyIndex > -1 ||
        textArea.selectionEnd === 0)
    ) {
      event.preventDefault();
      if (!this.navigateDomHistory(-1) && textArea.selectionEnd > 0) {
        textArea.setSelectionRange(0, 0);
        this.syncBaseStateFromDom();
        this.refreshDomDecorations();
      }
      return;
    }

    if (
      !event.shiftKey &&
      !hasSelection &&
      kb.matches(seq, 'tui.editor.cursorDown') &&
      internals.historyIndex > -1
    ) {
      const caret = textArea.getCaretPosition();
      if (caret.line >= caret.lineCount - 1) {
        event.preventDefault();
        if (!this.navigateDomHistory(1) && textArea.selectionEnd < textArea.value.length) {
          textArea.setSelectionRange(textArea.value.length, textArea.value.length);
          this.syncBaseStateFromDom();
          this.refreshDomDecorations();
        }
        return;
      }
    }

    const isExplicitNewLine =
      altSubmit === undefined &&
      (kb.matches(seq, 'tui.input.newLine') ||
        (seq.charCodeAt(0) === 10 && seq.length > 1) ||
        seq === '\u001B\r' ||
        seq === '\u001B[13;2~' ||
        (seq.length > 1 && seq.includes('\u001B') && seq.includes('\r')) ||
        seq === '\n');

    if (isExplicitNewLine) {
      event.preventDefault();
      if (this.shouldSubmitDomOnBackslashEnter(seq, kb)) {
        this.deleteTrailingBackslashInDom();
        this.submitDomValue('enter');
        return;
      }
      this.insertDomNewline();
      return;
    }

    if (isSubmitKey) {
      event.preventDefault();
      if (this.disableSubmit) return;
      if (
        !hasSelection &&
        textArea.selectionEnd > 0 &&
        textArea.value[textArea.selectionEnd - 1] === '\\'
      ) {
        this.deleteTrailingBackslashAndInsertNewlineInDom();
        return;
      }
      if (
        !internals.disablePasteBurst &&
        internals.pasteBurst.shouldInsertNewlineInsteadOfSubmit(Date.now())
      ) {
        this.insertDomNewline();
        internals.pasteBurst.extendWindow(Date.now());
        return;
      }
      this.submitDomValue(altSubmit ?? 'enter');
      return;
    }

    if (kb.matches(seq, 'tui.editor.jumpForward')) {
      event.preventDefault();
      this.domJumpMode = 'forward';
      return;
    }
    if (kb.matches(seq, 'tui.editor.jumpBackward')) {
      event.preventDefault();
      this.domJumpMode = 'backward';
      return;
    }

    if (matchesKey(seq, 'shift+backspace')) {
      event.preventDefault();
      this.deleteDomBackward();
      return;
    }
    if (matchesKey(seq, 'shift+delete')) {
      event.preventDefault();
      this.deleteDomForward();
      return;
    }

    if (
      kb.matches(seq, 'tui.editor.deleteCharBackward') ||
      kb.matches(seq, 'tui.editor.deleteCharForward') ||
      kb.matches(seq, 'tui.editor.deleteWordBackward') ||
      kb.matches(seq, 'tui.editor.deleteWordForward') ||
      kb.matches(seq, 'tui.editor.deleteToLineStart') ||
      kb.matches(seq, 'tui.editor.deleteToLineEnd') ||
      (hasSelection && (matchesKey(seq, 'ctrl+x') || matchesKey(seq, 'super+x')))
    ) {
      this.lastDomKeyEdit = { kind: 'delete' };
    } else if (
      kb.matches(seq, 'tui.editor.yank') ||
      kb.matches(seq, 'tui.editor.yankPop')
    ) {
      this.lastDomKeyEdit = { kind: 'yank' };
    } else if (printable !== undefined) {
      if (!internals.disablePasteBurst) {
        internals.pasteBurst.onPlainChar(Date.now());
      }
      this.lastDomKeyEdit = { kind: 'printable', text: printable };
    } else {
      this.lastDomKeyEdit = { kind: 'other' };
    }

    const prevStart = textArea.selectionStart;
    const prevEnd = textArea.selectionEnd;
    const prevValue = textArea.value;
    process.nextTick(() => {
      if (this.dom?.textArea !== textArea) return;
      if (
        textArea.value === prevValue &&
        (textArea.selectionStart !== prevStart || textArea.selectionEnd !== prevEnd)
      ) {
        this.syncBaseStateFromDom();
        this.refreshDomDecorations();
        if (this.isShowingAutocomplete()) {
          this.internals().updateAutocomplete();
        }
      }
    });
  }

  private restoreDomPasteMarks(): void {
    const dom = this.dom;
    if (dom === undefined) return;
    const pastes = this.internals().pastes;
    if (pastes.size === 0) return;
    const text = dom.textArea.value;
    if (!text.includes('[paste #')) return;
    const existing = dom.textArea.marks.filter((mark) => mark.atomic);
    this.syncingDom = true;
    try {
      for (const match of text.matchAll(PASTE_MARKER_RE)) {
        const start = match.index;
        const end = start + match[0].length;
        if (existing.some((mark) => mark.start < end && mark.end > start)) continue;
        const expandedText = pastes.get(Number(match[1]));
        if (expandedText !== undefined) {
          dom.textArea.addMark({
            id: `paste-${String(++this.domPasteMarkSeq)}`,
            start,
            end,
            atomic: true,
            expandedText,
          });
        }
      }
    } finally {
      this.syncingDom = false;
    }
  }

  private afterDomTextEdited(editKind: DomKeyEditKind | undefined): void {
    const internals = this.internals();
    this.exitDomHistoryBrowsing(editKind?.kind === 'undo' || editKind?.kind === 'redo');
    if (editKind?.kind === 'yank') {
      this.restoreDomPasteMarks();
    }
    this.syncBaseStateFromDom(editKind);
    this.refreshDomDecorations();
    this.onChange?.(this.getText());

    if (editKind?.kind === 'printable') {
      if (this.isShowingAutocomplete()) {
        internals.updateAutocomplete();
      } else {
        this.maybeTriggerDomAutocompleteForText(editKind.text);
        this.reopenAutocompleteAfterInput();
      }
      return;
    }

    if (this.isShowingAutocomplete()) {
      internals.updateAutocomplete();
    } else if (editKind?.kind === 'delete') {
      const currentLine = internals.state.lines[internals.state.cursorLine] ?? '';
      const textBeforeCursor = currentLine.slice(0, internals.state.cursorCol);
      if (
        internals.isInSlashCommandContext(textBeforeCursor) ||
        internals.autocompleteTriggerPattern.test(textBeforeCursor)
      ) {
        internals.tryTriggerAutocomplete();
      }
    }
  }

  private maybeTriggerDomAutocompleteForText(inserted: string): void {
    const internals = this.internals();
    const lastChar = [...graphemeSegmenter.segment(inserted)].at(-1)?.segment ?? inserted.at(-1);
    if (lastChar === undefined) return;
    const currentLine = internals.state.lines[internals.state.cursorLine] ?? '';
    const textBeforeCursor = currentLine.slice(0, internals.state.cursorCol);

    if (
      lastChar === '/' &&
      (internals.isAtStartOfMessage() ||
        (internals.inlineSlashTrigger && internals.isAtInlineSlashTrigger()))
    ) {
      internals.tryTriggerAutocomplete();
      return;
    }
    if (internals.autocompleteTriggerCharacters.includes(lastChar)) {
      if (internals.autocompleteTriggerPattern.test(textBeforeCursor)) {
        internals.tryTriggerAutocomplete();
      }
      return;
    }
    if (/[a-zA-Z0-9.:\-_]/.test(lastChar) || (lastChar.codePointAt(0) ?? 0) > 0x7f) {
      if (
        internals.isInSlashCommandContext(textBeforeCursor) ||
        internals.autocompleteTriggerPattern.test(textBeforeCursor) ||
        internals.isInInlineSlashContext(textBeforeCursor)
      ) {
        internals.tryTriggerAutocomplete();
      }
    }
  }

  private confirmDomAutocomplete(selected: SelectItem, submitKey: SubmitKey): void {
    const internals = this.internals();
    const provider = internals.autocompleteProvider;
    if (provider === undefined) return;
    this.syncBaseStateFromDom();
    const beforeCursor = (internals.state.lines[internals.state.cursorLine] ?? '').slice(
      0,
      internals.state.cursorCol,
    );
    const submitsCommand =
      internals.autocompletePrefix.startsWith('/') &&
      internals.isInSlashCommandNameContext(beforeCursor) &&
      selected.data?.['inlineSkill'] !== true;
    const result = provider.applyCompletion(
      internals.state.lines,
      internals.state.cursorLine,
      internals.state.cursorCol,
      selected,
      internals.autocompletePrefix,
    );
    internals.state.lines = result.lines;
    internals.state.cursorLine = result.cursorLine;
    internals.state.cursorCol = result.cursorCol;
    this.cancelAutocompleteActivity();
    this.syncDomFromBaseState({ preserveUndo: true });
    if (submitsCommand && !this.disableSubmit) {
      this.submitDomValue(submitKey);
    } else {
      this.onChange?.(this.getText());
      this.tui.requestRender();
    }
  }

  private navigateDomHistory(direction: 1 | -1): boolean {
    const internals = this.internals();
    let moved = false;
    let beforeIndex = -1;
    this.runBaseEditorMutation(
      () => {
        beforeIndex = internals.historyIndex;
        const enteringFromDraft =
          beforeIndex === -1 && internals.pastes.size > 0
            ? new Map(internals.pastes)
            : undefined;
        this.cancelAutocompleteActivity();
        internals.navigateHistory(direction);
        if (internals.historyIndex === beforeIndex) return;
        moved = true;
        if (beforeIndex === -1 && internals.historyIndex >= 0) {
          this.domHistoryDraftPastes = enteringFromDraft;
          internals.pastes.clear();
        } else if (internals.historyIndex === -1) {
          this.restoreDomHistoryDraftPastes();
        }
      },
      {
        shouldSyncDom: () => moved,
        syncDom: () => {
          const dom = this.dom;
          if (dom === undefined) return;
          if (beforeIndex === -1 && internals.historyIndex >= 0) {
            this.syncDomFromBaseState({ preserveUndo: true, forceUndoSnapshot: true });
            this.domHistoryHasUndoCheckpoint = true;
            return;
          }
          if (beforeIndex >= 0 && internals.historyIndex >= 0) {
            if (this.domHistoryHasUndoCheckpoint) {
              this.syncingDom = true;
              try {
                dom.textArea.undo();
              } finally {
                this.syncingDom = false;
              }
            }
            this.syncDomFromBaseState({ preserveUndo: true, forceUndoSnapshot: true });
            this.domHistoryHasUndoCheckpoint = true;
            return;
          }
          this.restoreDomFromHistoryCheckpoint();
        },
      },
    );
    if (!moved) return false;
    this.tui.requestRender();
    return true;
  }

  private shouldSubmitDomOnBackslashEnter(
    data: string,
    kb: ReturnType<typeof getKeybindings>,
  ): boolean {
    if (this.disableSubmit || !matchesKey(data, 'enter') || this.dom === undefined) return false;
    const submitKeys = kb.getKeys('tui.input.submit');
    if (!submitKeys.includes('shift+enter') && !submitKeys.includes('shift+return')) return false;
    const { textArea } = this.dom;
    return (
      textArea.selectionStart === textArea.selectionEnd &&
      textArea.selectionEnd > 0 &&
      textArea.value[textArea.selectionEnd - 1] === '\\'
    );
  }

  private deleteTrailingBackslashInDom(): void {
    const dom = this.dom;
    if (dom === undefined) return;
    const pos = dom.textArea.selectionEnd;
    if (pos <= 0) return;
    this.syncingDom = true;
    try {
      dom.textArea.setRangeText('', pos - 1, pos, 'end');
    } finally {
      this.syncingDom = false;
    }
    this.syncBaseStateFromDom();
  }

  private deleteTrailingBackslashAndInsertNewlineInDom(): void {
    const dom = this.dom;
    if (dom === undefined) return;
    const pos = dom.textArea.selectionEnd;
    if (pos <= 0) return;
    this.cancelAutocompleteActivity();
    this.exitDomHistoryBrowsing();
    this.syncingDom = true;
    try {
      dom.textArea.setRangeText('\n', pos - 1, pos, 'end');
    } finally {
      this.syncingDom = false;
    }
    this.syncBaseStateFromDom();
    this.refreshDomDecorations();
    this.onChange?.(this.getText());
    this.tui.requestRender();
  }

  private insertDomNewline(): void {
    const dom = this.dom;
    if (dom === undefined) return;
    this.cancelAutocompleteActivity();
    this.exitDomHistoryBrowsing();
    this.syncingDom = true;
    try {
      dom.textArea.setRangeText(
        '\n',
        dom.textArea.selectionStart,
        dom.textArea.selectionEnd,
        'end',
      );
    } finally {
      this.syncingDom = false;
    }
    this.syncBaseStateFromDom();
    this.refreshDomDecorations();
    this.onChange?.(this.getText());
    this.tui.requestRender();
  }

  private submitDomValue(submitKey: SubmitKey): void {
    const dom = this.dom;
    if (dom === undefined) return;
    const internals = this.internals();
    this.cancelAutocompleteActivity();
    const result = dom.textArea.getExpandedValue().trim();

    this.syncingDom = true;
    try {
      dom.textArea.value = '';
    } finally {
      this.syncingDom = false;
    }
    this.domHistoryRedoGuardDepth = null;
    this.domPasteCounter = 0;
    internals.state = { lines: [''], cursorLine: 0, cursorCol: 0 };
    internals.pastes.clear();
    internals.pasteCounter = 0;
    internals.undoStack.clear();
    internals.lastAction = null;
    this.exitDomHistoryBrowsing();
    this.refreshDomDecorations();

    this.onChange?.('');
    this.currentSubmitKey = submitKey;
    try {
      this.onSubmit?.(result);
    } finally {
      this.currentSubmitKey = 'enter';
    }
    this.tui.requestRender();
  }

  private deleteDomBackward(): void {
    const dom = this.dom;
    if (dom === undefined) return;
    const { textArea } = dom;
    let start = textArea.selectionStart;
    const end = textArea.selectionEnd;
    if (start === end) {
      if (start <= 0) return;
      const atomic = textArea.marks.find((m) => m.atomic && m.start < start && start <= m.end);
      if (atomic !== undefined) {
        start = atomic.start;
      } else {
        const prevSeg = [...graphemeSegmenter.segment(textArea.value.slice(0, start))].at(-1);
        start = prevSeg ? prevSeg.index : start - 1;
      }
    }
    this.syncingDom = true;
    try {
      textArea.setRangeText('', start, end, 'start');
    } finally {
      this.syncingDom = false;
    }
    this.afterDomTextEdited({ kind: 'delete' });
    this.tui.requestRender();
  }

  private deleteDomForward(): void {
    const dom = this.dom;
    if (dom === undefined) return;
    const { textArea } = dom;
    const start = textArea.selectionStart;
    let end = textArea.selectionEnd;
    if (start === end) {
      if (end >= textArea.value.length) return;
      const atomic = textArea.marks.find((m) => m.atomic && m.start <= end && end < m.end);
      if (atomic !== undefined) {
        end = atomic.end;
      } else {
        const nextSeg = [...graphemeSegmenter.segment(textArea.value.slice(end))][0];
        end = end + (nextSeg ? nextSeg.segment.length : 1);
      }
    }
    this.syncingDom = true;
    try {
      textArea.setRangeText('', start, end, 'start');
    } finally {
      this.syncingDom = false;
    }
    this.afterDomTextEdited({ kind: 'delete' });
    this.tui.requestRender();
  }

  private jumpDomToChar(targetChar: string, direction: 'forward' | 'backward'): void {
    const dom = this.dom;
    if (dom === undefined) return;
    const { textArea } = dom;
    const text = textArea.value;
    const current = textArea.selectionEnd;
    const found =
      direction === 'forward'
        ? text.indexOf(targetChar, current + 1)
        : current > 0
          ? text.lastIndexOf(targetChar, current - 1)
          : -1;
    if (found === -1) return;
    textArea.setSelectionRange(found, found);
    this.syncBaseStateFromDom();
    this.refreshDomDecorations();
    this.tui.requestRender();
  }

  private startImagePaste(onFallback: () => void): boolean {
    const handler = this.onPasteImage;
    if (handler === undefined) return false;
    this.pasteInFlight = true;
    void handler()
      .then((handled) => {
        if (!handled) onFallback();
      })
      .catch(() => {
        onFallback();
      })
      .finally(() => {
        this.pasteInFlight = false;
        this.flushPasteInputQueue();
      });
    return true;
  }

  private dispatchSharedShortcut(seq: string, isEmpty: boolean): boolean {
    if (matchesKey(seq, Key.ctrl('d')) && isEmpty) {
      this.onCtrlD?.();
      return true;
    }
    if (matchesKey(seq, Key.ctrl('g'))) {
      this.onOpenExternalEditor?.();
      return true;
    }
    if (matchesKey(seq, Key.ctrl('o'))) {
      this.onToggleToolExpand?.();
      return true;
    }
    if (matchesKey(seq, Key.ctrl('s'))) {
      this.onCtrlS?.();
      return true;
    }
    if (matchesKey(seq, Key.ctrl('b')) && this.onCtrlB?.() === true) {
      return true;
    }
    if (matchesKey(seq, Key.ctrl('n')) && this.onPageNotify?.() === true) {
      return true;
    }
    if (matchesKey(seq, 'shift+tab')) {
      this.onShiftTab?.();
      return true;
    }
    if (
      this.inputMode === 'bash' &&
      isEmpty &&
      (matchesKey(seq, Key.escape) || matchesKey(seq, Key.backspace))
    ) {
      this.setInputMode('prompt');
      return true;
    }
    if (matchesKey(seq, Key.up) && isEmpty && this.onUpArrowEmpty?.() === true) {
      return true;
    }
    if (matchesKey(seq, Key.down) && isEmpty && this.onDownArrowEmpty?.() === true) {
      return true;
    }
    return false;
  }

  override handleInput(data: string): void {
    if (this.isDomActive()) {
      this.syncBaseStateFromDom();
    }
    const normalized = normalizeCapsLockedCtrl(data);
    if (isKeyRelease(normalized)) {
      return;
    }
    this.pasted = undefined;

    if (this.pasteInFlight) {
      this.pasteInputQueue.push({ data: normalized, dom: false });
      return;
    }

    if (!matchesKey(normalized, Key.escape)) {
      this.onNonEscapeInput?.();
    }

    if (this.onPreInput?.(normalized) === true) {
      return;
    }

    if (this.consumingPaste) {
      this.consumeBuffer += normalized;
      if (this.consumeBuffer.includes(BRACKET_PASTE_END)) {
        this.consumingPaste = false;
        this.consumeBuffer = '';
      }
      return;
    }

    if (normalized.includes(BRACKET_PASTE_START) && this.expandPasteMarkerAtCursor()) {
      if (!normalized.includes(BRACKET_PASTE_END)) {
        this.consumingPaste = true;
      }
      return;
    }

    const pasteKey = process.platform === 'win32' ? 'alt+v' : Key.ctrl('v');
    if (matchesKey(normalized, pasteKey)) {
      if (this.expandPasteMarkerAtCursor()) {
        return;
      }
      if (
        this.startImagePaste(() => {
          this.onTextPaste?.();
          super.handleInput.call(this, normalized);
          if (this.dom !== undefined) this.syncDomFromBaseState({ preserveUndo: true });
        })
      ) {
        return;
      }
    }

    if (matchesKey(normalized, Key.ctrl('c'))) {
      this.onCtrlC?.();
      return;
    }

    if (this.dispatchSharedShortcut(normalized, this.getText().length === 0)) {
      return;
    }

    if (matchesKey(normalized, Key.ctrl('-'))) {
      this.onUndo?.();
    }

    if (matchesKey(normalized, Key.escape)) {
      if (this.hasAutocompleteActivity()) {
        this.cancelAutocompleteActivity();
        return;
      }
      this.onEscape?.();
      return;
    }

    if (matchesKey(normalized, Key.tab) && !this.isShowingAutocomplete()) {
      return;
    }

    if (
      this.inputMode === 'prompt' &&
      printableChar(normalized) === '!' &&
      this.getText().length === 0
    ) {
      this.inputMode = 'bash';
      this.onInputModeChange?.('bash');
      return;
    }

    const emptyPromptBeforeInput = this.inputMode === 'prompt' && this.getText().length === 0;
    const submitKey = alternateSubmitKey(normalized);
    if (submitKey === undefined) {
      super.handleInput(normalized);
    } else {
      this.currentSubmitKey = submitKey;
      try {
        super.handleInput('\r');
      } finally {
        this.currentSubmitKey = 'enter';
      }
    }

    if (this.dom !== undefined) {
      const internals = this.internals();
      const preserveUndo =
        internals.undoStack.length > 0 ||
        internals.state.lines.length > 1 ||
        internals.state.lines[0] !== '';
      this.syncDomFromBaseState({ preserveUndo });
    }

    if (emptyPromptBeforeInput && this.inputMode === 'prompt' && this.getText().startsWith('!')) {
      this.inputMode = 'bash';
      this.onInputModeChange?.('bash');
      this.setText(this.getText().slice(1));
    }

    this.reopenAutocompleteAfterInput();
  }

  private flushPasteInputQueue(): void {
    if (this.pasteInFlight) return;
    const next = this.pasteInputQueue.shift();
    if (next === undefined) return;
    if (next.dom && this.dom?.textArea.isFocused === true) {
      this.tui.handleInput?.(next.data);
    } else {
      this.handleInput(next.data);
    }
    if (!this.pasteInFlight) this.flushPasteInputQueue();
  }

  private reopenAutocompleteAfterInput(): void {
    if (this.isShowingAutocomplete()) return;
    const { line, col } = this.getCursor();
    const textBeforeCursor = this.getLines()[line]?.slice(0, col) ?? '';
    const editor = this as unknown as {
      requestAutocomplete?: (options: { force: boolean; explicitTab: boolean }) => void;
    };
    if (editor.requestAutocomplete === undefined) return;
    const trigger = (): void => {
      editor.requestAutocomplete?.({ force: false, explicitTab: false });
    };

    if (textBeforeCursor.endsWith('/')) {
      const isAtMention = extractAtPrefix(textBeforeCursor) !== null;
      if (isAtMention) {
        trigger();
      } else if (this.inputMode === 'bash') {
        if (textBeforeCursor.trimStart() !== '/') {
          editor.requestAutocomplete?.({ force: true, explicitTab: false });
        }
      } else {
        const isSlashArgument = textBeforeCursor.startsWith('/') && textBeforeCursor.includes(' ');
        if (isSlashArgument) {
          trigger();
        }
      }
      return;
    }

    if (
      this.inputMode !== 'bash' &&
      textBeforeCursor.endsWith(' ') &&
      textBeforeCursor.startsWith('/') &&
      textBeforeCursor.includes(' ')
    ) {
      trigger();
    }
  }
}

export function highlightFirstSlashToken(line: string, token: 'primary'): string | undefined {
  const visible = stripNonVisibleSequences(line);
  const range = leadingSlashTokenRange(visible);
  if (range === null) return undefined;
  const ranges = [range];
  if (visible.slice(range.start, range.end) === '/goal') {
    ranges.push(...goalCommandPathRanges(visible, range.end));
  }
  return highlightVisibleRanges(line, ranges, token);
}

function leadingSlashTokenRange(visible: string): { start: number; end: number } | null {
  const slashIdx = visible.indexOf('/');
  if (slashIdx < 0) return null;
  for (let i = 0; i < slashIdx; i++) {
    if (visible[i] !== ' ' && visible[i] !== '\t') return null;
  }
  let endVisible = slashIdx + 1;
  while (endVisible < visible.length) {
    const ch = visible[endVisible];
    if (ch === ' ' || ch === '\t') break;
    endVisible++;
  }
  const visibleToken = visible.slice(slashIdx, endVisible);
  if (visibleToken.slice(1).includes('/')) return null;
  return { start: slashIdx, end: endVisible };
}

export function highlightInlineSkillTokens(
  line: string,
  skillCommandNames: ReadonlySet<string>,
  exclude: { start: number; end: number } | null,
  token: 'primary',
): string | undefined {
  if (skillCommandNames.size === 0) return undefined;
  const visible = stripNonVisibleSequences(line);
  const ranges = findInlineSkillTokens(visible, {
    isKnownSkill: (commandName) =>
      skillCommandNames.has(commandName) || skillCommandNames.has(`skill:${commandName}`),
    includeLeading: true,
  }).filter(
    (inlineToken) =>
      exclude === null || inlineToken.start >= exclude.end || inlineToken.end <= exclude.start,
  );
  if (ranges.length === 0) return undefined;
  return highlightVisibleRanges(line, ranges, token);
}

function goalCommandPathRanges(
  visible: string,
  commandEnd: number,
): Array<{ start: number; end: number }> {
  const nextRange = readTokenRange(visible, commandEnd);
  if (nextRange === null || visible.slice(nextRange.start, nextRange.end) !== 'next') {
    return [];
  }
  const ranges = [nextRange];
  const manageRange = readTokenRange(visible, nextRange.end);
  if (manageRange !== null && visible.slice(manageRange.start, manageRange.end) === 'manage') {
    ranges.push(manageRange);
  }
  return ranges;
}

function readTokenRange(visible: string, start: number): { start: number; end: number } | null {
  let tokenStart = start;
  while (tokenStart < visible.length && isTokenSpace(visible[tokenStart])) tokenStart++;
  if (tokenStart >= visible.length) return null;
  let tokenEnd = tokenStart;
  while (tokenEnd < visible.length && !isTokenSpace(visible[tokenEnd])) tokenEnd++;
  return { start: tokenStart, end: tokenEnd };
}

function isTokenSpace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t';
}

function highlightVisibleRanges(
  line: string,
  ranges: Array<{ start: number; end: number }>,
  token: 'primary',
): string {
  let out = '';
  let rawCursor = 0;
  for (const range of ranges) {
    const rawStart = mapVisibleIdxToRaw(line, range.start);
    const rawEnd = mapVisibleIdxToRaw(line, range.end);
    out += line.slice(rawCursor, rawStart);
    out += currentTheme.boldFg(token, line.slice(rawStart, rawEnd));
    rawCursor = rawEnd;
  }
  return out + line.slice(rawCursor);
}

const EDITOR_LEFT_PADDING = 4;

function findCursorAnchor(
  line: string,
  fallbackVisibleIdx: number,
): { readonly insertAt: number; readonly cursorCells: number } {
  const fakeCursorEnd = line.indexOf(FAKE_CURSOR_END);
  if (fakeCursorEnd !== -1) {
    return { insertAt: fakeCursorEnd + FAKE_CURSOR_END.length, cursorCells: 1 };
  }
  return { insertAt: mapVisibleIdxToRaw(line, fallbackVisibleIdx), cursorCells: 0 };
}

function injectTextAfterCursor(
  line: string,
  insertAt: number,
  styledText: string,
  textWidth: number,
): string {
  const remaining = Math.max(0, visibleWidth(line.slice(insertAt)) - textWidth);
  return line.slice(0, insertAt) + styledText + ' '.repeat(remaining);
}

function injectArgumentHint(
  line: string,
  hint: string,
  realTextLength: number,
  width: number,
): string {
  const { insertAt, cursorCells } = findCursorAnchor(line, EDITOR_LEFT_PADDING + realTextLength);
  const contentWidth = Math.max(1, width - EDITOR_LEFT_PADDING * 2);
  const available = contentWidth - realTextLength - cursorCells;
  if (available <= 0) return line;
  const trimmed = truncateToWidth(hint, available, '…');
  if (trimmed.length === 0) return line;
  return injectTextAfterCursor(
    line,
    insertAt,
    currentTheme.fg('textDim', trimmed),
    visibleWidth(trimmed),
  );
}

function injectPromptPrediction(line: string, prediction: string, width: number): string {
  const { insertAt, cursorCells } = findCursorAnchor(line, EDITOR_LEFT_PADDING);
  const contentWidth = Math.max(1, width - EDITOR_LEFT_PADDING * 2);
  const available = contentWidth - cursorCells;
  if (available <= 0) return line;
  const preview = prediction.replaceAll(/\s+/g, ' ').trim();
  const trimmed = truncateToWidth(preview, available, '…');
  if (trimmed.length === 0) return line;
  return injectTextAfterCursor(
    line,
    insertAt,
    currentTheme.fg('textMuted', trimmed),
    visibleWidth(trimmed),
  );
}

export function injectPromptSymbol(
  line: string,
  symbol = '>',
  paint?: (s: string) => string,
): string | undefined {
  if (line.length < 4) return undefined;
  for (let i = 0; i < 4; i++) {
    if (line[i] !== ' ') return undefined;
  }
  const rendered = paint ? paint(symbol) : symbol;
  return '  ' + rendered + ' ' + line.slice(4);
}

export function wrapWithSideBorders(
  lines: string[],
  paint: (s: string) => string,
  options: { readonly connectedAbove?: boolean; readonly label?: string } = {},
): string[] {
  let seenTop = false;
  return lines.map((line) => {
    const plain = stripNonVisibleSequences(line);
    if (plain.length > 0 && plain[0] === '─') {
      const isTop = !seenTop;
      const leftCorner = seenTop ? '╰' : options.connectedAbove === true ? '├' : '╭';
      const rightCorner = seenTop ? '╯' : options.connectedAbove === true ? '┤' : '╮';
      seenTop = true;
      if (plain.length === 1) return paint(leftCorner);
      const middle = plain.slice(1, -1);
      if (isTop && options.label !== undefined && /^─+$/.test(middle)) {
        const labelWidth = visibleWidth(options.label);
        if (labelWidth <= middle.length) {
          return (
            paint(leftCorner) +
            options.label +
            paint('─'.repeat(middle.length - labelWidth)) +
            paint(rightCorner)
          );
        }
      }
      return paint(leftCorner + middle + rightCorner);
    }
    if (line.length === 0) return line;
    const firstCh = line[0];
    const lastCh = line.at(-1);
    const head = firstCh === ' ' ? paint('│') : (firstCh ?? '');
    const tail = line.length > 1 && lastCh === ' ' ? paint('│') : (lastCh ?? '');
    if (line.length === 1) return head;
    return head + line.slice(1, -1) + tail;
  });
}
