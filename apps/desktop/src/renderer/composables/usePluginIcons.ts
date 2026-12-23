import { ref } from 'vue';
import { ICONS, type IconName } from '@moonshot-ai/app-ui/icons';

export function resolvePluginIcon(raw: string | undefined, iconName?: IconName): IconName {
  if (iconName && iconName in ICONS && Object.hasOwn(ICONS, iconName)) return iconName;
  if (raw && raw in ICONS && Object.hasOwn(ICONS, raw)) return raw as IconName;
  return 'plugin';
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
