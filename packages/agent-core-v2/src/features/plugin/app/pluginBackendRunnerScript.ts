import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const KIMI_PLUGIN_BACKEND_MODULE_ENV = 'KIMI_PLUGIN_BACKEND_MODULE';
export const KIMI_PLUGIN_BACKEND_ENTRY_ENV = 'KIMI_PLUGIN_BACKEND_ENTRY';
export const KIMI_PLUGIN_BACKEND_RUNNER_STANDALONE_ENV = 'KIMI_PLUGIN_BACKEND_RUNNER_STANDALONE';

export const PLUGIN_BACKEND_RUNNER_SCRIPT = `import { StringDecoder } from 'node:string_decoder';
import { pathToFileURL } from 'node:url';

const isRec = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isPub = (n) => typeof n === 'string' && n.length > 0 && n !== 'then' && n !== 'activate' && !n.startsWith('_');

function collect(mod) {
  const out = Object.create(null);
  const add = (src, skip) => { if (isRec(src)) for (const [k, v] of Object.entries(src)) if (k !== skip && isPub(k) && typeof v === 'function') out[k] = v; };
  add(mod, 'default');
  if (isRec(mod) && isRec(mod.default)) { if (isRec(mod.default.methods)) add(mod.default.methods, ''); add(mod.default, 'methods'); }
  return out;
}
function pickActivate(mod) {
  if (isRec(mod) && typeof mod.activate === 'function') return mod.activate;
  if (isRec(mod) && isRec(mod.default) && typeof mod.default.activate === 'function') return mod.default.activate.bind(mod.default);
  return undefined;
}
function readPersistence(rec) {
  if (!isRec(rec)) return undefined;
  if (typeof rec.persistence === 'string' && rec.persistence.trim()) return rec.persistence.trim();
  if (typeof rec.externalSessionId === 'string' && rec.externalSessionId.trim()) return rec.externalSessionId.trim();
  return undefined;
}

export async function runPluginBackendServer(entryPath, io) {
  const input = io?.stdin ?? process.stdin, output = io?.stdout ?? process.stdout;
  const writeRaw = output.write.bind(output);
  if (!io) process.stdout.write = process.stderr.write.bind(process.stderr);
  const mod = await import(pathToFileURL(entryPath).href);
  const handlers = collect(mod), activateFn = pickActivate(mod);
  const active = new Map(), pendingCtrl = new Map(), pendingHost = new Map();
  const settingsListeners = new Set(), registeredAgents = new Map(), registeredAcp = new Map(), openSessions = new Map();
  let ctrlSeq = 0, hostSeq = 0, activated = false, activateDisposable = null, currentSettings = {};
  const send = (p) => { try { writeRaw(\`\${JSON.stringify(p) ?? 'null'}\\n\`); } catch {} };
  const rejectBy = (map, pred, reason) => {
    for (const [k, e] of Array.from(map)) if (pred(e)) { map.delete(k); e.reject(new Error(reason)); }
  };
  const requestHost = (kind, payload, opts) => {
    const reqId = \`h_\${++hostSeq}\`;
    return new Promise((resolve, reject) => {
      pendingHost.set(reqId, { resolve, reject, handleId: opts?.handleId });
      send({ type: 'host.request', reqId, kind, payload, ...(opts?.handleId ? { handleId: opts.handleId } : {}) });
    });
  };
  const closeSessionHandle = async (handleId) => {
    const hs = openSessions.get(handleId);
    if (!hs || hs.closed) return;
    hs.closed = true;
    openSessions.delete(handleId);
    hs.activeSendCtrl?.abort(Object.assign(new Error('Session closed'), { name: 'AbortError' }));
    rejectBy(pendingHost, (e) => e.handleId === handleId, 'Session closed');
    if (typeof hs.controller?.close === 'function') { try { await hs.controller.close(); } catch {} }
  };
  const closeSessionsByProvider = async (providerId) => {
    const ids = [];
    for (const [hid, hs] of openSessions) if (hs.providerId === providerId) ids.push(hid);
    await Promise.allSettled(ids.map(closeSessionHandle));
  };
  const host = Object.freeze({
    async getSettings() {
      const fresh = await requestHost('getSettings', {});
      if (isRec(fresh)) currentSettings = { ...fresh };
      return { ...currentSettings };
    },
    onSettingsChange(listener) {
      if (typeof listener !== 'function') throw new TypeError('host.onSettingsChange requires a listener function');
      settingsListeners.add(listener);
      return { dispose() { settingsListeners.delete(listener); } };
    },
    async setDiagnostics(items) {
      if (!Array.isArray(items)) throw new TypeError('host.setDiagnostics requires an array');
      await requestHost('setDiagnostics', { items });
    },
    agents: Object.freeze({
      async register(spec) {
        if (!isRec(spec) || typeof spec.openSession !== 'function') throw new TypeError('host.agents.register requires openSession(session)');
        const rawId = typeof spec.id === 'string' ? spec.id.trim() : '', rawName = typeof spec.name === 'string' ? spec.name.trim() : '';
        if (!rawId || !rawName || !Array.isArray(spec.models)) throw new TypeError('host.agents.register requires id, name, and models');
        const res = await requestHost('agents.register', { id: rawId, name: rawName, models: spec.models });
        const providerId = isRec(res) && typeof res.providerId === 'string' && res.providerId ? res.providerId : rawId;
        registeredAcp.delete(providerId);
        if (registeredAgents.has(providerId)) await closeSessionsByProvider(providerId);
        const record = { spec, disposed: false };
        registeredAgents.set(providerId, record);
        return {
          dispose() {
            if (record.disposed) return;
            record.disposed = true;
            if (registeredAgents.get(providerId) === record) {
              registeredAgents.delete(providerId);
              void closeSessionsByProvider(providerId);
              void requestHost('agents.unregister', { id: providerId }).catch(() => {});
            }
          },
        };
      },
      async registerAcp(spec) {
        if (!isRec(spec)) throw new TypeError('host.agents.registerAcp requires a spec object');
        const rawId = typeof spec.id === 'string' ? spec.id.trim() : '', rawName = typeof spec.name === 'string' ? spec.name.trim() : '';
        const hasCmd = typeof spec.command === 'string' && spec.command.trim().length > 0, hasResolver = typeof spec.resolveLaunch === 'function';
        if (!rawId || !rawName || !Array.isArray(spec.models) || (!hasCmd && !hasResolver)) {
          throw new TypeError('host.agents.registerAcp requires id, name, models, and command or resolveLaunch(ctx)');
        }
        const staticLaunch = hasCmd
          ? { command: spec.command.trim(), ...(Array.isArray(spec.args) ? { args: spec.args.map(String) } : {}), ...(isRec(spec.env) ? { env: spec.env } : {}) }
          : undefined;
        const res = await requestHost('agents.registerAcp', {
          id: rawId, name: rawName, models: spec.models,
          ...(staticLaunch ? { staticLaunch } : {}),
          hasResolveLaunch: hasResolver,
          hasAuthFallback: typeof spec.resolveAuthFallbackLaunch === 'function',
          hasOnOutputLine: typeof spec.onOutputLine === 'function',
          hasOnTurnEnd: typeof spec.onTurnEnd === 'function',
        });
        const providerId = isRec(res) && typeof res.providerId === 'string' && res.providerId ? res.providerId : rawId;
        if (registeredAgents.has(providerId)) { registeredAgents.delete(providerId); await closeSessionsByProvider(providerId); }
        const record = { spec, disposed: false };
        registeredAcp.set(providerId, record);
        return {
          dispose() {
            if (record.disposed) return;
            record.disposed = true;
            if (registeredAcp.get(providerId) === record) {
              registeredAcp.delete(providerId);
              void requestHost('agents.unregister', { id: providerId }).catch(() => {});
            }
          },
        };
      },
      async unregister(id) {
        const cleanId = typeof id === 'string' ? id.trim() : '';
        if (!cleanId) throw new TypeError('host.agents.unregister requires a non-empty id');
        const prev = registeredAgents.get(cleanId);
        if (prev) { prev.disposed = true; registeredAgents.delete(cleanId); }
        const prevAcp = registeredAcp.get(cleanId);
        if (prevAcp) { prevAcp.disposed = true; registeredAcp.delete(cleanId); }
        await closeSessionsByProvider(cleanId);
        await requestHost('agents.unregister', { id: cleanId });
      },
    }),
  });
  const onMsg = async (m) => {
    if (!isRec(m)) return;
    if (m.type === 'cancel') {
      if (m.id != null) {
        const key = String(m.id);
        active.get(key)?.abort(Object.assign(new Error('Cancelled'), { name: 'AbortError' }));
        rejectBy(pendingCtrl, (e) => e.callKey === key, 'Backend call cancelled');
      }
      return;
    }
    if (m.type === 'control.response' || m.type === 'host.response') {
      const map = m.type === 'control.response' ? pendingCtrl : pendingHost;
      const entry = map.get(typeof m.reqId === 'string' ? m.reqId : '');
      if (!entry) return;
      map.delete(String(m.reqId));
      if (m.ok === true) entry.resolve(m.result);
      else entry.reject(new Error(typeof m.message === 'string' && m.message ? m.message : 'Host request failed'));
      return;
    }
    if (m.type === 'host.event') {
      if (m.event === 'settings.change' && isRec(m.settings)) {
        currentSettings = { ...m.settings };
        for (const fn of Array.from(settingsListeners)) { try { fn({ ...currentSettings }); } catch {} }
      }
      return;
    }
    if (!Object.hasOwn(m, 'id') || m.id == null) return;
    const id = m.id;
    if (m.type === 'ping') { send({ id, ok: true, methods: Object.keys(handlers) }); return; }
    if (m.type === 'init') {
      if (isRec(m.settings)) currentSettings = { ...m.settings };
      try {
        if (!activated && typeof activateFn === 'function') { activated = true; activateDisposable = await activateFn(host); }
        send({ id, ok: true, result: { activated: Boolean(activateFn), methods: Object.keys(handlers) } });
      } catch (e) {
        send({ id, ok: false, code: 'ACTIVATE_ERROR', message: e instanceof Error ? e.message : String(e) });
      }
      return;
    }
    if (m.type === 'shutdown') {
      await Promise.allSettled(Array.from(openSessions.keys()).map(closeSessionHandle));
      try {
        if (typeof activateDisposable === 'function') await activateDisposable();
        else if (isRec(activateDisposable) && typeof activateDisposable.dispose === 'function') await activateDisposable.dispose();
      } catch {}
      activateDisposable = null;
      send({ id, ok: true, result: null });
      return;
    }
    if (m.type === 'acp.callback') {
      const providerId = typeof m.providerId === 'string' ? m.providerId : '', handleId = typeof m.handleId === 'string' ? m.handleId : '';
      const reg = registeredAcp.get(providerId);
      if (!reg || reg.disposed) { send({ id, ok: false, message: \`ACP agent "\${providerId}" is not registered\` }); return; }
      try {
        let out = null;
        if (m.kind === 'resolveLaunch') out = await reg.spec.resolveLaunch?.(m.payload);
        else if (m.kind === 'resolveAuthFallbackLaunch') out = (await reg.spec.resolveAuthFallbackLaunch?.(m.payload)) ?? null;
        else if (m.kind === 'onTurnEnd') out = (await reg.spec.onTurnEnd?.(m.payload)) ?? null;
        else if (m.kind === 'onOutputLine' && isRec(m.payload)) {
          await reg.spec.onOutputLine?.({
            stream: m.payload.stream,
            line: m.payload.line,
            emit(ev) { if (handleId && isRec(ev) && typeof ev.type === 'string') send({ type: 'agent.session.event', handleId, event: ev }); },
          });
        }
        send({ id, ok: true, result: out });
      } catch (e) {
        send({ id, ok: false, message: e instanceof Error ? e.message : String(e) });
      }
      return;
    }
    if (m.type === 'agent.session.open') {
      const handleId = typeof m.handleId === 'string' ? m.handleId : '', providerId = typeof m.providerId === 'string' ? m.providerId : '';
      const reg = registeredAgents.get(providerId);
      if (!handleId || !reg || reg.disposed) {
        send({ id, ok: false, code: 'AGENT_NOT_REGISTERED', message: \`Agent provider "\${providerId}" is not registered\` });
        return;
      }
      const hs = { handleId, providerId, persistence: readPersistence(m), controller: null, activeSendCtrl: null, closed: false };
      const session = {
        sessionId: typeof m.sessionId === 'string' ? m.sessionId : '',
        agentId: typeof m.agentId === 'string' && m.agentId ? m.agentId : 'main',
        get persistence() { return hs.persistence; },
        get externalSessionId() { return hs.persistence; },
        emit(ev) { if (!hs.closed && isRec(ev) && typeof ev.type === 'string') send({ type: 'agent.session.event', handleId, event: ev }); },
        requestApproval(req) {
          if (hs.closed || hs.activeSendCtrl?.signal.aborted) return Promise.resolve({ approved: false, reason: 'Session cancelled' });
          return requestHost('session.approval', isRec(req) ? req : { description: String(req || 'Approval requested') }, { handleId });
        },
        requestQuestion(req) {
          if (hs.closed || hs.activeSendCtrl?.signal.aborted) return Promise.resolve({ answers: {}, dismissed: true });
          return requestHost('session.question', isRec(req) ? req : { questions: [] }, { handleId });
        },
      };
      try {
        const controller = await reg.spec.openSession(session);
        if (!isRec(controller) || typeof controller.send !== 'function') throw new Error(\`openSession for "\${providerId}" must return send(turn)\`);
        hs.controller = controller;
        openSessions.set(handleId, hs);
        send({ id, ok: true, result: { hasSteer: typeof controller.steer === 'function', hasCompact: typeof controller.compact === 'function', hasCancel: typeof controller.cancel === 'function' } });
      } catch (e) {
        send({ id, ok: false, code: 'OPEN_SESSION_ERROR', message: e instanceof Error ? e.message : String(e) });
      }
      return;
    }
    if (m.type === 'agent.session.send' || m.type === 'agent.session.compact') {
      const handleId = typeof m.handleId === 'string' ? m.handleId : '', hs = openSessions.get(handleId);
      const isCompact = m.type === 'agent.session.compact';
      if (!hs || hs.closed || !hs.controller) {
        send(isCompact ? { id, ok: true, result: { unsupported: true } } : { id, ok: false, code: 'SESSION_CLOSED', message: 'External agent session is closed' });
        return;
      }
      if (isCompact && typeof hs.controller.compact !== 'function') { send({ id, ok: true, result: { unsupported: true } }); return; }
      const runCtrl = new AbortController(), key = String(id);
      hs.activeSendCtrl = runCtrl;
      active.set(key, runCtrl);
      try {
        if (!isCompact && isRec(m.turn) && m.turn.resetSession === true) hs.persistence = undefined;
        const res = isCompact
          ? await hs.controller.compact(typeof m.instruction === 'string' ? m.instruction : undefined)
          : await hs.controller.send(isRec(m.turn) ? { ...m.turn, signal: runCtrl.signal } : { signal: runCtrl.signal });
        if (isRec(res)) {
          if (res.sessionMissing === true) hs.persistence = undefined;
          else { const nextP = readPersistence(res); if (nextP) hs.persistence = nextP; }
        }
        send({ id, ok: true, result: res === undefined ? {} : res });
      } catch (e) {
        send({ id, ok: false, code: isCompact ? 'COMPACT_ERROR' : 'SEND_ERROR', message: e instanceof Error ? e.message : String(e) });
      } finally {
        if (hs.activeSendCtrl === runCtrl) hs.activeSendCtrl = null;
        active.delete(key);
        rejectBy(pendingHost, (e) => e.handleId === handleId, 'Turn settled');
      }
      return;
    }
    if (m.type === 'agent.session.steer') {
      const hs = openSessions.get(typeof m.handleId === 'string' ? m.handleId : '');
      if (!hs || hs.closed || typeof hs.controller?.steer !== 'function') { send({ id, ok: true, result: { handled: false } }); return; }
      try {
        const res = await hs.controller.steer(isRec(m.input) ? m.input : { prompt: [] });
        send({ id, ok: true, result: isRec(res) ? res : { handled: true } });
      } catch (e) {
        send({ id, ok: false, code: 'STEER_ERROR', message: e instanceof Error ? e.message : String(e) });
      }
      return;
    }
    if (m.type === 'agent.session.cancel') {
      const handleId = typeof m.handleId === 'string' ? m.handleId : '', hs = openSessions.get(handleId);
      if (hs && !hs.closed) {
        hs.activeSendCtrl?.abort(Object.assign(new Error('Turn cancelled'), { name: 'AbortError' }));
        rejectBy(pendingHost, (e) => e.handleId === handleId, 'Turn cancelled');
        if (typeof hs.controller?.cancel === 'function') { try { await hs.controller.cancel(); } catch {} }
      }
      send({ id, ok: true, result: null });
      return;
    }
    if (m.type === 'agent.session.close') {
      await closeSessionHandle(typeof m.handleId === 'string' ? m.handleId : '');
      send({ id, ok: true, result: null });
      return;
    }
    const name = typeof m.method === 'string' ? m.method.trim() : '';
    const fn = isPub(name) && Object.hasOwn(handlers, name) ? handlers[name] : undefined;
    if (!fn) { send({ id, ok: false, code: 'METHOD_NOT_FOUND', message: \`Backend method "\${name}" was not found\` }); return; }
    const args = m.hasArgs === true ? m.args : (Object.hasOwn(m, 'args') ? m.args : {});
    const ctx = isRec(m.ctx) ? { ...m.ctx } : {}, ctrl = new AbortController(), key = String(id);
    active.set(key, ctrl);
    const reqCtrl = (kind, payload) => {
      if (ctrl.signal.aborted) return Promise.reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      const reqId = \`c_\${++ctrlSeq}\`;
      return new Promise((resolve, reject) => { pendingCtrl.set(reqId, { callKey: key, resolve, reject }); send({ id, reqId, type: 'control.request', kind, payload }); });
    };
    const control = {
      signal: ctrl.signal,
      emit(ev) { if (!ctrl.signal.aborted && isRec(ev) && typeof ev.type === 'string') send({ id, type: 'event', event: ev }); },
      requestApproval(req) { return reqCtrl('approval', isRec(req) ? req : { description: String(req || 'Approval requested') }); },
      requestQuestion(req) { return reqCtrl('question', isRec(req) ? req : { questions: [] }); },
    };
    try { const r = await fn(args, ctx, control); send({ id, ok: true, result: r === undefined ? null : r }); }
    catch (e) { send({ id, ok: false, code: 'EXECUTION_ERROR', message: e instanceof Error ? e.message : String(e) }); }
    finally { active.delete(key); rejectBy(pendingCtrl, (e) => e.callKey === key, 'Backend call settled'); }
  };
  await new Promise((resolve) => {
    const dec = new StringDecoder('utf8');
    let buf = '', inflight = 0, ended = false;
    const done = () => {
      if (ended && inflight === 0) {
        input.off('data', onData); input.off('end', onEnd);
        rejectBy(pendingCtrl, () => true, 'Stdin closed');
        rejectBy(pendingHost, () => true, 'Stdin closed');
        resolve(undefined);
      }
    };
    const onLine = (raw) => {
      const line = raw.endsWith('\\r') ? raw.slice(0, -1) : raw;
      if (!line) return;
      let parsed;
      try { parsed = JSON.parse(line); } catch { send({ id: null, ok: false, code: 'PARSE_ERROR', message: 'Invalid JSON' }); return; }
      inflight += 1; void onMsg(parsed).finally(() => { inflight -= 1; done(); });
    };
    const drain = () => { for (;;) { const i = buf.indexOf('\\n'); if (i === -1) break; const l = buf.slice(0, i); buf = buf.slice(i + 1); onLine(l); } };
    const onData = (c) => { buf += typeof c === 'string' ? c : dec.write(c); drain(); };
    const onEnd = () => { buf += dec.end(); drain(); if (buf) { const t = buf; buf = ''; onLine(t); } ended = true; done(); };
    input.on('data', onData); input.on('end', onEnd); input.on?.('error', onEnd); input.resume?.();
  });
}
if (process.env['KIMI_PLUGIN_BACKEND_RUNNER_STANDALONE'] === '1') {
  const entry = process.env['KIMI_PLUGIN_BACKEND_ENTRY'] || process.argv[2];
  if (!entry) { process.stderr.write('Missing plugin backend entry\\n'); process.exit(1); }
  runPluginBackendServer(entry).then(() => process.exit(0), (e) => { process.stderr.write(\`\${e instanceof Error ? e.stack || e.message : String(e)}\\n\`); process.exit(1); });
}
`;

export const resolvePluginBackendRunnerScriptPath = (kimiHomeDir: string): string =>
  path.join(kimiHomeDir, 'plugin-data', '_runtime', 'plugin-backend-runner.mjs');

export function ensurePluginBackendRunnerScriptSync(kimiHomeDir: string): string {
  const runnerPath = resolvePluginBackendRunnerScriptPath(kimiHomeDir);
  try {
    if (existsSync(runnerPath) && readFileSync(runnerPath, 'utf8') === PLUGIN_BACKEND_RUNNER_SCRIPT) {
      return runnerPath;
    }
    const dir = path.dirname(runnerPath);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') chmodSync(dir, 0o700);
    writeFileSync(runnerPath, PLUGIN_BACKEND_RUNNER_SCRIPT, { encoding: 'utf8', mode: 0o600 });
  } catch {}
  return runnerPath;
}
