import { computed, ref, watch, type ComputedRef } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  isKimiCuPermissionMissing,
  isWebBridgeExtensionDisconnected,
  useMcpAuthorization,
  type PluginViewModel,
} from '@moonshot-ai/app-client/composables';
import { trackExtensionsAuthResult } from '../extensionsTelemetry';

export interface PluginRowAttention {
  text?: string;
  tone?: 'warning' | 'danger' | 'muted';
  loading?: boolean;
  actionLabel?: string;
  actionTone?: 'warning';
  busy?: boolean;
  authorizationUrl?: string;
  authorized?: boolean;
  openDetails?: boolean;
  run?: () => void;
  cancel?: () => void;
}

export function usePluginRowStates(
  rows: ComputedRef<readonly PluginViewModel[]>,
  guides: {
    cuPermissionWaiting: ComputedRef<boolean> | { value: boolean };
    openWebBridgeGuide: (entry: 'list') => void;
    requestCuPermissionsFromList: () => Promise<void>;
  },
) {
  const { t } = useI18n();
  const { states, refresh, authorizePlugin, cancel } = useMcpAuthorization();
  const pendingAuthRow = ref<PluginViewModel | null>(null);
  const authorizedRowIds = ref<ReadonlySet<string>>(new Set());

  function runtimePrefix(row: PluginViewModel): string | undefined {
    const id = row.installedPlugin?.id;
    return id === undefined ? undefined : `plugin-${id}:`;
  }

  function authEntriesFor(row: PluginViewModel) {
    const prefix = runtimePrefix(row);
    if (prefix === undefined) return [];
    return Object.entries(states).filter(([key]) => key.startsWith(prefix));
  }

  function authStatesFor(row: PluginViewModel) {
    return authEntriesFor(row).map(([, value]) => value);
  }

  async function refreshAuthorizations(): Promise<void> {
    const targets = rows.value.filter(
      (row) =>
        row.installedPlugin !== undefined &&
        row.installedPlugin.enabled &&
        !row.installedPlugin.managed &&
        row.installedPlugin.enabledMcpServerCount > 0,
    );
    await Promise.allSettled(targets.map((row) => refresh(row.installedPlugin!.id)));
  }

  function startAuthorization(row: PluginViewModel): void {
    const id = row.installedPlugin?.id;
    if (id === undefined) return;
    pendingAuthRow.value = row;
    void authorizePlugin(id).then(() => {
      const current = authStatesFor(row);
      if (current.length === 0 || !current.some((item) => item.phase === 'waiting' || item.phase === 'starting')) {
        settlePendingAuth(row);
      }
    });
  }

  function settlePendingAuth(row: PluginViewModel): void {
    if (pendingAuthRow.value !== row) return;
    const current = authStatesFor(row);
    if (current.some((item) => item.status === 'oauth-authorized' && item.phase === 'idle' && !item.error)) {
      trackExtensionsAuthResult(row, 'success');
      authorizedRowIds.value = new Set([...authorizedRowIds.value, row.id]);
      pendingAuthRow.value = null;
      return;
    }
    if (current.some((item) => item.error !== undefined)) {
      trackExtensionsAuthResult(row, 'failed');
      pendingAuthRow.value = null;
      return;
    }
    if (current.some((item) => item.cancelled === true)) {
      trackExtensionsAuthResult(row, 'cancelled');
      pendingAuthRow.value = null;
    }
  }

  const pendingAuthSnapshot = computed(() => {
    const row = pendingAuthRow.value;
    if (row === null) return '';
    return authStatesFor(row)
      .map((item) => `${item.status ?? ''}:${item.phase}:${item.error ?? ''}:${item.cancelled === true}`)
      .join('|');
  });

  watch(pendingAuthSnapshot, () => {
    if (pendingAuthRow.value !== null) settlePendingAuth(pendingAuthRow.value);
  });

  function attentionFor(row: PluginViewModel): PluginRowAttention | undefined {
    const plugin = row.installedPlugin;
    if (plugin === undefined) return undefined;
    if (plugin.state === 'error') {
      return {
        text: t('extensions.pluginUnavailable'),
        tone: 'danger',
        actionLabel: t('extensions.viewReason'),
        openDetails: true,
      };
    }
    if (!plugin.enabled || plugin.managed) return undefined;
    const entries = authEntriesFor(row);
    const auth = entries.map(([, value]) => value);
    const pending = entries.find(([, item]) => item.phase === 'waiting' || item.phase === 'starting');
    if (pending !== undefined) {
      const [runtimeName, item] = pending;
      return {
        text: t('extensions.authorizing'),
        tone: 'muted',
        loading: true,
        busy: true,
        authorizationUrl: item.authorizationUrl,
        cancel: () => void cancel(runtimeName),
      };
    }
    if (auth.some((item) => item.error !== undefined)) {
      return {
        text: t('extensions.authFailed'),
        tone: 'danger',
        actionLabel: t('extensions.retryAuth'),
        actionTone: 'warning',
        run: () => startAuthorization(row),
      };
    }
    if (auth.some((item) => item.status === 'oauth-required' || item.status === 'oauth-expired')) {
      return {
        actionLabel: t('extensions.authorize'),
        actionTone: 'warning',
        run: () => startAuthorization(row),
      };
    }
    if (authorizedRowIds.value.has(row.id)) {
      return { authorized: true };
    }
    if (isWebBridgeExtensionDisconnected(row)) {
      return {
        actionLabel: t('extensions.configure'),
        actionTone: 'warning',
        run: () => guides.openWebBridgeGuide('list'),
      };
    }
    if (isKimiCuPermissionMissing(row)) {
      return {
        actionLabel: t('extensions.configure'),
        actionTone: 'warning',
        busy: guides.cuPermissionWaiting.value,
        run: () => void guides.requestCuPermissionsFromList(),
      };
    }
    return undefined;
  }

  return { rows, refreshAuthorizations, attentionFor };
}
