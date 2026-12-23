import './uiPreferencesBoot';
import type { Component } from 'vue';
import { useAppearance, useFontPrefs } from './core';
import { createKimiToast, setKimiClientDeps } from './client/client';
import { AppToasts } from './features';
import { notificationsStore } from './client/stores';
import { configureTrace, installClientErrorCapture } from './client/lib/trace';
import { createRendererApp, rendererClientDeps } from './lib/rendererApp';
import BrowserChatLayer from './components/browser-chat-layer/BrowserChatLayer.vue';
import './style.css';

configureTrace({ logPrefix: '[kimi-code:chat-layer]', logFilePrefix: 'kimi-code-chat-layer-log' });
installClientErrorCapture();
useFontPrefs();

const appearance = useAppearance();
window.addEventListener('storage', appearance.followStorageChange);

setKimiClientDeps({ ...rendererClientDeps, sessionUrlRouting: false });

const app = createRendererApp(BrowserChatLayer as Component);
notificationsStore().notifyEnabled = false;
app.use(createKimiToast(AppToasts as Component));
app.mount('#app');
