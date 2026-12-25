import { stripVTControlCharacters } from 'node:util';

import {
  Key,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type Focusable,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, Span, TextBlock, themeColor, type Element } from '@moonshot-ai/pi-tui/dom';

import { Markdown } from '#/tui/components/markdown/markdown';

import { MAIN_AGENT_ID } from '#/tui/constant/kimi-tui';
import { UPDATES_PROMPT_FOLD_SCREEN_ROWS } from '#/tui/constant/rendering';
import { t } from '#/tui/i18n';
import { currentTheme, type ColorToken } from '#/tui/theme';
import { createMarkdownTheme } from '#/tui/theme/pi-tui-theme';
import { createMarkdownOptions } from '#/tui/utils/markdown-options';

import { PointerPressTracker, singleLine, span } from '../dialogs/dialog-elements';
import { ElementButtons } from '../dialogs/element-button';
import { normalizeCapsLockedCtrl } from '../editor/custom-editor';

import { DockSection, type DockLayout, type DockPart } from './dock-section';

export interface NotifyPanelLayout extends DockLayout {
  readonly screenRows?: () => number;
}

export interface NotifyEntry {
  readonly id: string;
  readonly agentId: string;
  readonly agentName?: string;
  readonly time: number;
  readonly title?: string;
  readonly text: string;
}

export interface NotifyChannelView {
  readonly label: string;
  readonly entries: readonly { readonly id: string; readonly text: string }[];
  readonly unread: number;
}

interface NotifyChannel {
  readonly key: string;
  readonly label: string;
  readonly entries: NotifyEntry[];
  page: number;
  readonly unreadIds: Set<string>;
}

type HeadAction =
  | { readonly kind: 'channel'; readonly key: string }
  | { readonly kind: 'prev' }
  | { readonly kind: 'next' }
  | { readonly kind: 'close' }
  | { readonly kind: 'expand' };

interface HeadSegment {
  readonly text: string;
  readonly color: ColorToken;
  readonly bold?: boolean;
  readonly action?: HeadAction;
}

interface HitTarget {
  readonly from: number;
  readonly to: number;
  readonly action: HeadAction;
}

interface HeadElements {
  readonly box: Box;
  key: string;
}

interface BodyElements {
  readonly box: Box;
  entry: NotifyEntry | undefined;
  palette: typeof currentTheme.palette | undefined;
  hidden: boolean;
}

const BODY_INDENT = '  ';
const EXPAND: HeadAction = { kind: 'expand' };

export class NotifyPanelComponent extends DockSection implements Focusable {
  private readonly channels: NotifyChannel[] = [];
  private activeKey = MAIN_AGENT_ID;
  private followLatest = true;
  private hasFocus = false;
  private ended = false;
  private keptOpen = false;
  private promptPending = false;
  private screenRows: (() => number) | undefined;
  private hitTargets: readonly HitTarget[] = [];
  private readonly buttons = new ElementButtons({
    cancelsPress: () => this.hasFocus,
    onAct: () => this.syncView(),
  });
  private readonly press = new PointerPressTracker();
  private head: HeadElements | undefined;
  private body: BodyElements | undefined;
  private footBox: Box | undefined;
  private pendingMouseFocus = false;
  onReturnFocus: ((key: string | undefined) => void) | undefined;

  constructor(layout?: NotifyPanelLayout) {
    super(layout);
    this.screenRows = layout?.screenRows;
  }

  override setLayout(layout?: NotifyPanelLayout): void {
    this.screenRows = layout?.screenRows;
    super.setLayout(layout);
  }

  upsert(entry: NotifyEntry): void {
    const ch = this.channelFor(entry);
    const following =
      !this.hasFocus && ch.key === this.activeKey && ch.page === ch.entries.length - 1;
    const existing = ch.entries.find((item) => item.id === entry.id);
    if (existing !== undefined) {
      ch.entries[ch.entries.indexOf(existing)] = entry;
    } else {
      ch.entries.push(entry);
    }
    if (!this.hasFocus && this.followLatest) {
      const moved = this.activeKey !== ch.key || ch.page !== ch.entries.length - 1;
      this.activeKey = ch.key;
      ch.page = ch.entries.length - 1;
      ch.unreadIds.clear();
      if (moved) this.scrollBodyToTop();
    } else if (existing === undefined) {
      if (ch.key !== this.activeKey) ch.unreadIds.add(entry.id);
      else if (following) {
        ch.page = ch.entries.length - 1;
        this.scrollBodyToTop();
      }
    }
    this.syncView();
  }

  remove(id: string): boolean {
    const ch = this.channels.find((channel) => channel.entries.some((entry) => entry.id === id));
    if (ch === undefined) return false;
    const index = ch.entries.findIndex((entry) => entry.id === id);
    ch.entries.splice(index, 1);
    if (ch.entries.length === 0) {
      this.channels.splice(this.channels.indexOf(ch), 1);
      if (ch.key === this.activeKey) {
        this.activeKey = this.channels.at(-1)?.key ?? MAIN_AGENT_ID;
        this.followLatest = true;
      }
    } else {
      ch.page = Math.min(ch.page, ch.entries.length - 1);
      ch.unreadIds.delete(id);
    }
    if (this.channels.length === 0) {
      this.followLatest = true;
      this.dropFocus();
    }
    this.syncView();
    return true;
  }

  clearUpdates(): void {
    this.channels.length = 0;
    this.activeKey = MAIN_AGENT_ID;
    this.followLatest = true;
    this.dropFocus();
    this.ended = false;
    this.keptOpen = false;
    this.syncView();
  }

  isEmpty(): boolean {
    return this.channels.length === 0;
  }

  getChannels(): readonly NotifyChannelView[] {
    return this.channels.map((ch) => ({
      label: ch.label,
      entries: ch.entries.map((entry) => ({ id: entry.id, text: entry.text })),
      unread: ch.unreadIds.size,
    }));
  }

  getEntries(): readonly NotifyEntry[] {
    return this.channels.flatMap((ch) => ch.entries);
  }

  setEnded(ended: boolean): void {
    if (ended && !this.ended && this.hasFocus) this.keptOpen = true;
    this.ended = ended;
    this.syncView();
  }

  setPrompt(pending: boolean): void {
    this.promptPending = pending;
    this.syncView();
  }

  get focused(): boolean {
    return this.hasFocus;
  }

  set focused(value: boolean) {
    if (value) this.focus();
    else this.blur();
  }

  canFocus(): boolean {
    return this.channels.length > 0;
  }

  focus(): boolean {
    if (!this.canFocus()) return false;
    if (this.ended) this.keptOpen = true;
    this.hasFocus = true;
    this.activeChannel().unreadIds.clear();
    this.syncView();
    return true;
  }

  blur(): boolean {
    if (!this.hasFocus) return false;
    this.hasFocus = false;
    this.syncView();
    return true;
  }

  override invalidate(): void {
    super.invalidate();
    this.syncView();
  }

  private isFolded(): boolean {
    return !this.hasFocus && (this.promptNeedsRows() || (this.ended && !this.keptOpen));
  }

  private promptNeedsRows(): boolean {
    const screenRows = this.screenRows?.();
    return this.promptPending && screenRows !== undefined && screenRows < UPDATES_PROMPT_FOLD_SCREEN_ROWS;
  }

  private close(): void {
    this.keptOpen = false;
    if (this.hasFocus) this.onReturnFocus?.(undefined);
  }

  private dropFocus(): void {
    if (!this.hasFocus) return;
    this.hasFocus = false;
    this.onReturnFocus?.(undefined);
  }

  handleInput(data: string): void {
    const key = normalizeCapsLockedCtrl(data);
    if (matchesKey(key, Key.escape) || matchesKey(key, Key.ctrl('n'))) {
      this.close();
    } else if (matchesKey(key, 'shift+left')) {
      this.prevPage();
    } else if (matchesKey(key, 'shift+right')) {
      this.nextPage();
    } else if (matchesKey(key, Key.left)) {
      this.prevChannel();
    } else if (matchesKey(key, Key.right)) {
      this.nextChannel();
    } else if (matchesKey(key, Key.up)) {
      this.scrollBody(-1);
    } else if (matchesKey(key, Key.down)) {
      this.scrollBody(1);
    } else if (matchesKey(key, Key.enter)) {
      this.onReturnFocus?.(undefined);
    } else {
      this.onReturnFocus?.(data);
    }
  }

  prevChannel(): boolean {
    const index = this.activeIndex();
    if (index <= 0) return false;
    this.showChannel(this.channels[index - 1]!.key);
    return true;
  }

  nextChannel(): boolean {
    const index = this.activeIndex();
    if (index >= this.channels.length - 1) return false;
    this.showChannel(this.channels[index + 1]!.key);
    return true;
  }

  prevPage(): boolean {
    if (this.channels.length === 0) return false;
    const ch = this.activeChannel();
    if (ch.page <= 0) return false;
    this.followLatest = false;
    ch.page -= 1;
    this.scrollBodyToTop();
    this.syncView();
    return true;
  }

  nextPage(): boolean {
    if (this.channels.length === 0) return false;
    const ch = this.activeChannel();
    if (ch.page >= ch.entries.length - 1) return false;
    this.followLatest = false;
    ch.page += 1;
    this.scrollBodyToTop();
    this.syncView();
    return true;
  }

  protected renderPart(part: DockPart, width: number): string[] {
    if (this.channels.length === 0) return [];
    if (part === 'foot') return [];
    const folded = this.isFolded();
    if (part === 'body') return folded ? [] : this.bodyRows(width);
    const segments = folded ? this.stubSegments(width) : this.headSegments(width);
    return [this.paintSegments(segments, width)];
  }

  override consumeOverflowChange(): boolean {
    let changed = super.consumeOverflowChange();
    if (this.syncBody()) changed = true;
    if (this.syncHead()) changed = true;
    return changed;
  }

  protected override partElement(part: DockPart): (() => Box) | undefined {
    if (this.layout === undefined) return undefined;
    if (part === 'head') return () => this.ensureHead().box;
    if (part === 'body') return () => this.ensureBody().box;
    return () => (this.footBox ??= new Box());
  }

  private watchFocusClick(box: Box): void {
    this.press.watch(box);
    box.addEventListener('click', (event) => {
      if (!this.hasFocus && !event.defaultPrevented && this.press.isPlainClick(event)) {
        this.pendingMouseFocus = true;
      }
    });
  }

  private ensureHead(): HeadElements {
    if (this.head !== undefined) return this.head;
    const box = new Box();
    Object.assign(box.style, { height: 1, userSelect: 'none' });
    this.watchFocusClick(box);
    this.head = { box, key: '' };
    this.syncHead();
    return this.head;
  }

  private ensureBody(): BodyElements {
    if (this.body !== undefined) return this.body;
    const box = new Box();
    box.style.paddingLeft = BODY_INDENT.length;
    this.watchFocusClick(box);
    this.body = { box, entry: undefined, palette: undefined, hidden: false };
    this.syncBody();
    return this.body;
  }

  private syncView(): void {
    this.syncBody();
    this.syncHead();
  }

  private syncBody(): boolean {
    const { body } = this;
    if (body === undefined) return false;
    const hidden = this.channels.length === 0 || this.isFolded();
    const entry = hidden ? undefined : this.currentEntry();
    const palette = currentTheme.palette;
    if (hidden === body.hidden && entry === body.entry && palette === body.palette) return false;
    body.hidden = hidden;
    body.entry = entry;
    body.palette = palette;
    body.box.hidden = hidden;
    if (entry === undefined) {
      body.box.replaceChildren();
      return true;
    }
    const nodes: Element[] = [];
    if (entry.title !== undefined) {
      const title = new TextBlock(entry.title);
      Object.assign(title.style, { color: themeColor('textStrong'), bold: true });
      nodes.push(title);
    }
    const text = entry.text.trim();
    if (text.length > 0) {
      const markdown = new Markdown(
        text,
        0,
        0,
        createMarkdownTheme(),
        undefined,
        createMarkdownOptions(),
      );
      nodes.push(markdown[DOM_ELEMENT]());
    }
    body.box.replaceChildren(...nodes);
    return true;
  }

  private syncHead(): boolean {
    const { head } = this;
    if (head === undefined) return false;
    const width = head.box.getBoundingClientRect().width;
    const folded = this.isFolded();
    const segments =
      this.channels.length === 0 || width <= 0
        ? []
        : folded
          ? this.stubSegments(width)
          : this.headSegments(width);
    const key = `${String(this.channels.length)} ${String(width)} ${String(folded)}\n${segments
      .map((segment) => `${segment.text}\t${segment.color}\t${String(segment.bold === true)}\t${actionKey(segment.action)}`)
      .join('\n')}`;
    if (key === head.key) return false;
    head.key = key;
    head.box.hidden = this.channels.length === 0;
    this.buttons.clear();
    if (folded) {
      const stub = singleLine('');
      stub.append(...segments.flatMap(segmentSpans));
      const targets = hitTargetsOf(segments, width);
      this.buttons.set('stub', stub, (event) => {
        const column = event.x - stub.getBoundingClientRect().x;
        const target = targets.find((hit) => column >= hit.from && column < hit.to);
        if (!this.runAction(target?.action ?? EXPAND)) return undefined;
        if (!this.hasFocus) this.pendingMouseFocus = true;
        return { focus: true };
      });
      head.box.replaceChildren(stub);
      return true;
    }
    const row = new Box();
    row.style.flexDirection = 'row';
    for (const [index, run] of runsOf(segments).entries()) {
      const block = new TextBlock('');
      Object.assign(block.style, { textWrap: 'nowrap', flexShrink: 0 });
      block.append(...run.flatMap(segmentSpans));
      row.append(block);
      const action = run[0]!.action;
      if (action === undefined) continue;
      this.buttons.set(`${String(index)} ${actionKey(action)}`, block, () => {
        if (!this.runAction(action)) return undefined;
        if (!this.hasFocus) this.pendingMouseFocus = true;
        return { focus: true };
      });
    }
    head.box.replaceChildren(row);
    return true;
  }

  protected override handleDomFocusMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.button !== 'left') return undefined;
    if (event.type === 'press' && !this.hasFocus) return { handled: true };
    if (event.type === 'click' && this.pendingMouseFocus) {
      this.pendingMouseFocus = false;
      return { handled: true, focus: true };
    }
    return undefined;
  }

  protected override handlePartMouse(
    part: DockPart,
    event: TuiMouseEvent,
  ): TuiMouseEventResult | undefined {
    if (this.head?.box.isConnected === true) {
      return this.handleDomFocusMouse(event);
    }
    if (event.button !== 'left') return undefined;
    const target =
      part === 'head' && event.y === 0
        ? this.hitTargets.find((hit) => event.x >= hit.from && event.x < hit.to)
        : undefined;
    if (event.type === 'press' || event.type === 'release') {
      return target === undefined ? undefined : { handled: true };
    }
    if (event.type !== 'click') return undefined;
    const takesFocus = target === undefined || this.runAction(target.action);
    return takesFocus ? { handled: true, focus: true } : { handled: true };
  }

  private runAction(action: HeadAction): boolean {
    switch (action.kind) {
      case 'channel':
        this.showChannel(action.key);
        return true;
      case 'prev':
        this.prevPage();
        return true;
      case 'next':
        this.nextPage();
        return true;
      case 'expand':
        return true;
      case 'close':
        this.close();
        return false;
    }
  }

  private showChannel(key: string): void {
    const ch = this.channels.find((channel) => channel.key === key);
    if (ch === undefined) return;
    this.followLatest = false;
    const moved = this.activeKey !== key || ch.page !== ch.entries.length - 1;
    this.activeKey = key;
    ch.page = ch.entries.length - 1;
    ch.unreadIds.clear();
    if (moved) this.scrollBodyToTop();
    this.syncView();
  }

  private bodyRows(width: number): string[] {
    const inner = Math.max(1, width - BODY_INDENT.length);
    const entry = this.currentEntry();
    const titleRows =
      entry.title === undefined
        ? []
        : wrapTextWithAnsi(entry.title, inner).map((row) => currentTheme.boldFg('textStrong', row));
    const textRows = new Markdown(
      entry.text.trim(),
      0,
      0,
      createMarkdownTheme(),
      undefined,
      createMarkdownOptions(),
    ).render(inner);
    return [...titleRows, ...textRows].map((row) => truncateToWidth(`${BODY_INDENT}${row}`, width));
  }

  private paintSegments(segments: readonly HeadSegment[], width: number): string {
    this.hitTargets = hitTargetsOf(segments, width);
    return truncateToWidth(
      segments
        .map((segment) =>
          segment.bold === true
            ? currentTheme.boldFg(segment.color, segment.text)
            : currentTheme.fg(segment.color, segment.text),
        )
        .join(''),
      width,
    );
  }

  private headSegments(width: number): HeadSegment[] {
    const ruleColor: ColorToken = this.hasFocus ? 'primary' : 'border';
    const ch = this.activeChannel();
    const label = (tabs: HeadSegment[], hint: string): HeadSegment[] => {
      const segments: HeadSegment[] = [{ text: '─ ', color: ruleColor }, ...tabs];
      if (hint.length > 0) segments.push({ text: ` · ${hint}`, color: 'textDim' });
      segments.push({ text: ' ', color: ruleColor });
      return segments;
    };
    const leave = (text: string): HeadSegment[] => {
      if (!this.hasFocus && !this.keptOpen) return [];
      return [
        { text: ' ', color: ruleColor },
        {
          text: this.hasFocus ? text : t({ en: 'close', zh: '关闭' }),
          color: 'textDim',
          action: { kind: 'close' },
        },
        { text: ' ─', color: ruleColor },
      ];
    };
    const focusedHints: string[] = [];
    if (this.channels.length > 1) focusedHints.push(t({ en: '←→ agent', zh: '←→ 切换 Agent' }));
    if (this.bodyOverflows(width)) focusedHints.push(t({ en: '↑↓ scroll', zh: '↑↓ 滚动' }));
    if (ch.entries.length > 1) {
      focusedHints.push(t({ en: 'shift+←→ update', zh: 'shift+←→ 切换进展' }));
    }
    const hint = this.hasFocus
      ? focusedHints.join(' · ')
      : t({ en: 'ctrl+n to browse', zh: 'ctrl+n 浏览' });
    const escape =
      this.ended || this.promptNeedsRows()
        ? t({ en: 'esc close', zh: 'esc 关闭' })
        : t({ en: 'esc back', zh: 'esc 返回' });
    const candidates: [HeadSegment[], HeadSegment[]][] = [
      [label(this.tabSegments(true), hint), leave(escape)],
      [label(this.tabSegments(true), ''), leave(escape)],
      [label(this.tabSegments(true, [ch]), ''), leave('esc')],
    ];
    for (const [left, right] of candidates) {
      const fill = width - segmentsWidth(left) - segmentsWidth(right);
      if (fill >= 1) return [...left, { text: '─'.repeat(fill), color: ruleColor }, ...right];
    }
    return [{ text: '─'.repeat(width), color: ruleColor }];
  }

  private stubSegments(width: number): HeadSegment[] {
    const marker: HeadSegment = { text: ' ▸ ', color: 'primary', action: EXPAND };
    const total = this.channels.reduce((sum, ch) => sum + ch.entries.length, 0);
    const count = t({
      en: `${String(total)} ${total === 1 ? 'update' : 'updates'}`,
      zh: `${String(total)} 条进展`,
    });
    const tail: HeadSegment = {
      text: t({ en: ' · ctrl+n to expand', zh: ' · ctrl+n 展开' }),
      color: 'textDim',
      action: EXPAND,
    };
    const head: HeadSegment[] = [
      marker,
      ...this.tabSegments(),
      { text: ` · ${count}`, color: 'textDim', action: EXPAND },
    ];
    const preview = this.previewText(this.currentEntry());
    if (preview !== undefined) {
      const budget = width - segmentsWidth(head) - segmentsWidth([tail]) - 3;
      if (budget >= 12) {
        const text = ` · ${truncateToWidth(preview, budget)}`;
        return [...head, { text, color: 'textDim', action: EXPAND }, tail];
      }
    }
    if (segmentsWidth(head) + segmentsWidth([tail]) <= width) return [...head, tail];
    return [
      marker,
      {
        text: t({ en: `${count} · ctrl+n to expand`, zh: `${count} · ctrl+n 展开` }),
        color: 'textDim',
        action: EXPAND,
      },
    ];
  }

  private tabSegments(
    withPager = false,
    channels: readonly NotifyChannel[] = this.channels,
  ): HeadSegment[] {
    const segments: HeadSegment[] = [];
    const strong: ColorToken = this.hasFocus ? 'primary' : 'textDim';
    for (const [index, channel] of channels.entries()) {
      if (index > 0) segments.push({ text: ' · ', color: 'textDim' });
      const active = channel.key === this.activeKey;
      segments.push(...this.tabSegment(channel, active));
      if (withPager && active && channel.entries.length > 1) {
        segments.push(
          { text: ' ', color: strong, bold: true },
          { text: '<', color: strong, bold: true, action: { kind: 'prev' } },
          {
            text: ` ${String(channel.page + 1)}/${String(channel.entries.length)} `,
            color: strong,
            bold: true,
          },
          { text: '>', color: strong, bold: true, action: { kind: 'next' } },
        );
      }
    }
    return segments;
  }

  private tabSegment(channel: NotifyChannel, active: boolean): HeadSegment[] {
    const action: HeadAction = { kind: 'channel', key: channel.key };
    if (active) {
      return [{ text: channel.label, color: this.hasFocus ? 'primary' : 'textDim', bold: true, action }];
    }
    const label: HeadSegment = { text: channel.label, color: 'textDim', action };
    if (channel.unreadIds.size === 0) return [label];
    return [label, { text: '●', color: 'primary', action }];
  }

  private previewText(entry: NotifyEntry): string | undefined {
    if (entry.title !== undefined) return entry.title;
    const firstLine = entry.text
      .trim()
      .split('\n')
      .find((line) => line.trim().length > 0)
      ?.trim()
      .replace(/^[-*#>\s]+/, '')
      .replaceAll('**', '');
    return firstLine === undefined || firstLine.length === 0 ? undefined : firstLine;
  }

  private currentEntry(): NotifyEntry {
    const ch = this.activeChannel();
    return ch.entries[Math.min(ch.page, ch.entries.length - 1)]!;
  }

  private channelFor(entry: NotifyEntry): NotifyChannel {
    const key = entry.agentId;
    const found = this.channels.find((ch) => ch.key === key);
    if (found !== undefined) return found;
    const created: NotifyChannel = {
      key,
      label: this.labelFor(entry.agentName ?? key),
      entries: [],
      page: 0,
      unreadIds: new Set(),
    };
    if (this.channels.length === 0) this.activeKey = key;
    if (key === MAIN_AGENT_ID) this.channels.unshift(created);
    else this.channels.push(created);
    return created;
  }

  private labelFor(base: string): string {
    if (!this.channels.some((ch) => ch.label === base)) return base;
    let n = 2;
    while (this.channels.some((ch) => ch.label === `${base}_${String(n)}`)) n += 1;
    return `${base}_${String(n)}`;
  }

  private activeIndex(): number {
    const index = this.channels.findIndex((ch) => ch.key === this.activeKey);
    return Math.max(0, index);
  }

  private activeChannel(): NotifyChannel {
    return this.channels[this.activeIndex()]!;
  }
}

function segmentsWidth(segments: readonly HeadSegment[]): number {
  return segments.reduce((sum, segment) => sum + visibleWidth(segment.text), 0);
}

function hitTargetsOf(segments: readonly HeadSegment[], width: number): HitTarget[] {
  const targets: HitTarget[] = [];
  let x = 0;
  for (const segment of segments) {
    const segmentWidth = visibleWidth(segment.text);
    if (segment.action !== undefined) targets.push({ from: x, to: x + segmentWidth, action: segment.action });
    x += segmentWidth;
  }
  return targets.filter((target) => target.to <= width);
}

function actionKey(action: HeadAction | undefined): string {
  if (action === undefined) return '';
  return action.kind === 'channel' ? `channel ${action.key}` : action.kind;
}

function runsOf(segments: readonly HeadSegment[]): HeadSegment[][] {
  const runs: HeadSegment[][] = [];
  for (const segment of segments) {
    const last = runs.at(-1);
    if (last !== undefined && actionKey(last[0]!.action) === actionKey(segment.action)) last.push(segment);
    else runs.push([segment]);
  }
  return runs;
}

function segmentSpans(segment: HeadSegment): Span[] {
  const style = { color: themeColor(segment.color), bold: segment.bold === true };
  const reset = segment.text.indexOf('\u001B[0m');
  if (reset < 0) return [span(segment.text, style)];
  return [span(segment.text.slice(0, reset), style), new Span(stripVTControlCharacters(segment.text.slice(reset)))];
}
