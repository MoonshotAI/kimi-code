import assert from 'node:assert/strict';
import { test } from 'node:test';

import { compareCounts } from './ratchet.mjs';
import { countSpansFromAnsi, formatReport, isCheckedFile } from './spans-from-ansi.mjs';

const FILE = 'apps/kimi-code/src/tui/components/messages/example-message.ts';

await test('isCheckedFile covers the app and pi-tui sources except the definition', () => {
  assert.equal(isCheckedFile(FILE), true);
  assert.equal(isCheckedFile('apps/kimi-code/src/tui/view.tsx'), true);
  assert.equal(isCheckedFile('packages/pi-tui/src/components/markdown-elements.ts'), true);
  assert.equal(isCheckedFile('packages/pi-tui/src/dom/ansi-style.ts'), false);
  assert.equal(isCheckedFile('apps/kimi-code/test/tui/example.test.ts'), false);
  assert.equal(isCheckedFile('packages/pi-tui/test/dom-ansi-style.test.ts'), false);
  assert.equal(isCheckedFile('apps/desktop/src/renderer/view.ts'), false);
  assert.equal(isCheckedFile('apps/kimi-code/src/node_modules/pkg/index.ts'), false);
});

await test('countSpansFromAnsi counts calls and passed references, not comments, imports or re-exports', () => {
  const counts = countSpansFromAnsi([
    {
      file: FILE,
      text: [
        "import { spansFromAnsi, TextBlock } from '@moonshot-ai/pi-tui/dom';",
        "export { spansFromAnsi } from '@moonshot-ai/pi-tui/dom';",
        '// block.append(...spansFromAnsi(line));',
        '/* spansFromAnsi(line) */',
        'block.append(...spansFromAnsi(line));',
        'const rows = lines.map(spansFromAnsi);',
      ].join('\n'),
    },
    {
      file: 'packages/pi-tui/src/dom/ansi-style.ts',
      text: 'export function spansFromAnsi(ansi) { return [ansi]; }',
    },
    { file: 'apps/kimi-code/src/tui/plain.ts', text: 'block.append(themeColor("text"));' },
  ]);
  assert.deepEqual(counts, { spansFromAnsi: { [FILE]: 2 } });
});

await test('countSpansFromAnsi flags spansFromAnsi imported or exported under another name', () => {
  const counts = countSpansFromAnsi([
    {
      file: FILE,
      text: [
        "import { spansFromAnsi as toSpans } from '@moonshot-ai/pi-tui/dom';",
        "import { 'spansFromAnsi' as quoted } from '@moonshot-ai/pi-tui/dom';",
        "export { spansFromAnsi as reexported } from '@moonshot-ai/pi-tui/dom';",
        'block.append(...toSpans(line), ...quoted(line));',
      ].join('\n'),
    },
    {
      file: 'apps/kimi-code/src/tui/same-name.ts',
      text: [
        "import { spansFromAnsi as spansFromAnsi } from '@moonshot-ai/pi-tui/dom';",
        "import * as dom from '@moonshot-ai/pi-tui/dom';",
        "export { toSpans as spansFromAnsi } from './to-spans';",
        'block.append(...dom.spansFromAnsi(line));',
      ].join('\n'),
    },
  ]);
  assert.deepEqual(counts, {
    spansFromAnsi: { 'apps/kimi-code/src/tui/same-name.ts': 1 },
    'renamed-spansFromAnsi': { [FILE]: 3 },
  });
  const report = formatReport(compareCounts({}, counts)).join('\n');
  assert.match(report, /imported or exported under another name\n {2}.*example-message\.ts: 0 → 3/);
  assert.match(report, /import spansFromAnsi under its own name/);
  assert.match(report, /new spansFromAnsi calls\n {2}.*same-name\.ts: 0 → 1/);
});

await test('formatReport fails on a new or added call and asks to lower the baseline after a removal', () => {
  const baseline = { spansFromAnsi: { [FILE]: 2 } };
  const newFile = 'apps/kimi-code/src/tui/components/messages/new-message.ts';
  const added = formatReport(
    compareCounts(baseline, { spansFromAnsi: { [FILE]: 3, [newFile]: 1 } }),
  ).join('\n');
  assert.match(added, /example-message\.ts: 2 → 3/);
  assert.match(added, /new-message\.ts: 0 → 1/);
  assert.match(added, /themeColor\(\)/);
  const removed = formatReport(compareCounts(baseline, { spansFromAnsi: { [FILE]: 1 } })).join(
    '\n',
  );
  assert.match(removed, /allows more spansFromAnsi calls than the code makes/);
  assert.match(removed, /--update/);
  assert.deepEqual(formatReport(compareCounts(baseline, baseline)), []);
});
