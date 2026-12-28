<script setup lang="ts">
import type { SameNameCompareEntry } from '../../client/composables';
import ConfirmDialog from '../dialogs/ConfirmDialog.vue';
import ItemIcon from './ItemIcon.vue';

withDefaults(defineProps<{
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  variant?: 'primary' | 'danger';
  items?: readonly SameNameCompareEntry[];
  busy?: boolean;
}>(), {
  variant: 'danger',
  items: undefined,
  busy: false,
});

const emit = defineEmits<{ confirm: []; cancel: [] }>();
</script>

<template>
  <ConfirmDialog
    :open="open"
    :title="title"
    :message="message"
    :confirm-label="confirmLabel"
    :loading="busy"
    :variant="variant"
    size="md"
    panel-class="ext-dialog"
    initial-focus="cancel"
    @update:open="(value) => { if (!value) emit('cancel'); }"
    @confirm="emit('confirm')"
    @cancel="emit('cancel')"
  >
    <div v-if="items && items.length > 0" class="ext-same-name">
      <div v-for="item in items" :key="item.label" class="ext-same-name__item">
        <span class="ext-same-name__label">{{ item.label }}</span>
        <div class="ext-same-name__row">
          <ItemIcon :src="item.iconUrl" :icon="item.icon" size="sm" />
          <span class="ext-same-name__text">
            <span class="ext-same-name__name">{{ item.name }}</span>
            <span class="ext-same-name__meta">{{ item.meta }}</span>
          </span>
        </div>
      </div>
    </div>
  </ConfirmDialog>
</template>

<style scoped>
.ext-same-name {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin-top: var(--space-3);
  padding: var(--space-3);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
}

.ext-same-name__item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.ext-same-name__label {
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
}

.ext-same-name__row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-width: 0;
}

.ext-same-name__text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.ext-same-name__name {
  overflow: hidden;
  color: var(--color-text);
  font-size: var(--text-base);
  line-height: 20px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ext-same-name__meta {
  overflow: hidden;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
