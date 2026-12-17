export function renderPluginHostHtml(bridgeSrc = './bridge.js'): string {
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <style>
      html, body, #kimi-plugin-root {
        width: 100%;
        height: 100%;
        margin: 0;
        padding: 0;
        box-sizing: border-box;
      }
    </style>
  </head>
  <body>
    <div id="kimi-plugin-root"></div>
    <script type="module" src="${bridgeSrc}"></script>
  </body>
</html>
`;
}

export const PLUGIN_HOST_HTML = renderPluginHostHtml('./bridge.js');

export const PLUGIN_BRIDGE_JS = `let nextSeq = 1;
function nextId(prefix) {
  const n = nextSeq++;
  return prefix + '_' + Date.now().toString(36) + '_' + n.toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

export function createKimiBridge(port, initialEnv = {}, rootContainer = null) {
  const pendingRpc = new Map();
  const eventListeners = new Map();
  const pages = new Map();
  const panels = new Map();
  const sessionCardActions = new Map();
  const kapSources = new Map();
  const tools = new Map();
  const hooks = new Map();
  const commands = new Map();
  const mentionSources = new Map();
  const activeMountCleanups = new Map();

  let currentEnv = {
    pluginId: typeof initialEnv.pluginId === 'string' ? initialEnv.pluginId : '',
    version: typeof initialEnv.version === 'string' ? initialEnv.version : '0.0.0',
    theme: initialEnv.theme === 'dark' ? 'dark' : 'light',
    locale: typeof initialEnv.locale === 'string' ? initialEnv.locale : 'en',
  };

  let sessionEventsSubscribed = false;

  function addChannelListener(channel, cb) {
    let set = eventListeners.get(channel);
    if (!set) {
      set = new Set();
      eventListeners.set(channel, set);
    }
    set.add(cb);
    return () => {
      set.delete(cb);
    };
  }

  function emitChannel(channel, payload) {
    const set = eventListeners.get(channel);
    if (!set) return;
    for (const cb of Array.from(set)) {
      try {
        cb(payload);
      } catch {}
    }
  }

  function rpc(method, params = {}) {
    const id = nextId('rpc');
    return new Promise((resolve, reject) => {
      pendingRpc.set(id, { resolve, reject });
      port.postMessage({ type: 'rpc.request', id, method, params });
    });
  }

  async function mountRegisteredView(viewKind, viewId, targetContainer) {
    const key = viewKind + ':' + viewId;
    const prevCleanup = activeMountCleanups.get(key);
    if (typeof prevCleanup === 'function') {
      try {
        prevCleanup();
      } catch {}
      activeMountCleanups.delete(key);
    }
    const store = viewKind === 'panel' ? panels : pages;
    const def = store.get(viewId);
    const container = targetContainer ?? rootContainer ?? (typeof document !== 'undefined' ? document.getElementById('kimi-plugin-root') : null);
    if (!def || !container) return false;
    if (typeof def.html === 'string' && typeof def.mount !== 'function' && typeof def.render !== 'function') {
      container.innerHTML = def.html;
      activeMountCleanups.set(key, () => {
        container.replaceChildren();
      });
      return true;
    }
    const fn = typeof def.mount === 'function' ? def.mount : def.render;
    if (typeof fn === 'function') {
      const cleanup = await fn(container);
      if (typeof cleanup === 'function') {
        activeMountCleanups.set(key, cleanup);
      }
      return true;
    }
    return false;
  }

  function unmountRegisteredView(viewKind, viewId) {
    const key = viewKind + ':' + viewId;
    const cleanup = activeMountCleanups.get(key);
    activeMountCleanups.delete(key);
    if (typeof cleanup === 'function') {
      try {
        cleanup();
      } catch {}
    }
    const container = rootContainer ?? (typeof document !== 'undefined' ? document.getElementById('kimi-plugin-root') : null);
    if (container) {
      container.replaceChildren();
    }
    return true;
  }

  async function dispatchCallback(msg) {
    const { kind, targetId, args, context } = msg;
    switch (kind) {
      case 'tool.execute': {
        const tool = tools.get(targetId);
        if (!tool || typeof tool.execute !== 'function') {
          throw new Error('Tool not registered: ' + targetId);
        }
        return await tool.execute(args ?? {}, context ?? {});
      }
      case 'tool.present': {
        const tool = tools.get(targetId);
        if (!tool || typeof tool.present !== 'function') {
          return null;
        }
        return tool.present(args ?? {});
      }
      case 'hook.invoke': {
        const hook = hooks.get(targetId);
        if (!hook || typeof hook.fn !== 'function') {
          return null;
        }
        return await hook.fn(args ?? {});
      }
      case 'command.run': {
        const cmd = commands.get(targetId);
        if (!cmd || typeof cmd.run !== 'function') {
          throw new Error('Command not registered: ' + targetId);
        }
        await cmd.run(typeof args?.argsText === 'string' ? args.argsText : '');
        return null;
      }
      case 'mention.search': {
        const src = mentionSources.get(targetId);
        if (!src || typeof src.search !== 'function') {
          return [];
        }
        return await src.search(typeof args?.query === 'string' ? args.query : '');
      }
      case 'mention.resolveContext': {
        const src = mentionSources.get(targetId);
        if (!src || typeof src.resolveContext !== 'function') {
          return '';
        }
        return await src.resolveContext(typeof args?.id === 'string' ? args.id : '');
      }
      case 'sessionCard.action': {
        const handler = sessionCardActions.get(targetId);
        if (typeof handler === 'function') {
          await handler();
        }
        return null;
      }
      case 'kapSource.getToken': {
        const src = kapSources.get(targetId);
        if (!src || typeof src.getToken !== 'function') {
          return src?.token ?? '';
        }
        return await src.getToken();
      }
      case 'ui.mount': {
        const viewKind = args?.viewKind === 'panel' ? 'panel' : 'page';
        return await mountRegisteredView(viewKind, targetId);
      }
      case 'ui.unmount': {
        const viewKind = args?.viewKind === 'panel' ? 'panel' : 'page';
        return unmountRegisteredView(viewKind, targetId);
      }
      default:
        throw new Error('Unsupported callback kind: ' + String(kind));
    }
  }

  port.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'rpc.response') {
      const pending = pendingRpc.get(msg.id);
      if (!pending) return;
      pendingRpc.delete(msg.id);
      if (msg.ok) {
        pending.resolve(msg.result);
      } else {
        const err = new Error(msg.error?.message ?? 'Bridge RPC failed');
        if (msg.error?.code !== undefined) err.code = msg.error.code;
        pending.reject(err);
      }
      return;
    }

    if (msg.type === 'event') {
      if (msg.channel === 'env.change' && msg.payload && typeof msg.payload === 'object') {
        currentEnv = {
          pluginId: typeof msg.payload.pluginId === 'string' ? msg.payload.pluginId : currentEnv.pluginId,
          version: typeof msg.payload.version === 'string' ? msg.payload.version : currentEnv.version,
          theme: msg.payload.theme === 'dark' ? 'dark' : msg.payload.theme === 'light' ? 'light' : currentEnv.theme,
          locale: typeof msg.payload.locale === 'string' ? msg.payload.locale : currentEnv.locale,
        };
        emitChannel('env.change', { ...currentEnv });
        return;
      }
      emitChannel(msg.channel, msg.payload);
      return;
    }

    if (msg.type === 'callback.invoke') {
      const callId = msg.id;
      Promise.resolve()
        .then(() => dispatchCallback(msg))
        .then(
          (result) => {
            port.postMessage({ type: 'callback.result', id: callId, ok: true, result });
          },
          (error) => {
            port.postMessage({
              type: 'callback.result',
              id: callId,
              ok: false,
              error: { message: error instanceof Error ? error.message : String(error) },
            });
          },
        );
    }
  });

  if (typeof port.start === 'function') {
    port.start();
  }

  const kimi = {
    env: {
      get pluginId() {
        return currentEnv.pluginId;
      },
      get version() {
        return currentEnv.version;
      },
      get theme() {
        return currentEnv.theme;
      },
      get locale() {
        return currentEnv.locale;
      },
      onChange(cb) {
        return addChannelListener('env.change', cb);
      },
    },
    storage: {
      get(key) {
        return rpc('storage.get', { key });
      },
      set(key, value) {
        return rpc('storage.set', { key, value }).then(() => undefined);
      },
      delete(key) {
        return rpc('storage.delete', { key }).then(() => undefined);
      },
      listKeys() {
        return rpc('storage.listKeys', {});
      },
    },
    settings: {
      get() {
        return rpc('settings.get', {});
      },
      set(key, value) {
        return rpc('settings.set', { key, value }).then(() => undefined);
      },
      onChange(cb) {
        return addChannelListener('settings.change', cb);
      },
    },
    runtime: {
      onDeepLink(cb) {
        return addChannelListener('runtime.deepLink', cb);
      },
      openExternal(url) {
        return rpc('runtime.openExternal', { url }).then(() => undefined);
      },
    },
    mcp: {
      callTool(serverName, toolName, args = {}) {
        return rpc('mcp.callTool', { serverName, toolName, args });
      },
    },
    ui: {
      registerPage(def) {
        pages.set(def.id, def);
        void rpc('ui.registerPage', {
          id: def.id,
          title: def.title,
          icon: def.icon,
          url: def.url,
          html: def.html,
          hasMount: typeof (def.mount ?? def.render) === 'function',
        }).catch(() => {});
        return {
          dispose() {
            pages.delete(def.id);
            unmountRegisteredView('page', def.id);
            void rpc('ui.unregisterPage', { id: def.id }).catch(() => {});
          },
        };
      },
      registerPanel(def) {
        panels.set(def.id, def);
        void rpc('ui.registerPanel', {
          id: def.id,
          title: def.title,
          icon: def.icon,
          expandable: def.expandable,
          url: def.url,
          html: def.html,
          hasMount: typeof (def.mount ?? def.render) === 'function',
        }).catch(() => {});
        return {
          dispose() {
            panels.delete(def.id);
            unmountRegisteredView('panel', def.id);
            void rpc('ui.unregisterPanel', { id: def.id }).catch(() => {});
          },
        };
      },
      registerSessionCard(def) {
        const cardPrefix = def.id + ':';
        void rpc('ui.registerSessionCard', {
          id: def.id,
          title: def.title,
          order: def.order,
        }).catch(() => {});
        return {
          update(data) {
            for (const key of Array.from(sessionCardActions.keys())) {
              if (key.startsWith(cardPrefix)) sessionCardActions.delete(key);
            }
            let serialized = null;
            if (data !== null && data !== undefined && typeof data === 'object') {
              const actions = Array.isArray(data.actions)
                ? data.actions.map((action, index) => {
                    const actionId = typeof action.id === 'string' && action.id.length > 0
                      ? action.id
                      : 'action_' + index;
                    const targetKey = cardPrefix + actionId;
                    if (typeof action.onClick === 'function') {
                      sessionCardActions.set(targetKey, action.onClick);
                    }
                    return { id: actionId, label: action.label, targetId: targetKey };
                  })
                : undefined;
              serialized = {
                badge: data.badge,
                tone: data.tone,
                progress: data.progress,
                rows: data.rows,
                summary: data.summary,
                actions,
              };
            }
            void rpc('ui.updateSessionCard', { id: def.id, data: serialized }).catch(() => {});
          },
          dispose() {
            for (const key of Array.from(sessionCardActions.keys())) {
              if (key.startsWith(cardPrefix)) sessionCardActions.delete(key);
            }
            void rpc('ui.unregisterSessionCard', { id: def.id }).catch(() => {});
          },
        };
      },
      openPage(id) {
        return rpc('ui.openPage', { id }).then(() => undefined);
      },
      openPanel(id) {
        return rpc('ui.openPanel', { id }).then(() => undefined);
      },
    },
    session: {
      getCurrent() {
        return rpc('session.getCurrent', {});
      },
      get(sessionId) {
        return rpc('session.get', { sessionId });
      },
      listTurns(opts = {}) {
        return rpc('session.listTurns', opts);
      },
      onEvent(cb) {
        const unsub = addChannelListener('session.event', cb);
        if (!sessionEventsSubscribed) {
          sessionEventsSubscribed = true;
          void rpc('session.subscribeEvents', {}).catch(() => {});
        }
        return () => {
          unsub();
          const set = eventListeners.get('session.event');
          if (sessionEventsSubscribed && (!set || set.size === 0)) {
            sessionEventsSubscribed = false;
            void rpc('session.unsubscribeEvents', {}).catch(() => {});
          }
        };
      },
      sendPrompt(input) {
        return rpc('session.sendPrompt', input);
      },
      fillDraft(input) {
        return rpc('session.fillDraft', input).then(() => undefined);
      },
      steer(input) {
        return rpc('session.steer', input).then(() => undefined);
      },
      cancel(opts = {}) {
        return rpc('session.cancel', opts).then(() => undefined);
      },
    },
    sessions: {
      registerKapSource(def) {
        kapSources.set(def.id, def);
        void rpc('sessions.registerKapSource', {
          id: def.id,
          name: def.name,
          baseUrl: def.baseUrl,
          token: def.token,
          hasGetToken: typeof def.getToken === 'function',
        }).catch(() => {});
        return {
          dispose() {
            kapSources.delete(def.id);
            void rpc('sessions.unregisterKapSource', { id: def.id }).catch(() => {});
          },
        };
      },
    },
    workspace: {
      getCurrent() {
        return rpc('workspace.getCurrent', {});
      },
      listWorkspaces() {
        return rpc('workspace.listWorkspaces', {});
      },
      listSessions(opts = {}) {
        return rpc('workspace.listSessions', opts);
      },
      readFile(input) {
        return rpc('workspace.readFile', input);
      },
      createSession(input = {}) {
        return rpc('workspace.createSession', input);
      },
      activateSession(sessionId) {
        return rpc('workspace.activateSession', { sessionId }).then(() => undefined);
      },
      removeWorktree(input) {
        return rpc('workspace.removeWorktree', input);
      },
    },
    tools: {
      register(def) {
        tools.set(def.name, def);
        void rpc('tools.register', {
          name: def.name,
          overwrite: def.overwrite === true,
          description: def.description,
          parameters: def.parameters ?? { type: 'object', properties: {} },
          hasPresent: typeof def.present === 'function',
        }).catch(() => {});
        return {
          dispose() {
            if (tools.get(def.name) === def) {
              tools.delete(def.name);
              void rpc('tools.unregister', { name: def.name }).catch(() => {});
            }
          },
        };
      },
    },
    hooks: {
      on(event, matcherOrFn, maybeFn) {
        const fn = typeof matcherOrFn === 'function' ? matcherOrFn : maybeFn;
        const matcher =
          typeof matcherOrFn === 'object' && matcherOrFn !== null && typeof matcherOrFn.matcher === 'string'
            ? matcherOrFn.matcher
            : undefined;
        if (typeof fn !== 'function') {
          throw new TypeError('kimi.hooks.on requires a callback function');
        }
        const hookId = nextId('hook');
        hooks.set(hookId, { event, matcher, fn });
        void rpc('hooks.register', { hookId, event, matcher }).catch(() => {});
        return () => {
          if (hooks.delete(hookId)) {
            void rpc('hooks.unregister', { hookId }).catch(() => {});
          }
        };
      },
    },
    commands: {
      register(def) {
        commands.set(def.name, def);
        void rpc('commands.register', {
          name: def.name,
          description: def.description,
        }).catch(() => {});
        return {
          dispose() {
            if (commands.get(def.name) === def) {
              commands.delete(def.name);
              void rpc('commands.unregister', { name: def.name }).catch(() => {});
            }
          },
        };
      },
    },
    composer: {
      registerMentionSource(def) {
        mentionSources.set(def.id, def);
        void rpc('composer.registerMentionSource', {
          id: def.id,
          title: def.title,
        }).catch(() => {});
        return {
          dispose() {
            if (mentionSources.get(def.id) === def) {
              mentionSources.delete(def.id);
              void rpc('composer.unregisterMentionSource', { id: def.id }).catch(() => {});
            }
          },
        };
      },
    },
  };

  return Object.freeze(kimi);
}

export function connectKimiHost(options = {}) {
  const targetWindow = options.targetWindow ?? (typeof window !== 'undefined' ? window.parent : null);
  const targetOrigin = typeof options.targetOrigin === 'string' ? options.targetOrigin : '*';
  const timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0 ? options.timeoutMs : 5000;
  if (!targetWindow || typeof MessageChannel === 'undefined') {
    return Promise.reject(new Error('connectKimiHost requires a browser window and MessageChannel'));
  }
  const channel = new MessageChannel();
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      channel.port1.close();
      reject(new Error('Timed out waiting for Kimi host handshake'));
    }, timeoutMs);

    const onFirstMessage = (event) => {
      const msg = event.data;
      if (!msg || msg.type !== 'kimi.host.connected') return;
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      channel.port1.removeEventListener('message', onFirstMessage);
      resolve(createKimiBridge(channel.port1, msg.env ?? {}));
    };

    channel.port1.addEventListener('message', onFirstMessage);
    channel.port1.start();
    targetWindow.postMessage(
      { type: 'kimi.host.connect', protocolVersion: 1 },
      targetOrigin,
      [channel.port2],
    );
  });
}

function resolvePluginEntryUrl(init) {
  if (typeof init.entryUrl === 'string' && init.entryUrl.length > 0) {
    return init.entryUrl;
  }
  const pluginId = typeof init.pluginId === 'string' ? init.pluginId : '';
  const rawMain = typeof init.main === 'string' ? init.main.replace(/^\\.\\//, '') : 'dist/index.js';
  if (typeof window !== 'undefined' && window.location.pathname.includes('/_runtime/')) {
    return new URL('../' + encodeURIComponent(pluginId) + '/' + rawMain, window.location.href).href;
  }
  return new URL('./' + rawMain, typeof window !== 'undefined' ? window.location.href : 'http://localhost/').href;
}

function setupHostBootstrap() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const root = document.getElementById('kimi-plugin-root');
  if (!root) return;

  let initialized = false;
  const params = new URLSearchParams(window.location.search);
  const queryPluginId = params.get('pluginId') ?? params.get('plugin_id') ?? undefined;

  window.addEventListener('message', async (event) => {
    if (initialized) return;
    const data = event.data;
    if (!data || data.type !== 'kimi.plugin.init') return;
    const port = event.ports && event.ports[0];
    if (!port) return;
    initialized = true;

    const kimi = createKimiBridge(port, data, root);
    try {
      const entryUrl = resolvePluginEntryUrl(data);
      const mod = await import(entryUrl);
      const activate = typeof mod.activate === 'function' ? mod.activate : mod.default;
      if (typeof activate === 'function') {
        await activate(kimi);
      }
      port.postMessage({ type: 'kimi.plugin.activated', pluginId: kimi.env.pluginId });
    } catch (error) {
      port.postMessage({
        type: 'kimi.plugin.error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });

  if (window.parent && window.parent !== window) {
    window.parent.postMessage({ type: 'kimi.plugin.ready', pluginId: queryPluginId }, '*');
  }
}

setupHostBootstrap();
`;
