<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import type { FirstPrompt } from '../../client/lib/firstPromptDrafts';

defineProps<{ item: FirstPrompt; canRestore: boolean }>();
defineEmits<{ restore: [field: 'original' | 'followUp']; dismiss: [field: 'original' | 'followUp'] }>();
const fields = ['original', 'followUp'] as const;
const { t } = useI18n();
</script>

<template>
  <div v-if="item.status !== 'pending' || item.storageError" class="first-input">
    <p v-if="item.storageError" role="alert">{{ t('composer.firstStorageError') }}</p>
    <template v-for="field in fields" :key="field">
      <div v-if="item[field] && item.status !== 'pending'" class="first-entry">
        <div class="first-heading">
          <span role="status">{{ field === 'followUp' ? t('composer.nextDraft') :
            item.status === 'unknown' ? t('composer.firstUnknown') : t('composer.firstFailed') }}</span>
          <button type="button" :disabled="!canRestore" :title="canRestore ? undefined : t('composer.firstOccupied')" @click="$emit('restore', field)">
            {{ t('composer.firstRestore') }}
          </button>
          <button type="button" @click="$emit('dismiss', field)">{{ t('composer.firstDismiss') }}</button>
        </div>
        <div class="first-text">{{ item[field].text || t('composer.firstAttachments') }}</div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.first-input {
  display: grid;
  gap: var(--space-2);
  max-height: min(28vh, 240px);
  overflow: auto;
  margin-bottom: var(--space-2);
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  line-height: 1.5;
}
.first-entry {
  min-width: 0;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
}
.first-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  color: var(--color-text-muted);
}
.first-heading span { flex: 1 1 10em; }
.first-heading button {
  padding: var(--space-1) var(--space-2);
  color: var(--color-accent);
  background: transparent;
  border: none;
  border-radius: var(--radius-sm);
  font: inherit;
  cursor: pointer;
}
.first-heading button:enabled:hover { background: var(--color-accent-soft); }
.first-heading button:disabled { color: var(--color-text-muted); opacity: .7; cursor: default; }
.first-text {
  margin-top: var(--space-1);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--color-text);
  user-select: text;
}
</style>
