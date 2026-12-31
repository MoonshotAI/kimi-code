import { computed, nextTick, provide, ref, watch } from 'vue';
import type { ShortcutActionId } from '../../shared/action-ids';
import type { BrowserSettingsSection } from '../../shared/browser-data';
import type { AppConfigPatch } from '../api/types';
import type { ColorScheme, FontScale } from '../client/client';
import { useAppDialogs, useIsMobile } from '../client/composables';
import { authStore, configStore } from '../client/stores';
import { useAppearance } from '../core/composables';
import { browserFeatureDisabled, browserManualAllowed } from '../lib/browserPolicy';
import { OpenShortcutSettingsKey } from '../lib/shortcutSettings';
import { track } from '../lib/track';

export interface SettingsNavigationHost {
  confirmDiscard: () => Promise<boolean> | boolean | undefined;
  openBrowserUrl: (url: string) => Promise<unknown> | undefined;
}

export function useSettingsNavigation(host: SettingsNavigationHost) {
  const { showSettings, showMobileSettings, settingsInitialTab, settingsHighlightKey, configSaving } = useAppDialogs();
  const { setColorScheme, setFontScale } = useAppearance();
  const { updateConfig } = configStore();
  const { checkAuth } = authStore();
  const isMobile = useIsMobile();

  const settingsBrowserSection = ref<BrowserSettingsSection>('settings');
  const browserSettingsRequested = ref(false);
  watch(showSettings, (open) => {
    if (!open) browserSettingsRequested.value = false;
  });

  const settingsShortcutAction = ref<ShortcutActionId>();
  provide(OpenShortcutSettingsKey, (action) => {
    settingsShortcutAction.value = action;
    showSettings.value = true;
  });
  watch(showSettings, (open) => {
    if (!open) settingsShortcutAction.value = undefined;
  });

  const settingsTab = computed(() => {
    if (browserSettingsRequested.value && !browserFeatureDisabled.value) return 'browser';
    return settingsShortcutAction.value ? 'shortcuts' : settingsInitialTab.value;
  });
  const settingsHighlight = computed(() =>
    browserSettingsRequested.value || settingsShortcutAction.value ? undefined : settingsHighlightKey.value,
  );

  async function openSettingsAt(apply: () => void): Promise<void> {
    if (showSettings.value) {
      showSettings.value = false;
      await nextTick();
    }
    settingsInitialTab.value = undefined;
    settingsShortcutAction.value = undefined;
    browserSettingsRequested.value = false;
    settingsBrowserSection.value = 'settings';
    apply();
    showSettings.value = true;
  }

  function openBrowserSettings(section: BrowserSettingsSection): void {
    if (browserFeatureDisabled.value) return;
    settingsInitialTab.value = undefined;
    browserSettingsRequested.value = true;
    settingsBrowserSection.value = section;
    showSettings.value = true;
  }

  async function openBrowserUrlFromSettings(url: string): Promise<void> {
    if (!browserManualAllowed.value) return;
    closeSettings();
    await nextTick();
    await host.openBrowserUrl(url);
  }

  function closeSettings(): void {
    showSettings.value = false;
    settingsInitialTab.value = undefined;
    settingsBrowserSection.value = 'settings';
  }

  function toggleSettings(): void {
    if (isMobile.value) {
      showMobileSettings.value = !showMobileSettings.value;
    } else if (showSettings.value) {
      void Promise.resolve(host.confirmDiscard()).then((discard) => {
        if (discard) showSettings.value = false;
      });
    } else {
      showSettings.value = true;
    }
  }

  function setColorSchemeFromSettings(
    scheme: ColorScheme,
    sourcePanel: 'settings' | 'mobile_settings' = 'settings',
  ): void {
    setColorScheme(scheme);
    track('settings_changed', { key: 'theme', value: scheme, source_panel: sourcePanel });
  }

  function setFontScaleFromSettings(
    scale: FontScale,
    sourcePanel: 'settings' | 'mobile_settings' = 'settings',
  ): void {
    setFontScale(scale);
    track('settings_changed', { key: 'font-size', value: scale, source_panel: sourcePanel });
  }

  async function handleUpdateConfig(patch: AppConfigPatch): Promise<void> {
    configSaving.value = true;
    try {
      const saved = await updateConfig(patch);
      if (saved) {
        await checkAuth();
      }
    } finally {
      configSaving.value = false;
    }
  }

  return {
    settingsBrowserSection,
    settingsShortcutAction,
    settingsTab,
    settingsHighlight,
    openSettingsAt,
    openBrowserSettings,
    openBrowserUrlFromSettings,
    closeSettings,
    toggleSettings,
    setColorSchemeFromSettings,
    setFontScaleFromSettings,
    handleUpdateConfig,
  };
}
