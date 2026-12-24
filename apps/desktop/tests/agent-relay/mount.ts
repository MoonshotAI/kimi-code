import '../../src/renderer/uiPreferencesBoot';
import { createApp } from 'vue';
import { createKimiI18n, KimiI18nKey } from '../../src/renderer/i18n';
import { initClientApi, setKimiClientDeps, startKimiClient } from '../../src/renderer/client/client';
import { createFakeKimiWebApi } from '../../src/renderer/client/testing/fakeKimiWebApi';
import { clientPinia } from '../../src/renderer/client/stores';
import { sessionsStore } from '../../src/renderer/client/stores/sessions';
import { IconResolverKey } from '../../src/renderer/ui';
import { getIcon, type IconName } from '../../src/renderer/ui/icons/icons';
import '../../src/renderer/style.css';
import Example from './Example.vue';
import { sid, stopSubagent } from './scenario';
import { setEventConn } from '../../src/renderer/client/stores/connection';
setEventConn({
  subscribeConversation: () => {}, unsubscribeConversation: () => {}, setDebugContext: () => {},
  watchTaskOutput: () => {}, unwatchTaskOutput: () => {},
  stopTask: async (_sid, _agentId, taskId) => { stopSubagent(taskId); return { code: 0 }; },
  backgroundTask: async () => ({ code: 0 }),
  health: () => ({ connected: true, open: true, stale: false }),
  reconnect: () => {}, close: () => {},
} as never);
import { saveSessionInfoPanelEnabled } from '../../src/renderer/core/lib';
saveSessionInfoPanelEnabled(false);

const i18n = createKimiI18n({ locale: 'zh' });
initClientApi(createFakeKimiWebApi());
setKimiClientDeps({ t: (key, params) => i18n.global.t(key, params as never), locale: () => i18n.global.locale.value });
startKimiClient();
const store = sessionsStore();
store.sessions = [{ id: sid, title: '排查登录失败', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), cwd: '/example', status: 'running', usage: {contextTokens:1280,contextLimit:262144} } as (typeof store.sessions)[number]];
store.setActiveSessionId(sid);
const app = createApp(Example).use(i18n).use(clientPinia);
app.provide(KimiI18nKey, { t: (key, params) => i18n.global.t(key, params as never) });
app.provide(IconResolverKey, name => getIcon(name as IconName)?.component);
app.mount('#app');
