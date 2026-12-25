<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Icon } from '@moonshot-ai/app-ui';

defineProps<{ count: number; below?: boolean }>();
const emit = defineEmits<{ show: [] }>();
const { t } = useI18n();
</script>

<template>
  <div class="pq-hint">
    <button type="button" class="pq-hint-button" @click="emit('show')">
      <Icon :name="below ? 'arrow-down' : 'arrow-up'" size="sm" />
      <span>{{ t('projects.question.forYou', { n: count }, count) }}</span>
    </button>
  </div>
</template>

<style scoped>
.pq-hint { display: flex; justify-content: center; }
.pq-hint-button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 10px;
  border: 0;
  border-radius: var(--radius-full);
  background: none;
  color: var(--color-text-muted);
  font: var(--text-sm)/20px var(--font-ui);
  cursor: pointer;
}
.pq-hint-button:hover { background: var(--color-fill-1); color: var(--color-text); }
.pq-hint-button:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; }
</style>
