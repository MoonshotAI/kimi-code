import './uiPreferencesBoot';
import { createApp } from 'vue';
import { IconResolverKey } from './ui';
import { KimiI18nKey, type KimiI18nApi } from './i18n';
import App from './App.vue';
import BrandLogo from './components/onboarding/BrandLogo.vue';
import { FontPreviewBrandKey } from './features';
import i18n from './locale';
import { initClientApi, setKimiClientDeps, setSessionLifecycleHandlers, startKimiClient } from './client/client';
import { createKimiToast } from './client/client';
import DesktopAppToasts from './components/DesktopAppToasts.vue';
import { clientPinia } from './client/stores';
import { initVibrancy } from './composables/useVibrancy';
import { useFontPrefs } from './core/composables';
import { isDesktop, hasCustomTitleBar, isMacosDesktop, isWindowsDesktop } from './core/lib';
import { destroyPanelSessionSnapshot, panelDraftContextKey, forkPanelBrowserTabs } from './client/composables';
import { getNativeBrowserBridge } from './lib/nativeBrowser';
import { browserManualAllowed } from './lib/browserPolicy';
import { copyBrowserReceipts, deleteBrowserReceipts } from './lib/browserReceipts';
import { createBrowserId } from '../shared/browser';
import { clonedBrowserTabPayload } from './lib/browserTabClone';
import { getIcon, type IconName } from './ui/icons/icons';
import {
  configureTrace,
  installClientErrorCapture,
  reportRendererException,
} from './client/lib/trace';
import { isBenignWindowError, reportRendererError } from './debug/rendererErrors';
import {
  setPluginsShelfEventHandler,
  setProductTracker,
  setSessionIntentConsumer,
} from './client/contracts';
import { productTracker } from './lib/track';
import { setComposerKeymapResolver } from './client/contracts';
import { desktopComposerKeymapResolver } from './lib/composerKeymap';
import { getKimiWebApi as getDaemonApi } from './api';
import { nativeTerminalDraftKey, useNativeTerminal } from './composables/useNativeTerminal';
import { handlePluginsShelfEvent } from './client/composables';
import { consumeSessionIntent } from './lib/session-intent';
import { reportStartupMilestone } from './lib/startupMilestones';
import './style.css';

const desktopVariant = typeof __KIMI_CODE_DESKTOP__ !== 'undefined' && __KIMI_CODE_DESKTOP__;

configureTrace(
  desktopVariant
    ? {
        logPrefix: '[kimi-code]',
        logFilePrefix: 'kimi-code-log',
        ignoreWindowError: isBenignWindowError,
        onRendererError: reportRendererError,
      }
    : { logPrefix: '[kimi-web]', logFilePrefix: 'kimi-web-log' },
);
installClientErrorCapture();
useFontPrefs();

if (desktopVariant) {
  setProductTracker(productTracker);
  setComposerKeymapResolver(desktopComposerKeymapResolver);
}

initClientApi(getDaemonApi());
setSessionIntentConsumer(consumeSessionIntent);
setPluginsShelfEventHandler(handlePluginsShelfEvent);

setKimiClientDeps({
  t: (key, params) => (params === undefined ? i18n.global.t(key) : i18n.global.t(key, params)),
  locale: () => i18n.global.locale.value,
});

setSessionLifecycleHandlers({
  onSessionDestroyed: (sessionId) => {
    useNativeTerminal().destroySession(sessionId);
    destroyPanelSessionSnapshot(sessionId);
  },
  onSessionDeleted: deleteBrowserReceipts,
  onSessionForked: async (source, target) => {
    await copyBrowserReceipts(source, target);
    if (!browserManualAllowed.value) return;
    const bridge = getNativeBrowserBridge();
    if (bridge === null) return;
    await forkPanelBrowserTabs(source, target, async (payload) => {
      const browserId = createBrowserId();
      const state = await bridge.browserClone(payload.browserId, browserId);
      return clonedBrowserTabPayload(payload, browserId, state);
    });
  },
  onWorkspaceDestroyed: (workspaceId, _root, sessionIds) => {
    const terminals = useNativeTerminal();
    for (const id of sessionIds) {
      terminals.destroySession(id);
      destroyPanelSessionSnapshot(id);
    }
    terminals.destroySession(nativeTerminalDraftKey(workspaceId));
    destroyPanelSessionSnapshot(panelDraftContextKey(workspaceId));
  },
});

startKimiClient();

const app = createApp(App).use(i18n);
app.config.errorHandler = (err, _instance, info) => reportRendererException(err, info);
app.use(clientPinia);
const kimiI18n: KimiI18nApi = {
  t: (key, params) => i18n.global.t(key, params as never),
};
app.provide(KimiI18nKey, kimiI18n);
app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
app.provide(FontPreviewBrandKey, BrandLogo);
app.use(createKimiToast(DesktopAppToasts));

if (isMacosDesktop) {
  document.documentElement.classList.add('macos-desktop');
  initVibrancy();
}

if (isWindowsDesktop) document.documentElement.classList.add('windows-desktop');

if (hasCustomTitleBar) document.documentElement.classList.add('custom-titlebar');

app.mount('#app');
if (desktopVariant) reportStartupMilestone('ui-mounted');

if (isDesktop) {
  const bridge = (window as unknown as { kimiDesktop?: { setTheme: (s: 'light' | 'dark' | 'system') => void } }).kimiDesktop;
  if (bridge) {
    const report = () => {
      const v = document.documentElement.dataset.colorScheme;
      bridge.setTheme(v === 'light' || v === 'dark' ? v : 'system');
    };
    new MutationObserver(report).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-color-scheme'],
    });
    report();
  }
}
