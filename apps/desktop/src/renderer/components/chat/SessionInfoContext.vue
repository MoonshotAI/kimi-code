<script setup lang="ts">
import { computed, inject, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon } from '@moonshot-ai/app-ui';
import {
  ContextSummaryBody,
  resolveContextUsageParts,
  type CompactPhase,
} from '@moonshot-ai/app-components/support';
import { panelApiKey } from '@moonshot-ai/app-client/panel';
import type { SessionContextInfoState } from '@moonshot-ai/app-client/stores';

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
}>();

const { t } = useI18n();
const panelApi = inject(panelApiKey, undefined);
const expanded = ref(true);

const snapshot = computed(() => props.state?.value ?? null);
const loading = computed(() => props.state?.status === 'loading');
const error = computed(() => props.state?.status === 'error' ? props.state.message : '');
const canOpenDetail = computed(() => Boolean(panelApi?.openContext));

const usageParts = computed(() =>
  resolveContextUsageParts(snapshot.value, props.ctxUsed, props.ctxMax, {
    used: (n) => t('inspector.usedAmount', { n }),
    remaining: (n) => t('inspector.remainingAmount', { n }),
  }),
);
</script>

<template>
  <section class="si-context" :class="{ 'is-collapsed': !expanded }">
    <button class="sic-heading" type="button" :aria-expanded="expanded" @click="expanded = !expanded">
      <span class="sic-title">{{ t('inspector.title') }}</span>
      <span v-if="usageParts" class="sic-usage">
        <span>{{ usageParts.used }}</span>
        <span v-if="usageParts.remaining" class="sic-usage-faint"> / {{ usageParts.remaining }}</span>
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
      :can-open-detail="canOpenDetail"
      @compact="emit('compact')"
      @open-detail="panelApi?.openContext?.()"
    />
  </section>
</template>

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
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  min-width: 0;
  min-height: 32px;
  padding: 0;
  border: 0;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  text-align: left;
  cursor: pointer;
}
.sic-heading:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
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
.sic-usage-faint {
  color: var(--color-text-faint);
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
