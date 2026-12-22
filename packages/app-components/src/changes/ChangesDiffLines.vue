<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon } from '@moonshot-ai/app-ui';
import { buildLineSegments, type DiffTextSegment } from './diffSegments';
import {
  buildSplitRows,
  buildUnifiedRows,
  type ChangeHunk,
  type DiffCell,
  type DiffLayout,
} from './diffModel';
import type { DiffSide, DiffTokensLookup } from './useDiffHighlighter';
import ChangesCommentBox from './ChangesCommentBox.vue';
import { CommentSessionKey } from './commentSession';
import { lineKey, pickKey, rangeLabel, targetOf, type CommentPick, type DiffCommentTarget } from './commentRange';
import { prefersReducedMotion, useSlide } from './changesMotion';

const props = withDefaults(
  defineProps<{
    hunk: ChangeHunk;
    fileName: string;
    layout: DiffLayout;
    wrap: boolean;
    wordHighlight: boolean;
    hideWhitespace: boolean;
    tokensFor: DiffTokensLookup;
    lineDigits?: number;
    commentTarget?: DiffCommentTarget | null;
    commentPick?: CommentPick | null;
    commentDraft?: string;
  }>(),
  { lineDigits: 3, commentTarget: null, commentPick: null, commentDraft: '' },
);

const emit = defineEmits<{
  startComment: [target: DiffCommentTarget];
  updateCommentDraft: [value: string];
  submitComment: [];
  cancelComment: [];
}>();

const { t } = useI18n();

const session = inject(CommentSessionKey, null);
const slide = useSlide({
  kind: 'height',
  fade: true,
  enter: '--duration-slow',
  skip: (_el, phase) => phase === 'enter' && session !== null && session.shownId === session.id,
});
const boxSlide = {
  ...slide,
  onEnter(el: Element, done: () => void): void {
    const fresh = session?.shownId !== session?.id;
    slide.onEnter(el, () => {
      done();
      if (fresh) el.scrollIntoView?.({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    });
    if (session) session.shownId = session.id;
  },
  onLeave(el: Element, done: () => void): void {
    if (session && Number((el as HTMLElement).dataset.session) === session.id) done();
    else slide.onLeave(el, done);
  },
};

const unifiedRows = computed(() =>
  props.layout === 'unified'
    ? buildUnifiedRows(props.hunk, { wordHighlight: props.wordHighlight, hideWhitespace: props.hideWhitespace })
    : [],
);
const splitRows = computed(() =>
  props.layout === 'split'
    ? buildSplitRows(props.hunk, { wordHighlight: props.wordHighlight, hideWhitespace: props.hideWhitespace })
    : [],
);

const segmentCache = new WeakMap<DiffCell, DiffTextSegment[]>();
function segmentsOf(cell: DiffCell, side: DiffSide): DiffTextSegment[] {
  const tokens = props.tokensFor(side, side === 'old' ? cell.oldNo : cell.newNo);
  const cached = segmentCache.get(cell);
  if (cached && !tokens) return cached;
  const built = buildLineSegments(cell.text, tokens, cell.marks);
  if (!tokens) segmentCache.set(cell, built);
  return built;
}

function cellNo(cell: DiffCell | null, side: DiffSide): number | undefined {
  if (!cell) return undefined;
  return side === 'old' ? cell.oldNo : cell.newNo;
}

function commentOn(cell: DiffCell, side: DiffSide): void {
  if (cellNo(cell, side) !== undefined) emit('startComment', targetOf(cell, 'new'));
}

const markedKeys = computed(() => new Set(props.commentPick?.covered.map(lineKey)));

function isMarked(cell: DiffCell | null, side?: DiffSide): boolean {
  if (!cell || (side !== undefined && props.commentPick?.side !== 'both' && props.commentPick?.side !== side)) return false;
  return markedKeys.value.has(lineKey(cell));
}

const commentRangeLabel = computed(() =>
  props.commentPick && props.commentPick.covered.length > 1 ? rangeLabel(props.commentPick, t) : undefined,
);

function isCommentTarget(oldNo: number | undefined, newNo: number | undefined): boolean {
  const target = props.commentTarget;
  return !!target && target.line === (target.side === 'old' ? oldNo : newNo);
}

function commentLabel(cell: DiffCell): string {
  return cell.kind === 'del' ? t('diff.commentOnDeletedLine', { line: cell.oldNo }) : t('diff.commentOnLine', { line: cell.newNo });
}

const rowsEl = ref<HTMLElement>();
const oldBarEl = ref<HTMLElement>();
const newBarEl = ref<HTMLElement>();
const sideScroll = ref({ oldWidth: 0, newWidth: 0, oldScrollable: false, newScrollable: false });

function sideCells(side: DiffSide): HTMLElement[] {
  const root = rowsEl.value;
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>(side === 'old' ? '.cdl-code.cdl-left' : '.cdl-code:not(.cdl-left)'));
}

function measureSideScroll(): void {
  if (props.layout !== 'split' || props.wrap) return;
  const measure = (side: DiffSide): { width: number; scrollable: boolean } => {
    let width = 0;
    let client = 0;
    for (const el of sideCells(side)) {
      if (el.scrollWidth > width) width = el.scrollWidth;
      if (el.clientWidth > client) client = el.clientWidth;
    }
    return { width, scrollable: width > client + 1 };
  };
  const oldM = measure('old');
  const newM = measure('new');
  sideScroll.value = {
    oldWidth: oldM.width,
    newWidth: newM.width,
    oldScrollable: oldM.scrollable,
    newScrollable: newM.scrollable,
  };
}

function syncSideScroll(side: DiffSide, left: number, source: HTMLElement): void {
  const bar = side === 'old' ? oldBarEl.value : newBarEl.value;
  if (bar && bar !== source && Math.abs(bar.scrollLeft - left) > 0.5) bar.scrollLeft = left;
  for (const el of sideCells(side)) {
    if (el !== source && Math.abs(el.scrollLeft - left) > 0.5) el.scrollLeft = left;
  }
}

function onRowsScrollCapture(event: Event): void {
  const target = event.target;
  if (!(target instanceof HTMLElement) || !target.classList.contains('cdl-code')) return;
  syncSideScroll(target.classList.contains('cdl-left') ? 'old' : 'new', target.scrollLeft, target);
}

function onBarScroll(side: DiffSide, event: Event): void {
  const target = event.target;
  if (target instanceof HTMLElement) syncSideScroll(side, target.scrollLeft, target);
}

let rowsObserver: ResizeObserver | undefined;
onMounted(() => {
  if (typeof ResizeObserver !== 'undefined') {
    rowsObserver = new ResizeObserver(() => measureSideScroll());
    if (rowsEl.value) rowsObserver.observe(rowsEl.value);
  }
  void document.fonts?.ready.then(measureSideScroll);
  void nextTick(measureSideScroll);
});
watch(
  () => [props.layout, props.wrap, props.hunk, props.wordHighlight, props.hideWhitespace] as const,
  () => {
    if (rowsEl.value) {
      rowsObserver?.unobserve(rowsEl.value);
      rowsObserver?.observe(rowsEl.value);
    }
    void nextTick(measureSideScroll);
  },
);
onBeforeUnmount(() => rowsObserver?.disconnect());
</script>

<template>
  <div class="cdl" :class="{ 'cdl-wrap': wrap, 'cdl-split': layout === 'split' }" :style="{ '--cdl-digits': lineDigits }">
    <div ref="rowsEl" class="cdl-rows" @scroll.capture.passive="onRowsScrollCapture">
      <template v-if="layout === 'unified'">
        <template v-for="row in unifiedRows" :key="row.key">
          <div class="cdl-row" :class="[`is-${row.kind}`, { 'is-marked': isMarked(row) }]" :data-line="row.newNo ?? row.oldNo">
            <span class="cdl-gut cdl-old">{{ row.oldNo ?? '' }}</span>
            <span class="cdl-gut cdl-new">
              {{ row.newNo ?? '' }}
              <button
                v-if="(row.newNo ?? row.oldNo) !== undefined"
                type="button"
                class="cdl-plus"
                :data-pick="pickKey(row, 'unified')"
                aria-keyshortcuts="Shift+ArrowUp Shift+ArrowDown"
                :aria-label="commentLabel(row)"
                @click.stop="commentOn(row, row.kind === 'del' ? 'old' : 'new')"
              ><Icon name="plus" size="sm" /></button>
            </span>
            <span class="cdl-marker" aria-hidden="true">{{ row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : '' }}</span>
            <span class="cdl-code"><template v-for="(seg, si) in segmentsOf(row, row.kind === 'del' ? 'old' : 'new')" :key="si"><mark v-if="seg.marked" :style="{ '--cdl-token': seg.color }">{{ seg.text }}</mark><span v-else :style="{ color: seg.color }">{{ seg.text }}</span></template></span>
          </div>
          <Transition v-bind="boxSlide">
            <ChangesCommentBox
              v-if="isCommentTarget(row.oldNo, row.newNo)"
              :file-name="fileName"
              :line="commentTarget?.line ?? 0"
              :deleted="commentTarget?.side === 'old'"
              :range="commentRangeLabel"
              :draft="commentDraft"
              @update-draft="emit('updateCommentDraft', $event)"
              @submit="emit('submitComment')"
              @cancel="emit('cancelComment')"
            />
          </Transition>
        </template>
      </template>

      <template v-else>
        <template v-for="row in splitRows" :key="row.key">
          <div class="cdl-srow">
            <span class="cdl-gut" :class="[row.left ? `is-${row.left.kind}` : 'is-empty', { 'is-marked': isMarked(row.left, 'old') }]">
              {{ cellNo(row.left, 'old') ?? '' }}
              <button
                v-if="row.left && row.left.oldNo !== undefined"
                type="button"
                class="cdl-plus cdl-plus-left"
                :data-pick="pickKey(row.left, 'old')"
                aria-keyshortcuts="Shift+ArrowUp Shift+ArrowDown"
                :aria-label="commentLabel(row.left)"
                @click.stop="commentOn(row.left, 'old')"
              ><Icon name="plus" size="sm" /></button>
            </span>
            <span class="cdl-code cdl-left" :class="[row.left ? `is-${row.left.kind}` : 'is-empty', { 'is-marked': isMarked(row.left, 'old') }]" :data-line="cellNo(row.left, 'old')"><template v-if="row.left"><template v-for="(seg, si) in segmentsOf(row.left, 'old')" :key="si"><mark v-if="seg.marked" :style="{ '--cdl-token': seg.color }">{{ seg.text }}</mark><span v-else :style="{ color: seg.color }">{{ seg.text }}</span></template></template></span>
            <span class="cdl-gut cdl-right-gut" :class="[row.right ? `is-${row.right.kind}` : 'is-empty', { 'is-marked': isMarked(row.right, 'new') }]">
              {{ cellNo(row.right, 'new') ?? '' }}
              <button
                v-if="row.right && row.right.newNo !== undefined"
                type="button"
                class="cdl-plus"
                :data-pick="pickKey(row.right, 'new')"
                aria-keyshortcuts="Shift+ArrowUp Shift+ArrowDown"
                :aria-label="commentLabel(row.right)"
                @click.stop="commentOn(row.right, 'new')"
              ><Icon name="plus" size="sm" /></button>
            </span>
            <span class="cdl-code" :class="[row.right ? `is-${row.right.kind}` : 'is-empty', { 'is-marked': isMarked(row.right, 'new') }]" :data-line="cellNo(row.right, 'new')"><template v-if="row.right"><template v-for="(seg, si) in segmentsOf(row.right, 'new')" :key="si"><mark v-if="seg.marked" :style="{ '--cdl-token': seg.color }">{{ seg.text }}</mark><span v-else :style="{ color: seg.color }">{{ seg.text }}</span></template></template></span>
          </div>
          <Transition v-bind="boxSlide">
            <ChangesCommentBox
              v-if="isCommentTarget(row.left?.oldNo, row.right?.newNo)"
              class="cdl-cbox-split"
              :file-name="fileName"
              :line="commentTarget?.line ?? 0"
              :deleted="commentTarget?.side === 'old'"
              :range="commentRangeLabel"
              :draft="commentDraft"
              @update-draft="emit('updateCommentDraft', $event)"
              @submit="emit('submitComment')"
              @cancel="emit('cancelComment')"
            />
          </Transition>
        </template>
      </template>
    </div>
    <div
      v-if="layout === 'split' && !wrap && (sideScroll.oldScrollable || sideScroll.newScrollable)"
      class="cdl-hscrolls"
      aria-hidden="true"
    >
      <span />
      <div v-if="sideScroll.oldScrollable" ref="oldBarEl" class="cdl-hscroll" @scroll.passive="onBarScroll('old', $event)">
        <div class="cdl-hscroll-spacer" :style="{ width: `${sideScroll.oldWidth}px` }" />
      </div>
      <span v-else />
      <span />
      <div v-if="sideScroll.newScrollable" ref="newBarEl" class="cdl-hscroll" @scroll.passive="onBarScroll('new', $event)">
        <div class="cdl-hscroll-spacer" :style="{ width: `${sideScroll.newWidth}px` }" />
      </div>
      <span v-else />
    </div>
  </div>
</template>

<style scoped>
.cdl {
  overflow-x: auto;
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  line-height: 20px;
  --cdl-number: calc(var(--cdl-digits) * 1ch + var(--space-2));
  --cdl-lane: 24px;
}
.cdl-rows {
  min-width: max-content;
}
.cdl-wrap .cdl-rows {
  min-width: 0;
}
.cdl-split {
  overflow-x: hidden;
}
.cdl-split .cdl-rows,
.cdl-hscrolls {
  display: grid;
  grid-template-columns: repeat(2, calc(var(--cdl-number) + var(--cdl-lane)) minmax(0, 1fr));
  width: 100%;
  min-width: 0;
}
.cdl-split:not(.cdl-wrap) .cdl-code {
  overflow-x: auto;
  scrollbar-width: none;
}
.cdl-split:not(.cdl-wrap) .cdl-code::-webkit-scrollbar {
  display: none;
}
.cdl-hscroll {
  overflow-x: auto;
  overflow-y: hidden;
  height: 12px;
}
.cdl-hscroll-spacer {
  height: 1px;
}
.cdl-row {
  display: grid;
  grid-template-columns: calc(var(--cdl-number) + var(--space-1)) calc(var(--cdl-number) + var(--cdl-lane)) 16px minmax(0, 1fr);
  position: relative;
}
.cdl-gut {
  color: var(--color-text-faint);
  text-align: right;
  padding-right: var(--cdl-lane);
  user-select: none;
  font-family: var(--font-ui);
  font-variant-numeric: tabular-nums;
  position: relative;
  background: var(--color-bg);
}
.cdl-row .cdl-gut {
  position: sticky;
}
.cdl-row .cdl-old {
  left: 0;
  padding-right: 0;
}
.cdl-row .cdl-new {
  left: calc(var(--cdl-number) + var(--space-1));
}
.cdl-marker {
  user-select: none;
  color: var(--color-text-quaternary);
  text-align: center;
}
.cdl-code {
  white-space: pre;
  padding-right: 16px;
  min-width: 0;
}
.cdl-wrap .cdl-code {
  white-space: pre-wrap;
  word-break: break-word;
}
.cdl-row.is-add,
.cdl-code.is-add {
  background: var(--color-diff-add-bg);
}
.cdl-row.is-add .cdl-gut,
.cdl-gut.is-add {
  background: linear-gradient(color-mix(in srgb, var(--color-diff-add-bg) 82%, transparent) 0 0), var(--color-bg);
}
.cdl-row.is-add .cdl-marker {
  color: var(--color-diff-add-fg);
}
.cdl-row.is-del,
.cdl-code.is-del {
  background: var(--color-diff-del-bg);
}
.cdl-row.is-del .cdl-gut,
.cdl-gut.is-del {
  background: linear-gradient(color-mix(in srgb, var(--color-diff-del-bg) 82%, transparent) 0 0), var(--color-bg);
}
.cdl-row.is-del .cdl-marker {
  color: var(--color-diff-del-fg);
}
.cdl-code mark {
  background: color-mix(in srgb, var(--color-diff-add-fg) 22%, transparent);
  color: color-mix(in srgb, var(--cdl-token, var(--color-text-strong)) 58%, var(--color-text-strong));
  border-radius: 2px;
  padding: 0 1px;
  margin: 0 -1px;
}
.cdl-code.is-del mark,
.cdl-row.is-del .cdl-code mark {
  background: color-mix(in srgb, var(--color-diff-del-fg) 22%, transparent);
}
.cdl-plus {
  position: absolute;
  right: 2px;
  top: 1px;
  width: 18px;
  height: 18px;
  border: none;
  border-radius: var(--radius-xs);
  background: var(--color-accent);
  color: var(--color-text-on-accent);
  display: inline-grid;
  place-items: center;
  padding: 0;
  cursor: pointer;
  opacity: 0;
  z-index: 3;
}
.cdl-plus:hover {
  background: var(--color-accent-hover);
}
.cdl-row:hover .cdl-plus,
.cdl-srow .cdl-gut:hover .cdl-plus,
.cdl-srow .cdl-gut:has(+ .cdl-code:hover) .cdl-plus,
.cdl-plus:focus-visible {
  opacity: 1;
}
.cp-list[data-picking] .cdl-gut .cdl-plus {
  opacity: 0;
}
.cp-list .cdl-gut[data-pick-head] .cdl-plus {
  opacity: 1;
}
.cp-list[data-picking] .cdl-code {
  user-select: none;
}
.cdl :is(.is-marked, [data-marking]):is(.cdl-gut, .cdl-code),
.cdl .cdl-row:is(.is-marked, [data-marking]) > * {
  box-shadow: inset 0 0 0 100vmax color-mix(in srgb, var(--color-accent) 18%, transparent);
}
.cdl-srow {
  display: grid;
  grid-column: 1 / -1;
  grid-template-columns: subgrid;
}
.cdl-srow .cdl-code {
  padding-left: 2px;
}
.cdl-srow .cdl-left {
  border-right: 1px solid var(--color-line);
}
.cdl-split .cdl-rows {
  background: repeating-linear-gradient(135deg, var(--color-bg) 0 5px, var(--color-surface) 5px 6px);
}
.cdl-srow .is-context,
.cdl-cbox-split {
  background: var(--color-bg);
}
.cdl-srow .cdl-code.is-add {
  background: linear-gradient(var(--color-diff-add-bg) 0 0), var(--color-bg);
}
.cdl-srow .cdl-code.is-del {
  background: linear-gradient(var(--color-diff-del-bg) 0 0), var(--color-bg);
}
.cdl-srow .is-empty {
  background: none;
}
.cdl-cbox-split {
  grid-column: 1 / -1;
}
@media (prefers-reduced-motion: no-preference) {
  .cdl-plus {
    transition: opacity var(--duration-fast) var(--ease-out);
  }
}
</style>
