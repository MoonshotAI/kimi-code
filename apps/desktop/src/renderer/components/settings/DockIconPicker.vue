<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import BrandLogo from '../onboarding/BrandLogo.vue';
import type { DockIconChoice } from '../../lib/dockIconChoice';
import { SegmentedControl } from '../../ui';

const props = defineProps<{ modelValue: DockIconChoice }>();
const emit = defineEmits<{ 'update:modelValue': [value: DockIconChoice] }>();

const { t } = useI18n();
const root = ref<HTMLElement>();

const OPTIONS: ReadonlyArray<{ value: DockIconChoice; labelKey: string }> = [
  { value: 'light', labelKey: 'settings.appIconDefault' },
  { value: 'dark', labelKey: 'settings.appIconBlack' },
];

const options = computed(() => OPTIONS.map((option) => ({ value: option.value, label: t(option.labelKey) })));

function isDockIconChoice(value: string): value is DockIconChoice {
  return OPTIONS.some((option) => option.value === value);
}

function onSelect(value: string): void {
  if (isDockIconChoice(value)) emit('update:modelValue', value);
}

function onKeydown(event: KeyboardEvent): void {
  const index = OPTIONS.findIndex((option) => option.value === props.modelValue);
  let next: number;
  if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % OPTIONS.length;
  else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + OPTIONS.length) % OPTIONS.length;
  else if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = OPTIONS.length - 1;
  else return;
  event.preventDefault();
  const target = OPTIONS[next];
  if (!target || next === index) return;
  emit('update:modelValue', target.value);
  root.value?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
}
</script>

<template>
  <div ref="root" class="dock-icon-picker" @keydown="onKeydown">
    <SegmentedControl
      size="sm"
      :model-value="modelValue"
      :options="options"
      :aria-label="t('settings.appIcon')"
      @update:model-value="onSelect"
    >
      <template #icon="{ option }">
        <span class="dip-preview" aria-hidden="true">
          <BrandLogo :size="16" :variant="option.value as DockIconChoice" />
        </span>
      </template>
    </SegmentedControl>
  </div>
</template>

<style scoped>
.dock-icon-picker {
  display: inline-flex;
}
.dip-preview {
  display: inline-flex;
  flex: none;
}
</style>
