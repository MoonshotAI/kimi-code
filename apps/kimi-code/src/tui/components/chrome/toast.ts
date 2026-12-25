import type { TuiDomScreen } from '@moonshot-ai/pi-tui';
import { Popover, TextBlock, themeColor } from '@moonshot-ai/pi-tui/dom';

const TOAST_MS = 1000;

export class Toast extends Popover {
  constructor(message: string) {
    super();
    const text = new TextBlock(` ${message} `);
    Object.assign(text.style, {
      color: themeColor('primaryForeground'),
      backgroundColor: themeColor('primary'),
      textWrap: 'nowrap',
    });
    this.style.right = 0;
    this.append(text);
  }
}

const shownToasts = new WeakMap<TuiDomScreen['document'], Toast[]>();

export function showToast(host: TuiDomScreen, message: string, durationMs = TOAST_MS): void {
  const { document } = host;
  const toasts = shownToasts.get(document) ?? [];
  shownToasts.set(document, toasts);
  const toast = new Toast(message);
  toast.style.top = toasts.length;
  toasts.push(toast);
  document.root.append(toast);
  toast.show();
  setTimeout(() => {
    toasts.splice(toasts.indexOf(toast), 1);
    toast.remove();
    toasts.forEach((below, row) => {
      below.style.top = row;
    });
  }, durationMs).unref();
}
