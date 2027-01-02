import assert from 'node:assert/strict';
import { test } from 'node:test';

import { changesetProblems, main, MAX_PRODUCT_WORDS, longProductEntries } from './changesets.mjs';

const config = { ignore: ['@moonshot-ai/app-components', '@moonshot-ai/app-ui'] };

await test('changesetProblems accepts product, library and empty frontmatter changesets', () => {
  const files = [
    { file: '.changeset/product.md', text: '---\n"@moonshot-ai/kimi-code": patch\n"kimi-code-app": minor\n---\n\nFix a bug.\n' },
    { file: '.changeset/crlf.md', text: '---\r\n"kimi-code": major\r\n---\r\nWindows fix.\r\n' },
    { file: '.changeset/empty.md', text: '---\n---\n' },
    { file: '.changeset/no-trailing-newline.md', text: '---\n"@moonshot-ai/agent-core-v2": patch\n---' },
  ];
  assert.deepEqual(changesetProblems(config, files), []);
});

await test('changesetProblems rejects changesets that reference ignored packages, alone or mixed', () => {
  for (const text of [
    '---\n"@moonshot-ai/app-components": patch\n---\n\nInternal UI change.\n',
    '---\n"@moonshot-ai/app-ui": patch\n"@moonshot-ai/kimi-code": patch\n---\n\nMixed change.\n',
  ]) {
    const problems = changesetProblems(config, [{ file: '.changeset/ui.md', text }]);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /is in \.changeset\/config\.json "ignore", so changeset version never consumes this file/);
  }
});

await test('changesetProblems rejects malformed frontmatter and bump levels', () => {
  const cases = [
    ['no frontmatter', 'Just a summary.\n', /missing or invalid "---" frontmatter/],
    ['array frontmatter', '---\n- "@moonshot-ai/kimi-code"\n---\n', /frontmatter must map package names to bump levels/],
    ['invalid bump', '---\n"@moonshot-ai/kimi-code": feature\n---\n', /has invalid bump level "feature"/],
    ['invalid yaml', '---\n"@moonshot-ai/kimi-code": [patch\n---\n', /invalid YAML frontmatter/],
  ];
  for (const [name, text, pattern] of cases) {
    const problems = changesetProblems(config, [{ file: `.changeset/${name}.md`, text }]);
    assert.equal(problems.length, 1, name);
    assert.match(problems[0], pattern, name);
  }
});

await test('longProductEntries reports product entries over the limit, and skips library entries and listed older ones', () => {
  const entry = (file, name, words) => ({ file, text: `---\n"${name}": patch\n---\n\n${Array(words).fill('word').join(' ')}\n` });
  for (const name of ['@moonshot-ai/kimi-code', 'kimi-code-app', 'kimi-code']) {
    assert.deepEqual(longProductEntries([entry('a.md', name, MAX_PRODUCT_WORDS)]), [], name);
    assert.deepEqual(longProductEntries([entry('a.md', name, MAX_PRODUCT_WORDS + 1)]), ['a.md: 41 words'], name);
  }
  assert.deepEqual(longProductEntries([entry('library.md', '@moonshot-ai/agent-core-v2', 50), entry('older.md', 'kimi-code-app', 50)], ['older.md']), []);
});

await test('changesetProblems rejects entries written in Chinese', () => {
  const entry = (body) => ({ file: '.changeset/chinese.md', text: `---\n"@moonshot-ai/kimi-code": patch\n---\n\n${body}\n` });
  for (const body of ['修复前台 Shell 命令输出重复且加载状态不消失的问题。', '修复登录失败。', 'Fix login. 修复登录失败的问题。']) {
    const problems = changesetProblems(config, [entry(body)]);
    assert.equal(problems.length, 1, body);
    assert.match(problems[0], /the entry is in Chinese\..*write it in English/, body);
  }
});

await test('changesetProblems accepts Chinese interface names in an English entry', () => {
  for (const body of ['Add a Chinese interface. Pick 简体中文 under `Language` in `/settings` to switch.', 'Rename "必要时询问" and `完全自动` in the menu.']) {
    assert.deepEqual(changesetProblems(config, [{ file: '.changeset/names.md', text: `---\n"kimi-code-app": patch\n---\n\n${body}\n` }]), [], body);
  }
});

await test('repository changesets pass the check', () => {
  assert.equal(main([]), 0);
});
