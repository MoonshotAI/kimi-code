<script lang="ts">
import type { SessionContextGroup, SessionContextSummary } from '@moonshot-ai/app-core/api';
import { formatTokenEstimate, formatTokens, formatTokenShare } from '@moonshot-ai/app-core/lib';

const DEFAULT_COMPACTION_TRIGGER_RATIO = 0.85;
const DEFAULT_RESERVED_CONTEXT_SIZE = 50_000;

export interface ContextUsageParts {
  used: string;
  detail?: string;
}

export interface ContextWindowCapacity {
  used: number;
  max: number;
  freeSpace: number;
  autoCompactBuffer: number;
}

export function resolveContextUsageParts(
  snapshot: SessionContextSummary | null | undefined,
  ctxUsed: number | undefined,
  ctxMax: number | undefined,
  loopControl: unknown,
  labels: {
    used: (amount: string) => string;
    usedShare: (share: string) => string;
    total: (amount: string) => string;
  },
): ContextUsageParts | null {
  const usedTokens = snapshot?.tokens.used ?? ctxUsed ?? 0;
  const capacity = resolveContextWindowCapacity(snapshot, ctxUsed, ctxMax, loopControl);
  if (capacity === null && usedTokens <= 0 && !snapshot) return null;
  if (capacity === null) return { used: labels.used(formatTokens(usedTokens)) };
  const share = Math.min(100, Math.max(0, Math.ceil((usedTokens / capacity.max) * 100)));
  return {
    used: labels.usedShare(`${share}%`),
    detail: labels.total(formatTokens(capacity.max)),
  };
}

export function resolveContextWindowCapacity(
  snapshot: SessionContextSummary | null | undefined,
  ctxUsed: number | undefined,
  ctxMax: number | undefined,
  loopControl?: unknown,
): ContextWindowCapacity | null {
  const max = snapshot?.tokens.max ?? ctxMax ?? 0;
  if (max <= 0) return null;
  const groupSum = (snapshot?.groups ?? []).reduce(
    (sum, group) => sum + Math.max(0, group.tokens),
    0,
  );
  const used = Math.max(0, snapshot?.tokens.used ?? ctxUsed ?? groupSum);

  const lc =
    loopControl && typeof loopControl === 'object' && !Array.isArray(loopControl)
      ? (loopControl as Record<string, unknown>)
      : undefined;
  const rawRatio = lc?.['compaction_trigger_ratio'] ?? lc?.['compactionTriggerRatio'];
  const triggerRatio =
    typeof rawRatio === 'number' && Number.isFinite(rawRatio) && rawRatio >= 0.5 && rawRatio <= 0.99
      ? rawRatio
      : DEFAULT_COMPACTION_TRIGGER_RATIO;
  const rawReserved = lc?.['reserved_context_size'] ?? lc?.['reservedContextSize'];
  const reservedSize =
    typeof rawReserved === 'number' && Number.isFinite(rawReserved) && rawReserved >= 0
      ? Math.floor(rawReserved)
      : DEFAULT_RESERVED_CONTEXT_SIZE;

  const ratioThreshold = Math.ceil(max * triggerRatio);
  const reservedThreshold = reservedSize > 0 && reservedSize < max ? max - reservedSize : max;
  const autoCompactThreshold = Math.min(ratioThreshold, reservedThreshold);
  const autoCompactBuffer = Math.max(0, max - autoCompactThreshold);
  const freeSpace = Math.max(0, autoCompactThreshold - used);

  return {
    used,
    max,
    freeSpace,
    autoCompactBuffer,
  };
}
</script>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Tooltip } from '@moonshot-ai/app-ui';

const props = withDefaults(defineProps<{
  snapshot: SessionContextSummary | null;
  ctxUsed?: number;
  ctxMax?: number;
  loopControl?: unknown;
  size?: 'compact' | 'expanded';
  selectedRoles?: readonly string[];
}>(), {
  size: 'compact',
});

const emit = defineEmits<{
  toggle: [role: string];
}>();

const { t, te } = useI18n();

const selectable = computed(() => props.selectedRoles !== undefined);
const filtering = computed(() => (props.selectedRoles?.length ?? 0) > 0);
const maxTokens = computed(() => props.snapshot?.tokens.max ?? props.ctxMax ?? 0);

function groupCountLabel(group: SessionContextGroup): string {
  const countKey = `inspector.compositionCount.${group.role}`;
  return t(te(countKey) ? countKey : 'inspector.compositionCount.unknown', {
    n: group.count.toLocaleString(),
  });
}

const rows = computed(() => {
  const groups = (props.snapshot?.groups ?? []).filter((group) => group.tokens > 0);
  const scale = maxTokens.value > 0
    ? maxTokens.value
    : groups.reduce((sum, group) => sum + group.tokens, 0);
  return groups.map((group) => {
    const name = t(`inspector.role.${group.role}`, group.role);
    const tokens = formatTokenEstimate(group.tokens);
    return {
      role: group.role,
      name,
      count: groupCountLabel(group),
      tokens,
      share: maxTokens.value > 0 ? formatTokenShare(group.tokens, maxTokens.value) : '',
      width: `${(group.tokens / scale) * 100}%`,
      label: `${name} · ${tokens}`,
      selected: props.selectedRoles?.includes(group.role) ?? false,
    };
  });
});

const capacityInfo = computed(() => {
  const cap = resolveContextWindowCapacity(
    props.snapshot,
    props.ctxUsed,
    props.ctxMax,
    props.loopControl,
  );
  if (!cap) return null;

  const groupSum = (props.snapshot?.groups ?? []).reduce(
    (sum, group) => sum + Math.max(0, group.tokens),
    0,
  );
  const unallocated = Math.max(0, cap.max - Math.max(cap.used, groupSum));
  const barBufferTokens = Math.min(cap.autoCompactBuffer, unallocated);
  const barFreeTokens = Math.max(0, unallocated - barBufferTokens);

  const freeTokensLabel = cap.freeSpace > 0 ? formatTokenEstimate(cap.freeSpace) : '0';
  const freeShareLabel = formatTokenShare(cap.freeSpace, cap.max);
  const freeName = t('inspector.freeSpace');

  const bufferTokensLabel =
    cap.autoCompactBuffer > 0 ? formatTokenEstimate(cap.autoCompactBuffer) : '0';
  const bufferShareLabel = formatTokenShare(cap.autoCompactBuffer, cap.max);
  const bufferName = t('inspector.autoCompactBuffer');

  return {
    barFreeTokens,
    barBufferTokens,
    barBufferWidth:
      barFreeTokens > 0
        ? `${(barBufferTokens / cap.max) * 100}%`
        : undefined,
    free: {
      key: 'free' as const,
      name: freeName,
      hint: t('inspector.freeSpaceHint'),
      tokens: freeTokensLabel,
      share: freeShareLabel,
      barLabel: `${freeName} · ${freeTokensLabel}`,
    },
    buffer: {
      key: 'buffer' as const,
      name: bufferName,
      hint: t('inspector.autoCompactBufferHint'),
      tokens: bufferTokensLabel,
      share: bufferShareLabel,
      barLabel: `${bufferName} · ${bufferTokensLabel}`,
      visible: cap.autoCompactBuffer > 0,
    },
  };
});
</script>

<template>
  <div v-if="snapshot" class="ctx-composition" :class="`is-${size}`">
    <div class="ctx-composition-bar" :aria-label="t('inspector.composition')">
      <Tooltip v-for="row in rows" :key="row.role" :text="row.label">
        <button
          v-if="selectable"
          type="button"
          class="ctx-composition-seg"
          :class="{ dimmed: filtering && !row.selected }"
          :data-context-role="row.role"
          :style="{ width: row.width }"
          :aria-label="row.label"
          :aria-pressed="row.selected"
          @click="emit('toggle', row.role)"
        />
        <span v-else class="ctx-composition-seg" :data-context-role="row.role" :style="{ width: row.width }" />
      </Tooltip>
      <template v-if="capacityInfo">
        <Tooltip v-if="capacityInfo.barFreeTokens > 0" :text="capacityInfo.free.barLabel">
          <span class="ctx-composition-free" />
        </Tooltip>
        <Tooltip v-if="capacityInfo.barBufferTokens > 0" :text="capacityInfo.buffer.barLabel">
          <span
            class="ctx-composition-buffer"
            :class="{ 'is-fill': capacityInfo.barFreeTokens <= 0 }"
            :style="capacityInfo.barBufferWidth ? { width: capacityInfo.barBufferWidth } : undefined"
          />
        </Tooltip>
      </template>
      <span v-else class="ctx-composition-free" />
    </div>
    <div v-if="rows.length > 0" class="ctx-role-list">
      <template v-if="selectable">
        <Tooltip v-for="row in rows" :key="row.role" :text="row.count">
          <button
            type="button"
            class="ctx-role-row ctx-role-toggle"
            :class="{ selected: row.selected, muted: filtering && !row.selected }"
            :data-context-role="row.role"
            :aria-pressed="row.selected"
            @click="emit('toggle', row.role)"
          >
            <span class="ctx-role-marker" />
            <span class="ctx-role-name">{{ row.name }}</span>
            <span class="ctx-role-tokens">{{ row.tokens }}</span>
            <span v-if="row.share" class="ctx-role-share">{{ row.share }}</span>
          </button>
        </Tooltip>
      </template>
      <template v-else>
        <div v-for="row in rows" :key="row.role" class="ctx-role-row" :data-context-role="row.role">
          <span class="ctx-role-marker" />
          <Tooltip :text="row.count">
            <span class="ctx-role-name" tabindex="0">{{ row.name }}</span>
          </Tooltip>
          <span class="ctx-role-tokens">{{ row.tokens }}</span>
          <span v-if="row.share" class="ctx-role-share">{{ row.share }}</span>
        </div>
      </template>
    </div>
    <div
      v-if="capacityInfo"
      class="ctx-capacity-list"
      :class="{ 'has-roles': rows.length > 0 }"
    >
      <div class="ctx-capacity-row" data-capacity-kind="free">
        <span class="ctx-capacity-marker is-free" aria-hidden="true" />
        <Tooltip :text="capacityInfo.free.hint">
          <span class="ctx-capacity-name" tabindex="0">{{ capacityInfo.free.name }}</span>
        </Tooltip>
        <span class="ctx-capacity-tokens">{{ capacityInfo.free.tokens }}</span>
        <span class="ctx-capacity-share">{{ capacityInfo.free.share }}</span>
      </div>
      <div
        v-if="capacityInfo.buffer.visible"
        class="ctx-capacity-row"
        data-capacity-kind="buffer"
      >
        <span class="ctx-capacity-marker is-buffer" aria-hidden="true" />
        <Tooltip :text="capacityInfo.buffer.hint">
          <span class="ctx-capacity-name" tabindex="0">{{ capacityInfo.buffer.name }}</span>
        </Tooltip>
        <span class="ctx-capacity-tokens">{{ capacityInfo.buffer.tokens }}</span>
        <span class="ctx-capacity-share">{{ capacityInfo.buffer.share }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ctx-composition {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  font-family: var(--font-ui);
}

.ctx-composition-bar {
  display: flex;
  gap: 1px;
  height: var(--space-1-5);
  overflow: hidden;
}
.ctx-composition-seg,
.ctx-composition-free,
.ctx-composition-buffer {
  display: block;
  height: 100%;
  border-radius: 1px;
}
.ctx-composition-seg {
  flex: none;
  min-width: var(--space-1);
  padding: 0;
  border: 0;
  background: var(--context-color, var(--color-text-faint));
  transition: width var(--duration-fast) var(--ease-out);
}
@media (prefers-reduced-motion: reduce) {
  .ctx-composition-seg { transition: none; }
}
.ctx-composition-free {
  flex: 1;
  min-width: 0;
  background: var(--color-fill-2);
}
.ctx-composition-buffer {
  flex: none;
  min-width: 2px;
  background: repeating-linear-gradient(
    -45deg,
    color-mix(in srgb, var(--color-text) 16%, var(--color-fill-2)) 0 2px,
    var(--color-fill-2) 2px 4.5px
  );
}
.ctx-composition-buffer.is-fill {
  flex: 1;
  min-width: 0;
}
.is-expanded .ctx-composition-bar {
  height: var(--space-3);
}
.is-expanded .ctx-composition-seg,
.is-expanded .ctx-composition-free,
.is-expanded .ctx-composition-buffer {
  border-radius: var(--radius-context-segment);
}
button.ctx-composition-seg {
  cursor: pointer;
}
button.ctx-composition-seg:hover {
  opacity: 0.8;
}
.ctx-composition-seg.dimmed {
  opacity: 0.25;
}

.ctx-role-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.ctx-role-row {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  font-size: var(--text-xs);
  white-space: nowrap;
  font-variant-numeric: proportional-nums;
}
.ctx-role-toggle {
  width: calc(100% + var(--space-2));
  margin: 0 calc(-1 * var(--space-1));
  padding: var(--space-05) var(--space-1);
  border: 0;
  border-radius: var(--radius-xs);
  background: transparent;
  color: inherit;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}
.ctx-role-toggle:hover {
  background: var(--color-hover);
}
.ctx-role-toggle.selected {
  background: var(--color-selected);
}
.ctx-role-toggle.muted {
  opacity: 0.4;
}
.ctx-role-toggle.muted .ctx-role-marker {
  background: transparent;
  box-shadow: inset 0 0 0 var(--p-hairline) var(--context-color, var(--color-text-faint));
}
.ctx-role-marker {
  width: var(--space-2);
  height: var(--space-2);
  border-radius: var(--radius-context-segment);
  background: var(--context-color, var(--color-text-faint));
  flex: none;
}
.ctx-role-name {
  color: var(--color-text);
  cursor: default;
  border-radius: var(--radius-xs);
}
.ctx-role-toggle .ctx-role-name {
  cursor: inherit;
}
.ctx-role-name:focus-visible,
.ctx-capacity-name:focus-visible,
.ctx-role-toggle:focus-visible,
button.ctx-composition-seg:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.ctx-role-tokens,
.ctx-capacity-tokens {
  margin-left: auto;
  color: var(--color-text-muted);
}
.ctx-role-share,
.ctx-capacity-share {
  width: 40px;
  flex: none;
  text-align: right;
  color: var(--color-text);
}

.ctx-capacity-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.ctx-capacity-list.has-roles {
  padding-top: var(--space-1-5);
  border-top: var(--p-hairline) solid var(--color-line);
}
.ctx-capacity-row {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  font-size: var(--text-xs);
  white-space: nowrap;
  font-variant-numeric: proportional-nums;
}
.ctx-capacity-marker {
  width: var(--space-2);
  height: var(--space-2);
  border-radius: var(--radius-context-segment);
  flex: none;
}
.ctx-capacity-marker.is-free {
  background: var(--color-fill-2);
  box-shadow: inset 0 0 0 var(--p-hairline) var(--color-line-strong);
}
.ctx-capacity-marker.is-buffer {
  background: repeating-linear-gradient(
    -45deg,
    color-mix(in srgb, var(--color-text) 20%, var(--color-fill-2)) 0 1.75px,
    var(--color-fill-2) 1.75px 3.75px
  );
  box-shadow: inset 0 0 0 var(--p-hairline) var(--color-line-strong);
}
.ctx-capacity-name {
  color: var(--color-text-muted);
  cursor: default;
  border-radius: var(--radius-xs);
}
.ctx-capacity-share {
  color: var(--color-text-muted);
}
</style>
