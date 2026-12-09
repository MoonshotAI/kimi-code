import { describe, expect, it } from 'bun:test';

import { getAgentProfileContributions } from '#/app/agentProfileCatalog/contribution';
import { evaluateSpecToolPolicy } from '#/features/spec/specToolPolicy';
import {
  specWorkerAllowsWrite,
  specWorkerStub,
  specWorkerWritesForPhase,
  type SpecWorkerTask,
} from '#/features/spec/specWorker';
import '#/features/spec/run/specWorkerProfile';

const TASK: SpecWorkerTask = {
  targetFiles: ['/repo/src/a.ts'],
  targetTests: ['/repo/test/a.test.ts'],
  testCommand: 'bun test test/a.test.ts',
};

describe('spec worker isolation', () => {
  it('registers a Read/Write/Edit spec-worker profile', () => {
    const profile = getAgentProfileContributions().find((entry) => entry.name === 'spec-worker');
    expect(profile).toBeDefined();
    expect(profile?.tools).toEqual(['Read', 'Write', 'Edit']);
  });

  it('writes tests and stubs in A, then replaces stubs in B', () => {
    expect(specWorkerWritesForPhase('A', TASK)).toEqual({
      files: ['/repo/src/a.ts'],
      tests: ['/repo/test/a.test.ts'],
    });
    expect(specWorkerWritesForPhase('B', TASK)).toEqual({
      files: ['/repo/src/a.ts'],
      tests: [],
    });
    expect(specWorkerAllowsWrite('A', 'test')).toBe(true);
    expect(specWorkerAllowsWrite('A', 'stub')).toBe(true);
    expect(specWorkerAllowsWrite('A', 'implementation')).toBe(false);
    expect(specWorkerAllowsWrite('B', 'implementation')).toBe(true);
    expect(specWorkerAllowsWrite('B', 'test')).toBe(false);
  });

  it('recognizes a stub and keeps the Test-Command', () => {
    expect(specWorkerStub('export function a(): void { throw new Error("not implemented"); }')).toBe(true);
    expect(specWorkerStub('export function a(): string { return "done"; }')).toBe(false);
    expect(TASK.testCommand).toBe('bun test test/a.test.ts');
  });

  it('vetoes a coder delegation and allows only the two spec profiles', () => {
    const base = {
      format: 'ledger-v1' as const,
      phase: 'implementing' as const,
      agent: 'main' as const,
      tool: 'Agent',
      specDir: '/repo/specs/a',
    };
    expect(evaluateSpecToolPolicy({ ...base, delegatedProfile: 'coder' })).toMatchObject({ allowed: false });
    expect(evaluateSpecToolPolicy({ ...base, delegatedProfile: 'spec-worker' })).toEqual({ allowed: true });
    expect(evaluateSpecToolPolicy({ ...base, delegatedProfile: 'spec-verifier' })).toEqual({ allowed: true });
  });

  it('does not let the worker read tasks.md or use shell tools', () => {
    const base = {
      format: 'ledger-v1' as const,
      phase: 'implementing' as const,
      agent: 'spec-worker' as const,
      specDir: '/repo/specs/a',
    };
    expect(evaluateSpecToolPolicy({ ...base, tool: 'Read', path: '/repo/specs/a/tasks.md' })).toMatchObject({
      allowed: false,
    });
    expect(evaluateSpecToolPolicy({ ...base, tool: 'Bash' })).toMatchObject({ allowed: false });
  });
});
