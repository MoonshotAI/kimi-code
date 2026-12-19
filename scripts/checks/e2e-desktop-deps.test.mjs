import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { test } from 'node:test';

function install(missing = '', failAt = '', glyph = 'present') {
  return spawnSync('bash', ['-c', `
    PATH=/nonexistent
    fc-list() {
      [[ "$1" == ':charset=6d4b' && "$2" == family ]] || return 2
      case "$GLYPH" in
        present) echo 'Already installed' ;;
        missing) [[ "$installed" == yes ]] && echo 'Noto Sans CJK SC' || true ;;
        unavailable) return 127 ;;
      esac
    }
    installed=no
    dpkg-query() {
      if [[ -n "$MISSING" && "$*" == *" $MISSING" ]]; then return 1; fi
      echo installed
    }
    sudo() {
      echo "$*"
      if [[ " $* " == *" install "* && " $* " == *" fonts-noto-cjk "* ]]; then installed=yes; fi
      if [[ -n "$FAIL_AT" && " $* " == *" $FAIL_AT "* ]]; then return 100; fi
    }
    source ./install-desktop-deps.sh
  `], {
    cwd: new URL('../test-infra/', import.meta.url),
    env: { ...process.env, MISSING: missing, FAIL_AT: failAt, GLYPH: glyph },
    encoding: 'utf8',
  });
}

await test('a provisioned Desktop runner never contacts package repositories', () => {
  const result = install();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
});

await test('a missing Desktop dependency triggers one update and installation without upgrades', () => {
  for (const name of ['xvfb', 'libgtk-3-0t64', 'libgbm1', 'libasound2t64']) {
    const result = install(name);
    assert.equal(result.status, 0, result.stderr);
    const calls = result.stdout.trim().split('\n');
    assert.equal(calls.length, 2);
    for (const call of calls) {
      assert.ok(call.includes('-o Dir::Etc::sourcelist=/etc/apt/sources.list.d/ubuntu.sources '));
      assert.ok(call.includes('-o Dir::Etc::sourceparts=- '));
    }
    assert.match(calls[0], /^apt-get .*--no-list-cleanup update$/);
    assert.match(calls[1], /^apt-get .*install .*--no-upgrade /);
    assert.ok(calls[1].split(' ').includes(name));
  }
});

await test('Desktop setup provisions the workspace glyph even when the display libraries are present', () => {
  const result = install('fonts-noto-cjk', '', 'missing');
  assert.equal(result.status, 0, result.stderr);
  const calls = result.stdout.trim().split('\n');
  assert.equal(calls.length, 2);
  assert.match(calls[1], / install .*--no-upgrade .*fonts-noto-cjk/);
  assert.doesNotMatch(install('xvfb').stdout, /fonts-noto-cjk/);
});

await test('Desktop setup fails if Fontconfig still cannot find the workspace glyph', () => {
  for (const glyph of ['missing', 'unavailable']) {
    const result = install('', '', glyph);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /U\+6D4B/);
    assert.equal(result.stdout, '');
  }
});

await test('Desktop setup propagates apt failures and stops when update fails', () => {
  const update = install('xvfb', 'update');
  assert.equal(update.status, 100);
  assert.doesNotMatch(update.stdout, / install /);
  assert.equal(install('xvfb', 'install').status, 100);
});

await test('Ubuntu can resolve the package indexes without the Microsoft feed', {
  skip: !existsSync('/etc/apt/sources.list.d/ubuntu.sources'),
}, () => {
  const result = install('xvfb');
  assert.equal(result.status, 0, result.stderr);
  const [command, ...args] = result.stdout.split('\n')[0].split(' ');
  assert.equal(command, 'apt-get');
  assert.equal(args.at(-1), 'update');
  const indexes = execFileSync('apt-get', ['--print-uris', ...args], { encoding: 'utf8' });
  assert.match(indexes, /\/InRelease/);
  assert.doesNotMatch(indexes, /packages\.microsoft\.com/);
});
