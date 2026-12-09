import { isPathWithin } from './specToolPolicy';

export type SpecReadRole = 'spec-worker' | 'spec-verifier';

export interface SpecReadGuardInput {
  readonly role: SpecReadRole;
  readonly path: string;
  readonly tasksFile: string;
  readonly targetFiles: readonly string[];
  readonly targetTests: readonly string[];
}

export interface SpecWriteGuardInput {
  readonly phase: 'A' | 'B';
  readonly path: string;
  readonly tasksFile: string;
  readonly targetFiles: readonly string[];
  readonly targetTests: readonly string[];
}

export interface SpecGuardDecision {
  readonly allowed: boolean;
  readonly reason?: string;
}

export function specReadDecision(input: SpecReadGuardInput): SpecGuardDecision {
  if (isPathWithin(input.path, input.tasksFile)) {
    return input.role === 'spec-verifier'
      ? { allowed: true }
      : { allowed: false, reason: 'spec-worker cannot read tasks.md' };
  }
  const allowed = [...input.targetFiles, ...input.targetTests];
  if (allowed.some((path) => isPathWithin(input.path, path))) return { allowed: true };
  return { allowed: false, reason: 'path is outside the task card' };
}

export function specWriteDecision(input: SpecWriteGuardInput): SpecGuardDecision {
  if (isPathWithin(input.path, input.tasksFile)) {
    return { allowed: false, reason: 'tasks.md is frozen during the run' };
  }
  if (input.phase === 'A') {
    const allowed = [...input.targetFiles, ...input.targetTests];
    return allowed.some((path) => isPathWithin(input.path, path))
      ? { allowed: true }
      : { allowed: false, reason: 'phase A may only write Target-Files and Target-Tests' };
  }
  return input.targetFiles.some((path) => isPathWithin(input.path, path))
    ? { allowed: true }
    : { allowed: false, reason: 'phase B may only write Target-Files' };
}
