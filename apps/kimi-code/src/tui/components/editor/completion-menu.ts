import {
  SelectList,
  visibleWidth,
  type Component,
  type SelectItem,
  type SelectListTheme,
  type TuiDomScreen,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  Popover,
  ScrollView,
  spansFromAnsi,
  TextBlock,
  type Rect,
  type TextBlockStyle,
} from '@moonshot-ai/pi-tui/dom';

import { CHROME_GUTTER } from '#/tui/constant/rendering';
import { currentTheme } from '#/tui/theme';

export const COMPLETION_MENU_ROWS = 8;

export class CompletionList extends SelectList {
  readonly prefix: string;
  readonly suggestions: readonly SelectItem[];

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
  setFloatingAutocomplete(floating: boolean): void;
  getAutocompleteList(): CompletionList | undefined;
  closeAutocomplete(): void;
}

interface MenuRow {
  readonly box: Box;
  readonly marker: TextBlock;
  readonly name: TextBlock;
}

type CharStyle = Pick<TextBlockStyle, 'color' | 'bold'>;

export class CompletionMenu {
  private readonly host: TuiDomScreen;
  private readonly editor: CompletionMenuEditor;
  private readonly popover = new Popover();
  private readonly view = new ScrollView();
  private readonly disposeEffect: () => void;
  private list: CompletionList | undefined;
  private rows: MenuRow[] = [];
  private selected = -1;
  private followPointer = false;
  private scrolledByPointer = false;
  private palette = currentTheme.palette;
  private styles = menuStyles();

  constructor(host: TuiDomScreen, editor: CompletionMenuEditor, anchor: Component) {
    this.host = host;
    this.editor = editor;
    this.popover.anchor = { getBoundingClientRect: () => editorFrame(host, anchor) };
    this.popover.placement = 'top-start';
    this.popover.matchAnchorWidth = true;
    this.popover.closeOnOutsideClick = true;
    Object.assign(this.popover.style, {
      borderStyle: 'rounded',
      paddingRight: 1,
      maxHeight: COMPLETION_MENU_ROWS + 2,
    });
    this.view.style.overscrollBehavior = 'contain';
    this.popover.append(this.view);
    this.popover.addEventListener('cancel', () => editor.closeAutocomplete());
    this.popover.addEventListener('wheel', () => {
      this.followPointer = true;
      this.scrolledByPointer = true;
    });
    this.popover.addEventListener('pointerdown', () => {
      this.scrolledByPointer = true;
    });
    host.document.root.append(this.popover);
    editor.setFloatingAutocomplete(true);
    this.disposeEffect = host.addLayoutEffect(() => {
      if (this.sync()) host.requestRender();
    });
  }

  dispose(): void {
    this.disposeEffect();
    this.popover.remove();
    this.editor.setFloatingAutocomplete(false);
  }

  private sync(): boolean {
    const list = this.editor.focused ? this.editor.getAutocompleteList() : undefined;
    if (list === undefined || list.suggestions.length === 0) {
      this.list = undefined;
      if (!this.popover.open) return false;
      this.popover.close();
      return true;
    }
    let changed = false;
    const index = list.getSelectedIndex();
    if (list !== this.list || this.palette !== currentTheme.palette) {
      if (this.list?.prefix !== list.prefix) {
        this.scrolledByPointer = false;
        this.view.scrollTop = 0;
      }
      this.list = list;
      this.build(list);
      this.mark(index);
      if (!this.scrolledByPointer) this.rows[index]?.box.scrollIntoView({ block: 'nearest' });
      changed = true;
    } else if (index !== this.selected) {
      this.followPointer = false;
      this.scrolledByPointer = false;
      this.mark(index);
      this.rows[index]?.box.scrollIntoView({ block: 'nearest' });
      changed = true;
    }
    if (!this.popover.open) {
      this.popover.show();
      changed = true;
    }
    return changed;
  }

  private build(list: CompletionList): void {
    this.palette = currentTheme.palette;
    this.styles = menuStyles();
    this.popover.style.borderColor = this.styles.border.color;
    const labels = list.suggestions.map((item) => labelOf(item, list.prefix));
    const widest = labels.reduce((max, label) => Math.max(max, visibleWidth(label)), 0);
    const nameWidth = Math.min(list.prefix.startsWith('@') ? 32 : 28, Math.max(10, widest));
    this.rows = list.suggestions.map((item, index) =>
      this.row(item, labels[index] ?? '', nameWidth, index),
    );
    this.selected = -1;
    this.followPointer = false;
    this.view.replaceChildren(...this.rows.map((row) => row.box));
  }

  private row(item: SelectItem, label: string, nameWidth: number, index: number): MenuRow {
    const box = new Box();
    Object.assign(box.style, { flexDirection: 'row', paddingLeft: 1, paddingRight: 1 });
    const marker = new TextBlock('  ');
    Object.assign(marker.style, { width: 2, flexShrink: 0 });
    const name = new TextBlock(label);
    Object.assign(name.style, singleLine(), { width: nameWidth, flexShrink: 1 }, this.styles.name);
    box.append(marker, name);
    const description = describe(item, label);
    const filler = new TextBlock(description === '' ? '' : `  ${description}`);
    Object.assign(
      filler.style,
      singleLine(),
      { flexGrow: 1, flexShrink: 1, flexBasis: 0 },
      this.styles.dim,
    );
    box.append(filler);
    const source = item.data?.['workspaceLabel'];
    if (typeof source === 'string' && source !== '') {
      const block = new TextBlock(`  ${source}`);
      Object.assign(block.style, singleLine(), { maxWidth: 26, flexShrink: 0 }, this.styles.dim);
      box.append(block);
    }
    box.addEventListener('pointermove', () => this.hover(index));
    box.addEventListener('pointerenter', () => {
      if (this.followPointer) this.hover(index);
    });
    box.addEventListener('click', () => this.accept(index));
    return { box, marker, name };
  }

  private hover(index: number): void {
    this.followPointer = true;
    if (index === this.selected) return;
    this.list?.selectByPointer(index);
    this.mark(index);
  }

  private accept(index: number): void {
    const list = this.list;
    const item = list?.suggestions[index];
    if (list === undefined || item === undefined) return;
    list.selectByPointer(index);
    list.onSelect?.(item);
    this.host.requestRender();
  }

  private mark(index: number): void {
    const previous = this.rows[this.selected];
    if (previous !== undefined) {
      previous.marker.textContent = '  ';
      Object.assign(previous.name.style, this.styles.name);
    }
    this.selected = index;
    const current = this.rows[index];
    if (current === undefined) return;
    current.marker.textContent = '→ ';
    Object.assign(current.marker.style, this.styles.selected);
    Object.assign(current.name.style, this.styles.selected);
  }
}

function editorFrame(host: TuiDomScreen, anchor: Component): Rect | null {
  const element = host.elementOf(anchor);
  if (element === undefined || !element.isConnected) return null;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 2 * CHROME_GUTTER || rect.height === 0) return null;
  return {
    x: rect.x + CHROME_GUTTER,
    y: rect.y,
    width: rect.width - 2 * CHROME_GUTTER,
    height: rect.height,
  };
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

function singleLine(): Pick<TextBlockStyle, 'textWrap' | 'textOverflow'> {
  return { textWrap: 'nowrap', textOverflow: 'ellipsis' };
}

function menuStyles() {
  return {
    border: charStyle(currentTheme.fg('primary', 'x')),
    selected: { ...charStyle(currentTheme.boldFg('primary', 'x')), bold: true },
    name: { ...charStyle(currentTheme.fg('text', 'x')), bold: false },
    dim: charStyle(currentTheme.fg('textDim', 'x')),
  };
}

function charStyle(ansi: string): CharStyle {
  const [node] = spansFromAnsi(ansi);
  if (node === undefined || typeof node === 'string') return {};
  return { color: node.style.color, bold: node.style.bold };
}
