import { truncateToWidth, visibleWidth } from '@moonshot-ai/pi-tui';
import { Box, Span, TextBlock, themeColor } from '@moonshot-ai/pi-tui/dom';
import type { ModelAlias } from '@moonshot-ai/kimi-code-sdk';

import { SELECT_POINTER } from '../../constant/symbols';
import { isQueuedCompactionBarrier, type QueuedMessage, type ScheduledCompaction } from '../../types';
import { modelDisplayName } from '../dialogs/model-selector';
import { DockSection, type DockLayout, type DockPart } from '#/tui/components/chrome/dock-section';
import { currentTheme } from '#/tui/theme';

export interface QueuePaneOptions {
  readonly messages: readonly QueuedMessage[];
  readonly scheduledCompaction?: ScheduledCompaction;
  readonly isCompacting: boolean;
  readonly isStreaming: boolean;
  readonly canSteerImmediately: boolean;
  readonly availableModels?: Record<string, ModelAlias>;
}

interface QueuePaneDom {
  readonly head: Box;
  readonly body: Box;
  readonly foot: Box;
  readonly footText: TextBlock;
}

const ELLIPSIS = '…';

export class QueuePaneComponent extends DockSection {
  private messages: readonly QueuedMessage[] = [];
  private scheduledCompaction: ScheduledCompaction | undefined;
  private availableModels: Record<string, ModelAlias> = {};
  private hint: string | undefined;
  private dom: QueuePaneDom | undefined;

  override setLayout(layout?: DockLayout): void {
    super.setLayout(layout);
    if (this.dom !== undefined) this.syncDom();
  }

  setOptions(options: QueuePaneOptions): void {
    this.messages = options.messages;
    this.scheduledCompaction = options.scheduledCompaction;
    this.availableModels = options.availableModels ?? {};
    if (options.messages.length === 0 && options.scheduledCompaction === undefined) {
      this.hint = undefined;
      this.syncDom();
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
      this.syncDom();
      return;
    }
    this.hint =
      options.isCompacting && !options.isStreaming
        ? `  ${count}↑ to edit · will send after compaction`
        : canSteer
          ? `  ${count}↑ to edit · ctrl-s to steer immediately`
          : `  ${count}↑ to edit · will send after current task`;
    this.syncDom();
  }

  protected override partElement(part: DockPart): (() => Box) | undefined {
    if (part === 'head') return () => this.ensureDom().head;
    if (part === 'body') return () => this.ensureDom().body;
    return () => this.ensureDom().foot;
  }

  private ensureDom(): QueuePaneDom {
    if (this.dom !== undefined) return this.dom;
    const head = new Box();
    Object.assign(head.style, {
      height: 1,
      borderTopStyle: 'solid',
      borderTopColor: themeColor('border'),
      userSelect: 'none',
    });
    const body = new Box();
    body.style.userSelect = 'none';
    const footText = new TextBlock('');
    Object.assign(footText.style, {
      color: themeColor('textDim'),
      textWrap: 'nowrap',
      textOverflow: 'ellipsis',
      userSelect: 'none',
    });
    const foot = new Box();
    foot.style.userSelect = 'none';
    foot.append(footText);
    this.dom = { head, body, foot, footText };
    this.syncDom();
    return this.dom;
  }

  private syncDom(): void {
    const { dom } = this;
    if (dom === undefined) return;
    const empty = this.messages.length === 0 && this.scheduledCompaction === undefined;
    dom.head.hidden = empty;
    dom.body.hidden = empty;
    if (empty) {
      if (dom.body.children.length > 0) dom.body.replaceChildren();
      dom.foot.hidden = true;
      dom.footText.textContent = '';
      return;
    }
    const rows: (Box | TextBlock)[] = [];
    if (this.scheduledCompaction !== undefined) {
      rows.push(createScheduledCompactionElement(this.scheduledCompaction));
    }
    for (const item of this.messages) {
      rows.push(createQueueItemElement(item, this.availableModels));
    }
    dom.body.replaceChildren(...rows);
    const hasHint = this.hint !== undefined;
    dom.foot.hidden = !hasHint;
    dom.footText.textContent = this.hint ?? '';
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

function scheduledCompactionText(scheduled: ScheduledCompaction): string {
  const suffix =
    scheduled.instruction === undefined
      ? ''
      : `: ${scheduled.instruction.replaceAll(/\s+/g, ' ').trim()}`;
  return `Scheduled /compact after current turn${suffix}`;
}

function renderScheduledCompaction(scheduled: ScheduledCompaction, width: number): string {
  const text = truncateToWidth(scheduledCompactionText(scheduled), Math.max(1, width - 4), ELLIPSIS);
  return currentTheme.fg('textDim', `  ${text}`);
}

function createScheduledCompactionElement(scheduled: ScheduledCompaction): Box {
  const block = new TextBlock(scheduledCompactionText(scheduled));
  Object.assign(block.style, {
    color: themeColor('textDim'),
    textWrap: 'nowrap',
    textOverflow: 'ellipsis',
  });
  const row = new Box();
  Object.assign(row.style, { paddingLeft: 2, paddingRight: 2 });
  row.append(block);
  return row;
}

function queueItemSingleLine(item: QueuedMessage): string {
  return item.text.replaceAll(/\s+/g, ' ').trim();
}

function modelSwitchText(
  item: Extract<QueuedMessage, { readonly mode: 'model-switch' }>,
  availableModels: Record<string, ModelAlias>,
): string {
  return `Compact, then switch to ${modelDisplayName(item.alias, availableModels[item.alias])} with thinking ${item.thinking}`;
}

function createQueueItemElement(
  item: QueuedMessage,
  availableModels: Record<string, ModelAlias>,
): TextBlock {
  const prefix = `  ${SELECT_POINTER} `;
  const block = new TextBlock('');
  Object.assign(block.style, { textWrap: 'nowrap', textOverflow: 'ellipsis' });
  if (item.mode === 'model-switch') {
    const prefixSpan = new Span(prefix);
    prefixSpan.style.color = themeColor('accent');
    const bodySpan = new Span(modelSwitchText(item, availableModels));
    bodySpan.style.color = themeColor('primary');
    block.append(prefixSpan, bodySpan);
    return block;
  }
  if (item.mode === 'bash') {
    const prefixSpan = new Span(prefix);
    prefixSpan.style.color = themeColor('accent');
    const bodySpan = new Span(`$ ${queueItemSingleLine(item)}`);
    bodySpan.style.color = themeColor('shellMode');
    block.append(prefixSpan, bodySpan);
    return block;
  }
  block.style.color = themeColor('accent');
  block.textContent = `${prefix}${queueItemSingleLine(item)}`;
  return block;
}

function renderItem(
  item: QueuedMessage,
  width: number,
  availableModels: Record<string, ModelAlias>,
): string {
  const accent = (text: string) => currentTheme.fg('accent', text);
  const singleLine = queueItemSingleLine(item);
  const prefix = `  ${SELECT_POINTER} `;
  if (item.mode === 'model-switch') {
    const text = modelSwitchText(item, availableModels);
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
