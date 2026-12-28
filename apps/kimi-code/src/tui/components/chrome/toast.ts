import type { TuiDomScreen } from '@moonshot-ai/pi-tui';
import { Popover, TextBlock, themeColor, type TuiDocument } from '@moonshot-ai/pi-tui/dom';

const TOAST_MS = 1000;

export interface ToastOptions {
  message?: string;
  duration?: number;
}

const stacks = new WeakMap<TuiDocument, Toast[]>();

export class Toast extends Popover {
  readonly #text = new TextBlock();
  #message = '';
  #duration = TOAST_MS;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #stack: Toast[] | null = null;

  constructor(options: ToastOptions = {}) {
    super();

    this.style.right = 0;
    this.#text.style.color = themeColor('primaryForeground');
    this.#text.style.backgroundColor = themeColor('primary');
    this.#text.style.textWrap = 'nowrap';
    this.append(this.#text);

    this.message = options.message ?? '';
    this.duration = options.duration ?? TOAST_MS;
  }

  get message(): string {
    return this.#message;
  }

  set message(value: string) {
    this.#message = value;
    this.#text.textContent = ` ${value} `;
  }

  get duration(): number {
    return this.#duration;
  }

  set duration(value: number) {
    this.#duration = value;
    if (this.isConnected) {
      this.#startTimer();
    }
  }

  override connectedCallback(): void {
    super.connectedCallback();
    const document = this.ownerDocument;
    if (document === null) {
      return;
    }
    const stack = stacks.get(document) ?? [];
    stacks.set(document, stack);
    stack.push(this);
    this.#stack = stack;
    placeToasts(stack);
    this.#startTimer();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#stopTimer();
    const stack = this.#stack;
    this.#stack = null;
    const index = stack?.indexOf(this) ?? -1;
    if (stack !== null && index >= 0) {
      stack.splice(index, 1);
      placeToasts(stack);
    }
  }

  #startTimer(): void {
    this.#stopTimer();
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.remove();
    }, this.#duration);
    this.#timer.unref();
  }

  #stopTimer(): void {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
  }
}

export function showToast(host: TuiDomScreen, message: string, durationMs = TOAST_MS): void {
  const toast = new Toast({ message, duration: durationMs });
  host.document.root.append(toast);
  toast.show();
}

function placeToasts(stack: readonly Toast[]): void {
  for (const [row, toast] of stack.entries()) {
    toast.style.top = row;
  }
}
