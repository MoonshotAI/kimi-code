import { describe, expect, it } from 'bun:test';

import {
  evaluateSpecToolPolicy,
  isPathWithin,
  specAgentProfileAllowed,
} from '#/features/spec/specToolPolicy';

const SPEC_DIR = '/repo/specs/a';
const WORKSPACE = '/repo';
const BASE = { specDir: SPEC_DIR } as const;

describe('spec tool policy', () => {
  it('keeps legacy mode open', () => {
    expect(
      evaluateSpecToolPolicy({
        ...BASE,
        format: 'legacy',
        phase: 'implementing',
        agent: 'main',
        tool: 'Bash',
      }),
    ).toEqual({ allowed: true });
  });

  it('denies shell and writes outside the spec directory while authoring', () => {
    expect(
      evaluateSpecToolPolicy({ ...BASE, format: 'ledger-v1', phase: 'authoring', agent: 'main', tool: 'Bash' }),
    ).toMatchObject({ allowed: false });
    expect(
      evaluateSpecToolPolicy({
        ...BASE,
        format: 'ledger-v1',
        phase: 'authoring',
        agent: 'main',
        tool: 'Write',
        path: `${SPEC_DIR}/tasks.md`,
      }),
    ).toEqual({ allowed: true });
    expect(
      evaluateSpecToolPolicy({
        ...BASE,
        format: 'ledger-v1',
        phase: 'authoring',
        agent: 'main',
        tool: 'Edit',
        path: `${WORKSPACE}/src/a.ts`,
      }),
    ).toMatchObject({ allowed: false });
  });

  it('denies Bash on the implementing main agent and only allows spec profiles to be delegated', () => {
    expect(
      evaluateSpecToolPolicy({ ...BASE, format: 'ledger-v1', phase: 'implementing', agent: 'main', tool: 'Bash' }),
    ).toMatchObject({ allowed: false });
    expect(
      evaluateSpecToolPolicy({
        ...BASE,
        format: 'ledger-v1',
        phase: 'implementing',
        agent: 'main',
        tool: 'Agent',
        delegatedProfile: 'coder',
      }),
    ).toMatchObject({ allowed: false });
    expect(
      evaluateSpecToolPolicy({
        ...BASE,
        format: 'ledger-v1',
        phase: 'implementing',
        agent: 'main',
        tool: 'Agent',
        delegatedProfile: 'spec-worker',
      }),
    ).toEqual({ allowed: true });
  });

  it('keeps the verifier read-only', () => {
    expect(
      evaluateSpecToolPolicy({ ...BASE, format: 'ledger-v1', phase: 'verifying', agent: 'spec-verifier', tool: 'Bash' }),
    ).toEqual({ allowed: true });
    expect(
      evaluateSpecToolPolicy({ ...BASE, format: 'ledger-v1', phase: 'verifying', agent: 'spec-verifier', tool: 'Write' }),
    ).toMatchObject({ allowed: false });
  });

  it('limits the worker to Read, Write and Edit on its allowed paths', () => {
    const worker = {
      ...BASE,
      format: 'ledger-v1' as const,
      phase: 'implementing' as const,
      agent: 'spec-worker' as const,
      allowedPaths: ['/repo/src/a.ts', '/repo/test/a.test.ts'],
    };
    expect(evaluateSpecToolPolicy({ ...worker, tool: 'Read', path: '/repo/src/a.ts' })).toEqual({ allowed: true });
    expect(evaluateSpecToolPolicy({ ...worker, tool: 'Read', path: `${SPEC_DIR}/tasks.md` })).toMatchObject({
      allowed: false,
    });
    expect(
      evaluateSpecToolPolicy({ ...worker, tool: 'Write', path: '/repo/src/a.ts' }),
    ).toEqual({ allowed: true });
    expect(
      evaluateSpecToolPolicy({ ...worker, tool: 'Write', path: '/repo/src/other.ts' }),
    ).toMatchObject({ allowed: false });
    expect(evaluateSpecToolPolicy({ ...worker, tool: 'Bash' })).toMatchObject({ allowed: false });
  });

  it('recognizes path containment on both separators and the two allowed profiles', () => {
    expect(isPathWithin('C:\\repo\\src\\a.ts', 'C:/repo/src')).toBe(true);
    expect(isPathWithin('/repo/src/a.ts', '/repo/src/')).toBe(true);
    expect(isPathWithin('/repo/src-other/a.ts', '/repo/src')).toBe(false);
    expect(specAgentProfileAllowed('spec-worker')).toBe(true);
    expect(specAgentProfileAllowed('spec-verifier')).toBe(true);
    expect(specAgentProfileAllowed('coder')).toBe(false);
  });
});
