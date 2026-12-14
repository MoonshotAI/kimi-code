import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { versionEntries } from './read-changelog-entries.mjs';
import { validateNotes } from './check-desktop-release-notes.mjs';

await test('validates the two update-dialog artifacts together, including exact entry budgets', () => {
  const en = '### Polish\r\n\r\n' + ('- ' + Array(15).fill('word').join(' ') + '\r\n').repeat(10);
  const zh = '\uFEFF### 优化\n\n' + ('- ' + '字'.repeat(39) + '🚀\n').repeat(10);
  assert.deepEqual(validateNotes(en, zh), []);
  assert.match(validateNotes(en.replace('word', 'word word'), zh).join('\n'), /16 words/);
  assert.match(validateNotes(en, zh.replace('🚀', '🚀字')).join('\n'), /41 characters/);
  assert.match(validateNotes(en + '- More\n', zh).join('\n'), /found 11/);
});

await test('rejects a malformed or divergent translation even when the total item counts match', () => {
  const en = '### Features\n- One\n### Bug Fixes\n- Two';
  const zh = '### 新功能\n- 一\n### 修复\n- 二';
  assert.deepEqual(validateNotes(en, zh), []);
  for (const changed of [zh.replace('修复', '优化'), zh.replace('修复', '新功能'), zh.replace('### 修复\n', ''), zh.replace('- 一', ''), zh.replace('- 二', '- '), '### 修复\n- 二\n### 新功能\n- 一', '说明\n'+zh]) {
    assert.ok(validateNotes(en, changed).length > 0, changed);
  }
  assert.ok(validateNotes('', '').length > 0);
});

await test('extracts the exact version and keeps distinct entries from the same PR and their continuation lines', () => {
  const credit = '[#7](https://example.test/pull/7) [`a123456`](https://example.test/commit/a123456) Thanks [@a](https://example.test/a), [@b](https://example.test/b)! - ';
  const notes = [
    '## 2.0.1', '- Later release', '## 2.0.0', '### Minor Changes',
    '- ' + credit + 'New [setting](https://example.test/docs).',
    '', '  Keep this qualification.', '### Patch Changes', '- ' + credit + 'Second effect.',
    '- [`ef12345`](https://example.test/commit/ef12345) - Without credit.',
    '- Plain entry with Thanks in the body.', '## 1.0.0', '- Older release',
  ].join('\r\n');
  assert.deepEqual(versionEntries(notes, '2.0.0'), [
    'New [setting](https://example.test/docs).\n\n  Keep this qualification.',
    'Second effect.', 'Without credit.', 'Plain entry with Thanks in the body.',
  ]);
  assert.deepEqual(versionEntries('## 1.3.7\n### 新功能\n- 保留条目。', '1.3.7'), ['保留条目。']);
  assert.throws(() => versionEntries(notes, '2.0'), /missing/);
  assert.throws(() => versionEntries('## 1\n### Patch Changes', '1'), /empty/);
  assert.throws(() => versionEntries('## 1\nuntagged entry', '1'), /Unexpected/);
});

await test('CI checks both files of a changed release and leaves untouched archived versions alone', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'desktop-notes-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const folder = join(cwd, 'release-notes', '1.0.0');
  const archived = join(cwd, 'release-notes', '0.1.0');
  mkdirSync(folder, { recursive: true });
  mkdirSync(archived);
  writeFileSync(join(archived, 'changelog.en.md'), 'Historical format');
  writeFileSync(join(folder, 'changelog.en.md'), '### Polish\n- Faster menu');
  writeFileSync(join(folder, 'changelog.zh.md'), '### 优化\n- 菜单更快。');
  const git = (...args) => execFileSync('git', args, { cwd });
  git('init', '-q');
  git('add', '.');
  git('-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', '-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-qm', 'Notes');
  const cli = fileURLToPath(new URL('./check-desktop-release-notes.mjs', import.meta.url));
  const check = () => spawnSync(process.execPath, [cli, '--since', 'HEAD'], { cwd, encoding: 'utf8' });
  assert.equal(check().status, 0);
  writeFileSync(join(folder, 'changelog.zh.md'), '### 优化\n- 菜单更快。\n- 其他。');
  assert.match(check().stderr, /match in order and entry count/);
  rmSync(join(folder, 'changelog.en.md'));
  assert.equal(check().status, 1);
  rmSync(folder, { recursive: true });
  assert.equal(check().status, 0);
});

await test('a read-only release preview can check in-memory drafts without writing notes', () => {
  const cli = fileURLToPath(new URL('./check-desktop-release-notes.mjs', import.meta.url));
  const run = (draft) => spawnSync(process.execPath, [cli, '--stdin'], { input: JSON.stringify(draft), encoding: 'utf8' });
  assert.equal(run({ en: '### Other\n- Fixed', zh: '### 其他\n- 已修复' }).status, 0);
  const mismatch = run({ en: '### Other\n- Fixed', zh: '### 修复\n- 已修复' });
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr, /match in order/);
  assert.equal(run({ en: '' }).status, 1);
});
