import { createApp, type Component } from 'vue';
import { useAppearance, useFontPrefs } from '@moonshot-ai/app-core';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import { KimiI18nKey, type KimiI18nApi } from '@moonshot-ai/app-i18n';
import { createKimiToast, setKimiClientDeps } from '@moonshot-ai/app-client/client';
import { AppToasts } from '@moonshot-ai/app-components';
import { clientPinia, notificationsStore } from '@moonshot-ai/app-client/stores';
import { getIcon, type IconName } from '@moonshot-ai/app-client/icons';
import {
  configureTrace,
  installClientErrorCapture,
  reportRendererException,
  sessionExportTraceToJsonl,
  traceClientEvent,
  traceKeyEvent,
} from '@moonshot-ai/app-client/trace';
import { getKimiWebApi } from './api';
import { i18n } from './i18n';
import BrowserChatLayer from './components/browser-chat-layer/BrowserChatLayer.vue';
import './style.css';

configureTrace({ logPrefix: '[kimi-code:chat-layer]', logFilePrefix: 'kimi-code-chat-layer-log' });
installClientErrorCapture();
useFontPrefs();

const appearance = useAppearance();
window.addEventListener('storage', event => {
  if (event.key === 'kimi-web.color-scheme' && (event.newValue === 'light' || event.newValue === 'dark' || event.newValue === 'system')) appearance.setColorScheme(event.newValue);
  if (event.key === 'kimi-web.font-scale' && (event.newValue === 'small' || event.newValue === 'medium' || event.newValue === 'large' || event.newValue === 'xlarge')) appearance.setFontScale(event.newValue);
});

setKimiClientDeps({
  api: getKimiWebApi,
  t: (key, params) => (params === undefined ? i18n.global.t(key) : i18n.global.t(key, params)),
  traceClientEvent,
  traceKeyEvent: (event, info) => traceKeyEvent(event as never, info),
  sessionExportTraceToJsonl,
  sessionUrlRouting: false,
});

const app = createApp(BrowserChatLayer as Component).use(i18n);
app.config.errorHandler = (err, _instance, info) => reportRendererException(err, info);
app.use(clientPinia);
notificationsStore().notifyEnabled = false;
const kimiI18n: KimiI18nApi = {
  t: (key, params) => i18n.global.t(key, params as never),
};
app.provide(KimiI18nKey, kimiI18n);
app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
app.use(createKimiToast(AppToasts as Component));
app.mount('#app');
