<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon, IconButton, Spinner } from '../../ui';
import { copyTextToClipboard } from '../../core/lib';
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
const copied = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;

onBeforeUnmount(() => {
  if (copiedTimer !== undefined) clearTimeout(copiedTimer);
});

async function copyError(error: string): Promise<void> {
  const ok = await copyTextToClipboard(error);
  if (!ok) return;
  copied.value = true;
  if (copiedTimer !== undefined) clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => {
    copied.value = false;
  }, 1_500);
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
    <div v-if="errorMode === 'raw'" class="ext-load-error__raw-box">
      <pre class="ext-load-error__raw-text">{{ error }}</pre>
      <IconButton
        size="sm"
        class="ext-load-error__copy"
        :label="t('plugins.copyErrorDetails')"
        :tooltip="t('plugins.copyErrorDetails')"
        @click="copyError(error)"
      >
        <Icon :name="copied ? 'check' : 'copy'" size="sm" />
      </IconButton>
    </div>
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

.ext-load-error__raw-box {
  position: relative;
  width: fit-content;
  max-width: min(480px, 100%);
  border: var(--p-hairline) solid transparent;
  border-radius: var(--radius-md);
  box-sizing: border-box;
  transition: border-color var(--duration-base) var(--ease-out);
}

.ext-load-error__raw-box:hover,
.ext-load-error__raw-box:focus-within {
  border-color: var(--color-line);
}

.ext-load-error__raw-text {
  max-height: 132px;
  margin: 0;
  padding: 12px 40px 12px 12px;
  overflow-y: auto;
  color: var(--color-text-faint);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: 18px;
  text-align: left;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.ext-load-error__copy {
  position: absolute;
  top: 4px;
  right: 4px;
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--duration-base) var(--ease-out);
}

.ext-load-error__raw-box:hover .ext-load-error__copy,
.ext-load-error__raw-box:focus-within .ext-load-error__copy {
  opacity: 1;
  pointer-events: auto;
}

@media (hover: none) {
  .ext-load-error__raw-box {
    border-color: var(--color-line);
  }

  .ext-load-error__copy {
    opacity: 1;
    pointer-events: auto;
  }
}

.ext-load-error__actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: 16px;
}
</style>
