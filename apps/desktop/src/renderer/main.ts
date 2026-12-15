import './uiPreferencesBoot';
import type { Component } from 'vue';
import App from './App.vue';
import BrandLogo from './components/onboarding/BrandLogo.vue';
import { FontPreviewBrandKey } from '@moonshot-ai/app-components';
import { setKimiClientDeps, setSessionLifecycleHandlers } from '@moonshot-ai/app-client/client';
import { createKimiToast } from '@moonshot-ai/app-client/client';
import { AppToasts } from '@moonshot-ai/app-components';
import { initVibrancy } from './composables/useVibrancy';
import { useFontPrefs } from '@moonshot-ai/app-core/composables';
import { isDesktop, hasCustomTitleBar, isMacosDesktop, isWindowsDesktop } from '@moonshot-ai/app-core/lib';
import { destroyPanelSessionSnapshot, panelDraftContextKey, forkPanelBrowserTabs } from '@moonshot-ai/app-client/composables';
import { getNativeBrowserBridge } from './lib/nativeBrowser';
import { copyBrowserReceipts, deleteBrowserReceipts } from './lib/browserReceipts';
import { createBrowserId } from '../shared/browser';
import { clonedBrowserTabPayload } from './lib/browserTabClone';
import { configureTrace, installClientErrorCapture } from '@moonshot-ai/app-client/trace';
import { isBenignWindowError, reportRendererError } from './debug/rendererErrors';
import {
  setPluginsShelfEventHandler,
  setProductTracker,
  setSessionIntentConsumer,
} from '@moonshot-ai/app-client/contracts';
import { productTracker } from './lib/track';
import { setComposerKeymapResolver } from '@moonshot-ai/app-client/contracts';
import { desktopComposerKeymapResolver } from './lib/composerKeymap';
import { createRendererApp, rendererClientDeps } from './lib/rendererApp';
import { nativeTerminalDraftKey, useNativeTerminal } from './composables/useNativeTerminal';
import { handlePluginsShelfEvent } from '@moonshot-ai/app-client/composables';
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

setSessionIntentConsumer(consumeSessionIntent);
setPluginsShelfEventHandler(handlePluginsShelfEvent);

setKimiClientDeps(rendererClientDeps);

setSessionLifecycleHandlers({
  onSessionDestroyed: (sessionId) => {
    useNativeTerminal().destroySession(sessionId);
    destroyPanelSessionSnapshot(sessionId);
  },
  onSessionDeleted: deleteBrowserReceipts,
  onSessionForked: async (source, target) => {
    await copyBrowserReceipts(source, target);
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

const app = createRendererApp(App as Component);
app.provide(FontPreviewBrandKey, BrandLogo as Component);
app.use(createKimiToast(AppToasts as Component));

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
