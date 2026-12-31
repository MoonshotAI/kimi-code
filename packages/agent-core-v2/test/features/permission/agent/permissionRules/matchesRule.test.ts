import { HostFsError, OsFsErrors } from '#/os/interface/hostFsErrors';
import { describe, expect, it } from 'vitest';

import type { Environment } from '#/environment/environment';
import { deniedPathMatcher, deniedSearchResults, pathRuleArgs, realPathContext } from '#/features/permission/agent/permissionRules/deniedPaths';
import type { PermissionRule } from '#/features/permission/agent/permissionRules/permissionRules';
import {
  matchPermissionRule,
  parsePattern,
} from '#/features/permission/agent/permissionRules/matchesRule';
import type { PermissionRuleMatchExecution } from '#/features/permission/agent/permissionRules/matchesRule';
import {
  matchesGlobRuleSubject,
  matchesPathRuleSubject,
  type RealPathContext,
} from '#/tool/rule-match';

function rule(pattern: string): PermissionRule {
  return { decision: 'allow', scope: 'user', pattern };
}

const noArgs: PermissionRuleMatchExecution = {};
const matchAll: PermissionRuleMatchExecution = {
  matchesRule: () => true,
};
const matchNone: PermissionRuleMatchExecution = {
  matchesRule: () => false,
};

describe('permissionRules/parsePattern', () => {
  it('parses a bare tool name', () => {
    expect(parsePattern('bash')).toEqual({ toolName: 'bash' });
  });

  it('trims whitespace', () => {
    expect(parsePattern('  read  ')).toEqual({ toolName: 'read' });
  });

  it('parses tool(args)', () => {
    expect(parsePattern('bash(src/**)')).toEqual({
      toolName: 'bash',
      argPattern: 'src/**',
    });
  });

  it('treats empty parens as tool-name-only', () => {
    expect(parsePattern('bash()')).toEqual({ toolName: 'bash' });
  });

  it('throws on empty string', () => {
    expect(() => parsePattern('')).toThrow(/empty/);
  });

  it('throws on missing closing paren', () => {
    expect(() => parsePattern('bash(src')).toThrow(/missing closing paren/);
  });

  it('throws on empty tool name', () => {
    expect(() => parsePattern('(src)')).toThrow(/empty tool name/);
  });
});

describe('permissionRules/matchPermissionRule', () => {
  it('matches by tool name only when pattern has no args', () => {
    expect(matchPermissionRule({ rule: rule('bash'), toolName: 'bash', execution: noArgs }))
      .toMatchObject({ strategy: 'tool_name_only', hasRuleArgs: false });
  });

  it('returns undefined when tool name does not match', () => {
    expect(
      matchPermissionRule({ rule: rule('bash'), toolName: 'read', execution: noArgs }),
    ).toBeUndefined();
  });

  it('supports glob tool patterns', () => {
    expect(
      matchPermissionRule({ rule: rule('mcp__*'), toolName: 'mcp__search', execution: noArgs }),
    ).toMatchObject({ strategy: 'tool_name_only' });
  });

  it('delegates arg matching to execution.matchesRule', () => {
    expect(
      matchPermissionRule({
        rule: rule('bash(src/**)'),
        toolName: 'bash',
        execution: matchAll,
      }),
    ).toMatchObject({ strategy: 'matches_rule', hasRuleArgs: true });

    expect(
      matchPermissionRule({
        rule: rule('bash(src/**)'),
        toolName: 'bash',
        execution: matchNone,
      }),
    ).toBeUndefined();
  });

  it('returns undefined for an unparseable rule pattern', () => {
    expect(
      matchPermissionRule({ rule: rule('('), toolName: 'bash', execution: noArgs }),
    ).toBeUndefined();
  });

  it('matches rules against tool-specific argument fields through execution matchers', () => {
    expect(matches(rule('Bash(git *)'), 'Bash', {
      matchesRule: (ruleArgs) => matchesGlobRuleSubject(ruleArgs, 'git status'),
    })).toBe(true);
    expect(matches(rule('Bash(git *)'), 'Bash', {
      matchesRule: (ruleArgs) => matchesGlobRuleSubject(ruleArgs, 'npm test'),
    })).toBe(false);
    expect(matches(rule('Read(/etc/**)'), 'Read', {
      matchesRule: (ruleArgs) => matchesPathRuleSubject(ruleArgs, '/etc/passwd'),
    })).toBe(true);
    expect(matches(rule('Edit(!./src/**)'), 'Edit', {
      matchesRule: (ruleArgs) =>
        matchesPathRuleSubject(ruleArgs, '/workspace/README.md', {
          cwd: '/workspace',
          pathClass: 'posix',
        }),
    })).toBe(true);
    expect(matches(rule('Edit(!./src/**)'), 'Edit', {
      matchesRule: (ruleArgs) =>
        matchesPathRuleSubject(ruleArgs, '/workspace/src/a.ts', {
          cwd: '/workspace',
          pathClass: 'posix',
        }),
    })).toBe(false);
    expect(matches(rule('Agent(review-*)'), 'Agent', {
      matchesRule: (ruleArgs) => matchesGlobRuleSubject(ruleArgs, 'review-code'),
    })).toBe(true);
    expect(matches(rule('mcp__github__*'), 'mcp__github__list_issues', noArgs)).toBe(true);
    expect(matches(rule('Bash(git *)'), 'Bash', {
      matchesRule: (ruleArgs) => matchesGlobRuleSubject(ruleArgs, '42'),
    })).toBe(false);
    expect(matches(rule('Bad(unclosed'), 'Bad', noArgs)).toBe(false);
  });

  it('does not match rule arguments without an execution matcher', () => {
    expect(matches(rule('Custom("query":"a.b")'), 'Custom', noArgs)).toBe(false);
    expect(matches(rule('Bash("command":"git status")'), 'Bash', noArgs)).toBe(false);
    expect(matches(rule('Bash(^git status$)'), 'Bash', noArgs)).toBe(false);
    expect(matches(rule('Read([invalid'), 'Read', noArgs)).toBe(false);
    expect(matches(rule('AgentSwarm(swarm)'), 'AgentSwarm', noArgs)).toBe(false);
  });

  it('matches path rule subjects case-insensitively', () => {
    expect(matches(rule('Edit(/repo/secrets.env)'), 'Edit', {
      matchesRule: (ruleArgs) =>
        matchesPathRuleSubject(ruleArgs, '/repo/Secrets.env', {
          cwd: '/repo',
          pathClass: 'posix',
        }),
    })).toBe(true);
    expect(matches(rule('Edit(/repo/Sub/**)'), 'Edit', {
      matchesRule: (ruleArgs) =>
        matchesPathRuleSubject(ruleArgs, '/repo/sub/a.ts', {
          cwd: '/repo',
          pathClass: 'posix',
        }),
    })).toBe(true);
  });
});

describe('permissionRules/dotfiles', () => {
  const read = (path: string): PermissionRuleMatchExecution => ({
    matchesRule: (ruleArgs, decision) =>
      matchesPathRuleSubject(ruleArgs, `/repo/${path}`, { cwd: '/repo', pathClass: 'posix' }, decision),
  });
  const hits = (decision: PermissionRule['decision'], args: string, path: string) =>
    matches({ decision, scope: 'user', pattern: `Read(${args})` }, 'Read', read(path));

  it.each([
    ['secrets/**', 'secrets/.token'],
    ['secrets/**', 'secrets/.hidden/c.txt'],
    ['secrets/*', 'secrets/.token'],
    ['**', '.github/workflows/ci.yml'],
    ['**/*.pem', '.certs/a.pem'],
  ])('%s covers %s when it denies or asks, but does not start allowing it', (args, path) => {
    expect(hits('deny', args, path)).toBe(true);
    expect(hits('ask', args, path)).toBe(true);
    expect(hits('allow', args, path)).toBe(false);
  });

  it('an allow rule with an exception does not allow dotfiles inside the exception', () => {
    expect(hits('allow', '!secrets/**', 'src/a.ts')).toBe(true);
    expect(hits('allow', '!secrets/**', 'secrets/a.txt')).toBe(false);
    expect(hits('allow', '!secrets/**', 'secrets/.token')).toBe(false);
  });

  it('a deny rule with an exception keeps denying dotfiles inside the exception', () => {
    expect(hits('deny', '!src/**', 'src/a.ts')).toBe(false);
    expect(hits('deny', '!src/**', 'src/.eslintrc')).toBe(true);
  });

  it.each([['secrets/**', '.secrets/a.txt'], ['secrets/**', 'src/.eslintrc'], ['*.pem', 'certs/.a.pem']])(
    'deny %s leaves %s alone', (args, path) => { expect(hits('deny', args, path)).toBe(false); },
  );
});

describe('permissionRules/linkedPaths', () => {
  const linked = {
    path: 'C:\\work\\app\\link\\.token',
    cwd: 'C:\\work\\app',
    real: {
      unresolved: false,
      paths: ['D:\\data\\app\\secrets\\.token'],
      linkedRoots: [{ path: 'C:\\work\\app', realPath: 'D:\\data\\app' }],
    },
  };
  const hits = (decision: PermissionRule['decision'], args: string, real: Partial<RealPathContext> = {}) =>
    matches({ decision, scope: 'user', pattern: `Read(${args})` }, 'Read', {
      matchesRule: (ruleArgs, ruleDecision) => matchesPathRuleSubject(ruleArgs, linked.path, { cwd: linked.cwd, pathClass: 'win32', homeDir: 'C:\\Users\\me', real: { ...linked.real, ...real } }, ruleDecision),
    });

  it.each(['secrets/**', 'secrets\\**', 'SECRETS/*', './secrets/**', 'C:/work/app/secrets/**', 'c:/Work/app/secrets/**', 'D:/data/app/secrets/**', 'link/**', '!src/**'])(
    'denies and asks about a Windows path whose target %s covers', (args) => {
      expect(hits('deny', args)).toBe(true);
      expect(hits('ask', args)).toBe(true);
    },
  );

  it.each(['secrets/**', 'D:/data/app/secrets/**'])('does not allow a Windows path because %s covers its target', (args) => {
    expect(hits('allow', args)).toBe(false);
  });

  it.each(['src/**', 'D:/data/app/src/**', 'data/**'])('leaves a Windows path alone when %s covers neither name', (args) => {
    expect(hits('deny', args)).toBe(false);
  });

  it.each([['notes.txt', false], ['.token', true]])('deny !** on the Windows path of %s gives %s', (name, denied) => {
    expect(matchesPathRuleSubject('!**', `C:/work/app/link/${name}`, { cwd: linked.cwd, pathClass: 'win32' }, 'deny')).toBe(denied);
  });

  it('denies a path whose link target cannot be told, but never allows it for that', () => {
    expect(hits('deny', 'other/**', { unresolved: true })).toBe(true);
    expect(hits('ask', 'other/**', { unresolved: true })).toBe(true);
    expect(hits('allow', 'other/**', { unresolved: true })).toBe(false);
  });
});

describe('permissionRules/deniedPathMatcher', () => {
  const root = 'C:/work/app/link';
  const scope = { workspaceDir: 'C:\\work\\app', pathClass: 'win32' } as const;
  const real = { paths: ['D:\\data\\app\\secrets'], linkedRoots: [{ path: 'C:\\work\\app', realPath: 'D:\\data\\app' }], unresolved: false };

  it.each(['secrets/**', 'secrets\\**', 'secrets/.keys/*', 'D:/data/app/secrets/**', 'link/**'])('leaves out Windows search results that %s covers', (args) => {
    expect(deniedPathMatcher(['other/**', args], root, scope, real)('C:/work/app/link/.keys/a.pem')).toBe(true);
  });

  it('keeps other results', () => {
    expect(deniedPathMatcher(['secrets/.keys/**'], root, scope, real)('C:/work/app/link/readme.md')).toBe(false);
  });

  it('keeps rules apart when it checks many at once', () => {
    const denied = deniedPathMatcher(['(a)\\1/**', '(b)\\1/**', 'c|d/*', '!{src,docs}/**'], '/repo', { workspaceDir: '/repo', pathClass: 'posix' });
    expect(denied('/repo/src/a.ts')).toBe(false);
    expect(denied('/repo/docs/.hidden')).toBe(true);
    expect(denied('/repo/lib/a.ts')).toBe(true);
  });

  it('handles thousands of rules', () => {
    const rules = Array.from({ length: 5000 }, (_, index) => `**/private${String(index)}/*.{pem,key}`);
    const denied = deniedPathMatcher(rules, '/repo', { workspaceDir: '/repo', pathClass: 'posix' });
    expect(denied('/repo/a/private4999/x.pem')).toBe(true);
    expect(denied('/repo/a/private5000/x.pem')).toBe(false);
  });

  it('covers names with a line break without widening exceptions', () => {
    const covers = (args: string, decision: 'deny' | 'allow') => matchesPathRuleSubject(args, '/repo/secrets/a\nb', { cwd: '/repo', pathClass: 'posix' }, decision);
    expect(covers('secrets/**', 'deny')).toBe(true);
    expect(covers('!secrets/**', 'deny')).toBe(true);
    expect(covers('secrets/**', 'allow')).toBe(false);
  });

  it('keeps references to groups inside their own pattern', () => {
    expect(matchesGlobRuleSubject('./(a)(b)\\2', 'abb', 'deny')).toBe(true);
    expect(matchesGlobRuleSubject('./(a)(b)\\2', 'ab', 'deny')).toBe(false);
    expect(matchesGlobRuleSubject('./(?<name>a)*', 'abc', 'deny')).toBe(true);
  });

  it('only uses rules with a path that deny one of the tools', () => {
    const rules: PermissionRule[] = ['Read', 'Read()', 'Write(w/**)', 'Read(r/**)', 'Glob(g/**)', 'R*(any/**)'].map((pattern) => ({ decision: 'deny', scope: 'user', pattern }));
    const others: PermissionRule[] = (['ask', 'allow'] as const).map((decision) => ({ decision, scope: 'user', pattern: `Read(${decision}/**)` }));
    expect(pathRuleArgs([...rules, ...others], ['Read', 'Glob'], ['deny'])).toEqual(['r/**', 'g/**', 'any/**']);
  });
});

describe('permissionRules/realPathContext', () => {
  const scope = { workspaceDir: '/repo', pathClass: 'posix' } as const;
  const numbers: Record<string, number> = { '/': 1, '/repo': 2, '/repo/secrets': 3, '/repo/secrets/key': 4, '/mnt': 5, '/mnt/copy': 3, '/mnt/copy/key': 4, '/mnt/disk': 6, '/mnt/disk/repo': 2, '/mnt/disk/repo/secrets': 3, '/mnt/disk/repo/secrets/key': 4, '/mnt/other': 7 };
  const stat = (path: string) => (numbers[path] === undefined
    ? Promise.reject(new HostFsError(OsFsErrors.codes.OS_FS_NOT_FOUND, path))
    : Promise.resolve({ isFile: false, isDirectory: true, size: 0, dev: 1, ino: numbers[path] }));
  const environment = { fs: { stat, lstat: stat, realpath: async (path: string) => path } } as unknown as Environment;
  const denied = async (path: string) => matchesPathRuleSubject('secrets/**', path, {
    cwd: '/repo', pathClass: 'posix', real: await realPathContext(environment, path, scope, ['secrets/**']),
  }, 'deny');

  it('recognizes a protected folder that is also mounted somewhere else', async () => {
    expect(await denied('/mnt/copy/key')).toBe(true);
    expect(await denied('/mnt/copy/new')).toBe(true);
    expect(await denied('/mnt/disk/repo/secrets/key')).toBe(true);
    expect(await denied('/mnt/other/key')).toBe(false);
  });

  const numbered = (numberOf: (path: string) => number | undefined) => {
    const statOf = (path: string) => (numberOf(path) === undefined
      ? Promise.reject(new HostFsError(OsFsErrors.codes.OS_FS_NOT_FOUND, path))
      : Promise.resolve({ isFile: false, isDirectory: true, size: 0, dev: path === '/' ? 0 : 1, ino: numberOf(path) }));
    return { fs: { stat: statOf, lstat: statOf, realpath: async (path: string) => path } } as unknown as Environment;
  };

  it.each(['/', '/repo'])('goes by paths where every file from %s down has the same number', async (top) => {
    const sameNumbers = numbered((path) => (path.startsWith(top) ? 9 : 1));
    const answers = await Promise.all(['/repo/src/key', '/repo/src/secrets/key', '/repo/secrets/key'].map(async (path) => matchesPathRuleSubject('secrets/**', path, {
      cwd: '/repo', pathClass: 'posix', real: await realPathContext(sameNumbers, path, scope, ['secrets/**']),
    }, 'deny')));
    expect(answers).toEqual([false, false, true]);
  });

  it.each(['/', '/System', '/System/Volumes', '/System/Volumes/Data'])('recognizes it in a search that starts at %s on macOS', async (start) => {
    const data = '/System/Volumes/Data';
    const inRepo: Record<string, number> = { '/repo': 2, '/repo/secrets': 3 };
    const mac = numbered((path) => ({ '/': 1, '/System': 5, '/System/Volumes': 6, [data]: 7 })[path] ?? inRepo[path.replace(data, '')]);
    const isDenied = await deniedSearchResults(mac, [{ decision: 'deny', scope: 'user', pattern: 'Read(secrets/**)' }], ['Read'], start, scope);
    expect(isDenied!(`${data}/repo/secrets/key`)).toBe(true);
    expect(isDenied!(`${data}/repo/open`)).toBe(false);
  });

  it('recognizes it in a search that starts above the mounted project', async () => {
    const isDenied = await deniedSearchResults(environment, [{ decision: 'deny', scope: 'user', pattern: 'Read(secrets/**)' }], ['Read'], '/mnt/disk', scope);
    expect(isDenied!('/mnt/disk/repo/secrets/key')).toBe(true);
    expect(isDenied!('/mnt/disk/repo/open')).toBe(false);
  });
});

describe('permissionRules/spellings', () => {
  const covers = (decision: PermissionRule['decision'], args: string, path: string, pathClass: 'posix' | 'win32' = 'posix') =>
    matchesPathRuleSubject(args, path, { cwd: pathClass === 'win32' ? 'C:/repo' : '/repo', pathClass }, decision);
  const composed = 'cl\u00E9s', decomposed = composed.normalize('NFD');

  it.each([[composed, decomposed], [decomposed, composed], ['\u304C', '\u304B\u3099'], ['\uD55C', '\uD55C'.normalize('NFD')]])('denies and asks across Unicode forms: %j and %j', (inRule, onDisk) => {
    for (const decision of ['deny', 'ask'] as const) {
      expect(covers(decision, `${inRule}/**`, `/repo/${onDisk}/a.txt`)).toBe(true);
      expect(matchesGlobRuleSubject(`cat ${inRule}*`, `cat ${onDisk}.txt`, decision)).toBe(true);
    }
    expect(covers('allow', `${inRule}/**`, `/repo/${onDisk}/a.txt`)).toBe(false);
    expect(covers('allow', `!${inRule}/**`, `/repo/${onDisk}/a.txt`)).toBe(false);
  });

  it.each(['C:/repo/a.txt::$DATA', 'C:/repo/a.txt:stream', 'C:\\repo\\a.txt.', 'C:/repo/a.txt ', 'C:/repo./a.txt', '\\\\?\\C:\\repo\\a.txt', '\\\\.\\C:\\repo\\a.txt'])('denies the Windows spelling %s of a file', (path) => {
    expect(covers('deny', 'a.txt', path, 'win32')).toBe(true);
    expect(covers('allow', 'a.txt', path, 'win32')).toBe(false);
  });
});

function matches(
  permissionRule: PermissionRule,
  toolName: string,
  execution: PermissionRuleMatchExecution,
): boolean {
  return matchPermissionRule({ rule: permissionRule, toolName, execution }) !== undefined;
}
