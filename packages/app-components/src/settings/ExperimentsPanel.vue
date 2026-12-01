<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { configStore } from '@moonshot-ai/app-client/stores';
import { Badge, Button, Field, Input, NumberInput, Select, Spinner, Switch } from '@moonshot-ai/app-ui';

const { t } = useI18n();
const store = configStore();

const optimizerEffort = ref('medium');
const optimizerTimeout = ref<number>(15000);
const savingOptimizer = ref(false);

const effortOptions = [
  { value: 'off', label: 'off' },
  { value: 'low', label: 'low' },
  { value: 'medium', label: 'medium' },
  { value: 'high', label: 'high' },
];

const experiments = computed(() => store.experiments);

watch(
  () => store.config?.promptOptimizer,
  (po) => {
    optimizerEffort.value = po?.effort ?? 'medium';
    optimizerTimeout.value = po?.timeoutMs ?? 15000;
  },
  { immediate: true },
);

onMounted(() => {
  void store.refreshExperiments();
});

async function toggleFlag(id: string, next: boolean): Promise<void> {
  await store.setExperimentFlag(id, next);
}

async function saveOptimizer(): Promise<void> {
  savingOptimizer.value = true;
  try {
    await store.setPromptOptimizerConfig({
      effort: optimizerEffort.value.trim() || undefined,
      timeoutMs: optimizerTimeout.value > 0 ? optimizerTimeout.value : undefined,
    });
  } finally {
    savingOptimizer.value = false;
  }
}
</script>

<template>
  <div class="exp-panel">
    <div class="exp-panel__section">
      <div class="exp-panel__head">
        <div>
          <h4 class="exp-panel__title">{{ t('settings.experimentsPanel.allFlagsTitle') }}</h4>
          <p class="exp-panel__hint">{{ t('settings.experimentsPanel.allFlagsHint') }}</p>
        </div>
        <Button variant="secondary" size="sm" :disabled="store.experimentsLoading" @click="store.refreshExperiments()">
          {{ t('settings.mcp.refresh') }}
        </Button>
      </div>
      <div v-if="store.experimentsLoading && experiments.length === 0" class="exp-panel__loading">
        <Spinner />
      </div>
      <div v-else class="exp-panel__list">
        <div v-for="flag in experiments" :key="flag.id" class="exp-panel__row">
          <div class="exp-panel__info">
            <div class="exp-panel__name-row">
              <span class="exp-panel__name">{{ flag.title || flag.id }}</span>
              <code class="exp-panel__id">{{ flag.id }}</code>
              <Badge>{{ t('settings.experimentsPanel.sourceLabel', { source: flag.source }) }}</Badge>
            </div>
            <p class="exp-panel__desc">{{ flag.description }}</p>
          </div>
          <Switch
            :model-value="flag.enabled"
            :disabled="flag.source === 'env' || flag.source === 'master-env'"
            @update:model-value="(val: boolean) => toggleFlag(flag.id, val)"
          />
        </div>
      </div>
    </div>

    <div class="exp-panel__section exp-panel__optimizer">
      <h4 class="exp-panel__title">{{ t('settings.experimentsPanel.promptOptimizerTitle') }}</h4>
      <p class="exp-panel__hint">{{ t('settings.experimentsPanel.promptOptimizerHint') }}</p>
      <div class="exp-panel__opt-grid">
        <Field :label="t('settings.experimentsPanel.effortLabel')">
          <Select v-model="optimizerEffort" :options="effortOptions" />
        </Field>
        <Field :label="t('settings.experimentsPanel.timeoutLabel')">
          <NumberInput v-model="optimizerTimeout" :min="1000" :max="120000" :step="1000" />
        </Field>
      </div>
      <div class="exp-panel__opt-actions">
        <Button variant="primary" size="sm" :disabled="savingOptimizer" @click="saveOptimizer">
          {{ t('settings.experimentsPanel.saveOptimizer') }}
        </Button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.exp-panel {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  margin-top: var(--space-3);
}
.exp-panel__section {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.exp-panel__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-2);
}
.exp-panel__title {
  margin: 0;
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
}
.exp-panel__hint {
  margin: var(--space-1) 0 0;
  font-size: var(--text-xs);
  color: var(--color-text-muted);
}
.exp-panel__loading {
  display: flex;
  justify-content: center;
  padding: var(--space-4);
}
.exp-panel__list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.exp-panel__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}
.exp-panel__info {
  min-width: 0;
  flex: 1 1 auto;
}
.exp-panel__name-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.exp-panel__name {
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
}
.exp-panel__id {
  font-size: var(--text-xs);
  color: var(--color-text-muted);
}
.exp-panel__desc {
  margin: var(--space-1) 0 0;
  font-size: var(--text-xs);
  color: var(--color-text-muted);
}
.exp-panel__optimizer {
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}
.exp-panel__opt-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: var(--space-3);
}
.exp-panel__opt-actions {
  display: flex;
  justify-content: flex-end;
}
</style>
