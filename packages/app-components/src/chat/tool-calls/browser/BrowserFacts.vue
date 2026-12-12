<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import type { BrowserFact } from '../browserToolView';
import BrowserValueView from './BrowserValueView.vue';

withDefaults(defineProps<{ facts: BrowserFact[]; layout?: 'rows' | 'chips' }>(), { layout: 'rows' });
const { t } = useI18n();
</script>

<template>
  <div v-if="layout === 'chips'" class="bf-chips">
    <span v-for="item in facts" :key="item.key" class="bf-chip">
      <span class="bf-chip-label">{{ t(`tools.browser.detail.facts.${item.key}`) }}</span>
      <span class="bf-chip-value"><BrowserValueView :value="item.value" /></span>
    </span>
  </div>
  <dl v-else class="bf-rows">
    <template v-for="item in facts" :key="item.key">
      <dt>{{ t(`tools.browser.detail.facts.${item.key}`) }}</dt>
      <dd><BrowserValueView :value="item.value" /></dd>
    </template>
  </dl>
</template>

<style scoped>
.bf-rows {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: var(--tool-panel-gap-item) var(--tool-panel-padding-x);
  margin: 0;
  font-family: var(--font-mono);
  font-size: var(--tool-panel-font-size);
  line-height: var(--tool-panel-line-height);
}
.bf-rows dt {
  color: var(--color-text-faint);
  user-select: none;
}
.bf-rows dd {
  min-width: 0;
  margin: 0;
  color: var(--color-text-muted);
}
.bf-chips {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: var(--tool-panel-gap-item) var(--tool-panel-padding-x);
  font-family: var(--font-mono);
  font-size: var(--tool-panel-font-size);
  line-height: var(--tool-panel-line-height);
}
.bf-chip {
  display: contents;
}
.bf-chip-label {
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-text-faint);
  user-select: none;
}
.bf-chip-value {
  min-width: 0;
  padding: 0;
  color: var(--color-text-muted);
  overflow-wrap: anywhere;
}
</style>
