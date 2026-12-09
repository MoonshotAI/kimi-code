import { describe, expect, it, mock } from 'bun:test';

import { runSpecTestBaseline } from '#/features/spec/specTestBaseline';

describe('spec test baseline', () => {
  it('blocks when environment.process is missing', async () => {
    const result = await runSpecTestBaseline(
      { acquireWhenReady: () => Promise.resolve({ environment: { available: true } }) },
      'bun test a.test.ts',
    );
    expect(result.status).toBe('BLOCKED');
    expect(result.error).toContain('environment.process is missing');
  });

  it('blocks when environment acquisition throws', async () => {
    const result = await runSpecTestBaseline(
      { acquireWhenReady: () => Promise.reject(new Error('no sandbox')) },
      'bun test a.test.ts',
    );
    expect(result.status).toBe('BLOCKED');
    expect(result.error).toContain('no sandbox');
  });

  it('blocks when the environment is unavailable', async () => {
    const result = await runSpecTestBaseline(
      {
        acquireWhenReady: () =>
          Promise.resolve({ environment: { available: false, process: { run: () => Promise.resolve({ exitCode: 0, stdout: '', stderr: '' }) } } }),
      },
      'bun test a.test.ts',
    );
    expect(result.status).toBe('BLOCKED');
    expect(result.error).toBe('environment is unavailable');
  });

  it('returns RED for a failing Test-Command and GREEN for a passing one', async () => {
    const redRelease = mock<() => void>();
    const redDeps = {
      acquireWhenReady: () =>
        Promise.resolve({
          environment: {
            available: true,
            process: {
              run: () =>
                Promise.resolve({ exitCode: 1, stdout: '', stderr: 'assertion failed' }),
            },
          },
          release: redRelease,
        }),
    };
    const red = await runSpecTestBaseline(redDeps, 'bun test red.test.ts');
    expect(red).toMatchObject({ status: 'RED', exitCode: 1, output: 'assertion failed' });
    expect(redRelease).toHaveBeenCalledTimes(1);

    const greenRelease = mock<() => void>();
    const greenDeps = {
      acquireWhenReady: () =>
        Promise.resolve({
          environment: {
            available: true,
            process: {
              run: () => Promise.resolve({ exitCode: 0, stdout: 'ok', stderr: '' }),
            },
          },
          release: greenRelease,
        }),
    };
    const green = await runSpecTestBaseline(greenDeps, 'bun test green.test.ts');
    expect(green).toMatchObject({ status: 'GREEN', exitCode: 0, output: 'ok' });
    expect(greenRelease).toHaveBeenCalledTimes(1);
  });
});
