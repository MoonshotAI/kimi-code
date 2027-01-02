import { truncateToWidth, visibleWidth } from '@moonshot-ai/pi-tui';
import { Box, type TextBlock, themeColor } from '@moonshot-ai/pi-tui/dom';
import type { ModelAlias } from '@moonshot-ai/kimi-code-sdk';

import { SELECT_POINTER } from '../../constant/symbols';
import { isQueuedCompactionBarrier, type QueuedMessage, type ScheduledCompaction } from '../../types';
import { DECORATION, singleLine as singleLineBlock, span } from '../dialogs/dialog-elements';
import { KeyHints } from '../dialogs/key-hints';
import { modelDisplayName } from '../dialogs/model-selector';
import { thinkingEffortText } from '../messages/status-panel';
import { DockSection, type DockLayout, type DockPart } from '#/tui/components/chrome/dock-section';
import { t } from '#/tui/i18n';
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
  readonly hints: KeyHints;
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
        ? t({
            en: `${String(options.messages.length)} queued · `,
            zh: `${String(options.messages.length)} 条排队中 · `,
          })
        : '';
    if (options.messages.length === 0 && options.scheduledCompaction !== undefined) {
      this.hint = t({
        en: '  ↑ to withdraw · esc to cancel scheduled /compact',
        zh: '  ↑ 撤回 · esc 取消已安排的 /compact',
      });
      this.syncDom();
      return;
    }
    this.hint =
      options.isCompacting && !options.isStreaming
        ? t({
            en: `  ${count}↑ to edit · will send after compaction`,
            zh: `  ${count}↑ 编辑 · 压缩完成后发送`,
          })
        : canSteer
          ? t({
              en: `  ${count}↑ to edit · ctrl-s to steer immediately`,
              zh: `  ${count}↑ 编辑 · ctrl-s 立即插入`,
            })
          : t({
              en: `  ${count}↑ to edit · will send after current task`,
              zh: `  ${count}↑ 编辑 · 当前任务完成后发送`,
            });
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
    const hints = new KeyHints('textDim', { paddingLeft: 2, flexShrink: 0 });
    this.dom = { head, body, foot: hints.element, hints };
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
      dom.hints.text = '';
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
    dom.hints.text = this.hint?.trimStart() ?? '';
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
  const instruction = scheduled.instruction?.replaceAll(/\s+/g, ' ').trim();
  if (instruction === undefined) {
    return t({ en: 'Scheduled /compact after current turn', zh: '本轮结束后会执行 /compact' });
  }
  return t({
    en: `Scheduled /compact after current turn: ${instruction}`,
    zh: `本轮结束后会执行 /compact：${instruction}`,
  });
}

function renderScheduledCompaction(scheduled: ScheduledCompaction, width: number): string {
  const text = truncateToWidth(scheduledCompactionText(scheduled), Math.max(1, width - 4), ELLIPSIS);
  return currentTheme.fg('textDim', `  ${text}`);
}

function createScheduledCompactionElement(scheduled: ScheduledCompaction): Box {
  const row = new Box();
  Object.assign(row.style, { paddingLeft: 2, paddingRight: 2 });
  row.append(singleLineBlock(scheduledCompactionText(scheduled), { color: themeColor('textDim') }));
  return row;
}

function queueItemSingleLine(item: QueuedMessage): string {
  return item.text.replaceAll(/\s+/g, ' ').trim();
}

function modelSwitchText(
  item: Extract<QueuedMessage, { readonly mode: 'model-switch' }>,
  availableModels: Record<string, ModelAlias>,
): string {
  const model = modelDisplayName(item.alias, availableModels[item.alias]);
  return t({
    en: `Compact, then switch to ${model} with thinking ${item.thinking}`,
    zh: `先压缩上下文，再切换到 ${model}（思考：${thinkingEffortText(item.thinking)}）`,
  });
}

function createQueueItemElement(
  item: QueuedMessage,
  availableModels: Record<string, ModelAlias>,
): TextBlock {
  const row = singleLineBlock('');
  row.append(span(`  ${SELECT_POINTER} `, { color: themeColor('accent'), ...DECORATION }));
  if (item.mode === 'model-switch') {
    row.append(span(modelSwitchText(item, availableModels), { color: themeColor('primary') }));
  } else if (item.mode === 'bash') {
    row.append(span(`$ ${queueItemSingleLine(item)}`, { color: themeColor('shellMode') }));
  } else {
    row.append(span(queueItemSingleLine(item), { color: themeColor('accent') }));
  }
  return row;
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
