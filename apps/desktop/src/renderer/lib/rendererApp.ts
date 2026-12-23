import { createApp, type App, type Component } from 'vue';
import { IconResolverKey } from '../ui';
import { getIcon, type IconName } from '../ui/icons/icons';
import { KimiI18nKey, type KimiI18nApi } from '../i18n';
import { initClientApi, startKimiClient, type KimiClientDeps } from '../client/client';
import { clientPinia } from '../client/stores';
import { reportRendererException } from '../client/lib/trace';
import { getKimiWebApi } from '../api';
import { i18n } from '../locale';

export const rendererClientDeps = {
  t: (key, params) => (params === undefined ? i18n.global.t(key) : i18n.global.t(key, params)),
  locale: () => i18n.global.locale.value,
} satisfies KimiClientDeps;

export function createRendererApp(root: Component): App {
  initClientApi(getKimiWebApi());
  startKimiClient();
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
