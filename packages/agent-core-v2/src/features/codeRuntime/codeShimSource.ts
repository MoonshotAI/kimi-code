export const CODE_SHIM_SUBCOMMAND = '__run_code';

export const CODE_SHIM_SOURCE = String.raw`(function (require, process) {
const fs = require('node:fs');
const { inspect } = require('node:util');

const INSPECT_OPTIONS = { depth: 4, maxArrayLength: 100, maxStringLength: 10_000 };
const LEVELS = ['log', 'info', 'warn', 'error', 'debug'];

function emit(message) {
  fs.writeSync(1, JSON.stringify(message) + '\n');
}

function makeLogBuffer(maxChars, sink) {
  let chars = 2;
  let entries = 0;
  let truncated = false;
  return {
    push(text) {
      if (truncated) return;
      const separator = entries > 0 ? 1 : 0;
      const available = maxChars - chars - separator;
      if (text.length <= available) {
        chars += text.length + separator;
        entries += 1;
        sink(text);
        return;
      }
      truncated = true;
      const prefix = text.slice(0, Math.max(0, available));
      if (prefix.length > 0) {
        chars += prefix.length + separator;
        entries += 1;
        sink(prefix);
      }
    },
    remaining() {
      return maxChars - chars;
    },
  };
}

function makeConsoleShim(logs) {
  const render = (args) => args.map((arg) => (typeof arg === 'string' ? arg : inspect(arg, INSPECT_OPTIONS))).join(' ');
  const shim = {};
  for (const level of LEVELS) {
    shim[level] = (...args) => {
      logs.push(render(args));
    };
  }
  return shim;
}

function prepareCompletion(value, remaining) {
  if (value === undefined) return {};
  let json;
  try {
    json = JSON.stringify(value);
  } catch {
    json = undefined;
  }
  if (json === undefined || json.length > remaining) {
    return {
      error: {
        kind: json === undefined ? 'invalid-output' : 'output-limit',
        message: json === undefined
          ? 'program completion must be JSON-serializable'
          : 'program output exceeded the size limit',
      },
    };
  }
  try {
    return { value: JSON.parse(json) };
  } catch {
    return { error: { kind: 'invalid-output', message: 'program completion must be JSON-serializable' } };
  }
}

function classifyException(error) {
  let message;
  try {
    message = error instanceof Error ? error.stack ?? error.message : String(error);
  } catch {
    message = 'program threw an unrenderable value';
  }
  const kind = typeof message === 'string' && /out of memory/i.test(message)
    ? 'memory-limit'
    : 'exception';
  return { type: 'done', error: { kind, message } };
}

function makeToolsProxy(toolBridge, pendingCalls) {
  let callCounter = 0;
  return new Proxy({}, {
    get(_target, prop) {
      if (typeof prop === 'symbol' || prop === 'then' || prop === 'toJSON') {
        return undefined;
      }
      const toolName = String(prop);
      return (args) => {
        if (!toolBridge) {
          return Promise.reject(Object.assign(
            new Error('tools bridge is not enabled in standalone code execution'),
            { toolName },
          ));
        }
        if (toolName === 'run_code') {
          return Promise.reject(Object.assign(
            new Error('recursive run_code calls are not allowed'),
            { toolName },
          ));
        }
        const id = 'ptc_' + String(++callCounter);
        return new Promise((resolve, reject) => {
          pendingCalls.set(id, { resolve, reject, toolName });
          emit({ type: 'tool-call', id, name: toolName, args: args === undefined ? {} : args });
        });
      };
    },
  });
}

function createStdinLineReader() {
  const queued = [];
  const waiters = [];
  let buffer = '';
  let ended = false;
  let failed = null;
  let closed = false;

  const pushLine = (line) => {
    const trimmed = line.trim();
    if (trimmed.length === 0) return;
    if (waiters.length > 0) {
      waiters.shift().resolve(trimmed);
      return;
    }
    queued.push(trimmed);
  };

  const onData = (chunk) => {
    buffer += chunk.toString('utf8');
    let newline = buffer.indexOf('\n');
    while (newline >= 0) {
      pushLine(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf('\n');
    }
  };

  const onEnd = () => {
    ended = true;
    if (buffer.trim().length > 0) {
      pushLine(buffer);
      buffer = '';
    }
    while (waiters.length > 0) {
      waiters.shift().resolve(null);
    }
  };

  const onError = (error) => {
    failed = error;
    while (waiters.length > 0) {
      waiters.shift().reject(error);
    }
  };

  process.stdin.on('data', onData);
  process.stdin.on('end', onEnd);
  process.stdin.on('error', onError);

  return {
    nextLine() {
      if (queued.length > 0) return Promise.resolve(queued.shift());
      if (failed !== null) return Promise.reject(failed);
      if (ended || closed) return Promise.resolve(null);
      return new Promise((resolve, reject) => {
        waiters.push({ resolve, reject });
      });
    },
    close() {
      if (closed) return;
      closed = true;
      process.stdin.off('data', onData);
      process.stdin.off('end', onEnd);
      process.stdin.off('error', onError);
      try {
        process.stdin.pause();
      } catch (pauseError) {
        void pauseError;
      }
      while (waiters.length > 0) {
        waiters.shift().resolve(null);
      }
    },
  };
}

async function pumpToolResults(reader, pendingCalls) {
  for (;;) {
    const line = await reader.nextLine();
    if (line === null) break;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof message !== 'object' || message === null || message.type !== 'tool-result') {
      continue;
    }
    const pending = pendingCalls.get(message.id);
    if (!pending) continue;
    pendingCalls.delete(message.id);
    if (message.ok === true) {
      pending.resolve(typeof message.output === 'string' ? message.output : '');
    } else {
      const errorText = typeof message.error === 'string' ? message.error : 'tool execution failed';
      pending.reject(Object.assign(new Error(errorText), { toolName: pending.toolName, isError: true }));
    }
  }
  for (const [id, pending] of pendingCalls) {
    pendingCalls.delete(id);
    pending.reject(Object.assign(new Error('tool bridge closed'), { toolName: pending.toolName }));
  }
}

async function runOnce(msg, reader) {
  const logs = makeLogBuffer(msg.maxOutputChars, (text) => emit({ type: 'log', text }));
  const consoleShim = makeConsoleShim(logs);
  const pendingCalls = new Map();
  const toolsProxy = makeToolsProxy(msg.toolBridge === true, pendingCalls);
  const pumpPromise = msg.toolBridge === true ? pumpToolResults(reader, pendingCalls) : undefined;
  let done;
  try {
    const AsyncFunction = (async () => {}).constructor;
    const fn = new AsyncFunction('console', 'require', 'tools', "'use strict';\n" + msg.code);
    const value = await fn(consoleShim, require, toolsProxy);
    done = { type: 'done', ...prepareCompletion(value, logs.remaining()) };
  } catch (error) {
    done = classifyException(error);
  } finally {
    reader.close();
    if (pumpPromise !== undefined) {
      await pumpPromise.catch(() => {});
    }
  }
  emit(done);
}

async function main() {
  setInterval(() => {}, 2_147_483_647);
  if (typeof process.ppid === 'number') {
    const initialPpid = process.ppid;
    setInterval(() => {
      if (process.ppid !== initialPpid) process.exit(2);
    }, 2000).unref();
  }
  const reader = createStdinLineReader();
  const raw = await reader.nextLine();
  if (raw === null) {
    emit({ type: 'done', error: { kind: 'worker-error', message: 'missing execution payload' } });
    return;
  }
  const msg = JSON.parse(raw);
  if (typeof msg.timeoutMs === 'number' && msg.timeoutMs > 0) {
    setTimeout(() => process.exit(2), msg.timeoutMs + 10_000).unref();
  }
  await runOnce(msg, reader);
}

main().catch((error) => {
  try {
    emit({ type: 'done', error: { kind: 'worker-error', message: String(error) } });
  } catch {
    process.exit(1);
  }
});
})`;

export function runCodeShimMain(): void {
  // eslint-disable-next-line no-implied-eval
  const factory = new Function('require', 'process', `return ${CODE_SHIM_SOURCE}`) as (
    req: NodeRequire,
    proc: NodeJS.Process,
  ) => void;
  factory(require, process);
}
