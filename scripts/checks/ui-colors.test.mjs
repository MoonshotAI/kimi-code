import assert from 'node:assert/strict';
import { test } from 'node:test';

import { colorFindings, EXCLUDED_PATHS, findColorViolations, formatReport, isCheckedFile, main, selectFiles } from './ui-colors.mjs';

const VUE_FILE = 'apps/desktop/src/renderer/components/chat/SessionInfoFolder.vue';
const CSS_FILE = 'packages/app-ui/src/style.css';

function reportFor(text, file = VUE_FILE) {
  return formatReport(findColorViolations([{ file, text }])).join('\n');
}

await test('isCheckedFile covers Desktop and Web UI sources and skips tests and non-UI palettes', () => {
  assert.equal(isCheckedFile(VUE_FILE), true);
  assert.equal(isCheckedFile(CSS_FILE), true);
  assert.equal(isCheckedFile('packages/app-components/src/chat/tool-calls/EditTool.vue'), true);
  assert.equal(isCheckedFile('packages/app-markdown/src/Markdown.vue'), true);
  assert.equal(isCheckedFile('apps/desktop/tests/renderer/sessionInfoPanel.test.ts'), false);
  assert.equal(isCheckedFile('packages/app-ui/test/focusOutlines.test.ts'), false);
  assert.equal(isCheckedFile('apps/kimi-code/src/tui/theme/colors.ts'), false);
  assert.equal(isCheckedFile('scripts/checks/ui-colors.mjs'), false);
  for (const excluded of EXCLUDED_PATHS.keys()) {
    assert.equal(isCheckedFile(excluded.endsWith('/') ? `${excluded}TerminalView.vue` : excluded), false, excluded);
  }
});

await test('catches neon hex primaries across 3, 4, 6 and 8 digit forms and letter cases', () => {
  const text = [
    '.a { color: #16c456; }',
    '.b { color: #FF4756FF; }',
    '.c { color: #f00; }',
    '.d { color: #0F0F; }',
    '.e { color: #ffff00; }',
    '.f { color: #00f; }',
    '.g { color: #EAB308; }',
    '.h { color: #22C55E; }',
  ].join('\n');
  const found = colorFindings(text);
  assert.deepEqual(
    found.map((item) => item.line),
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
  assert.equal(found[0].replacement, 'var(--color-success)');
  assert.equal(found[1].replacement, 'var(--color-danger)');
  assert.equal(found[6].replacement, 'var(--color-warning)');
  assert.equal(found[7].replacement, 'var(--color-success)');
});

await test('catches opaque neon rgb() and Tailwind primary utilities while allowing soft diff washes', () => {
  const text = [
    '.wash-add { background: rgba(22, 196, 86, 0.1); }',
    '.wash-del { background: rgba(255, 77, 77, 0.14); }',
    '.solid { color: rgb(22, 196, 86); }',
    '<span class="text-green-500 bg-red-500 border-yellow-400">',
    '.named { color: red; border-color: blue; }',
    '<path fill="yellow" />',
  ].join('\n');
  const found = colorFindings(text);
  assert.deepEqual(
    found.map((item) => `${item.line}:${item.value}`),
    ['3:rgb(22, 196, 86)', '4:text-green-500', '4:bg-red-500', '4:border-yellow-400', '5:red', '5:blue', '6:yellow'],
  );
});

await test('ignores semantic tokens, tuned status hexes, grayscale and issue numbers', () => {
  const text = [
    '.add { color: var(--color-success); }',
    '.del { color: var(--color-danger); }',
    '.ok { color: #0e7a38; }',
    '.err { color: #c0392b; }',
    '.warn { color: #a9610a; }',
    '.accent { color: #1783ff; }',
    '.muted { color: #8c8f93; background: #ffffff; }',
    '<span>PR #6132</span>',
  ].join('\n');
  assert.equal(reportFor(text), '');
});

await test('honours a ui-colors-disable-next-line comment and reports semantic replacements otherwise', () => {
  const text = [
    '/* ui-colors-disable-next-line third-party embed */',
    '.embed { color: #22c55e; }',
    '.add { color: #16c456; }',
  ].join('\n');
  const report = reportFor(text);
  assert.match(report, /1 fluorescent primary color in UI sources/);
  assert.doesNotMatch(report, /SessionInfoFolder\.vue:2/);
  assert.match(report, /SessionInfoFolder\.vue:3 {2}\.add \{ color: #16c456; \} {2}\(use var\(--color-success\) instead of #16c456\)/);
  assert.match(report, /--color-warning/);
});

await test('the check scans every UI file without arguments, accepts staged paths from lint-staged, and rejects flags', () => {
  assert.equal(main(['--update'], () => [], () => false), 2);
  assert.equal(main(['--allow-increase'], () => [], () => false), 2);
  const all = selectFiles('/repo', [], () => [VUE_FILE]);
  assert.deepEqual(all.files, [VUE_FILE]);
  const staged = selectFiles('/repo', [`/repo/${VUE_FILE}`, '/repo/scripts/checks/ui-colors.mjs'], undefined, () => true);
  assert.deepEqual(staged.files, [VUE_FILE]);
});
