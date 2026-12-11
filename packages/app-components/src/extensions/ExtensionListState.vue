<script setup lang="ts">
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog, Icon, Spinner } from '@moonshot-ai/app-ui';
import { copyTextToClipboard } from '@moonshot-ai/app-core/lib';

withDefaults(defineProps<{
  loading?: boolean;
  loaded?: boolean;
  error?: string | null;
  errorTitle?: string;
  errorHint?: string;
}>(), {
  loading: false,
  loaded: false,
  error: null,
  errorTitle: undefined,
  errorHint: undefined,
});

const emit = defineEmits<{ retry: [] }>();
const { t } = useI18n();
const detailsOpen = ref(false);
const copied = ref(false);

async function copyError(error: string): Promise<void> {
  const ok = await copyTextToClipboard(error);
  if (!ok) return;
  copied.value = true;
}

function retry(): void {
  detailsOpen.value = false;
  emit('retry');
}
</script>

<template>
  <div v-if="loading && !loaded" class="ext-state">
    <Spinner size="sm" />
    <span>{{ t('common.loading') }}</span>
  </div>
  <div v-else-if="error && !loaded" class="ext-load-error" role="alert">
    <Icon name="warning" size="lg" class="ext-load-error__icon" />
    <p class="ext-load-error__title">{{ errorTitle ?? t('extensions.loadFailedTitle') }}</p>
    <p v-if="errorHint" class="ext-load-error__hint">{{ errorHint }}</p>
    <div class="ext-load-error__actions">
      <Button variant="primary" @click="retry">
        {{ t('settings.plugins.retry') }}
      </Button>
      <Button variant="secondary" @click="detailsOpen = true">
        {{ t('extensions.viewErrorDetails') }}
      </Button>
    </div>
    <Dialog
      v-if="detailsOpen"
      :open="true"
      :title="t('extensions.errorDetailsTitle')"
      size="md"
      :panel-style="{ width: 'min(560px, 100%)' }"
      @close="detailsOpen = false"
    >
      <pre class="ext-load-error__raw">{{ error }}</pre>
      <template #foot>
        <Button variant="secondary" @click="copyError(error)">
          {{ copied ? t('filePreview.copied') : t('common.copy') }}
        </Button>
        <Button variant="primary" @click="retry">
          {{ t('settings.plugins.retry') }}
        </Button>
      </template>
    </Dialog>
  </div>
  <slot v-else />
</template>

<style scoped>
.ext-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  padding: 120px 0 64px;
  color: var(--color-text-muted);
  font-size: var(--text-base);
}

.ext-load-error {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 120px 16px 64px;
  text-align: center;
}

.ext-load-error__icon {
  width: 24px;
  height: 24px;
  margin-bottom: 16px;
  color: var(--color-text-faint);
}

.ext-load-error__title {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-base);
  line-height: 20px;
}

.ext-load-error__hint {
  margin: 6px 0 0;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
}

.ext-load-error__actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: 20px;
}

.ext-load-error__raw {
  max-height: 320px;
  margin: 0;
  overflow: auto;
  color: var(--color-text-muted);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  line-height: 18px;
  white-space: pre-wrap;
  word-break: break-word;
  user-select: text;
}
</style>
