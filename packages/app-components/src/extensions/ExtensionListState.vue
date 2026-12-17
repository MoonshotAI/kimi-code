<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog, Icon, IconButton, Spinner } from '@moonshot-ai/app-ui';
import { copyTextToClipboard } from '@moonshot-ai/app-core/lib';
import { toast } from '@moonshot-ai/app-client/client';
import './extensionsError.css';

const props = withDefaults(defineProps<{
  loading?: boolean;
  loaded?: boolean;
  error?: string | null;
  errorTitle?: string;
  errorHint?: string;
  errorMode?: 'dialog' | 'copy' | 'plain' | 'raw';
}>(), {
  loading: false,
  loaded: false,
  error: null,
  errorTitle: undefined,
  errorHint: undefined,
  errorMode: 'dialog',
});

const emit = defineEmits<{ retry: [] }>();
const { t } = useI18n();
const detailsOpen = ref(false);
const copied = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;

onBeforeUnmount(() => {
  if (copiedTimer !== undefined) clearTimeout(copiedTimer);
});

async function copyError(error: string, toastKey: 'extensions.copied' | 'extensions.copiedError'): Promise<void> {
  const ok = await copyTextToClipboard(error);
  if (!ok) return;
  if (props.errorMode === 'raw') {
    copied.value = true;
    if (copiedTimer !== undefined) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      copied.value = false;
    }, 1_500);
  } else if (props.errorMode === 'dialog') {
    copied.value = true;
  }
  if (props.errorMode !== 'dialog') {
    toast({
      layout: 'bar',
      mode: 'replace',
      variant: 'success',
      title: t(toastKey),
      duration: 3_000,
    });
  }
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
    <Icon name="alert-triangle" size="lg" class="ext-load-error__icon" />
    <div v-if="errorMode === 'raw'" class="ext-load-error__raw-box">
      <pre class="ext-load-error__raw-text">{{ error }}</pre>
      <IconButton
        size="sm"
        class="ext-load-error__copy"
        :label="t('extensions.copyErrorDetails')"
        :tooltip="t('extensions.copyErrorDetails')"
        @click="copyError(error, 'extensions.copiedError')"
      >
        <Icon :name="copied ? 'check' : 'copy'" size="sm" />
      </IconButton>
    </div>
    <template v-else>
      <p class="ext-load-error__title">{{ errorTitle ?? t('extensions.loadFailedTitle') }}</p>
      <p v-if="errorHint" class="ext-load-error__hint">{{ errorHint }}</p>
    </template>
    <div class="ext-load-error__actions">
      <Button :variant="errorMode === 'dialog' ? 'primary' : 'secondary'" @click="retry">
        {{ t('settings.plugins.retry') }}
      </Button>
      <Button
        v-if="errorMode === 'copy'"
        variant="secondary"
        @click="copyError(error, 'extensions.copied')"
      >
        {{ t('extensions.copyErrorDetails') }}
      </Button>
      <Button v-else-if="errorMode === 'dialog'" variant="secondary" @click="detailsOpen = true">
        {{ t('extensions.viewErrorDetails') }}
      </Button>
    </div>
    <Dialog
      v-if="detailsOpen && errorMode === 'dialog'"
      :open="true"
      :title="t('extensions.errorDetailsTitle')"
      size="md"
      :panel-style="{ width: 'min(560px, 100%)' }"
      @close="detailsOpen = false"
    >
      <pre class="ext-load-error__raw ext-error-raw">{{ error }}</pre>
      <template #foot>
        <Button variant="secondary" @click="copyError(error, 'extensions.copied')">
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

.ext-load-error__raw-box {
  position: relative;
  width: fit-content;
  max-width: min(480px, 100%);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  box-sizing: border-box;
}

.ext-load-error__raw-text {
  max-height: 132px;
  margin: 0;
  padding: 12px 36px 12px 12px;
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
  .ext-load-error__copy {
    opacity: 1;
    pointer-events: auto;
  }
}

.ext-load-error__actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: 20px;
}

.ext-load-error__raw {
  max-height: 320px;
}
</style>
