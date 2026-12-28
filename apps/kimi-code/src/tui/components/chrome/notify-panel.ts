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
import {
  Box,
  DOM_ELEMENT,
  eventMap,
  Span,
  TextBlock,
  themeColor,
  TuiCustomEvent,
  type Element,
  type ElementEventMap,
  type TuiPointerEvent,
} from '@moonshot-ai/pi-tui/dom';

import { Markdown } from '#/tui/components/markdown/markdown';

import { MAIN_AGENT_ID } from '#/tui/constant/kimi-tui';
import { UPDATES_PROMPT_FOLD_SCREEN_ROWS } from '#/tui/constant/rendering';
import { t } from '#/tui/i18n';
import { currentTheme, type ColorToken } from '#/tui/theme';
import { createMarkdownTheme } from '#/tui/theme/pi-tui-theme';
import { createMarkdownOptions } from '#/tui/utils/markdown-options';

import { normalizeCapsLockedCtrl } from '../editor/custom-editor';

import { DockSection, type DockLayout, type DockPart } from './dock-section';
import { LabelButton } from './label-button';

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

interface HeadContent {
  readonly segments: readonly HeadSegment[];
  readonly width: number;
  readonly folded: boolean;
}

const BODY_INDENT = '  ';
const EXPAND: HeadAction = { kind: 'expand' };

interface NotifyPartEventMap extends ElementEventMap {
  plainclick: TuiCustomEvent<null>;
}

class NotifyPartBox extends Box {
  declare readonly [eventMap]: NotifyPartEventMap;

  #press: { readonly x: number; readonly y: number; moved: boolean } | null = null;

  constructor() {
    super();
    this.addEventListener(
      'pointerdown',
      ({ x, y, button }) => {
        this.#press = button === 'left' ? { x, y, moved: false } : null;
      },
      { capture: true },
    );
    this.addEventListener(
      'pointermove',
      (event) => {
        if (event.buttons !== 0) this.#trackDrag(event);
      },
      { capture: true },
    );
    this.addEventListener('pointerleave', (event) => this.#trackDrag(event));
    this.addEventListener('click', (event) => {
      const press = this.#press;
      if (event.defaultPrevented || event.button !== 'left' || press === null || press.moved) return;
      if (press.y !== event.y || Math.abs(press.x - event.x) > 1) return;
      this.dispatchEvent(new TuiCustomEvent('plainclick', { detail: null }));
    });
  }

  #trackDrag({ x, y }: TuiPointerEvent): void {
    const press = this.#press;
    if (press !== null && (x !== press.x || y !== press.y)) press.moved = true;
  }
}

interface NotifyHeadViewOptions {
  content?: HeadContent;
  holdsFocus?: boolean;
}

interface NotifyHeadViewEventMap extends NotifyPartEventMap {
  headaction: TuiCustomEvent<{ readonly action: HeadAction }>;
}

const EMPTY_HEAD: HeadContent = { segments: [], width: 0, folded: false };

class NotifyHeadView extends NotifyPartBox {
  declare readonly [eventMap]: NotifyHeadViewEventMap;

  holdsFocus: boolean;
  #content = EMPTY_HEAD;
  #key = '';

  constructor(options: NotifyHeadViewOptions = {}) {
    super();
    this.style.height = 1;
    this.style.userSelect = 'none';
    this.holdsFocus = options.holdsFocus ?? false;
    this.content = options.content ?? EMPTY_HEAD;
  }

  get content(): HeadContent {
    return this.#content;
  }

  set content(value: HeadContent) {
    this.#content = value;
    const key = headKey(value);
    if (key === this.#key) return;
    this.#key = key;
    this.replaceChildren(value.folded ? this.#createStub(value) : this.#createTabs(value));
  }

  #createStub({ segments, width }: HeadContent): LabelButton {
    const stub = new LabelButton();
    stub.style.textOverflow = 'ellipsis';
    stub.append(...segments.flatMap(segmentSpans));
    const targets = hitTargetsOf(segments, width);
    this.#bindAction(stub, ({ x }) => {
      const column = x - stub.getBoundingClientRect().x;
      return targets.find((hit) => column >= hit.from && column < hit.to)?.action ?? EXPAND;
    });
    return stub;
  }

  #createTabs({ segments }: HeadContent): Box {
    const row = new Box();
    row.style.flexDirection = 'row';
    for (const run of runsOf(segments)) {
      const action = run[0]!.action;
      if (action === undefined) {
        const rule = new TextBlock();
        rule.style.textWrap = 'nowrap';
        rule.style.flexShrink = 0;
        rule.append(...run.flatMap(segmentSpans));
        row.append(rule);
        continue;
      }
      const button = new LabelButton();
      button.append(...run.flatMap(segmentSpans));
      this.#bindAction(button, () => action);
      row.append(button);
    }
    return row;
  }

  #bindAction(button: LabelButton, actionAt: (event: TuiPointerEvent) => HeadAction): void {
    button.addEventListener('pointerdown', (event) => {
      if (event.button === 'left' && this.holdsFocus) event.preventDefault();
    });
    button.addEventListener('click', (event) => {
      if (event.button !== 'left') return;
      const request = new TuiCustomEvent('headaction', {
        detail: { action: actionAt(event) },
        cancelable: true,
      });
      if (!this.dispatchEvent(request)) event.preventDefault();
    });
  }
}

interface NotifyBodyViewOptions {
  entry?: NotifyEntry;
}

class NotifyBodyView extends NotifyPartBox {
  #entry: NotifyEntry | undefined;
  #palette: typeof currentTheme.palette | undefined;

  constructor(options: NotifyBodyViewOptions = {}) {
    super();
    this.style.paddingLeft = BODY_INDENT.length;
    this.entry = options.entry;
  }

  get entry(): NotifyEntry | undefined {
    return this.#entry;
  }

  set entry(value: NotifyEntry | undefined) {
    const { palette } = currentTheme;
    if (value === this.#entry && palette === this.#palette) return;
    this.#entry = value;
    this.#palette = palette;
    const nodes: Element[] = [];
    if (value?.title !== undefined) {
      const title = new TextBlock(value.title);
      title.style.color = themeColor('textStrong');
      title.style.bold = true;
      nodes.push(title);
    }
    const text = value?.text.trim() ?? '';
    if (text !== '') nodes.push(entryMarkdown(text)[DOM_ELEMENT]());
    this.replaceChildren(...nodes);
  }
}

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
  private head: { readonly box: NotifyHeadView } | undefined;
  private body: { readonly box: NotifyBodyView } | undefined;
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
    const changed = super.consumeOverflowChange();
    this.syncView();
    return changed;
  }

  protected override partElement(part: DockPart): (() => Box) | undefined {
    if (this.layout === undefined) return undefined;
    if (part === 'head') return () => this.ensureHead();
    if (part === 'body') return () => this.ensureBody();
    return () => (this.footBox ??= new Box());
  }

  private ensureHead(): NotifyHeadView {
    if (this.head === undefined) {
      const box = new NotifyHeadView();
      box.addEventListener('plainclick', () => this.requestMouseFocus());
      box.addEventListener('headaction', (event) => {
        if (!this.runAction(event.detail.action) || this.hasFocus) event.preventDefault();
        else this.pendingMouseFocus = true;
        this.syncView();
      });
      this.head = { box };
      this.syncHead();
    }
    return this.head.box;
  }

  private ensureBody(): NotifyBodyView {
    if (this.body === undefined) {
      const box = new NotifyBodyView();
      box.addEventListener('plainclick', () => this.requestMouseFocus());
      this.body = { box };
      this.syncBody();
    }
    return this.body.box;
  }

  private requestMouseFocus(): void {
    if (!this.hasFocus) this.pendingMouseFocus = true;
  }

  private syncView(): void {
    this.syncBody();
    this.syncHead();
  }

  private syncBody(): void {
    const box = this.body?.box;
    if (box === undefined) return;
    box.hidden = this.channels.length === 0 || this.isFolded();
    box.entry = box.hidden ? undefined : this.currentEntry();
  }

  private syncHead(): void {
    const box = this.head?.box;
    if (box === undefined) return;
    const { width } = box.getBoundingClientRect();
    const folded = this.isFolded();
    const empty = this.channels.length === 0;
    box.hidden = empty;
    box.holdsFocus = this.hasFocus;
    box.content = {
      segments:
        empty || width <= 0
          ? []
          : folded
            ? this.stubSegments(width)
            : this.headSegments(width),
      width,
      folded,
    };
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
    const textRows = entryMarkdown(entry.text.trim()).render(inner);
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
    if (this.channels.length > 1) focusedHints.push(t({ en: '←→ agent', zh: '←→ 切换智能体' }));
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

function entryMarkdown(text: string): Markdown {
  return new Markdown(text, 0, 0, createMarkdownTheme(), undefined, createMarkdownOptions());
}

function headKey({ segments, width, folded }: HeadContent): string {
  const parts = segments.map(
    ({ text, color, bold, action }) =>
      `${text}\t${color}\t${String(bold === true)}\t${actionKey(action)}`,
  );
  return `${String(width)} ${String(folded)}\n${parts.join('\n')}`;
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
  const reset = segment.text.indexOf('\u001B[0m');
  const styled = new Span(reset < 0 ? segment.text : segment.text.slice(0, reset));
  styled.style.color = themeColor(segment.color);
  styled.style.bold = segment.bold === true;
  if (reset < 0) return [styled];
  return [styled, new Span(stripVTControlCharacters(segment.text.slice(reset)))];
}
