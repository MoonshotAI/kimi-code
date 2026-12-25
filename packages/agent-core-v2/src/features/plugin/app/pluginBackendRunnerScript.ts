import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const KIMI_PLUGIN_BACKEND_MODULE_ENV = 'KIMI_PLUGIN_BACKEND_MODULE';
export const KIMI_PLUGIN_BACKEND_ENTRY_ENV = 'KIMI_PLUGIN_BACKEND_ENTRY';
export const KIMI_PLUGIN_BACKEND_RUNNER_STANDALONE_ENV = 'KIMI_PLUGIN_BACKEND_RUNNER_STANDALONE';

export const PLUGIN_BACKEND_RUNNER_SCRIPT = `import { StringDecoder } from 'node:string_decoder';
import { pathToFileURL } from 'node:url';
const isRec = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isPub = (n) => typeof n === 'string' && n.length > 0 && n !== 'then' && !n.startsWith('_');
function collect(mod) {
  const out = Object.create(null);
  const add = (src, skip) => { if (isRec(src)) for (const [k, v] of Object.entries(src)) if (k !== skip && isPub(k) && typeof v === 'function') out[k] = v; };
  add(mod, 'default');
  if (isRec(mod) && isRec(mod.default)) { if (isRec(mod.default.methods)) add(mod.default.methods, ''); add(mod.default, 'methods'); }
  return out;
}
export async function runPluginBackendServer(entryPath, io) {
  const input = io?.stdin ?? process.stdin, output = io?.stdout ?? process.stdout;
  const writeRaw = output.write.bind(output);
  if (!io) process.stdout.write = process.stderr.write.bind(process.stderr);
  const handlers = collect(await import(pathToFileURL(entryPath).href));
  const active = new Map(), pendingCtrl = new Map();
  let ctrlSeq = 0;
  const send = (p) => { try { writeRaw(\`\${JSON.stringify(p) ?? 'null'}\\n\`); } catch {} };
  const rejectCtrlForCall = (callKey, reason) => {
    for (const [reqId, entry] of Array.from(pendingCtrl)) {
      if (entry.callKey === callKey) { pendingCtrl.delete(reqId); entry.reject(new Error(reason)); }
    }
  };
  const onMsg = async (m) => {
    if (!isRec(m)) return;
    if (m.type === 'cancel') {
      if (m.id != null) { const key = String(m.id); active.get(key)?.abort(); rejectCtrlForCall(key, 'Backend call cancelled'); }
      return;
    }
    if (m.type === 'control.response') {
      const entry = pendingCtrl.get(typeof m.reqId === 'string' ? m.reqId : '');
      if (!entry) return;
      pendingCtrl.delete(String(m.reqId));
      if (m.ok === true) entry.resolve(m.result);
      else entry.reject(new Error(typeof m.message === 'string' && m.message ? m.message : 'Host control request failed'));
      return;
    }
    if (!Object.hasOwn(m, 'id') || m.id == null) return;
    const id = m.id;
    if (m.type === 'ping') { send({ id, ok: true, methods: Object.keys(handlers) }); return; }
    const name = typeof m.method === 'string' ? m.method.trim() : '';
    const fn = isPub(name) && Object.hasOwn(handlers, name) ? handlers[name] : undefined;
    if (!fn) { send({ id, ok: false, code: 'METHOD_NOT_FOUND', message: \`Backend method "\${name}" was not found\` }); return; }
    const args = m.hasArgs === true ? m.args : (Object.hasOwn(m, 'args') ? m.args : {});
    const ctx = isRec(m.ctx) ? { ...m.ctx } : {}, ctrl = new AbortController(), key = String(id);
    active.set(key, ctrl);
    const requestHostControl = (kind, payload) => {
      if (ctrl.signal.aborted) return Promise.reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      const reqId = \`c_\${++ctrlSeq}\`;
      return new Promise((resolve, reject) => {
        pendingCtrl.set(reqId, { callKey: key, resolve, reject });
        send({ id, reqId, type: 'control.request', kind, payload });
      });
    };
    const control = {
      signal: ctrl.signal,
      emit(event) { if (!ctrl.signal.aborted && isRec(event) && typeof event.type === 'string') send({ id, type: 'event', event }); },
      requestApproval(req) { return requestHostControl('approval', isRec(req) ? req : { description: String(req || 'Approval requested') }); },
      requestQuestion(req) { return requestHostControl('question', isRec(req) ? req : { questions: [] }); },
    };
    try { const r = await fn(args, ctx, control); send({ id, ok: true, result: r === undefined ? null : r }); }
    catch (e) { send({ id, ok: false, code: 'EXECUTION_ERROR', message: e instanceof Error ? e.message : String(e) }); }
    finally { active.delete(key); rejectCtrlForCall(key, 'Backend call settled'); }
  };
  await new Promise((resolve) => {
    const dec = new StringDecoder('utf8');
    let buf = '', inflight = 0, ended = false;
    const done = () => {
      if (ended && inflight === 0) {
        input.off('data', onData); input.off('end', onEnd);
        for (const [reqId, entry] of Array.from(pendingCtrl)) { pendingCtrl.delete(reqId); entry.reject(new Error('Stdin closed')); }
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
