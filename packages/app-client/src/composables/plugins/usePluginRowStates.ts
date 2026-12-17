import { computed, ref, watch, type ComputedRef } from 'vue';
import { useKimiI18n } from '@moonshot-ai/app-i18n';
import {
  isKimiCuPermissionMissing,
  isWebBridgeExtensionDisconnected,
  type PluginViewModel,
} from './usePlugins';
import type { useMcpAuthorization } from '../mcp/useMcpAuthorization';
import { toast } from '../../client/toast';
import { pluginOriginOf, pluginTargetId, trackPluginManageOAuthFinished } from './pluginsTelemetry';
import { showMcpAuthFailedToast } from '../mcp/mcpAuthPresentation';

export interface PluginRowStatusBadge {
  text: string;
  tone: 'warning' | 'danger' | 'muted';
  loading?: boolean;
}

export interface PluginRowAttention {
  badge?: PluginRowStatusBadge;
  actionLabel?: string;
  busy?: boolean;
  authorizationUrl?: string;
  run?: () => void;
  cancel?: () => void;
}

export function usePluginRowStates(
  rows: ComputedRef<readonly PluginViewModel[]>,
  guides: {
    cuPermissionWaiting: ComputedRef<boolean> | { value: boolean };
    openWebBridgeGuide: (entry: 'status_badge') => void;
    requestCuPermissionsFromList: () => Promise<void>;
  },
  authorization: Pick<ReturnType<typeof useMcpAuthorization>, 'states' | 'refresh' | 'authorizePlugin' | 'cancel'>,
) {
  const { t } = useKimiI18n();
  const { states, refresh, authorizePlugin, cancel } = authorization;
  const pendingAuthRow = ref<PluginViewModel | null>(null);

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
    const report = (outcome: 'ok' | 'error' | 'cancelled'): void => {
      trackPluginManageOAuthFinished({
        objectType: 'plugin',
        entry: 'status_badge',
        targetId: pluginTargetId(row),
        origin: pluginOriginOf(row),
        outcome,
      });
      pendingAuthRow.value = null;
    };
    if (current.some((item) => item.status === 'oauth-authorized' && item.phase === 'idle' && !item.error)) {
      report('ok');
      toast({
        layout: 'bar',
        mode: 'replace',
        variant: 'success',
        title: t('plugins.authorizedToast', { name: row.displayName }),
        duration: 3_000,
      });
      return;
    }
    if (current.some((item) => item.error !== undefined)) {
      report('error');
      showMcpAuthFailedToast(t);
      return;
    }
    if (current.some((item) => item.cancelled === true)) {
      report('cancelled');
      showMcpAuthFailedToast(t);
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
    if (plugin === undefined || plugin.state === 'error' || !plugin.enabled || plugin.managed) return undefined;
    const entries = authEntriesFor(row);
    const auth = entries.map(([, value]) => value);
    const pending = entries.find(([, item]) => item.phase === 'waiting' || item.phase === 'starting');
    if (pending !== undefined) {
      const [runtimeName, item] = pending;
      return {
        badge: { text: t('plugins.authorizing'), tone: 'muted', loading: true },
        busy: true,
        authorizationUrl: item.authorizationUrl,
        cancel: () => void cancel(runtimeName),
      };
    }
    if (
      auth.some((item) =>
        item.status === 'oauth-required' ||
        item.status === 'oauth-expired' ||
        (item.status !== 'oauth-authorized' && (item.error !== undefined || item.cancelled === true)),
      )
    ) {
      return {
        badge: { text: t('plugins.pendingAuth'), tone: 'warning' },
        actionLabel: t('plugins.authorize'),
        run: () => startAuthorization(row),
      };
    }
    if (isWebBridgeExtensionDisconnected(row)) {
      return {
        badge: { text: t('plugins.pendingConfig'), tone: 'warning' },
        actionLabel: t('plugins.configure'),
        run: () => guides.openWebBridgeGuide('status_badge'),
      };
    }
    if (isKimiCuPermissionMissing(row)) {
      return {
        badge: { text: t('plugins.pendingConfig'), tone: 'warning' },
        actionLabel: t('plugins.configure'),
        busy: guides.cuPermissionWaiting.value,
        run: () => void guides.requestCuPermissionsFromList(),
      };
    }
    return undefined;
  }

  return { rows, refreshAuthorizations, attentionFor };
}
