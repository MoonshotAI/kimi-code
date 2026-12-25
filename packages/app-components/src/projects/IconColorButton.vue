<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppProjectColor } from '@moonshot-ai/app-core/api';
import { trackMenuSurface } from '@moonshot-ai/app-ui';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';
import IconColorPicker from './IconColorPicker.vue';
import RoleIcon from './RoleIcon.vue';

defineProps<{ icon: string; color: AppProjectColor; icons?: string[]; disabled?: boolean }>();
const emit = defineEmits<{
  'update:icon': [icon: string];
  'update:color': [color: AppProjectColor];
}>();

const { t } = useI18n();
const button = ref<HTMLButtonElement | null>(null);
const picker = ref<InstanceType<typeof IconColorPicker> | null>(null);
const { open, menuStyle, toggleAnchored, close } = useAnchoredMenu(picker, undefined, { keepOpenOnResize: true });
trackMenuSurface(open, computed(() => picker.value?.el));

async function toggle(event: MouseEvent): Promise<void> {
  await toggleAnchored(event, 'left');
  if (open.value) picker.value?.focusSelected();
}

function leavesPicker(event: KeyboardEvent): boolean {
  const stops = [...(picker.value?.el?.querySelectorAll<HTMLElement>('input, [tabindex="0"]') ?? [])];
  const at = stops.indexOf(document.activeElement as HTMLElement);
  return at === -1 || (event.shiftKey ? at === 0 : at === stops.length - 1);
}

function onPickerKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    if (picker.value?.clearQuery()) return;
  } else if (event.key !== 'Tab' || !leavesPicker(event)) {
    return;
  } else {
    event.preventDefault();
  }
  close();
  button.value?.focus();
}
</script>

<template>
  <div class="icb">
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
    <Teleport to="body">
      <Transition name="ui-menu-pop">
        <IconColorPicker
          v-if="open"
          ref="picker"
          class="ui-menu-floating icb-picker"
          :style="menuStyle"
          :icon="icon"
          :color="color"
          :icons="icons"
          @keydown="onPickerKeydown"
          @update:icon="emit('update:icon', $event)"
          @update:color="emit('update:color', $event)"
        />
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
.icb { flex: none; }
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
.icb-picker.ui-menu-floating { z-index: var(--z-modal-dropdown); }
</style>
