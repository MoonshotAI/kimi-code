<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { useKimiI18n } from '../../../i18n';
import { copyTextToClipboard } from '../../../core/lib';
import IconButton from './IconButton.vue';
import CopyCheckIcon from './CopyCheckIcon.vue';

const props = withDefaults(defineProps<{
  text: string;
  maxHeight?: number | string;
  copyable?: boolean;
  copyLabel?: string;
  copiedLabel?: string;
  copyResetMs?: number;
}>(), {
  maxHeight: 120,
  copyable: true,
  copyLabel: undefined,
  copiedLabel: undefined,
  copyResetMs: 1200,
});

const emit = defineEmits<{ copy: [text: string] }>();

const { t } = useKimiI18n();
const copied = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;

const blockStyle = computed(() => ({
  '--ui-log-block-max-height': typeof props.maxHeight === 'number' ? `${props.maxHeight}px` : props.maxHeight,
}));
const copyText = computed(() => props.copyLabel ?? t('common.copy'));
const copiedText = computed(() => props.copiedLabel ?? t('settings.copied'));
const actionLabel = computed(() => (copied.value ? copiedText.value : copyText.value));

function clearCopiedTimer(): void {
  if (copiedTimer === undefined) return;
  clearTimeout(copiedTimer);
  copiedTimer = undefined;
}

async function copy(): Promise<void> {
  if (!await copyTextToClipboard(props.text)) return;
  copied.value = true;
  clearCopiedTimer();
  copiedTimer = setTimeout(() => {
    copied.value = false;
    copiedTimer = undefined;
  }, props.copyResetMs);
  emit('copy', props.text);
}

watch(() => props.text, () => {
  copied.value = false;
  clearCopiedTimer();
});

onUnmounted(clearCopiedTimer);
</script>

<template>
  <div
    class="ui-log-block"
    :class="{ 'ui-log-block--copyable': copyable, 'is-copied': copied }"
    :style="blockStyle"
  >
    <pre class="ui-log-block__content" tabindex="0">{{ text }}</pre>
    <IconButton
      v-if="copyable"
      size="sm"
      class="ui-log-block__copy"
      :label="actionLabel"
      :tooltip="actionLabel"
      @click="void copy()"
    >
      <CopyCheckIcon :copied="copied" size="md" />
    </IconButton>
    <span v-if="copyable" class="ui-log-block__status" aria-live="polite">{{ copied ? copiedText : '' }}</span>
  </div>
</template>

<style scoped>
.ui-log-block {
  position: relative;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  min-width: 0;
  max-width: 100%;
  max-height: var(--ui-log-block-max-height, 120px);
  border: var(--p-hairline) solid color-mix(in srgb, var(--color-text) 14.4%, transparent);
  border-radius: var(--radius-md);
  color: var(--color-text-muted);
}
.ui-log-block:has(.ui-log-block__content:focus-visible) {
  box-shadow: inset var(--p-focus-ring);
}
.ui-log-block__content {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  margin: 0;
  padding: var(--space-2) var(--space-3);
  overflow: auto;
  overscroll-behavior: contain;
  border-radius: inherit;
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  line-height: 18px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}
.ui-log-block__content:focus-visible {
  outline: none;
}
.ui-log-block--copyable .ui-log-block__content {
  padding-inline-end: calc(var(--icon-button-sm) + 2 * var(--space-1));
}
.ui-log-block__copy {
  position: absolute;
  top: var(--space-1);
  right: var(--space-1);
  color: var(--color-text-muted);
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--duration-fast) var(--ease-out);
}
.ui-log-block:hover .ui-log-block__copy,
.ui-log-block:focus-within .ui-log-block__copy,
.ui-log-block.is-copied .ui-log-block__copy {
  opacity: 1;
  pointer-events: auto;
}
@media (hover: none) {
  .ui-log-block__copy {
    opacity: 1;
    pointer-events: auto;
  }
}
.ui-log-block__status {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
