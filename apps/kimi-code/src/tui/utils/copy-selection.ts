import { copyTextToClipboard } from '#/utils/clipboard/clipboard-text';

import { formatErrorMessage } from './event-payload';

export async function copySelection(text: string): Promise<true | string> {
  try {
    const method = await copyTextToClipboard(text);
    return method === 'native' ? true : 'Copied via terminal';
  } catch (error) {
    return formatErrorMessage(error);
  }
}
