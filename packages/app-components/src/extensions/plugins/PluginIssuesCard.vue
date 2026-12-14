<script setup lang="ts">
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon } from '@moonshot-ai/app-ui';
import type { PluginViewModel } from '@moonshot-ai/app-client/composables';
import { pluginErrorDetails } from './pluginPresentation';
import '../extensionsError.css';

defineProps<{
  rows: readonly PluginViewModel[];
}>();

const emit = defineEmits<{ select: [row: PluginViewModel] }>();
const { t } = useI18n();
const expanded = ref(false);
</script>

<template>
  <section v-if="rows.length > 0" class="plugin-issues-card">
    <button
      type="button"
      class="plugin-issues-card__head"
      :aria-expanded="expanded"
      @click="expanded = !expanded"
    >
      <Icon name="alert-triangle" size="md" class="plugin-issues-card__icon" />
      <span class="plugin-issues-card__title">{{ t('extensions.issuesCardTitle', { count: rows.length }) }}</span>
      <Icon name="chevron-down" size="sm" class="plugin-issues-card__chevron" :class="{ 'is-open': expanded }" />
    </button>
    <div v-if="expanded" class="plugin-issues-card__list">
      <div v-for="row in rows" :key="row.id" class="plugin-issues-card__item">
        <div class="plugin-issues-card__text">
          <div class="plugin-issues-card__line">
            <span class="plugin-issues-card__name">{{ row.displayName }}</span>
            <span class="plugin-issues-card__reason">{{ t('extensions.issueLoadFailedReason') }}</span>
          </div>
          <p v-if="pluginErrorDetails(row)" class="ext-error-line">{{ pluginErrorDetails(row) }}</p>
        </div>
        <Button size="xs" variant="secondary" @click="emit('select', row)">
          {{ t('extensions.view') }}
        </Button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.plugin-issues-card {
  display: flex;
  flex-direction: column;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-lg);
  background: transparent;
}

.plugin-issues-card__head {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 10px 12px;
  border: none;
  border-radius: var(--radius-lg);
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-ui);
  text-align: left;
  cursor: pointer;
}

.plugin-issues-card__icon {
  flex: none;
  color: var(--color-danger);
}

.plugin-issues-card__title {
  flex: 1;
  min-width: 0;
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 20px;
}

.plugin-issues-card__chevron {
  flex: none;
  color: var(--color-text-faint);
  transition: transform var(--duration-base) var(--ease-out);
}

.plugin-issues-card__chevron.is-open {
  transform: rotate(180deg);
}

.plugin-issues-card__list {
  display: flex;
  flex-direction: column;
  border-top: var(--p-hairline) solid var(--color-line);
}

.plugin-issues-card__item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px 12px 36px;
}

.plugin-issues-card__item + .plugin-issues-card__item {
  border-top: var(--p-hairline) solid var(--color-line);
}

.plugin-issues-card__text {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.plugin-issues-card__line {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.plugin-issues-card__name {
  overflow: hidden;
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 20px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.plugin-issues-card__reason {
  flex: none;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
}
</style>
