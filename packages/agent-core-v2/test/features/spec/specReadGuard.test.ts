import { describe, expect, it } from 'bun:test';

import { specReadDecision, specWriteDecision } from '#/features/spec/specReadGuard';

const BASE = {
  tasksFile: '/repo/specs/a/tasks.md',
  targetFiles: ['/repo/src/a.ts'],
  targetTests: ['/repo/test/a.test.ts'],
} as const;

describe('spec read and write guards', () => {
  it('lets the worker read target files and tests but not tasks.md', () => {
    expect(specReadDecision({ ...BASE, role: 'spec-worker', path: '/repo/src/a.ts' })).toEqual({
      allowed: true,
    });
    expect(specReadDecision({ ...BASE, role: 'spec-worker', path: '/repo/test/a.test.ts' })).toEqual({
      allowed: true,
    });
    expect(specReadDecision({ ...BASE, role: 'spec-worker', path: '/repo/specs/a/tasks.md' })).toMatchObject({
      allowed: false,
    });
    expect(specReadDecision({ ...BASE, role: 'spec-worker', path: '/repo/other.ts' })).toMatchObject({
      allowed: false,
    });
  });

  it('lets the verifier read tasks.md', () => {
    expect(specReadDecision({ ...BASE, role: 'spec-verifier', path: '/repo/specs/a/tasks.md' })).toEqual({
      allowed: true,
    });
  });

  it('allows phase A tests and stubs and phase B implementation only', () => {
    expect(specWriteDecision({ ...BASE, phase: 'A', path: '/repo/test/a.test.ts' })).toEqual({ allowed: true });
    expect(specWriteDecision({ ...BASE, phase: 'A', path: '/repo/src/a.ts' })).toEqual({ allowed: true });
    expect(specWriteDecision({ ...BASE, phase: 'B', path: '/repo/src/a.ts' })).toEqual({ allowed: true });
    expect(specWriteDecision({ ...BASE, phase: 'B', path: '/repo/test/a.test.ts' })).toMatchObject({
      allowed: false,
    });
    expect(specWriteDecision({ ...BASE, phase: 'A', path: '/repo/other.ts' })).toMatchObject({
      allowed: false,
    });
  });

  it('never allows tasks.md to be written', () => {
    expect(specWriteDecision({ ...BASE, phase: 'A', path: '/repo/specs/a/tasks.md' })).toMatchObject({
      allowed: false,
    });
    expect(specWriteDecision({ ...BASE, phase: 'B', path: '/repo/specs/a/tasks.md' })).toMatchObject({
      allowed: false,
    });
  });
});
