import {
  SelectList,
  visibleWidth,
  type SelectItem,
  type SelectListTheme,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  Popover,
  ScrollView,
  TextBlock,
  type Element,
  type VirtualAnchor,
} from '@moonshot-ai/pi-tui/dom';

import { COMPOSER_COLORS, followComposerView, type ComposerView } from './composer-view';

export const COMPLETION_MENU_ROWS = 8;

const SELECTED_MARKER = '→ ';
const UNSELECTED_MARKER = '  ';
const SOURCE_MAX_COLUMNS = 26;

export class CompletionList extends SelectList {
  readonly prefix: string;
  readonly suggestions: readonly SelectItem[];
  pickedByUser = false;

  constructor(prefix: string, items: SelectItem[], theme: SelectListTheme) {
    super(items, COMPLETION_MENU_ROWS, theme);
    this.prefix = prefix;
    this.suggestions = items;
  }

  override render(): string[] {
    return [];
  }

  selectByPointer(index: number): void {
    this.setSelectedIndex(index);
    const item = this.getSelectedItem();
    if (item !== null) this.onSelectionChange?.(item);
  }
}

export interface CompletionMenuEditor {
  readonly focused: boolean;
  getAutocompleteList(): CompletionList | undefined;
  closeAutocomplete(): void;
}

export interface CompletionMenuDomEditor extends CompletionMenuEditor {
  [DOM_ELEMENT](): ComposerView;
}

interface CompletionRowContent {
  readonly label: string;
  readonly labelWidth: number;
  readonly description: string;
  readonly source: string;
}

interface CompletionRowOptions {
  content?: CompletionRowContent;
  selected?: boolean;
}

const NO_CONTENT: CompletionRowContent = { label: '', labelWidth: 0, description: '', source: '' };

class CompletionRow extends Box {
  readonly #marker = new TextBlock();
  readonly #label = new TextBlock();
  readonly #description = new TextBlock();
  readonly #source = new TextBlock();
  #content = NO_CONTENT;
  #selected = false;

  constructor(options: CompletionRowOptions = {}) {
    super();

    this.style.flexDirection = 'row';
    this.style.paddingLeft = 1;
    this.style.paddingRight = 1;
    this.#marker.style.width = 2;
    this.#marker.style.flexShrink = 0;
    this.#marker.style.color = COMPOSER_COLORS.primary;
    this.#marker.style.bold = true;
    this.#label.style.textWrap = 'nowrap';
    this.#label.style.textOverflow = 'ellipsis';
    this.#label.style.flexShrink = 1;
    this.#description.style.textWrap = 'nowrap';
    this.#description.style.textOverflow = 'ellipsis';
    this.#description.style.flexGrow = 1;
    this.#description.style.flexShrink = 1;
    this.#description.style.flexBasis = 0;
    this.#description.style.color = COMPOSER_COLORS.textDim;
    this.#source.style.textWrap = 'nowrap';
    this.#source.style.textOverflow = 'ellipsis';
    this.#source.style.maxWidth = SOURCE_MAX_COLUMNS;
    this.#source.style.flexShrink = 0;
    this.#source.style.color = COMPOSER_COLORS.textDim;
    this.append(this.#marker, this.#label, this.#description, this.#source);

    this.content = options.content ?? NO_CONTENT;
    this.selected = options.selected ?? false;
  }

  get content(): CompletionRowContent {
    return this.#content;
  }

  set content(value: CompletionRowContent) {
    this.#content = value;
    this.#label.textContent = value.label;
    this.#label.style.width = value.labelWidth;
    this.#description.textContent = value.description === '' ? '' : `  ${value.description}`;
    this.#source.textContent = `  ${value.source}`;
    this.#source.hidden = value.source === '';
  }

  get selected(): boolean {
    return this.#selected;
  }

  set selected(value: boolean) {
    this.#selected = value;
    this.#marker.textContent = value ? SELECTED_MARKER : UNSELECTED_MARKER;
    this.#label.style.color = value ? COMPOSER_COLORS.primary : COMPOSER_COLORS.text;
    this.#label.style.bold = value;
  }
}

export interface CompletionMenuOptions {
  editor?: CompletionMenuDomEditor | null;
  anchor?: Element | VirtualAnchor | null;
}

export class CompletionMenu extends Popover {
  readonly #view = new ScrollView();
  #editor: CompletionMenuDomEditor | null = null;
  #abort: AbortController | null = null;
  #list: CompletionList | undefined;
  #rows: CompletionRow[] = [];
  #selected = -1;
  #followPointer = false;
  #scrolledByPointer = false;

  constructor(options: CompletionMenuOptions = {}) {
    super();

    this.placement = 'top-start';
    this.matchAnchorWidth = true;
    this.closeOnOutsideClick = true;
    this.style.borderStyle = 'rounded';
    this.style.borderColor = COMPOSER_COLORS.primary;
    this.style.paddingRight = 1;
    this.style.maxHeight = COMPLETION_MENU_ROWS + 2;
    this.#view.style.overscrollBehavior = 'contain';
    this.append(this.#view);

    this.addEventListener('cancel', () => this.#editor?.closeAutocomplete());
    this.addEventListener('wheel', () => {
      this.#followPointer = true;
      this.#scrolledByPointer = true;
    });
    this.addEventListener('pointerdown', () => {
      this.#scrolledByPointer = true;
    });

    this.anchor = options.anchor ?? null;
    this.editor = options.editor ?? null;
  }

  get editor(): CompletionMenuDomEditor | null {
    return this.#editor;
  }

  set editor(value: CompletionMenuDomEditor | null) {
    if (value === this.#editor) return;
    this.#editor = value;
    if (!this.isConnected) return;
    this.#followEditor();
    this.#sync();
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.#followEditor();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#abort?.abort();
    this.#abort = null;
  }

  #followEditor(): void {
    this.#abort?.abort();
    this.#abort = null;
    if (this.#editor === null) return;
    this.#abort = new AbortController();
    followComposerView(this.#editor[DOM_ELEMENT](), () => this.#sync(), this.#abort.signal);
  }

  #sync(): void {
    const editor = this.#editor;
    const list =
      editor !== null && editor.focused && editor[DOM_ELEMENT]().isConnected
        ? editor.getAutocompleteList()
        : undefined;
    if (list === undefined || list.suggestions.length === 0) {
      this.#list = undefined;
      if (this.open) this.close();
      return;
    }
    const index = list.getSelectedIndex();
    if (list !== this.#list) {
      if (this.#list?.prefix !== list.prefix) {
        this.#scrolledByPointer = false;
        this.#view.scrollTop = 0;
      }
      this.#list = list;
      this.#build(list);
      this.#mark(index);
      if (!this.#scrolledByPointer) this.#rows[index]?.scrollIntoView({ block: 'nearest' });
    } else if (index !== this.#selected) {
      this.#followPointer = false;
      this.#scrolledByPointer = false;
      this.#mark(index);
      this.#rows[index]?.scrollIntoView({ block: 'nearest' });
    }
    if (!this.open) this.show();
  }

  #build(list: CompletionList): void {
    const labels = list.suggestions.map((item) => labelOf(item, list.prefix));
    const widest = labels.reduce((max, label) => Math.max(max, visibleWidth(label)), 0);
    const labelWidth = Math.min(list.prefix.startsWith('@') ? 32 : 28, Math.max(10, widest));
    this.#rows = list.suggestions.map((item, index) => {
      const label = labels[index] ?? '';
      const source = item.data?.['workspaceLabel'];
      const row = new CompletionRow({
        content: {
          label,
          labelWidth,
          description: describe(item, label),
          source: typeof source === 'string' ? source : '',
        },
      });
      row.addEventListener('pointermove', () => this.#hover(index));
      row.addEventListener('pointerenter', () => {
        if (this.#followPointer) this.#hover(index);
      });
      row.addEventListener('click', () => this.#accept(index));
      return row;
    });
    this.#selected = -1;
    this.#followPointer = false;
    this.#view.replaceChildren(...this.#rows);
  }

  #hover(index: number): void {
    this.#followPointer = true;
    if (index === this.#selected) return;
    this.#list?.selectByPointer(index);
    this.#mark(index);
  }

  #accept(index: number): void {
    const list = this.#list;
    const item = list?.suggestions[index];
    if (list === undefined || item === undefined) return;
    list.selectByPointer(index);
    list.onSelect?.(item);
    this.#sync();
  }

  #mark(index: number): void {
    const previous = this.#rows[this.#selected];
    if (previous !== undefined) previous.selected = false;
    this.#selected = index;
    const current = this.#rows[index];
    if (current !== undefined) current.selected = true;
  }
}

function labelOf(item: SelectItem, prefix: string): string {
  const text = item.label || item.value;
  const commandName = prefix.startsWith('/') && !/^["/]/.test(item.value);
  return commandName && !text.startsWith('/') ? `/${text}` : text;
}

function describe(item: SelectItem, label: string): string {
  const text = (item.description ?? '').replaceAll(/\s+/g, ' ').trim();
  return text === label.replace(/\/$/, '') ? '' : text;
}
