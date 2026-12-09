export type SpecWorkerPhase = 'A' | 'B';

export type SpecWorkerWriteKind = 'test' | 'stub' | 'implementation';

export interface SpecWorkerTask {
  readonly targetFiles: readonly string[];
  readonly targetTests: readonly string[];
  readonly testCommand: string;
}

export function specWorkerWritesForPhase(
  phase: SpecWorkerPhase,
  task: SpecWorkerTask,
): { readonly files: readonly string[]; readonly tests: readonly string[] } {
  if (phase === 'A') {
    return { files: [...task.targetFiles], tests: [...task.targetTests] };
  }
  return { files: [...task.targetFiles], tests: [] };
}

export function specWorkerAllowsWrite(phase: SpecWorkerPhase, kind: SpecWorkerWriteKind): boolean {
  if (phase === 'A') return kind === 'test' || kind === 'stub';
  return kind === 'implementation';
}

export function specWorkerTestCommand(task: SpecWorkerTask): string {
  return task.testCommand;
}

export function specWorkerStub(text: string): boolean {
  return /throw new Error\(['"]not implemented|TODO|FIXME|pass\s*$/.test(text);
}
