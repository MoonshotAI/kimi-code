import { describe, expect, it } from 'bun:test';

import { getShellPathBridge, type ShellPathBridge } from '#/_base/execEnv/shellPathBridge';
import {
  DEFAULT_WORKSPACE_ACCESS_POLICY,
  extendWorkspaceWithSkillRoots,
  isSensitiveFile,
  resolvePathAccess,
  resolvePathAccessPath,
} from '#/tool/path-access';
import { matchesPathRuleSubject } from '#/tool/rule-match';

describe('isSensitiveFile', () => {
  it('flags base .env files in any directory', () => {
    for (const path of ['.env', '/app/.env', 'project/.env']) {
      expect(isSensitiveFile(path), path).toBe(true);
    }
  });

  it('flags .env.<environment> variants', () => {
    for (const path of ['.env.local', '.env.production', '/app/.env.staging']) {
      expect(isSensitiveFile(path), path).toBe(true);
    }
  });

  it('flags cloud credential file locations', () => {
    for (const path of [
      '/home/user/.aws/credentials',
      '/home/user/.gcp/credentials',
      '.aws/credentials',
      '.gcp/credentials',
      'credentials',
    ]) {
      expect(isSensitiveFile(path), path).toBe(true);
    }
  });

  it('matches sensitive patterns case-insensitively on posix paths', () => {
    for (const path of [
      '.ENV',
      '/app/.Env.Local',
      '/home/user/.AWS/Credentials',
      '/home/user/.GCP/CREDENTIALS',
      '/home/user/.ssh/ID_RSA',
      '/home/user/.ssh/ID_ED25519.OLD',
    ]) {
      expect(isSensitiveFile(path), path).toBe(true);
    }
  });

  it('does not flag normal source / config files or env exemplars', () => {
    for (const path of [
      'app.py',
      'config.yml',
      'README.md',
      'package.json',
      'server.key.example',
      'id_rsa.pub',
      'credentials.json',
      '.envrc',
      'environment.py',
      '.env_example',
      '.env.example',
      '.ENV.EXAMPLE',
      '.env.sample',
      '.ENV.SAMPLE',
      '.env.template',
      '.ENV.TEMPLATE',
      '/app/.env.example',
      '/app/.ENV.EXAMPLE',
    ]) {
      expect(isSensitiveFile(path), path).toBe(false);
    }
  });

  it('matches SSH private key patterns in the .ssh directory', () => {
    for (const path of [
      '/home/user/.ssh/id_rsa',
      '/home/user/.ssh/id_ed25519',
      '/home/user/.ssh/id_ecdsa',
      '/home/user/.ssh/id_ed25519_sk',
      '/home/user/.ssh/id_ecdsa_sk',
      '.ssh/id_rsa',
      '/home/user/.ssh/id_rsa-backup',
      '.ssh/id_rsa.old',
    ]) {
      expect(isSensitiveFile(path), path).toBe(true);
    }
  });

  it('does not flag SSH public key files', () => {
    for (const path of [
      '/home/user/.ssh/id_rsa.pub',
      '/home/user/.ssh/id_ed25519.pub',
      '/home/user/.ssh/authorized_keys',
      '/home/user/.ssh/known_hosts',
    ]) {
      expect(isSensitiveFile(path), path).toBe(false);
    }
  });

  it('flags paths with mixed-case sensitive patterns on posix systems', () => {
    expect(isSensitiveFile('/home/user/.SSH/ID_RSA')).toBe(true);
    expect(isSensitiveFile('/home/user/.Ssh/Id_Ed25519')).toBe(true);
    expect(isSensitiveFile('/app/.Env.Production')).toBe(true);
  });

  it('rejects extremely long paths gracefully', () => {
    const longBase = '/'.repeat(10_000) + '.env';
    expect(isSensitiveFile(longBase)).toBe(true);
    const longSafe = '/'.repeat(10_000) + 'README.md';
    expect(isSensitiveFile(longSafe)).toBe(false);
  });

  it('handles paths with special characters like spaces and parentheses', () => {
    expect(isSensitiveFile('/home/user/my project/.env')).toBe(true);
    expect(isSensitiveFile('/home/user/project (copy)/config.yml')).toBe(false);
  });

  it('does not flag credentials with extra suffixes like (backup) in the path name', () => {
    expect(isSensitiveFile('/home/user/.aws/credentials_backup')).toBe(true);
    expect(isSensitiveFile('/home/user/.aws/credentials.bak')).toBe(true);
  });

  it('does not flag .gitignore or .gitattributes', () => {
    expect(isSensitiveFile('/repo/.gitignore')).toBe(false);
    expect(isSensitiveFile('/repo/.gitattributes')).toBe(false);
    expect(isSensitiveFile('.gitignore')).toBe(false);
  });
});

describe('extendWorkspaceWithSkillRoots', () => {
  const workspace = { workspaceDir: '/repo', additionalDirs: ['/extra'] };

  it('returns the workspace unchanged when there are no skill roots', () => {
    expect(extendWorkspaceWithSkillRoots(workspace, [])).toBe(workspace);
  });

  it('appends roots outside the workspace and existing additional dirs', () => {
    expect(extendWorkspaceWithSkillRoots(workspace, ['/home/user/.kimi-code/skills'])).toEqual({
      workspaceDir: '/repo',
      additionalDirs: ['/extra', '/home/user/.kimi-code/skills'],
    });
  });

  it('skips roots already inside the workspace dir or an additional dir', () => {
    expect(
      extendWorkspaceWithSkillRoots(workspace, ['/repo/.agents/skills', '/extra/skills']),
    ).toBe(workspace);
  });

  it('dedupes roots that repeat or nest inside a just-added root', () => {
    expect(extendWorkspaceWithSkillRoots(workspace, ['/skills', '/skills', '/skills/sub'])).toEqual(
      { workspaceDir: '/repo', additionalDirs: ['/extra', '/skills'] },
    );
  });

  it('compares case-insensitively on win32 path class', () => {
    expect(
      extendWorkspaceWithSkillRoots(
        { workspaceDir: 'C:/repo', additionalDirs: [] },
        ['c:/Repo/skills'],
        'win32',
      ).additionalDirs,
    ).toEqual([]);
  });

  it('handles a large number of skill roots without performance issues', () => {
    const manyRoots = Array.from({ length: 100 }, (_, i) => `/skills/root-${String(i)}`);
    const result = extendWorkspaceWithSkillRoots(workspace, manyRoots);
    expect(result.additionalDirs).toHaveLength(100 + 1);
    expect(result.additionalDirs[0]).toBe('/extra');
  });

  it('dedupes a root that is an exact match of the workspace dir', () => {
    const result = extendWorkspaceWithSkillRoots({ workspaceDir: '/repo', additionalDirs: [] }, [
      '/repo',
    ]);
    expect(result.additionalDirs).toEqual([]);
  });

  it('does not dedupe a root that is a parent of the workspace dir (parent dirs are not filtered)', () => {
    const result = extendWorkspaceWithSkillRoots(
      { workspaceDir: '/repo/sub', additionalDirs: [] as string[] },
      ['/repo'],
    );
    expect(result.additionalDirs).toEqual(['/repo']);
  });

  it('handles empty additionalDirs and empty skill roots', () => {
    const result = extendWorkspaceWithSkillRoots({ workspaceDir: '/repo', additionalDirs: [] }, []);
    expect(result.additionalDirs).toEqual([]);
  });
});

describe('resolvePathAccess shell path bridge', () => {
  const WIN_ENV = {
    pathClass: 'win32' as const,
    homeDir: 'C:\\Users\\test',
    osKind: 'Windows',
    shellName: 'bash' as const,
    shellPath: 'C:\\kimi-test-nonexistent\\Git\\bin\\bash.exe',
  };

  it('routes win32 file-tool paths through the shell path bridge', () => {
    const result = resolvePathAccessPath('/c/workspace/file.txt', {
      env: WIN_ENV,
      shellPathBridge: getShellPathBridge(WIN_ENV),
      workspace: { workspaceDir: 'C:\\workspace', additionalDirs: [] },
      operation: 'read',
    });
    expect(result).toBe('C:/workspace/file.txt');
  });

  it('passes root-relative POSIX paths through when cygpath is unavailable', () => {
    const result = resolvePathAccessPath('/tmp/scratch.txt', {
      env: WIN_ENV,
      shellPathBridge: getShellPathBridge(WIN_ENV),
      workspace: { workspaceDir: 'C:\\workspace', additionalDirs: [] },
      operation: 'read',
    });
    expect(result).toBe('/tmp/scratch.txt');
  });

  it('normalizes through an explicitly injected shell path bridge', () => {
    const bridge: ShellPathBridge = {
      toShellPath: (p) => p,
      fromShellPath: (p) => (p.startsWith('/tmp/') ? `C:/Temp/${p.slice('/tmp/'.length)}` : p),
    };
    const result = resolvePathAccess(
      '/tmp/notes.txt',
      'C:\\workspace',
      { workspaceDir: 'C:\\workspace', additionalDirs: [] },
      {
        operation: 'read',
        pathClass: 'win32',
        policy: DEFAULT_WORKSPACE_ACCESS_POLICY,
        shellPathBridge: bridge,
      },
    );
    expect(result).toEqual({ path: 'C:/Temp/notes.txt', outsideWorkspace: true });
  });
});

describe('resolvePathAccess shell path bridge on win32', () => {
  const WIN_ENV = {
    pathClass: 'win32' as const,
    homeDir: 'C:\\Users\\test',
    osKind: 'Windows',
    shellName: 'bash' as const,
    shellPath: 'C:\\kimi-test-nonexistent\\Git\\bin\\bash.exe',
  };

  it('routes win32 file-tool paths through the shell path bridge', () => {
    const result = resolvePathAccessPath('/c/workspace/file.txt', {
      env: WIN_ENV,
      workspace: { workspaceDir: 'C:\\workspace', additionalDirs: [] },
      operation: 'read',
    });
    expect(result).toBe('C:/workspace/file.txt');
  });

  it('passes root-relative POSIX paths through when cygpath is unavailable', () => {
    const result = resolvePathAccessPath('/tmp/scratch.txt', {
      env: WIN_ENV,
      workspace: { workspaceDir: 'C:\\workspace', additionalDirs: [] },
      operation: 'read',
    });
    expect(result).toBe('/tmp/scratch.txt');
  });

  it('normalizes through an explicitly injected shell path bridge', () => {
    const bridge: ShellPathBridge = {
      toShellPath: (p) => p,
      fromShellPath: (p) => (p.startsWith('/tmp/') ? `C:/Temp/${p.slice('/tmp/'.length)}` : p),
    };
    const result = resolvePathAccess(
      '/tmp/notes.txt',
      'C:\\workspace',
      { workspaceDir: 'C:\\workspace', additionalDirs: [] },
      {
        operation: 'read',
        pathClass: 'win32',
        policy: DEFAULT_WORKSPACE_ACCESS_POLICY,
        shellPathBridge: bridge,
      },
    );
    expect(result).toEqual({ path: 'C:/Temp/notes.txt', outsideWorkspace: true });
  });
});

describe('permission path rule case sensitivity', () => {
  it('matches posix subjects case-sensitively by default', () => {
    expect(
      matchesPathRuleSubject('/repo/secrets.env', '/repo/Secrets.env', {
        cwd: '/repo',
        pathClass: 'posix',
      }),
    ).toBe(false);
    expect(
      matchesPathRuleSubject('/repo/Secrets.env', '/repo/Secrets.env', {
        cwd: '/repo',
        pathClass: 'posix',
      }),
    ).toBe(true);
  });

  it('keeps win32 subjects case-insensitive by default', () => {
    expect(
      matchesPathRuleSubject('C:/repo/secrets.env', 'C:/repo/Secrets.env', {
        cwd: 'C:/repo',
        pathClass: 'win32',
      }),
    ).toBe(true);
  });

  it('honors an explicit caseInsensitivePaths override on posix', () => {
    expect(
      matchesPathRuleSubject('/repo/secrets.env', '/repo/Secrets.env', {
        cwd: '/repo',
        pathClass: 'posix',
        caseInsensitivePaths: true,
      }),
    ).toBe(true);
  });
});
