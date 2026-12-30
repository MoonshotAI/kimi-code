<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { formatProviderErrorMessage } from '../../core/client';
import { Button, Icon } from '../../ui';

export interface TurnFailedError {
  code?: string;
  message?: string;
  statusCode?: number;
  requestId?: string;
  endReason?: string;
}

const props = withDefaults(
  defineProps<{ error: TurnFailedError | null; readOnly?: boolean; relogin?: boolean }>(),
  { readOnly: false, relogin: false },
);

const emit = defineEmits<{ resume: []; relogin: [] }>();

const { t } = useI18n();

const title = computed(() => {
  if (props.error?.endReason === 'blocked') return t('conversation.turnBlocked');
  return props.error?.endReason === 'max_steps'
    ? t('conversation.turnFailedMaxSteps')
    : t('conversation.turnFailed');
});

const meta = computed(() => {
  const error = props.error;
  if (!error) return '';
  const parts: string[] = [];
  if (error.code !== undefined && error.code.length > 0) parts.push(error.code);
  if (error.statusCode !== undefined) parts.push(`HTTP ${error.statusCode}`);
  if (error.requestId !== undefined && error.requestId.length > 0) parts.push(error.requestId);
  return parts.join(' · ');
});

const displayMessage = computed(() => {
  if (props.relogin) return t('login.rejectedMessage');
  const message = props.error?.message;
  return message === undefined ? '' : formatProviderErrorMessage(message);
});
</script>

<template>
  <div class="turn-failed" role="alert">
    <span class="tf-chip" aria-hidden="true"><Icon name="alert-triangle" size="sm" /></span>
    <div class="tf-main">
      <span class="tf-title">{{ title }}</span>
      <span v-if="displayMessage" class="tf-sub">{{ displayMessage }}</span>
      <span v-if="meta" class="tf-meta" :title="meta">{{ meta }}</span>
    </div>
    <Button v-if="!readOnly && relogin" variant="outlined" @click="emit('relogin')">
      {{ t('login.relogin') }}
    </Button>
    <Button v-else-if="!readOnly && error?.endReason !== 'blocked'" variant="outlined" @click="emit('resume')">
      {{ t('conversation.turnFailedResume') }}
    </Button>
  </div>
</template>

<style scoped>
.turn-failed {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border: var(--p-hairline) solid var(--color-danger-bd);
  border-radius: var(--radius-lg);
  background: var(--color-danger-soft);
  box-shadow: var(--shadow-xs);
  animation: kimi-card-in var(--duration-slow) var(--ease-out) backwards;
}
.turn-failed :deep(.ui-button) {
  user-select: none;
}
.turn-failed :deep(.ui-button:not(:disabled)) {
  background: var(--color-surface-raised);
}
.turn-failed :deep(.ui-button:not(:disabled):hover) {
  background: var(--color-surface-raised);
  border-color: var(--color-line-strong);
}
.tf-chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--space-6);
  height: var(--space-6);
  border-radius: var(--radius-md);
  background: var(--color-surface-raised);
  box-shadow: var(--shadow-xs);
  flex: none;
  color: var(--color-danger);
}
.tf-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.tf-title {
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  color: var(--color-text);
  line-height: var(--leading-normal);
}
.tf-sub {
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  line-height: var(--leading-normal);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.tf-meta {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--color-text-faint);
  line-height: var(--leading-normal);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
