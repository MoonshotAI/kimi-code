import { computed, onUnmounted } from 'vue';
import { getKimiWebApi } from '../api';
import { useUpdateStatus } from '../client/composables';
import { configStore } from '../client/stores';
import {
  CLIENT_UPGRADE_POLICY_CONFIG_NAME,
  createForcedUpgradeController,
  resolveForcedUpgradeChannel,
} from '../lib/forcedUpgrade';

export function useForcedUpgrade() {
  const update = useUpdateStatus();
  const config = configStore();
  const currentVersion = typeof __KIMI_CLIENT_VERSION__ === 'string' ? __KIMI_CLIENT_VERSION__ : '';
  const ready = computed(() => config.config !== null);
  const channel = computed(() => resolveForcedUpgradeChannel(
    currentVersion,
    config.config?.updateChannel,
  ));
  const controller = createForcedUpgradeController({
    currentVersion,
    supported: !import.meta.env.DEV && currentVersion !== '' && !currentVersion.includes('-preview.') && update.canCheck,
    ready,
    status: update.status,
    channel,
    fetchPolicy: () => getKimiWebApi().getClientConfig(CLIENT_UPGRADE_POLICY_CONFIG_NAME, { background: false }),
    check: update.check,
    download: update.download,
    install: update.install,
  });

  const percent = computed(() => update.status.value.percent ?? 0);
  const releaseNotes = computed(() => update.status.value.releaseNotes);

  onUnmounted(controller.dispose);

  return { ...controller, currentVersion, percent, releaseNotes };
}
