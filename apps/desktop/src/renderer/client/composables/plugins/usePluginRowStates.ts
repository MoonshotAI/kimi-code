import { computed, ref, watch, type ComputedRef } from 'vue';
import {
  doesPluginHavePendingApproval,
  doesPluginNeedInitialApproval,
} from '../../../core/lib';
import { useKimiI18n } from '../../../i18n';
import {
  isCapabilityRepairNeeded,
  isKimiCuPermissionMissing,
  isWebBridgeExtensionDisconnected,
  type PluginViewModel,
} from './usePlugins';
import type { useMcpAuthorization } from '../mcp/useMcpAuthorization';
import { classifyMcpAuthOutcome, notifyMcpAuthOutcome } from '../mcp/useMcpAuthFlow';
import { pluginOriginOf, pluginTargetId, trackExtensionManageOAuthFinished } from './pluginsTelemetry';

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
    const outcome = (['ok', 'error', 'cancelled'] as const).find((candidate) =>
      current.some((item) => classifyMcpAuthOutcome(item, false) === candidate),
    );
    if (outcome === undefined) return;
    trackExtensionManageOAuthFinished({
      objectType: 'plugin',
      entry: 'status_badge',
      targetId: pluginTargetId(row),
      origin: pluginOriginOf(row),
      outcome,
    });
    pendingAuthRow.value = null;
    const failed = current.find((item) => item.error !== undefined);
    notifyMcpAuthOutcome(t, outcome, row.displayName, failed?.error, failed?.errorKind);
  }

  const pendingAuthSnapshot = computed(() => {
    const row = pendingAuthRow.value;
    if (row === null) return '';
    return authStatesFor(row)
      .map((item) => `${item.status ?? ''}:${item.phase}:${item.error ?? ''}:${item.errorKind ?? ''}:${item.cancelled === true}`)
      .join('|');
  });

  watch(pendingAuthSnapshot, () => {
    if (pendingAuthRow.value !== null) settlePendingAuth(pendingAuthRow.value);
  });

  function attentionFor(row: PluginViewModel): PluginRowAttention | undefined {
    const plugin = row.installedPlugin;
    if (plugin === undefined || plugin.state === 'error' || plugin.managed) return undefined;
    if (doesPluginNeedInitialApproval(plugin)) {
      return {
        badge: { text: t('plugins.pendingAuth'), tone: 'warning' },
      };
    }
    if (!plugin.enabled) return undefined;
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
    if (doesPluginHavePendingApproval(plugin)) {
      return {
        badge: { text: t('plugins.pendingAuth'), tone: 'warning' },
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
    if (isCapabilityRepairNeeded(row)) {
      return {
        badge: { text: t('plugins.pendingConfig'), tone: 'warning' },
      };
    }
    return undefined;
  }

  return { rows, refreshAuthorizations, attentionFor };
}
