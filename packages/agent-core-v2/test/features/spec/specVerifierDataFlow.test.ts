import { describe, expect, it } from 'bun:test';

import { attachTaskDataFlow } from '#/features/spec/run/specVerifierDataFlow';
import { buildSpecVerificationPrompt } from '#/features/spec/run/specVerificationPrompt';
import { isSpecVerifierCommandAllowed } from '#/features/spec/run/specVerifierCommandGuard';
import type { SpecData } from '#/features/spec/spec';
import type { SpecVerificationItem } from '#/features/spec/run/specVerifier';

const ITEMS: readonly SpecVerificationItem[] = [
  { id: 'R1', kind: 'requirement', ok: true, evidence: 'requirement evidence' },
  { id: 'T1', kind: 'task', ok: true, evidence: 'task evidence' },
];

const TASKS = [
  '### T1',
  '- Covers: R1',
  '- Verify: bun test test/a.test.ts',
  '- Pass: assertions pass',
  '- Evidence: test/a.test.ts',
  '- Report: § T1',
  '- Target-Files: src/a.ts',
  '- Target-Tests: test/a.test.ts',
  '- Test-Command: bun test test/a.test.ts',
  '- Data-Flow: input -> output',
  '- Target-Symbol: a',
  '- State-Transitions: PENDING -> DONE',
  '- Edge-Cases: empty, invalid',
].join('\n');

const SPEC: SpecData = {
  id: 'spec-a',
  dir: '/repo/specs/spec-a',
  files: {
    'requirements.md': '### R1\nRequirement\n',
    'design.md': '## Design\n',
    'tasks.md': TASKS,
  },
  progress: '',
  missing: [],
  complete: true,
  stage: 'implement',
};

describe('spec verifier data flow', () => {
  it('attaches Data-Flow to task items and leaves requirements alone', () => {
    const items = attachTaskDataFlow(ITEMS, TASKS);
    expect(items[0]?.dataFlow).toBeUndefined();
    expect(items[1]?.dataFlow).toBe('input -> output');
  });

  it('puts the structured fields in the verifier prompt', () => {
    const prompt = buildSpecVerificationPrompt({
      spec: SPEC,
      round: 1,
      acceptanceReport: 'report',
      requirementIds: ['R1'],
      taskIds: ['T1'],
    });
    expect(prompt).toContain('"dataFlow"');
    expect(prompt).toContain('"fileLine"');
    expect(prompt).toContain('"taskId"');
  });
});

describe('spec verifier command guard', () => {
  it('allows the documented read-only commands', () => {
    for (const command of [
      'bun test test/a.test.ts',
      'bun run check:lint',
      'tsc --noEmit',
      'vitest run test/a.test.ts',
      'git status --short',
      'cd packages/agent-core-v2 && bun test test/a.test.ts',
    ]) {
      expect(isSpecVerifierCommandAllowed(command, '/repo')).toEqual({ allowed: true });
    }
  });

  it('rejects shell escapes, writes and absolute paths outside the workspace', () => {
    for (const command of [
      'bun -e "process.exit(0)"',
      'node -e "process.exit(0)"',
      'echo x > file',
      'rm -rf dist',
      'git commit -m x',
      'cd /tmp && bun test',
      'bun test /tmp/a.test.ts',
    ]) {
      expect(isSpecVerifierCommandAllowed(command, '/repo').allowed).toBe(false);
    }
  });
});
