import { describe, expect, it } from 'vitest';

import { packageManagerCommand } from '#/utils/process/package-manager';

describe('packageManagerCommand', () => {
  it('starts the resolved file directly on macOS and Linux', () => {
    expect(packageManagerCommand('/usr/local/bin/npm', ['prefix', '-g'], 'linux')).toEqual({
      command: '/usr/local/bin/npm', args: ['prefix', '-g'], shell: false, cwd: undefined,
    });
  });

  it('starts a Windows .cmd through the shell, from its own folder instead of the workspace', () => {
    expect(packageManagerCommand('C:\\Program Files\\nodejs\\npm.cmd', ['prefix', '-g'], 'win32')).toEqual({
      command: '"C:\\Program Files\\nodejs\\npm.cmd" prefix -g', args: [], shell: true, cwd: 'C:\\Program Files\\nodejs',
    });
  });
});
