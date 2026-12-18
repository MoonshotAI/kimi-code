<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import type { SessionContextToolParam } from '@moonshot-ai/app-core/api';

defineProps<{
  params: readonly SessionContextToolParam[];
}>();

const { t } = useI18n();
</script>

<template>
  <div>
    <div class="param-spec-title">
      {{ t('inspector.profiler.paramsHeader', { n: params.length }) }}
    </div>
    <div class="param-spec-list">
      <div v-for="param in params" :key="param.name" class="param-spec-row">
        <div class="param-sig-line">
          <code class="param-sig-name">
            {{ param.name }}<span v-if="!param.required" class="param-sig-opt">?</span>
          </code>
          <code class="param-sig-type">{{ param.type }}</code>
          <span v-if="param.required" class="param-sig-req">
            {{ t('inspector.requiredParameter') }}
          </span>
        </div>
        <div v-if="param.description" class="param-sig-desc">
          {{ param.description }}
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.param-spec-title {
  padding: var(--space-1) var(--space-3);
  background: var(--color-fill-1);
  border-bottom: var(--p-hairline) solid var(--insp-grid-line);
  color: var(--color-text-muted);
  font-size: 11px;
  font-weight: var(--weight-medium);
}

.param-spec-list {
  display: flex;
  flex-direction: column;
}

.param-spec-row {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: var(--space-1-5) var(--space-3);
  border-bottom: var(--p-hairline) solid var(--insp-grid-line);
  user-select: text;
}

.param-spec-row:last-child {
  border-bottom: none;
}

.param-sig-line {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.param-sig-name {
  font-family: var(--font-mono);
  font-size: var(--code-font-size);
  font-weight: var(--weight-medium);
  color: var(--color-text);
}

.param-sig-opt {
  color: var(--color-text-faint);
  font-weight: var(--weight-regular);
}

.param-sig-type {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--color-accent);
}

.param-sig-req {
  font-size: 10.5px;
  color: var(--color-warning);
  font-weight: var(--weight-medium);
}

.param-sig-desc {
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
