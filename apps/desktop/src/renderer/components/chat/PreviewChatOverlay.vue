<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue';
import { anyMenuOpen, Icon, isImeKeyEvent, openDialogCount, openSheetCount, Spinner } from '@moonshot-ai/app-ui';

const props = defineProps<{
  active: boolean;
  host: HTMLElement | null;
  attention: boolean;
  working?: boolean;
  composerPopupOpen?: boolean;
  hasMessages: boolean;
  label: string;
  title: string;
  collapseLabel: string;
  attentionLabel: string;
}>();

const emit = defineEmits<{ expand: [] }>();
const launcher = ref<HTMLButtonElement | null>(null);
const opened = ref(false);
const expanded = computed(() => opened.value || props.attention);
const regionId = `preview-chat-${useId()}`;

watch([() => props.active, () => props.attention], ([active, attention], [wasActive]) => {
  if (active && !wasActive) opened.value = false;
  if (active && attention) opened.value = true;
}, { immediate: true });

function reveal(): void {
  if (props.active) opened.value = true;
}

function expand(): void {
  if (!props.active || expanded.value) return;
  reveal();
  emit('expand');
}

function collapse(): void {
  if (!props.active || props.attention || !expanded.value) return;
  opened.value = false;
  void nextTick(() => {
    if (props.active && !expanded.value) launcher.value?.focus({ preventScroll: true });
  });
}

function onKeydown(event: KeyboardEvent): void {
  if (!props.active || !expanded.value || props.attention || event.key !== 'Escape') return;
  if (event.defaultPrevented || event.repeat || isImeKeyEvent(event)) return;
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  if (props.composerPopupOpen || anyMenuOpen.value || openDialogCount.value > 0 || openSheetCount.value > 0) return;
  if (event.target instanceof Element && event.target.closest('[role="menu"], [role="listbox"], [role="dialog"], dialog[open]')) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  collapse();
}

defineExpose({ reveal });
</script>

<template>
  <Teleport :to="host" :disabled="!active || host === null">
    <div class="preview-chat-placement" :class="{ 'preview-chat-overlay': active }" @keydown="onKeydown">
      <button
        v-show="active && !expanded"
        ref="launcher"
        class="preview-chat-launcher"
        type="button"
        :aria-label="label"
        :aria-controls="regionId"
        :aria-expanded="expanded"
        :aria-busy="working || undefined"
        @click="expand"
      >
        <Spinner v-if="active && working" size="xs" aria-hidden="true" />
        <Icon v-else name="side-chat" size="md" />
        <span>{{ label }}</span>
        <Icon name="chevron-up" size="sm" />
      </button>
      <div
        v-show="!active || expanded"
        :id="regionId"
        class="preview-chat-surface"
        :class="{ 'preview-chat-surface--has-messages': hasMessages }"
        :data-preview-chat-open="active && expanded ? 'true' : undefined"
        :role="active ? 'region' : undefined"
        :aria-label="active ? title : undefined"
      >
        <div v-show="active" class="preview-chat-header">
          <span class="preview-chat-title">{{ title }}</span>
          <span v-if="attention" class="preview-chat-attention" role="status">{{ attentionLabel }}</span>
          <button
            class="preview-chat-collapse"
            type="button"
            :aria-label="collapseLabel"
            :aria-controls="regionId"
            :aria-expanded="expanded"
            :disabled="attention"
            @click="collapse"
          ><Icon name="chevron-down" size="md" /></button>
        </div>
        <div class="preview-chat-content"><slot /></div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.preview-chat-placement,
.preview-chat-surface,
.preview-chat-content { display: contents; }

.preview-chat-overlay {
  position: relative;
  width: 100%;
  z-index: var(--z-dropdown);
  display: flex;
  align-items: flex-end;
  justify-content: center;
  min-width: 0;
  pointer-events: none;
}

.preview-chat-overlay .preview-chat-surface {
  display: flex;
  flex-direction: column;
  width: min(100%, 760px);
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-xl);
  background: var(--color-surface-raised);
  box-shadow: var(--shadow-lg);
  pointer-events: auto;
}

.preview-chat-overlay .preview-chat-content {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.preview-chat-header {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3) var(--space-2) var(--space-4);
  border-bottom: var(--p-hairline) solid var(--color-line);
  color: var(--color-text);
  font-size: var(--text-sm);
}

.preview-chat-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.preview-chat-attention { color: var(--color-accent); }
.preview-chat-launcher,
.preview-chat-collapse {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  color: var(--color-text);
  font: inherit;
  cursor: pointer;
}

.preview-chat-launcher {
  max-width: 100%;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-4);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-full);
  background: var(--color-surface-raised);
  box-shadow: var(--shadow-md);
  pointer-events: auto;
}

.preview-chat-launcher > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.preview-chat-collapse { width: var(--icon-button-sm); height: var(--icon-button-sm); padding: 0; border: 0; border-radius: var(--radius-sm); background: transparent; }
.preview-chat-launcher:hover,
.preview-chat-collapse:hover:not(:disabled) { background: var(--color-well); }
.preview-chat-collapse:disabled { color: var(--color-text-muted); cursor: default; }
.preview-chat-launcher:focus-visible,
.preview-chat-collapse:focus-visible { outline: none; box-shadow: var(--p-focus-ring-strong); }
</style>
