<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Checkbox, Dialog, Icon } from '@moonshot-ai/app-ui';
import type { IconName } from '@moonshot-ai/app-ui/icons';
import type {
  AppPluginTrustLevel,
  AppPluginUiPermissions,
} from '@moonshot-ai/app-core/api';
import PluginIcon from './PluginIcon.vue';
import {
  buildPluginHumanSummaryItems,
  resolvePluginSummaryItemIcon,
  type PluginHumanSummaryItem,
  type PluginUiSlotDescriptors,
} from './pluginUiPermissions';

type ExtraSummaryItemInput = Omit<PluginHumanSummaryItem, 'icon'> & {
  icon?: IconName;
};

const props = withDefaults(
  defineProps<{
    open: boolean;
    pluginName: string;
    iconUrl?: string;
    permissions?: AppPluginUiPermissions;
    ui?: PluginUiSlotDescriptors;
    extraItems?: ExtraSummaryItemInput[];
    trustLevel?: AppPluginTrustLevel;
    requireLocalProcessConfirm?: boolean;
    overwriteWarning?: boolean;
    leadText?: string;
    confirmLabel?: string;
    loading?: boolean;
  }>(),
  {
    loading: false,
    requireLocalProcessConfirm: false,
    overwriteWarning: false,
  },
);

const emit = defineEmits<{
  confirm: [payload: { trustLocalProcess: boolean }];
  cancel: [];
}>();

const { t } = useI18n();

const localProcessChecked = ref(false);

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      localProcessChecked.value = false;
    }
  },
);

const needsLocalProcessCheck = computed(
  () => props.requireLocalProcessConfirm || props.trustLevel === 'local-process',
);

const summaryItems = computed<PluginHumanSummaryItem[]>(() => [
  ...buildPluginHumanSummaryItems({
    permissions: props.permissions,
    ui: props.ui,
    t,
  }),
  ...(props.extraItems ?? []).map((item) => ({
    ...item,
    icon: item.icon ?? resolvePluginSummaryItemIcon(item.key),
  })),
]);

const resolvedLead = computed(
  () => props.leadText ?? t('settings.plugins.permissionConfirmMessage', { name: props.pluginName }),
);

const resolvedConfirmLabel = computed(
  () => props.confirmLabel ?? t('settings.plugins.permissionConfirmAction'),
);

const confirmDisabled = computed(
  () => needsLocalProcessCheck.value && !localProcessChecked.value,
);

function onConfirm(): void {
  if (confirmDisabled.value) return;
  emit('confirm', { trustLocalProcess: needsLocalProcessCheck.value ? localProcessChecked.value : false });
}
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
      <div
        v-if="overwriteWarning"
        class="ppd-warning-box"
        role="alert"
        data-testid="plugin-overwrite-local-warning"
      >
        <div class="ppd-warning-head">
          <Icon name="alert-triangle" size="sm" class="ppd-danger-icon" />
          <span class="ppd-warning-title">{{ t('settings.plugins.overwriteLocalWarningTitle') }}</span>
        </div>
        <p class="ppd-danger-desc">{{ t('settings.plugins.overwriteLocalWarningDesc') }}</p>
      </div>

      <div
        v-if="needsLocalProcessCheck"
        class="ppd-danger-box"
        role="alert"
        data-testid="plugin-local-process-warning"
      >
        <div class="ppd-danger-head">
          <Icon name="alert-triangle" size="sm" class="ppd-danger-icon" />
          <span class="ppd-danger-title">{{ t('settings.plugins.localProcessWarningTitle') }}</span>
        </div>
        <p class="ppd-danger-desc">{{ t('settings.plugins.localProcessWarningDesc') }}</p>
        <Checkbox
          v-model="localProcessChecked"
          :disabled="loading"
          data-testid="plugin-local-process-checkbox"
        >
          {{ t('settings.plugins.localProcessConfirmCheck') }}
        </Checkbox>
      </div>

      <template v-if="summaryItems.length > 0">
        <p class="ppd-lead">{{ resolvedLead }}</p>
        <ul class="ppd-list" role="list">
          <li
            v-for="item in summaryItems"
            :key="item.key"
            class="ppd-item"
            :data-permission-code="item.code || undefined"
          >
            <span class="ppd-item-icon" aria-hidden="true">
              <Icon :name="item.icon" size="md" />
            </span>
            <span class="ppd-label">{{ item.label }}</span>
          </li>
        </ul>
      </template>
      <p v-else-if="props.leadText" class="ppd-lead">{{ props.leadText }}</p>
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
        :disabled="confirmDisabled"
        data-testid="plugin-permission-confirm"
        @click="onConfirm"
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

.ppd-danger-box {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3);
  border-radius: var(--radius-md);
  border: var(--p-hairline) solid var(--color-danger-bd, var(--color-warning-bd));
  background: var(--color-danger-soft, var(--color-warning-soft));
}

.ppd-warning-box {
  display: flex;
  flex-direction: column;
  gap: var(--space-1-5);
  padding: var(--space-3);
  border-radius: var(--radius-md);
  border: var(--p-hairline) solid var(--color-warning-bd);
  background: var(--color-warning-soft);
}

.ppd-warning-head {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  color: var(--color-warning);
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
}

.ppd-danger-head {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  color: var(--color-danger);
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
}

.ppd-danger-icon {
  flex: none;
}

.ppd-danger-desc {
  margin: 0;
  font-size: var(--text-xs);
  line-height: var(--leading-relaxed);
  color: var(--color-text);
}

.ppd-lead {
  margin: 0;
  font-size: var(--text-sm);
  line-height: var(--leading-relaxed);
  color: var(--color-text-muted);
}

.ppd-list {
  margin: 0;
  padding: 2px 4px 2px 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 320px;
  overflow-y: auto;
  scrollbar-width: thin;
}

.ppd-item {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2-5);
}

.ppd-item-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 16px;
  height: 20px;
  color: var(--color-text-faint);
}

.ppd-label {
  flex: 1;
  min-width: 0;
  font-size: var(--text-sm);
  line-height: 20px;
  color: var(--color-text);
  overflow-wrap: anywhere;
}
</style>

<style>
.ui-dialog.plugin-permission-dialog {
  width: min(420px, calc(100vw - 32px));
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-xl);
}

.plugin-permission-dialog .ui-dialog__head {
  align-items: center;
  gap: var(--space-2-5);
  padding: 20px 20px 12px;
}

.plugin-permission-dialog .ui-dialog__close {
  margin-top: 0;
}

.plugin-permission-dialog .ui-dialog__body {
  padding: 0 20px;
}

.plugin-permission-dialog .ui-dialog__foot {
  gap: var(--space-2);
  padding: 16px 20px 16px;
}

.plugin-permission-dialog .ui-dialog__foot .ui-button {
  height: 32px;
  padding: 0 14px;
  border-radius: var(--radius-button);
  font-size: var(--text-sm);
}

@media (max-width: 640px) {
  .ui-dialog.plugin-permission-dialog {
    width: 100%;
    border-radius: var(--radius-xl) var(--radius-xl) 0 0;
  }
}
</style>
