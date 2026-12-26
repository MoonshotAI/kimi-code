<script lang="ts">
export type BlockStateKind = 'loading' | 'error' | 'empty';
</script>

<script setup lang="ts">
import { Button, Icon, Spinner } from '../../../ui';

defineProps<{
  state: BlockStateKind;
  title?: string;
  hint?: string;
  retryLabel?: string;
}>();

const emit = defineEmits<{ retry: [] }>();
</script>

<template>
  <div class="block-state" :class="`block-state--${state}`">
    <Spinner v-if="state === 'loading'" size="lg" />
    <template v-else>
      <span v-if="state === 'error'" class="block-state__icon" aria-hidden="true">
        <Icon name="alert-triangle" size="lg" />
      </span>
      <span v-else-if="$slots.icon" class="block-state__icon" aria-hidden="true"><slot name="icon" /></span>
      <div v-if="title" class="block-state__title">{{ title }}</div>
      <div v-if="hint" class="block-state__hint">{{ hint }}</div>
      <div v-if="state === 'error' && ($slots.action || retryLabel)" class="block-state__action">
        <slot name="action">
          <Button variant="secondary" size="xs" @click="emit('retry')">{{ retryLabel }}</Button>
        </slot>
      </div>
    </template>
  </div>
</template>

<style scoped>
.block-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  width: 100%;
  min-height: 186px;
  padding: var(--space-6) var(--space-4);
  text-align: center;
  font-family: var(--font-ui);
}
.block-state__icon {
  display: inline-flex;
  color: var(--color-text-faint);
}
.block-state__icon :deep(svg) {
  width: var(--p-empty-ico);
  height: var(--p-empty-ico);
}
.block-state__title {
  font-size: var(--text-base);
  line-height: 20px;
  color: var(--color-text-muted);
}
.block-state__hint {
  font-size: var(--text-xs);
  line-height: 18px;
  color: var(--color-text-faint);
}
.block-state__action {
  margin-top: var(--space-1);
}
</style>
