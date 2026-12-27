import type { AutocompleteProvider, Component, Focusable } from '@moonshot-ai/pi-tui';

import type { SubmitKey } from '#/tui/config';

export type InputMode = 'prompt' | 'bash';

export interface TextPoint {
  readonly line: number;
  readonly col: number;
}

export abstract class PromptInputCallbacks {
  onSubmit?: (text: string) => void;
  onChange?: (text: string) => void;
  onRecall?: (entry: string, direction: 1 | -1) => string | undefined;
  onHistoryDraftSave?: () => unknown;
  onHistoryDraftRestore?: (hostDraft: unknown) => void;
  onPreInput?: (data: string) => boolean;
  onNonEscapeInput?: () => void;
  onEscape?: () => void;
  onCtrlC?: () => void;
  onCtrlD?: () => void;
  onCtrlS?: () => void;
  onCtrlB?: () => boolean;
  onShiftTab?: () => void;
  onInputModeChange?: (mode: InputMode) => void;
  onOpenExternalEditor?: () => void;
  onToggleToolExpand?: () => void;
  onPageNotify?: () => boolean;
  onUndo?: () => void;
  onTextPaste?: () => void;
  onPasteImage?: () => Promise<boolean>;
  onUpArrowEmpty?: () => boolean;
  onDownArrowEmpty?: () => boolean;
}

interface PromptInputFields extends PromptInputCallbacks {
  inputMode: InputMode;
  connectedAbove: boolean;
  borderHighlighted: boolean;
  terminalFocused: boolean;
}

export interface PromptInput extends Component, Focusable, PromptInputFields {
  readonly submitKey: SubmitKey;

  getText(): string;
  getExpandedText(): string;
  getLines(): string[];
  getCursor(): TextPoint;
  setText(text: string): void;
  insertTextAtCursor(text: string): void;
  typeKey(data: string): void;
  setInputMode(mode: InputMode): void;

  addToHistory(text: string): void;
  clearHistory(): void;
  setHistoryFilter(filter: ((entry: string) => boolean) | null): void;

  setAutocompleteProvider(provider: AutocompleteProvider): void;
  isShowingAutocomplete(): boolean;
  hasAutocompleteActivity(): boolean;

  setArgumentHints(hints: ReadonlyMap<string, string>): void;
  setSkillCommandNames(names: ReadonlySet<string>): void;
  setPromptPrediction(text: string | undefined): void;
  getPromptPrediction(): string | undefined;
  acceptPromptPrediction(): boolean;
  setPromptPredictionPlaceholder(provider: (() => string | undefined) | undefined): void;
  setDisablePasteBurst(disabled: boolean): void;

  handOver(): PromptHandover;
  takeOver(handover: PromptHandover): void;
}

export interface PromptDraft {
  readonly text: string;
  readonly caret: TextPoint;
  readonly pastes: ReadonlyMap<number, string>;
}

export interface PromptSettings {
  readonly historyFilter: ((entry: string) => boolean) | null;
  readonly argumentHints: ReadonlyMap<string, string>;
  readonly skillCommandNames: ReadonlySet<string>;
  readonly promptPrediction: string | undefined;
  readonly promptPredictionPlaceholder: (() => string | undefined) | undefined;
}

export interface PromptHandover {
  readonly draft: PromptDraft;
  readonly settings: PromptSettings;
}

export const NO_PROMPT_SETTINGS: PromptSettings = {
  historyFilter: null,
  argumentHints: new Map(),
  skillCommandNames: new Set(),
  promptPrediction: undefined,
  promptPredictionPlaceholder: undefined,
};

const HANDED_OVER_FIELDS: Readonly<Record<keyof PromptInputFields, true>> = {
  inputMode: true,
  connectedAbove: true,
  borderHighlighted: true,
  terminalFocused: true,
  onSubmit: true,
  onChange: true,
  onRecall: true,
  onHistoryDraftSave: true,
  onHistoryDraftRestore: true,
  onPreInput: true,
  onNonEscapeInput: true,
  onEscape: true,
  onCtrlC: true,
  onCtrlD: true,
  onCtrlS: true,
  onCtrlB: true,
  onShiftTab: true,
  onInputModeChange: true,
  onOpenExternalEditor: true,
  onToggleToolExpand: true,
  onPageNotify: true,
  onUndo: true,
  onTextPaste: true,
  onPasteImage: true,
  onUpArrowEmpty: true,
  onDownArrowEmpty: true,
};

export function replacePromptInput(previous: PromptInput, next: PromptInput): void {
  next.takeOver(previous.handOver());
  const fields = Object.keys(HANDED_OVER_FIELDS) as (keyof PromptInputFields)[];
  Object.assign(next, Object.fromEntries(fields.map((field) => [field, previous[field]])));
}
