import { afterEach, describe, expect, it, vi } from 'vitest';

import { resolveAdditionalDirs, resolveLaunchPaths } from '#/cli/launch-paths';
import { resolveMentionDirectory } from '#/tui/components/editor/file-mention-provider';

function useHome(home: string): void {
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('paths given on the command line', () => {
  it('leaves a Windows home path for the engine to expand', () => {
    useHome('C:\\Users\\me');

    expect(resolveLaunchPaths({ agentFiles: ['~\\reviewer.md'], skillsDirs: ['~\\skills'] }, '/repo')).toEqual({
      agentFiles: ['~\\reviewer.md'],
      skillDirs: ['~\\skills'],
    });
    expect(resolveAdditionalDirs(['~\\shared'], '/repo')).toEqual(['~\\shared']);
    expect(resolveMentionDirectory('/repo', '~\\shared')).toBe('C:/Users/me/shared');
  });

  it('does not treat a backslash after ~ as the home directory on other systems', () => {
    useHome('/home/me');

    expect(resolveAdditionalDirs(['~\\shared'], '/repo')).not.toEqual(['~\\shared']);
    expect(resolveMentionDirectory('/repo', '~\\shared')).not.toContain('/home/me');
  });
});
