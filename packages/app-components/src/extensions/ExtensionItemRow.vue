<script setup lang="ts">
import { Icon } from '@moonshot-ai/app-ui';
import type { IconName } from '@moonshot-ai/app-ui/icons';

withDefaults(defineProps<{
  icon: IconName;
  title: string;
  description?: string;
  statusText?: string;
  statusTone?: 'warning' | 'danger' | 'muted';
  dimmed?: boolean;
  clickable?: boolean;
}>(), {
  description: '',
  statusText: '',
  statusTone: 'warning',
  dimmed: false,
  clickable: true,
});

const emit = defineEmits<{ select: [] }>();
</script>

<template>
  <article class="ext-item" :class="{ 'ext-item--dimmed': dimmed, 'ext-item--static': !clickable }">
    <component
      :is="clickable ? 'button' : 'div'"
      :type="clickable ? 'button' : undefined"
      class="ext-item__main"
      @click="clickable && emit('select')"
    >
      <span class="ext-item__icon">
        <Icon :name="icon" size="md" />
      </span>
      <span class="ext-item__text">
        <span class="ext-item__title">
          <span class="ext-item__name">{{ title }}</span>
          <slot name="badge" />
        </span>
        <span
          v-if="statusText"
          class="ext-item__status"
          :class="`ext-item__status--${statusTone}`"
        >
          <Icon v-if="statusTone !== 'muted'" name="alert-triangle" size="sm" />
          <span class="ext-item__ellipsis">{{ statusText }}</span>
        </span>
        <span v-else-if="description" class="ext-item__desc">{{ description }}</span>
      </span>
    </component>
    <div v-if="$slots.actions" class="ext-item__actions" @click.stop>
      <slot name="actions" />
    </div>
  </article>
</template>

<style scoped>
.ext-item {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  background: transparent;
}

.ext-item__main {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  flex: 1;
  min-width: 0;
  align-self: stretch;
  padding: 14px 0;
  border: none;
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-ui);
  text-align: left;
  cursor: pointer;
}

.ext-item--static .ext-item__main {
  cursor: default;
}

.ext-item__main:hover .ext-item__name {
  color: var(--color-accent-hover);
}

.ext-item--static .ext-item__main:hover .ext-item__name {
  color: var(--color-text);
}

.ext-item__main:focus-visible {
  outline: none;
  box-shadow: inset var(--p-focus-ring);
}

.ext-item__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 32px;
  height: 32px;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-lg);
  background: var(--color-surface-sunken);
  color: var(--color-text-faint);
}

.ext-item__text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.ext-item__title {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  line-height: 20px;
}

.ext-item__name {
  overflow: hidden;
  color: var(--color-text);
  font-size: var(--text-sm);
  font-weight: var(--weight-option-label);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ext-item__desc {
  overflow: hidden;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ext-item__status {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: var(--text-xs);
  line-height: 18px;
}

.ext-item__status :deep(svg) {
  flex: none;
}

.ext-item__status--warning {
  color: var(--color-warning);
}

.ext-item__status--danger {
  color: var(--color-danger);
}

.ext-item__status--muted {
  color: var(--color-text-faint);
}

.ext-item__ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ext-item__actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex: none;
  padding: 14px 0 14px var(--space-2);
}

.ext-item--dimmed .ext-item__name,
.ext-item--dimmed .ext-item__main:hover .ext-item__name,
.ext-item--dimmed .ext-item__desc {
  color: var(--color-text-faint);
}
</style>
