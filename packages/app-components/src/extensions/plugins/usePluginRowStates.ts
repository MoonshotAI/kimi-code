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
  text: string;
  tone: 'warning' | 'danger';
  actionLabel: string;
  busy: boolean;
  run: () => void;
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
  const { states, refresh, authorizePlugin } = useMcpAuthorization();
  const pendingAuthRow = ref<PluginViewModel | null>(null);

  function runtimePrefix(row: PluginViewModel): string | undefined {
    const id = row.installedPlugin?.id;
    return id === undefined ? undefined : `plugin-${id}:`;
  }

  function authStatesFor(row: PluginViewModel) {
    const prefix = runtimePrefix(row);
    if (prefix === undefined) return [];
    return Object.entries(states)
      .filter(([key]) => key.startsWith(prefix))
      .map(([, value]) => value);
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
    if (plugin === undefined || !plugin.enabled || plugin.managed) return undefined;
    const auth = authStatesFor(row);
    if (auth.some((item) => item.phase === 'waiting' || item.phase === 'starting')) {
      return { text: t('extensions.authorizing'), tone: 'warning', actionLabel: t('extensions.authorize'), busy: true, run: () => {} };
    }
    if (auth.some((item) => item.error !== undefined)) {
      return { text: t('extensions.authFailed'), tone: 'danger', actionLabel: t('extensions.retryAuth'), busy: false, run: () => startAuthorization(row) };
    }
    if (auth.some((item) => item.status === 'oauth-required' || item.status === 'oauth-expired')) {
      return {
        text: t('extensions.needsAuth', { name: row.displayName }),
        tone: 'warning',
        actionLabel: t('extensions.authorize'),
        busy: false,
        run: () => startAuthorization(row),
      };
    }
    if (isWebBridgeExtensionDisconnected(row)) {
      return {
        text: t('extensions.webBridgeNeedsConfig'),
        tone: 'warning',
        actionLabel: t('extensions.configure'),
        busy: false,
        run: () => guides.openWebBridgeGuide('list'),
      };
    }
    if (isKimiCuPermissionMissing(row)) {
      return {
        text: t('extensions.cuNeedsConfig'),
        tone: 'warning',
        actionLabel: t('extensions.configure'),
        busy: guides.cuPermissionWaiting.value,
        run: () => void guides.requestCuPermissionsFromList(),
      };
    }
    return undefined;
  }

  return { rows, refreshAuthorizations, attentionFor };
}
