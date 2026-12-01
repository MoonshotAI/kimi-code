import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const scriptsDir = fileURLToPath(new URL('../../../scripts/ci/', import.meta.url));
const setupPath = path.join(scriptsDir, 'macos-sign-setup.sh');
const cleanupPath = path.join(scriptsDir, 'macos-sign-cleanup.sh');
const packagingPath = fileURLToPath(new URL('../../../scripts/package-local-macos.sh', import.meta.url));
const gitignorePath = fileURLToPath(new URL('../../../../../.gitignore', import.meta.url));

const setupSource = fs.readFileSync(setupPath, 'utf8');
const cleanupSource = fs.readFileSync(cleanupPath, 'utf8');
const packagingSource = fs.readFileSync(packagingPath, 'utf8');

function findBash(): string | undefined {
  const candidates = [
    'bash',
    'sh',
    ...(process.platform === 'win32'
      ? [
          path.join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe'),
          path.join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'Git', 'usr', 'bin', 'bash.exe'),
        ]
      : []),
  ];
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ['-c', 'echo ok'], { windowsHide: true, encoding: 'utf8' });
    if (probe.error === undefined && probe.status === 0 && probe.stdout.trim() === 'ok') return candidate;
  }
  return undefined;
}

// The probe shells out to bash twice (availability check plus the real setup
// script). Neither the per-test budget nor a hook budget survives that once the
// machine is loaded, so it runs once while the module loads and the test only
// asserts on the captured output.
const probe: { bash: string | undefined; run: ReturnType<typeof spawnSync>; work: string } = (() => {
  const bash = findBash();
  if (bash === undefined) return { bash, run: undefined as unknown as ReturnType<typeof spawnSync>, work: '' };
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'kimi-sign-probe-'));
  const stubs = path.join(work, 'stubs');
  fs.mkdirSync(stubs, { recursive: true });
  fs.writeFileSync(path.join(stubs, 'security'), [
    '#!/bin/sh',
    'case "$1" in',
    '  find-identity) echo \'  1) ABCDEF0123 "Developer ID Application: Moonshot AI (TEAM123)"\' ;;',
    '  default-keychain) echo \'"/Users/runner/Library/Keychains/login.keychain-db"\' ;;',
    '  list-keychains) echo \'    "/Users/runner/Library/Keychains/login.keychain-db"\' ;;',
    '  *) : ;;',
    'esac',
    'exit 0',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(stubs, 'openssl'), '#!/bin/sh\necho 0123456789abcdef0123456789abcdef\n');

  const script = [
    'set -e',
    'to_posix() { command -v cygpath >/dev/null 2>&1 && cygpath -u "$1" || printf %s "$1"; }',
    'STUBS="$(to_posix "$PROBE_STUBS")"',
    'WORK="$(to_posix "$PROBE_WORK")"',
    'SETUP="$(to_posix "$PROBE_SETUP")"',
    'PATH="$STUBS:$PATH"',
    'cd "$WORK"',
    'export DESKTOP_SIGN_MACOS=true',
    'export APPLE_CERTIFICATE_P12=ZmFrZS1jZXJ0',
    'export APPLE_CERTIFICATE_PASSWORD=pw',
    'export APPLE_NOTARIZATION_KEY_P8=ZmFrZS1rZXk=',
    'export APPLE_NOTARIZATION_KEY_ID=KEYID',
    'export APPLE_NOTARIZATION_ISSUER_ID=ISSUER',
    '. "$SETUP"',
    'printf "SIGN_DIR=%s\\n" "$SIGN_DIR"',
    'printf "MODE=%s\\n" "$(stat -c %a "$SIGN_DIR")"',
    'printf "API_KEY=%s\\n" "$APPLE_API_KEY"',
    'printf "API_KEY_INSIDE=%s\\n" "$(case "$APPLE_API_KEY" in "$SIGN_DIR"/*) echo yes;; *) echo no;; esac)"',
    'printf "P8_PRESENT=%s\\n" "$([ -f "$APPLE_API_KEY" ] && echo yes || echo no)"',
    'printf "REPO_DIR=%s\\n" "$([ -e "$WORK/.ci-signing" ] && echo yes || echo no)"',
    'printf "IDENTITY=%s\\n" "$APPLE_SIGNING_IDENTITY"',
  ].join('\n');

  return {
    bash,
    work,
    run: spawnSync(bash, ['-c', script], {
      windowsHide: true,
      encoding: 'utf8',
      env: {
        ...process.env,
        PROBE_STUBS: stubs,
        PROBE_WORK: work,
        PROBE_SETUP: setupPath,
      },
    }),
  };
})();

describe('local macOS signing secrets', () => {
  it('ignores a stray .ci-signing directory in the repository', () => {
    const lines = fs.readFileSync(gitignorePath, 'utf8').split(/\r?\n/).map(line => line.trim());
    expect(lines).toContain('.ci-signing/');
  });

  it('creates the signing scratch outside the repository with mktemp and mode 0700', () => {
    expect(setupSource).toContain('mktemp -d');
    expect(setupSource).toContain('chmod 700 "$SIGN_DIR"');
    expect(setupSource).not.toContain('SIGN_DIR="$PWD/.ci-signing"');
    expect(setupSource).not.toContain('mkdir -p "$SIGN_DIR"');
  });

  it('lets the cleanup script find a directory that is no longer in the repository', () => {
    expect(cleanupSource).toContain('SIGN_DIR="${1:-');
    expect(packagingSource).toContain('macos-sign-cleanup.sh" "${SIGN_DIR:-}"');
  });

  it('deletes the decoded API key as soon as electron-builder is done with it', () => {
    expect(packagingSource).toContain('rm -f "$APPLE_API_KEY"');
    expect(packagingSource.indexOf('rm -f "$APPLE_API_KEY"')).toBeGreaterThan(packagingSource.indexOf('electron-builder --config'));
  });

  it('keeps the decoded key out of the repository and inside a 0700 directory', () => {
    expect(probe.bash, 'bash is required to exercise the signing setup script').toBeDefined();
    const run = probe.run;
    expect(run.status, `${String(run.stdout ?? '')}\n${String(run.stderr ?? '')}`).toBe(0);
    const values = Object.fromEntries((run.stdout as string).split(/\r?\n/).filter(Boolean).map((line) => {
      const index = line.indexOf('=');
      return [line.slice(0, index), line.slice(index + 1)];
    }));
    // NTFS has no POSIX mode bits: chmod is a no-op there and stat always
    // reports 755, so the 0700 assertion only runs on a POSIX filesystem.
    if (process.platform !== 'win32') expect(values['MODE']).toBe('700');
    expect(values['API_KEY_INSIDE']).toBe('yes');
    expect(values['P8_PRESENT']).toBe('yes');
    expect(values['REPO_DIR']).toBe('no');
    expect(values['IDENTITY']).toBe('Developer ID Application: Moonshot AI (TEAM123)');
    expect(path.isAbsolute(values['SIGN_DIR'] ?? '')).toBe(true);
    expect(fs.existsSync(path.join(probe.work, '.ci-signing'))).toBe(false);
  });
});
