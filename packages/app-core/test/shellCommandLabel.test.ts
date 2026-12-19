import { describe, expect, it } from 'vitest';
import { parseShellCommandLabel } from '../src/lib/shellCommandLabel';

describe('parseShellCommandLabel', () => {
  it.each([
    {
      name: 'unix login shell wrapper with leading cd',
      input: 'bash -lc "cd /Users/me/Developer/acme-web && pnpm exec vitest run --reporter=agent packages/core"',
      display: 'pnpm exec vitest run --reporter=agent packages/core',
      program: 'vitest',
      cwd: '/Users/me/Developer/acme-web',
      argsPreview: 'run --reporter=agent packages/core',
    },
    {
      name: 'single-quoted sh wrapper',
      input: "sh -c 'git status --short --branch'",
      display: 'git status --short --branch',
      program: 'git',
      cwd: '',
      argsPreview: 'status --short --branch',
    },
    {
      name: 'inline environment assignments',
      input: 'CI=1 NODE_ENV=test pnpm test',
      display: 'pnpm test',
      program: 'pnpm',
      cwd: '',
      argsPreview: 'test',
    },
    {
      name: 'npx binary resolution',
      input: 'npx tsc --noEmit',
      display: 'npx tsc --noEmit',
      program: 'tsc',
      cwd: '',
      argsPreview: '--noEmit',
    },
    {
      name: 'windows cmd wrapper and executable extension',
      input: 'cmd.exe /c "C:\\tools\\git.exe status"',
      display: 'C:\\tools\\git.exe status',
      program: 'git',
      cwd: '',
      argsPreview: 'status',
    },
    {
      name: 'powershell command wrapper',
      input: 'pwsh -NoProfile -Command "node C:\\scripts\\build.mjs --prod"',
      display: 'node C:\\scripts\\build.mjs --prod',
      program: 'build',
      cwd: '',
      argsPreview: '--prod',
    },
    {
      name: 'compound loop collapses to shell program without args preview',
      input: 'CI=1 bash -c \'for d in packages/app packages/core packages/web; do echo "== $d" && pnpm --filter "$d" run lint; done\'',
      display: 'for d in packages/app packages/core packages/web; do echo "== $d" && pnpm --filter "$d" run lint; done',
      program: 'shell',
      cwd: '',
      argsPreview: '',
    },
  ])('$name', ({ input, display, program, cwd, argsPreview }) => {
    const parsed = parseShellCommandLabel(input);
    expect(parsed.display).toBe(display);
    expect(parsed.program).toBe(program);
    expect(parsed.cwd).toBe(cwd);
    expect(parsed.argsPreview).toBe(argsPreview);
    expect(parsed.raw).toBe(input);
  });

  it('keeps wrappers with unbalanced quotes intact', () => {
    const input = 'bash -lc "echo "unterminated';
    expect(parseShellCommandLabel(input).display).toBe(input);
  });

  it('renders invisible control characters as visible control pictures', () => {
    expect(parseShellCommandLabel('printf "\u001b[31mred"').display).toContain('␛');
  });

  it('returns empty fields for empty input', () => {
    expect(parseShellCommandLabel('   ')).toEqual({ raw: '', display: '', program: '', argsPreview: '', cwd: '' });
  });
});
