import { getDefaultTelemetryClient, type TelemetryClient } from './client';

export type CrashPhase = 'startup' | 'runtime' | 'shutdown';

let phase: CrashPhase = 'startup';
let installed = false;
let installedUncaughtHandler:
  | ((error: Error, origin: NodeJS.UncaughtExceptionOrigin) => void)
  | null = null;
let installedRejectionHandler: ((reason: unknown) => void) | null = null;

const MAX_RECORDED_PRIMITIVE_REJECTIONS = 32;

interface RejectionLedger {
  readonly objects: WeakSet<object>;
  readonly primitives: unknown[];
}

function createRejectionLedger(): RejectionLedger {
  return { objects: new WeakSet<object>(), primitives: [] };
}

function isObjectReason(reason: unknown): reason is object {
  return (typeof reason === 'object' && reason !== null) || typeof reason === 'function';
}

function wasRecorded(ledger: RejectionLedger, reason: unknown): boolean {
  if (isObjectReason(reason)) return ledger.objects.has(reason);
  return ledger.primitives.includes(reason);
}

function recordRejection(ledger: RejectionLedger, reason: unknown): void {
  if (isObjectReason(reason)) {
    ledger.objects.add(reason);
    return;
  }
  if (ledger.primitives.includes(reason)) return;
  ledger.primitives.push(reason);
  if (ledger.primitives.length > MAX_RECORDED_PRIMITIVE_REJECTIONS) {
    ledger.primitives.shift();
  }
}

export function setCrashPhase(nextPhase: CrashPhase): void {
  phase = nextPhase;
}

export function installCrashHandlers(): () => void {
  return installCrashHandlersForClient(getDefaultTelemetryClient());
}

export function installCrashHandlersForClient(client: TelemetryClient): () => void {
  if (installed && installedUncaughtHandler !== null && installedRejectionHandler !== null) {
    return () => {
      uninstallCrashHandlers();
    };
  }
  const recordedRejections = createRejectionLedger();
  const trackCrash = (errorType: string, source: string) => {
    try {
      client.track('crash', {
        error_type: errorType,
        where: phase,
        source,
      });
      client.flushSync();
    } catch {}
  };
  installedUncaughtHandler = (error, origin) => {
    if (isAbortError(error)) return;
    if (wasRecorded(recordedRejections, error)) return;
    trackCrash(crashErrorType(error), origin);
  };
  process.on('uncaughtExceptionMonitor', installedUncaughtHandler);
  installedRejectionHandler = (reason: unknown) => {
    const soleListener = process.listenerCount('unhandledRejection') === 1;
    if (!isAbortError(reason)) {
      trackCrash(crashErrorType(reason), 'unhandledRejection');
      recordRejection(recordedRejections, reason);
    }
    if (soleListener && !isAbortError(reason)) {
      throw reason;
    }
  };
  process.on('unhandledRejection', installedRejectionHandler);
  installed = true;
  return () => {
    uninstallCrashHandlers();
  };
}

export function uninstallCrashHandlers(): void {
  if (!installed) return;
  if (installedUncaughtHandler !== null) {
    process.off('uncaughtExceptionMonitor', installedUncaughtHandler);
  }
  if (installedRejectionHandler !== null) {
    process.off('unhandledRejection', installedRejectionHandler);
  }
  installedUncaughtHandler = null;
  installedRejectionHandler = null;
  installed = false;
}

function crashErrorType(reason: unknown): string {
  if (reason instanceof Error) return reason.name || reason.constructor.name;
  return typeof reason;
}

function isAbortError(reason: unknown): boolean {
  return (
    typeof reason === 'object' &&
    reason !== null &&
    'name' in reason &&
    reason.name === 'AbortError'
  );
}
