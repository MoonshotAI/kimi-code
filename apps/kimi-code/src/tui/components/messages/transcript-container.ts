import {
  Spacer,
  TuiDomScreen,
  type Component,
  type TUI,
  type TuiMouseDispatchResult,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  type ViewportTUI,
} from '@moonshot-ai/pi-tui';
import {
  AnsiComponentElement,
  Box,
  DOM_ELEMENT,
  VirtualList,
  type DomComponent,
  type Element,
  type TuiPointerEvent,
} from '@moonshot-ai/pi-tui/dom';

import {
  GutterContainer,
  type GutterLayout,
  type GutterRows,
} from '#/tui/components/chrome/gutter-container';
import { CompactionComponent } from '#/tui/components/dialogs/compaction';
import {
  DEFAULT_TRANSCRIPT_CONFIG,
  transcriptGroupingActive,
  type TranscriptPresentationOptions,
} from '#/tui/config';
import { AgentGroupComponent } from '#/tui/components/messages/agent-group';
import { AgentSwarmProgressComponent } from '#/tui/components/messages/agent-swarm-progress';
import { AssistantMessageComponent } from '#/tui/components/messages/assistant-message';
import { GoalMarkerComponent } from '#/tui/components/messages/goal-markers';
import { PlanBoxComponent } from '#/tui/components/messages/plan-box';
import { ReadGroupComponent } from '#/tui/components/messages/read-group';
import { SwarmModeMarkerComponent } from '#/tui/components/messages/swarm-markers';
import {
  TranscriptGroupComponent,
  TranscriptRowComponent,
  type TranscriptGroupInteraction,
} from '#/tui/components/messages/transcript-group';
import { SkillActivationComponent } from '#/tui/components/messages/skill-activation';
import { ThinkingComponent } from '#/tui/components/messages/thinking';
import { ToolCallComponent } from '#/tui/components/messages/tool-call';
import { UsagePanelComponent } from '#/tui/components/messages/usage-panel';
import {
  ReplayTurnBoundaryComponent,
  UserMessageComponent,
} from '#/tui/components/messages/user-message';
import {
  countedByExpandHint,
  hasHiddenContent,
  hasLayoutWidth,
  isExpandable,
  isExpandedComponent,
} from '#/tui/utils/component-capabilities';
import { itemText } from '#/tui/utils/group-view';
import {
  foregroundBashHintAt,
  TranscriptItemInspector,
  transcriptProjectionVersion,
  type LogicalTranscriptItem,
  type TranscriptItem,
} from '#/tui/utils/transcript-items';
import {
  foldRule,
  projectTranscript,
  type GroupProjection,
  type TranscriptProjection,
} from '#/tui/utils/transcript-projection';
import { PlainClicks } from '#/tui/utils/plain-click';
import { isTurnBoundaryComponent } from '#/tui/utils/transcript-turns';
import {
  expandCutoffIndex,
  TRANSCRIPT_EXPAND_TURNS,
} from '#/tui/utils/transcript-window';
import { TurnTimeline, type TimelineReader } from '#/tui/utils/turn-timeline';

export interface TranscriptGroupingHost {
  withScrollAnchor(toggle: () => void): void;
  withBottomAnchor(toggle: () => void, removedLines: number): void;
  viewportRows(): number | undefined;
  track(event: string, properties: Record<string, string | number | boolean>): void;
  foldingChanged(): void;
}

export type TranscriptUi = Pick<TUI, 'requestRender' | 'requestAnimationFrame' | 'cancelAnimationFrame'> &
  Partial<Pick<ViewportTUI, 'hasActiveSelection'>>;

const LEAD_KEY = '__transcript_top_pad__';
const LEAD_ITEM = { kind: 'lead' } as const;
const SCROLLBAR_HIDE_DELAY_MS = 1000;

export type TranscriptVirtualItem = Component | typeof LEAD_ITEM;

function isLeadItem(item: TranscriptVirtualItem): item is typeof LEAD_ITEM {
  return item === LEAD_ITEM;
}

interface ProjectionCache {
  readonly sourceVersion: number;
  readonly options: TranscriptPresentationOptions;
  readonly versionedIndices: Int32Array;
  readonly versionedValues: Int32Array;
  readonly pendingGroups: readonly GroupProjection[];
  readonly projections: readonly TranscriptProjection[];
  readonly viewChildren: readonly Component[];
  readonly viewSourceIndices: readonly number[];
  readonly virtualItems: readonly TranscriptVirtualItem[];
  readonly ungroupedThinking: readonly ThinkingComponent[];
}

export class TranscriptContainer implements DomComponent, TranscriptGroupInteraction {
  private readonly sourceChildren: Component[] = [];
  private readonly gutter: GutterContainer;
  private readonly inspector = new TranscriptItemInspector();
  private groups = new Map<Component, TranscriptGroupComponent>();
  private rows = new Map<Component, TranscriptRowComponent>();
  private expandedGroups = new WeakMap<Component, boolean>();
  private openedMembers = new WeakSet<Component>();
  private options: TranscriptPresentationOptions = {
    ...DEFAULT_TRANSCRIPT_CONFIG,
    fullscreen: false,
  };
  private sourceVersion = 0;
  private projectionCache: ProjectionCache | undefined;
  private gutterSyncedCache: ProjectionCache | undefined;
  private globalExpanded = false;
  private layoutWidth = 80;
  private syncedAfterLayoutWidth = -1;
  private timeline: TimelineReader = new TurnTimeline();
  private host: TranscriptGroupingHost | undefined;
  private readonly clicks = new PlainClicks(() => this.ui.hasActiveSelection?.() === true);
  private virtualList: VirtualList<TranscriptVirtualItem> | undefined;
  private readonly leadBox = new Box();
  private topPadding: 0 | 1 = 0;
  private nextItemId = 1;
  private readonly itemIds = new WeakMap<Component, number>();
  private readonly spacerBoxes = new WeakMap<Spacer, Box>();
  private readonly wrappers = new WeakMap<Component, AnsiComponentElement>();
  private scrollbarVisible = false;
  private scrollbarHovered = false;
  private wasFollowingOnScroll = true;
  private scrollbarHideTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly leftPad: number,
    private readonly rightPad: number,
    private readonly ui: TranscriptUi,
  ) {
    this.leadBox.style.userSelect = 'none';
    this.leadBox.style.height = 1;
    this.leadBox.hidden = true;
    this.gutter = new GutterContainer(leftPad, rightPad);
    this.gutter.setUnhandledClick((index, event) =>
      event === undefined || this.plainClick(event) ? this.toggleViewIndex(index) : undefined);
  }

  get domScreen(): TuiDomScreen | undefined {
    return this.ui instanceof TuiDomScreen ? this.ui : undefined;
  }

  get activeVirtualList(): VirtualList<TranscriptVirtualItem> | undefined {
    return this.virtualList;
  }

  setTopPadding(padding: 0 | 1): void {
    const hidden = padding === 0;
    if (padding === this.topPadding && this.leadBox.hidden === hidden) return;
    this.topPadding = padding;
    this.leadBox.hidden = hidden;
    if (!hidden) this.leadBox.style.height = padding;
    this.virtualList?.invalidateItem(LEAD_KEY);
  }

  get children(): readonly Component[] {
    return this.sourceChildren;
  }

  get toolOutputExpanded(): boolean {
    return this.globalExpanded;
  }

  setHost(host: TranscriptGroupingHost): void {
    this.host = host;
  }

  setPresentationOptions(options: TranscriptPresentationOptions): void {
    if (samePresentation(this.options, options)) return;
    this.options = options;
    if (this.globalExpanded) {
      this.applyGlobalExpansion();
      this.projectionCache = undefined;
    }
    this.ui.requestRender();
    this.host?.foldingChanged();
  }

  setTimeline(timeline: TimelineReader): void {
    this.timeline = timeline;
    this.projectionCache = undefined;
    this.ui.requestRender();
  }

  addChild(child: Component): void {
    this.sourceChildren.push(child);
    this.initializeChild(child, this.sourceChildren.length - 1);
    this.sourceVersion += 1;
  }

  insertChild(index: number, child: Component): void {
    this.sourceChildren.splice(index, 0, child);
    this.initializeChild(child, index);
    this.sourceVersion += 1;
  }

  replaceChild(previous: Component, replacement: Component): void {
    const index = this.sourceChildren.indexOf(previous);
    if (index < 0) return;
    this.sourceChildren[index] = replacement;
    this.initializeChild(replacement, index);
    this.sourceVersion += 1;
  }

  moveChildToEnd(child: Component): void {
    const index = this.sourceChildren.indexOf(child);
    if (index < 0) return;
    this.sourceChildren.splice(index, 1);
    this.sourceChildren.push(child);
    this.sourceVersion += 1;
  }

  removeChild(child: Component): void {
    const index = this.sourceChildren.indexOf(child);
    if (index < 0) return;
    this.sourceChildren.splice(index, 1);
    this.sourceVersion += 1;
  }

  replaceChildren(children: readonly Component[]): void {
    this.sourceChildren.splice(0, this.sourceChildren.length, ...children);
    this.sourceVersion += 1;
  }

  dispose(): void {
    this.clearScrollbarTimer();
    for (const group of this.groups.values()) group.dispose();
    for (const row of this.rows.values()) row.dispose();
  }

  clearScrollbarTimer(): void {
    if (this.scrollbarHideTimer !== undefined) {
      clearTimeout(this.scrollbarHideTimer);
      this.scrollbarHideTimer = undefined;
    }
    this.scrollbarHovered = false;
    this.setScrollbarVisible(false);
  }

  clear(): void {
    this.dispose();
    this.groups.clear();
    this.rows.clear();
    this.expandedGroups = new WeakMap();
    this.openedMembers = new WeakSet();
    this.sourceChildren.splice(0);
    this.projectionCache = undefined;
    this.gutterSyncedCache = undefined;
    this.sourceVersion += 1;
    this.gutter.clear();
    if (this.virtualList !== undefined) {
      this.virtualList.items = [LEAD_ITEM];
      this.virtualList.invalidateAll();
    }
  }

  invalidate(): void {
    this.gutter.invalidate();
    for (const child of this.sourceChildren) child.invalidate();
    this.virtualList?.invalidateAll();
  }

  render(width: number): string[] {
    this.syncGutter(this.ensureProjection());
    return this.gutter.render(width);
  }

  [DOM_ELEMENT](): VirtualList<TranscriptVirtualItem> {
    let list = this.virtualList;
    if (list === undefined) {
      list = new VirtualList<TranscriptVirtualItem>();
      Object.assign(list.style, {
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 0,
        minHeight: 0,
        userSelect: 'contain',
        scrollbarWidth: 'none',
        paddingLeft: this.leftPad,
        paddingRight: this.rightPad,
      });
      list.stickToBottom = true;
      list.itemKey = (item) => (isLeadItem(item) ? LEAD_KEY : this.keyOfComponent(item));
      list.estimateHeight = (item, _index, width) => this.estimateItemHeight(item, width);
      list.renderItem = (item) => this.renderVirtualItem(item);
      this.clicks.watch(list);
      list.addEventListener('click', (event) => {
        this.handleVirtualListClick(event);
      });
      list.addEventListener('scroll', () => {
        this.handleVirtualListScroll();
      });
      list.addEventListener('pointermove', (event) => {
        this.handleVirtualListPointerHover(event);
      });
      list.addEventListener('pointerdown', (event) => {
        this.handleVirtualListPointerHover(event);
      });
      list.addEventListener('pointerleave', () => {
        if (!this.scrollbarHovered) return;
        this.scrollbarHovered = false;
        if (this.scrollbarVisible) this.scheduleScrollbarHide();
      });
      this.virtualList = list;
    }
    const cache = this.ensureProjection();
    list.items = cache.virtualItems;
    return list;
  }

  syncAfterLayout(): void {
    const list = this.virtualList;
    if (list !== undefined && list.isConnected) {
      const width = this.currentInnerWidth();
      if (width === this.syncedAfterLayoutWidth) return;
      this.syncedAfterLayoutWidth = width;
      this.layoutWidth = width;
      const cache = this.ensureProjection();
      for (const thinking of cache.ungroupedThinking) {
        thinking.setLayoutWidth(width);
      }
      return;
    }
    const laidOut = this.getRenderedLayout();
    const width = Math.max(1, laidOut?.contentWidth ?? this.layoutWidth);
    if (width !== this.layoutWidth) {
      this.layoutWidth = width;
      for (const thinking of this.ensureProjection().ungroupedThinking) {
        thinking.setLayoutWidth(width);
      }
    }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
    this.syncGutter(this.ensureProjection());
    return this.gutter.handleMouse(event);
  }

  getRenderedLayout(): GutterLayout | undefined {
    this.syncGutter(this.ensureProjection());
    return this.gutter.getRenderedLayout();
  }

  getElementLayout(): GutterRows | undefined {
    const list = this.virtualList;
    if (list === undefined || !list.isConnected) return undefined;
    const cache = this.ensureProjection();
    list.items = cache.virtualItems;
    const innerWidth = this.currentInnerWidth();
    return {
      contentWidth: innerWidth,
      children: cache.viewChildren,
      rowsOf: (index) => {
        const leadOffset = list.getItemOffset(1);
        return {
          top: list.getItemOffset(index + 1) - leadOffset,
          height: list.getItemHeight(index + 1),
        };
      },
    };
  }

  jumpToPrompt(direction: -1 | 1): boolean {
    const list = this.virtualList;
    if (list === undefined || !list.isConnected) return false;
    if (list.scrollHeight <= list.clientHeight) return false;
    const cache = this.ensureProjection();
    list.items = cache.virtualItems;
    const total = cache.virtualItems.length;
    if (total <= 1) return false;
    const currentTop = list.scrollTop;
    const isTarget = (projIdx: number, vIdx: number): boolean => {
      const child = cache.viewChildren[projIdx];
      if (child instanceof UserMessageComponent) return list.getItemHeight(vIdx) > 0;
      if (child instanceof AssistantMessageComponent) return child.hasVisibleContent;
      return false;
    };
    if (direction < 0) {
      const start = Math.min(total - 1, Math.max(1, list.indexAtOffset(currentTop)));
      for (let vIdx = start; vIdx >= 1; vIdx--) {
        if (list.getItemOffset(vIdx) >= currentTop) continue;
        if (!isTarget(vIdx - 1, vIdx)) continue;
        list.scrollToIndex(vIdx, { block: 'start' });
        return true;
      }
      return false;
    }
    const start = Math.max(1, list.indexAtOffset(currentTop));
    for (let vIdx = start; vIdx < total; vIdx++) {
      if (list.getItemOffset(vIdx) <= currentTop) continue;
      if (!isTarget(vIdx - 1, vIdx)) continue;
      list.scrollToIndex(vIdx, { block: 'start' });
      return true;
    }
    return false;
  }

  toggleGroup(anchor: Component, fromBottom?: { readonly removedLines: number }): void {
    const group = this.ensureProjection().projections.find(
      (projection) => projection.kind === 'group' && projection.anchor === anchor,
    );
    const groupComponent = this.groups.get(anchor);
    const expanded = !(this.expandedGroups.get(anchor) ?? false);
    const only = group?.kind === 'group' && group.members.length === 1 ? group.members[0].display : undefined;
    const toggle = (): void => {
      this.expandedGroups.set(anchor, expanded);
      if (isExpandable(only)) only.setExpanded(expanded);
      if (groupComponent !== undefined) {
        this.virtualList?.invalidateItem(this.keyOfComponent(groupComponent));
      }
    };
    if (fromBottom !== undefined && this.host !== undefined) {
      this.host.withBottomAnchor(toggle, fromBottom.removedLines);
    } else {
      this.withScrollAnchor(toggle);
    }
    this.projectionCache = undefined;
    this.host?.track('transcript_group_toggle', { expanded });
    this.ui.requestRender();
  }

  toggleRow(item: LogicalTranscriptItem): boolean {
    const display = item.display;
    if (!isExpandable(display)) return false;
    this.withScrollAnchor(() => {
      display.setExpanded(!isExpandedComponent(display));
      const row = this.rows.get(item.source);
      if (row !== undefined) {
        this.virtualList?.invalidateItem(this.keyOfComponent(row));
      }
      const cache = this.projectionCache;
      if (cache !== undefined) {
        for (const projection of cache.projections) {
          if (
            projection.kind === 'group' &&
            projection.members.some((member) => member.source === item.source)
          ) {
            const group = this.groups.get(projection.anchor);
            if (group !== undefined) {
              this.virtualList?.invalidateItem(this.keyOfComponent(group));
            }
            break;
          }
        }
      }
    });
    this.ui.requestRender();
    return true;
  }

  viewportRows(): number | undefined {
    const rows = this.host?.viewportRows();
    return rows !== undefined && rows > 0 ? rows : undefined;
  }

  plainClick(event: TuiPointerEvent): boolean {
    return this.clicks.accepts(event);
  }

  toggleToolOutputExpansion(): boolean {
    this.globalExpanded = !this.globalExpanded;
    this.applyGlobalExpansion();
    this.projectionCache = undefined;
    this.virtualList?.invalidateAll();
    if (transcriptGroupingActive(this.options)) {
      this.host?.track('transcript_expand_all', { expanded: this.globalExpanded });
    }
    this.ui.requestRender();
    this.host?.foldingChanged();
    return this.globalExpanded;
  }

  foldedBashHintAt(): number | undefined {
    if (!transcriptGroupingActive(this.options)) return undefined;
    const hidden = new Set<Component>();
    for (const projection of this.project()) {
      if (projection.kind === 'group') {
        for (const item of projectionItems(projection)) hidden.add(item.display);
      } else if (projection.kind === 'row') {
        hidden.add(projection.item.display);
      }
    }
    return foregroundBashHintAt(this.sourceChildren, (call) => hidden.has(call));
  }

  toolOutputExpandHint(): 'expand' | 'collapse' | null {
    const cache = this.ensureProjection();
    if (this.globalExpanded) {
      return this.hasExpandedContentAnywhere(cache.projections) ? 'collapse' : null;
    }
    const cutoff = this.firstExpandableSourceIndex();
    for (const projection of cache.projections) {
      if (projection.kind === 'group' && projection.sourceIndex >= cutoff) return 'expand';
      for (const item of projectionItems(projection)) {
        if (item.sourceIndex >= cutoff && countedByExpandHint(item.display)) return 'expand';
      }
    }
    return null;
  }

  requestRender(): void {
    this.ui.requestRender();
  }

  requestAnimationFrame(callback: (time: number) => void): number {
    return this.ui.requestAnimationFrame(callback);
  }

  cancelAnimationFrame(handle: number): void {
    this.ui.cancelAnimationFrame(handle);
  }

  private syncGutter(cache: ProjectionCache): void {
    if (this.gutterSyncedCache === cache) return;
    this.gutterSyncedCache = cache;
    this.gutter.clear();
    for (const child of cache.viewChildren) this.gutter.addChild(child);
  }

  private currentInnerWidth(): number {
    const list = this.virtualList;
    if (list !== undefined) {
      const clientWidth = list.clientWidth;
      if (clientWidth > 0) {
        const padRight = list.style.paddingRight ?? this.rightPad;
        return Math.max(1, clientWidth - this.leftPad - padRight);
      }
    }
    const screen = this.domScreen;
    if (screen !== undefined && screen.terminal.columns > 0) {
      return Math.max(1, screen.terminal.columns - this.leftPad - this.rightPad);
    }
    return this.layoutWidth;
  }

  private setScrollbarVisible(visible: boolean): void {
    const list = this.virtualList;
    if (list === undefined || this.scrollbarVisible === visible) return;
    this.scrollbarVisible = visible;
    list.style.scrollbarWidth = visible ? 'auto' : 'none';
    list.style.paddingRight = visible ? Math.max(0, this.rightPad - 1) : this.rightPad;
  }

  private scheduleScrollbarHide(): void {
    if (this.scrollbarHideTimer !== undefined) {
      clearTimeout(this.scrollbarHideTimer);
      this.scrollbarHideTimer = undefined;
    }
    if (this.scrollbarHovered) return;
    this.scrollbarHideTimer = setTimeout(() => {
      this.scrollbarHideTimer = undefined;
      if (!this.scrollbarHovered) {
        this.setScrollbarVisible(false);
      }
    }, SCROLLBAR_HIDE_DELAY_MS);
    this.scrollbarHideTimer.unref?.();
  }

  private markScrollbarActivity(): void {
    const list = this.virtualList;
    if (list === undefined || list.scrollHeight <= list.clientHeight) {
      this.clearScrollbarTimer();
      return;
    }
    this.setScrollbarVisible(true);
    this.scheduleScrollbarHide();
  }

  private handleVirtualListScroll(): void {
    const list = this.virtualList;
    if (list === undefined) return;
    if (list.scrollHeight <= list.clientHeight) {
      this.wasFollowingOnScroll = true;
      this.clearScrollbarTimer();
      return;
    }
    const screen = this.domScreen;
    const following = screen !== undefined ? screen.isFollowingOutput : list.isAtBottom;
    const userActivity = !following || !this.wasFollowingOnScroll;
    this.wasFollowingOnScroll = following;
    if (userActivity) {
      this.markScrollbarActivity();
    }
  }

  private handleVirtualListPointerHover(event: TuiPointerEvent): void {
    const list = this.virtualList;
    if (list === undefined || list.scrollHeight <= list.clientHeight) return;
    const rect = list.getBoundingClientRect();
    const onBar = rect.width > 0 && event.x >= rect.x + rect.width - 1;
    if (onBar === this.scrollbarHovered) return;
    this.scrollbarHovered = onBar;
    if (onBar) {
      if (this.scrollbarHideTimer !== undefined) {
        clearTimeout(this.scrollbarHideTimer);
        this.scrollbarHideTimer = undefined;
      }
      this.setScrollbarVisible(true);
    } else if (this.scrollbarVisible) {
      this.scheduleScrollbarHide();
    }
  }

  private keyOfComponent(component: Component): number {
    let id = this.itemIds.get(component);
    if (id === undefined) {
      id = this.nextItemId++;
      this.itemIds.set(component, id);
    }
    return id;
  }

  private estimateItemHeight(item: TranscriptVirtualItem, width: number): number {
    if (item === LEAD_ITEM) return this.topPadding;
    if (item instanceof ReplayTurnBoundaryComponent) return 0;
    if (item instanceof Spacer) return item.render(0).length;
    if (item instanceof TranscriptGroupComponent) return item.isExpanded ? 6 : 2;
    if (item instanceof TranscriptRowComponent) return 2;
    if (item instanceof SwarmModeMarkerComponent) return 2;
    if (item instanceof GoalMarkerComponent) return item.isExpanded() ? 4 : 2;
    if (item instanceof UserMessageComponent) return item.estimateRows(width);
    if (item instanceof AssistantMessageComponent) return item.estimateRows(width);
    if (item instanceof CompactionComponent) {
      return item.isExpanded() && item.hasHiddenContent() ? 5 : 2;
    }
    if (item instanceof PlanBoxComponent) return 6;
    if (item instanceof UsagePanelComponent) return 8;
    if (item instanceof AgentSwarmProgressComponent) return 6;
    return 2;
  }

  private renderVirtualItem(item: TranscriptVirtualItem): Element {
    if (isLeadItem(item)) return this.leadBox;
    if (item instanceof Spacer) {
      const lines = item.render(0).length;
      let box = this.spacerBoxes.get(item);
      if (box === undefined) {
        box = new Box();
        box.style.userSelect = 'none';
        this.spacerBoxes.set(item, box);
      }
      const hidden = lines <= 0;
      if (box.hidden !== hidden) box.hidden = hidden;
      if (!hidden && box.style.height !== lines) box.style.height = lines;
      return box;
    }
    const innerWidth = this.currentInnerWidth();
    this.layoutWidth = innerWidth;
    if (hasLayoutWidth(item)) {
      item.setLayoutWidth(innerWidth);
    }
    if (DOM_ELEMENT in item) {
      return (item as DomComponent)[DOM_ELEMENT]();
    }
    let wrapper = this.wrappers.get(item);
    if (wrapper === undefined) {
      wrapper = new AnsiComponentElement(item);
      this.wrappers.set(item, wrapper);
    }
    return wrapper;
  }

  private handleVirtualListClick(event: TuiPointerEvent): void {
    const list = this.virtualList;
    if (list === undefined) return;
    const cache = this.ensureProjection();
    const vRect = list.getBoundingClientRect();
    const innerWidth = this.currentInnerWidth();
    const localX = event.x - vRect.x - this.leftPad;
    const contentY = event.y - vRect.y + list.scrollTop;
    const totalHeight = list.getItemOffset(cache.virtualItems.length);
    if (contentY < 0 || contentY >= totalHeight) return;

    const vIdx = list.indexAtOffset(contentY);
    if (vIdx <= 0 || vIdx >= cache.virtualItems.length) return;
    const itemTop = list.getItemOffset(vIdx);
    const itemHeight = list.getItemHeight(vIdx);
    if (itemHeight <= 0 || contentY < itemTop || contentY >= itemTop + itemHeight) return;

    const projIndex = vIdx - 1;
    const child = cache.viewChildren[projIndex];
    if (child === undefined) return;

    if (event.defaultPrevented) {
      if (child instanceof GoalMarkerComponent || child instanceof CompactionComponent) {
        list.invalidateItem(this.keyOfComponent(child));
        this.host?.foldingChanged();
        this.ui.requestRender();
      }
      return;
    }

    if (this.wrappers.has(child) && (localX < 0 || localX >= innerWidth)) {
      const mouseResult = child.handleMouse?.({
        type: 'click',
        button: 'left',
        x: localX,
        y: contentY - itemTop,
        screenX: event.x,
        screenY: event.y,
        width: innerWidth,
        height: itemHeight,
        shift: event.shiftKey,
        alt: event.altKey,
        ctrl: event.ctrlKey,
        clickCount: event.detail,
      });
      if (
        mouseResult !== undefined &&
        ('target' in mouseResult ||
          mouseResult.handled === true ||
          mouseResult.capture === true ||
          mouseResult.focus === true)
      ) {
        event.preventDefault();
        this.ui.requestRender();
        return;
      }
    }

    if (!this.plainClick(event)) return;
    const result = this.toggleViewIndex(projIndex);
    if (result?.handled === true || result?.capture === true || result?.focus === true) {
      event.preventDefault();
    }
  }

  private ensureProjection(): ProjectionCache {
    const cached = this.projectionCache;
    const checkComponentVersions = transcriptGroupingActive(this.options);
    if (
      cached !== undefined &&
      cached.sourceVersion === this.sourceVersion &&
      samePresentation(cached.options, this.options) &&
      this.pendingGroupsUnchanged(cached.pendingGroups) &&
      (!checkComponentVersions || this.componentVersionsMatch(cached))
    ) {
      return cached;
    }

    const activeWidth = this.currentInnerWidth();
    this.layoutWidth = activeWidth;
    const projections = this.project();
    const cutoff = this.firstExpandableSourceIndex();
    const viewChildren: Component[] = [];
    const viewSourceIndices: number[] = [];
    const virtualItems: TranscriptVirtualItem[] = [LEAD_ITEM];
    const ungroupedThinking: ThinkingComponent[] = [];
    const pendingGroups: GroupProjection[] = [];
    const nextGroups = new Map<Component, TranscriptGroupComponent>();
    const nextRows = new Map<Component, TranscriptRowComponent>();
    for (const [index, projection] of projections.entries()) {
      if (projection.kind === 'row') {
        const { item } = projection;
        const row = this.rows.get(item.source) ?? new TranscriptRowComponent(item, this.timeline, this);
        row.setItem(item, this.timeline);
        row.setLayoutWidth(activeWidth);
        nextRows.set(item.source, row);
        viewChildren.push(row);
        virtualItems.push(row);
        viewSourceIndices.push(item.sourceIndex);
        continue;
      }
      if (projection.kind === 'single') {
        const { item } = projection;
        if (item.display instanceof ThinkingComponent) {
          item.display.setFinishedForm(
            this.isOpenedOutsideGroup(item) ? { kind: 'opened', title: itemText(item) } : { kind: 'standalone' },
          );
          ungroupedThinking.push(item.display);
        }
        if (hasLayoutWidth(item.display)) {
          item.display.setLayoutWidth(activeWidth);
        }
        viewChildren.push(item.display);
        virtualItems.push(item.display);
        viewSourceIndices.push(item.sourceIndex);
        continue;
      }
      if (projection.pending.length > 0) {
        pendingGroups.push(projection);
      }
      let expanded = this.expandedGroups.get(projection.anchor);
      if (expanded === undefined) {
        expanded = this.globalExpanded && projection.sourceIndex >= cutoff;
        this.expandedGroups.set(projection.anchor, expanded);
      }
      const model = {
        anchor: projection.anchor,
        sourceIndex: projection.sourceIndex,
        members: projection.members,
        pending: projection.pending,
        last: index === projections.length - 1,
        expanded,
        timeline: this.timeline,
      };
      const group = this.groups.get(projection.anchor) ?? new TranscriptGroupComponent(model, this);
      group.setLayoutWidth(activeWidth);
      group.setModel(model);
      nextGroups.set(projection.anchor, group);
      viewChildren.push(group);
      virtualItems.push(group);
      viewSourceIndices.push(projection.sourceIndex);
    }
    for (const [anchor, group] of this.groups) {
      if (!nextGroups.has(anchor)) group.dispose();
    }
    this.groups = nextGroups;
    for (const [source, row] of this.rows) {
      if (!nextRows.has(source)) row.dispose();
    }
    this.rows = nextRows;

    const { versionedIndices, versionedValues } = snapshotComponentVersions(this.sourceChildren);
    this.projectionCache = {
      sourceVersion: this.sourceVersion,
      options: this.options,
      versionedIndices,
      versionedValues,
      pendingGroups,
      projections,
      viewChildren,
      viewSourceIndices,
      virtualItems,
      ungroupedThinking,
    };
    if (this.virtualList !== undefined) {
      this.virtualList.items = virtualItems;
    }
    return this.projectionCache;
  }

  private pendingGroupsUnchanged(pendingGroups: readonly GroupProjection[]): boolean {
    for (let i = 0; i < pendingGroups.length; i++) {
      const pending = pendingGroups[i]!.pending;
      for (let j = 0; j < pending.length; j++) {
        if (!this.mayStillBeWritten(pending[j]!)) return false;
      }
    }
    return true;
  }

  private componentVersionsMatch(cached: ProjectionCache): boolean {
    const indices = cached.versionedIndices;
    const values = cached.versionedValues;
    for (let i = 0; i < indices.length; i++) {
      const child = this.sourceChildren[indices[i]!];
      if (child === undefined || transcriptProjectionVersion(child) !== values[i]) {
        return false;
      }
    }
    return true;
  }

  private hasExpandedContentAnywhere(projections: readonly TranscriptProjection[]): boolean {
    return projections.some((projection) =>
      (projection.kind === 'group' && this.expandedGroups.get(projection.anchor) === true) ||
      projectionItems(projection).some(
        (item) => isExpandedComponent(item.display) && countedByExpandHint(item.display),
      ));
  }

  private firstExpandableSourceIndex(): number {
    const boundaries: number[] = [];
    for (const [index, child] of this.sourceChildren.entries()) {
      if (!isTurnBoundaryComponent(child)) continue;
      if (child instanceof SkillActivationComponent && child.loadedByModel) continue;
      boundaries.push(index);
    }
    return expandCutoffIndex(this.sourceChildren.length, boundaries, TRANSCRIPT_EXPAND_TURNS);
  }

  private toggleViewIndex(index: number): TuiMouseEventResult | undefined {
    const cache = this.ensureProjection();
    const component = cache.viewChildren[index];
    const sourceIndex = cache.viewSourceIndices[index];
    if (component === undefined || sourceIndex === undefined || !isExpandable(component)) return undefined;
    const openedOutsideGroup = cache.projections.some((projection) =>
      projection.kind === 'single' && projection.item.display === component && this.isOpenedOutsideGroup(projection.item));
    if (!openedOutsideGroup && !hasHiddenContent(component)) return undefined;
    const expanded = !openedOutsideGroup && !isExpandedComponent(component);
    if (expanded && sourceIndex < this.firstExpandableSourceIndex()) return undefined;
    component.setExpanded(expanded);
    this.virtualList?.invalidateItem(this.keyOfComponent(component));
    if (expanded) this.openedMembers.add(component);
    else {
      this.openedMembers.delete(component);
      this.keepMergedGroupExpanded(component, cache.projections);
    }
    this.projectionCache = undefined;
    this.ui.requestRender();
    this.host?.foldingChanged();
    return { handled: true };
  }

  private isOpenedOutsideGroup(item: TranscriptItem): item is LogicalTranscriptItem {
    return item.kind === 'logical' && this.openedMembers.has(item.display) && foldRule(item, this.options) !== 'none';
  }

  private keepMergedGroupExpanded(closed: Component, previous: readonly TranscriptProjection[]): void {
    const merged = this.project().find((projection): projection is GroupProjection =>
      projection.kind === 'group' && projectionItems(projection).some((item) => item.display === closed));
    if (merged === undefined) return;
    const members = new Set(merged.members.map((member) => member.display));
    const absorbedExpanded = previous.some((projection) =>
      projection.kind === 'group' &&
      this.expandedGroups.get(projection.anchor) === true &&
      projection.members.some((member) => members.has(member.display)));
    if (absorbedExpanded) this.expandedGroups.set(merged.anchor, true);
  }

  private project(): readonly TranscriptProjection[] {
    return projectTranscript(
      this.inspector.read(this.sourceChildren, this.options),
      this.options,
      (component) => this.openedMembers.has(component),
      this.mayStillBeWritten,
    );
  }

  private readonly mayStillBeWritten = (item: LogicalTranscriptItem): boolean =>
    item.callId === undefined || this.timeline.call(item.callId)?.settle === undefined;

  private applyGlobalExpansion(): void {
    const cache = this.ensureProjection();
    const cutoff = this.firstExpandableSourceIndex();
    if (this.globalExpanded) {
      for (const projection of cache.projections) {
        if (projection.kind === 'group') {
          this.expandedGroups.set(projection.anchor, projection.sourceIndex >= cutoff);
        }
      }
    } else {
      this.expandedGroups = new WeakMap();
    }
    const visited = new Set<Component>();
    for (const projection of cache.projections) {
      for (const item of projectionItems(projection)) {
        const component = item.display;
        if (visited.has(component)) continue;
        visited.add(component);
        if (!isExpandable(component)) continue;
        component.setExpanded(this.globalExpanded && item.sourceIndex >= cutoff);
        if (!this.globalExpanded) this.openedMembers.delete(component);
      }
    }
  }

  private initializeChild(child: Component, sourceIndex: number): void {
    if (!isExpandable(child)) return;
    child.setExpanded(this.globalExpanded && sourceIndex >= this.firstExpandableSourceIndex());
  }

  private withScrollAnchor(toggle: () => void): void {
    if (this.host === undefined) {
      toggle();
      return;
    }
    this.host.withScrollAnchor(toggle);
  }
}

function projectionItems(projection: TranscriptProjection): readonly TranscriptItem[] {
  if (projection.kind !== 'group') return [projection.item];
  return [...projection.members, ...projection.pending];
}

function samePresentation(
  left: TranscriptPresentationOptions,
  right: TranscriptPresentationOptions,
): boolean {
  return left.fullscreen === right.fullscreen &&
    left.toolCallDensity === right.toolCallDensity &&
    left.thinking === right.thinking;
}

function hasMutableProjectionVersion(component: Component): boolean {
  return (
    component instanceof ThinkingComponent ||
    component instanceof ToolCallComponent ||
    component instanceof AssistantMessageComponent ||
    component instanceof ReadGroupComponent ||
    component instanceof AgentGroupComponent ||
    component instanceof AgentSwarmProgressComponent
  );
}

function snapshotComponentVersions(children: readonly Component[]): {
  readonly versionedIndices: Int32Array;
  readonly versionedValues: Int32Array;
} {
  let count = 0;
  for (let i = 0; i < children.length; i++) {
    if (hasMutableProjectionVersion(children[i]!)) count++;
  }
  const versionedIndices = new Int32Array(count);
  const versionedValues = new Int32Array(count);
  let slot = 0;
  for (let i = 0; i < children.length; i++) {
    const child = children[i]!;
    if (!hasMutableProjectionVersion(child)) continue;
    versionedIndices[slot] = i;
    versionedValues[slot] = transcriptProjectionVersion(child);
    slot++;
  }
  return { versionedIndices, versionedValues };
}
