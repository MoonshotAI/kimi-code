<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button } from '@moonshot-ai/app-ui';

defineProps<{
  fileName: string;
  line: number;
  draft: string;
}>();

const emit = defineEmits<{
  updateDraft: [value: string];
  submit: [];
  cancel: [];
}>();

const { t } = useI18n();
const input = ref<HTMLTextAreaElement>();
onMounted(() => input.value?.focus());

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    emit('submit');
  } else if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    emit('cancel');
  }
}
</script>

<template>
  <div class="ccb">
    <div class="ccb-head">{{ t('diff.commentOn') }} <b>{{ fileName }}:{{ line }}</b></div>
    <textarea
      ref="input"
      rows="2"
      :value="draft"
      :placeholder="t('diff.commentPlaceholder')"
      @input="emit('updateDraft', ($event.target as HTMLTextAreaElement).value)"
      @keydown="onKeydown"
    />
    <div class="ccb-actions">
      <Button variant="secondary" size="xs" @click="emit('cancel')">{{ t('diff.cancel') }}</Button>
      <Button variant="primary" size="xs" @click="emit('submit')">{{ t('diff.addComment') }}</Button>
    </div>
  </div>
</template>

<style scoped>
.ccb {
  margin: 6px 12px 10px 96px;
  max-width: 560px;
  border: var(--p-hairline) solid var(--color-line-strong);
  border-radius: var(--radius-md);
  background: var(--color-surface-raised);
  box-shadow: var(--shadow-menu);
  padding: var(--space-2) var(--space-3);
  font-family: var(--font-ui);
}
.ccb-head {
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  margin-bottom: var(--space-1);
}
.ccb-head b {
  color: var(--color-text);
  font-weight: var(--weight-medium);
}
.ccb textarea {
  width: 100%;
  min-height: 52px;
  border: none;
  outline: none;
  resize: vertical;
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-sm);
}
.ccb-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
  margin-top: var(--space-1);
}
</style>
