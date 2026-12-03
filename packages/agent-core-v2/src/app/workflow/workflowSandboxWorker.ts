export const WORKFLOW_SANDBOX_WORKER_SOURCE = `
const { parentPort } = require('node:worker_threads');
const vm = require('node:vm');

const pending = new Map();
let nextId = 0;

function describe(error) {
  const message = error && typeof error.message === 'string' ? error.message : String(error);
  const name = error && typeof error.name === 'string' ? error.name : 'Error';
  return { message, name };
}

function call(hook, args) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    try {
      parentPort.postMessage({ type: 'call', id, hook, args });
    } catch (error) {
      pending.delete(id);
      reject(error);
    }
  });
}

function notify(hook, args) {
  try {
    parentPort.postMessage({ type: 'call', id: 0, hook, args });
  } catch (error) {
    parentPort.postMessage({ type: 'call', id: 0, hook, args: [String(args[0])] });
  }
}

class MiniURL {
  constructor(url) {
    const match = url.match(/^(\\w+):\\/\\/([^/]+)(\\/[^?#]*)?(\\?[^#]*)?(#.*)?$/);
    if (!match) throw new TypeError('Invalid URL: ' + url);
    this.protocol = match[1] + ':';
    this.hostname = match[2];
    this.pathname = match[3] || '/';
    this.search = match[4] || '';
    this.hash = match[5] || '';
    this.href = url;
  }

  toString() {
    return this.href;
  }
}

function buildSandbox(run) {
  const log = (message) => notify('log', [message]);
  return {
    agent: (prompt, opts) => call('agent', [prompt, opts]),
    phase: (title) => notify('phase', [title]),
    log,
    readFile: (path) => call('readFile', [path]),
    writeFile: (path, content) => call('writeFile', [path, content]),
    glob: (pattern) => call('glob', [pattern]),
    exists: (path) => call('exists', [path]),
    fetch: (url, opts) => call('fetch', [url, opts]),
    search: (query) => call('search', [query]),
    exec: (command, opts) => call('exec', [command, opts]),
    args: run.args,
    parallel: (thunks) =>
      Promise.all(thunks.map((thunk) => Promise.resolve().then(() => thunk()))),
    pipeline: (items, ...stages) =>
      Promise.all(
        items.map((item, index) =>
          stages.reduce(
            (acc, stage) => acc.then((prev) => stage(prev, item, index)),
            Promise.resolve(item),
          ),
        ),
      ),
    URL: MiniURL,
    console: { log, warn: log, error: log, debug: log },
  };
}

function stripMetaExport(script) {
  return script.replace(/(^|\\n)([ \\t]*)export(\\s+const\\s+meta\\s*=)/, '$1$2$3');
}

function runScript(run) {
  const context = vm.createContext(buildSandbox(run));
  const wrapped = '(async () => {\\n' + stripMetaExport(run.script) + '\\n})()';
  let promise;
  try {
    promise = vm.runInContext(wrapped, context, {
      timeout: run.syncPrefixLimitMs,
      filename: 'workflow.js',
    });
  } catch (error) {
    parentPort.postMessage({ type: 'failed', error: describe(error) });
    return;
  }
  Promise.resolve(promise).then(
    (value) => {
      try {
        parentPort.postMessage({ type: 'done', value });
      } catch (error) {
        parentPort.postMessage({ type: 'failed', error: describe(error) });
      }
    },
    (error) => parentPort.postMessage({ type: 'failed', error: describe(error) }),
  );
}

parentPort.on('message', (message) => {
  if (message.type === 'result') {
    const entry = pending.get(message.id);
    if (entry === undefined) return;
    pending.delete(message.id);
    if (message.ok) {
      entry.resolve(message.value);
      return;
    }
    const error = new Error(message.error.message);
    error.name = message.error.name;
    entry.reject(error);
    return;
  }
  if (message.type === 'run') {
    runScript(message);
  }
});
`;
