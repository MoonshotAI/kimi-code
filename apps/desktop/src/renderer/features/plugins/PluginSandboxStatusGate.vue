<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Button, Icon, IconButton } from '../../ui';

withDefaults(
  defineProps<{
    mode: 'crash' | 'permission';
    crashMessage?: string | null;
    pluginName?: string;
    reloadBusy?: boolean;
    showDisable?: boolean;
    approvalPending?: boolean;
    dialogOpen?: boolean;
    testIdPrefix?: string;
    dismissTestId?: string;
  }>(),
  {
    crashMessage: null,
    pluginName: '',
    reloadBusy: false,
    showDisable: false,
    approvalPending: false,
    dialogOpen: false,
    testIdPrefix: 'plugin-page',
    dismissTestId: 'plugin-crash-dismiss-btn',
  },
);

const emit = defineEmits<{
  reload: [];
  disable: [];
  dismissCrash: [];
  approve: [];
}>();

const { t } = useI18n();
</script>

<template>
  <div
    v-if="mode === 'crash' && crashMessage"
    class="pssg-crash-bar"
    role="alert"
    :data-testid="`${testIdPrefix}-crash-bar`"
  >
    <Icon name="alert-triangle" size="sm" class="pssg-crash-icon" />
    <span class="pssg-crash-text">
      {{ t('settings.plugins.sandboxCrashBanner', { message: crashMessage }) }}
    </span>
    <div class="pssg-crash-actions">
      <Button size="xs" variant="secondary" :loading="reloadBusy" @click="emit('reload')">
        {{ t('settings.plugins.reloadPlugin') }}
      </Button>
      <Button v-if="showDisable" size="xs" variant="secondary" @click="emit('disable')">
        {{ t('settings.plugins.disablePlugin') }}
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
  <div
    v-else-if="mode === 'permission'"
    class="pssg-perm-gate"
    :class="{ 'is-dialog-open': dialogOpen }"
    :data-testid="`${testIdPrefix}-permission-gate`"
  >
    <div class="pssg-perm-card">
      <Icon name="shield-question" size="lg" class="pssg-perm-icon" />
      <h3 class="pssg-perm-title">{{ t('settings.plugins.permissionGateTitle') }}</h3>
      <p class="pssg-perm-desc">
        {{ t('settings.plugins.permissionGateDesc', { name: pluginName }) }}
      </p>
      <Button
        size="sm"
        variant="primary"
        :loading="approvalPending"
        :data-testid="`${testIdPrefix}-permission-gate-btn`"
        @click="emit('approve')"
      >
        {{ t('settings.plugins.permissionGateAction') }}
      </Button>
    </div>
  </div>
</template>

<style scoped>
.pssg-crash-bar {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-4);
  border-bottom: var(--p-hairline) solid var(--color-danger-bd, var(--color-warning-bd));
  background: var(--color-danger-soft, var(--color-warning-soft));
  font-size: var(--text-xs);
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
}
.pssg-crash-actions {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  flex: none;
}
.pssg-perm-gate {
  flex: 1;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-6);
  box-sizing: border-box;
  transition: opacity var(--duration-fast) var(--ease-out);
}
.pssg-perm-gate.is-dialog-open {
  opacity: 0;
  pointer-events: none;
}
.pssg-perm-card {
  max-width: 340px;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: var(--space-2-5);
}
.pssg-perm-icon {
  color: var(--color-text-muted);
}
.pssg-perm-title {
  margin: 0;
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  color: var(--color-text);
}
.pssg-perm-desc {
  margin: 0;
  font-size: var(--text-sm);
  line-height: var(--leading-relaxed);
  color: var(--color-text-muted);
}
</style>
