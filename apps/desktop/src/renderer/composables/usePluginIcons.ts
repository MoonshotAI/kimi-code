import { ref } from 'vue';
import { resolveBuiltinIconName, type IconName } from '../ui/icons/icons';

export function resolvePluginIcon(raw: string | undefined, iconName?: IconName): IconName {
  return resolveBuiltinIconName(iconName) ?? resolveBuiltinIconName(raw) ?? 'plugin';
}

export function useFailedIconUrls(): {
  hasValidIconUrl: (key: string, iconUrl: string | undefined) => iconUrl is string;
  markIconUrlFailed: (key: string, iconUrl: string | undefined) => void;
} {
  const failedIconUrls = ref<Record<string, string>>({});

  function hasValidIconUrl(key: string, iconUrl: string | undefined): iconUrl is string {
    return Boolean(iconUrl && failedIconUrls.value[key] !== iconUrl);
  }

  function markIconUrlFailed(key: string, iconUrl: string | undefined): void {
    if (!iconUrl) return;
    failedIconUrls.value = {
      ...failedIconUrls.value,
      [key]: iconUrl,
    };
  }

  return { hasValidIconUrl, markIconUrlFailed };
}
