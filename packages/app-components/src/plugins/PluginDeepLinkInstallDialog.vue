<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Checkbox, Dialog, Icon, Spinner } from '@moonshot-ai/app-ui';
import { usePlugins } from '@moonshot-ai/app-client/composables';
import type { AppPluginCapabilities, AppPluginSummary } from '@moonshot-ai/app-core/api';
import { isAllowedRemotePluginInstallSource, isPluginVersionAhead } from '@moonshot-ai/app-core/lib';
import ItemIcon from './ItemIcon.vue';
import { pluginErrorMessage } from './pluginErrorMessage';
import { buildPluginHumanSummaryItems, type PluginHumanSummaryItem } from './pluginUiPermissions';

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
const summaryItems = computed<PluginHumanSummaryItem[]>(() =>
  preview.value === null
    ? []
    : buildPluginHumanSummaryItems({
        permissions: preview.value.ui?.permissions,
        ui: preview.value.ui,
        t,
      }),
);
const requestsAccess = computed(() => summaryItems.value.length > 0 || needsLocalProcessCheck.value);

const displayName = computed(() => target.value?.displayName || target.value?.id || '');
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
    panel-class="plugin-deep-link-install-dialog"
    :close-on-overlay="!installing"
    :close-on-esc="!installing"
    :hide-close="installing"
    @close="cancel"
  >
    <template #head>
      <div class="pdli-head" data-testid="plugin-deep-link-install-head">
        <template v-if="phase === 'ready' && target">
          <ItemIcon :src="target.icon" size="md" />
          <div class="pdli-head-text">
            <div class="pdli-title-row">
              <span class="pdli-title" data-testid="plugin-deep-link-install-name">{{ displayName }}</span>
              <span v-if="target.version" class="pdli-version">{{ target.version }}</span>
            </div>
            <p v-if="target.description" class="pdli-desc">{{ target.description }}</p>
          </div>
        </template>
        <template v-else>
          <ItemIcon size="md" />
          <span class="pdli-title">{{ t('settings.plugins.deepLinkInstallTitle') }}</span>
        </template>
      </div>
    </template>

    <div class="pdli-body">
      <div class="pdli-source" data-testid="plugin-deep-link-install-source">
        <span class="pdli-source-label">{{ t('settings.plugins.deepLinkInstallSourceLabel') }}</span>
        <code class="pdli-source-value">{{ activeSource }}</code>
        <span class="pdli-source-hint">{{ t('settings.plugins.deepLinkInstallSourceHint') }}</span>
      </div>

      <div
        v-if="phase === 'loading'"
        class="pdli-loading"
        role="status"
        data-testid="plugin-deep-link-install-loading"
      >
        <Spinner size="sm" />
        <span>{{ t('settings.plugins.deepLinkInstallLoading') }}</span>
      </div>

      <div
        v-else-if="phase === 'error'"
        class="pdli-error-box"
        role="alert"
        data-testid="plugin-deep-link-install-error"
      >
        <div class="pdli-error-head">
          <Icon name="alert-triangle" size="sm" class="pdli-box-icon" />
          <span>{{ t('settings.plugins.deepLinkInstallPreviewFailed') }}</span>
        </div>
        <p class="pdli-box-desc">{{ previewError }}</p>
      </div>

      <template v-else>
        <div
          v-if="overwriteWarning"
          class="pdli-warning-box"
          role="alert"
          data-testid="plugin-overwrite-local-warning"
        >
          <div class="pdli-warning-head">
            <Icon name="alert-triangle" size="sm" class="pdli-box-icon" />
            <span>{{ t('settings.plugins.overwriteLocalWarningTitle') }}</span>
          </div>
          <p class="pdli-box-desc">{{ t('settings.plugins.overwriteLocalWarningDesc') }}</p>
        </div>

        <div
          v-if="needsLocalProcessCheck"
          class="pdli-danger-box"
          role="alert"
          data-testid="plugin-local-process-warning"
        >
          <div class="pdli-danger-head">
            <Icon name="alert-triangle" size="sm" class="pdli-box-icon" />
            <span>{{ t('settings.plugins.localProcessWarningTitle') }}</span>
          </div>
          <p class="pdli-box-desc">{{ t('settings.plugins.localProcessWarningDesc') }}</p>
          <Checkbox
            v-model="localProcessChecked"
            :disabled="installing"
            data-testid="plugin-local-process-checkbox"
          >
            {{ t('settings.plugins.localProcessConfirmCheck') }}
          </Checkbox>
        </div>

        <template v-if="summaryItems.length > 0">
          <p class="pdli-lead">{{ t('settings.plugins.deepLinkInstallPermissionsLead') }}</p>
          <ul class="pdli-list" role="list" data-testid="plugin-deep-link-install-permissions">
            <li
              v-for="item in summaryItems"
              :key="item.key"
              class="pdli-item"
              :data-permission-code="item.code || undefined"
            >
              <span class="pdli-item-icon" aria-hidden="true">
                <Icon :name="item.icon" size="md" />
              </span>
              <span class="pdli-item-label">{{ item.label }}</span>
            </li>
          </ul>
        </template>
        <p v-else class="pdli-lead">{{ t('settings.plugins.deepLinkInstallNoPermissions') }}</p>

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

.pdli-head > .pdli-title {
  align-self: center;
}

.pdli-head-text {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
  flex: 1;
}

.pdli-title-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

.pdli-title {
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pdli-version {
  flex: none;
  padding: 0 var(--space-1-5);
  border-radius: var(--radius-full);
  border: var(--p-hairline) solid var(--color-line);
  color: var(--color-text-muted);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  line-height: 18px;
}

.pdli-desc {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: var(--leading-relaxed);
  overflow-wrap: anywhere;
}

.pdli-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.pdli-source {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: 10px var(--space-3);
  border-radius: var(--radius-md);
  border: var(--p-hairline) solid var(--color-line);
  background: var(--color-surface-sunken);
}

.pdli-source-label {
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
}

.pdli-source-value {
  color: var(--color-text);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  line-height: var(--leading-relaxed);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-all;
  user-select: text;
}

.pdli-source-hint {
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: var(--leading-relaxed);
}

.pdli-loading {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--color-text-muted);
  font-size: var(--text-sm);
}

.pdli-warning-box,
.pdli-danger-box,
.pdli-error-box {
  display: flex;
  flex-direction: column;
  gap: var(--space-1-5);
  padding: var(--space-3);
  border-radius: var(--radius-md);
}

.pdli-warning-box {
  border: var(--p-hairline) solid var(--color-warning-bd);
  background: var(--color-warning-soft);
}

.pdli-danger-box,
.pdli-error-box {
  gap: var(--space-2);
  border: var(--p-hairline) solid var(--color-danger-bd, var(--color-warning-bd));
  background: var(--color-danger-soft, var(--color-warning-soft));
}

.pdli-warning-head,
.pdli-danger-head,
.pdli-error-head {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
}

.pdli-warning-head {
  color: var(--color-warning);
}

.pdli-danger-head,
.pdli-error-head {
  color: var(--color-danger);
}

.pdli-box-icon {
  flex: none;
}

.pdli-box-desc {
  margin: 0;
  color: var(--color-text);
  font-size: var(--text-xs);
  line-height: var(--leading-relaxed);
  overflow-wrap: anywhere;
}

.pdli-lead {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  line-height: var(--leading-relaxed);
}

.pdli-list {
  margin: 0;
  padding: 2px 4px 2px 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 280px;
  overflow-y: auto;
  scrollbar-width: thin;
}

.pdli-item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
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

.pdli-install-error {
  margin: 0;
  color: var(--color-danger);
  font-size: var(--text-xs);
  line-height: var(--leading-relaxed);
  overflow-wrap: anywhere;
}
</style>

<style>
.ui-dialog.plugin-deep-link-install-dialog {
  width: min(420px, calc(100vw - 32px));
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-xl);
}

.plugin-deep-link-install-dialog .ui-dialog__head {
  align-items: flex-start;
  gap: 10px;
  padding: 20px 20px 12px;
}

.plugin-deep-link-install-dialog .ui-dialog__close {
  margin-top: 0;
}

.plugin-deep-link-install-dialog .ui-dialog__body {
  padding: 0 20px;
}

.plugin-deep-link-install-dialog .ui-dialog__foot {
  gap: var(--space-2);
  padding: 16px 20px 16px;
}

.plugin-deep-link-install-dialog .ui-dialog__foot .ui-button {
  height: 32px;
  padding: 0 14px;
  border-radius: var(--radius-button);
  font-size: var(--text-sm);
}

@media (max-width: 640px) {
  .ui-dialog.plugin-deep-link-install-dialog {
    width: 100%;
    border-radius: var(--radius-xl) var(--radius-xl) 0 0;
  }
}
</style>
