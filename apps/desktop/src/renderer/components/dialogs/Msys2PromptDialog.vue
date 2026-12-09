<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Button, Dialog } from '@moonshot-ai/app-ui';

const props = defineProps<{
  open: boolean;
  busy?: boolean;
  error?: string;
}>();

const emit = defineEmits<{
  install: [];
  skip: [];
  close: [];
}>();

const { t } = useI18n();

function errorText(): string {
  switch (props.error) {
    case 'winget-not-found':
      return t('settings.msys2ErrorWingetNotFound');
    case 'bash-not-found':
      return t('settings.msys2ErrorBashNotFound');
    case 'winget-failed':
      return t('settings.msys2ErrorWingetFailed');
    default:
      return t('settings.msys2ErrorFailed');
  }
}

function requestClose(): void {
  if (props.busy === true) return;
  emit('close');
}
</script>

<template>
  <Dialog
    :open="open"
    :title="t('settings.msys2Title')"
    height="auto"
    :close-on-esc="busy !== true"
    :close-on-overlay="busy !== true"
    @update:open="!$event && requestClose()"
    @close="requestClose"
  >
    <p class="msys2-description">{{ t('settings.msys2Description') }}</p>
    <p v-if="error" class="msys2-error">{{ errorText() }}</p>
    <template #foot>
      <Button variant="secondary" :disabled="busy === true" @click="emit('skip')">
        {{ t('settings.msys2Skip') }}
      </Button>
      <Button variant="primary" :loading="busy === true" @click="emit('install')">
        {{ busy === true ? t('settings.msys2Installing') : t('settings.msys2Install') }}
      </Button>
    </template>
  </Dialog>
</template>

<style scoped>
.msys2-description {
  margin: 0;
  color: var(--color-text-muted);
  line-height: var(--leading-normal);
}
.msys2-error {
  margin: var(--space-3) 0 0;
  color: var(--color-danger);
  line-height: var(--leading-normal);
}
</style>
