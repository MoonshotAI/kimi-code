<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectColor } from '@moonshot-ai/app-core/api';
import IconColorPicker from './IconColorPicker.vue';
import RoleIcon from './RoleIcon.vue';

defineProps<{ icon: string; color: AppProjectColor; icons?: string[]; disabled?: boolean }>();
const emit = defineEmits<{
  'update:icon': [icon: string];
  'update:color': [color: AppProjectColor];
}>();

const { t } = useI18n();
const root = ref<HTMLElement | null>(null);
const button = ref<HTMLButtonElement | null>(null);
const picker = ref<InstanceType<typeof IconColorPicker> | null>(null);
const open = ref(false);

function close(restoreFocus = false): void {
  open.value = false;
  if (restoreFocus) button.value?.focus();
}

async function toggle(): Promise<void> {
  open.value = !open.value;
  if (!open.value) return;
  await nextTick();
  picker.value?.focusSelected();
}

function onEscape(event: KeyboardEvent): void {
  if (!open.value) return;
  event.preventDefault();
  event.stopPropagation();
  close(true);
}

function onOutside(event: Event): void {
  if (!root.value?.contains(event.target as Node)) close();
}

watch(open, (isOpen) => {
  const change = isOpen ? 'addEventListener' : 'removeEventListener';
  document[change]('mousedown', onOutside, true);
  document[change]('focusin', onOutside, true);
});
onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onOutside, true);
  document.removeEventListener('focusin', onOutside, true);
});
</script>

<template>
  <div ref="root" class="icb" @keydown.esc="onEscape">
    <button
      ref="button"
      type="button"
      class="icb-button"
      :class="{ 'is-open': open }"
      :disabled="disabled"
      :aria-label="t('projectDetails.roleDialog.iconAndColour')"
      :title="t('projectDetails.roleDialog.iconAndColour')"
      :aria-expanded="open"
      @click="toggle"
    >
      <slot><RoleIcon :icon="icon" :color="color" :size="20" /></slot>
    </button>
    <IconColorPicker
      v-if="open"
      ref="picker"
      class="icb-picker"
      :icon="icon"
      :color="color"
      :icons="icons"
      @update:icon="emit('update:icon', $event)"
      @update:color="emit('update:color', $event)"
    />
  </div>
</template>

<style scoped>
.icb { position: relative; flex: none; }
.icb-button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  padding: 0;
  border: var(--p-hairline) solid var(--color-line-strong);
  border-radius: var(--radius-md);
  background: var(--color-surface-overlay);
  box-shadow: var(--shadow-xs);
  cursor: pointer;
}
.icb-button:hover:not(:disabled) { background: var(--color-hover); }
.icb-button:disabled { opacity: 0.5; cursor: not-allowed; }
.icb-button:focus-visible,
.icb-button.is-open { outline: none; border-color: var(--color-accent); box-shadow: var(--p-focus-ring); }
.icb-picker { position: absolute; z-index: var(--z-raised); left: 0; top: calc(100% + 6px); }
</style>
