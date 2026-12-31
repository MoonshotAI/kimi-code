<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Checkbox, Dialog, Icon } from '../../ui';
import type { IconName } from '../../ui/icons/icons';
import type {
  AppPluginTrustLevel,
  AppPluginUiPermissions,
} from '../../core/api';
import { formatPluginVersion } from '../../client/composables/plugins/pluginPresentation';
import ItemIcon from './ItemIcon.vue';
import {
  buildPluginEntryOverview,
  buildPluginHumanSummaryItems,
  formatPluginSourceLabel,
  resolvePluginSummaryItemIcon,
  type PluginExtraCapabilitiesInput,
  type PluginHumanSummaryItem,
  type PluginUiSlotDescriptors,
} from './pluginUiPermissions';
import './pluginsDialog.css';

type ExtraSummaryItemInput = Omit<PluginHumanSummaryItem, 'icon'> & {
  icon?: IconName;
};

const props = withDefaults(
  defineProps<{
    open: boolean;
    pluginName: string;
    version?: string;
    description?: string;
    source?: string;
    iconUrl?: string;
    permissions?: AppPluginUiPermissions;
    ui?: PluginUiSlotDescriptors;
    extra?: PluginExtraCapabilitiesInput;
    extraItems?: ExtraSummaryItemInput[];
    trustLevel?: AppPluginTrustLevel;
    requireLocalProcessConfirm?: boolean;
    overwriteWarning?: boolean;
    overwriteExistingVersion?: string | boolean;
    leadText?: string;
    errorText?: string;
    confirmLabel?: string;
    loading?: boolean;
  }>(),
  {
    loading: false,
    requireLocalProcessConfirm: false,
    overwriteWarning: false,
    overwriteExistingVersion: false,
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

const formattedVersion = computed(() =>
  props.version ? formatPluginVersion(props.version) : '',
);

const resolvedSource = computed(() => formatPluginSourceLabel(props.source));

const entryOverviewText = computed(() =>
  buildPluginEntryOverview({
    permissions: props.permissions,
    ui: props.ui,
    extra: props.extra,
    t,
  }).join(' · '),
);

const summaryItems = computed<PluginHumanSummaryItem[]>(() => [
  ...buildPluginHumanSummaryItems({
    permissions: props.permissions,
    ui: props.ui,
    extra: props.extra,
    t,
  }),
  ...(props.extraItems ?? []).map((item) => ({
    ...item,
    icon: item.icon ?? resolvePluginSummaryItemIcon(item.key),
  })),
]);

const overwriteText = computed(() => {
  if (props.overwriteWarning) {
    return t('settings.plugins.overwriteLocalWarningDesc');
  }
  if (typeof props.overwriteExistingVersion === 'string' && props.overwriteExistingVersion.trim() !== '') {
    return t('settings.plugins.overwriteExistingInline', {
      version: formatPluginVersion(props.overwriteExistingVersion),
    });
  }
  if (props.overwriteExistingVersion === true) {
    return t('settings.plugins.overwriteExistingInlineNoVersion');
  }
  return '';
});

const resolvedLead = computed(() => {
  if (props.leadText !== undefined) return props.leadText;
  return summaryItems.value.length > 0 ? t('settings.plugins.permissionConfirmMessage') : '';
});

const showQuietFallback = computed(
  () =>
    !resolvedLead.value &&
    !entryOverviewText.value &&
    summaryItems.value.length === 0 &&
    !overwriteText.value &&
    !needsLocalProcessCheck.value,
);

const resolvedConfirmLabel = computed(
  () => props.confirmLabel ?? t('settings.plugins.permissionConfirmAction'),
);

const confirmDisabled = computed(
  () => needsLocalProcessCheck.value && !localProcessChecked.value,
);

function onConfirm(): void {
  if (confirmDisabled.value) return;
  emit('confirm', {
    trustLocalProcess: needsLocalProcessCheck.value ? localProcessChecked.value : false,
  });
}
</script>

<template>
  <Dialog
    v-if="open"
    :open="true"
    :aria-label="t('settings.plugins.permissionConfirmTitle')"
    size="sm"
    panel-class="plugins-dialog plugin-permission-dialog"
    :close-on-overlay="!loading"
    :close-on-esc="!loading"
    :hide-close="loading"
    @close="emit('cancel')"
  >
    <template #head>
      <div class="ppd-head">
        <ItemIcon :src="iconUrl" size="md" />
        <div class="ppd-head-text">
          <div class="ppd-title-row">
            <span class="ppd-title">{{ pluginName }}</span>
            <span v-if="formattedVersion" class="ppd-version">{{ formattedVersion }}</span>
          </div>
          <p v-if="description" class="ppd-desc">{{ description }}</p>
          <p
            v-if="resolvedSource"
            class="ppd-source"
            :title="resolvedSource.title"
            data-testid="plugin-install-source"
          >
            {{ t('settings.plugins.installSourceInline', { source: resolvedSource.label }) }}
          </p>
        </div>
      </div>
    </template>

    <div class="ppd-body">
      <p v-if="overwriteText" class="ppd-inline-notice" role="alert" data-testid="plugin-overwrite-local-warning">
        <Icon name="alert-triangle" size="sm" class="ppd-inline-notice__icon" />
        <span>{{ overwriteText }}</span>
      </p>

      <p v-if="entryOverviewText" class="ppd-entries" data-testid="plugin-entry-overview">
        <span class="ppd-entries__prefix">{{ t('settings.plugins.entryOverviewPrefix') }}</span>
        <span>{{ entryOverviewText }}</span>
      </p>

      <template v-if="summaryItems.length > 0">
        <p v-if="resolvedLead" class="ppd-lead">{{ resolvedLead }}</p>
        <ul class="ppd-list" role="list">
          <li
            v-for="item in summaryItems"
            :key="item.key"
            class="ppd-item"
            :title="item.title"
            :data-permission-code="item.code || undefined"
          >
            <span class="ppd-item-icon" aria-hidden="true">
              <Icon :name="item.icon" size="md" />
            </span>
            <span class="ppd-label">{{ item.label }}</span>
          </li>
        </ul>
      </template>
      <p v-else-if="resolvedLead" class="ppd-lead">{{ resolvedLead }}</p>
      <p v-else-if="showQuietFallback" class="ppd-lead">
        {{ t('settings.plugins.deepLinkInstallNoPermissions') }}
      </p>

      <div
        v-if="needsLocalProcessCheck"
        class="ppd-local-process"
        data-testid="plugin-local-process-warning"
      >
        <p class="ppd-risk-note" role="alert">
          <Icon name="alert-triangle" size="sm" class="ppd-risk-note__icon" />
          <span>{{ t('settings.plugins.localProcessRiskInline') }}</span>
        </p>
        <Checkbox
          v-model="localProcessChecked"
          :disabled="loading"
          data-testid="plugin-local-process-checkbox"
        >
          {{ t('settings.plugins.localProcessConfirmCheck') }}
        </Checkbox>
      </div>

      <p v-if="errorText" class="ppd-error" role="alert">{{ errorText }}</p>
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
  align-items: flex-start;
  gap: var(--space-3);
  min-width: 0;
  flex: 1;
}

.ppd-head-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.ppd-title-row {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  min-width: 0;
}

.ppd-title {
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 22px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ppd-version {
  flex: none;
  color: var(--color-text-faint);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  line-height: 18px;
}

.ppd-desc {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
  overflow-wrap: anywhere;
}

.ppd-source {
  margin: 2px 0 0;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ppd-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.ppd-inline-notice {
  margin: 0;
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  color: var(--color-warning);
  font-size: var(--text-xs);
  line-height: 18px;
}

.ppd-inline-notice__icon {
  flex: none;
  margin-top: 2px;
}

.ppd-entries {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
  overflow-wrap: anywhere;
}

.ppd-entries__prefix {
  color: var(--color-text-faint);
}

.ppd-lead {
  margin: 0;
  font-size: var(--text-xs);
  line-height: 18px;
  color: var(--color-text-faint);
}

.ppd-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.ppd-item {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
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

.ppd-local-process {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding-top: var(--space-3);
  border-top: var(--p-hairline) solid var(--color-separator);
}

.ppd-risk-note {
  margin: 0;
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  color: var(--color-danger);
  font-size: var(--text-xs);
  line-height: 18px;
}

.ppd-risk-note__icon {
  flex: none;
}

.ppd-error {
  margin: 0;
  color: var(--color-danger);
  font-size: var(--text-xs);
  line-height: 18px;
  overflow-wrap: anywhere;
}
</style>

<style>
.plugin-permission-dialog .ui-dialog__head {
  align-items: flex-start;
  gap: var(--space-2-5);
}
</style>
