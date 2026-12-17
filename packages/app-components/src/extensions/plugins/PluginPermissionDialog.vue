<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog } from '@moonshot-ai/app-ui';
import type { AppPluginUiPermissions } from '@moonshot-ai/app-core/api';
import PluginIcon from './PluginIcon.vue';
import { buildPluginPermissionRows } from './pluginUiPermissions';

const props = withDefaults(
  defineProps<{
    open: boolean;
    pluginName: string;
    iconUrl?: string;
    permissions?: AppPluginUiPermissions;
    confirmLabel?: string;
    loading?: boolean;
  }>(),
  {
    loading: false,
  },
);

const emit = defineEmits<{
  confirm: [];
  cancel: [];
}>();

const { t } = useI18n();

const rows = computed(() => buildPluginPermissionRows(props.permissions, t));
const resolvedConfirmLabel = computed(
  () => props.confirmLabel ?? t('settings.plugins.permissionConfirmAction'),
);
</script>

<template>
  <Dialog
    v-if="open"
    :open="true"
    :aria-label="t('settings.plugins.permissionConfirmTitle')"
    size="sm"
    panel-class="plugin-permission-dialog"
    :close-on-overlay="!loading"
    :close-on-esc="!loading"
    :hide-close="loading"
    @close="emit('cancel')"
  >
    <template #head>
      <div class="ppd-head">
        <PluginIcon :src="iconUrl" size="sm" />
        <span class="ppd-title">{{ pluginName }}</span>
      </div>
    </template>

    <div class="ppd-body">
      <p class="ppd-lead">
        {{ t('settings.plugins.permissionConfirmMessage', { name: pluginName }) }}
      </p>
      <ul class="ppd-list" role="list">
        <li v-for="item in rows" :key="item.capabilityKey" class="ppd-item">
          <span class="ppd-label">{{ item.label }}</span>
          <code class="ppd-code">{{ item.code }}</code>
        </li>
      </ul>
    </div>

    <template #foot>
      <Button
        variant="secondary"
        class="ppd-cancel"
        :disabled="loading"
        @click="emit('cancel')"
      >
        {{ t('common.cancel') }}
      </Button>
      <Button
        variant="primary"
        :loading="loading"
        data-testid="plugin-permission-confirm"
        @click="emit('confirm')"
      >
        {{ resolvedConfirmLabel }}
      </Button>
    </template>
  </Dialog>
</template>

<style scoped>
.ppd-head {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-width: 0;
  flex: 1;
}

.ppd-title {
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ppd-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.ppd-lead {
  margin: 0;
  font-size: var(--text-sm);
  line-height: var(--leading-relaxed);
  color: var(--color-text-muted);
}

.ppd-list {
  margin: 0;
  padding: var(--space-2) var(--space-3);
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  border-radius: var(--radius-md);
  border: var(--p-hairline) solid var(--color-line);
  background: var(--color-surface-sunken);
  max-height: 240px;
  overflow-y: auto;
}

.ppd-item {
  display: flex;
  flex-direction: column;
  gap: var(--space-05);
}

.ppd-label {
  font-size: var(--text-sm);
  color: var(--color-text);
}

.ppd-code {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--color-text-faint);
  overflow-wrap: anywhere;
}
</style>

<style>
.ui-dialog.plugin-permission-dialog {
  width: min(360px, 100%);
  border-radius: 20px;
  box-shadow: var(--shadow-lg);
}

.plugin-permission-dialog .ui-dialog__head {
  align-items: center;
  gap: 8px;
  padding: 16px 16px 0;
}

.plugin-permission-dialog .ui-dialog__body {
  padding: 12px 16px 0;
}

.plugin-permission-dialog .ui-dialog__foot {
  gap: 8px;
  padding: 12px 16px 16px;
}

.plugin-permission-dialog .ui-dialog__foot .ui-button {
  height: 32px;
  padding: 0 12px;
  border-radius: 10px;
  font-size: var(--text-sm);
}
</style>
