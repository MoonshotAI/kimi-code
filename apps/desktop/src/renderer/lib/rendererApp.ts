import { createApp, type App, type Component } from 'vue';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import { getIcon, type IconName } from '@moonshot-ai/app-ui/icons';
import { KimiI18nKey, type KimiI18nApi } from '@moonshot-ai/app-i18n';
import type { KimiClientDeps } from '@moonshot-ai/app-client/client';
import { clientPinia } from '@moonshot-ai/app-client/stores';
import { reportRendererException, sessionExportTraceToJsonl, traceClientEvent, traceKeyEvent } from '@moonshot-ai/app-client/trace';
import { getKimiWebApi } from '../api';
import { i18n } from '../i18n';

export const rendererClientDeps = {
  api: getKimiWebApi,
  t: (key, params) => (params === undefined ? i18n.global.t(key) : i18n.global.t(key, params)),
  traceClientEvent,
  traceKeyEvent: (event, info) => traceKeyEvent(event as never, info),
  sessionExportTraceToJsonl,
} satisfies KimiClientDeps;

export function createRendererApp(root: Component): App {
  const app = createApp(root).use(i18n);
  app.config.errorHandler = (err, _instance, info) => reportRendererException(err, info);
  app.use(clientPinia);
  const kimiI18n: KimiI18nApi = {
    t: (key, params) => i18n.global.t(key, params as never),
  };
  app.provide(KimiI18nKey, kimiI18n);
  app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
  return app;
}
