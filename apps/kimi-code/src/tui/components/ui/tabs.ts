import {
  Box,
  eventMap,
  ScrollView,
  TextBlock,
  themeColor,
  TuiCustomEvent,
  type Element,
  type ElementEventMap,
} from '@moonshot-ai/pi-tui/dom';

import {
  CONTROL_ACTIVE_BG,
  CONTROL_DISABLED_OPACITY,
  CONTROL_HOVER_BG,
  styleControlLabel,
} from './styles';

export interface TabItem {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
}

export interface TabsOptions {
  items?: readonly TabItem[];
  value?: string;
  disabled?: boolean;
}

export interface TabsEventMap extends ElementEventMap {
  valuechange: TuiCustomEvent<{ readonly value: string }>;
}

interface TabNode {
  readonly box: Box;
  readonly label: TextBlock;
  value: string;
  disabled: boolean;
}

export class Tabs extends Box {
  declare readonly [eventMap]: TabsEventMap;

  #items: readonly TabItem[] = [];
  #value = '';
  #disabled = false;
  readonly #tabNodes: TabNode[] = [];

  constructor(options: TabsOptions = {}) {
    super();

    this.style.flexDirection = 'row';
    this.style.gap = 1;
    this.style.userSelect = 'none';

    this.addEventListener('keydown', (event) => {
      if (this.#disabled) {
        return;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        this.#stepSelection(1);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        this.#stepSelection(-1);
      } else if (event.key === 'Home') {
        event.preventDefault();
        this.#selectBoundary(0);
      } else if (event.key === 'End') {
        event.preventDefault();
        this.#selectBoundary(-1);
      }
    });

    this.addEventListener('wheel', (event) => {
      if (this.#disabled || event.defaultPrevented || isInsideOverflowingScrollView(this)) {
        return;
      }
      const delta = event.deltaX !== 0 ? event.deltaX : event.deltaY;
      if (delta === 0) {
        return;
      }
      event.preventDefault();
      this.#stepSelection(delta > 0 ? 1 : -1);
    });

    this.items = options.items ?? [];
    this.value = options.value ?? this.#items[0]?.value ?? '';
    this.disabled = options.disabled ?? false;
  }

  get items(): readonly TabItem[] {
    return this.#items;
  }

  set items(value: readonly TabItem[]) {
    this.#items = [...value];
    this.#reconcileNodes();
    this.#syncVisualState();
  }

  get value(): string {
    return this.#value;
  }

  set value(next: string) {
    this.#value = next;
    this.#syncVisualState();
  }

  get disabled(): boolean {
    return this.#disabled;
  }

  set disabled(value: boolean) {
    this.#disabled = value;
    this.#syncFocusability();
    this.#syncVisualState();
  }

  #reconcileNodes(): void {
    while (this.#tabNodes.length > this.#items.length) {
      this.#tabNodes.pop()?.box.remove();
    }
    while (this.#tabNodes.length < this.#items.length) {
      const node = this.#createTabNode();
      this.#tabNodes.push(node);
      this.append(node.box);
    }
    for (let index = 0; index < this.#items.length; index++) {
      const item = this.#items[index]!;
      const node = this.#tabNodes[index]!;
      node.value = item.value;
      node.disabled = item.disabled === true;
      node.label.textContent = item.label;
    }
    this.#syncFocusability();
  }

  #createTabNode(): TabNode {
    const box = new Box();
    box.style.flexDirection = 'row';
    box.style.flexShrink = 0;
    box.style.paddingLeft = 1;
    box.style.paddingRight = 1;
    box.style.userSelect = 'none';

    const label = new TextBlock();
    styleControlLabel(label);
    box.append(label);

    const node: TabNode = { box, label, value: '', disabled: false };
    box.addEventListener('click', (event) => {
      if (event.button !== 'left' || this.#disabled || node.disabled) {
        return;
      }
      this.#requestValue(node.value);
    });
    return node;
  }

  #enabledItems(): TabItem[] {
    return this.#items.filter((item) => item.disabled !== true);
  }

  #stepSelection(delta: 1 | -1): void {
    const enabled = this.#enabledItems();
    if (enabled.length === 0) {
      return;
    }
    const currentIndex = enabled.findIndex((item) => item.value === this.#value);
    const nextIndex =
      currentIndex < 0
        ? 0
        : (currentIndex + delta + enabled.length) % enabled.length;
    const target = enabled[nextIndex];
    if (target !== undefined) {
      this.#requestValue(target.value);
    }
  }

  #selectBoundary(which: 0 | -1): void {
    const enabled = this.#enabledItems();
    const target = which === 0 ? enabled[0] : enabled.at(-1);
    if (target !== undefined) {
      this.#requestValue(target.value);
    }
  }

  #requestValue(next: string): void {
    if (this.#disabled || next === this.#value) {
      return;
    }

    const event = new TuiCustomEvent('valuechange', {
      detail: { value: next },
      cancelable: true,
    });

    if (this.dispatchEvent(event)) {
      this.value = next;
    }
  }

  #syncFocusability(): void {
    this.focusable = !this.#disabled && this.#enabledItems().length > 0;
  }

  #syncVisualState(): void {
    this.style.opacity = this.#disabled ? CONTROL_DISABLED_OPACITY : undefined;
    for (const node of this.#tabNodes) {
      const selected = node.value === this.#value;
      const itemDisabled = this.#disabled || node.disabled;
      node.box.style.cursor = itemDisabled || selected ? 'default' : 'pointer';
      node.box.style.backgroundColor = selected ? themeColor('primary') : undefined;
      node.label.style.color = selected
        ? themeColor('primaryForeground')
        : itemDisabled
          ? themeColor('textDim')
          : themeColor('textMuted');
      node.label.style.bold = selected;

      if (itemDisabled || selected) {
        node.box.style['&:hover'] = undefined;
        node.box.style['&:active'] = undefined;
      } else {
        node.box.style['&:hover'] = { backgroundColor: CONTROL_HOVER_BG };
        node.box.style['&:active'] = { backgroundColor: CONTROL_ACTIVE_BG };
      }
    }
    this.style['&:focus-visible'] = this.#disabled ? undefined : { backgroundColor: CONTROL_HOVER_BG };
  }
}

function isInsideOverflowingScrollView(element: Element): boolean {
  for (let current = element.parentElement; current !== null; current = current.parentElement) {
    if (current instanceof ScrollView && current.scrollHeight > current.clientHeight) {
      return true;
    }
  }
  return false;
}
