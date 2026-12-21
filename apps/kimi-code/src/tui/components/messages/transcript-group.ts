import {
  visibleWidth,
  wrapTextWithAnsi,
  type Component,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import {
  AnsiComponentElement,
  Box,
  DOM_ELEMENT,
  type DomComponent,
  type Element,
  spansFromAnsi,
  type TuiPointerEvent,
} from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';

import { paintHoverRow } from '#/tui/components/dialogs/hover-row';
import { ThinkingComponent } from '#/tui/components/messages/thinking';
import { currentTheme } from '#/tui/theme';
import type { ColorPalette } from '#/tui/theme/colors';
import { mixColors } from '#/tui/theme/color-mix';
import type { PointerLook } from '#/tui/theme/theme';
import { hasRowDetail, hasStatusMarker, isExpandedComponent } from '#/tui/utils/component-capabilities';
import { setBoxChildren } from '#/tui/utils/message-lines';
import {
  deriveGroupView,
  elapsedText,
  oneLine,
  rowStatusOf,
  tailText,
  titleText,
  type GroupView,
  type GroupViewInput,
  type RowStatus,
} from '#/tui/utils/group-view';
import type { LogicalTranscriptItem } from '#/tui/utils/transcript-items';
import {
  instant,
  monotonicNow,
  settledAt,
  shownThinkingAt,
  type Instant,
  type ShownThinking,
  type TimelineReader,
} from '#/tui/utils/turn-timeline';
import { TitleSweep } from './running-title';
import { renderHeaderContent, TruncatedHeaderLine } from './truncated-header-line';

export interface TranscriptGroupModel extends GroupViewInput {
  readonly anchor: Component;
  readonly sourceIndex: number;
  readonly expanded: boolean;
}

export interface TranscriptGroupInteraction {
  toggleGroup(anchor: Component, fromBottom?: { readonly removedLines: number }): void;
  toggleRow(item: LogicalTranscriptItem): boolean;
  plainClick(event: TuiPointerEvent): boolean;
  viewportRows(): number | undefined;
  requestRender(): void;
  requestAnimationFrame(callback: (time: number) => void): number;
  cancelAnimationFrame(handle: number): void;
}

type GroupBody =
  | { readonly kind: 'none' }
  | { readonly kind: 'rows' }
  | { readonly kind: 'detail'; readonly item: LogicalTranscriptItem; readonly withRow: boolean };

type HitAction =
  | { readonly kind: 'toggleGroup' }
  | { readonly kind: 'showLess'; readonly removedLines: number }
  | { readonly kind: 'toggleRow'; readonly item: LogicalTranscriptItem };

interface HitRegion {
  readonly start: number;
  readonly end: number;
  readonly action: HitAction;
}

interface RowLook {
  readonly row: Element;
  readonly look: PointerLook;
}

type Branch = 'middle' | 'last' | 'indent' | 'bare';

type RowForm = 'line' | 'wrapped' | 'none';

interface MemberDraft {
  readonly item: LogicalTranscriptItem;
  readonly rowKey: string;
  readonly row: readonly string[];
  readonly detail: readonly string[] | undefined;
}

interface MemberFrame extends MemberDraft {
  readonly branch: Branch;
  readonly lines: readonly string[];
}

interface FrameKey {
  readonly model: TranscriptGroupModel;
  readonly width: number;
  readonly palette: ColorPalette;
  readonly background: string;
  readonly viewportRows: number | undefined;
  readonly title: string;
  readonly sweep: string;
  readonly rows: string;
  readonly tail: string | undefined;
}

interface Frame {
  readonly key: FrameKey;
  readonly title: readonly string[];
  readonly members: readonly MemberFrame[];
  readonly lines: string[];
  readonly regions: readonly HitRegion[];
}

type ExpandedGroupBody = Exclude<GroupBody, { readonly kind: 'none' }>;

interface MemberSpec {
  readonly item: LogicalTranscriptItem;
  readonly form: RowForm;
  readonly open: boolean;
  readonly columns: number;
}

interface MemberElementSlot {
  readonly box: Box;
  readonly rowBox: Box;
  readonly thinkingWrapper: Box;
  readonly toolDetailCanvas: AnsiComponentElement;
  item: LogicalTranscriptItem;
  form: RowForm;
  branch: Branch;
  open: boolean;
  bareDetail: boolean;
}

const MARKER = '●';
const TITLE_INDENT = '  ';
const TAIL_HEAD = `${TITLE_INDENT}└ `;
const MIN_WRAPPED_SUBJECT_WIDTH = 8;

export class TranscriptGroupComponent implements DomComponent {
  private model: TranscriptGroupModel;
  private readonly header = new TruncatedHeaderLine('');
  private frame: Frame | undefined;
  private lastElementKey: FrameKey | undefined;
  private lastWidth = 80;
  private frameRequest: number | undefined;
  private disposed = false;
  private readonly sweep = new TitleSweep();
  private shownThinking: ShownThinking | undefined;

  private element: Box | undefined;
  private collapsedCanvas: AnsiComponentElement | undefined;
  private titleBox: Box | undefined;
  private gapBox: Box | undefined;
  private showLessBox: Box | undefined;
  private tailBox: Box | undefined;
  private memberSlots: MemberElementSlot[] = [];
  private guideBorder: { readonly hex: string; readonly color: Box['style']['borderLeftColor'] } | undefined;
  private rowLook: RowLook | undefined;

  constructor(
    model: TranscriptGroupModel,
    private readonly interaction: TranscriptGroupInteraction,
  ) {
    this.model = model;
    this.syncFrames();
  }

  get isExpanded(): boolean {
    return this.model.expanded;
  }

  setModel(model: TranscriptGroupModel): void {
    this.model = model;
    this.syncFrames();
    if (this.element !== undefined) {
      this.syncElement(this.lastWidth);
    }
  }

  invalidate(): void {
    this.header.invalidate();
    this.frame = undefined;
    this.lastElementKey = undefined;
    for (const member of this.model.members) member.display.invalidate();
    if (this.element !== undefined) {
      this.syncElement(this.lastWidth);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stopFrames();
    this.frame = undefined;
    this.lastElementKey = undefined;
  }

  [DOM_ELEMENT](): Box {
    const box = this.ensureElementShell();
    this.syncElement(this.lastWidth);
    return box;
  }

  syncElement(width: number = this.lastWidth): void {
    this.lastWidth = Math.max(1, width);
    const box = this.element;
    if (box === undefined) return;

    if (!this.model.expanded) {
      this.lastElementKey = undefined;
      box.style.paddingTop = 0;
      box.style.userSelect = 'none';
      setBoxChildren(box, [this.collapsedCanvas!]);
      this.dropLeftLook();
      return;
    }

    const now = monotonicNow();
    const { view } = this.paceTail(deriveGroupView(this.model, now), now);
    const body = bodyOf(this.model, view);
    if (body.kind === 'none') return;

    const specs = planGroupMembers(this.model.members, body, this.lastWidth);
    const showLess = this.exceedsViewport(view, specs, this.interaction.viewportRows(), now);
    this.syncMemberSlots(body, specs, showLess);
    this.showLessBox!.hidden = !showLess;
    box.style.paddingTop = 1;
    box.style.userSelect = undefined;
    setBoxChildren(box, [
      this.titleBox!,
      this.gapBox!,
      ...this.memberSlots.map((slot) => slot.box),
      this.showLessBox!,
      this.tailBox!,
    ]);
    this.dropLeftLook();
  }

  private exceedsViewport(
    view: GroupView,
    specs: readonly MemberSpec[],
    viewportRows: number | undefined,
    now: Instant,
  ): boolean {
    if (viewportRows === undefined) return false;
    let total = this.renderTitle(view, this.lastWidth, now).length + 2;
    for (const spec of specs) {
      const status = rowStatusOf(spec.item, this.model.timeline, now);
      const rowLen =
        spec.form === 'none'
          ? 0
          : spec.form === 'line'
            ? 1
            : wrappedRow(spec.item, status, spec.columns, now).length;
      const detailLen =
        spec.open && hasRowDetail(spec.item.display)
          ? spec.item.display.renderRowDetail(spec.columns).length
          : 0;
      total += rowLen + detailLen;
    }
    return total > viewportRows;
  }

  private syncMemberSlots(body: ExpandedGroupBody, specs: readonly MemberSpec[], showLess: boolean): void {
    while (this.memberSlots.length < specs.length) {
      this.memberSlots.push(this.createMemberSlot(specs[this.memberSlots.length]!.item));
    }
    if (this.memberSlots.length > specs.length) {
      this.memberSlots.length = specs.length;
    }

    const borderColor = this.guideBorderColor();
    const bareDetail = body.kind === 'detail' && !body.withRow;
    for (let index = 0; index < specs.length; index++) {
      const spec = specs[index]!;
      const branch = memberBranch(body, index, specs.length, showLess);
      const slot = this.memberSlots[index]!;
      slot.item = spec.item;
      slot.form = spec.form;
      slot.branch = branch;
      slot.open = spec.open;
      slot.bareDetail = bareDetail;

      const slotChildren: Element[] = [];
      if (spec.form !== 'none') {
        slotChildren.push(slot.rowBox);
      }
      if (spec.open) {
        if (spec.item.display instanceof ThinkingComponent) {
          applyThinkingBranchStyle(slot.thinkingWrapper, branch, borderColor);
          setBoxChildren(slot.thinkingWrapper, [spec.item.display.rowDetailElement()]);
          slotChildren.push(slot.thinkingWrapper);
        } else if (hasRowDetail(spec.item.display)) {
          slotChildren.push(slot.toolDetailCanvas);
        }
      }
      setBoxChildren(slot.box, slotChildren);
    }
  }

  render(width: number): string[] {
    const { now, view, key } = this.prepareViewAt(width);
    const previous = this.frame;
    const sameKey = previous !== undefined && sameFrameKey(previous.key, key);
    const title = sameKey ? previous.title : this.renderTitle(view, width, now);
    const sameBase = previous !== undefined &&
      previous.key.width === width &&
      previous.key.palette === key.palette &&
      previous.key.background === key.background;
    const { members, showLess } = this.renderMembers(
      view,
      width,
      now,
      title.length + 2,
      key.viewportRows,
      sameBase ? previous.members : [],
    );
    if (
      sameKey &&
      members.length === previous.members.length &&
      members.every((member, index) => member.lines === previous.members[index]?.lines)
    ) {
      return previous.lines;
    }

    const lines = ['', ...title];
    const regions: HitRegion[] = [{ start: 1, end: lines.length, action: { kind: 'toggleGroup' } }];
    if (this.model.expanded) {
      lines.push('');
      const rows = bodyOf(this.model, view).kind === 'rows';
      for (const member of members) {
        const start = lines.length;
        lines.push(...member.lines);
        regions.push({
          start,
          end: lines.length,
          action: rows ? { kind: 'toggleRow', item: member.item } : { kind: 'toggleGroup' },
        });
      }
      if (showLess) {
        const start = lines.length;
        lines.push(`${chalk.hex(this.guideColor())('└ ')}${currentTheme.fg('textDim', 'Show less')}`);
        regions.push({ start, end: lines.length, action: { kind: 'showLess', removedLines: lines.length - 2 } });
      }
    }
    if (key.tail !== undefined) {
      if (!this.model.expanded && key.tail.length > 0) {
        regions.push({ start: lines.length, end: lines.length + 1, action: { kind: 'toggleGroup' } });
      }
      lines.push(key.tail.length === 0 ? '' : currentTheme.dim(`${TAIL_HEAD}${key.tail}`));
    }
    this.frame = { key, title, members, lines, regions };
    return lines;
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== 'click' || event.button !== 'left' || this.element?.isConnected === true) return undefined;
    const action = this.regionAt(event.y)?.action;
    return action === undefined ? undefined : this.run(action);
  }

  private run(action: HitAction): TuiMouseEventResult | undefined {
    switch (action.kind) {
      case 'toggleGroup':
        this.interaction.toggleGroup(this.model.anchor);
        return { handled: true };
      case 'showLess':
        this.interaction.toggleGroup(this.model.anchor, { removedLines: action.removedLines });
        return { handled: true };
      case 'toggleRow': {
        if (!this.interaction.toggleRow(action.item)) return undefined;
        this.syncElement(this.lastWidth);
        return { handled: true };
      }
    }
  }

  private regionAt(y: number): HitRegion | undefined {
    return this.frame?.regions.find((candidate) => y >= candidate.start && y < candidate.end);
  }

  private collapsedRegionAt(event: TuiPointerEvent): HitRegion | undefined {
    return this.regionAt(event.y - this.collapsedCanvas!.getBoundingClientRect().y);
  }

  private onClick(element: Element, action: (event: TuiPointerEvent) => HitAction | undefined): void {
    element.addEventListener('click', (event) => {
      if (event.defaultPrevented || !this.interaction.plainClick(event)) return;
      const hit = action(event);
      if (hit !== undefined && this.run(hit) !== undefined) event.preventDefault();
    });
  }

  private lightUnderPointer(row: Element, lit: (event: TuiPointerEvent) => boolean = () => true): void {
    const show = (event: TuiPointerEvent, look: PointerLook | undefined): void => {
      const next = look !== undefined && lit(event) ? { row, look } : undefined;
      if (next !== undefined || this.rowLook?.row === row) this.setLook(next);
    };
    row.addEventListener('pointerenter', (event) => show(event, 'hovered'));
    row.addEventListener('pointermove', (event) => {
      show(event, this.rowLook?.row === row ? this.rowLook.look : 'hovered');
    });
    row.addEventListener('pointerleave', (event) => show(event, undefined));
    row.addEventListener('pointerdown', (event) => show(event, event.button === 'left' ? 'pressed' : 'hovered'));
    row.addEventListener('pointerup', (event) => show(event, 'hovered'));
  }

  private setLook(look: RowLook | undefined): void {
    if (look?.row === this.rowLook?.row && look?.look === this.rowLook?.look) return;
    this.rowLook = look;
    this.interaction.requestRender();
  }

  private dropLeftLook(): void {
    if (this.rowLook !== undefined && !this.rowLook.row.isConnected) this.rowLook = undefined;
  }

  private withLook(
    row: Element,
    lines: string[],
    width: number,
    lit: (index: number) => boolean = () => true,
  ): string[] {
    const look = this.rowLook;
    const background = look?.row === row ? currentTheme.pointerBackground(look.look) : undefined;
    if (background === undefined) return lines;
    return lines.map((line, index) => (lit(index) ? paintHoverRow(line, width, background) : line));
  }

  private ensureElementShell(): Box {
    if (this.element !== undefined) return this.element;
    const box = new Box();
    const collapsedCanvas = new AnsiComponentElement({
      render: (width) =>
        this.withLook(collapsedCanvas, this.render(width), width, (index) => this.regionAt(index) !== undefined),
      invalidate: () => {},
    });
    this.onClick(collapsedCanvas, (event) => this.collapsedRegionAt(event)?.action);
    this.lightUnderPointer(collapsedCanvas, (event) => this.collapsedRegionAt(event) !== undefined);
    this.collapsedCanvas = collapsedCanvas;

    const titleBox = new Box();
    titleBox.style.userSelect = 'none';
    titleBox.append(
      new AnsiComponentElement({
        render: (width) => this.withLook(titleBox, this.renderExpandedTitleAt(width), width),
        invalidate: () => {},
      }),
    );
    this.onClick(titleBox, () => ({ kind: 'toggleGroup' }));
    this.lightUnderPointer(titleBox);
    this.titleBox = titleBox;

    const gapBox = new Box();
    gapBox.style.height = 1;
    gapBox.style.userSelect = 'none';
    this.gapBox = gapBox;

    const showLessBox = new Box();
    showLessBox.style.userSelect = 'none';
    showLessBox.append(
      new AnsiComponentElement({
        render: (width) => this.withLook(
          showLessBox,
          [`${chalk.hex(this.guideColor())('└ ')}${currentTheme.fg('textDim', 'Show less')}`],
          width,
        ),
        invalidate: () => {},
      }),
    );
    this.onClick(showLessBox, () => {
      const top = box.getBoundingClientRect().y;
      const rect = showLessBox.getBoundingClientRect();
      return { kind: 'showLess', removedLines: Math.max(0, rect.y - top + rect.height - 2) };
    });
    this.lightUnderPointer(showLessBox);
    this.showLessBox = showLessBox;

    const tailBox = new Box();
    tailBox.style.userSelect = 'none';
    tailBox.append(
      new AnsiComponentElement({
        render: (width) => this.renderExpandedTailAt(width),
        invalidate: () => {},
      }),
    );
    this.tailBox = tailBox;

    this.element = box;
    return box;
  }

  private createMemberSlot(item: LogicalTranscriptItem): MemberElementSlot {
    const slotBox = new Box();
    const rowBox = new Box();
    rowBox.style.userSelect = 'none';
    const thinkingWrapper = new Box();
    const slot: MemberElementSlot = {
      box: slotBox,
      rowBox,
      thinkingWrapper,
      toolDetailCanvas: new AnsiComponentElement({
        render: (width) => this.renderSlotToolDetail(slot, width),
        invalidate: () => {},
      }),
      item,
      form: 'line',
      branch: 'middle',
      open: false,
      bareDetail: false,
    };
    rowBox.append(
      new AnsiComponentElement({
        render: (width) => this.withLook(rowBox, this.renderSlotRow(slot, width), width),
        invalidate: () => {},
      }),
    );
    this.onClick(slotBox, () =>
      bodyOf(this.model, deriveGroupView(this.model, monotonicNow())).kind === 'rows'
        ? { kind: 'toggleRow', item: slot.item }
        : { kind: 'toggleGroup' });
    this.lightUnderPointer(rowBox);
    return slot;
  }

  private prepareViewAt(width: number): {
    readonly now: ReturnType<typeof monotonicNow>;
    readonly view: GroupView;
    readonly key: FrameKey;
  } {
    this.lastWidth = Math.max(1, width);
    const now = monotonicNow();
    const { view, thinking } = this.paceTail(deriveGroupView(this.model, now), now);
    this.shownThinking = thinking;
    if (view.live && this.frameRequest === undefined) this.syncFrames();
    return { now, view, key: this.frameKey(view, width, now) };
  }

  private renderExpandedTitleAt(width: number): string[] {
    const { now, view, key } = this.prepareViewAt(width);
    this.lastElementKey = key;
    return [...this.renderTitle(view, width, now)];
  }

  private renderExpandedTailAt(width: number): string[] {
    const now = monotonicNow();
    const { view, thinking } = this.paceTail(deriveGroupView(this.model, now), now);
    this.shownThinking = thinking;
    if (view.tail === undefined) return [];
    const tail = tailText(view.tail, width - visibleWidth(TAIL_HEAD), now);
    return [tail.length === 0 ? '' : currentTheme.dim(`${TAIL_HEAD}${tail}`)];
  }

  private renderSlotRow(slot: MemberElementSlot, width: number): string[] {
    if (slot.form === 'none') return [];
    const now = monotonicNow();
    const status = rowStatusOf(slot.item, this.model.timeline, now);
    const inner = Math.max(1, width - 2);
    const rows =
      slot.form === 'line'
        ? [rowLine(slot.item, status, inner, now)]
        : wrappedRow(slot.item, status, inner, now);
    const prefix = prefixFor(slot.branch, (text) => chalk.hex(this.guideColor())(text));
    return rows.map((line, index) => `${prefix(index === 0)}${line}`);
  }

  private renderSlotToolDetail(slot: MemberElementSlot, width: number): string[] {
    if (!slot.open || !hasRowDetail(slot.item.display)) return [];
    const columns = slot.bareDetail ? width : Math.max(1, width - 2);
    const detail = slot.item.display.renderRowDetail(columns);
    const prefix = prefixFor(slot.branch, (text) => chalk.hex(this.guideColor())(text));
    const hasRow = slot.form !== 'none';
    return detail.map((line, index) => `${prefix(!hasRow && index === 0)}${line}`);
  }

  private frameKey(view: GroupView, width: number, now: Instant): FrameKey {
    const { timeline, expanded } = this.model;
    return {
      model: this.model,
      width,
      palette: currentTheme.palette,
      background: currentTheme.terminalBackground(),
      viewportRows: this.interaction.viewportRows(),
      title: `${titleText(view.title)}\n${titleSuffix(view, now)}`,
      sweep: this.sweep.frameKey,
      rows: expanded
        ? this.model.members.map((item) => statusKey(rowStatusOf(item, timeline, now), now)).join('\n')
        : '',
      tail: view.tail === undefined ? undefined : tailText(view.tail, width - visibleWidth(TAIL_HEAD), now),
    };
  }

  private renderTitle(view: GroupView, width: number, now: Instant): string[] {
    const paint = this.sweep.painter();
    const style = (text: string): string => paint(text, TITLE_INDENT.length);
    const head = this.model.expanded ? `${paint(MARKER, 0)} ` : TITLE_INDENT;
    const suffix = titleSuffix(view, now);
    if (view.title.kind === 'item' && this.model.expanded) {
      const { verb, subject } = view.title.item.label;
      const full = subject === undefined ? verb : `${verb} ${subject}`;
      return wrapTextWithAnsi(`${style(full)}${suffix}`, Math.max(1, width - TITLE_INDENT.length))
        .map((line, index) => `${index === 0 ? head : TITLE_INDENT}${line}`);
    }
    this.header.setText({
      head,
      flex: { text: titleText(view.title), style, keep: 'head' },
      tail: suffix,
    });
    return this.header.render(width);
  }

  private renderMembers(
    view: GroupView,
    width: number,
    now: Instant,
    headerHeight: number,
    viewportRows: number | undefined,
    previous: readonly MemberFrame[],
  ): { readonly members: readonly MemberFrame[]; readonly showLess: boolean } {
    const body = bodyOf(this.model, view);
    if (body.kind === 'none') return { members: [], showLess: false };
    const { timeline } = this.model;
    const specs = planGroupMembers(this.model.members, body, width);
    const drafts = specs.map((spec, index) =>
      memberDraft(
        spec.item,
        rowStatusOf(spec.item, timeline, now),
        spec.form,
        spec.open,
        spec.columns,
        now,
        previous[index],
      ),
    );
    const height = headerHeight + drafts.reduce((total, member) => total + member.row.length + (member.detail?.length ?? 0), 0);
    const showLess = viewportRows !== undefined && height > viewportRows;
    const guide = (text: string): string => chalk.hex(this.guideColor())(text);
    const members = drafts.map((member, index): MemberFrame => {
      const branch = memberBranch(body, index, drafts.length, showLess);
      const reused = previous[index];
      if (
        reused !== undefined &&
        reused.item.display === member.item.display &&
        reused.row === member.row &&
        reused.detail === member.detail &&
        reused.branch === branch
      ) {
        return { ...reused, item: member.item };
      }
      const prefix = prefixFor(branch, guide);
      const lines = [...member.row, ...(member.detail ?? [])]
        .map((line, lineIndex) => `${prefix(lineIndex === 0)}${line}`);
      return { ...member, branch, lines };
    });
    return { members, showLess };
  }

  private guideBorderColor(): Box['style']['borderLeftColor'] {
    const hex = this.guideColor();
    if (this.guideBorder?.hex !== hex) {
      const first = spansFromAnsi(chalk.hex(hex)('│'))[0];
      this.guideBorder = { hex, color: typeof first === 'string' ? undefined : first?.style.color };
    }
    return this.guideBorder.color;
  }

  private guideColor(): string {
    return mixColors(
      currentTheme.color('textDim'),
      currentTheme.terminalBackground(),
      currentTheme.isLight() ? 0.65 : 0.60,
    );
  }

  private syncFrames(): void {
    const now = monotonicNow();
    const view = deriveGroupView(this.model, now);
    if (this.disposed || (!view.live && this.sweep.intensity === 0)) {
      this.stopFrames();
      return;
    }
    if (this.frameRequest !== undefined) return;
    this.sweep.start(now, view.working);
    this.frameRequest = this.interaction.requestAnimationFrame(this.onFrame);
  }

  private readonly onFrame = (time: number): void => {
    this.frameRequest = undefined;
    const now = instant(time);
    const { view } = this.paceTail(deriveGroupView(this.model, now), now);
    this.sweep.advance(now, TITLE_INDENT.length + visibleWidth(titleText(view.title)), view.working);
    const lastKey =
      this.model.expanded && this.element?.isConnected === true
        ? this.lastElementKey
        : this.frame?.key;
    if (lastKey === undefined || !sameFrameKey(lastKey, this.frameKey(view, lastKey.width, now))) {
      this.interaction.requestRender();
    }
    if (view.live || this.sweep.intensity > 0) this.frameRequest = this.interaction.requestAnimationFrame(this.onFrame);
  };

  private stopFrames(): void {
    if (this.frameRequest === undefined) return;
    this.interaction.cancelAnimationFrame(this.frameRequest);
    this.frameRequest = undefined;
  }

  private paceTail(view: GroupView, now: Instant): { readonly view: GroupView; readonly thinking?: ShownThinking } {
    const { tail } = view;
    if (tail?.kind !== 'thinking' && tail?.kind !== 'thought') return { view };
    const thinking = shownThinkingAt(this.shownThinking, tail.text, now);
    return { view: { ...view, tail: { ...tail, text: thinking.text } }, thinking };
  }
}

export type TranscriptRowInteraction = Pick<
  TranscriptGroupInteraction,
  'toggleRow' | 'requestRender' | 'requestAnimationFrame' | 'cancelAnimationFrame'
>;

interface RowFrame {
  readonly item: LogicalTranscriptItem;
  readonly width: number;
  readonly palette: ColorPalette;
  readonly status: string;
  readonly open: boolean;
  readonly detail: readonly string[] | undefined;
  readonly lines: string[];
}

export class TranscriptRowComponent implements Component {
  private frame: RowFrame | undefined;
  private frameRequest: number | undefined;
  private disposed = false;

  constructor(
    private item: LogicalTranscriptItem,
    private timeline: TimelineReader,
    private readonly interaction: TranscriptRowInteraction,
  ) {
    this.syncFrames();
  }

  setItem(item: LogicalTranscriptItem, timeline: TimelineReader): void {
    this.item = item;
    this.timeline = timeline;
    this.syncFrames();
  }

  invalidate(): void {
    this.frame = undefined;
    this.item.display.invalidate();
  }

  dispose(): void {
    this.disposed = true;
    this.stopFrames();
  }

  render(width: number): string[] {
    const now = monotonicNow();
    const status = rowStatusOf(this.item, this.timeline, now);
    const key = statusKey(status, now);
    const { display } = this.item;
    const open = isExpandedComponent(display);
    const shown = open || this.item.detailWhile?.includes(status.kind) === true;
    const detail = shown && hasRowDetail(display) ? display.renderRowDetail(width) : undefined;
    const previous = this.frame;
    if (
      previous?.item === this.item &&
      previous.width === width &&
      previous.palette === currentTheme.palette &&
      previous.status === key &&
      previous.open === open &&
      previous.detail === detail
    ) {
      return previous.lines;
    }
    const marker = rowMarker(this.item);
    const indent = ' '.repeat(visibleWidth(marker));
    const columns = Math.max(1, width - indent.length);
    const row = open ? wrappedRow(this.item, status, columns, now) : [rowLine(this.item, status, columns, now)];
    const lines = ['', ...row.map((line, index) => `${index === 0 ? marker : indent}${line}`), ...(detail ?? [])];
    this.frame = { item: this.item, width, palette: currentTheme.palette, status: key, open, detail, lines };
    return lines;
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== 'click' || event.button !== 'left' || event.y < 1) return undefined;
    const status = rowStatusOf(this.item, this.timeline, monotonicNow());
    if (status.kind === 'running' && this.item.detailWhile?.includes(status.kind) === true) return undefined;
    return this.interaction.toggleRow(this.item) ? { handled: true } : undefined;
  }

  private live(now: Instant): boolean {
    const facts = this.item.callId === undefined ? undefined : this.timeline.call(this.item.callId);
    return !this.disposed && !settledAt(facts, now);
  }

  private syncFrames(): void {
    if (!this.live(monotonicNow())) {
      this.stopFrames();
      return;
    }
    this.frameRequest ??= this.interaction.requestAnimationFrame(this.onFrame);
  }

  private readonly onFrame = (time: number): void => {
    this.frameRequest = undefined;
    const now = instant(time);
    const frame = this.frame;
    if (frame !== undefined && frame.status !== statusKey(rowStatusOf(this.item, this.timeline, now), now)) {
      this.interaction.requestRender();
    }
    if (this.live(now)) this.frameRequest = this.interaction.requestAnimationFrame(this.onFrame);
  };

  private stopFrames(): void {
    if (this.frameRequest === undefined) return;
    this.interaction.cancelAnimationFrame(this.frameRequest);
    this.frameRequest = undefined;
  }
}

function bodyOf(model: TranscriptGroupModel, view: GroupView): GroupBody {
  if (!model.expanded) return { kind: 'none' };
  const [first, ...rest] = model.members;
  if (rest.length > 0) return { kind: 'rows' };
  return { kind: 'detail', item: first, withRow: view.title.kind === 'summary' };
}

function planGroupMembers(
  members: readonly LogicalTranscriptItem[],
  body: ExpandedGroupBody,
  width: number,
): readonly MemberSpec[] {
  const inner = Math.max(1, width - 2);
  if (body.kind === 'detail') {
    return [
      {
        item: body.item,
        form: body.withRow ? 'wrapped' : 'none',
        open: true,
        columns: body.withRow ? inner : width,
      },
    ];
  }
  return members.map((item): MemberSpec => {
    const open = isExpandedComponent(item.display);
    return {
      item,
      form: open ? 'wrapped' : 'line',
      open,
      columns: inner,
    };
  });
}

function memberBranch(
  body: ExpandedGroupBody,
  index: number,
  count: number,
  showLess: boolean,
): Branch {
  if (body.kind === 'rows') {
    return index === count - 1 && !showLess ? 'last' : 'middle';
  }
  return body.withRow ? 'indent' : 'bare';
}

function titleSuffix(view: GroupView, now: Instant): string {
  const { title } = view;
  if (title.kind === 'item') return statusSuffix(title.status, now);
  const failed = title.failed > 0 ? currentTheme.fg('error', ` · ${String(title.failed)} failed`) : '';
  const interrupted = title.interrupted > 0
    ? currentTheme.fg('textDim', ` · ${String(title.interrupted)} interrupted`)
    : '';
  return `${diffText(title.added, title.removed)}${failed}${interrupted}`;
}

function memberDraft(
  item: LogicalTranscriptItem,
  status: RowStatus,
  form: RowForm,
  open: boolean,
  width: number,
  now: Instant,
  previous: MemberFrame | undefined,
): MemberDraft {
  const rowKey = `${String(item.projectionVersion)}:${form}:${statusKey(status, now)}`;
  let row: readonly string[] = [];
  if (previous?.item.display === item.display && previous.rowKey === rowKey) row = previous.row;
  else if (form === 'line') row = [rowLine(item, status, width, now)];
  else if (form === 'wrapped') row = wrappedRow(item, status, width, now);
  const detail = open && hasRowDetail(item.display) ? item.display.renderRowDetail(width) : undefined;
  return { item, rowKey, row, detail };
}

function prefixFor(branch: Branch, guide: (text: string) => string): (first: boolean) => string {
  if (branch === 'bare') return () => '';
  if (branch === 'indent') return () => TITLE_INDENT;
  const first = guide(branch === 'last' ? '└ ' : '├ ');
  const rest = branch === 'last' ? '  ' : guide('│ ');
  return (isFirst) => isFirst ? first : rest;
}

function statusKey(status: RowStatus, now: Instant): string {
  return status.kind === 'running' && status.since !== undefined
    ? `running${elapsedText(status.since, now)}`
    : status.kind;
}

function statusSuffix(status: RowStatus, now: Instant): string {
  switch (status.kind) {
    case 'running': {
      const elapsed = status.since === undefined ? '' : elapsedText(status.since, now);
      return elapsed.length === 0 ? '' : currentTheme.dim(elapsed);
    }
    case 'failed': return currentTheme.dim(' · failed');
    case 'interrupted': return currentTheme.dim(' · interrupted');
    case 'done': {
      const stat = status.stat;
      if (stat === undefined) return '';
      if (stat.kind === 'note') return currentTheme.dim(` · ${stat.text}`);
      return `${currentTheme.dim(' ·')}${diffText(stat.added, stat.removed)}`;
    }
  }
}

function diffText(added: number, removed: number): string {
  const parts: string[] = [];
  if (added > 0) parts.push(currentTheme.fg('diffAdded', `+${String(added)}`));
  if (removed > 0) parts.push(currentTheme.fg('diffRemoved', `-${String(removed)}`));
  return parts.length === 0 ? '' : ` ${parts.join(' ')}`;
}

function rowHead(item: LogicalTranscriptItem, status: RowStatus): string {
  return currentTheme.boldFg(status.kind === 'failed' ? 'error' : 'textDim', item.label.rowVerb);
}

function rowMarker(item: LogicalTranscriptItem): string {
  const { display } = item;
  return hasStatusMarker(display) ? display.statusMarker() : TITLE_INDENT;
}

function rowLine(item: LogicalTranscriptItem, status: RowStatus, width: number, now: Instant): string {
  const head = rowHead(item, status);
  const { subject } = item.label;
  return renderHeaderContent({
    head: subject === undefined ? head : `${head} `,
    flex: { text: subject === undefined ? '' : oneLine(subject), style: (text) => currentTheme.dim(text), keep: 'head' },
    tail: statusSuffix(status, now),
  }, width);
}

function wrappedRow(item: LogicalTranscriptItem, status: RowStatus, width: number, now: Instant): string[] {
  const head = rowHead(item, status);
  const suffix = statusSuffix(status, now);
  const { rowVerb, subject } = item.label;
  if (subject === undefined) return wrapTextWithAnsi(`${head}${suffix}`, width);
  const indent = visibleWidth(rowVerb) + 1;
  if (width - indent < MIN_WRAPPED_SUBJECT_WIDTH) return wrapTextWithAnsi(`${head} ${currentTheme.dim(subject)}${suffix}`, width);
  return wrapTextWithAnsi(`${currentTheme.dim(subject)}${suffix}`, width - indent)
    .map((line, index) => `${index === 0 ? `${head} ` : ' '.repeat(indent)}${line}`);
}

function sameFrameKey(left: FrameKey, right: FrameKey): boolean {
  return left.model === right.model &&
    left.width === right.width &&
    left.palette === right.palette &&
    left.background === right.background &&
    left.viewportRows === right.viewportRows &&
    left.title === right.title &&
    left.sweep === right.sweep &&
    left.rows === right.rows &&
    left.tail === right.tail;
}

function applyThinkingBranchStyle(
  wrapper: Box,
  branch: Branch,
  borderColor: Box['style']['borderLeftColor'],
): void {
  if (branch === 'middle') {
    wrapper.style.borderLeftStyle = 'solid';
    wrapper.style.borderLeftColor = borderColor;
    wrapper.style.paddingLeft = 3;
    return;
  }
  wrapper.style.borderLeftStyle = undefined;
  wrapper.style.borderLeftColor = undefined;
  wrapper.style.paddingLeft = branch === 'bare' ? 2 : 4;
}
