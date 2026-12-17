<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Icon } from '@moonshot-ai/app-ui';

defineProps<{
  query: string;
  title?: string;
  target: string;
  hint: string;
}>();

const { t } = useI18n();
</script>

<template>
  <div class="ext-search-empty">
    <Icon name="search" size="lg" class="ext-search-empty__icon" />
    <p class="ext-search-empty__title">{{ title ?? t('extensions.searchEmptyTitle', { query, target }) }}</p>
    <p class="ext-search-empty__hint">{{ hint }}</p>
  </div>
</template>

<style scoped>
.ext-search-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 120px 16px 64px;
  text-align: center;
}

.ext-search-empty__icon {
  width: 24px;
  height: 24px;
  margin-bottom: 16px;
  color: var(--color-text-faint);
}

.ext-search-empty__title {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-base);
  line-height: 20px;
}

.ext-search-empty__hint {
  margin: 6px 0 0;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
}
</style>
