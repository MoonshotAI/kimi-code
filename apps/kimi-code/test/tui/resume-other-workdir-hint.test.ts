import { describe, expect, it } from 'bun:test';

import { resumeOtherWorkDirCommand } from '#/tui/kimi-tui';
import { quoteShellArg } from '#/utils/shell-quote';

function quotingThrows(value: string): boolean {
  try {
    quoteShellArg(value);
    return false;
  } catch {
    return true;
  }
}

describe('resumeOtherWorkDirCommand', () => {
  it('never throws for a value the shell quoter rejects', () => {
    expect(() => resumeOtherWorkDirCommand('C:\\proj"ect', 'ses-1')).not.toThrow();
    expect(() => resumeOtherWorkDirCommand('/tmp/proj', 'ses"1')).not.toThrow();
  });

  it('returns undefined instead of crashing when a value cannot be quoted', () => {
    const workDir = 'C:\\proj"ect';
    const command = resumeOtherWorkDirCommand(workDir, 'ses-1');
    if (quotingThrows(workDir)) {
      expect(command).toBeUndefined();
    } else {
      expect(command).toContain('kimi --resume');
    }
  });

  it('builds the quoted resume command for ordinary values', () => {
    const command = resumeOtherWorkDirCommand('/tmp/proj', 'ses-1');
    expect(command).toBe(
      `cd ${quoteShellArg('/tmp/proj')} && kimi --resume ${quoteShellArg('ses-1')}`,
    );
  });
});
