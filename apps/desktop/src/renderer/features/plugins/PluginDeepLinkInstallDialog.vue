<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Checkbox, Dialog, Icon, Spinner } from '../../ui';
import { usePlugins } from '../../client/composables';
import { formatPluginVersion } from '../../client/composables/plugins/pluginPresentation';
import type { AppPluginCapabilities, AppPluginSummary } from '../../core/api';
import { isAllowedRemotePluginInstallSource, isPluginVersionAhead } from '../../core/lib';
import ItemIcon from './ItemIcon.vue';
import { pluginErrorMessage } from './pluginErrorMessage';
import {
  buildPluginEntryOverview,
  buildPluginHumanSummaryItems,
  extractExtraCapabilitiesFromPreview,
  formatPluginSourceLabel,
  type PluginHumanSummaryItem,
} from './pluginUiPermissions';
import './pluginsDialog.css';

const DEEP_LINK_INSTALL_ROW_ID = '__deep-link-install__';

const props = defineProps<{ source: string | null }>();

const emit = defineEmits<{
  close: [];
  installed: [payload: { plugin: AppPluginSummary; updated: boolean }];
}>();

const { t } = useI18n();
const { state, previewSource, installSource, lastInstalledFor, refreshInstalledOnly, busyKey } = usePlugins();

type Phase = 'loading' | 'ready' | 'error';

const phase = ref<Phase>('loading');
const preview = ref<AppPluginCapabilities | null>(null);
const previewError = ref<string | null>(null);
const localProcessChecked = ref(false);
let previewSeq = 0;

const activeSource = computed(() =>
  props.source !== null && isAllowedRemotePluginInstallSource(props.source) ? props.source : null,
);

const sourceMeta = computed(() => formatPluginSourceLabel(activeSource.value ?? undefined));

const installing = computed(
  () => state.busy[busyKey(DEEP_LINK_INSTALL_ROW_ID, 'install')] === true,
);
const installError = computed(() =>
  pluginErrorMessage(state.rowErrors[DEEP_LINK_INSTALL_ROW_ID], t),
);

const target = computed(() => preview.value?.target);
const existing = computed<AppPluginSummary | undefined>(() => {
  const id = target.value?.id;
  return id === undefined ? undefined : state.installed.find((plugin) => plugin.id === id);
});
const isUpdate = computed(() => existing.value !== undefined);
const overwriteWarning = computed(() => {
  const current = existing.value;
  if (current === undefined) return false;
  return current.locallyModified === true || isPluginVersionAhead(current.version, target.value?.version);
});
const trustLevel = computed(() => preview.value?.trustLevel ?? preview.value?.ui?.trustLevel);
const needsLocalProcessCheck = computed(
  () =>
    trustLevel.value === 'local-process' &&
    existing.value?.uiGovernance?.localProcessTrusted !== true,
);
const extraCapabilities = computed(() =>
  extractExtraCapabilitiesFromPreview(preview.value, existing.value),
);
const entryOverviewText = computed(() =>
  preview.value === null
    ? ''
    : buildPluginEntryOverview({
        permissions: preview.value.ui?.permissions,
        ui: preview.value.ui,
        extra: extraCapabilities.value,
        t,
      }).join(' · '),
);
const summaryItems = computed<PluginHumanSummaryItem[]>(() =>
  preview.value === null
    ? []
    : buildPluginHumanSummaryItems({
        permissions: preview.value.ui?.permissions,
        ui: preview.value.ui,
        extra: extraCapabilities.value,
        t,
      }),
);
const requestsAccess = computed(() => summaryItems.value.length > 0 || needsLocalProcessCheck.value);

const displayName = computed(() => target.value?.displayName || target.value?.id || '');
const formattedVersion = computed(() =>
  target.value?.version ? formatPluginVersion(target.value.version) : '',
);
const confirmLabel = computed(() => {
  if (isUpdate.value) {
    return requestsAccess.value
      ? t('settings.plugins.deepLinkUpdateAllowAction')
      : t('settings.plugins.deepLinkUpdateAction');
  }
  return requestsAccess.value
    ? t('settings.plugins.deepLinkInstallAllowAction')
    : t('settings.plugins.deepLinkInstallAction');
});
const confirmDisabled = computed(
  () =>
    phase.value !== 'ready' ||
    installing.value ||
    (needsLocalProcessCheck.value && !localProcessChecked.value),
);

async function loadPreview(source: string): Promise<void> {
  const seq = ++previewSeq;
  phase.value = 'loading';
  preview.value = null;
  previewError.value = null;
  localProcessChecked.value = false;
  state.rowErrors[DEEP_LINK_INSTALL_ROW_ID] = undefined;
  void refreshInstalledOnly();
  try {
    const result = await previewSource(source);
    if (seq !== previewSeq) return;
    if (result === undefined) {
      previewError.value = t('settings.plugins.deepLinkInstallUnsupported');
      phase.value = 'error';
      return;
    }
    preview.value = result;
    phase.value = 'ready';
  } catch (error) {
    if (seq !== previewSeq) return;
    const message = error instanceof Error ? error.message : String(error);
    previewError.value = pluginErrorMessage(message, t) ?? message;
    phase.value = 'error';
  }
}

watch(
  activeSource,
  (source) => {
    if (source === null) {
      previewSeq += 1;
      return;
    }
    void loadPreview(source);
  },
  { immediate: true },
);

function retry(): void {
  if (activeSource.value !== null) void loadPreview(activeSource.value);
}

function cancel(): void {
  if (installing.value) return;
  previewSeq += 1;
  emit('close');
}

async function confirm(): Promise<void> {
  const source = activeSource.value;
  if (source === null || confirmDisabled.value) return;
  const updated = isUpdate.value;
  const result = await installSource(source, {
    overwrite: true,
    grantPermissions: true,
    trustLocalProcess: needsLocalProcessCheck.value ? localProcessChecked.value : false,
    rowId: DEEP_LINK_INSTALL_ROW_ID,
  });
  const installed = lastInstalledFor(DEEP_LINK_INSTALL_ROW_ID);
  if (result.status !== 'installed' || installed === undefined || activeSource.value !== source) return;
  emit('installed', { plugin: installed, updated });
  emit('close');
}
</script>

<template>
  <Dialog
    v-if="activeSource !== null"
    :open="true"
    :aria-label="t('settings.plugins.deepLinkInstallTitle')"
    size="sm"
    panel-class="plugins-dialog plugin-deep-link-install-dialog"
    :close-on-overlay="!installing"
    :close-on-esc="!installing"
    :hide-close="installing"
    @close="cancel"
  >
    <template #head>
      <div class="pdli-head" data-testid="plugin-deep-link-install-head">
        <ItemIcon :src="phase === 'ready' && target ? target.icon : undefined" size="md" />
        <div class="pdli-head-text">
          <template v-if="phase === 'ready' && target">
            <div class="pdli-title-row">
              <span class="pdli-title" data-testid="plugin-deep-link-install-name">{{ displayName }}</span>
              <span v-if="formattedVersion" class="pdli-version">{{ formattedVersion }}</span>
            </div>
            <p v-if="target.description" class="pdli-desc">{{ target.description }}</p>
          </template>
          <span v-else class="pdli-title">{{ t('settings.plugins.deepLinkInstallTitle') }}</span>
          <p
            v-if="sourceMeta"
            class="pdli-source"
            :title="sourceMeta.title"
            data-testid="plugin-deep-link-install-source"
          >
            {{ t('settings.plugins.installSourceInline', { source: sourceMeta.label }) }}
          </p>
        </div>
      </div>
    </template>

    <div class="pdli-body">
      <div
        v-if="phase === 'loading'"
        class="pdli-loading"
        role="status"
        data-testid="plugin-deep-link-install-loading"
      >
        <Spinner size="sm" />
        <span>{{ t('settings.plugins.deepLinkInstallLoading') }}</span>
      </div>

      <p
        v-else-if="phase === 'error'"
        class="pdli-error"
        role="alert"
        data-testid="plugin-deep-link-install-error"
      >
        <Icon name="alert-triangle" size="sm" class="pdli-error__icon" />
        <span>{{ previewError || t('settings.plugins.deepLinkInstallPreviewFailed') }}</span>
      </p>

      <template v-else>
        <p
          v-if="overwriteWarning"
          class="pdli-inline-notice"
          role="alert"
          data-testid="plugin-overwrite-local-warning"
        >
          <Icon name="alert-triangle" size="sm" class="pdli-inline-notice__icon" />
          <span>{{ t('settings.plugins.overwriteLocalWarningDesc') }}</span>
        </p>

        <p v-if="entryOverviewText" class="pdli-entries" data-testid="plugin-deep-link-entry-overview">
          <span class="pdli-entries__prefix">{{ t('settings.plugins.entryOverviewPrefix') }}</span>
          <span>{{ entryOverviewText }}</span>
        </p>

        <template v-if="summaryItems.length > 0">
          <p class="pdli-lead">{{ t('settings.plugins.permissionConfirmMessage') }}</p>
          <ul class="pdli-list" role="list" data-testid="plugin-deep-link-install-permissions">
            <li
              v-for="item in summaryItems"
              :key="item.key"
              class="pdli-item"
              :title="item.title"
              :data-permission-code="item.code || undefined"
            >
              <span class="pdli-item-icon" aria-hidden="true">
                <Icon :name="item.icon" size="md" />
              </span>
              <span class="pdli-item-label">{{ item.label }}</span>
            </li>
          </ul>
        </template>
        <p v-else-if="!entryOverviewText && !needsLocalProcessCheck" class="pdli-lead">
          {{ t('settings.plugins.deepLinkInstallNoPermissions') }}
        </p>

        <div
          v-if="needsLocalProcessCheck"
          class="pdli-local-process"
          data-testid="plugin-local-process-warning"
        >
          <p class="pdli-risk-note" role="alert">
            <Icon name="alert-triangle" size="sm" class="pdli-risk-note__icon" />
            <span>{{ t('settings.plugins.localProcessRiskInline') }}</span>
          </p>
          <Checkbox
            v-model="localProcessChecked"
            :disabled="installing"
            data-testid="plugin-local-process-checkbox"
          >
            {{ t('settings.plugins.localProcessConfirmCheck') }}
          </Checkbox>
        </div>

        <p v-if="installError" class="pdli-install-error" role="alert">{{ installError }}</p>
      </template>
    </div>

    <template #foot>
      <Button
        variant="secondary"
        :disabled="installing"
        data-testid="plugin-deep-link-install-cancel"
        @click="cancel"
      >
        {{ t('common.cancel') }}
      </Button>
      <Button
        v-if="phase === 'error'"
        variant="primary"
        data-testid="plugin-deep-link-install-retry"
        @click="retry"
      >
        {{ t('settings.plugins.deepLinkInstallRetry') }}
      </Button>
      <Button
        v-else
        variant="primary"
        :loading="installing"
        :disabled="confirmDisabled"
        data-testid="plugin-deep-link-install-confirm"
        @click="confirm"
      >
        {{ phase === 'ready' ? confirmLabel : t('settings.plugins.deepLinkInstallAction') }}
      </Button>
    </template>
  </Dialog>
</template>

<style scoped>
.pdli-head {
  display: flex;
  align-items: flex-start;
  gap: var(--space-3);
  min-width: 0;
  flex: 1;
}

.pdli-head-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.pdli-title-row {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  min-width: 0;
}

.pdli-title {
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 22px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pdli-version {
  flex: none;
  color: var(--color-text-faint);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  line-height: 18px;
}

.pdli-desc {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
  overflow-wrap: anywhere;
}

.pdli-source {
  margin: 2px 0 0;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pdli-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.pdli-loading {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--color-text-muted);
  font-size: var(--text-sm);
}

.pdli-error {
  margin: 0;
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  color: var(--color-danger);
  font-size: var(--text-xs);
  line-height: 18px;
  overflow-wrap: anywhere;
}

.pdli-error__icon {
  flex: none;
  margin-top: 2px;
}

.pdli-inline-notice {
  margin: 0;
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  color: var(--color-warning);
  font-size: var(--text-xs);
  line-height: 18px;
}

.pdli-inline-notice__icon {
  flex: none;
  margin-top: 2px;
}

.pdli-entries {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
  overflow-wrap: anywhere;
}

.pdli-entries__prefix {
  color: var(--color-text-faint);
}

.pdli-lead {
  margin: 0;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
}

.pdli-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.pdli-item {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
}

.pdli-item-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 16px;
  height: 20px;
  color: var(--color-text-faint);
}

.pdli-item-label {
  flex: 1;
  min-width: 0;
  color: var(--color-text);
  font-size: var(--text-sm);
  line-height: 20px;
  overflow-wrap: anywhere;
}

.pdli-local-process {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding-top: var(--space-3);
  border-top: var(--p-hairline) solid var(--color-separator);
}

.pdli-risk-note {
  margin: 0;
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  color: var(--color-danger);
  font-size: var(--text-xs);
  line-height: 18px;
}

.pdli-risk-note__icon {
  flex: none;
}

.pdli-install-error {
  margin: 0;
  color: var(--color-danger);
  font-size: var(--text-xs);
  line-height: 18px;
  overflow-wrap: anywhere;
}
</style>

<style>
.plugin-deep-link-install-dialog .ui-dialog__head {
  align-items: flex-start;
  gap: 10px;
}
</style>
