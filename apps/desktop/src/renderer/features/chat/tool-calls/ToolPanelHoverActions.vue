<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { copyTextToClipboard } from '../../../core/lib';
import { Icon, IconButton } from '../../../ui';

const props = withDefaults(
  defineProps<{
    copyText?: string;
    wrap?: boolean;
    wrapped?: boolean;
  }>(),
  { copyText: '', wrap: false, wrapped: false },
);

const emit = defineEmits<{ toggleWrap: [] }>();

const { t } = useI18n();
const copied = ref(false);
let resetTimer: ReturnType<typeof setTimeout> | undefined;

async function copy(): Promise<void> {
  if (!props.copyText || !(await copyTextToClipboard(props.copyText))) return;
  copied.value = true;
  clearTimeout(resetTimer);
  resetTimer = setTimeout(() => {
    copied.value = false;
  }, 1500);
}

onBeforeUnmount(() => clearTimeout(resetTimer));
</script>

<template>
  <div class="tp-hover-actions">
    <IconButton
      v-if="wrap"
      size="sm"
      :label="wrapped ? t('conversation.unwrapCode') : t('conversation.wrapCode')"
      :tooltip="wrapped ? t('conversation.unwrapCode') : t('conversation.wrapCode')"
      tooltip-placement="bottom"
      :pressed="wrapped"
      @click.stop="emit('toggleWrap')"
    >
      <Icon :name="wrapped ? 'text-wrap-disabled' : 'text-wrap'" size="sm" />
    </IconButton>
    <IconButton
      v-if="copyText"
      size="sm"
      :label="copied ? t('common.copied') : t('common.copy')"
      :tooltip="copied ? t('common.copied') : t('common.copy')"
      tooltip-placement="bottom"
      @click.stop="copy"
    >
      <Icon :name="copied ? 'check' : 'copy'" size="sm" />
    </IconButton>
  </div>
</template>

<style scoped>
.tp-hover-actions {
  position: absolute;
  top: var(--tp-actions-top, calc(var(--tool-panel-padding-y) + var(--tool-panel-line-height) / 2 - 11px));
  right: calc(var(--tp-actions-inset, var(--tool-panel-padding-x)) + var(--space-2) + var(--space-1));
  z-index: 3;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--duration-fast) var(--ease-out);
}
.tp-hover-actions :deep(.ui-icon-button.ui-icon-button) {
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: var(--radius-xs);
  background-color: var(--color-bg);
  color: var(--color-text-faint);
  box-shadow: none;
  transition: background-color var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.tp-hover-actions :deep(.ui-icon-button.ui-icon-button.is-pressed) {
  background-color: var(--color-bg);
  color: var(--color-text-muted);
}
.tp-hover-actions :deep(.ui-icon-button.ui-icon-button:hover:not(:disabled)),
.tp-hover-actions :deep(.ui-icon-button.ui-icon-button.is-pressed:hover:not(:disabled)) {
  background-color: var(--color-fill-2);
  color: var(--color-text-muted);
}
.tp-hover-actions :deep(.ui-icon-button.ui-icon-button:focus-visible) {
  outline: 1.5px solid var(--color-text-faint);
  outline-offset: 1px;
  box-shadow: none;
}
.tp-hover-actions :deep(.ui-icon-button svg) {
  width: 14px;
  height: 14px;
}
@media (hover: none), (pointer: coarse) {
  .tp-hover-actions {
    opacity: 1;
    pointer-events: auto;
  }
}
@media (prefers-reduced-motion: reduce) {
  .tp-hover-actions {
    transition: none;
  }
}
</style>
