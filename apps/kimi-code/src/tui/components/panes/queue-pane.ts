import { truncateToWidth, visibleWidth } from '@moonshot-ai/pi-tui';
import { Box, Span, TextBlock, themeColor, type StyleColor } from '@moonshot-ai/pi-tui/dom';
import type { ModelAlias } from '@moonshot-ai/kimi-code-sdk';

import { SELECT_POINTER } from '../../constant/symbols';
import { isQueuedCompactionBarrier, type QueuedMessage, type ScheduledCompaction } from '../../types';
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

interface QueuePaneViews {
  readonly rule: Box;
  readonly list: QueueListView;
  readonly hints: KeyHints;
}

const ELLIPSIS = '…';

interface QueueRowOptions {
  text?: string;
  color?: StyleColor;
}

class QueueRow extends TextBlock {
  readonly #text = new Span();

  constructor(options: QueueRowOptions = {}) {
    super();

    this.style.textWrap = 'nowrap';
    this.style.textOverflow = 'ellipsis';
    const pointer = new Span(`  ${SELECT_POINTER} `);
    pointer.style.color = themeColor('accent');
    pointer.style.userSelect = 'none';
    pointer.style.pointerEvents = 'none';
    this.append(pointer, this.#text);

    this.text = options.text ?? '';
    this.color = options.color ?? themeColor('accent');
  }

  get text(): string {
    return this.#text.textContent;
  }

  set text(value: string) {
    this.#text.textContent = value;
  }

  get color(): StyleColor | undefined {
    return this.#text.style.color;
  }

  set color(value: StyleColor | undefined) {
    this.#text.style.color = value;
  }
}

interface QueueListViewOptions {
  scheduled?: string;
  rows?: readonly QueueRowOptions[];
}

class QueueListView extends Box {
  readonly #scheduled = new Box();
  readonly #scheduledText = new TextBlock();
  #rows: readonly QueueRowOptions[] = [];

  constructor(options: QueueListViewOptions = {}) {
    super();

    this.#scheduledText.style.color = themeColor('textDim');
    this.#scheduledText.style.textWrap = 'nowrap';
    this.#scheduledText.style.textOverflow = 'ellipsis';
    this.#scheduled.style.paddingLeft = 2;
    this.#scheduled.style.paddingRight = 2;
    this.#scheduled.append(this.#scheduledText);

    this.scheduled = options.scheduled ?? '';
    this.rows = options.rows ?? [];
  }

  get scheduled(): string {
    return this.#scheduledText.textContent;
  }

  set scheduled(value: string) {
    this.#scheduledText.textContent = value;
    this.#scheduled.hidden = value === '';
  }

  get rows(): readonly QueueRowOptions[] {
    return this.#rows;
  }

  set rows(value: readonly QueueRowOptions[]) {
    this.#rows = value;
    this.replaceChildren(this.#scheduled, ...value.map((row) => new QueueRow(row)));
  }
}

export class QueuePaneComponent extends DockSection {
  private messages: readonly QueuedMessage[] = [];
  private scheduledCompaction: ScheduledCompaction | undefined;
  private availableModels: Record<string, ModelAlias> = {};
  private hint: string | undefined;
  private views: QueuePaneViews | undefined;

  override setLayout(layout?: DockLayout): void {
    super.setLayout(layout);
    this.syncViews();
  }

  setOptions(options: QueuePaneOptions): void {
    this.messages = options.messages;
    this.scheduledCompaction = options.scheduledCompaction;
    this.availableModels = options.availableModels ?? {};
    if (options.messages.length === 0 && options.scheduledCompaction === undefined) {
      this.hint = undefined;
      this.syncViews();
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
      this.syncViews();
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
    this.syncViews();
  }

  protected override partElement(part: DockPart): (() => Box) | undefined {
    if (part === 'head') return () => this.ensureViews().rule;
    if (part === 'body') return () => this.ensureViews().list;
    return () => this.ensureViews().hints.element;
  }

  private ensureViews(): QueuePaneViews {
    if (this.views === undefined) {
      const rule = new Box();
      rule.style.height = 1;
      rule.style.borderTopStyle = 'solid';
      rule.style.borderTopColor = themeColor('border');
      rule.style.userSelect = 'none';
      this.views = {
        rule,
        list: new QueueListView(),
        hints: new KeyHints('textDim', { paddingLeft: 2, flexShrink: 0 }),
      };
      this.syncViews();
    }
    return this.views;
  }

  private syncViews(): void {
    const { views, messages, scheduledCompaction, availableModels } = this;
    if (views === undefined) return;
    const empty = messages.length === 0 && scheduledCompaction === undefined;
    const hint = empty ? undefined : this.hint;
    views.rule.hidden = empty;
    views.list.hidden = empty;
    views.list.scheduled =
      scheduledCompaction === undefined ? '' : scheduledCompactionText(scheduledCompaction);
    views.list.rows = messages.map((item) => queueRow(item, availableModels));
    views.hints.element.hidden = hint === undefined;
    views.hints.text = hint?.trimStart() ?? '';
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

function queueRow(
  item: QueuedMessage,
  availableModels: Record<string, ModelAlias>,
): QueueRowOptions {
  if (item.mode === 'model-switch') {
    return { text: modelSwitchText(item, availableModels), color: themeColor('primary') };
  }
  const text = queueItemSingleLine(item);
  return item.mode === 'bash'
    ? { text: `$ ${text}`, color: themeColor('shellMode') }
    : { text, color: themeColor('accent') };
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
