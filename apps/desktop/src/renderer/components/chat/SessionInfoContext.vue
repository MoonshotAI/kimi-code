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
const expanded = ref(true);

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
  <section class="si-context si-section" :class="{ 'is-collapsed': !expanded }">
    <button class="sic-heading si-heading" type="button" :aria-expanded="expanded" @click="expanded = !expanded">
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

<style scoped src="../../features/lib/session-info-heading.css"></style>
