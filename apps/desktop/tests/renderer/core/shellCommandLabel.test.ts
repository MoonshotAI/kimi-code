import { describe, expect, it } from 'vitest';
import {
  bashCommandTextFromArg,
  parseShellCommandLabel,
  programFromBashArg,
  isBenignExitOne,
} from '../../../src/renderer/core/lib/shellCommandLabel';

describe('parseShellCommandLabel', () => {
  it.each([
    ['pnpm --filter app test', 'pnpm'],
    ['/usr/local/bin/pnpm build', 'pnpm'],
    ['bash -lc "pnpm test"', 'pnpm'],
    ['bash -lc \'pnpm test\'', 'pnpm'],
    ["/bin/zsh -lc 'cd /tmp/proj && git status'", 'git'],
    ['cmd /c "npm run build"', 'npm'],
    ['pwsh -NoProfile -Command "Get-ChildItem"', 'Get-ChildItem'],
    ['powershell -Command dir', 'dir'],
    ['FOO=bar BAZ="a b" rg foo', 'rg'],
    ['cd packages/app && NODE_ENV=test pnpm test', 'pnpm'],
    ['export FOO=1 && ./node_modules/.bin/vitest run', 'vitest'],
    ['env NODE_ENV=production npx -y tsc --noEmit', 'tsc'],
    ['pnpm exec eslint src', 'eslint'],
    ['yarn dlx prettier --check .', 'prettier'],
    ['node ./scripts/release-smoke/run.mjs', 'run'],
    ['sudo nice ls -la', 'ls'],
    ['C:\\tools\\git.exe status', 'git'],
  ])('extracts program from %s -> %s', (command, expected) => {
    expect(parseShellCommandLabel(command).program).toBe(expected);
  });

  it('captures cd target into cwd when present', () => {
    const label = parseShellCommandLabel('cd "/work/my repo" && pnpm install');
    expect(label.program).toBe('pnpm');
    expect(label.cwd).toBe('/work/my repo');
  });

  it('handles unclosed quotes and control characters without losing the program', () => {
    const label = parseShellCommandLabel('pnpm test "\u0007unfinished');
    expect(label.program).toBe('pnpm');
    expect(label.display).not.toContain('\u0007');
  });

  it('labels compound shell control blocks as shell', () => {
    const label = parseShellCommandLabel('for f in *.ts; do echo "$f"; done');
    expect(label.program).toBe('shell');
  });

  it('extracts command text from JSON tool args and ignores empty JSON', () => {
    expect(bashCommandTextFromArg('{"command":"pnpm test","cwd":"/repo"}')).toBe('pnpm test');
    expect(bashCommandTextFromArg('{"CommandLine":"git status"}')).toBe('git status');
    expect(bashCommandTextFromArg('{"cwd":"/repo"}')).toBe('');
    expect(bashCommandTextFromArg('plain command')).toBe('plain command');
    expect(programFromBashArg('{"command":"bash -lc \\"pnpm build\\""}')).toBe('pnpm');
  });
});

describe('isBenignExitOne', () => {
  it.each([
    ['git diff', ['Command failed with exit code: 1.'], true],
    ['bash -lc "git -C repo diff --stat"', ['Command failed with exit code: 1.'], true],
    ['git grep foo', ['Process exited with code 1'], true],
    ['rg pattern src', ['Command failed with exit code: 1.'], true],
    ['grep -r foo .', ['Command failed with exit code: 1'], true],
    ['diff a.txt b.txt', ['Command failed with exit code: 1.'], true],
    ['test -f missing', ['Command failed with exit code: 1.'], true],
    ['git status', ['Command failed with exit code: 1.'], false],
    ['ls missing', ['Command failed with exit code: 1.'], false],
    ['rg pattern src', ['Command failed with exit code: 2.'], false],
    ['rg pattern src', ['Command failed with exit code: 1.', 'command not found'], false],
    ['git diff', ['fatal: not a git repository', 'Command failed with exit code: 1.'], false],
    ['grep foo', ['grep: x: Permission denied', 'Command failed with exit code: 1'], false],
    ['grep foo', ['normal text output without exit code line'], false],
  ])('classifies %s with %j as %s', (cmd, out, expected) => {
    expect(isBenignExitOne(cmd, out)).toBe(expected);
  });
});
