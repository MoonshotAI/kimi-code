<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Button, Icon, IconButton } from '../../ui';

withDefaults(
  defineProps<{
    crashMessage?: string | null;
    reloadBusy?: boolean;
    overlay?: boolean;
    testIdPrefix?: string;
    dismissTestId?: string;
  }>(),
  {
    crashMessage: null,
    reloadBusy: false,
    overlay: false,
    testIdPrefix: 'plugin-page',
    dismissTestId: 'plugin-crash-dismiss-btn',
  },
);

const emit = defineEmits<{
  reload: [];
  dismissCrash: [];
}>();

const { t } = useI18n();
</script>

<template>
  <div
    v-if="crashMessage"
    class="pssg-crash-bar"
    :class="{ 'is-overlay': overlay }"
    role="alert"
    :data-testid="`${testIdPrefix}-crash-bar`"
  >
    <Icon name="alert-triangle" size="sm" class="pssg-crash-icon" />
    <span class="pssg-crash-text">
      {{ t('settings.plugins.sandboxCrashBanner', { message: crashMessage }) }}
    </span>
    <div class="pssg-crash-actions">
      <Button size="xs" variant="secondary" :loading="reloadBusy" @click="emit('reload')">
        {{ t('settings.plugins.retry') }}
      </Button>
      <IconButton
        size="sm"
        :label="t('common.close')"
        :tooltip="t('common.close')"
        :data-testid="dismissTestId"
        @click="emit('dismissCrash')"
      >
        <Icon name="close" size="sm" />
      </IconButton>
    </div>
  </div>
</template>

<style scoped>
.pssg-crash-bar {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  height: 32px;
  padding: 0 var(--space-3);
  border-bottom: var(--p-hairline) solid var(--color-line);
  background: var(--color-surface);
  font-size: var(--text-xs);
  box-sizing: border-box;
}
.pssg-crash-bar.is-overlay {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 2;
}
.pssg-crash-icon {
  flex: none;
  color: var(--color-danger);
}
.pssg-crash-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text);
}
.pssg-crash-actions {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  flex: none;
}
</style>
