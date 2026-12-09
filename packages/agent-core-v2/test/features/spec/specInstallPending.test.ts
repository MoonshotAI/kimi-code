import { describe, expect, it, mock } from 'bun:test';

import { SpecRequestInstallTool } from '#/features/spec/tools/spec-request-install/specRequestInstallTool';
import { installResultIssue } from '#/features/spec/specInstallResult';

describe('spec install pending', () => {
  it('blocks the run with install_pending', async () => {
    const block = mock<(kind: string, reason: string) => Promise<void>>(() => Promise.resolve());
    const tool = new SpecRequestInstallTool({ block } as never);
    const execution = tool.resolveExecution({ reason: 'install the build' }) as {
      execute: (context: never) => Promise<{ output: string }>;
    };
    const result = await execution.execute({} as never);
    expect(block).toHaveBeenCalledWith('install_pending', 'install the build');
    expect(result.output).toContain('install_pending');
  });

  it('validates the install result SHA pair, version and installer exit', () => {
    expect(installResultIssue(null)).toBe('install result is not an object');
    expect(installResultIssue({ builtSha256: 'a', installedSha256: 'b', version: '1', installerExitCode: 0 })).toBe(
      'builtSha256 and installedSha256 differ',
    );
    expect(installResultIssue({ builtSha256: 'a', installedSha256: 'a', version: '', installerExitCode: 0 })).toBe(
      'install result has no version',
    );
    expect(installResultIssue({ builtSha256: 'a', installedSha256: 'a', version: '1', installerExitCode: 1 })).toBe(
      'desktop installer did not exit 0',
    );
    expect(installResultIssue({ builtSha256: 'a', installedSha256: 'a', version: '1', installerExitCode: 0 })).toBe(
      undefined,
    );
  });
});
