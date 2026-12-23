import { truncateToWidth, visibleWidth } from '@moonshot-ai/pi-tui';
import type { ModelAlias } from '@moonshot-ai/kimi-code-sdk';

import { SELECT_POINTER } from '../../constant/symbols';
import { isQueuedCompactionBarrier, type QueuedMessage, type ScheduledCompaction } from '../../types';
import { modelDisplayName } from '../dialogs/model-selector';
import { DockSection, type DockPart } from '#/tui/components/chrome/dock-section';
import { currentTheme } from '#/tui/theme';

export interface QueuePaneOptions {
  readonly messages: readonly QueuedMessage[];
  readonly scheduledCompaction?: ScheduledCompaction;
  readonly isCompacting: boolean;
  readonly isStreaming: boolean;
  readonly canSteerImmediately: boolean;
  readonly availableModels?: Record<string, ModelAlias>;
}

const ELLIPSIS = '…';

export class QueuePaneComponent extends DockSection {
  private messages: readonly QueuedMessage[] = [];
  private scheduledCompaction: ScheduledCompaction | undefined;
  private availableModels: Record<string, ModelAlias> = {};
  private hint: string | undefined;

  setOptions(options: QueuePaneOptions): void {
    this.messages = options.messages;
    this.scheduledCompaction = options.scheduledCompaction;
    this.availableModels = options.availableModels ?? {};
    if (options.messages.length === 0 && options.scheduledCompaction === undefined) {
      this.hint = undefined;
      return;
    }
    const firstBarrier = options.messages.findIndex(isQueuedCompactionBarrier);
    const steerableWindow =
      firstBarrier === -1 ? options.messages : options.messages.slice(0, firstBarrier);
    const hasSteerable = steerableWindow.some((m) => m.mode !== 'bash');
    const canSteer = options.canSteerImmediately && hasSteerable;
    const count =
      this.layout !== undefined && options.messages.length > this.layout.maxBodyRows
        ? `${String(options.messages.length)} queued · `
        : '';
    if (options.messages.length === 0 && options.scheduledCompaction !== undefined) {
      this.hint = '  ↑ to withdraw · esc to cancel scheduled /compact';
      return;
    }
    this.hint =
      options.isCompacting && !options.isStreaming
        ? `  ${count}↑ to edit · will send after compaction`
        : canSteer
          ? `  ${count}↑ to edit · ctrl-s to steer immediately`
          : `  ${count}↑ to edit · will send after current task`;
  }

  protected renderPart(part: DockPart, width: number): string[] {
    if (this.messages.length === 0 && this.scheduledCompaction === undefined) return [];
    switch (part) {
      case 'head':
        return [currentTheme.fg('border', '─'.repeat(width))];
      case 'body': {
        const scheduled = this.scheduledCompaction;
        const scheduledRows = scheduled === undefined ? [] : [renderScheduledCompaction(scheduled, width)];
        return [...scheduledRows, ...this.messages.map((item) => renderItem(item, width, this.availableModels))];
      }
      case 'foot':
        return this.hint === undefined
          ? []
          : [currentTheme.fg('textDim', truncateToWidth(this.hint, width, ELLIPSIS))];
    }
  }
}

function renderScheduledCompaction(scheduled: ScheduledCompaction, width: number): string {
  const suffix = scheduled.instruction === undefined ? '' : `: ${scheduled.instruction.replaceAll(/\s+/g, ' ').trim()}`;
  const text = truncateToWidth(`Scheduled /compact after current turn${suffix}`, Math.max(1, width - 4), ELLIPSIS);
  return currentTheme.fg('textDim', `  ${text}`);
}

function renderItem(
  item: QueuedMessage,
  width: number,
  availableModels: Record<string, ModelAlias>,
): string {
  const accent = (text: string) => currentTheme.fg('accent', text);
  const singleLine = item.text.replaceAll(/\s+/g, ' ').trim();
  const prefix = `  ${SELECT_POINTER} `;
  if (item.mode === 'model-switch') {
    const text = `Compact, then switch to ${modelDisplayName(item.alias, availableModels[item.alias])} with thinking ${item.thinking}`;
    const availableWidth = Math.max(1, width - visibleWidth(prefix));
    return (
      accent(prefix) +
      currentTheme.fg('primary', truncateToWidth(text, availableWidth, ELLIPSIS))
    );
  }
  if (item.mode === 'bash') {
    const prompt = '$ ';
    const availableWidth = Math.max(1, width - visibleWidth(prefix) - visibleWidth(prompt));
    const truncated = truncateToWidth(singleLine, availableWidth, ELLIPSIS);
    return accent(prefix) + currentTheme.fg('shellMode', prompt + truncated);
  }
  const availableWidth = Math.max(1, width - visibleWidth(prefix));
  return accent(prefix + truncateToWidth(singleLine, availableWidth, ELLIPSIS));
}
