<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Badge, Icon, SegmentedControl, Tooltip } from '@moonshot-ai/app-ui';
import {
  formatTokens,
  modelDisplayName,
} from '@moonshot-ai/app-core/lib';
import type {
  AppModel,
  SessionContextExchangeDetail,
  SessionContextExchangeSummary,
  SessionContextGroup,
  SessionContextItemSegment,
  SessionContextProfilerItem,
  SessionContextToolAuditItem,
  SessionContextToolsAuditSummary,
} from '@moonshot-ai/app-core/api';
import {
  cacheHitPercent,
  exchangeTps,
  formatDurationMs,
  formatSignedTokens,
  formatTps,
  presentProfilerItem,
  splitHighlightSegments,
  type ContextTimelineChapter,
  type ContextTocAnchor,
  type HighlightSegment,
  type InspectableEntity,
  type PresentedProfilerItem,
} from './contextProfilerHelpers';

const props = defineProps<{
  items: SessionContextProfilerItem[];
  exchanges?: readonly SessionContextExchangeSummary[];
  roleSummaries?: readonly SessionContextGroup[];
  toolsAudit: SessionContextToolsAuditSummary;
  tools: SessionContextToolAuditItem[];
  delta?: SessionContextExchangeDetail['delta'];
  isCompacted?: boolean;
  activeModel?: string;
  models?: readonly AppModel[];
  showCallCounts?: boolean;
  totalInputTokens: number;
  windowMax?: number;
  selectedRoles: readonly string[];
  searchQuery: string;
  inDualColumn?: boolean;
  enableChapters?: boolean;
  chapters?: readonly ContextTimelineChapter[];
  collapsedChapterIds?: ReadonlySet<string>;
  focusedAnchor?: ContextTocAnchor | null;
}>();

const emit = defineEmits<{
  'update:selectedRoles': [roles: string[]];
  'update:searchQuery': [val: string];
  'update:collapsedChapterIds': [ids: Set<string>];
  inspectChapterSteps: [chapter: ContextTimelineChapter];
  inspect: [entities: InspectableEntity[], index: number];
}>();

const { t } = useI18n();
const showRemovedInline = ref(false);

const toolSort = ref<'size' | 'calls' | 'name'>('size');
const toolSource = ref<'all' | 'mcp' | 'builtin' | 'user'>('all');
const assistantFilter = ref<'all' | SessionContextItemSegment>('all');

const normalizedQuery = computed(() => props.searchQuery.trim().toLowerCase());

function hl(text: string | undefined): HighlightSegment[] {
  return splitHighlightSegments(text ?? '', props.searchQuery);
}

const isOnlyDefinition = computed(
  () => props.selectedRoles.length === 1 && props.selectedRoles[0] === 'definition',
);

const isOnlySystem = computed(
  () => props.selectedRoles.length === 1 && props.selectedRoles[0] === 'system',
);

const isOnlyAssistant = computed(
  () => props.selectedRoles.length === 1 && props.selectedRoles[0] === 'assistant',
);

function includesRole(role: string): boolean {
  return props.selectedRoles.length === 0 || props.selectedRoles.includes(role);
}

function resolveModelLabel(rawModel: string | undefined): string | undefined {
  if (!rawModel) return undefined;
  return modelDisplayName(rawModel, props.models) ?? rawModel;
}

const distinctAssistantModels = computed(() => {
  const set = new Set<string>();
  for (const item of props.items) {
    if (item.role !== 'assistant') continue;
    const label = resolveModelLabel(item.model);
    if (label) set.add(label);
  }
  return set;
});

function matchesItem(item: SessionContextProfilerItem, q: string): boolean {
  if (!q) return true;
  if (item.title.toLowerCase().includes(q)) return true;
  if (item.subtitle?.toLowerCase().includes(q)) return true;
  if (item.preview.toLowerCase().includes(q)) return true;
  if (item.name?.toLowerCase().includes(q)) return true;
  if (item.tool_meta?.tool_name.toLowerCase().includes(q)) return true;
  if (item.tool_meta?.file_path?.toLowerCase().includes(q)) return true;
  if (item.tool_meta?.command?.toLowerCase().includes(q)) return true;
  const modelLabel = resolveModelLabel(item.model);
  if (modelLabel?.toLowerCase().includes(q) || item.model?.toLowerCase().includes(q)) return true;
  const pres = rowPresentation(item);
  if (pres.codeLabel?.toLowerCase().includes(q)) return true;
  if (pres.primaryText?.toLowerCase().includes(q)) return true;
  if (pres.secondaryText?.toLowerCase().includes(q)) return true;
  if (item.parts.some((p) => p.name?.toLowerCase().includes(q) || p.text?.toLowerCase().includes(q))) {
    return true;
  }
  return false;
}

function matchesTool(tool: SessionContextToolAuditItem, q: string): boolean {
  if (!q) return true;
  return (
    tool.name.toLowerCase().includes(q) ||
    tool.description.toLowerCase().includes(q)
  );
}

const systemDeltaTokens = computed(() => {
  const sc = props.delta?.system_changed;
  if (!sc) return 0;
  return sc.after_tokens - sc.before_tokens;
});

const addedToolNames = computed(
  () => new Set((props.delta?.tools_added ?? []).map((entry) => entry.name)),
);

const filteredTools = computed<SessionContextToolAuditItem[]>(() => {
  const q = normalizedQuery.value;
  const list = props.tools.filter((tl) => {
    if (toolSource.value !== 'all' && tl.source !== toolSource.value) return false;
    return matchesTool(tl, q);
  });
  if (toolSort.value === 'calls') {
    return list.toSorted((a, b) => b.call_count - a.call_count || b.tokens - a.tokens);
  }
  if (toolSort.value === 'name') {
    return list.toSorted((a, b) => a.name.localeCompare(b.name));
  }
  return list.toSorted((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
});

const allSystemItems = computed(() => props.items.filter((it) => it.role === 'system'));

const systemItems = computed(() =>
  allSystemItems.value.filter((it) => matchesItem(it, normalizedQuery.value)),
);

const visibleSystemItems = computed(() => (includesRole('system') ? systemItems.value : []));

const rawSequenceStreamItems = computed(() =>
  props.items.filter((it) => it.role !== 'system' && (props.tools.length > 0 || it.role !== 'definition')),
);

const visibleStreamItems = computed(() =>
  rawSequenceStreamItems.value.filter(
    (it) => includesRole(it.role) && matchesItem(it, normalizedQuery.value),
  ),
);

const sequenceToolsSummary = computed(() => {
  if (!includesRole('definition')) return null;
  const q = normalizedQuery.value;
  const matching = props.tools
    .filter((tl) => matchesTool(tl, q))
    .toSorted((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
  const summaryGroup = !q ? props.roleSummaries?.find((g) => g.role === 'definition') : undefined;
  const count = !q
    ? (summaryGroup?.count ?? (props.toolsAudit.total_count || matching.length))
    : matching.length;
  const tokens = !q
    ? (summaryGroup?.tokens ?? (props.toolsAudit.total_tokens || matching.reduce((s, tl) => s + tl.tokens, 0)))
    : matching.reduce((s, tl) => s + tl.tokens, 0);
  if (count === 0 && matching.length === 0) return null;
  const countLabel = t('inspector.profiler.itemsUnit', { n: count });
  const mcpCount = !q
    ? props.toolsAudit.mcp_count
    : matching.filter((tl) => tl.source === 'mcp').length;
  const summaryText =
    mcpCount > 0
      ? `${countLabel} · ${t('inspector.profiler.sourceMcp')} ${mcpCount}`
      : countLabel;
  const entity: Extract<InspectableEntity, { kind: 'tools' }> | null =
    matching.length > 0
      ? {
          kind: 'tools',
          tools: matching,
          audit: props.toolsAudit,
          totalTokens: tokens,
          showCallCounts: hasCallCounts.value,
          addedToolNames: addedToolNames.value,
        }
      : null;
  return {
    count,
    tokens,
    summaryText,
    entity,
  };
});

const singleAssistantItems = computed(() => {
  if (!isOnlyAssistant.value) return [];
  const q = normalizedQuery.value;
  let list = props.items.filter((it) => it.role === 'assistant' && matchesItem(it, q));
  if (assistantFilter.value !== 'all') {
    list = list.filter((it) => it.segment === assistantFilter.value);
  }
  return list;
});

const assistantFilterOptions = computed(() => {
  const allAsst = props.items.filter((it) => it.role === 'assistant');
  const present = new Set(allAsst.map((it) => it.segment).filter(Boolean));
  if (present.size <= 1) return [];
  const opts: { value: string; label: string }[] = [{ value: 'all', label: t('inspector.all') }];
  if (present.has('thinking')) opts.push({ value: 'thinking', label: t('inspector.segment.thinking') });
  if (present.has('tool_call')) opts.push({ value: 'tool_call', label: t('inspector.segment.tool_call') });
  if (present.has('reply')) opts.push({ value: 'reply', label: t('inspector.segment.reply') });
  return opts;
});

const hasCompactionFold = computed(() =>
  Boolean(
    props.isCompacted &&
      props.delta &&
      props.delta.removed_items.length > 0 &&
      !isOnlySystem.value &&
      !isOnlyDefinition.value &&
      !isOnlyAssistant.value,
  ),
);

const compactionAnchorItemId = computed<string | null>(() => {
  if (!hasCompactionFold.value) return null;
  return (
    visibleStreamItems.value.find((it) => it.role === 'compaction')?.id ??
    visibleStreamItems.value[0]?.id ??
    null
  );
});

const deltaRemovedItems = computed(() => {
  const base = props.delta?.removed_items ?? [];
  const q = normalizedQuery.value;
  return base.filter((it) => includesRole(it.role) && matchesItem(it, q));
});

const hasActiveFilters = computed(
  () => props.selectedRoles.length > 0 || Boolean(normalizedQuery.value),
);

function resetAllFilters(): void {
  if (props.searchQuery) emit('update:searchQuery', '');
  if (props.selectedRoles.length > 0) emit('update:selectedRoles', []);
}

const hasMcpTools = computed(() => props.tools.some((tl) => tl.source === 'mcp'));
const hasUserTools = computed(() => props.tools.some((tl) => tl.source === 'user'));
const hasCallCounts = computed(() => Boolean(props.showCallCounts) || props.tools.some((tl) => tl.call_count > 0));

const toolSortOptions = computed(() => [
  { value: 'size', label: t('inspector.profiler.sortSize') },
  ...(hasCallCounts.value ? [{ value: 'calls', label: t('inspector.profiler.sortCalls') }] : []),
  { value: 'name', label: t('inspector.profiler.sortName') },
]);

const toolSourceOptions = computed(() => {
  const opts = [
    { value: 'all', label: t('inspector.profiler.sourceAll') },
    { value: 'builtin', label: t('inspector.profiler.sourceBuiltin') },
  ];
  if (hasMcpTools.value) opts.push({ value: 'mcp', label: t('inspector.profiler.sourceMcp') });
  if (hasUserTools.value) opts.push({ value: 'user', label: t('inspector.profiler.sourceUser') });
  return opts;
});

function systemRowPreview(sysItem: SessionContextProfilerItem): string {
  if (sysItem.parts.length > 1) {
    const names = sysItem.parts
      .map((p) => p.name?.trim())
      .filter((name): name is string => Boolean(name));
    if (names.length > 0) return names.join(' · ');
  }
  return sysItem.preview || t('inspector.promptText');
}

function shouldShowSequenceModel(
  list: readonly SessionContextProfilerItem[],
  idx: number,
  inChapters = false,
): string | undefined {
  const item = list[idx];
  if (!item || item.role !== 'assistant') return undefined;
  const model = resolveModelLabel(item.model);
  if (!model) return undefined;

  if (
    inChapters &&
    distinctAssistantModels.value.size <= 1 &&
    model === resolveModelLabel(props.activeModel)
  ) {
    return undefined;
  }

  if (item.segment === 'reply' || !item.segment) {
    return model;
  }

  let prevAssistantModel: string | undefined;
  for (let i = idx - 1; i >= 0; i--) {
    const prev = list[i]!;
    if (prev.role === 'assistant') {
      prevAssistantModel = resolveModelLabel(prev.model);
      break;
    }
  }
  if (prevAssistantModel && prevAssistantModel !== model) {
    return model;
  }

  const hasAnyReply = list.some((it) => it.role === 'assistant' && (it.segment === 'reply' || !it.segment));
  if (hasAnyReply) return undefined;

  for (let i = idx + 1; i < list.length; i++) {
    if (list[i]!.role === 'assistant') return undefined;
  }
  return model;
}

function shouldShowCategoryModel(item: SessionContextProfilerItem): string | undefined {
  if (item.role !== 'assistant') return undefined;
  const model = resolveModelLabel(item.model);
  if (!model) return undefined;
  if (item.segment === 'reply' || !item.segment) return model;
  if (distinctAssistantModels.value.size > 1) return model;
  return undefined;
}

function sequenceKindLabel(item: SessionContextProfilerItem): string {
  if (item.role === 'assistant') {
    if (item.segment === 'thinking') return t('inspector.segment.thinking');
    if (item.segment === 'tool_call') return t('inspector.segment.tool_call');
    return t('inspector.segment.reply');
  }
  if (item.role === 'user') return t('inspector.role.user');
  if (item.role === 'tool') return t('inspector.role.tool');
  if (item.role === 'reminder') return t('inspector.role.reminder');
  if (item.role === 'skill') return t('inspector.role.skill');
  if (item.role === 'compaction') return t('inspector.role.compaction');
  if (item.role === 'system') return t('inspector.role.system');
  if (item.role === 'definition') return t('inspector.role.definition');
  return t(`inspector.role.${item.role}`, item.role);
}

const visibleSequenceEntities = computed<InspectableEntity[]>(() => {
  const list: InspectableEntity[] = visibleSystemItems.value.map((it) => ({
    kind: 'item',
    item: it,
  }));
  if (sequenceToolsSummary.value?.entity) {
    list.push(sequenceToolsSummary.value.entity);
  }
  for (const it of visibleStreamItems.value) {
    list.push({ kind: 'item', item: it });
  }
  return list;
});

function openItemFromList(list: readonly SessionContextProfilerItem[], idx: number): void {
  closeHoverCard();
  const entities: InspectableEntity[] = list.map((it) => ({ kind: 'item', item: it }));
  emit('inspect', entities, idx);
}

function openSequenceItem(item: SessionContextProfilerItem): void {
  closeHoverCard();
  const entities = visibleSequenceEntities.value;
  const idx = entities.findIndex((ent) => ent.kind === 'item' && ent.item.id === item.id);
  emit('inspect', entities, Math.max(0, idx));
}

function openSequenceTools(): void {
  closeHoverCard();
  const entities = visibleSequenceEntities.value;
  const idx = entities.findIndex((ent) => ent.kind === 'tools');
  if (idx < 0) return;
  emit('inspect', entities, idx);
}

function openSystemPart(item: SessionContextProfilerItem, partIdx: number): void {
  closeHoverCard();
  const entities: InspectableEntity[] = item.parts.map((_, idx) => ({
    kind: 'item',
    item,
    partIndex: idx,
  }));
  emit('inspect', entities, partIdx);
}

function openToolDetail(idx: number): void {
  closeHoverCard();
  const list = filteredTools.value;
  const entities: InspectableEntity[] = list.map((tl) => ({ kind: 'tool', tool: tl }));
  emit('inspect', entities, idx);
}

function sourceLabel(source: SessionContextToolAuditItem['source']): string {
  if (source === 'mcp') return t('inspector.profiler.sourceMcp');
  if (source === 'user') return t('inspector.profiler.sourceUser');
  return t('inspector.profiler.sourceBuiltin');
}

function rowPresentation(item: SessionContextProfilerItem): PresentedProfilerItem {
  return presentProfilerItem(item, (key, params) =>
    typeof params === 'string' ? t(key, params) : t(key, params ?? {}),
  );
}

function itemKey(prefix: string, item: SessionContextProfilerItem, idx: number): string {
  return `${prefix}-${item.id}-${idx}`;
}

const localCollapsedChapterIds = ref<Set<string>>(new Set());

const effectiveCollapsedIds = computed<ReadonlySet<string>>(
  () => props.collapsedChapterIds ?? localCollapsedChapterIds.value,
);

function updateCollapsedSet(next: Set<string>): void {
  localCollapsedChapterIds.value = next;
  emit('update:collapsedChapterIds', next);
}

const isChapteredView = computed(
  () =>
    Boolean(props.enableChapters) &&
    (props.chapters?.length ?? 0) > 0 &&
    props.selectedRoles.length === 0,
);

const streamItemById = computed(() => {
  const map = new Map<string, { item: SessionContextProfilerItem; streamIdx: number }>();
  visibleStreamItems.value.forEach((it, idx) => {
    map.set(it.id, { item: it, streamIdx: idx });
  });
  return map;
});

const renderedChapters = computed(() => {
  if (!isChapteredView.value || !props.chapters) return [];
  return props.chapters
    .map((chapter) => {
      if (chapter.kind === 'prefix') {
        const hasTools = Boolean(sequenceToolsSummary.value);
        return {
          chapter,
          systemRows: visibleSystemItems.value,
          hasToolsRow: hasTools,
          streamRows: [] as { item: SessionContextProfilerItem; streamIdx: number }[],
        };
      }
      const streamRows = chapter.itemIds
        .map((id) => streamItemById.value.get(id))
        .filter((entry): entry is { item: SessionContextProfilerItem; streamIdx: number } => Boolean(entry));
      return {
        chapter,
        systemRows: [] as SessionContextProfilerItem[],
        hasToolsRow: false,
        streamRows,
      };
    })
    .filter((entry) => entry.systemRows.length > 0 || entry.hasToolsRow || entry.streamRows.length > 0);
});

function isChapterCollapsed(chapterId: string): boolean {
  if (normalizedQuery.value) return false;
  return effectiveCollapsedIds.value.has(chapterId);
}

function toggleChapterCollapse(chapterId: string): void {
  closeHoverCard();
  if (normalizedQuery.value) return;
  const next = new Set(effectiveCollapsedIds.value);
  if (next.has(chapterId)) {
    next.delete(chapterId);
  } else {
    next.add(chapterId);
  }
  updateCollapsedSet(next);
}

function chapterModelLabel(chapter: ContextTimelineChapter): string | undefined {
  return resolveModelLabel(chapter.model);
}

function shouldShowChapterInlineModel(chapter: ContextTimelineChapter, collapsed: boolean): boolean {
  if (!chapter.model) return false;
  if (collapsed) return true;
  return Boolean(chapter.modelChanged);
}

function shouldShowChapterStepsPill(chapter: ContextTimelineChapter): boolean {
  return (chapter.stepCount ?? 0) > 1;
}

function shouldShowChapterInlineCacheDrop(chapter: ContextTimelineChapter): boolean {
  return (
    Boolean(chapter.cacheBreakReason) &&
    chapter.cacheBreakReason !== 'model_changed' &&
    chapter.cacheHitPct !== undefined
  );
}

function formatTokensSharePct(tokens: number, fallbackPct = 0): string {
  const rawPct =
    props.totalInputTokens > 0
      ? (tokens / props.totalInputTokens) * 100
      : fallbackPct;
  if (tokens > 0 && rawPct > 0 && rawPct < 1) return '<1%';
  if (rawPct > 0 && rawPct < 10) return `${Number(rawPct.toFixed(1))}%`;
  return `${Math.round(Math.max(0, rawPct))}%`;
}

interface HoverCardRow {
  label: string;
  value: string;
  subValue?: string;
  accent?: boolean;
  warn?: boolean;
}

interface HoverCardData {
  title: string;
  subTitle?: string;
  tokensText: string;
  rows: HoverCardRow[];
  footerNote?: string;
  footerTone?: 'warn' | 'danger';
}

type HoverTarget =
  | { kind: 'chapter'; chapterId: string }
  | { kind: 'item'; item: SessionContextProfilerItem };

const exchangeLookup = computed(() => {
  const list = props.exchanges ?? [];
  const indexById = new Map<string, number>();
  const indexBySeq = new Map<number, number>();
  const turnCounts = new Map<number, number>();
  const rawTurnIds: number[] = [];

  list.forEach((ex, idx) => {
    indexById.set(ex.id, idx);
    if (ex.seq !== undefined && !indexBySeq.has(ex.seq)) {
      indexBySeq.set(ex.seq, idx);
    }
    if (ex.kind !== 'next' && ex.kind !== 'compaction' && ex.turn_id !== undefined) {
      rawTurnIds.push(ex.turn_id);
      turnCounts.set(ex.turn_id, (turnCounts.get(ex.turn_id) ?? 0) + 1);
    }
  });

  const turnDisplayOffset =
    rawTurnIds.length > 0 && Math.min(...rawTurnIds) === 0 ? 1 : 0;
  const stepIndexById = new Map<string, { displayTurn: number; stepIndex: number; totalInTurn: number }>();
  const turnSeen = new Map<number, number>();

  for (const ex of list) {
    if (ex.kind === 'next' || ex.kind === 'compaction' || ex.turn_id === undefined) continue;
    const stepIndex = (turnSeen.get(ex.turn_id) ?? 0) + 1;
    turnSeen.set(ex.turn_id, stepIndex);
    stepIndexById.set(ex.id, {
      displayTurn: ex.turn_id + turnDisplayOffset,
      stepIndex,
      totalInTurn: turnCounts.get(ex.turn_id) ?? 1,
    });
  }

  return { list, indexById, indexBySeq, stepIndexById };
});

function formatExchangeStepTag(ex: SessionContextExchangeSummary): string {
  const seqPart = ex.seq !== undefined ? `#${ex.seq}` : undefined;
  if (ex.kind === 'compaction') {
    return seqPart ? `✂ ${seqPart}` : `✂ ${t('inspector.profiler.briefCompaction')}`;
  }
  const meta = exchangeLookup.value.stepIndexById.get(ex.id);
  if (meta) {
    const scope =
      meta.totalInTurn > 1
        ? t('inspector.profiler.requestTurnStep', { turn: meta.displayTurn, step: meta.stepIndex })
        : t('inspector.profiler.requestTurnOnly', { turn: meta.displayTurn });
    return seqPart ? `${seqPart} · ${scope}` : scope;
  }
  return seqPart ?? ex.id;
}

function findEnteredExchangeIndex(item: SessionContextProfilerItem): number {
  const { indexById, indexBySeq } = exchangeLookup.value;
  if (item.entered_exchange_id !== undefined) {
    const byId = indexById.get(item.entered_exchange_id);
    if (byId !== undefined) return byId;
  }
  if (item.entered_seq !== undefined) {
    const bySeq = indexBySeq.get(item.entered_seq);
    if (bySeq !== undefined) return bySeq;
  }
  return -1;
}

function resolveProducerExchange(
  item: SessionContextProfilerItem,
): SessionContextExchangeSummary | undefined {
  const { list } = exchangeLookup.value;
  if (list.length === 0) return undefined;
  const enteredIdx = findEnteredExchangeIndex(item);
  if (enteredIdx < 0) return undefined;
  const targetKind = item.role === 'compaction' ? 'compaction' : 'turn';

  for (let i = enteredIdx - 1; i >= 0; i--) {
    const cand = list[i]!;
    if (cand.status === 'completed' && cand.kind === targetKind) {
      return cand;
    }
  }

  const self = list[enteredIdx];
  if (self && self.kind !== 'next' && self.status === 'completed') {
    return self;
  }
  return undefined;
}

function resolveEnteredExchange(
  item: SessionContextProfilerItem,
): SessionContextExchangeSummary | undefined {
  const { list } = exchangeLookup.value;
  const enteredIdx = findEnteredExchangeIndex(item);
  if (enteredIdx < 0) return undefined;
  const ex = list[enteredIdx];
  return ex && ex.kind !== 'next' ? ex : undefined;
}

const browserRootRef = ref<HTMLElement | null>(null);
const hoverCardRef = ref<HTMLElement | null>(null);
const hoveredTarget = ref<HoverTarget | null>(null);
const hoveredAnchor = ref<HTMLElement | null>(null);
const hoverCardPositioned = ref(false);
const hoverCardStyle = ref<Record<string, string>>({});

function buildChapterHoverCard(chapterId: string): HoverCardData | null {
  const entry = renderedChapters.value.find((e) => e.chapter.id === chapterId);
  if (!entry) return null;
  const { chapter } = entry;

  let subTitle: string | undefined;
  if (chapter.kind !== 'prefix') {
    if ((chapter.stepCount ?? 0) > 1) {
      subTitle = chapter.seqRangeLabel
        ? `${chapter.seqRangeLabel} · ${t('inspector.profiler.stepsBadge', { n: chapter.stepCount })}`
        : t('inspector.profiler.stepsBadge', { n: chapter.stepCount });
    } else if (chapter.seqRangeLabel) {
      subTitle = chapter.seqRangeLabel;
    }
  }

  const tokensText =
    chapter.kind === 'prefix'
      ? formatTokens(chapter.tokens)
      : `+${formatTokens(chapter.tokens)}`;

  const rows: HoverCardRow[] = [];
  const shareValue = formatTokensSharePct(chapter.tokens, chapter.sharePct);

  if (chapter.kind === 'prefix') {
    const sysTokens = entry.systemRows.reduce((s, r) => s + r.tokens, 0);
    if (sysTokens > 0) {
      rows.push({
        label: t('inspector.role.system'),
        value: formatTokens(sysTokens),
      });
    }
    if (entry.hasToolsRow && sequenceToolsSummary.value) {
      rows.push({
        label: t('inspector.role.definition'),
        value: formatTokens(sequenceToolsSummary.value.tokens),
        subValue: `(${sequenceToolsSummary.value.summaryText})`,
      });
    }
    rows.push({
      label: t('inspector.profiler.tipLabelShare'),
      value: shareValue,
    });
  } else {
    const model = chapterModelLabel(chapter);
    if (model) {
      rows.push({
        label: t('inspector.profiler.tipLabelModel'),
        value: model,
        ...(chapter.modelChanged ? { accent: true } : {}),
      });
    }
    rows.push({
      label: t('inspector.profiler.tipLabelShare'),
      value: shareValue,
    });
    if (chapter.cacheHitPct !== undefined && (chapter.seqStart ?? 2) > 1) {
      const subValue =
        chapter.cacheReadTokens !== undefined && chapter.cacheEligibleTokens !== undefined
          ? `(${formatTokens(chapter.cacheReadTokens)} / ${formatTokens(chapter.cacheEligibleTokens)})`
          : undefined;
      rows.push({
        label: t('inspector.profiler.cacheRead'),
        value: `${chapter.cacheHitPct}%`,
        ...(subValue ? { subValue } : {}),
        ...(chapter.cacheBreakReason ? { warn: true } : {}),
      });
    }
    if (chapter.ttftMs !== undefined) {
      rows.push({
        label: t('inspector.profiler.tipLabelTtft'),
        value: formatDurationMs(chapter.ttftMs),
      });
    }
    if (chapter.avgTps !== undefined) {
      rows.push({
        label: t('inspector.profiler.tipLabelThroughput'),
        value: t('inspector.profiler.tpsMetric', { tps: formatTps(chapter.avgTps) }),
      });
    }
  }

  const footerNote = chapter.cacheBreakReason
    ? `${t('inspector.profiler.cacheBreakBadge')} · ${t(`inspector.profiler.cacheBreakReason.${chapter.cacheBreakReason}`)}`
    : undefined;

  return {
    title: chapter.label,
    ...(subTitle ? { subTitle } : {}),
    tokensText,
    rows,
    ...(footerNote ? { footerNote, footerTone: 'warn' } : {}),
  };
}

function buildItemHoverCard(item: SessionContextProfilerItem): HoverCardData | null {
  if (item.role === 'assistant' || item.role === 'compaction') {
    const producerEx = resolveProducerExchange(item);
    if (!producerEx) return null;

    const rows: HoverCardRow[] = [];
    let hasStepTelemetry = false;

    const model = resolveModelLabel(item.model ?? producerEx.model);
    if (model) {
      rows.push({
        label: t('inspector.profiler.tipLabelModel'),
        value: model,
        ...(producerEx.cache_break?.reason === 'model_changed' ? { accent: true } : {}),
      });
    }

    if (
      producerEx.tokens.measured &&
      producerEx.tokens.output !== undefined &&
      producerEx.tokens.output > 0
    ) {
      hasStepTelemetry = true;
      rows.push({
        label: t('inspector.profiler.tipLabelStepOutput'),
        value: `+${formatTokens(producerEx.tokens.output)}`,
      });
    }

    const hitPct = (producerEx.seq ?? 2) > 1 ? cacheHitPercent(producerEx) : null;
    if (hitPct !== null) {
      hasStepTelemetry = true;
      const subValue =
        producerEx.tokens.cache_read !== undefined && producerEx.tokens.input > 0
          ? `(${formatTokens(producerEx.tokens.cache_read)} / ${formatTokens(producerEx.tokens.input)})`
          : undefined;
      rows.push({
        label: t('inspector.profiler.cacheRead'),
        value: `${hitPct}%`,
        ...(subValue ? { subValue } : {}),
        ...(producerEx.cache_break ? { warn: true } : {}),
      });
    }

    if (producerEx.timing?.ttft_ms !== undefined) {
      hasStepTelemetry = true;
      rows.push({
        label: t('inspector.profiler.tipLabelTtft'),
        value: formatDurationMs(producerEx.timing.ttft_ms),
      });
    }

    if (producerEx.timing?.stream_ms !== undefined && producerEx.timing.stream_ms > 0) {
      hasStepTelemetry = true;
      rows.push({
        label: t('inspector.profiler.tipLabelStream'),
        value: formatDurationMs(producerEx.timing.stream_ms),
      });
    }

    const tps = exchangeTps(producerEx);
    if (tps !== null) {
      hasStepTelemetry = true;
      rows.push({
        label: t('inspector.profiler.tipLabelThroughput'),
        value: t('inspector.profiler.tpsMetric', { tps: formatTps(tps) }),
      });
    }

    if (!hasStepTelemetry && !producerEx.cache_break) return null;

    const footerNote = producerEx.cache_break
      ? `${t('inspector.profiler.cacheBreakBadge')} · ${t(`inspector.profiler.cacheBreakReason.${producerEx.cache_break.reason}`)}`
      : undefined;

    return {
      title: sequenceKindLabel(item),
      subTitle: formatExchangeStepTag(producerEx),
      tokensText: formatTokens(item.tokens),
      rows,
      ...(footerNote ? { footerNote, footerTone: 'warn' } : {}),
    };
  }

  if (item.role === 'tool') {
    const durationMs = item.tool_meta?.duration_ms;
    const enteredEx = resolveEnteredExchange(item);
    const hasLines = item.line_count !== undefined && item.line_count > 1;
    if (durationMs === undefined && !hasLines && !enteredEx) return null;

    const rows: HoverCardRow[] = [];
    if (durationMs !== undefined) {
      rows.push({
        label: t('inspector.profiler.tipLabelToolDuration'),
        value: formatDurationMs(durationMs),
      });
    }
    if (item.line_count !== undefined && item.line_count > 0) {
      rows.push({
        label: t('inspector.profiler.tipLabelLines'),
        value: t('inspector.profiler.linesCount', { n: item.line_count }),
      });
    }
    rows.push({
      label: t('inspector.profiler.tipLabelShare'),
      value: formatTokensSharePct(item.tokens),
    });
    if (enteredEx) {
      rows.push({
        label: t('inspector.profiler.tipLabelSentIn'),
        value: formatExchangeStepTag(enteredEx),
      });
    }

    const toolName = item.tool_meta?.tool_name || item.name;
    return {
      title: sequenceKindLabel(item),
      ...(toolName ? { subTitle: toolName } : {}),
      tokensText: formatTokens(item.tokens),
      rows,
      ...(item.is_error
        ? { footerNote: t('inspector.profiler.statusError'), footerTone: 'danger' as const }
        : {}),
    };
  }

  return null;
}

const activeHoverCard = computed<HoverCardData | null>(() => {
  const target = hoveredTarget.value;
  if (!target) return null;
  if (target.kind === 'chapter') {
    return buildChapterHoverCard(target.chapterId);
  }
  return buildItemHoverCard(target.item);
});

function hasChapterHoverCard(chapterId: string): boolean {
  return buildChapterHoverCard(chapterId) !== null;
}

function hasItemHoverCard(item: SessionContextProfilerItem): boolean {
  return buildItemHoverCard(item) !== null;
}

function positionHoverCard(): void {
  const anchorEl = hoveredAnchor.value;
  const card = hoverCardRef.value;
  if (!anchorEl || !anchorEl.isConnected || !card) {
    hoverCardPositioned.value = false;
    return;
  }
  const anchorRect = anchorEl.getBoundingClientRect();
  const rootRect = browserRootRef.value?.getBoundingClientRect();
  const cw = card.offsetWidth || 236;
  const ch = card.offsetHeight || 110;
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;
  const margin = 8;
  const gap = 6;

  let top = anchorRect.top - gap - ch;
  if (top < margin) {
    top = Math.min(anchorRect.bottom + gap, Math.max(margin, vh - margin - ch));
  }

  const minLeft = rootRect ? Math.max(margin, rootRect.left + 8) : margin;
  const maxRightEdge = rootRect ? Math.min(vw - margin, rootRect.right - 8) : vw - margin;
  const maxLeft = Math.max(minLeft, maxRightEdge - cw);
  const left = Math.min(Math.max(anchorRect.right - cw, minLeft), maxLeft);

  hoverCardStyle.value = {
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
  };
  hoverCardPositioned.value = true;
}

function openChapterHover(chapterId: string, ev: MouseEvent): void {
  hoveredTarget.value = { kind: 'chapter', chapterId };
  hoveredAnchor.value = ev.currentTarget instanceof HTMLElement ? ev.currentTarget : null;
  hoverCardPositioned.value = false;
  void nextTick(() => {
    positionHoverCard();
  });
}

function openItemHover(item: SessionContextProfilerItem, ev: MouseEvent): void {
  if (!buildItemHoverCard(item)) {
    closeHoverCard();
    return;
  }
  hoveredTarget.value = { kind: 'item', item };
  hoveredAnchor.value = ev.currentTarget instanceof HTMLElement ? ev.currentTarget : null;
  hoverCardPositioned.value = false;
  void nextTick(() => {
    positionHoverCard();
  });
}

function closeHoverCard(): void {
  if (hoveredTarget.value === null) return;
  hoveredTarget.value = null;
  hoveredAnchor.value = null;
  hoverCardPositioned.value = false;
}

onMounted(() => {
  window.addEventListener('scroll', closeHoverCard, true);
});

onBeforeUnmount(() => {
  window.removeEventListener('scroll', closeHoverCard, true);
});

function isChapterTocFocused(chapter: ContextTimelineChapter): boolean {
  const anchor = props.focusedAnchor;
  if (!anchor) return false;
  if (anchor.kind === 'chapter') return anchor.chapterId === chapter.id;
  if (anchor.kind === 'seq') {
    return (
      chapter.seqStart !== undefined &&
      chapter.seqEnd !== undefined &&
      anchor.seq >= chapter.seqStart &&
      anchor.seq <= chapter.seqEnd
    );
  }
  return chapter.exchangeIds.includes(anchor.exchangeId);
}

function isStreamItemTocFocused(item: SessionContextProfilerItem, chapterId?: string): boolean {
  const anchor = props.focusedAnchor;
  if (!anchor) return false;
  if (anchor.kind === 'chapter') return chapterId === anchor.chapterId;
  if (anchor.kind === 'seq') return item.entered_seq === anchor.seq;
  return item.entered_exchange_id === anchor.exchangeId;
}

watch(
  () => props.focusedAnchor,
  (anchor) => {
    if (!anchor || !props.chapters) return;
    let targetChapterId: string | undefined;
    if (anchor.kind === 'chapter') {
      targetChapterId = anchor.chapterId;
    } else {
      const matched = props.chapters.find((ch) =>
        anchor.kind === 'seq'
          ? ch.seqStart !== undefined && ch.seqEnd !== undefined && anchor.seq >= ch.seqStart && anchor.seq <= ch.seqEnd
          : ch.exchangeIds.includes(anchor.exchangeId),
      );
      targetChapterId = matched?.id;
    }
    if (targetChapterId && effectiveCollapsedIds.value.has(targetChapterId)) {
      const next = new Set(effectiveCollapsedIds.value);
      next.delete(targetChapterId);
      updateCollapsedSet(next);
    }
  },
);
</script>

<template>
  <div ref="browserRootRef" class="browser-root" :class="{ 'is-dual': inDualColumn }">
    <template v-if="isOnlyDefinition">
      <div v-if="filteredTools.length === 0" class="browser-empty">
        <span>{{ t('inspector.noMatches') }}</span>
        <button v-if="hasActiveFilters" type="button" class="reset-filter-btn" @click="resetAllFilters">
          {{ t('inspector.clearFilter') }}
        </button>
      </div>
      <div v-else class="category-card" data-context-role="definition">
        <div v-if="filteredTools.length >= 6 || toolSourceOptions.length > 2" class="sub-toolbar is-standalone">
          <SegmentedControl
            v-if="toolSourceOptions.length > 2"
            v-model="toolSource"
            size="xs"
            :options="toolSourceOptions"
          />
          <SegmentedControl
            v-if="filteredTools.length >= 6"
            v-model="toolSort"
            size="xs"
            class="sub-toolbar-right"
            :options="toolSortOptions"
          />
        </div>
        <div class="item-rows is-padded">
          <button
            v-for="(tool, tIdx) in filteredTools"
            :key="tool.name"
            type="button"
            class="item-row tool-row"
            :class="{ 'is-unused': hasCallCounts && tool.call_count === 0 }"
            @click="openToolDetail(tIdx)"
          >
            <code class="tool-name">
              <template v-for="(seg, sIdx) in hl(tool.name)" :key="sIdx">
                <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                <template v-else>{{ seg.text }}</template>
              </template>
            </code>
            <code v-if="addedToolNames.has(tool.name)" class="diff-chip is-added">+</code>
            <span class="source-pill" :data-source="tool.source">{{ sourceLabel(tool.source) }}</span>
            <span
              v-if="hasCallCounts"
              class="call-pill"
              :class="{ 'is-active': tool.call_count > 0 }"
            >
              {{ t('inspector.profiler.callCount', { n: tool.call_count }) }}
            </span>
            <span class="row-tokens">{{ formatTokens(tool.tokens) }}</span>
          </button>
        </div>
      </div>
    </template>

    <template v-else-if="isOnlySystem">
      <div v-if="systemItems.length === 0" class="browser-empty">
        <span>{{ t('inspector.noMatches') }}</span>
        <button v-if="hasActiveFilters" type="button" class="reset-filter-btn" @click="resetAllFilters">
          {{ t('inspector.clearFilter') }}
        </button>
      </div>
      <div
        v-else-if="systemItems.length === 1 && systemItems[0]!.parts.length > 1"
        class="seq-card"
        data-context-role="system"
      >
        <button
          v-for="(part, pIdx) in systemItems[0]!.parts"
          :key="pIdx"
          type="button"
          class="seq-row"
          data-context-role="system"
          @click="openSystemPart(systemItems[0]!, pIdx)"
        >
          <span class="item-primary">
            <template v-for="(seg, sIdx) in hl(part.name || t('inspector.promptText'))" :key="sIdx">
              <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
              <template v-else>{{ seg.text }}</template>
            </template>
          </span>
          <span v-if="part.tokens !== undefined" class="row-tokens">
            {{ formatTokens(part.tokens) }}
          </span>
        </button>
      </div>
      <div v-else class="seq-card" data-context-role="system">
        <button
          v-for="(sysItem, sIdx) in systemItems"
          :key="sysItem.id"
          type="button"
          class="seq-row"
          data-context-role="system"
          @click="openItemFromList(systemItems, sIdx)"
        >
          <span class="seq-kind">{{ t('inspector.role.system') }}</span>
          <span class="item-primary">
            <template v-for="(seg, sIdx2) in hl(sysItem.preview || t('inspector.promptText'))" :key="sIdx2">
              <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
              <template v-else>{{ seg.text }}</template>
            </template>
          </span>
          <span class="row-tokens">{{ formatTokens(sysItem.tokens) }}</span>
        </button>
      </div>
    </template>

    <template v-else-if="isOnlyAssistant">
      <div v-if="assistantFilterOptions.length > 0" class="sub-toolbar">
        <SegmentedControl
          v-model="assistantFilter"
          size="xs"
          :options="assistantFilterOptions"
        />
      </div>

      <div v-if="singleAssistantItems.length === 0" class="browser-empty">
        <span>{{ t('inspector.noMatches') }}</span>
        <button v-if="hasActiveFilters" type="button" class="reset-filter-btn" @click="resetAllFilters">
          {{ t('inspector.clearFilter') }}
        </button>
      </div>
      <div v-else class="seq-card" data-context-role="assistant">
        <button
          v-for="(item, idx) in singleAssistantItems"
          :key="item.id"
          type="button"
          class="seq-row item-row"
          data-context-role="assistant"
          @click="openItemFromList(singleAssistantItems, idx)"
        >
          <span v-if="item.segment === 'thinking'" class="seg-tag">
            {{ t('inspector.segment.thinking') }}
          </span>
          <template v-for="pres in [rowPresentation(item)]" :key="item.id">
            <code v-if="pres.codeLabel" class="item-code">
              <template v-for="(seg, sIdx) in hl(pres.codeLabel)" :key="sIdx">
                <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                <template v-else>{{ seg.text }}</template>
              </template>
            </code>
            <span
              v-if="pres.primaryText"
              class="item-primary"
              :class="{ 'is-thinking': item.segment === 'thinking' }"
            >
              <template v-for="(seg, sIdx) in hl(pres.primaryText)" :key="sIdx">
                <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                <template v-else>{{ seg.text }}</template>
              </template>
            </span>
            <span v-if="pres.secondaryText" class="item-sub">
              <template v-for="(seg, sIdx) in hl(pres.secondaryText)" :key="sIdx">
                <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                <template v-else>{{ seg.text }}</template>
              </template>
            </span>
          </template>

          <span
            class="item-right"
            @mouseenter="openItemHover(item, $event)"
            @mouseleave="closeHoverCard"
          >
            <Badge v-if="item.is_error" size="sm" variant="danger">
              {{ t('inspector.profiler.statusError') }}
            </Badge>
            <template v-for="catModel in [shouldShowCategoryModel(item)]" :key="item.id">
              <span v-if="catModel" class="row-model">{{ catModel }}</span>
            </template>
            <span
              class="row-tokens"
              :class="{ 'is-hoverable': hasItemHoverCard(item) }"
            >
              {{ formatTokens(item.tokens) }}
            </span>
          </span>
        </button>
      </div>
    </template>

    <template v-else>
      <div
        v-if="
          visibleSystemItems.length === 0 &&
          !sequenceToolsSummary &&
          visibleStreamItems.length === 0 &&
          !hasCompactionFold
        "
        class="browser-empty"
      >
        <span>{{ t('inspector.noMatches') }}</span>
        <button v-if="hasActiveFilters" type="button" class="reset-filter-btn" @click="resetAllFilters">
          {{ t('inspector.clearFilter') }}
        </button>
      </div>

      <div v-else-if="isChapteredView" class="chapters-host">
        <div class="chapters-stack">
          <section
            v-for="entry in renderedChapters"
            :key="entry.chapter.id"
            class="chapter-section"
            :data-chapter-id="entry.chapter.id"
          >
            <button
              type="button"
              class="chapter-head"
              :class="{
                'is-collapsed': isChapterCollapsed(entry.chapter.id),
                'is-toc-focused': isChapterTocFocused(entry.chapter),
              }"
              :aria-expanded="!isChapterCollapsed(entry.chapter.id)"
              @click="toggleChapterCollapse(entry.chapter.id)"
            >
              <Icon
                name="chevron-right"
                size="sm"
                class="chapter-chevron"
                :class="{ 'is-open': !isChapterCollapsed(entry.chapter.id) }"
              />
              <span class="chapter-title">{{ entry.chapter.label }}</span>
              <Tooltip
                v-if="shouldShowChapterStepsPill(entry.chapter)"
                :text="t('inspector.profiler.viewTurnSteps', { n: entry.chapter.stepCount })"
              >
                <span
                  role="button"
                  tabindex="0"
                  class="chapter-steps-pill"
                  data-testid="chapter-steps-trigger"
                  @mouseenter="closeHoverCard"
                  @click.stop="emit('inspectChapterSteps', entry.chapter)"
                  @keydown.enter.stop.prevent="emit('inspectChapterSteps', entry.chapter)"
                  @keydown.space.stop.prevent="emit('inspectChapterSteps', entry.chapter)"
                >
                  {{ t('inspector.profiler.stepsBadge', { n: entry.chapter.stepCount }) }}
                </span>
              </Tooltip>
              <span v-if="entry.chapter.promptSnippet" class="chapter-prompt">
                <template v-for="(seg, sIdx) in hl(entry.chapter.promptSnippet)" :key="sIdx">
                  <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                  <template v-else>{{ seg.text }}</template>
                </template>
              </span>

              <span class="chapter-right">
                <span
                  class="chapter-meta"
                  :class="{ 'is-hoverable': hasChapterHoverCard(entry.chapter.id) }"
                  @mouseenter="openChapterHover(entry.chapter.id, $event)"
                  @mouseleave="closeHoverCard"
                >
                  <span
                    v-if="
                      shouldShowChapterInlineModel(
                        entry.chapter,
                        isChapterCollapsed(entry.chapter.id),
                      ) && chapterModelLabel(entry.chapter)
                    "
                    class="chapter-model"
                    :class="{ 'is-switched': entry.chapter.modelChanged }"
                  >
                    <template v-for="(seg, sIdx) in hl(chapterModelLabel(entry.chapter))" :key="sIdx">
                      <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                      <template v-else>{{ seg.text }}</template>
                    </template>
                  </span>
                  <span
                    v-if="shouldShowChapterInlineCacheDrop(entry.chapter)"
                    class="chapter-cache-warn"
                  >
                    {{ t('inspector.profiler.cacheHitMetric', { pct: entry.chapter.cacheHitPct }) }}
                  </span>
                  <span
                    class="chapter-tok"
                    :class="{ 'is-hoverable': hasChapterHoverCard(entry.chapter.id) }"
                  >
                    {{
                      entry.chapter.kind === 'prefix'
                        ? formatTokens(entry.chapter.tokens)
                        : `+${formatTokens(entry.chapter.tokens)}`
                    }}
                  </span>
                </span>
              </span>
            </button>

            <div v-if="!isChapterCollapsed(entry.chapter.id)" class="seq-card chapter-seq-card">
              <button
                v-for="sysItem in entry.systemRows"
                :key="sysItem.id"
                type="button"
                class="seq-row item-row"
                :class="{
                  'is-toc-focused': focusedAnchor?.kind === 'chapter' && focusedAnchor.chapterId === 'prefix',
                }"
                :data-item-id="sysItem.id"
                data-context-role="system"
                @click="openSequenceItem(sysItem)"
              >
                <span class="seq-kind">{{ t('inspector.role.system') }}</span>
                <span class="item-primary">
                  <template v-for="(seg, sIdx) in hl(systemRowPreview(sysItem))" :key="sIdx">
                    <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                    <template v-else>{{ seg.text }}</template>
                  </template>
                </span>
                <span class="item-right">
                  <code
                    v-if="delta?.system_changed"
                    class="diff-chip"
                    :class="systemDeltaTokens >= 0 ? 'is-added' : 'is-removed'"
                  >
                    {{ formatSignedTokens(systemDeltaTokens) }}
                  </code>
                  <span v-if="sysItem.parts.length > 1" class="line-pill">
                    {{ t('inspector.profiler.sectionsCount', { n: sysItem.parts.length }) }}
                  </span>
                  <span class="row-tokens">{{ formatTokens(sysItem.tokens) }}</span>
                </span>
              </button>

              <button
                v-if="entry.hasToolsRow && sequenceToolsSummary"
                type="button"
                class="seq-row item-row"
                :class="{
                  'is-toc-focused': focusedAnchor?.kind === 'chapter' && focusedAnchor.chapterId === 'prefix',
                }"
                data-item-id="__tools__"
                data-context-role="definition"
                :disabled="!sequenceToolsSummary.entity"
                @click="openSequenceTools"
              >
                <span class="seq-kind">{{ t('inspector.role.definition') }}</span>
                <span class="item-primary">
                  <template v-for="(seg, sIdx) in hl(sequenceToolsSummary.summaryText)" :key="sIdx">
                    <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                    <template v-else>{{ seg.text }}</template>
                  </template>
                </span>
                <span class="item-right">
                  <template v-if="delta && delta.tools_added.length > 0">
                    <template v-if="delta.tools_added.length <= 2">
                      <code v-for="tEntry in delta.tools_added" :key="tEntry.name" class="diff-chip is-added">
                        +{{ tEntry.name }}
                      </code>
                    </template>
                    <code v-else class="diff-chip is-added">+{{ delta.tools_added.length }}</code>
                  </template>
                  <template v-if="delta && delta.tools_removed.length > 0">
                    <template v-if="delta.tools_removed.length <= 2">
                      <code v-for="tEntry in delta.tools_removed" :key="tEntry.name" class="diff-chip is-removed">
                        −{{ tEntry.name }}
                      </code>
                    </template>
                    <code v-else class="diff-chip is-removed">−{{ delta.tools_removed.length }}</code>
                  </template>
                  <span class="row-tokens">{{ formatTokens(sequenceToolsSummary.tokens) }}</span>
                </span>
              </button>

              <template v-for="rowEntry in entry.streamRows" :key="rowEntry.item.id">
                <template v-if="hasCompactionFold && delta && compactionAnchorItemId === rowEntry.item.id">
                  <div class="seq-fold-bar">
                    <span class="anomaly-mark" aria-hidden="true">✂</span>
                    <span>
                      {{ t('inspector.profiler.compactedBanner', { n: delta.removed_items.length }) }}
                    </span>
                    <button
                      type="button"
                      class="anomaly-link-btn"
                      @click="showRemovedInline = !showRemovedInline"
                    >
                      {{
                        showRemovedInline
                          ? t('inspector.profiler.hideRemovedItems')
                          : t('inspector.profiler.showRemovedItems', { n: delta.removed_items.length })
                      }}
                    </button>
                  </div>
                  <div v-if="showRemovedInline && deltaRemovedItems.length > 0" class="seq-fold-removed">
                    <button
                      v-for="(remItem, rIdx) in deltaRemovedItems"
                      :key="itemKey('chap-rem', remItem, rIdx)"
                      type="button"
                      class="seq-row item-row is-removed-row"
                      :data-context-role="remItem.role"
                      @click="openItemFromList(deltaRemovedItems, rIdx)"
                    >
                      <span class="seq-removed-mark" aria-hidden="true">−</span>
                      <span class="seq-kind">{{ sequenceKindLabel(remItem) }}</span>
                      <template v-for="pres in [rowPresentation(remItem)]" :key="remItem.id">
                        <code v-if="pres.codeLabel" class="item-code">
                          <template v-for="(seg, sIdx) in hl(pres.codeLabel)" :key="sIdx">
                            <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                            <template v-else>{{ seg.text }}</template>
                          </template>
                        </code>
                        <span v-if="pres.primaryText" class="item-primary">
                          <template v-for="(seg, sIdx) in hl(pres.primaryText)" :key="sIdx">
                            <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                            <template v-else>{{ seg.text }}</template>
                          </template>
                        </span>
                        <span v-if="pres.secondaryText" class="item-sub">
                          <template v-for="(seg, sIdx) in hl(pres.secondaryText)" :key="sIdx">
                            <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                            <template v-else>{{ seg.text }}</template>
                          </template>
                        </span>
                      </template>
                      <span class="item-right">
                        <span class="delta-row-tok is-removed">−{{ formatTokens(remItem.tokens) }}</span>
                      </span>
                    </button>
                  </div>
                </template>

                <button
                  type="button"
                  class="seq-row item-row"
                  :class="{
                    'is-toc-focused': isStreamItemTocFocused(rowEntry.item, entry.chapter.id),
                  }"
                  :data-item-id="rowEntry.item.id"
                  :data-entered-seq="rowEntry.item.entered_seq"
                  :data-entered-exchange="rowEntry.item.entered_exchange_id"
                  :data-context-role="rowEntry.item.role"
                  @click="openSequenceItem(rowEntry.item)"
                >
                  <span class="seq-kind">{{ sequenceKindLabel(rowEntry.item) }}</span>

                  <template v-for="pres in [rowPresentation(rowEntry.item)]" :key="rowEntry.item.id">
                    <code v-if="pres.codeLabel" class="item-code">
                      <template v-for="(seg, sIdx) in hl(pres.codeLabel)" :key="sIdx">
                        <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                        <template v-else>{{ seg.text }}</template>
                      </template>
                    </code>
                    <span
                      v-if="pres.primaryText"
                      class="item-primary"
                      :class="{ 'is-thinking': rowEntry.item.segment === 'thinking' }"
                    >
                      <template v-for="(seg, sIdx) in hl(pres.primaryText)" :key="sIdx">
                        <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                        <template v-else>{{ seg.text }}</template>
                      </template>
                    </span>
                    <span v-if="pres.secondaryText" class="item-sub">
                      <template v-for="(seg, sIdx) in hl(pres.secondaryText)" :key="sIdx">
                        <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                        <template v-else>{{ seg.text }}</template>
                      </template>
                    </span>
                  </template>

                  <span
                    class="item-right"
                    @mouseenter="openItemHover(rowEntry.item, $event)"
                    @mouseleave="closeHoverCard"
                  >
                    <Badge v-if="rowEntry.item.is_error" size="sm" variant="danger">
                      {{ t('inspector.profiler.statusError') }}
                    </Badge>
                    <template v-for="modelText in [shouldShowSequenceModel(visibleStreamItems, rowEntry.streamIdx, true)]" :key="rowEntry.item.id">
                      <span v-if="modelText" class="row-model">{{ modelText }}</span>
                    </template>
                    <span v-if="rowEntry.item.line_count && rowEntry.item.line_count > 1 && rowEntry.item.role === 'tool'" class="line-pill">
                      {{ t('inspector.profiler.linesCount', { n: rowEntry.item.line_count }) }}
                    </span>
                    <span
                      class="row-tokens"
                      :class="{ 'is-hoverable': hasItemHoverCard(rowEntry.item) }"
                    >
                      {{ formatTokens(rowEntry.item.tokens) }}
                    </span>
                  </span>
                </button>
              </template>
            </div>
          </section>
        </div>
      </div>

      <div v-else class="seq-card">
        <button
          v-for="sysItem in visibleSystemItems"
          :key="sysItem.id"
          type="button"
          class="seq-row item-row"
          data-context-role="system"
          @click="openSequenceItem(sysItem)"
        >
          <span class="seq-kind">{{ t('inspector.role.system') }}</span>
          <span class="item-primary">
            <template v-for="(seg, sIdx) in hl(systemRowPreview(sysItem))" :key="sIdx">
              <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
              <template v-else>{{ seg.text }}</template>
            </template>
          </span>
          <span class="item-right">
            <code
              v-if="delta?.system_changed"
              class="diff-chip"
              :class="systemDeltaTokens >= 0 ? 'is-added' : 'is-removed'"
            >
              {{ formatSignedTokens(systemDeltaTokens) }}
            </code>
            <span v-if="sysItem.parts.length > 1" class="line-pill">
              {{ t('inspector.profiler.sectionsCount', { n: sysItem.parts.length }) }}
            </span>
            <span class="row-tokens">{{ formatTokens(sysItem.tokens) }}</span>
          </span>
        </button>

        <button
          v-if="sequenceToolsSummary"
          type="button"
          class="seq-row item-row"
          data-context-role="definition"
          :disabled="!sequenceToolsSummary.entity"
          @click="openSequenceTools"
        >
          <span class="seq-kind">{{ t('inspector.role.definition') }}</span>
          <span class="item-primary">
            <template v-for="(seg, sIdx) in hl(sequenceToolsSummary.summaryText)" :key="sIdx">
              <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
              <template v-else>{{ seg.text }}</template>
            </template>
          </span>
          <span class="item-right">
            <template v-if="delta && delta.tools_added.length > 0">
              <template v-if="delta.tools_added.length <= 2">
                <code v-for="entry in delta.tools_added" :key="entry.name" class="diff-chip is-added">
                  +{{ entry.name }}
                </code>
              </template>
              <code v-else class="diff-chip is-added">+{{ delta.tools_added.length }}</code>
            </template>
            <template v-if="delta && delta.tools_removed.length > 0">
              <template v-if="delta.tools_removed.length <= 2">
                <code v-for="entry in delta.tools_removed" :key="entry.name" class="diff-chip is-removed">
                  −{{ entry.name }}
                </code>
              </template>
              <code v-else class="diff-chip is-removed">−{{ delta.tools_removed.length }}</code>
            </template>
            <span class="row-tokens">{{ formatTokens(sequenceToolsSummary.tokens) }}</span>
          </span>
        </button>

        <template v-for="(item, idx) in visibleStreamItems" :key="item.id">
          <template v-if="hasCompactionFold && delta && compactionAnchorItemId === item.id">
            <div class="seq-fold-bar">
              <span class="anomaly-mark" aria-hidden="true">✂</span>
              <span>
                {{ t('inspector.profiler.compactedBanner', { n: delta.removed_items.length }) }}
              </span>
              <button
                type="button"
                class="anomaly-link-btn"
                @click="showRemovedInline = !showRemovedInline"
              >
                {{
                  showRemovedInline
                    ? t('inspector.profiler.hideRemovedItems')
                    : t('inspector.profiler.showRemovedItems', { n: delta.removed_items.length })
                }}
              </button>
            </div>
            <div v-if="showRemovedInline && deltaRemovedItems.length > 0" class="seq-fold-removed">
              <button
                v-for="(remItem, rIdx) in deltaRemovedItems"
                :key="itemKey('inline-rem', remItem, rIdx)"
                type="button"
                class="seq-row item-row is-removed-row"
                :data-context-role="remItem.role"
                @click="openItemFromList(deltaRemovedItems, rIdx)"
              >
                <span class="seq-removed-mark" aria-hidden="true">−</span>
                <span class="seq-kind">{{ sequenceKindLabel(remItem) }}</span>
                <template v-for="pres in [rowPresentation(remItem)]" :key="remItem.id">
                  <code v-if="pres.codeLabel" class="item-code">
                    <template v-for="(seg, sIdx) in hl(pres.codeLabel)" :key="sIdx">
                      <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                      <template v-else>{{ seg.text }}</template>
                    </template>
                  </code>
                  <span v-if="pres.primaryText" class="item-primary">
                    <template v-for="(seg, sIdx) in hl(pres.primaryText)" :key="sIdx">
                      <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                      <template v-else>{{ seg.text }}</template>
                    </template>
                  </span>
                  <span v-if="pres.secondaryText" class="item-sub">
                    <template v-for="(seg, sIdx) in hl(pres.secondaryText)" :key="sIdx">
                      <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                      <template v-else>{{ seg.text }}</template>
                    </template>
                  </span>
                </template>
                <span class="item-right">
                  <span class="delta-row-tok is-removed">−{{ formatTokens(remItem.tokens) }}</span>
                </span>
              </button>
            </div>
          </template>

          <button
            type="button"
            class="seq-row item-row"
            :data-item-id="item.id"
            :data-context-role="item.role"
            @click="openSequenceItem(item)"
          >
            <span class="seq-kind">{{ sequenceKindLabel(item) }}</span>

            <template v-for="pres in [rowPresentation(item)]" :key="item.id">
              <code v-if="pres.codeLabel" class="item-code">
                <template v-for="(seg, sIdx) in hl(pres.codeLabel)" :key="sIdx">
                  <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                  <template v-else>{{ seg.text }}</template>
                </template>
              </code>
              <span
                v-if="pres.primaryText"
                class="item-primary"
                :class="{ 'is-thinking': item.segment === 'thinking' }"
              >
                <template v-for="(seg, sIdx) in hl(pres.primaryText)" :key="sIdx">
                  <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                  <template v-else>{{ seg.text }}</template>
                </template>
              </span>
              <span v-if="pres.secondaryText" class="item-sub">
                <template v-for="(seg, sIdx) in hl(pres.secondaryText)" :key="sIdx">
                  <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                  <template v-else>{{ seg.text }}</template>
                </template>
              </span>
            </template>

            <span
              class="item-right"
              @mouseenter="openItemHover(item, $event)"
              @mouseleave="closeHoverCard"
            >
              <Badge v-if="item.is_error" size="sm" variant="danger">
                {{ t('inspector.profiler.statusError') }}
              </Badge>
              <template v-for="modelText in [shouldShowSequenceModel(visibleStreamItems, idx, false)]" :key="item.id">
                <span v-if="modelText" class="row-model">{{ modelText }}</span>
              </template>
              <span v-if="item.line_count && item.line_count > 1 && item.role === 'tool'" class="line-pill">
                {{ t('inspector.profiler.linesCount', { n: item.line_count }) }}
              </span>
              <span
                class="row-tokens"
                :class="{ 'is-hoverable': hasItemHoverCard(item) }"
              >
                {{ formatTokens(item.tokens) }}
              </span>
            </span>
          </button>
        </template>

        <template v-if="hasCompactionFold && delta && compactionAnchorItemId === null">
          <div class="seq-fold-bar">
            <span class="anomaly-mark" aria-hidden="true">✂</span>
            <span>
              {{ t('inspector.profiler.compactedBanner', { n: delta.removed_items.length }) }}
            </span>
            <button
              type="button"
              class="anomaly-link-btn"
              @click="showRemovedInline = !showRemovedInline"
            >
              {{
                showRemovedInline
                  ? t('inspector.profiler.hideRemovedItems')
                  : t('inspector.profiler.showRemovedItems', { n: delta.removed_items.length })
              }}
            </button>
          </div>
          <div v-if="showRemovedInline && deltaRemovedItems.length > 0" class="seq-fold-removed">
            <button
              v-for="(remItem, rIdx) in deltaRemovedItems"
              :key="itemKey('inline-rem', remItem, rIdx)"
              type="button"
              class="seq-row item-row is-removed-row"
              :data-context-role="remItem.role"
              @click="openItemFromList(deltaRemovedItems, rIdx)"
            >
              <span class="seq-removed-mark" aria-hidden="true">−</span>
              <span class="seq-kind">{{ sequenceKindLabel(remItem) }}</span>
              <template v-for="pres in [rowPresentation(remItem)]" :key="remItem.id">
                <code v-if="pres.codeLabel" class="item-code">
                  <template v-for="(seg, sIdx) in hl(pres.codeLabel)" :key="sIdx">
                    <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                    <template v-else>{{ seg.text }}</template>
                  </template>
                </code>
                <span v-if="pres.primaryText" class="item-primary">
                  <template v-for="(seg, sIdx) in hl(pres.primaryText)" :key="sIdx">
                    <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                    <template v-else>{{ seg.text }}</template>
                  </template>
                </span>
                <span v-if="pres.secondaryText" class="item-sub">
                  <template v-for="(seg, sIdx) in hl(pres.secondaryText)" :key="sIdx">
                    <mark v-if="seg.match" class="ctx-hl">{{ seg.text }}</mark>
                    <template v-else>{{ seg.text }}</template>
                  </template>
                </span>
              </template>
              <span class="item-right">
                <span class="delta-row-tok is-removed">−{{ formatTokens(remItem.tokens) }}</span>
              </span>
            </button>
          </div>
        </template>
      </div>
    </template>

    <Teleport to="body">
      <div
        v-if="activeHoverCard"
        ref="hoverCardRef"
        class="chapter-hover-card"
        :class="{ 'is-positioned': hoverCardPositioned }"
        :style="hoverCardStyle"
        role="tooltip"
      >
        <div class="chapter-tip-head">
          <span class="chapter-tip-title-group">
            <span class="chapter-tip-title">{{ activeHoverCard.title }}</span>
            <span v-if="activeHoverCard.subTitle" class="chapter-tip-seq">
              {{ activeHoverCard.subTitle }}
            </span>
          </span>
          <span class="chapter-tip-tokens">{{ activeHoverCard.tokensText }}</span>
        </div>

        <div v-if="activeHoverCard.rows.length > 0" class="chapter-tip-rows">
          <div
            v-for="row in activeHoverCard.rows"
            :key="row.label"
            class="chapter-tip-row"
          >
            <span class="chapter-tip-label">{{ row.label }}</span>
            <span
              class="chapter-tip-val"
              :class="{ 'is-accent': row.accent, 'is-warn': row.warn }"
            >
              <span>{{ row.value }}</span>
              <span v-if="row.subValue" class="chapter-tip-sub">{{ row.subValue }}</span>
            </span>
          </div>
        </div>

        <div
          v-if="activeHoverCard.footerNote"
          class="chapter-tip-warn"
          :class="{ 'is-danger': activeHoverCard.footerTone === 'danger' }"
        >
          {{ activeHoverCard.footerNote }}
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.browser-root {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: var(--space-2) var(--space-3) max(var(--space-4), var(--pfc-host-h, 0px));
}

.browser-root.is-dual {
  padding-inline: var(--space-4);
}

.browser-root button:focus,
.browser-root button:focus-visible {
  outline: none;
}

.browser-root button:focus-visible {
  box-shadow: inset var(--p-focus-ring);
}

.ctx-hl {
  background: var(--color-search-match);
  color: inherit;
  border-radius: 2px;
  padding: 0 1px;
}

.anomaly-mark {
  color: var(--insp-ruby, var(--color-done));
  font-weight: var(--weight-medium);
}

.anomaly-link-btn {
  margin-left: auto;
  border: none;
  background: transparent;
  padding: 0 var(--space-1);
  color: var(--color-accent);
  font-family: var(--font-ui);
  font-size: 11px;
  font-weight: var(--weight-medium);
  cursor: pointer;
}

.anomaly-link-btn:hover {
  text-decoration: underline;
}

.diff-chip {
  flex: none;
  padding: 0 var(--space-1-5);
  border-radius: var(--radius-xs);
  font-family: var(--font-ui);
  font-size: 10px;
  line-height: 1.5;
  white-space: nowrap;
}

.diff-chip.is-added {
  background: var(--color-success-soft);
  color: var(--color-success);
}

.diff-chip.is-removed {
  background: var(--color-danger-soft);
  color: var(--color-danger);
}

.delta-row-tok {
  font-family: var(--font-ui);
  font-size: 11px;
}

.delta-row-tok.is-removed {
  color: var(--color-danger);
}

.is-removed-row {
  opacity: 0.84;
  background: color-mix(in srgb, var(--color-danger) 3%, transparent);
}

.browser-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-6) var(--space-3);
  text-align: center;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
}

.reset-filter-btn {
  height: 22px;
  padding: 0 8px;
  border-radius: var(--radius-xs);
  border: none;
  background: color-mix(in srgb, var(--color-text) 6%, transparent);
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: 11px;
  cursor: pointer;
}

.reset-filter-btn:hover {
  color: var(--color-text);
  background: color-mix(in srgb, var(--color-text) 10%, transparent);
}

.seq-card {
  display: flex;
  flex-direction: column;
  gap: 1px;
  border: none;
  border-radius: 0;
  background: transparent;
}

.seq-row {
  width: calc(100% + 12px);
  margin-inline: -6px;
  min-height: 29px;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 4px 6px;
  border: none;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-xs);
  cursor: pointer;
  text-align: left;
  min-width: 0;
  transition: background-color var(--duration-fast) var(--ease-out);
}

.seq-row:disabled {
  cursor: default;
}

.seq-row:hover:not(:disabled) {
  background: var(--color-hover);
}

.seq-row.is-toc-focused {
  background: color-mix(in srgb, var(--color-accent) 6.5%, var(--color-bg));
}

.chapters-host {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.chapters-stack {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.chapter-section {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  scroll-margin-top: 8px;
}

.chapter-section + .chapter-section {
  margin-top: 5px;
  padding-top: 6px;
  border-top: var(--p-hairline) solid var(--insp-grid-line, var(--color-subtle));
}

.chapter-head {
  display: flex;
  align-items: center;
  gap: 4px;
  width: calc(100% + 12px);
  margin-inline: -6px;
  min-height: 26px;
  padding: 3px 6px;
  border: none;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: 11.5px;
  text-align: left;
  cursor: pointer;
  min-width: 0;
  transition: background-color var(--duration-fast) var(--ease-out);
}

.chapter-head:hover {
  background: var(--color-hover);
}

.chapter-head.is-toc-focused {
  background: var(--color-accent-soft);
}

.chapter-chevron {
  flex: none;
  margin-left: -2px;
  color: var(--color-text-faint);
  transition: transform var(--duration-fast) var(--ease-out);
}

.chapter-chevron.is-open {
  transform: rotate(90deg);
}

.chapter-title {
  flex: none;
  font-size: 11.5px;
  font-weight: var(--weight-section-label);
  color: var(--color-text);
  white-space: nowrap;
}

.chapter-head.is-toc-focused .chapter-title {
  color: var(--color-accent);
}

.chapter-prompt {
  flex: 1 1 auto;
  min-width: 0;
  margin-left: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  color: var(--color-text-muted);
}

.chapter-right {
  margin-left: auto;
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding-left: var(--space-2);
  white-space: nowrap;
}

.chapter-meta {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}

.chapter-model {
  max-width: 116px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10.5px;
  color: var(--color-text-faint);
}

.chapter-model.is-switched {
  color: var(--color-accent);
  font-weight: var(--weight-medium);
}

.chapter-steps-pill {
  flex: none;
  display: inline-flex;
  align-items: center;
  height: 16px;
  padding: 0 4px;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--color-text-faint);
  font-size: 10.5px;
  font-weight: var(--weight-regular);
  line-height: 1;
  text-decoration-line: underline;
  text-decoration-style: dashed;
  text-decoration-color: color-mix(in srgb, currentColor 42%, transparent);
  text-underline-offset: 2.5px;
  text-decoration-thickness: 1px;
  cursor: pointer;
  transition:
    background-color var(--duration-fast) var(--ease-out),
    color var(--duration-fast) var(--ease-out);
}

.chapter-steps-pill:hover {
  background: var(--color-accent-soft);
  color: var(--color-accent);
  text-decoration-color: currentColor;
}

.chapter-steps-pill:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}

.chapter-cache-warn {
  font-size: 10.5px;
  font-weight: var(--weight-medium);
  color: var(--color-warning);
  white-space: nowrap;
}

.chapter-tok {
  min-width: 38px;
  text-align: right;
  font-size: 11.5px;
  font-weight: var(--weight-section-label);
  color: var(--color-text);
}

.chapter-tok.is-hoverable,
.row-tokens.is-hoverable {
  text-decoration-line: underline;
  text-decoration-style: dashed;
  text-decoration-color: color-mix(in srgb, currentColor 42%, transparent);
  text-underline-offset: 2.5px;
  text-decoration-thickness: 1px;
}

.chapter-meta:hover .chapter-tok.is-hoverable,
.item-right:hover .row-tokens.is-hoverable {
  text-decoration-color: currentColor;
}

.chapter-hover-card {
  position: fixed;
  z-index: var(--z-tooltip);
  width: max-content;
  min-width: 196px;
  max-width: 296px;
  padding: 8px 10px;
  border-radius: var(--radius-md);
  border: var(--p-hairline) solid var(--color-line);
  background: var(--color-surface-raised);
  color: var(--color-text);
  box-shadow: var(--shadow-lg);
  font-family: var(--font-ui);
  font-variant-numeric: proportional-nums;
  font-size: var(--text-xs);
  line-height: 1.4;
  pointer-events: none;
  opacity: 0;
  transition: opacity var(--duration-fast) var(--ease-out);
}

.chapter-hover-card.is-positioned {
  opacity: 1;
}

.chapter-tip-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-3);
  font-size: 11.5px;
}

.chapter-tip-title-group {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  min-width: 0;
}

.chapter-tip-title {
  font-weight: var(--weight-section-label);
  color: var(--color-text);
  white-space: nowrap;
}

.chapter-tip-seq {
  font-size: 10.5px;
  color: var(--color-text-faint);
  white-space: nowrap;
}

.chapter-tip-tokens {
  font-weight: var(--weight-section-label);
  color: var(--color-text);
  white-space: nowrap;
}

.chapter-tip-rows {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin-top: 6px;
  padding-top: 6px;
  border-top: var(--p-hairline) solid var(--color-line);
}

.chapter-tip-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-3);
  font-size: 11px;
}

.chapter-tip-label {
  color: var(--color-text-muted);
  white-space: nowrap;
}

.chapter-tip-val {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  color: var(--color-text);
  font-weight: var(--weight-medium);
  text-align: right;
  white-space: nowrap;
}

.chapter-tip-val.is-accent {
  color: var(--color-accent);
}

.chapter-tip-val.is-warn {
  color: var(--color-warning);
}

.chapter-tip-sub {
  font-size: 10.5px;
  font-weight: var(--weight-regular);
  color: var(--color-text-faint);
}

.chapter-tip-warn {
  margin-top: 6px;
  padding-top: 5px;
  border-top: var(--p-hairline) solid var(--color-line);
  font-size: 10.5px;
  font-weight: var(--weight-medium);
  color: var(--color-warning);
}

.chapter-tip-warn.is-danger {
  color: var(--color-danger);
}

.seq-removed-mark {
  flex: none;
  font-size: 11px;
  font-weight: var(--weight-section-label);
  color: var(--color-danger);
}

.seq-kind {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 50px;
  padding: 1.5px 5px;
  border-radius: var(--radius-xs);
  border: none;
  background: var(--role-fill-soft, var(--color-fill-1));
  font-size: 10.5px;
  font-weight: var(--weight-medium);
  color: var(--role-ink, var(--color-text-muted));
  white-space: nowrap;
}

.seq-fold-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-1-5);
  margin: 2px 0;
  padding: var(--space-1-5) var(--space-2);
  border-radius: var(--radius-xs);
  border: var(--p-hairline) solid var(--insp-ruby-bd, var(--color-done-bd));
  background: var(--insp-ruby-soft, var(--color-done-soft));
  font-size: 11px;
  color: var(--color-text);
}

.chapter-seq-card .seq-fold-bar {
  margin-left: 16px;
}

.seq-fold-removed {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.category-card {
  border: none;
  background: transparent;
}

.sub-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-1-5);
  padding: var(--space-05) 0 var(--space-1);
}

.sub-toolbar.is-standalone {
  padding: var(--space-05) 0 var(--space-1-5);
  border-bottom: var(--p-hairline) solid var(--insp-grid-line, var(--color-subtle));
}

.sub-toolbar-right {
  margin-left: auto;
}

.item-rows {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.item-rows.is-padded {
  padding: var(--space-1) 0;
}

.item-row {
  width: calc(100% + 12px);
  margin-inline: -6px;
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  min-height: 28px;
  padding: 4px 6px;
  border: none;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-xs);
  cursor: pointer;
  text-align: left;
  min-width: 0;
}

.seq-card > .item-row,
.seq-fold-removed > .item-row {
  padding: 4px 6px;
  gap: var(--space-2);
}

.chapter-seq-card > .item-row,
.chapter-seq-card .seq-fold-removed > .item-row {
  padding-left: 22px;
}

.item-row:hover:not(:disabled) {
  background: var(--color-hover);
}

.tool-row.is-unused .tool-name {
  color: var(--color-text-muted);
}

.tool-name {
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.source-pill {
  flex: none;
  padding: 1px var(--space-1-5);
  border-radius: var(--radius-xs);
  background: var(--color-fill-1);
  border: var(--p-hairline) solid var(--color-line);
  color: var(--color-text-faint);
  font-size: 10px;
  line-height: 1.3;
}

.source-pill[data-source="mcp"] {
  color: var(--color-accent);
  border-color: var(--color-accent-bd);
  background: var(--color-accent-soft);
}

.call-pill {
  flex: none;
  padding: 1px var(--space-1-5);
  border-radius: var(--radius-full);
  font-family: var(--font-ui);
  font-size: 10.5px;
  color: var(--color-text-faint);
  background: transparent;
}

.call-pill.is-active {
  color: var(--color-success);
  background: var(--color-success-soft);
  font-weight: var(--weight-medium);
}

.seg-tag {
  flex: none;
  padding: 1px var(--space-1-5);
  border-radius: var(--radius-xs);
  background: var(--color-fill-1);
  color: var(--color-text-muted);
  font-size: 10px;
  white-space: nowrap;
}

.item-code {
  flex: none;
  max-width: 42%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--color-text);
}

.item-primary {
  flex: 1;
  min-width: 0;
  color: var(--color-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.item-primary.is-thinking {
  color: var(--color-text-muted);
}

.item-sub {
  flex: 1;
  min-width: 0;
  color: var(--color-text-muted);
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.item-right {
  margin-left: auto;
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  padding-left: var(--space-2);
}

.row-model {
  max-width: 112px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10.5px;
  color: var(--color-text-faint);
}

.line-pill {
  font-family: var(--font-ui);
  font-size: 10.5px;
  color: var(--color-text-faint);
}

.row-tokens {
  margin-left: auto;
  flex: none;
  min-width: 38px;
  text-align: right;
  font-family: var(--font-ui);
  font-size: 11px;
  color: var(--color-text-muted);
}
</style>
