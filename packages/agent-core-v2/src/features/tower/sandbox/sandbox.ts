import { createContext, Script } from 'node:vm';

export const TOWER_EXEC_SYNC_TIMEOUT_MS = 5_000;
export const TOWER_EXEC_DEFAULT_TIMEOUT_MS = 60_000;
export const TOWER_EXEC_MAX_TIMEOUT_MS = 120_000;
export const TOWER_EXEC_MAX_OUTPUT_CHARS = 12_000;
export const TOWER_EXEC_MAX_SPILL_CHARS = 512_000;
export const TOWER_EXEC_MAX_STDOUT_LINES = 500;
export const TOWER_EXEC_MAX_SLEEP_MS = 5_000;
export const TOWER_EXEC_MAX_WAIT_MS = 15_000;
export const TOWER_EXEC_POLL_READ_THRESHOLD = 4;

const TOWER_EXEC_POLLING_NOTE =
  'note: TowerExec should not poll for background agents — finish this turn and let the tower inbox wake resume you when a worker reports.';

function stopBackgroundWaitReason(detail: string): string {
  return `TowerExec cannot wait on background agents (${detail}) — finish this turn now; the tower inbox wake will resume you when a worker reports`;
}

export interface TowerSandboxBudget {
  readonly timeoutMs: number;
  readonly syncTimeoutMs: number;
  readonly maxOutputChars: number;
  readonly maxSpillChars?: number;
}

export interface TowerSandboxSpill {
  readonly text: string;
  readonly totalChars: number;
  readonly complete: boolean;
}

export interface TowerSandboxResult {
  readonly stdout: string;
  readonly returnValue?: string;
  readonly isError: boolean;
  readonly errorMessage?: string;
  readonly truncated: boolean;
  readonly spill?: TowerSandboxSpill;
}

export interface RunTowerSandboxOptions {
  readonly code: string;
  readonly methods: readonly string[];
  readonly dispatch: (method: string, argsJson: string) => Promise<string | undefined>;
  readonly isReadOnly?: (method: string) => boolean;
  readonly signal: AbortSignal;
  readonly budget: TowerSandboxBudget;
  readonly onInterrupt: (reason: string) => void;
}

type HostFunction = (this: unknown, ...args: never[]) => unknown;

function protectHostFunction<T extends HostFunction>(fn: T): T {
  return new Proxy(fn, {
    apply: (target, _thisArg, args): unknown => Reflect.apply(target, undefined, args) as unknown,
    get: (target, prop, receiver) => {
      if (prop === 'constructor' || prop === 'prototype' || prop === '__proto__') return undefined;
      return Reflect.get(target, prop, receiver);
    },
    getPrototypeOf: () => null,
    setPrototypeOf: () => false,
    defineProperty: () => false,
  });
}

const BOOTSTRAP = `
(() => {
  'use strict';
  const hostLog = __hostLog;
  const hostDispatch = __hostDispatch;
  const hostMethods = __hostMethods;
  const rawSleep = globalThis.sleep;
  const format = (value) => {
    if (typeof value === 'string') return value;
    if (value === undefined) return 'undefined';
    const seen = new WeakSet();
    const replacer = (_key, item) => {
      if (typeof item === 'bigint') return String(item) + 'n';
      if (item && typeof item === 'object') {
        if (seen.has(item)) return '[Circular]';
        seen.add(item);
      }
      return item;
    };
    try {
      return JSON.stringify(value, replacer, 2) ?? String(value);
    } catch {
      return String(value);
    }
  };
  globalThis.console = Object.freeze(
    Object.fromEntries(
      ['log', 'info', 'warn', 'error', 'debug'].map((level) => [
        level,
        (...args) => hostLog(level, args.map(format).join(' ')),
      ]),
    ),
  );
  globalThis.sleep = (ms) => {
    const promise = Promise.resolve()
      .then(() => rawSleep(ms))
      .catch((reason) => {
        const message =
          typeof reason === 'string'
            ? reason
            : reason && typeof reason.message === 'string'
              ? reason.message
              : 'sleep interrupted';
        throw new Error(message);
      });
    const swallow = () => {};
    void promise.then(swallow, swallow);
    return promise;
  };
  const pendingOps = new Set();
  const invoke = (method, args) => {
    const promise = (async () => {
      const raw = await hostDispatch(method, JSON.stringify(args));
      if (typeof raw !== 'string') throw new Error('invalid tower dispatch response');
      const envelope = JSON.parse(raw);
      if (envelope === null || typeof envelope !== 'object' || envelope.ok !== true) {
        throw new Error(
          envelope !== null && typeof envelope === 'object' && typeof envelope.error === 'string'
            ? envelope.error
            : 'tower dispatch failed',
        );
      }
      return envelope.value === null ? undefined : JSON.parse(envelope.value);
    })();
    pendingOps.add(promise);
    const clear = () => {
      pendingOps.delete(promise);
    };
    void promise.then(clear, clear);
    return promise;
  };
  const api = {};
  for (const method of JSON.parse(hostMethods)) {
    const parts = method.split('.');
    let cursor = api;
    for (const part of parts.slice(0, -1)) cursor = cursor[part] ??= {};
    cursor[parts[parts.length - 1]] = (...args) => invoke(method, args);
  }
  const freeze = (obj) => {
    for (const key of Object.keys(obj)) freeze(obj[key]);
    return Object.freeze(obj);
  };
  globalThis.tower = freeze(api);
  Object.defineProperty(globalThis, '__sandboxValue', {
    value: undefined,
    writable: true,
    configurable: false,
    enumerable: false,
  });
  Object.defineProperty(globalThis, '__drainTowerOps', {
    value: async () => {
      while (pendingOps.size > 0) {
        await Promise.allSettled([...pendingOps]);
      }
    },
    writable: false,
    configurable: false,
  });
})()
`;

function truncateText(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  return {
    text: `${text.slice(0, maxChars)}\n… [truncated ${String(text.length - maxChars)} chars]`,
    truncated: true,
  };
}

class SandboxTimeoutError extends Error {}

export async function runTowerSandbox(options: RunTowerSandboxOptions): Promise<TowerSandboxResult> {
  const { code, methods, dispatch, isReadOnly, signal, budget, onInterrupt } = options;
  const maxSpillChars = Math.max(0, budget.maxSpillChars ?? 0);
  const lines: string[] = [];
  const spillLines: string[] = [];
  let retainedChars = 0;
  let droppedChars = 0;
  let totalStdoutChars = 0;
  let spillChars = 0;
  let spillComplete = maxSpillChars > 0;
  let truncated = false;
  let interruptedReason: string | undefined;
  let pendingWaitMs = 0;
  let pollWarning = false;
  const readsSinceProgress = new Map<string, number>();
  const pendingSleeps = new Set<() => void>();
  let rejectInterrupted!: (error: Error) => void;
  const interruptedPromise = new Promise<never>((_resolve, reject) => {
    rejectInterrupted = reject;
  });
  void interruptedPromise.catch(() => {});

  let budgetTimer: ReturnType<typeof setTimeout> | undefined;
  let remainingMs = budget.timeoutMs;
  let timerStartedAt = 0;
  let budgetPaused = true;
  let activeHostDispatches = 0;

  const interrupt = (reason: string): void => {
    if (interruptedReason !== undefined) return;
    interruptedReason = reason;
    if (budgetTimer !== undefined) {
      clearTimeout(budgetTimer);
      budgetTimer = undefined;
    }
    onInterrupt(reason);
    rejectInterrupted(new SandboxTimeoutError(reason));
    for (const cancel of pendingSleeps) cancel();
    pendingSleeps.clear();
  };

  const pauseBudgetTimer = (): void => {
    activeHostDispatches += 1;
    if (budgetPaused) return;
    budgetPaused = true;
    if (budgetTimer !== undefined) {
      clearTimeout(budgetTimer);
      budgetTimer = undefined;
      remainingMs = Math.max(1, remainingMs - (Date.now() - timerStartedAt));
    }
  };

  const resumeBudgetTimer = (): void => {
    activeHostDispatches = Math.max(0, activeHostDispatches - 1);
    if (!budgetPaused || activeHostDispatches > 0 || interruptedReason !== undefined) return;
    budgetPaused = false;
    timerStartedAt = Date.now();
    budgetTimer = setTimeout(() => {
      budgetTimer = undefined;
      interrupt(`tower exec timed out after ${String(budget.timeoutMs)}ms`);
    }, remainingMs);
  };

  const hostLog = protectHostFunction((_level: string, line: string) => {
    totalStdoutChars += line.length + 1;
    if (maxSpillChars > 0) {
      const sep = spillLines.length > 0 ? 1 : 0;
      const remainingSpill = maxSpillChars - spillChars - sep;
      if (remainingSpill <= 0) {
        spillComplete = false;
      } else if (line.length > remainingSpill) {
        spillLines.push(line.slice(0, remainingSpill));
        spillChars += sep + remainingSpill;
        spillComplete = false;
      } else {
        spillLines.push(line);
        spillChars += sep + line.length;
      }
    }
    if (lines.length >= TOWER_EXEC_MAX_STDOUT_LINES || retainedChars >= budget.maxOutputChars) {
      truncated = true;
      droppedChars += line.length + 1;
      return;
    }
    const remaining = budget.maxOutputChars - retainedChars;
    if (line.length > remaining) {
      truncated = true;
      const kept = line.slice(0, remaining);
      lines.push(kept);
      retainedChars += kept.length + 1;
      droppedChars += line.length - kept.length;
      return;
    }
    lines.push(line);
    retainedChars += line.length + 1;
  });

  const finalizeStdout = (): { text: string; truncated: boolean } => {
    const joined = lines.join('\n');
    if (!truncated) return { text: joined, truncated: false };
    const clipped =
      joined.length > budget.maxOutputChars ? joined.slice(0, budget.maxOutputChars) : joined;
    const omitted = droppedChars + (joined.length - clipped.length);
    return {
      text: `${clipped}\n… [truncated ${String(omitted)} chars]`,
      truncated: true,
    };
  };

  const buildSpill = (
    returnValue: string | undefined,
    errorMessage?: string,
  ): TowerSandboxSpill | undefined => {
    if (maxSpillChars <= 0) return undefined;
    const sections: string[] = [];
    if (spillLines.length > 0) sections.push(spillLines.join('\n'));
    let used = spillChars;
    let complete = spillComplete;
    if (returnValue !== undefined) {
      const overhead = (sections.length > 0 ? 2 : 0) + 'return: '.length;
      const room = Math.max(0, maxSpillChars - used - overhead);
      sections.push(`return: ${returnValue.slice(0, room)}`);
      if (returnValue.length > room) complete = false;
      used += overhead + Math.min(returnValue.length, room);
    }
    if (errorMessage !== undefined) {
      const overhead = (sections.length > 0 ? 2 : 0) + 'Error: '.length;
      const room = Math.max(0, maxSpillChars - used - overhead);
      sections.push(`Error: ${errorMessage.slice(0, room)}`);
      if (errorMessage.length > room) complete = false;
    }
    return {
      text: sections.join('\n\n'),
      totalChars: totalStdoutChars + (returnValue?.length ?? 0),
      complete,
    };
  };

  const hostDispatch = protectHostFunction(async (method: string, argsJson: string): Promise<string> => {
    if (interruptedReason !== undefined) {
      return JSON.stringify({ ok: false, error: interruptedReason });
    }
    if (typeof method !== 'string' || typeof argsJson !== 'string') {
      return JSON.stringify({ ok: false, error: 'tower api arguments must be JSON serializable' });
    }
    if (isReadOnly?.(method) === true) {
      const reads = (readsSinceProgress.get(method) ?? 0) + 1;
      readsSinceProgress.set(method, reads);
      if (reads > TOWER_EXEC_POLL_READ_THRESHOLD) pollWarning = true;
    } else if (isReadOnly !== undefined) {
      pendingWaitMs = 0;
      readsSinceProgress.clear();
    }
    pauseBudgetTimer();
    try {
      const value = await dispatch(method, argsJson);
      return JSON.stringify({ ok: true, value: value ?? null });
    } catch (error) {
      return JSON.stringify({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      resumeBudgetTimer();
    }
  });

  const hostMethods = JSON.stringify(methods);

  const sleep = protectHostFunction((ms: number) => {
    const requested = Math.max(0, Number.isFinite(ms) ? ms : 0);
    if (interruptedReason === undefined && requested > TOWER_EXEC_MAX_SLEEP_MS) {
      interrupt(
        stopBackgroundWaitReason(
          `sleep ${String(requested)}ms exceeds the ${String(TOWER_EXEC_MAX_SLEEP_MS)}ms per-call retry limit`,
        ),
      );
    } else if (
      interruptedReason === undefined &&
      pendingWaitMs + requested > TOWER_EXEC_MAX_WAIT_MS
    ) {
      interrupt(
        stopBackgroundWaitReason(
          `cumulative idle sleep exceeded ${String(TOWER_EXEC_MAX_WAIT_MS)}ms without an intervening tower action`,
        ),
      );
    }
    if (interruptedReason !== undefined) {
      const refused = Promise.reject(new SandboxTimeoutError(interruptedReason));
      void refused.catch(() => {});
      return refused;
    }
    pendingWaitMs += requested;
    const duration = Math.min(requested, budget.timeoutMs);
    const promise = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingSleeps.delete(cancel);
        resolve();
      }, duration);
      const cancel = (): void => {
        clearTimeout(timer);
        pendingSleeps.delete(cancel);
        reject(new SandboxTimeoutError(interruptedReason ?? 'sleep interrupted'));
      };
      pendingSleeps.add(cancel);
    });
    void promise.catch(() => {});
    return promise;
  });

  const sandboxGlobal: Record<string, unknown> = {};
  const context = createContext(sandboxGlobal, {
    codeGeneration: { strings: false, wasm: false },
  });
  context['__hostLog'] = hostLog;
  context['__hostDispatch'] = hostDispatch;
  context['__hostMethods'] = hostMethods;
  context['sleep'] = sleep;
  new Script(BOOTSTRAP, { filename: 'tower-exec-bootstrap.js' }).runInContext(context, {
    timeout: budget.syncTimeoutMs,
  });
  delete context['__hostLog'];
  delete context['__hostDispatch'];
  delete context['__hostMethods'];

  const onAbort = (): void => {
    interrupt('tower exec aborted');
  };
  if (signal.aborted) onAbort();
  else signal.addEventListener('abort', onAbort, { once: true });

  resumeBudgetTimer();

  try {
    if (interruptedReason !== undefined) throw new SandboxTimeoutError(interruptedReason);
    const script = new Script(`(async () => {\n${code}\n})()`, {
      filename: 'tower-exec.js',
    });
    const execution = script.runInContext(context, {
      timeout: budget.syncTimeoutMs,
    }) as Promise<unknown>;
    const value = await Promise.race([execution, interruptedPromise]);
    for (const cancel of pendingSleeps) cancel();
    pendingSleeps.clear();
    const drain = new Script('__drainTowerOps()', {
      filename: 'tower-exec-drain.js',
    }).runInContext(context, {
      timeout: budget.syncTimeoutMs,
    }) as Promise<unknown>;
    await Promise.race([drain, interruptedPromise]);
    const returnValue =
      value === undefined
        ? undefined
        : await Promise.race([
            Promise.resolve(
              formatInSandbox(
                context,
                value,
                "typeof __sandboxValue === 'string' ? __sandboxValue : (JSON.stringify(__sandboxValue, null, 2) ?? String(__sandboxValue))",
                budget.syncTimeoutMs,
              ),
            ),
            interruptedPromise,
          ]);
    const stdout = finalizeStdout();
    const clippedReturn =
      returnValue === undefined
        ? undefined
        : truncateText(returnValue, Math.max(0, budget.maxOutputChars - stdout.text.length));
    const outputTruncated = truncated || stdout.truncated || (clippedReturn?.truncated ?? false);
    const spill = outputTruncated ? buildSpill(returnValue, undefined) : undefined;
    return {
      stdout: pollWarning ? `${stdout.text}\n\n${TOWER_EXEC_POLLING_NOTE}` : stdout.text,
      returnValue: clippedReturn?.text,
      isError: false,
      truncated: outputTruncated,
      ...(spill === undefined ? {} : { spill }),
    };
  } catch (error) {
    let message: string;
    if (typeof error === 'string') {
      message = error;
    } else {
      try {
        message = formatInSandbox(
          context,
          error,
          "__sandboxValue && typeof __sandboxValue.message === 'string' ? __sandboxValue.message : String(__sandboxValue)",
          budget.syncTimeoutMs,
        );
      } catch {
        message = 'tower exec failed with an unformattable thrown value';
      }
    }
    if (interruptedReason === undefined) {
      interruptedReason = message;
      onInterrupt(message);
    }
    const stdout = finalizeStdout();
    const outputTruncated = truncated || stdout.truncated;
    const spill = outputTruncated ? buildSpill(undefined, message) : undefined;
    return {
      stdout: pollWarning ? `${stdout.text}\n\n${TOWER_EXEC_POLLING_NOTE}` : stdout.text,
      isError: true,
      errorMessage: message,
      truncated: outputTruncated,
      ...(spill === undefined ? {} : { spill }),
    };
  } finally {
    if (budgetTimer !== undefined) {
      clearTimeout(budgetTimer);
      budgetTimer = undefined;
    }
    signal.removeEventListener('abort', onAbort);
    for (const cancel of pendingSleeps) cancel();
    pendingSleeps.clear();
  }
}

function formatInSandbox(
  context: ReturnType<typeof createContext>,
  value: unknown,
  expression: string,
  syncTimeoutMs: number,
): string {
  context['__sandboxValue'] = value;
  try {
    return new Script(expression).runInContext(context, { timeout: syncTimeoutMs }) as string;
  } finally {
    context['__sandboxValue'] = undefined;
  }
}
