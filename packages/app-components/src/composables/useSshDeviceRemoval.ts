import { useI18n } from 'vue-i18n';
import type { AppDevice } from '@moonshot-ai/app-core/api';
import { deviceDisplayName } from '@moonshot-ai/app-core/lib';
import { useConfirmDialog } from '@moonshot-ai/app-client/composables';
import { devicesStore } from '@moonshot-ai/app-client/stores';

export function useSshDeviceRemoval(): (device: AppDevice) => Promise<boolean> {
  const { t } = useI18n();
  const { confirm } = useConfirmDialog();
  const store = devicesStore();
  return async (device) => {
    const confirmed = await confirm({
      title: t('settings.devices.deleteTitle'),
      message: t('settings.devices.deleteMessage', { name: deviceDisplayName(device) }),
      confirmLabel: t('settings.devices.delete'),
      variant: 'danger',
    });
    if (!confirmed) return false;
    await store.remove(device.id);
    return true;
  };
}
