import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { compareCounts } from './ratchet.mjs';
import {
  countLegacyCursors,
  findBannedDomInverseCursors,
  formatBannedInverseReport,
  formatRatchetReport,
  isCheckedFile,
  runCheck,
} from './tui-dom-cursors.mjs';

const FILE = 'apps/kimi-code/src/tui/components/dialogs/example-dialog.ts';

await test('isCheckedFile targets apps/kimi-code/src/tui TypeScript sources only', () => {
  assert.equal(isCheckedFile(FILE), true);
  assert.equal(isCheckedFile('apps/kimi-code/src/tui/view.tsx'), true);
  assert.equal(isCheckedFile('apps/kimi-code/test/tui/example.test.ts'), false);
  assert.equal(isCheckedFile('packages/pi-tui/src/dom/text-control.ts'), false);
  assert.equal(isCheckedFile('scripts/checks/tui-dom-cursors.mjs'), false);
  assert.equal(isCheckedFile('apps/kimi-code/src/tui/node_modules/pkg/index.ts'), false);
});

await test('findBannedDomInverseCursors catches property, optional-chain, bracket, object-literal, and CellAttr.Inverse forms while ignoring comments', () => {
  const hits = findBannedDomInverseCursors([
    {
      file: FILE,
      text: [
        '// caretSpan.style.inverse = true;',
        '/* Object.assign(caret.style, { inverse: true }); */',
        'caretSpan.style.inverse = focused;',
        'caretSpan.style?.inverse = focused;',
        'caretSpan?.style?.["inverse"] = focused;',
        "caretSpan.style['inverse'] = focused;",
        'Object.assign(caretSpan.style, { inverse: true });',
        "Object.assign(caretSpan.style, { ['inverse']: true });",
        'const attr = CellAttr.Inverse;',
      ].join('\n'),
    },
  ]);
  assert.deepEqual(
    hits.map((hit) => ({ id: hit.id, line: hit.line })),
    [
      { id: 'style-inverse-prop', line: 3 },
      { id: 'style-inverse-prop', line: 4 },
      { id: 'style-inverse-bracket', line: 5 },
      { id: 'style-inverse-bracket', line: 6 },
      { id: 'style-inverse-literal', line: 7 },
      { id: 'style-inverse-literal', line: 8 },
      { id: 'cell-attr-inverse', line: 9 },
    ],
  );

  const report = formatBannedInverseReport(hits).join('\n');
  assert.match(report, /TuiDomScreen/);
  assert.match(report, /Input 或 TextArea/);
  assert.match(report, /IME 候选窗/);
});

await test('zero-tolerance DOM inverse block refuses --update and --allow-increase without writing baseline', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tui-dom-cursors-'));
  try {
    const errors = [];
    const code = runCheck({
      args: ['--update', '--allow-increase'],
      root: dir,
      baselineFile: 'baseline.json',
      files: [{ file: FILE, text: 'span.style.inverse = true;\n' }],
      stderr: (msg) => errors.push(msg),
    });
    assert.equal(code, 1);
    assert.match(errors.join(''), /严禁手画反色假光标/);
    assert.throws(() => readFileSync(join(dir, 'baseline.json'), 'utf8'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test('countLegacyCursors excludes top-level ImportDeclaration identifiers and counts CURSOR_MARKER, FAKE_CURSOR, chalk.inverse, raw _pi escapes, and raw ANSI 7m', () => {
  const counts = countLegacyCursors([
    {
      file: FILE,
      text: [
        "import { CURSOR_MARKER, FAKE_CURSOR_START, FAKE_CURSOR_END } from '@moonshot-ai/pi-tui';",
        'const a = CURSOR_MARKER + chalk.inverse(ch) + chalk.bold.inverse(ch2);',
        'const b = FAKE_CURSOR_START + ch + FAKE_CURSOR_END;',
        "const c = '\\u001B_pi:fc\\u0007' + '\\x1b_pi:c\\x07';",
        "const d = '\\u001b[7mX\\u001b[0m' + /\\u001B\\[7m(.*?)\\u001B\\[0m/u.source;",
      ].join('\n'),
    },
  ]);
  assert.deepEqual(counts, {
    'cursor-marker': { [FILE]: 1 },
    'fake-cursor-marker': { [FILE]: 2 },
    'chalk-inverse': { [FILE]: 2 },
    'raw-pi-cursor-escape': { [FILE]: 2 },
    'raw-ansi-inverse': { [FILE]: 2 },
  });
});

await test('formatRatchetReport fails on increases and asks to lower baseline on decreases', () => {
  const baseline = { 'cursor-marker': { [FILE]: 2 } };
  const added = formatRatchetReport(compareCounts(baseline, { 'cursor-marker': { [FILE]: 3 } })).join('\n');
  assert.match(added, /cursor-marker in apps\/kimi-code\/src\/tui\/components\/dialogs\/example-dialog\.ts: 2 → 3/);
  assert.match(added, /Input 或 TextArea/);
  const removed = formatRatchetReport(compareCounts(baseline, {})).join('\n');
  assert.match(removed, /allows more legacy cursor markers than the code uses/);
  assert.deepEqual(formatRatchetReport(compareCounts(baseline, baseline)), []);
});
