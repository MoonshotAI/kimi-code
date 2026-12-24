<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon } from '../../ui';
import {
  ContextSummaryBody,
  resolveContextUsageParts,
  type CompactPhase,
} from '../../features/support';
import type { SessionContextInfoState } from '../../client/stores';
import { STORAGE_KEYS, safeGetJson, safeSetJson } from '../../core/lib/storage';

const props = withDefaults(defineProps<{
  state?: SessionContextInfoState;
  ctxUsed?: number;
  ctxMax?: number;
  loopControl?: unknown;
  canCompact?: boolean;
  compactPhase?: CompactPhase;
}>(), {
  canCompact: false,
  compactPhase: 'idle',
});

const emit = defineEmits<{
  compact: [];
  cancelCompact: [];
}>();

const { t } = useI18n();
const savedExpanded = safeGetJson<unknown>(STORAGE_KEYS.sessionInfoContextExpanded);
const expanded = ref(typeof savedExpanded === 'boolean' ? savedExpanded : true);

function toggleExpanded(): void {
  expanded.value = !expanded.value;
  safeSetJson(STORAGE_KEYS.sessionInfoContextExpanded, expanded.value);
}

const snapshot = computed(() => props.state?.value ?? null);
const loading = computed(() => props.state?.status === 'loading');
const error = computed(() => props.state?.status === 'error' ? props.state.message : '');

const usageParts = computed(() =>
  resolveContextUsageParts(snapshot.value, props.ctxUsed, props.ctxMax, props.loopControl, {
    used: (n) => t('inspector.usedAmount', { n }),
    usedShare: (pct) => t('inspector.usedShare', { pct }),
    total: (n) => t('inspector.totalAmount', { n }),
  }),
);
</script>

<template>
  <section class="si-context" :class="{ 'is-collapsed': !expanded }">
    <button class="sic-heading si-heading" type="button" :aria-expanded="expanded" @click="toggleExpanded">
      <span class="sic-title">{{ t('inspector.title') }}</span>
      <span v-if="usageParts" class="sic-usage">
        <span>{{ usageParts.used }}</span>
        <span v-if="usageParts.detail">{{ usageParts.detail }}</span>
      </span>
      <Icon class="sic-chevron" :class="{ collapsed: !expanded }" name="chevron-down" size="sm" />
    </button>

    <ContextSummaryBody
      v-if="expanded"
      :snapshot="snapshot"
      :ctx-used="ctxUsed"
      :ctx-max="ctxMax"
      :loop-control="loopControl"
      :loading="loading"
      :error="error"
      :can-compact="canCompact"
      :compact-phase="compactPhase"
      @compact="emit('compact')"
      @cancel-compact="emit('cancelCompact')"
    />
  </section>
</template>

<style scoped src="./session-info-heading.css"></style>
<style scoped>
.si-context {
  position: relative;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-4) var(--space-4);
}
.si-context.is-collapsed {
  padding-bottom: var(--space-3);
}
.sic-heading {
  width: 100%;
  border-radius: var(--radius-xs);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
}
.sic-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sic-usage {
  flex: none;
  color: var(--color-text-muted);
  font-weight: var(--weight-regular);
  font-variant-numeric: proportional-nums;
  white-space: nowrap;
}
.sic-chevron {
  flex: none;
  color: var(--color-text-faint);
  transition: transform var(--duration-fast) var(--ease-out);
}
.sic-chevron.collapsed {
  transform: rotate(-90deg);
}
</style>
