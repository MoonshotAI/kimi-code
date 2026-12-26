import { onTestFinished, vi } from 'vitest';

export class ExitCalled extends Error {
  constructor(public readonly code: number) {
    super(`exit(${code})`);
  }
}

export function mockProcessExit() {
  return vi.spyOn(process, 'exit').mockImplementation(((code?: string | number | null) => {
    throw new ExitCalled(Number(code ?? 0));
  }) as never);
}

export function captureProcessWrite(stream: 'stdout' | 'stderr'): {
  readonly chunks: string[];
  readonly text: () => string;
  readonly restore: () => void;
} {
  const chunks: string[] = [];
  const target = process[stream];
  const spy = vi.spyOn(target, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    return true;
  }) as never);

  return {
    chunks,
    text: () => chunks.join(''),
    restore: () =>{  spy.mockRestore(); },
  };
}

export function restoreProcessListenersAfterTest(...events: ('SIGINT' | 'uncaughtException' | 'unhandledRejection')[]): void {
  const saved = events.map(event => ({ event, before: process.rawListeners(event) }));
  onTestFinished(() => {
    for (const { event, before } of saved) {
      for (const listener of process.rawListeners(event)) {
        const existing = before.indexOf(listener);
        if (existing < 0) process.off(event, listener as () => void);
        else before.splice(existing, 1);
      }
    }
  });
}
