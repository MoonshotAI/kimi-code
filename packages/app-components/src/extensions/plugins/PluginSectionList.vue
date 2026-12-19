<script setup lang="ts">
import type { PluginViewModel } from '@moonshot-ai/app-client/composables';
import PluginRow from './PluginRow.vue';

export interface PluginListSection {
  key: string;
  title: string;
  rows: readonly PluginViewModel[];
}

defineProps<{
  sections: readonly PluginListSection[];
  installed?: boolean;
}>();

const emit = defineEmits<{
  details: [row: PluginViewModel];
  installed: [row: PluginViewModel];
}>();
</script>

<template>
  <section
    v-for="section in sections"
    v-show="section.rows.length > 0"
    :key="section.key"
    class="pp-section"
    :class="{ 'pp-installed-section': installed }"
    :data-origin="installed ? section.key : undefined"
  >
    <h3 class="sec-title">{{ section.title }}</h3>
    <div class="settings-group settings-group-divided">
      <PluginRow
        v-for="row in section.rows"
        :key="row.id"
        :row="row"
        @details="emit('details', row)"
        @installed="emit('installed', row)"
      />
    </div>
  </section>
</template>

<style scoped>
.pp-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.sec-title {
  margin: 0;
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  letter-spacing: 0;
}

.settings-group {
  overflow: hidden;
  border-radius: var(--radius-xl);
  background: var(--color-surface);
}

.settings-group.settings-group-divided > * + * {
  border-top: var(--p-hairline) solid var(--color-line);
}
</style>
