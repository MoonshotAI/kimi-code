<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog } from '@moonshot-ai/app-ui';

type Choice = 'auto' | 'yolo' | 'manual';

const props = defineProps<{
  open: boolean;
  title: string;
  notice: string;
  current: 'manual' | 'yolo';
  allowManual?: boolean;
}>();

const emit = defineEmits<{
  select: [choice: Choice];
  close: [];
}>();

const { t } = useI18n();

const options = computed<Array<{ value: Choice; label: string; description: string }>>(() => {
  const rows: Array<{ value: Choice; label: string; description: string }> = [
    {
      value: 'auto',
      label: t('commands.startPermission.autoLabel'),
      description: t('commands.startPermission.autoDesc'),
    },
    {
      value: 'yolo',
      label: t('commands.startPermission.yoloLabel'),
      description: t('commands.startPermission.yoloDesc'),
    },
  ];
  if (props.allowManual !== false) {
    rows.push({
      value: 'manual',
      label: t('commands.startPermission.manualLabel'),
      description: t('commands.startPermission.manualDesc'),
    });
  }
  return rows;
});
</script>

<template>
  <Dialog :open="open" :title="title" @close="emit('close')">
    <p class="start-permission__notice">{{ notice }}</p>
    <div class="start-permission__options">
      <button
        v-for="option in options"
        :key="option.value"
        type="button"
        class="start-permission__option"
        :class="{ 'is-current': option.value === current }"
        :data-choice="option.value"
        @click="emit('select', option.value)"
      >
        <span class="start-permission__label">{{ option.label }}</span>
        <span class="start-permission__description">{{ option.description }}</span>
      </button>
    </div>
    <template #foot>
      <Button variant="secondary" @click="emit('close')">
        {{ t('commands.startPermission.cancel') }}
      </Button>
    </template>
  </Dialog>
</template>

<style scoped>
.start-permission__notice {
  margin: 0 0 14px;
  color: var(--color-text-secondary);
  font-size: 13px;
  line-height: 1.5;
}

.start-permission__options {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.start-permission__option {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-bg-secondary);
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.start-permission__option:hover,
.start-permission__option:focus-visible {
  border-color: var(--color-border-strong);
}

.start-permission__option.is-current {
  border-color: var(--color-accent);
}

.start-permission__label {
  font-size: 13px;
  font-weight: 600;
}

.start-permission__description {
  color: var(--color-text-secondary);
  font-size: 12px;
  line-height: 1.4;
}
</style>
