<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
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

export interface DiffCommentTarget {
  hunkId: string;
  line: number;
  side: DiffSide;
}

const props = withDefaults(
  defineProps<{
    hunk: ChangeHunk;
    fileName: string;
    layout: DiffLayout;
    wrap: boolean;
    wordHighlight: boolean;
    hideWhitespace: boolean;
    tokensFor: DiffTokensLookup;
    commentTarget?: DiffCommentTarget | null;
    commentDraft?: string;
  }>(),
  { commentTarget: null, commentDraft: '' },
);

const emit = defineEmits<{
  startComment: [target: DiffCommentTarget];
  updateCommentDraft: [value: string];
  submitComment: [];
  cancelComment: [];
}>();

const { t } = useI18n();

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
  const built = buildLineSegments(cell.text, tokens, cell.mark);
  if (!tokens) segmentCache.set(cell, built);
  return built;
}

function cellNo(cell: DiffCell | null, side: DiffSide): number | undefined {
  if (!cell) return undefined;
  return side === 'old' ? cell.oldNo : cell.newNo;
}

function commentOn(cell: DiffCell, side: DiffSide): void {
  const line = side === 'old' ? cell.oldNo : cell.newNo;
  if (line === undefined) return;
  emit('startComment', { hunkId: props.hunk.id, line, side });
}

function isCommentTarget(side: DiffSide, lineNo: number | undefined): boolean {
  const target = props.commentTarget;
  return (
    target !== null &&
    target !== undefined &&
    target.hunkId === props.hunk.id &&
    target.side === side &&
    target.line === lineNo
  );
}
</script>

<template>
  <div class="cdl" :class="{ 'cdl-wrap': wrap, 'cdl-split': layout === 'split' }" data-quote-display-lines>
    <div class="cdl-rows">
      <template v-if="layout === 'unified'">
        <template v-for="row in unifiedRows" :key="row.key">
          <div class="cdl-row" :class="`is-${row.kind}`" :data-line="row.newNo ?? row.oldNo">
            <span class="cdl-gut cdl-old">{{ row.oldNo ?? '' }}</span>
            <span class="cdl-gut cdl-new">
              {{ row.newNo ?? '' }}
              <button
                v-if="(row.newNo ?? row.oldNo) !== undefined"
                type="button"
                class="cdl-plus"
                :aria-label="t('diff.commentOnLine', { line: row.newNo ?? row.oldNo })"
                @click.stop="commentOn(row, row.kind === 'del' ? 'old' : 'new')"
              >+</button>
            </span>
            <span class="cdl-marker" aria-hidden="true">{{ row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : '' }}</span>
            <span class="cdl-code"><template v-for="(seg, si) in segmentsOf(row, row.kind === 'del' ? 'old' : 'new')" :key="si"><mark v-if="seg.marked" :style="{ color: seg.color }">{{ seg.text }}</mark><span v-else :style="{ color: seg.color }">{{ seg.text }}</span></template></span>
          </div>
          <ChangesCommentBox
            v-if="isCommentTarget(row.kind === 'del' ? 'old' : 'new', row.kind === 'del' ? row.oldNo : row.newNo)"
            :file-name="fileName"
            :line="commentTarget?.line ?? 0"
            :draft="commentDraft"
            @update-draft="emit('updateCommentDraft', $event)"
            @submit="emit('submitComment')"
            @cancel="emit('cancelComment')"
          />
        </template>
      </template>

      <template v-else>
        <template v-for="row in splitRows" :key="row.key">
          <div class="cdl-srow" :data-line="cellNo(row.right, 'new') ?? cellNo(row.left, 'old')">
            <span class="cdl-gut" :class="row.left ? `is-${row.left.kind}` : 'is-empty'">
              {{ cellNo(row.left, 'old') ?? '' }}
              <button
                v-if="row.left && row.left.oldNo !== undefined"
                type="button"
                class="cdl-plus cdl-plus-left"
                :aria-label="t('diff.commentOnLine', { line: row.left.oldNo })"
                @click.stop="commentOn(row.left, 'old')"
              >+</button>
            </span>
            <span class="cdl-code cdl-left" :class="row.left ? `is-${row.left.kind}` : 'is-empty'"><template v-if="row.left"><template v-for="(seg, si) in segmentsOf(row.left, 'old')" :key="si"><mark v-if="seg.marked" :style="{ color: seg.color }">{{ seg.text }}</mark><span v-else :style="{ color: seg.color }">{{ seg.text }}</span></template></template></span>
            <span class="cdl-gut cdl-right-gut" :class="row.right ? `is-${row.right.kind}` : 'is-empty'">
              {{ cellNo(row.right, 'new') ?? '' }}
              <button
                v-if="row.right && row.right.newNo !== undefined"
                type="button"
                class="cdl-plus"
                :aria-label="t('diff.commentOnLine', { line: row.right.newNo })"
                @click.stop="commentOn(row.right, 'new')"
              >+</button>
            </span>
            <span class="cdl-code" :class="row.right ? `is-${row.right.kind}` : 'is-empty'"><template v-if="row.right"><template v-for="(seg, si) in segmentsOf(row.right, 'new')" :key="si"><mark v-if="seg.marked" :style="{ color: seg.color }">{{ seg.text }}</mark><span v-else :style="{ color: seg.color }">{{ seg.text }}</span></template></template></span>
          </div>
          <ChangesCommentBox
            v-if="isCommentTarget('old', cellNo(row.left, 'old')) || isCommentTarget('new', cellNo(row.right, 'new'))"
            class="cdl-cbox-split"
            :file-name="fileName"
            :line="commentTarget?.line ?? 0"
            :draft="commentDraft"
            @update-draft="emit('updateCommentDraft', $event)"
            @submit="emit('submitComment')"
            @cancel="emit('cancelComment')"
          />
        </template>
      </template>
    </div>
  </div>
</template>

<style scoped>
.cdl {
  overflow-x: auto;
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  line-height: 20px;
}
.cdl-rows {
  min-width: max-content;
}
.cdl-wrap .cdl-rows,
.cdl-split .cdl-rows {
  min-width: 0;
}
.cdl-row {
  display: grid;
  grid-template-columns: 40px 40px 18px minmax(0, 1fr);
  position: relative;
}
.cdl-gut {
  color: var(--color-text-quaternary);
  text-align: right;
  padding-right: 8px;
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
}
.cdl-row .cdl-new {
  left: 40px;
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
.cdl-wrap .cdl-code,
.cdl-split .cdl-code {
  white-space: pre-wrap;
  word-break: break-word;
}
.cdl-row.is-add,
.cdl-code.is-add {
  background: var(--color-diff-add-bg);
}
.cdl-row.is-add .cdl-gut,
.cdl-gut.is-add {
  background: color-mix(in srgb, var(--color-diff-add-bg) 82%, var(--color-bg));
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
  background: color-mix(in srgb, var(--color-diff-del-bg) 82%, var(--color-bg));
}
.cdl-row.is-del .cdl-marker {
  color: var(--color-diff-del-fg);
}
.cdl-code mark {
  background: color-mix(in srgb, var(--color-diff-add-fg) 28%, transparent);
  border-radius: 2px;
  padding: 0 1px;
  margin: 0 -1px;
}
.cdl-code.is-del mark,
.cdl-row.is-del .cdl-code mark {
  background: color-mix(in srgb, var(--color-diff-del-fg) 28%, transparent);
}
.cdl-plus {
  position: absolute;
  right: -10px;
  top: 2px;
  width: 18px;
  height: 16px;
  border: none;
  border-radius: var(--radius-xs);
  background: var(--color-accent);
  color: var(--star, white);
  font-family: var(--font-ui);
  font-size: 13px;
  font-weight: 600;
  line-height: 15px;
  text-align: center;
  padding: 0;
  cursor: pointer;
  opacity: 0;
  z-index: 3;
}
.cdl-plus-left {
  right: auto;
  left: -8px;
}
.cdl-row:hover .cdl-plus,
.cdl-srow:hover .cdl-plus,
.cdl-plus:focus-visible {
  opacity: 1;
}
.cdl-srow {
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr) 40px minmax(0, 1fr);
}
.cdl-srow .cdl-code {
  padding-left: 6px;
}
.cdl-srow .cdl-left {
  border-right: var(--p-hairline) solid var(--color-line);
}
.cdl-srow .is-empty {
  background: repeating-linear-gradient(-45deg, transparent 0 5px, var(--color-surface) 5px 6px);
}
.cdl-cbox-split {
  margin-left: 12px;
}
@media (prefers-reduced-motion: no-preference) {
  .cdl-plus {
    transition: opacity var(--duration-fast) var(--ease-out);
  }
}
</style>
