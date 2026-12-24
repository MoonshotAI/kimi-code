<script setup lang="ts">
import { Button, Icon } from '../../ui';

withDefaults(
  defineProps<{
    text: string;
    reloadLabel: string;
    takeOverLabel: string;
    busy?: boolean;
  }>(),
  {
    busy: false,
  },
);

const emit = defineEmits<{
  reload: [];
  takeOver: [];
}>();
</script>

<template>
  <div class="session-access-banner" role="status">
    <span class="session-access-banner__icon" aria-hidden="true">
      <Icon name="shield-question" size="sm" />
    </span>
    <span class="session-access-banner__text">{{ text }}</span>
    <span class="session-access-banner__actions">
      <Button variant="secondary" size="xs" :disabled="busy" @click="emit('reload')">
        {{ reloadLabel }}
      </Button>
      <Button
        variant="primary"
        size="xs"
        :loading="busy"
        :disabled="busy"
        @click="emit('takeOver')"
      >
        {{ takeOverLabel }}
      </Button>
    </span>
  </div>
</template>

<style scoped>
.session-access-banner {
  display: flex;
  align-items: center;
  gap: var(--space-2, 8px);
  min-height: 40px;
  padding: 6px 10px 6px 12px;
  margin-bottom: 8px;
  border: 1px solid var(--color-warning-bd);
  border-radius: var(--radius-lg, 12px);
  background: var(--color-warning-soft);
  color: var(--color-text);
}
.session-access-banner__icon {
  display: inline-flex;
  flex: none;
  color: var(--color-warning);
}
.session-access-banner__text {
  flex: 1;
  min-width: 0;
  font-size: var(--text-xs, 12px);
  line-height: 18px;
}
.session-access-banner__actions {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: var(--space-2, 8px);
}
</style>
