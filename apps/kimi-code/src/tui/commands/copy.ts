import { t } from '#/tui/i18n';
import { copyTextToClipboard } from '#/utils/clipboard/clipboard-text';
import type { TranscriptEntry } from '../types';
import { formatErrorMessage } from '../utils/event-payload';
import type { SlashCommandHost } from './dispatch';

export function findLastAssistantText(entries: readonly TranscriptEntry[]): string {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry === undefined || entry.kind !== 'assistant' || entry.modelText !== true) continue;
    if (entry.content.trim().length > 0) return entry.content;
  }
  return '';
}

export async function handleCopyCommand(host: SlashCommandHost): Promise<void> {
  const text = findLastAssistantText(host.state.transcriptEntries);
  if (text.length === 0) {
    host.showStatus(
      t({ en: 'No assistant message to copy.', zh: '没有可复制的回复。' }),
      'warning',
    );
    return;
  }

  try {
    const method = await copyTextToClipboard(text);
    host.showStatus(
      method === 'native'
        ? t({
            en: `Copied to clipboard (${String(text.length)} characters).`,
            zh: `已复制到剪贴板（${String(text.length)} 个字符）。`,
          })
        : t({
            en: `Copied via terminal escape sequence (unverified, ${String(text.length)} characters).`,
            zh: `已通过终端转义序列复制（${String(text.length)} 个字符，无法确认是否成功）。`,
          }),
    );
  } catch (error) {
    host.showError(
      t({
        en: `Failed to copy to clipboard: ${formatErrorMessage(error)}`,
        zh: `复制到剪贴板失败：${formatErrorMessage(error)}`,
      }),
    );
  }
}
