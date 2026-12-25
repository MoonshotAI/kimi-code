<script setup lang="ts">
import { Button, Icon } from '@moonshot-ai/app-ui';
import ThreadMark from './ThreadMark.vue';

defineProps<{ title: string; text?: string; action?: string; busy?: boolean; quiet?: boolean; icon?: string; actionIcon?: string }>();
const emit = defineEmits<{ act: [] }>();
</script>

<template>
  <div class="thread-notice" role="status">
    <ThreadMark v-if="!quiet" status="waiting_on_you" class="thread-notice-mark" />
    <Icon v-else-if="icon" :name="icon" size="md" class="thread-notice-icon" />
    <div class="thread-notice-text">
      <b>{{ title }}</b>
      <p v-if="text || $slots.default"><slot>{{ text }}</slot></p>
    </div>
    <Button v-if="action" class="thread-notice-action" size="xs" variant="primary" :icon="actionIcon" :loading="busy" @click="emit('act')">{{ action }}</Button>
  </div>
</template>

<style scoped>
.thread-notice {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin-bottom: var(--space-2);
  padding: 13px 14px 13px 16px;
  border: var(--p-hairline) solid var(--color-text-quaternary);
  border-radius: var(--radius-2xl);
  background: var(--color-composer-bg);
  box-shadow: var(--shadow-input);
  color: var(--color-text);
  font-size: var(--text-base);
  line-height: 21px;
}
.thread-notice-mark { margin-top: 3.5px; }
.thread-notice-icon { flex: none; margin-top: 2.5px; color: var(--color-text-muted); }
.thread-notice-text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.thread-notice b { font-weight: var(--weight-medium); }
.thread-notice p { margin: 0; color: var(--color-text-muted); font-size: var(--text-sm); line-height: 20px; }
.thread-notice-action { flex: none; align-self: center; height: 28px; font-size: var(--text-sm); }
</style>
