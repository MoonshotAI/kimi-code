import { TuiDomScreen, type TUI } from '@moonshot-ai/pi-tui';

import { showToast } from '#/tui/components/chrome/toast';
import { copyTextToClipboard } from '#/utils/clipboard/clipboard-text';

import { formatErrorMessage } from './event-payload';

const COPY_FAILED_TOAST_MS = 5000;

export async function copySelection(text: string): Promise<true | string> {
  try {
    const method = await copyTextToClipboard(text);
    return method === 'native' ? true : 'Copied via terminal';
  } catch (error) {
    return formatErrorMessage(error);
  }
}

export async function copySelectionWithToast(host: TuiDomScreen, text: string): Promise<true | string> {
  const result = await copySelection(text);
  if (result === true) showToast(host, 'Copied!');
  else showToast(host, result, COPY_FAILED_TOAST_MS);
  return result;
}

export function copyWithToast(ui: TUI, text: string): void {
  if (ui instanceof TuiDomScreen) void copySelectionWithToast(ui, text);
}
