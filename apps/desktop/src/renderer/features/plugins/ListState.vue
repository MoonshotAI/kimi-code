<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Button, Icon, LogBlock, Spinner } from '../../ui';
import { toast } from '../../client/client';

withDefaults(defineProps<{
  loading?: boolean;
  loaded?: boolean;
  error?: string | null;
  errorTitle?: string;
  errorHint?: string;
  errorMode?: 'plain' | 'raw';
}>(), {
  loading: false,
  loaded: false,
  error: null,
  errorTitle: undefined,
  errorHint: undefined,
  errorMode: 'plain',
});

const emit = defineEmits<{ retry: [] }>();
const { t } = useI18n();

function notifyCopied(): void {
  toast({
    layout: 'bar',
    mode: 'replace',
    variant: 'success',
    title: t('plugins.copiedError'),
    duration: 3_000,
  });
}
</script>

<template>
  <div v-if="loading && !loaded" class="ext-state">
    <Spinner size="sm" />
    <span>{{ t('common.loading') }}</span>
  </div>
  <div v-else-if="error && !loaded" class="ext-load-error" role="alert">
    <Icon name="alert-triangle" size="lg" class="ext-load-error__icon" />
    <LogBlock
      v-if="errorMode === 'raw'"
      class="ext-load-error__raw"
      :text="error"
      :copy-label="t('plugins.copyErrorDetails')"
      :copied-label="t('plugins.copiedError')"
      @copy="notifyCopied"
    />
    <template v-else>
      <p class="ext-load-error__title">{{ errorTitle ?? t('plugins.loadFailedTitle') }}</p>
      <p v-if="errorHint" class="ext-load-error__hint">{{ errorHint }}</p>
    </template>
    <div class="ext-load-error__actions">
      <Button variant="secondary" @click="emit('retry')">
        {{ t('settings.plugins.retry') }}
      </Button>
    </div>
  </div>
  <slot v-else />
</template>

<style scoped>
.ext-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  padding: 120px 0 40px;
  color: var(--color-text-muted);
  font-size: var(--text-base);
}

.ext-load-error {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 120px 16px 40px;
  text-align: center;
}

.ext-load-error__icon {
  width: 24px;
  height: 24px;
  margin-bottom: 12px;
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

.ext-load-error__raw {
  width: fit-content;
  max-width: min(480px, 100%);
  text-align: left;
}

.ext-load-error__actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: 16px;
}
</style>
