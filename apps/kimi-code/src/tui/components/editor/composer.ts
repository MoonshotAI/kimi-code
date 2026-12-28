import {
  getKeybindings,
  Key,
  matchesKey,
  PasteBurst,
  type AutocompleteProvider,
  type KeyId,
  type SelectItem,
  type TuiDomScreen,
} from '@moonshot-ai/pi-tui';
import {
  DOM_ELEMENT,
  type Box,
  type DomComponent,
  type TextArea,
  type TextAreaMark,
  type TuiKeyboardEvent,
} from '@moonshot-ai/pi-tui/dom';

import type { SubmitKey } from '#/tui/config';
import { isCaretInFirstRow, isCaretInLastRow } from '#/tui/utils/caret-row';
import type { ImageAttachmentStore } from '#/tui/utils/image-attachment-store';
import { findMediaPlaceholders, type MediaPlaceholder } from '#/tui/utils/image-placeholder';

import { Completion } from './completion';
import type { CompletionList, CompletionMenuEditor } from './completion-menu';
import {
  completionAfterDeleting,
  completionAfterTyping,
  completionOfNextPart,
  isTypingCommandName,
  type CaretText,
  type CompletionRequest,
} from './completion-rules';
import {
  editOf,
  isNewLineKey,
  isRedoKey,
  isUndoKey,
  PASTE_KEY,
  readKey,
  submitsAfterBackslash,
  type KeyEdit,
  type KeyPress,
} from './composer-keys';
import { COMPOSER_COLORS, ComposerView, type GhostText } from './composer-view';
import { CustomEditor } from './custom-editor';
import { argumentHint, commandRanges } from './prompt-highlight';
import type { PromptHistory } from './prompt-history';
import {
  NO_PROMPT_SETTINGS,
  PromptInputCallbacks,
  replacePromptInput,
  type InputMode,
  type PromptHandover,
  type PromptInput,
  type PromptSettings,
  type TextPoint,
} from './prompt-input';
import {
  backslashAtCaret,
  changeBetween,
  cleanText,
  findPasteLabels,
  foldedPasteLabel,
  newlineInsteadOfSubmit,
  offsetOf,
  pointAt,
  textToPaste,
} from './prompt-text';

const PASTE_START = '\u001B[200~';
const PASTE_END = '\u001B[201~';

type KeyOutcome = 'handled' | 'default' | undefined;

type HistoryPlace =
  | { readonly at: 'draft' }
  | { readonly at: 'entry'; readonly index: number; readonly hostDraft: unknown };

const AT_DRAFT: HistoryPlace = { at: 'draft' };

interface HeldInput {
  readonly sequence: string;
  readonly text: string | undefined;
}

export interface ComposerOptions {
  readonly disablePasteBurst: boolean;
  readonly history: PromptHistory;
  readonly attachments: Pick<ImageAttachmentStore, 'get'>;
}

export class Composer
  extends PromptInputCallbacks
  implements PromptInput, CompletionMenuEditor, DomComponent
{
  focused = false;
  inputMode: InputMode = 'prompt';
  connectedAbove = false;
  borderHighlighted = false;
  submitKey: SubmitKey = 'enter';
  pastedText: string | undefined;

  private readonly view = new ComposerView();
  private readonly completion: Completion;
  private readonly history: PromptHistory;
  private readonly attachments: ComposerOptions['attachments'];
  private historyPlace = AT_DRAFT;
  private redoSteps = 0;
  private foldCount = 0;
  private keyEdit: KeyEdit | undefined;
  private jumping: 'forward' | 'backward' | undefined;
  private burst: PasteBurst | undefined;
  private heldInput: HeldInput[] | undefined;
  private isTerminalFocused = true;
  private settings = NO_PROMPT_SETTINGS;

  private readonly shortcuts: ReadonlyArray<readonly [key: KeyId, run: () => boolean]> = [
    [Key.ctrl('d'), () => this.isEmpty && ran(this.onCtrlD)],
    [Key.ctrl('g'), () => ran(this.onOpenExternalEditor)],
    [Key.ctrl('o'), () => ran(this.onToggleToolExpand)],
    [Key.ctrl('s'), () => ran(this.onCtrlS)],
    [Key.ctrl('b'), () => this.onCtrlB?.() === true],
    [Key.ctrl('n'), () => this.onPageNotify?.() === true],
    ['shift+tab', () => ran(this.onShiftTab)],
    [Key.escape, () => this.leaveShellMode()],
    [Key.backspace, () => this.leaveShellMode()],
    [Key.up, () => this.isEmpty && this.onUpArrowEmpty?.() === true],
    [Key.down, () => this.isEmpty && this.onDownArrowEmpty?.() === true],
  ];

  constructor(
    private readonly host: TuiDomScreen,
    { disablePasteBurst, history, attachments }: ComposerOptions,
  ) {
    super();
    this.history = history;
    this.attachments = attachments;
    this.setDisablePasteBurst(disablePasteBurst);
    this.completion = new Completion({
      caretText: () => this.caretText(),
      acceptCompletion: (item) => this.acceptCompletion(item),
      requestRender: () => host.requestRender(),
    });
    this.listen();
    host.addLayoutEffect(() => {
      if (this.view.root.isConnected) this.showState();
    });
  }

  [DOM_ELEMENT](): Box {
    return this.view.root;
  }

  render(width: number): string[] {
    const printed = new CustomEditor(this.host);
    replacePromptInput(this, printed);
    return printed.render(width);
  }

  invalidate(): void {}

  get textArea(): TextArea {
    return this.view.textArea;
  }

  get terminalFocused(): boolean {
    return this.isTerminalFocused;
  }

  set terminalFocused(focused: boolean) {
    if (this.isTerminalFocused === focused) return;
    this.isTerminalFocused = focused;
    this.textArea.autoFocus = focused;
    if (!focused) this.textArea.blur();
    else if (this.focused && this.textArea.isConnected) this.textArea.focus();
  }

  getText(): string {
    return this.textArea.value;
  }

  getExpandedText(): string {
    return this.textArea.getExpandedValue();
  }

  getLines(): string[] {
    return this.getText().split('\n');
  }

  getCursor(): TextPoint {
    return pointAt(this.getText(), this.textArea.selectionEnd);
  }

  setText(text: string): void {
    this.completion.close();
    this.historyPlace = AT_DRAFT;
    this.foldCount = 0;
    const next = cleanText(text);
    this.replaceText(next, next.length);
    this.textChanged();
  }

  insertTextAtCursor(text: string): void {
    const clean = cleanText(text);
    if (clean === '') return;
    if (this.heldInput !== undefined) this.pastedText = text;
    this.insert(clean);
  }

  typeKey(data: string): void {
    if (this.focused && !this.view.root.isConnected) this.host.renderNow();
    this.host.typeInto(this.textArea, data);
  }

  setInputMode(mode: InputMode): void {
    if (this.inputMode === mode) return;
    this.inputMode = mode;
    this.onInputModeChange?.(mode);
  }

  addToHistory(text: string): void {
    this.history.add(text);
  }

  clearHistory(): void {
    if (this.historyPlace.at === 'entry') this.returnToDraft(this.historyPlace.hostDraft);
    this.history.clear();
  }

  setHistoryFilter(filter: ((entry: string) => boolean) | null): void {
    this.configure({ historyFilter: filter });
  }

  setAutocompleteProvider(provider: AutocompleteProvider): void {
    this.completion.close();
    this.completion.provider = provider;
  }

  isShowingAutocomplete(): boolean {
    return this.completion.isShowing;
  }

  hasAutocompleteActivity(): boolean {
    return this.completion.isActive;
  }

  getAutocompleteList(): CompletionList | undefined {
    return this.completion.list;
  }

  closeAutocomplete(): void {
    this.completion.close();
    this.host.requestRender();
  }

  get capturesViewportInput(): boolean {
    return this.completion.list !== undefined;
  }

  setArgumentHints(hints: ReadonlyMap<string, string>): void {
    this.configure({ argumentHints: hints });
  }

  setSkillCommandNames(names: ReadonlySet<string>): void {
    this.configure({ skillCommandNames: names });
  }

  setPromptPrediction(text: string | undefined): void {
    this.configure({ promptPrediction: text });
  }

  getPromptPrediction(): string | undefined {
    return this.settings.promptPrediction;
  }

  acceptPromptPrediction(): boolean {
    const { promptPrediction } = this.settings;
    if (promptPrediction === undefined || this.getText().trim() !== '') return false;
    this.setPromptPrediction(undefined);
    this.setText(promptPrediction);
    return true;
  }

  setPromptPredictionPlaceholder(provider: (() => string | undefined) | undefined): void {
    this.configure({ promptPredictionPlaceholder: provider });
  }

  setDisablePasteBurst(disabled: boolean): void {
    this.burst = disabled ? undefined : new PasteBurst();
  }

  handOver(): PromptHandover {
    this.completion.close();
    const text = this.getText();
    const pastes = findPasteLabels(text).flatMap(({ id, start }) => {
      const content = this.textArea.marks.find((mark) => mark.start === start)?.expandedText;
      return content === undefined ? [] : [[id, content] as const];
    });
    return {
      draft: { text, caret: this.getCursor(), pastes: new Map(pastes) },
      settings: this.settings,
    };
  }

  takeOver({ draft, settings }: PromptHandover): void {
    this.textArea.value = draft.text;
    for (const label of findPasteLabels(draft.text)) {
      const content = draft.pastes.get(label.id);
      if (content !== undefined) this.view.markPaste(label, content);
    }
    this.view.markMedia(this.mediaPlaceholders());
    const caret = offsetOf(this.getLines(), draft.caret);
    this.textArea.setSelectionRange(caret, caret);
    this.settings = settings;
  }

  private configure(change: Partial<PromptSettings>): void {
    this.settings = { ...this.settings, ...change };
  }

  private get isEmpty(): boolean {
    return this.getText() === '';
  }

  private get hasSelection(): boolean {
    return this.textArea.selectionStart < this.textArea.selectionEnd;
  }

  private get units(): readonly TextAreaMark[] {
    return this.textArea.marks.filter(({ atomic }) => atomic);
  }

  private caretText(): CaretText {
    return { lines: this.getLines(), ...this.getCursor() };
  }

  private acceptsUnfocusedInput(): boolean {
    return (
      this.focused &&
      this.isTerminalFocused &&
      this.textArea.isConnected &&
      this.host.document.activeElement === null
    );
  }

  private listen(): void {
    const { root, textArea } = this.view;
    const onTextAreaKeydown = (event: TuiKeyboardEvent): void => {
      const key = readKey(event);
      this.pastedText = undefined;
      this.keyEdit = undefined;
      if (this.handleKey(key) === 'handled') {
        event.preventDefault();
        return;
      }
      this.keyEdit = editOf(key);
      if (this.keyEdit.kind === 'type') this.burst?.onPlainChar(Date.now());
    };
    root.addEventListener('pointerdown', ({ button, target }) => {
      if (button === 'left' && target !== textArea && this.isTerminalFocused) textArea.focus();
    });
    root.addEventListener('click', ({ button }) => {
      if (button !== 'left') return;
      this.pastedText = undefined;
      this.historyPlace = AT_DRAFT;
      this.host.requestRender();
    });
    textArea.addEventListener('blur', () => {
      this.jumping = undefined;
    });
    textArea.addEventListener('paste', (event) => {
      event.preventDefault();
      this.handlePaste(event.text);
    });
    textArea.addEventListener('keydown', onTextAreaKeydown);
    textArea.addEventListener('input', () => {
      if (this.keyEdit === undefined) return;
      this.historyPlace = AT_DRAFT;
      this.textChanged();
      this.completeAfter(this.keyEdit);
    });

    let rootAbort: AbortController | undefined;
    root.onConnect = () => {
      rootAbort?.abort();
      rootAbort = new AbortController();
      const docRoot = root.ownerDocument?.root;
      if (docRoot === undefined) return;
      docRoot.addEventListener(
        'paste',
        (event) => {
          if (event.target !== docRoot || event.defaultPrevented || !this.acceptsUnfocusedInput()) {
            return;
          }
          event.preventDefault();
          textArea.focus();
          this.handlePaste(event.text);
        },
        { signal: rootAbort.signal },
      );
      docRoot.addEventListener(
        'keydown',
        (event) => {
          if (event.target !== docRoot || event.defaultPrevented || !this.acceptsUnfocusedInput()) {
            return;
          }
          if (matchesKey(event.sequence, Key.tab)) return;
          if (!matchesKey(event.sequence, Key.escape)) textArea.focus();
          onTextAreaKeydown(event);
        },
        { signal: rootAbort.signal },
      );
    };
    root.onDisconnect = () => {
      rootAbort?.abort();
      rootAbort = undefined;
    };
  }

  private handleKey(key: KeyPress): KeyOutcome {
    return (
      this.holdForImage({ sequence: key.sequence, text: key.typed }) ??
      this.askApp(key.sequence) ??
      this.jumpKey(key) ??
      this.pasteKey(key) ??
      this.interruptKey(key) ??
      this.shortcutKey(key) ??
      this.undoKey(key) ??
      this.escapeKey(key) ??
      this.menuKey(key) ??
      this.shellModeKey(key) ??
      this.historyKey(key) ??
      this.newLineKey(key) ??
      this.submitKeyPress(key) ??
      this.jumpStartKey(key)
    );
  }

  private holdForImage(input: HeldInput): KeyOutcome {
    if (this.heldInput === undefined) return undefined;
    this.heldInput.push(input);
    return 'handled';
  }

  private askApp(sequence: string): KeyOutcome {
    if (!matchesKey(sequence, Key.escape)) this.onNonEscapeInput?.();
    return this.onPreInput?.(sequence) === true ? 'handled' : undefined;
  }

  private jumpStartKey({ sequence }: KeyPress): KeyOutcome {
    const kb = getKeybindings();
    if (kb.matches(sequence, 'tui.editor.jumpForward')) this.jumping = 'forward';
    else if (kb.matches(sequence, 'tui.editor.jumpBackward')) this.jumping = 'backward';
    else return undefined;
    return 'handled';
  }

  private jumpKey(key: KeyPress): KeyOutcome {
    const direction = this.jumping;
    if (direction === undefined) return undefined;
    if (this.jumpStartKey(key) === 'handled') {
      this.jumping = undefined;
      return 'handled';
    }
    this.jumping = undefined;
    if (key.typed === undefined) return undefined;
    this.jumpTo(key.typed, direction);
    return 'handled';
  }

  private jumpTo(character: string, direction: 'forward' | 'backward'): void {
    const text = this.getText();
    const { units } = this;
    let found = this.textArea.selectionEnd;
    do {
      if (direction === 'forward') found = text.indexOf(character, found + 1);
      else found = found === 0 ? -1 : text.lastIndexOf(character, found - 1);
    } while (units.some(({ start, end }) => start < found && found < end));
    if (found !== -1) this.textArea.setSelectionRange(found, found);
  }

  private pasteKey({ sequence, typed, submit }: KeyPress): KeyOutcome {
    if (typed === undefined && submit === undefined) this.burst?.reset();
    if (!matchesKey(sequence, PASTE_KEY)) return undefined;
    if (!this.unfoldPasteAtCaret()) void this.pasteImage();
    return 'handled';
  }

  private interruptKey({ sequence }: KeyPress): KeyOutcome {
    if (!matchesKey(sequence, Key.ctrl('c'))) return undefined;
    if (this.hasSelection) return 'default';
    this.onCtrlC?.();
    return 'handled';
  }

  private shortcutKey({ sequence }: KeyPress): KeyOutcome {
    const done = this.shortcuts.some(([key, run]) => matchesKey(sequence, key) && run());
    return done ? 'handled' : undefined;
  }

  private undoKey({ sequence }: KeyPress): KeyOutcome {
    if (isUndoKey(sequence)) {
      this.onUndo?.();
      if (!this.textArea.undo()) return 'handled';
      this.redoSteps += 1;
    } else if (isRedoKey(sequence)) {
      if (this.redoSteps === 0) return 'handled';
      this.redoSteps -= 1;
      if (!this.textArea.redo()) return 'handled';
    } else {
      return undefined;
    }
    this.historyPlace = AT_DRAFT;
    this.textChanged();
    return 'handled';
  }

  private escapeKey({ sequence }: KeyPress): KeyOutcome {
    if (!matchesKey(sequence, Key.escape)) return undefined;
    if (this.completion.isActive) this.completion.close();
    else this.onEscape?.();
    return 'handled';
  }

  private menuKey({ sequence, submit }: KeyPress): KeyOutcome {
    const kb = getKeybindings();
    const { list } = this.completion;
    if (list === undefined) return matchesKey(sequence, Key.tab) ? 'handled' : undefined;
    const selected = list.getSelectedItem();
    if (kb.matches(sequence, 'tui.select.cancel')) {
      this.completion.close();
    } else if (
      kb.matches(sequence, 'tui.select.up') ||
      kb.matches(sequence, 'tui.select.down') ||
      kb.matches(sequence, 'tui.select.pageUp') ||
      kb.matches(sequence, 'tui.select.pageDown')
    ) {
      list.handleInput(sequence);
    } else if (selected !== null && kb.matches(sequence, 'tui.input.tab')) {
      this.acceptCompletion(selected);
    } else if (
      selected !== null &&
      (submit !== undefined || kb.matches(sequence, 'tui.select.confirm'))
    ) {
      this.acceptCompletion(selected, submit ?? 'enter');
    } else {
      return undefined;
    }
    return 'handled';
  }

  private shellModeKey({ typed }: KeyPress): KeyOutcome {
    if (typed !== '!' || this.inputMode === 'bash' || !this.isEmpty) return undefined;
    this.setInputMode('bash');
    return 'handled';
  }

  private historyKey({ sequence, shift }: KeyPress): KeyOutcome {
    const kb = getKeybindings();
    const { textArea, hasSelection } = this;
    const browsing = this.historyPlace.at === 'entry';
    if (kb.matches(sequence, 'tui.editor.historyPrevious')) {
      this.browseHistory(-1);
    } else if (kb.matches(sequence, 'tui.editor.historyNext')) {
      this.browseHistory(1);
    } else if (shift || hasSelection) {
      return undefined;
    } else if (
      kb.matches(sequence, 'tui.editor.cursorUp') &&
      (browsing || textArea.selectionEnd === 0) &&
      isCaretInFirstRow(textArea)
    ) {
      if (!this.browseHistory(-1)) textArea.setSelectionRange(0, 0);
    } else if (
      kb.matches(sequence, 'tui.editor.cursorDown') &&
      browsing &&
      isCaretInLastRow(textArea)
    ) {
      this.browseHistory(1);
    } else {
      return undefined;
    }
    return 'handled';
  }

  private newLineKey({ sequence }: KeyPress): KeyOutcome {
    if (!isNewLineKey(sequence)) return undefined;
    const backslash = submitsAfterBackslash(sequence) ? backslashAtCaret(this.textArea) : undefined;
    if (backslash === undefined) {
      this.insert('\n');
    } else {
      this.textArea.setRangeText('', backslash.start, backslash.end, 'end');
      this.submit('enter');
    }
    return 'handled';
  }

  private submitKeyPress({ submit }: KeyPress): KeyOutcome {
    if (submit === undefined) return undefined;
    const newline = newlineInsteadOfSubmit(this.textArea, this.burst);
    if (newline === undefined) this.submit(submit);
    else this.insert('\n', newline.start, newline.end);
    return 'handled';
  }

  private submit(submitKey: SubmitKey): void {
    this.completion.close();
    const text = this.getExpandedText().trim();
    this.textArea.value = '';
    this.historyPlace = AT_DRAFT;
    this.foldCount = 0;
    this.onChange?.('');
    this.submitKey = submitKey;
    try {
      this.onSubmit?.(text);
    } finally {
      this.submitKey = 'enter';
    }
  }

  private leaveShellMode(): boolean {
    if (this.inputMode !== 'bash' || !this.isEmpty) return false;
    this.setInputMode('prompt');
    return true;
  }

  private handlePaste(pasted: string): void {
    this.pastedText = undefined;
    const sequence = `${PASTE_START}${pasted}${PASTE_END}`;
    if (this.holdForImage({ sequence, text: pasted }) === 'handled') return;
    if (this.askApp(sequence) === 'handled') return;
    this.burst?.reset();
    if (this.unfoldPasteAtCaret()) return;
    this.completion.close();
    this.historyPlace = AT_DRAFT;
    const text = textToPaste(this.textArea, pasted);
    if (text === '' && !this.hasSelection) return;
    this.insertPaste(text);
    this.openCompletion(completionOfNextPart(this.caretText(), this.inputMode));
  }

  private insertPaste(text: string): void {
    const ids = findPasteLabels(this.getText()).map(({ id }) => id);
    const id = Math.max(this.foldCount, ...ids) + 1;
    const label = foldedPasteLabel(text, id);
    if (label !== undefined) {
      this.foldCount = id;
      const start = this.textArea.selectionStart;
      this.textArea.setRangeText(label, start, this.textArea.selectionEnd, 'end');
      this.view.markPaste({ start, end: start + label.length }, text);
      this.textChanged();
      return;
    }
    const startsShellMode = text.startsWith('!') && this.inputMode === 'prompt' && this.isEmpty;
    if (startsShellMode) this.setInputMode('bash');
    this.insert(startsShellMode ? text.slice(1) : text);
  }

  private unfoldPasteAtCaret(): boolean {
    if (this.hasSelection) return false;
    const caret = this.textArea.selectionEnd;
    const fold = this.units.find(
      ({ start, end, expandedText }) => expandedText !== undefined && start <= caret && caret <= end,
    );
    if (fold?.expandedText === undefined) return false;
    this.insert(fold.expandedText, fold.start, fold.end);
    return true;
  }

  private async pasteImage(): Promise<void> {
    if (this.onPasteImage === undefined) return;
    this.heldInput = [];
    const pasted = await this.onPasteImage().catch(() => false);
    if (!pasted) this.onTextPaste?.();
    const held = this.heldInput;
    this.heldInput = undefined;
    for (const { sequence, text } of held) {
      if (this.textArea.ownerDocument?.activeElement === this.textArea) this.host.handleInput(sequence);
      else if (text !== undefined) this.insertTextAtCursor(text);
    }
  }

  private browseHistory(direction: 1 | -1): boolean {
    this.completion.close();
    const { historyPlace: place } = this;
    const { entries } = this.history;
    if (entries.length === 0 || (place.at === 'draft' && direction === 1)) return false;
    const hostDraft = place.at === 'entry' ? place.hostDraft : this.onHistoryDraftSave?.();
    const from = place.at === 'entry' ? place.index : -1;
    const accepts = this.settings.historyFilter ?? (() => true);
    const index =
      direction === -1
        ? entries.findIndex((entry, i) => i > from && accepts(entry))
        : entries.findLastIndex((entry, i) => i < from && accepts(entry));
    const entry = entries[index];
    if (entry === undefined) {
      if (direction === -1) return false;
      this.returnToDraft(hostDraft);
      return true;
    }
    const text = this.onRecall?.(entry, direction) ?? entry;
    if (place.at === 'entry') this.textArea.undo();
    this.textArea.setRangeText(
      text,
      0,
      this.getText().length,
      direction === -1 ? 'start' : 'end',
    );
    this.historyPlace = { at: 'entry', index, hostDraft };
    this.textChanged();
    return true;
  }

  private returnToDraft(hostDraft: unknown): void {
    this.historyPlace = AT_DRAFT;
    if (hostDraft !== undefined) this.onHistoryDraftRestore?.(hostDraft);
    this.keyEdit = undefined;
    this.textArea.undo();
    this.redoSteps = 0;
    this.textChanged();
  }

  private acceptCompletion(item: SelectItem, submitKey?: SubmitKey): void {
    const { list, provider } = this.completion;
    if (list === undefined || provider === undefined) return;
    const at = this.caretText();
    const submits =
      list.prefix.startsWith('/') &&
      isTypingCommandName(at) &&
      item.data?.['inlineSkill'] !== true;
    const completed = provider.applyCompletion(at.lines, at.line, at.col, item, list.prefix);
    this.completion.close();
    this.historyPlace = AT_DRAFT;
    this.replaceText(
      completed.lines.join('\n'),
      offsetOf(completed.lines, { line: completed.cursorLine, col: completed.cursorCol }),
    );
    if (submits && submitKey !== undefined) {
      this.submit(submitKey);
      return;
    }
    this.textChanged();
    this.openCompletion(completionOfNextPart(this.caretText(), this.inputMode));
  }

  private completeAfter(edit: KeyEdit): void {
    if (this.completion.isShowing) {
      this.completion.follow();
    } else if (edit.kind === 'type') {
      this.openCompletion(completionAfterTyping(edit.text, this.caretText(), this.inputMode));
    } else if (edit.kind === 'delete') {
      this.openCompletion(completionAfterDeleting(this.caretText(), this.inputMode));
    }
  }

  private openCompletion(request: CompletionRequest | undefined): void {
    if (request !== undefined) this.completion.open(request);
  }

  private insert(
    text: string,
    start = this.textArea.selectionStart,
    end = this.textArea.selectionEnd,
  ): void {
    this.completion.close();
    this.historyPlace = AT_DRAFT;
    if (text !== '' || start < end) this.textArea.setRangeText(text, start, end, 'end');
    this.textChanged();
  }

  private replaceText(text: string, caret: number): void {
    const change = changeBetween(this.getText(), text, this.units);
    if (change !== undefined) {
      this.textArea.setRangeText(change.text, change.start, change.end, 'end');
    }
    this.textArea.setSelectionRange(caret, caret);
  }

  private textChanged(): void {
    this.view.markMedia(this.mediaPlaceholders());
    this.onChange?.(this.getText());
  }

  private mediaPlaceholders(): MediaPlaceholder[] {
    return findMediaPlaceholders(this.getText()).filter(
      ({ kind, id }) => this.attachments.get(id)?.kind === kind,
    );
  }

  private showState(): void {
    this.completion.follow();
    this.view.showFrame({
      mode: this.inputMode,
      highlighted: this.borderHighlighted,
      connectedAbove: this.connectedAbove,
      active: this.focused && this.isTerminalFocused,
      screenRows: this.host.terminal.rows,
    });
    this.view.markCommands(
      this.inputMode === 'bash' ? [] : commandRanges(this.getText(), this.settings.skillCommandNames),
    );
    this.view.markMedia(this.mediaPlaceholders());
    this.view.showGhostText(this.ghostText());
  }

  private ghostText(): GhostText | undefined {
    if (this.inputMode === 'bash') return undefined;
    const text = this.getText();
    const hint = argumentHint(text, this.getCursor(), this.settings.argumentHints);
    if (hint !== undefined) return { text: hint, color: COMPOSER_COLORS.textDim };
    const prediction = this.settings.promptPredictionPlaceholder?.();
    if (prediction === undefined || text.trim() !== '' || this.completion.isActive) return undefined;
    const oneLine = prediction.replaceAll(/\s+/g, ' ').trim();
    return { text: oneLine, color: COMPOSER_COLORS.textMuted };
  }
}

function ran(run: (() => void) | undefined): true {
  run?.();
  return true;
}
