import type {
  AutocompleteProvider,
  AutocompleteSuggestions,
  SelectItem,
} from '@moonshot-ai/pi-tui';

import { createEditorTheme } from '#/tui/theme/pi-tui-theme';

import { CompletionList } from './completion-menu';
import {
  completionDelayMs,
  sameCaretText,
  type CaretText,
  type CompletionRequest,
} from './completion-rules';

interface Answer {
  readonly at: CaretText;
  readonly suggestions: AutocompleteSuggestions;
}

interface Menu {
  readonly request: CompletionRequest;
  readonly answer: Answer | undefined;
  readonly list: CompletionList | undefined;
}

type CompletionState =
  | { readonly kind: 'closed' }
  | {
      readonly kind: 'waiting';
      readonly at: CaretText;
      readonly timer: ReturnType<typeof setTimeout>;
      readonly menu: Menu | undefined;
    }
  | {
      readonly kind: 'requesting';
      readonly at: CaretText;
      readonly abort: AbortController;
      readonly menu: Menu | undefined;
    }
  | { readonly kind: 'open'; readonly at: CaretText; readonly menu: Menu };

const CLOSED: CompletionState = { kind: 'closed' };

export interface CompletionHost {
  caretText(): CaretText;
  acceptCompletion(item: SelectItem): void;
  requestRender(): void;
}

export class Completion {
  provider: AutocompleteProvider | undefined;
  private state: CompletionState = CLOSED;
  private lastRequest: Promise<void> = Promise.resolve();

  constructor(private readonly host: CompletionHost) {}

  get isActive(): boolean {
    return this.state.kind !== 'closed';
  }

  get isShowing(): boolean {
    return this.menu !== undefined;
  }

  get list(): CompletionList | undefined {
    return this.menu?.list;
  }

  open(request: CompletionRequest): void {
    const { provider } = this;
    if (provider === undefined) return;
    const at = this.host.caretText();
    if (
      request.force &&
      provider.shouldTriggerFileCompletion?.(at.lines, at.line, at.col) === false
    ) {
      return;
    }
    const { menu } = this;
    this.close();
    const delay = request.force ? 0 : completionDelayMs(at, provider.autocompleteDebounceMs);
    if (delay === 0) {
      this.request(request, menu);
      return;
    }
    this.state = {
      kind: 'waiting',
      at,
      timer: setTimeout(() => this.request(request, this.menu), delay),
      menu: menu === undefined ? undefined : this.previewOf(menu, at),
    };
  }

  follow(): void {
    const { state } = this;
    if (state.kind === 'closed' || state.menu === undefined) return;
    if (!sameCaretText(state.at, this.host.caretText())) this.open(state.menu.request);
  }

  close(): void {
    if (this.state.kind === 'waiting') clearTimeout(this.state.timer);
    if (this.state.kind === 'requesting') this.state.abort.abort();
    this.state = CLOSED;
  }

  private get menu(): Menu | undefined {
    return this.state.kind === 'closed' ? undefined : this.state.menu;
  }

  private request(request: CompletionRequest, menu: Menu | undefined): void {
    const at = this.host.caretText();
    const abort = new AbortController();
    this.state = { kind: 'requesting', at, abort, menu };
    this.lastRequest = this.lastRequest.then(() => this.ask(request, at, abort));
  }

  private async ask(
    request: CompletionRequest,
    at: CaretText,
    abort: AbortController,
  ): Promise<void> {
    if (abort.signal.aborted) return;
    const stillThere = (): boolean => sameCaretText(at, this.host.caretText());
    const suggestions = await this.provider?.getSuggestions(at.lines, at.line, at.col, {
      signal: abort.signal,
      force: request.force,
      onUpdate: (partial) => {
        if (abort.signal.aborted || !stillThere()) return;
        if (partial === null || partial.items.length === 0) return;
        const menu = this.menuOf(partial, request, this.menu?.answer);
        this.state = { kind: 'requesting', at, abort, menu };
        this.host.requestRender();
      },
    });
    if (abort.signal.aborted) return;
    if (!stillThere()) {
      if (!this.isShowing) this.state = CLOSED;
      return;
    }
    this.state =
      !suggestions || suggestions.items.length === 0
        ? CLOSED
        : { kind: 'open', at, menu: this.menuOf(suggestions, request, { at, suggestions }) };
    this.host.requestRender();
  }

  private menuOf(
    suggestions: AutocompleteSuggestions,
    request: CompletionRequest,
    answer: Answer | undefined,
  ): Menu {
    const list = this.listOf(suggestions);
    const picked = this.list?.pickedByUser === true ? this.list.getSelectedItem()?.value : undefined;
    const index = suggestions.items.findIndex((item) => item.value === picked);
    if (index >= 0) {
      list.setSelectedIndex(index);
      list.pickedByUser = true;
    }
    return { request, answer, list };
  }

  private previewOf(menu: Menu, at: CaretText): Menu {
    const { answer, request } = menu;
    if (answer === undefined) return menu;
    const preview = this.provider?.getAutocompletePreview?.({
      lines: at.lines,
      cursorLine: at.line,
      cursorCol: at.col,
      previous: {
        lines: answer.at.lines,
        cursorLine: answer.at.line,
        cursorCol: answer.at.col,
        suggestions: answer.suggestions,
      },
    });
    if (!preview) return menu;
    return { request, answer, list: preview.items.length === 0 ? undefined : this.listOf(preview) };
  }

  private listOf({ items, prefix }: AutocompleteSuggestions): CompletionList {
    const list = new CompletionList(prefix, items, createEditorTheme().selectList);
    list.onSelect = (item) => this.host.acceptCompletion(item);
    list.onSelectionChange = () => {
      list.pickedByUser = true;
    };
    list.setSelectedIndex(bestMatch(items, prefix));
    return list;
  }
}

function bestMatch(items: readonly SelectItem[], prefix: string): number {
  if (prefix === '') return 0;
  const exact = items.findIndex((item) => item.value === prefix);
  return exact === -1 ? items.findIndex((item) => item.value.startsWith(prefix)) : exact;
}
