<script lang="ts">
export type InlineNoticeTone = 'warning' | 'danger';
</script>

<script setup lang="ts">
import { computed } from 'vue';
import { Icon } from '../../../ui';

const props = withDefaults(
  defineProps<{
    tone?: InlineNoticeTone;
    divided?: boolean;
  }>(),
  {
    tone: 'warning',
    divided: false,
  },
);

const icon = computed(() => (props.tone === 'danger' ? 'exclamation' : 'alert-triangle'));
</script>

<template>
  <div
    class="inline-notice"
    :class="[`inline-notice--${tone}`, { 'has-action': Boolean($slots.action), 'is-divided': divided }]"
    role="status"
  >
    <span class="inline-notice__message">
      <span class="inline-notice__icon" aria-hidden="true">
        <Icon :name="icon" size="md" />
      </span>
      <span class="inline-notice__text"><slot /></span>
    </span>
    <span v-if="$slots.action" class="inline-notice__action"><slot name="action" /></span>
  </div>
</template>

<style scoped>
.inline-notice {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-height: 18px;
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: var(--leading-settings-caption);
}
.inline-notice--warning { color: var(--color-warning); }
.inline-notice--danger { color: var(--color-danger); }
.inline-notice.has-action {
  min-height: 42px;
  padding: var(--space-2) 0;
}
.inline-notice.is-divided {
  border-top: var(--p-hairline) solid var(--color-separator);
}
.inline-notice__message {
  display: flex;
  align-items: flex-start;
  gap: var(--space-1);
  flex: 1;
  min-width: 0;
}
.inline-notice__icon {
  display: inline-flex;
  align-items: center;
  height: var(--leading-settings-caption);
  flex: none;
}
.inline-notice__text {
  flex: 1;
  min-width: 0;
}
.inline-notice__action {
  display: flex;
  align-items: center;
  flex: none;
}
</style>
