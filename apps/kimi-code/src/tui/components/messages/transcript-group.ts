import {
  parseColor,
  visibleWidth,
  wrapTextWithAnsi,
  type Color,
  type Component,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  ResizeObserver,
  Span,
  spansFromAnsi,
  TextBlock,
  themeColor,
  type DomComponent,
  type Element,
  type SpanStyle,
  type TuiPointerEvent,
} from '@moonshot-ai/pi-tui/dom';

import { ThinkingComponent } from '#/tui/components/messages/thinking';
import { t } from '#/tui/i18n';
import { currentTheme, fgHex } from '#/tui/theme';
import type { ColorPalette } from '#/tui/theme/colors';
import { mixColors } from '#/tui/theme/color-mix';
import {
  hasDetailLayoutWidth,
  hasRowDetail,
  hasStatusMarker,
  isExpandable,
  isExpandedComponent,
} from '#/tui/utils/component-capabilities';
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
import {
  POINTER_BACKGROUNDS,
  renderHeaderContent,
  TruncatedHeaderLine,
} from './truncated-header-line';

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

interface PreparedGroupView {
  readonly now: Instant;
  readonly view: GroupView;
  readonly key: FrameKey;
}

type ExpandedGroupBody = Exclude<GroupBody, { readonly kind: 'none' }>;

interface MemberSpec {
  readonly item: LogicalTranscriptItem;
  readonly form: RowForm;
  readonly open: boolean;
  readonly columns: number;
}

interface HasRowDetailElement {
  rowDetailElement(): Box;
}

function hasRowDetailElement(value: unknown): value is HasRowDetailElement {
  return (
    typeof value === 'object' &&
    value !== null &&
    'rowDetailElement' in value &&
    typeof (value as HasRowDetailElement).rowDetailElement === 'function'
  );
}

interface MemberElementSlot {
  readonly box: Box;
  readonly rowBox: Box;
  readonly guideBox: Box;
  readonly guideBlock: TextBlock;
  readonly guideTeeBlock: TextBlock;
  readonly verbBlock: TextBlock;
  readonly subjectBlock: TextBlock;
  readonly suffixBlock: TextBlock;
  readonly detailWrapper: Box;
  item: LogicalTranscriptItem;
  form: RowForm;
  branch: Branch;
  showsMemberDetail: boolean;
}

interface ExpandedElements {
  readonly gapBox: Box;
  readonly showLessBox: Box;
  readonly showLessBlock: TextBlock;
}

const MARKER = '●';
const TITLE_INDENT = '  ';
const TAIL_HEAD = `${TITLE_INDENT}└ `;
const MIN_WRAPPED_SUBJECT_WIDTH = 8;

function styledSpan(text: string, style: SpanStyle): Span {
  const node = new Span(text);
  Object.assign(node.style, style);
  return node;
}

function lineFeeds(text: string): string {
  return text.replaceAll(/\r\n?/g, '\n');
}

function subjectParts(item: LogicalTranscriptItem, subject: string): readonly [string, string, string] {
  const { target } = item.label;
  if (item.family !== 'tool') return [lineFeeds(subject), '', ''];
  const start = target?.start ?? 0;
  const end = target?.end ?? subject.length;
  return [lineFeeds(subject.slice(0, start)), lineFeeds(subject.slice(start, end)), lineFeeds(subject.slice(end))];
}

function replaceInlineIfChanged(block: TextBlock, nodes: readonly (Span | string)[]): void {
  const current = block.children;
  if (
    nodes.every((node): node is Span => typeof node !== 'string') &&
    current.length === nodes.length &&
    block.textContent === nodes.map((span) => span.textContent).join('') &&
    current.every(
      (span, index) =>
        span.textContent === nodes[index]!.textContent &&
        span.href === nodes[index]!.href &&
        JSON.stringify(span.style) === JSON.stringify(nodes[index]!.style),
    )
  ) {
    return;
  }
  block.replaceChildren(...nodes);
}

function subjectNodes(item: LogicalTranscriptItem, subject: string): Span[] {
  const [before, target, after] = subjectParts(item, subject);
  return [
    styledSpan(before, { dim: true }),
    styledSpan(target, { dim: true, userSelect: 'text' }),
    styledSpan(after, { dim: true }),
  ];
}

function singleLineBlock(): TextBlock {
  const block = new TextBlock();
  Object.assign(block.style, { textWrap: 'nowrap', textOverflow: 'ellipsis' });
  return block;
}

function nowrapBlock(): TextBlock {
  const block = new TextBlock();
  block.style.textWrap = 'nowrap';
  return block;
}

export class TranscriptGroupComponent extends Box implements DomComponent {
  private model: TranscriptGroupModel;
  private readonly header = new TruncatedHeaderLine('');
  private frame: Frame | undefined;
  private lastElementKey: FrameKey | undefined;
  private lastWidth = 80;
  private frameRequest: number | undefined;
  private disposed = false;
  private readonly sweep = new TitleSweep();
  private shownThinking: ShownThinking | undefined;
  private readonly sizes = new ResizeObserver(([entry]) => {
    if (entry !== undefined) this.followWidth(entry.contentRect.width);
  });

  private titleGroupBox: Box | undefined;
  private titleBox: Box | undefined;
  private titleHeadBlock: TextBlock | undefined;
  private titleFlexBlock: TextBlock | undefined;
  private titleTailBlock: TextBlock | undefined;
  private tailLitWithTitle = false;
  private expandedElements: ExpandedElements | undefined;
  private tailBox: Box | undefined;
  private tailBlock: TextBlock | undefined;
  private tailBlankBox: Box | undefined;
  private memberSlots = new Map<Component, MemberElementSlot>();
  private guideStyleCache: { readonly hex: string; readonly color: Color } | undefined;

  constructor(
    model: TranscriptGroupModel,
    private readonly interaction: TranscriptGroupInteraction,
  ) {
    super();
    this.model = model;
    this.syncFrames();
  }

  get isExpanded(): boolean {
    return this.model.expanded;
  }

  setModel(model: TranscriptGroupModel): void {
    this.model = model;
    if (this.titleBox !== undefined) {
      this.syncElement(this.lastWidth);
    } else {
      this.syncFrames();
    }
  }

  invalidate(): void {
    this.header.invalidate();
    this.frame = undefined;
    this.lastElementKey = undefined;
    for (const member of this.model.members) member.display.invalidate();
    if (this.titleBox !== undefined) {
      this.syncElement(this.lastWidth);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.sizes.disconnect();
    this.stopFrames();
    this.frame = undefined;
    this.lastElementKey = undefined;
  }

  override connectedCallback(): void {
    if (this.titleBox !== undefined) this.sizes.observe(this);
    this.syncFrames();
  }

  override disconnectedCallback(): void {
    this.sizes.disconnect();
    this.stopFrames();
  }

  [DOM_ELEMENT](): Box {
    this.ensureElementShell();
    this.syncElement(this.lastWidth);
    return this;
  }

  syncElement(width: number = this.lastWidth): void {
    if (this.titleBox === undefined) return;
    const { prepared } = this.evaluateViewAt(width, monotonicNow(), true);
    this.scheduleFrames(prepared.view, prepared.now);
    this.applyElementView(prepared);
  }

  followViewport(): void {
    if (this.model.expanded) this.syncElement();
  }

  private followWidth(width: number): void {
    const next = Math.max(1, width);
    if (next === this.lastWidth) return;
    this.lastWidth = next;
    this.syncElement(next);
  }

  private applyElementView({ now, view, key }: PreparedGroupView): boolean {
    if (this.titleBox === undefined) return false;
    if (this.lastElementKey !== undefined && sameFrameKey(this.lastElementKey, key)) {
      return false;
    }
    this.lastElementKey = key;

    this.syncTitleElement(view, now);
    this.syncTailElement(key.tail);

    const titleGroupBox = this.titleGroupBox!;
    if (!this.model.expanded) {
      this.expandedElements = undefined;
      this.style.paddingTop = 1;
      this.style.userSelect = 'none';
      if (this.tailLitWithTitle) {
        setBoxChildren(titleGroupBox, [this.titleBox, this.tailBox!]);
        setBoxChildren(this, [titleGroupBox, ...this.hideSlotsShowingMemberDetails()]);
      } else {
        setBoxChildren(titleGroupBox, [this.titleBox]);
        setBoxChildren(this, [titleGroupBox, ...this.hideSlotsShowingMemberDetails(), this.tailBox!]);
      }
      return true;
    }

    const body = bodyOf(this.model, view);
    if (body.kind === 'none') return true;

    const specs = planGroupMembers(this.model.members, body, this.lastWidth);
    const showLess = this.exceedsViewport(view, specs, this.interaction.viewportRows(), now);
    const slots = this.syncMemberSlots(body, specs, showLess, now);
    const expanded = (this.expandedElements ??= this.createExpandedElements());
    this.syncShowLessElement(expanded.showLessBlock);
    expanded.showLessBox.hidden = !showLess;
    this.style.paddingTop = 1;
    this.style.userSelect = undefined;
    setBoxChildren(titleGroupBox, [this.titleBox]);
    setBoxChildren(this, [
      titleGroupBox,
      expanded.gapBox,
      ...slots.map((slot) => slot.box),
      expanded.showLessBox,
      this.tailBox!,
    ]);
    return true;
  }

  private hideSlotsShowingMemberDetails(): Box[] {
    const members = new Set(this.model.members.map((member) => member.display));
    for (const [display, slot] of this.memberSlots) {
      if (slot.showsMemberDetail && members.has(display)) slot.box.hidden = true;
      else this.memberSlots.delete(display);
    }
    return [...this.memberSlots.values()].map((slot) => slot.box);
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

  private syncTitleElement(view: GroupView, now: Instant): void {
    const headBlock = this.titleHeadBlock!;
    const flexBlock = this.titleFlexBlock!;
    const tailBlock = this.titleTailBlock!;

    const sweepActive = this.sweep.intensity > 0;
    const paint = sweepActive ? this.sweep.painter() : undefined;
    const paintNodes = (text: string, offset: number): (Span | string)[] => {
      if (text.length === 0) return [];
      if (paint !== undefined) return spansFromAnsi(paint(text, offset));
      return [styledSpan(text, { color: themeColor('textDim') })];
    };

    if (this.model.expanded) {
      headBlock.replaceChildren(...paintNodes(MARKER, 0), ' ');
    } else {
      headBlock.replaceChildren(TITLE_INDENT);
    }

    const titleNodes = (): (Span | string)[] => {
      const { title } = view;
      if (title.kind !== 'item') return paintNodes(title.text, TITLE_INDENT.length);
      const { verb, subject } = title.item.label;
      if (subject === undefined) return paintNodes(verb, TITLE_INDENT.length);
      const [before, target, after] = subjectParts(title.item, subject);
      const head = `${verb} ${before}`;
      const targetAt = TITLE_INDENT.length + visibleWidth(head);
      const targetSpan = styledSpan('', { userSelect: 'text' });
      targetSpan.append(...paintNodes(target, targetAt));
      return [
        ...paintNodes(head, TITLE_INDENT.length),
        targetSpan,
        ...paintNodes(after, targetAt + visibleWidth(target)),
      ];
    };
    const suffixNodes = titleSuffixNodes(view, now);
    if (view.title.kind === 'item' && this.model.expanded) {
      Object.assign(flexBlock.style, {
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 0,
        textWrap: 'wrap',
        textOverflow: undefined,
        lineClamp: undefined,
      });
      flexBlock.replaceChildren(...titleNodes(), ...suffixNodes);
      tailBlock.hidden = true;
      return;
    }

    Object.assign(flexBlock.style, {
      flexGrow: 0,
      flexShrink: 1,
      flexBasis: undefined,
      textWrap: 'nowrap',
      textOverflow: 'ellipsis',
      lineClamp: 1,
    });
    flexBlock.replaceChildren(...titleNodes());
    if (suffixNodes.length > 0) {
      tailBlock.hidden = false;
      tailBlock.replaceChildren(...suffixNodes);
    } else {
      tailBlock.hidden = true;
      tailBlock.replaceChildren();
    }
  }

  private syncTailElement(tail: string | undefined): void {
    const tailBox = this.tailBox!;
    const tailBlock = this.tailBlock!;
    const tailBlankBox = this.tailBlankBox!;
    if (tail === undefined) {
      this.tailLitWithTitle = false;
      tailBox.hidden = true;
      return;
    }
    tailBox.hidden = false;
    if (tail.length === 0) {
      this.tailLitWithTitle = false;
      setBoxChildren(tailBox, [tailBlankBox]);
      return;
    }
    this.tailLitWithTitle = !this.model.expanded;
    tailBlock.textContent = `${TAIL_HEAD}${tail}`;
    setBoxChildren(tailBox, [tailBlock]);
  }

  private syncShowLessElement(block: TextBlock): void {
    block.replaceChildren(
      styledSpan('└ ', { color: this.guideStyleColor() }),
      styledSpan(t({ en: 'Show less', zh: '收起' }), { color: themeColor('textDim') }),
    );
  }

  private syncMemberSlots(
    body: ExpandedGroupBody,
    specs: readonly MemberSpec[],
    showLess: boolean,
    now: Instant,
  ): MemberElementSlot[] {
    const previous = this.memberSlots;
    this.memberSlots = new Map();
    const borderColor = this.guideStyleColor();
    return specs.map((spec, index) => {
      const branch = memberBranch(body, index, specs.length, showLess);
      const slot = previous.get(spec.item.display) ?? this.createMemberSlot(spec.item);
      this.memberSlots.set(spec.item.display, slot);
      slot.item = spec.item;
      slot.form = spec.form;
      slot.branch = branch;
      slot.box.hidden = false;

      const slotChildren: Element[] = [];
      if (spec.form !== 'none') {
        this.syncSlotRowElement(slot, borderColor, now);
        slotChildren.push(slot.rowBox);
      }
      if (spec.open) {
        if (hasDetailLayoutWidth(spec.item.display)) {
          spec.item.display.setDetailLayoutWidth(spec.columns);
        }
        if (spec.item.display instanceof ThinkingComponent) {
          applyBranchGuideStyle(slot.detailWrapper, branch, borderColor, { middlePad: 3, indentPad: 4, barePad: 2 });
          setBoxChildren(slot.detailWrapper, [spec.item.display.rowDetailElement()]);
          slotChildren.push(slot.detailWrapper);
        } else if (hasRowDetailElement(spec.item.display)) {
          applyBranchGuideStyle(slot.detailWrapper, branch, borderColor, { middlePad: 1, indentPad: 2, barePad: 0 });
          setBoxChildren(slot.detailWrapper, [spec.item.display.rowDetailElement()]);
          slotChildren.push(slot.detailWrapper);
        }
      }
      slot.showsMemberDetail = slotChildren.includes(slot.detailWrapper);
      setBoxChildren(slot.box, slotChildren);
      return slot;
    });
  }

  private syncSlotRowElement(slot: MemberElementSlot, borderColor: Color, now: Instant): void {
    const status = rowStatusOf(slot.item, this.model.timeline, now);
    const { rowVerb, subject } = slot.item.label;
    const verbSpan = styledSpan(rowVerb, {
      bold: true,
      color: themeColor(status.kind === 'failed' ? 'error' : 'textDim'),
    });
    const suffixNodes = statusSuffixNodes(status, now);

    if (slot.branch === 'bare') {
      slot.guideBox.hidden = true;
    } else {
      slot.guideBox.hidden = false;
      if (slot.form === 'wrapped' && slot.branch === 'middle') {
        Object.assign(slot.guideBox.style, {
          borderLeftStyle: 'solid',
          borderLeftColor: borderColor,
        });
        slot.guideBlock.textContent = ' ';
        slot.guideTeeBlock.hidden = false;
        slot.guideTeeBlock.style.color = borderColor;
        slot.guideTeeBlock.textContent = '├ ';
        setBoxChildren(slot.guideBox, [slot.guideBlock, slot.guideTeeBlock]);
      } else {
        Object.assign(slot.guideBox.style, {
          borderLeftStyle: undefined,
          borderLeftColor: undefined,
        });
        slot.guideTeeBlock.hidden = true;
        if (slot.branch === 'indent') {
          slot.guideBlock.style.color = undefined;
          slot.guideBlock.textContent = TITLE_INDENT;
        } else {
          slot.guideBlock.style.color = borderColor;
          slot.guideBlock.textContent = slot.branch === 'last' ? '└ ' : '├ ';
        }
        setBoxChildren(slot.guideBox, [slot.guideBlock]);
      }
    }

    if (slot.form === 'line') {
      Object.assign(slot.verbBlock.style, {
        width: undefined,
        flexGrow: 0,
        flexShrink: 0,
        flexBasis: undefined,
        textWrap: 'nowrap',
      });
      slot.verbBlock.replaceChildren(verbSpan, ...(subject === undefined ? [] : [' ']));
      if (subject !== undefined) {
        slot.subjectBlock.hidden = false;
        Object.assign(slot.subjectBlock.style, {
          flexGrow: 0,
          flexShrink: 1,
          flexBasis: undefined,
          textWrap: 'nowrap',
          textOverflow: 'ellipsis',
          lineClamp: 1,
        });
        replaceInlineIfChanged(slot.subjectBlock, subjectNodes(slot.item, subject));
      } else {
        slot.subjectBlock.hidden = true;
        slot.subjectBlock.replaceChildren();
      }
      if (suffixNodes.length > 0) {
        slot.suffixBlock.hidden = false;
        slot.suffixBlock.replaceChildren(...suffixNodes);
      } else {
        slot.suffixBlock.hidden = true;
        slot.suffixBlock.replaceChildren();
      }
      return;
    }

    const inner = Math.max(1, this.lastWidth - (slot.branch === 'bare' ? 0 : 2));
    const indent = visibleWidth(rowVerb) + 1;
    slot.suffixBlock.hidden = true;
    slot.suffixBlock.replaceChildren();

    if (subject === undefined || inner - indent < MIN_WRAPPED_SUBJECT_WIDTH) {
      slot.subjectBlock.hidden = true;
      slot.subjectBlock.replaceChildren();
      Object.assign(slot.verbBlock.style, {
        width: undefined,
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 0,
        textWrap: 'wrap',
      });
      slot.verbBlock.replaceChildren(
        verbSpan,
        ...(subject === undefined ? [] : [' ', ...subjectNodes(slot.item, subject)]),
        ...suffixNodes,
      );
      return;
    }

    Object.assign(slot.verbBlock.style, {
      width: indent,
      flexGrow: 0,
      flexShrink: 0,
      flexBasis: undefined,
      textWrap: 'nowrap',
    });
    slot.verbBlock.replaceChildren(verbSpan, ' ');
    slot.subjectBlock.hidden = false;
    Object.assign(slot.subjectBlock.style, {
      flexGrow: 1,
      flexShrink: 1,
      flexBasis: 0,
      textWrap: 'wrap',
      textOverflow: undefined,
      lineClamp: undefined,
    });
    replaceInlineIfChanged(slot.subjectBlock, [...subjectNodes(slot.item, subject), ...suffixNodes]);
  }

  render(width: number): string[] {
    const { prepared } = this.evaluateViewAt(width, monotonicNow(), true);
    const { now, view, key } = prepared;
    this.scheduleFrames(view, now);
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
        lines.push(`${fgHex(this.guideColor())('└ ')}${currentTheme.fg('textDim', t({ en: 'Show less', zh: '收起' }))}`);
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
    if (event.type !== 'click' || event.button !== 'left' || this.shownAsElement()) return undefined;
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

  private onClick(element: Element, action: (event: TuiPointerEvent) => HitAction | undefined): void {
    element.addEventListener('click', (event) => {
      if (event.defaultPrevented || !this.interaction.plainClick(event)) return;
      const hit = action(event);
      if (hit !== undefined && this.run(hit) !== undefined) event.preventDefault();
    });
  }

  private shownAsElement(): boolean {
    return this.titleBox !== undefined && this.isConnected;
  }

  private ensureElementShell(): void {
    if (this.titleBox !== undefined) return;
    this.style.paddingTop = 1;
    if (this.isConnected) this.sizes.observe(this);

    const titleGroupBox = new Box();
    titleGroupBox.style['&:hover'] = { backgroundColor: POINTER_BACKGROUNDS.hovered };
    titleGroupBox.style['&:active'] = { backgroundColor: POINTER_BACKGROUNDS.pressed };

    const titleBox = new Box();
    Object.assign(titleBox.style, { flexDirection: 'row', userSelect: 'none' });
    const titleHeadBlock = nowrapBlock();
    Object.assign(titleHeadBlock.style, { width: TITLE_INDENT.length, flexShrink: 0 });
    const titleFlexBlock = singleLineBlock();
    titleFlexBlock.style.flexShrink = 1;
    const titleTailBlock = nowrapBlock();
    titleTailBlock.style.flexShrink = 0;
    titleBox.append(titleHeadBlock, titleFlexBlock, titleTailBlock);
    this.onClick(titleBox, () => ({ kind: 'toggleGroup' }));
    titleGroupBox.append(titleBox);
    this.titleGroupBox = titleGroupBox;
    this.titleBox = titleBox;
    this.titleHeadBlock = titleHeadBlock;
    this.titleFlexBlock = titleFlexBlock;
    this.titleTailBlock = titleTailBlock;

    const tailBox = new Box();
    tailBox.style.userSelect = 'none';
    const tailBlock = singleLineBlock();
    tailBlock.style.dim = true;
    const tailBlankBox = new Box();
    tailBlankBox.style.height = 1;
    this.onClick(tailBox, () => (this.tailLitWithTitle ? { kind: 'toggleGroup' } : undefined));
    this.tailBox = tailBox;
    this.tailBlock = tailBlock;
    this.tailBlankBox = tailBlankBox;
  }

  private createExpandedElements(): ExpandedElements {
    const gapBox = new Box();
    gapBox.style.height = 1;
    gapBox.style.userSelect = 'none';

    const showLessBox = new Box();
    showLessBox.style.userSelect = 'none';
    showLessBox.style['&:hover'] = { backgroundColor: POINTER_BACKGROUNDS.hovered };
    showLessBox.style['&:active'] = { backgroundColor: POINTER_BACKGROUNDS.pressed };
    const showLessBlock = singleLineBlock();
    showLessBox.append(showLessBlock);
    this.onClick(showLessBox, () => {
      const top = this.getBoundingClientRect().y;
      const rect = showLessBox.getBoundingClientRect();
      return { kind: 'showLess', removedLines: Math.max(0, rect.y - top + rect.height - 2) };
    });
    return { gapBox, showLessBox, showLessBlock };
  }

  private createMemberSlot(item: LogicalTranscriptItem): MemberElementSlot {
    const slotBox = new Box();
    const rowBox = new Box();
    Object.assign(rowBox.style, { flexDirection: 'row', userSelect: 'none' });
    rowBox.style['&:hover'] = { backgroundColor: POINTER_BACKGROUNDS.hovered };
    rowBox.style['&:active'] = { backgroundColor: POINTER_BACKGROUNDS.pressed };

    const guideBox = new Box();
    Object.assign(guideBox.style, { width: 2, flexShrink: 0 });
    const guideBlock = nowrapBlock();
    const guideTeeBlock = nowrapBlock();
    Object.assign(guideTeeBlock.style, { position: 'absolute', left: -1, top: 0, width: 2 });
    guideTeeBlock.hidden = true;
    guideBox.append(guideBlock);

    const verbBlock = nowrapBlock();
    verbBlock.style.flexShrink = 0;
    const subjectBlock = singleLineBlock();
    subjectBlock.style.flexShrink = 1;
    const suffixBlock = nowrapBlock();
    suffixBlock.style.flexShrink = 0;

    rowBox.append(guideBox, verbBlock, subjectBlock, suffixBlock);

    const detailWrapper = new Box();
    const slot: MemberElementSlot = {
      box: slotBox,
      rowBox,
      guideBox,
      guideBlock,
      guideTeeBlock,
      verbBlock,
      subjectBlock,
      suffixBlock,
      detailWrapper,
      item,
      form: 'line',
      branch: 'middle',
      showsMemberDetail: false,
    };
    this.onClick(slotBox, () =>
      bodyOf(this.model, deriveGroupView(this.model, monotonicNow())).kind === 'rows'
        ? { kind: 'toggleRow', item: slot.item }
        : { kind: 'toggleGroup' });
    return slot;
  }

  private evaluateViewAt(
    width: number,
    now: Instant,
    commitThinking: boolean,
    advanceSweep = false,
  ): { readonly prepared: PreparedGroupView; readonly thinking: ShownThinking | undefined } {
    this.lastWidth = Math.max(1, width);
    const { view, thinking } = this.paceTail(deriveGroupView(this.model, now), now);
    if (commitThinking) {
      this.shownThinking = thinking;
    }
    if (advanceSweep) {
      this.sweep.advance(now, TITLE_INDENT.length + visibleWidth(titleText(view.title)), view.working);
    }
    return {
      prepared: { now, view, key: this.frameKey(view, width, now) },
      thinking,
    };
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
        ? this.model.members
            .map(
              (item) =>
                `${String(item.projectionVersion)}:${String(isExpandedComponent(item.display))}:${statusKey(rowStatusOf(item, timeline, now), now)}`,
            )
            .join('\n')
        : 'collapsed',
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
    const guide = (text: string): string => fgHex(this.guideColor())(text);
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

  private guideStyleColor(): Color {
    const hex = this.guideColor();
    if (this.guideStyleCache?.hex !== hex) {
      this.guideStyleCache = { hex, color: parseColor(hex) };
    }
    return this.guideStyleCache.color;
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
    this.scheduleFrames(deriveGroupView(this.model, now), now);
  }

  private scheduleFrames(view: GroupView, now: Instant, continuing = false): void {
    if (this.disposed || (!view.live && this.sweep.intensity === 0)) {
      this.stopFrames();
      return;
    }
    if (this.frameRequest !== undefined) return;
    if (!continuing) {
      this.sweep.start(now, view.working);
    }
    this.frameRequest = this.interaction.requestAnimationFrame(this.onFrame);
  }

  private readonly onFrame = (time: number): void => {
    this.frameRequest = undefined;
    if (this.disposed) return;
    const domConnected = this.shownAsElement();
    const lastKey = domConnected ? this.lastElementKey : this.frame?.key;
    const checkWidth = domConnected ? this.lastWidth : (lastKey?.width ?? this.lastWidth);
    const { prepared, thinking } = this.evaluateViewAt(checkWidth, instant(time), false, true);
    if (domConnected) {
      if (lastKey === undefined || !sameFrameKey(lastKey, prepared.key)) {
        this.shownThinking = thinking;
        this.applyElementView(prepared);
        this.interaction.requestRender();
      }
    } else if (lastKey === undefined || !sameFrameKey(lastKey, prepared.key)) {
      this.interaction.requestRender();
    }
    this.scheduleFrames(prepared.view, prepared.now, true);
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
> & Partial<Pick<TranscriptGroupInteraction, 'plainClick'>>;

interface RowFrame {
  readonly item: LogicalTranscriptItem;
  readonly width: number;
  readonly palette: ColorPalette;
  readonly status: string;
  readonly open: boolean;
  readonly detail: readonly string[] | undefined;
  readonly lines: string[];
}

export class TranscriptRowComponent extends Box implements DomComponent {
  private frame: RowFrame | undefined;
  private lastElementStatus: string | undefined;
  private lastWidth = 80;
  private frameRequest: number | undefined;
  private disposed = false;
  private readonly sizes = new ResizeObserver(([entry]) => {
    if (entry !== undefined) this.followWidth(entry.contentRect.width);
  });

  private rowBox: Box | undefined;
  private markerBlock: TextBlock | undefined;
  private verbBlock: TextBlock | undefined;
  private textBlock: TextBlock | undefined;
  private statusBlock: TextBlock | undefined;

  constructor(
    private item: LogicalTranscriptItem,
    private timeline: TimelineReader,
    private readonly interaction: TranscriptRowInteraction,
  ) {
    super();
    this.syncFrames();
  }

  setItem(item: LogicalTranscriptItem, timeline: TimelineReader): void {
    this.item = item;
    this.timeline = timeline;
    if (hasDetailLayoutWidth(item.display)) {
      item.display.setDetailLayoutWidth(this.lastWidth);
    }
    this.syncFrames();
    this.syncElement();
  }

  invalidate(): void {
    this.frame = undefined;
    this.lastElementStatus = undefined;
    this.item.display.invalidate();
    this.syncElement();
  }

  dispose(): void {
    this.disposed = true;
    this.sizes.disconnect();
    this.stopFrames();
  }

  override connectedCallback(): void {
    if (this.rowBox !== undefined) this.sizes.observe(this);
    this.syncFrames();
  }

  override disconnectedCallback(): void {
    this.sizes.disconnect();
    this.stopFrames();
  }

  [DOM_ELEMENT](): Box {
    this.ensureElementShell();
    this.syncElement();
    return this;
  }

  syncElement(now: Instant = monotonicNow()): void {
    const rowBox = this.rowBox;
    if (rowBox === undefined) return;
    const status = rowStatusOf(this.item, this.timeline, now);
    this.lastElementStatus = statusKey(status, now);

    const { display } = this.item;
    const open = isExpandedComponent(display);
    const shown = open || this.item.detailWhile?.includes(status.kind) === true;

    const marker = rowMarker(this.item);
    const markerBlock = this.markerBlock!;
    markerBlock.style.width = visibleWidth(marker);
    markerBlock.replaceChildren(...spansFromAnsi(marker));

    const textBlock = this.textBlock!;
    const { rowVerb, subject } = this.item.label;
    const verbSpan = styledSpan(rowVerb, {
      bold: true,
      color: themeColor(status.kind === 'failed' ? 'error' : 'textDim'),
    });
    const columns = this.lastWidth - visibleWidth(marker);
    const beside =
      open && subject !== undefined && columns - visibleWidth(rowVerb) - 1 >= MIN_WRAPPED_SUBJECT_WIDTH;
    const verbBlock = this.verbBlock!;
    verbBlock.hidden = !beside;
    verbBlock.replaceChildren(...(beside ? [verbSpan, ' '] : []));
    Object.assign(
      textBlock.style,
      open
        ? { flexGrow: 1, flexBasis: 0, textWrap: 'wrap', textOverflow: undefined, lineClamp: undefined }
        : { flexGrow: 0, flexBasis: undefined, textWrap: 'nowrap', textOverflow: 'ellipsis', lineClamp: 1 },
    );
    textBlock.replaceChildren(
      ...(beside ? [] : [verbSpan, ...(subject === undefined ? [] : [' '])]),
      ...(subject === undefined ? [] : subjectNodes(this.item, subject)),
      ...(open ? statusSuffixNodes(status, now) : []),
    );
    const statusBlock = this.statusBlock!;
    statusBlock.replaceChildren(...(open ? [] : statusSuffixNodes(status, now)));
    statusBlock.hidden = statusBlock.textContent.length === 0;

    const children: Element[] = [rowBox];
    if (shown && hasRowDetailElement(display)) {
      if (hasDetailLayoutWidth(display)) {
        display.setDetailLayoutWidth(this.lastWidth);
      }
      children.push(display.rowDetailElement());
    }
    setBoxChildren(this, children);
    this.applyRowLook(now);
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
    if (
      event.type !== 'click' ||
      event.button !== 'left' ||
      event.y < 1 ||
      this.shownAsElement()
    ) {
      return undefined;
    }
    if (!this.canToggleAt(monotonicNow())) return undefined;
    return this.interaction.toggleRow(this.item) ? { handled: true } : undefined;
  }

  private canToggleAt(now: Instant): boolean {
    if (!isExpandable(this.item.display)) return false;
    const status = rowStatusOf(this.item, this.timeline, now);
    return !(status.kind === 'running' && this.item.detailWhile?.includes(status.kind) === true);
  }

  private ensureElementShell(): void {
    if (this.rowBox !== undefined) return;
    this.style.paddingTop = 1;
    if (this.isConnected) this.sizes.observe(this);

    const rowBox = new Box();
    Object.assign(rowBox.style, { flexDirection: 'row', userSelect: 'none' });
    const markerBlock = nowrapBlock();
    markerBlock.style.flexShrink = 0;
    const verbBlock = nowrapBlock();
    verbBlock.style.flexShrink = 0;
    const textBlock = singleLineBlock();
    textBlock.style.flexShrink = 1;
    const statusBlock = nowrapBlock();
    statusBlock.style.flexShrink = 0;
    rowBox.append(markerBlock, verbBlock, textBlock, statusBlock);

    this.addEventListener('click', (event) => {
      if (event.defaultPrevented) return;
      if (this.interaction.plainClick !== undefined && !this.interaction.plainClick(event)) return;
      if (!this.canToggleAt(monotonicNow())) return;
      if (this.interaction.toggleRow(this.item)) {
        this.syncElement();
        event.preventDefault();
      }
    });

    this.rowBox = rowBox;
    this.markerBlock = markerBlock;
    this.verbBlock = verbBlock;
    this.textBlock = textBlock;
    this.statusBlock = statusBlock;
  }

  private shownAsElement(): boolean {
    return this.rowBox !== undefined && this.isConnected;
  }

  private followWidth(width: number): void {
    const next = Math.max(1, width);
    if (next === this.lastWidth) return;
    this.lastWidth = next;
    if (hasDetailLayoutWidth(this.item.display)) {
      this.item.display.setDetailLayoutWidth(next);
    }
    if (isExpandedComponent(this.item.display)) this.syncElement();
  }

  private applyRowLook(now: Instant): void {
    if (this.rowBox === undefined) return;
    if (this.canToggleAt(now)) {
      this.rowBox.style['&:hover'] = { backgroundColor: POINTER_BACKGROUNDS.hovered };
      this.rowBox.style['&:active'] = { backgroundColor: POINTER_BACKGROUNDS.pressed };
    } else {
      this.rowBox.style['&:hover'] = undefined;
      this.rowBox.style['&:active'] = undefined;
    }
  }

  private live(now: Instant): boolean {
    const facts = this.item.callId === undefined ? undefined : this.timeline.call(this.item.callId);
    return !this.disposed && !settledAt(facts, now);
  }

  private syncFrames(): void {
    this.scheduleFrames(monotonicNow());
  }

  private scheduleFrames(now: Instant): void {
    if (!this.live(now)) {
      this.stopFrames();
      return;
    }
    this.frameRequest ??= this.interaction.requestAnimationFrame(this.onFrame);
  }

  private readonly onFrame = (time: number): void => {
    this.frameRequest = undefined;
    if (this.disposed) return;
    const now = instant(time);
    const nextStatus = statusKey(rowStatusOf(this.item, this.timeline, now), now);
    const domConnected = this.shownAsElement();
    const previousStatus = domConnected ? this.lastElementStatus : this.frame?.status;
    if (previousStatus !== undefined && previousStatus !== nextStatus) {
      if (domConnected) this.syncElement(now);
      this.interaction.requestRender();
    }
    this.scheduleFrames(now);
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

function failedCount(n: number): string {
  return t({ en: ` · ${String(n)} failed`, zh: ` · ${String(n)} 个失败` });
}

function interruptedCount(n: number): string {
  return t({ en: ` · ${String(n)} interrupted`, zh: ` · ${String(n)} 个已中断` });
}

function titleSuffix(view: GroupView, now: Instant): string {
  const { title } = view;
  if (title.kind === 'item') return statusSuffix(title.status, now);
  const failed = title.failed > 0 ? currentTheme.fg('error', failedCount(title.failed)) : '';
  const interrupted = title.interrupted > 0
    ? currentTheme.fg('textDim', interruptedCount(title.interrupted))
    : '';
  return `${diffText(title.added, title.removed)}${failed}${interrupted}`;
}

function titleSuffixNodes(view: GroupView, now: Instant): (Span | string)[] {
  const { title } = view;
  if (title.kind === 'item') return statusSuffixNodes(title.status, now);
  const nodes: (Span | string)[] = [...diffNodes(title.added, title.removed)];
  if (title.failed > 0) {
    nodes.push(styledSpan(failedCount(title.failed), { color: themeColor('error') }));
  }
  if (title.interrupted > 0) {
    nodes.push(styledSpan(interruptedCount(title.interrupted), { color: themeColor('textDim') }));
  }
  return nodes;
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
    case 'failed':
      return currentTheme.dim(t({ en: ' · failed', zh: ' · 失败' }));
    case 'interrupted':
      return currentTheme.dim(t({ en: ' · interrupted', zh: ' · 已中断' }));
    case 'done': {
      const stat = status.stat;
      if (stat === undefined) return '';
      if (stat.kind === 'note') return currentTheme.dim(` · ${stat.text}`);
      return `${currentTheme.dim(' ·')}${diffText(stat.added, stat.removed)}`;
    }
  }
}

function statusSuffixNodes(status: RowStatus, now: Instant): (Span | string)[] {
  switch (status.kind) {
    case 'running': {
      const elapsed = status.since === undefined ? '' : elapsedText(status.since, now);
      return elapsed.length === 0 ? [] : [styledSpan(elapsed, { dim: true })];
    }
    case 'failed':
      return [styledSpan(t({ en: ' · failed', zh: ' · 失败' }), { dim: true })];
    case 'interrupted':
      return [styledSpan(t({ en: ' · interrupted', zh: ' · 已中断' }), { dim: true })];
    case 'done': {
      const stat = status.stat;
      if (stat === undefined) return [];
      if (stat.kind === 'note') return [styledSpan(` · ${stat.text}`, { dim: true })];
      return [styledSpan(' ·', { dim: true }), ...diffNodes(stat.added, stat.removed)];
    }
  }
}

function diffText(added: number, removed: number): string {
  const parts: string[] = [];
  if (added > 0) parts.push(currentTheme.fg('diffAdded', `+${String(added)}`));
  if (removed > 0) parts.push(currentTheme.fg('diffRemoved', `-${String(removed)}`));
  return parts.length === 0 ? '' : ` ${parts.join(' ')}`;
}

function diffNodes(added: number, removed: number): (Span | string)[] {
  const nodes: (Span | string)[] = [];
  if (added > 0) nodes.push(' ', styledSpan(`+${String(added)}`, { color: themeColor('diffAdded') }));
  if (removed > 0) nodes.push(' ', styledSpan(`-${String(removed)}`, { color: themeColor('diffRemoved') }));
  return nodes;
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

function applyBranchGuideStyle(
  wrapper: Box,
  branch: Branch,
  borderColor: Box['style']['borderLeftColor'],
  pads: { readonly middlePad: number; readonly indentPad: number; readonly barePad: number },
): void {
  if (branch === 'middle') {
    wrapper.style.borderLeftStyle = 'solid';
    wrapper.style.borderLeftColor = borderColor;
    wrapper.style.paddingLeft = pads.middlePad;
    return;
  }
  wrapper.style.borderLeftStyle = undefined;
  wrapper.style.borderLeftColor = undefined;
  wrapper.style.paddingLeft = branch === 'bare' ? pads.barePad : pads.indentPad;
}
