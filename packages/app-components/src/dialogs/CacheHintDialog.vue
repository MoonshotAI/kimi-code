<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { formatIdleDuration, formatTokens } from '@moonshot-ai/app-core/lib';
import { Button, Dialog } from '@moonshot-ai/app-ui';

type Action = 'compact' | 'new' | 'continue' | 'never';

const props = defineProps<{
  open: boolean;
  idleSeconds: number;
  totalTokens: number;
}>();

const emit = defineEmits<{
  select: [action: Action];
  close: [];
}>();

const { t } = useI18n();

const title = computed(() =>
  t('commands.cacheHint.title', {
    idle: formatIdleDuration(props.idleSeconds),
    tokens: formatTokens(props.totalTokens),
  }),
);

const options = computed<Array<{ value: Action; label: string; description?: string }>>(() => [
  {
    value: 'compact',
    label: t('commands.cacheHint.compactLabel'),
    description: t('commands.cacheHint.compactDesc'),
  },
  {
    value: 'new',
    label: t('commands.cacheHint.newLabel'),
    description: t('commands.cacheHint.newDesc'),
  },
  {
    value: 'continue',
    label: t('commands.cacheHint.continueLabel'),
    description: t('commands.cacheHint.continueDesc'),
  },
  {
    value: 'never',
    label: t('commands.cacheHint.neverLabel'),
  },
]);
</script>

<template>
  <Dialog :open="open" :title="title" @close="emit('close')">
    <p class="cache-hint__expired">{{ t('commands.cacheHint.expired') }}</p>
    <div class="cache-hint__options">
      <button
        v-for="option in options"
        :key="option.value"
        type="button"
        class="cache-hint__option"
        :data-action="option.value"
        @click="emit('select', option.value)"
      >
        <span class="cache-hint__label">{{ option.label }}</span>
        <span v-if="option.description !== undefined" class="cache-hint__description">
          {{ option.description }}
        </span>
      </button>
    </div>
    <template #foot>
      <Button variant="secondary" @click="emit('close')">
        {{ t('commands.cacheHint.dismiss') }}
      </Button>
    </template>
  </Dialog>
</template>

<style scoped>
.cache-hint__expired {
  margin: 0 0 14px;
  color: var(--color-text-secondary);
  font-size: 13px;
  line-height: 1.5;
}

.cache-hint__options {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.cache-hint__option {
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

.cache-hint__option:hover,
.cache-hint__option:focus-visible {
  border-color: var(--color-border-strong);
}

.cache-hint__label {
  font-size: 13px;
  font-weight: 600;
}

.cache-hint__description {
  color: var(--color-text-secondary);
  font-size: 12px;
  line-height: 1.4;
}
</style>
