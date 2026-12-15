import './uiPreferencesBoot';
import type { Component } from 'vue';
import { useAppearance, useFontPrefs } from '@moonshot-ai/app-core';
import { createKimiToast, setKimiClientDeps } from '@moonshot-ai/app-client/client';
import { AppToasts } from '@moonshot-ai/app-components';
import { notificationsStore } from '@moonshot-ai/app-client/stores';
import { configureTrace, installClientErrorCapture } from '@moonshot-ai/app-client/trace';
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
