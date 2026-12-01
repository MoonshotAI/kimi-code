import { describe, expect, it } from 'vitest';
import { helloWorldRunSubcommand } from '../src/lib/helloWorldCommand';

describe('helloWorldRunSubcommand', () => {
  it('recognises the run subcommands in both spellings', () => {
    expect(helloWorldRunSubcommand('status')).toEqual({ kind: 'status' });
    expect(helloWorldRunSubcommand('STATUS')).toEqual({ kind: 'status' });
    expect(helloWorldRunSubcommand('next')).toEqual({ kind: 'stage', arg: 'next' });
    expect(helloWorldRunSubcommand('stage design')).toEqual({ kind: 'stage', arg: 'design' });
    expect(helloWorldRunSubcommand('phase design')).toEqual({ kind: 'stage', arg: 'design' });
    expect(helloWorldRunSubcommand('stage')).toEqual({ kind: 'stage', arg: '' });
    expect(helloWorldRunSubcommand('waive tests-green')).toEqual({ kind: 'waive', arg: 'tests-green' });
    expect(helloWorldRunSubcommand('skip tests-green')).toEqual({ kind: 'waive', arg: 'tests-green' });
    expect(helloWorldRunSubcommand('waive')).toEqual({ kind: 'waive', arg: '' });
  });

  it('treats anything else as a task to start', () => {
    for (const task of ['ship the release', 'statuses of the build', 'staged rollout', 'onboarding flow', 'on', 'off']) {
      expect(helloWorldRunSubcommand(task)).toBeUndefined();
    }
  });
});
