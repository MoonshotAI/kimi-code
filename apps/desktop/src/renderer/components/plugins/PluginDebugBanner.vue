<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Badge, Button, Icon } from '@moonshot-ai/app-ui';
import { requestPluginDetailsFocus, usePlugins } from '@moonshot-ai/app-client/composables';
import {
  canTogglePluginDebugDevTools,
  reloadPluginSandbox,
  togglePluginDebugDevTools,
  useUiPlugins,
} from '@moonshot-ai/app-client/plugins';

const props = defineProps<{
  pluginId: string;
}>();

const emit = defineEmits<{
  openSettings: [pluginId: string];
}>();

const { t, locale } = useI18n();
const { state: shelfState, rows, busyKey } = usePlugins({ locale });
const { pluginDiagnostics, pluginCrashErrors } = useUiPlugins();

const installedPlugin = computed(() =>
  shelfState.installed.find((item) => item.id === props.pluginId),
);

const pluginRow = computed(() =>
  rows.value.find(
    (row) => row.installedPlugin?.id === props.pluginId || row.id === props.pluginId,
  ),
);

const displayName = computed(
  () => installedPlugin.value?.displayName || pluginRow.value?.displayName || props.pluginId,
);

const version = computed(
  () => installedPlugin.value?.version ?? pluginRow.value?.catalogEntry?.version ?? null,
);

const errorCount = computed(() => {
  const count = pluginDiagnostics[props.pluginId]?.length ?? 0;
  if (count > 0) return count;
  return pluginCrashErrors[props.pluginId] ? 1 : 0;
});

const errorLabel = computed(() =>
  errorCount.value === 1
    ? t('settings.plugins.debugErrorSingle')
    : t('settings.plugins.debugErrorCount', { count: errorCount.value }),
);

const localReloading = ref(false);
const reloadBusy = computed(
  () => localReloading.value || shelfState.busy[busyKey(props.pluginId, 'reload')] === true,
);

const devToolsAvailable = computed(() => canTogglePluginDebugDevTools());

async function onReload(): Promise<void> {
  if (reloadBusy.value) return;
  localReloading.value = true;
  try {
    await reloadPluginSandbox(props.pluginId);
  } finally {
    localReloading.value = false;
  }
}

async function onToggleDevTools(): Promise<void> {
  if (!devToolsAvailable.value) return;
  await togglePluginDebugDevTools();
}

function onOpenSettings(): void {
  requestPluginDetailsFocus(props.pluginId);
  emit('openSettings', props.pluginId);
}
</script>

<template>
  <div
    class="plugin-debug-banner"
    role="region"
    :aria-label="t('settings.plugins.debugWindowBadge')"
    data-testid="plugin-debug-banner"
  >
    <div class="pdb-meta">
      <Badge size="sm" variant="neutral" class="pdb-badge">
        {{ t('settings.plugins.debugWindowBadge') }}
      </Badge>
      <span class="pdb-name" data-testid="plugin-debug-name">{{ displayName }}</span>
      <span v-if="version" class="pdb-version" data-testid="plugin-debug-version">
        v{{ version }}
      </span>
      <button
        v-if="errorCount > 0"
        type="button"
        class="pdb-errors"
        :title="t('settings.plugins.debugViewErrorsTooltip')"
        data-testid="plugin-debug-errors-btn"
        @click="onOpenSettings"
      >
        <Icon name="alert-triangle" size="sm" />
        <span>{{ errorLabel }}</span>
      </button>
    </div>
    <div class="pdb-actions">
      <Button
        size="xs"
        variant="secondary"
        :loading="reloadBusy"
        :disabled="reloadBusy"
        data-testid="plugin-debug-reload-btn"
        @click="onReload"
      >
        <Icon name="refresh" size="sm" />
        {{ t('settings.plugins.debugReloadPlugin') }}
      </Button>
      <Button
        v-if="devToolsAvailable"
        size="xs"
        variant="secondary"
        data-testid="plugin-debug-devtools-btn"
        @click="onToggleDevTools"
      >
        <Icon name="terminal" size="sm" />
        {{ t('settings.plugins.debugToggleDevTools') }}
      </Button>
      <Button
        size="xs"
        variant="secondary"
        data-testid="plugin-debug-settings-btn"
        @click="onOpenSettings"
      >
        <Icon name="settings" size="sm" />
        {{ t('settings.plugins.debugOpenSettings') }}
      </Button>
    </div>
  </div>
</template>

<style scoped>
.plugin-debug-banner {
  height: 34px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: 0 var(--space-3);
  background: var(--color-surface-sunken);
  border-bottom: var(--p-hairline) solid var(--color-line);
  color: var(--color-text);
  font-size: var(--text-xs);
  box-sizing: border-box;
  user-select: none;
}

.pdb-meta {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  flex: 1;
}

.pdb-badge {
  flex: none;
}

.pdb-name {
  color: var(--color-text);
  font-weight: var(--weight-medium);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pdb-version {
  flex: none;
  color: var(--color-text-faint);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
}

.pdb-errors {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  height: 22px;
  padding: 0 var(--space-2);
  border-radius: var(--radius-full);
  border: var(--p-hairline) solid var(--color-danger-bd, var(--color-warning-bd));
  background: var(--color-danger-soft, var(--color-warning-soft));
  color: var(--color-danger);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}

.pdb-errors:hover {
  border-color: var(--color-danger);
}

.pdb-errors:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}

.pdb-actions {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  flex: none;
}
</style>
