import { describe, expect, it, vi } from 'vitest';

import { e2eSteps, runSteps } from '../../../e2e/run.mjs';

describe('e2e runner spawn', () => {
  it('launches bun through process.execPath with no shell on Windows', () => {
    const steps = e2eSteps({ args: ['--no-build'], env: {}, platform: 'win32' });
    expect(steps).toHaveLength(1);
    expect(steps[0]!.command).toBe(process.execPath);
    expect(steps[0]!.args).toEqual(['x', '--bun', 'playwright', 'test', '-c', 'e2e']);

    const spawn = vi.fn(() => ({ status: 0 }));
    runSteps(steps, spawn as never);
    expect(spawn).toHaveBeenCalledTimes(1);
    const [command, args, options] = spawn.mock.calls[0] as unknown as [string, string[], { shell?: boolean; cwd?: string }];
    expect(command).toBe(process.execPath);
    expect(args).toEqual(['x', '--bun', 'playwright', 'test', '-c', 'e2e']);
    expect(options.shell).toBe(false);
  });

  it('never spawns a bare "bun" name that a shell would have to resolve', () => {
    const steps = e2eSteps({ args: [], env: {}, platform: 'win32' });
    expect(steps).toHaveLength(2);
    expect(steps[0]!.args).toEqual(['run', 'build']);
    for (const step of steps) expect(step.command).toBe(process.execPath);
  });

  it('keeps the xvfb wrapper on Linux and passes bun as an argument', () => {
    const steps = e2eSteps({ args: ['--no-build'], env: { npm_lifecycle_event: 'e2e:headless' }, platform: 'linux', xvfb: true });
    expect(steps).toHaveLength(1);
    expect(steps[0]!.command).toBe('xvfb-run');
    expect(steps[0]!.args).toContain(process.execPath);
    expect(steps[0]!.args).not.toContain('bun');
  });
});
