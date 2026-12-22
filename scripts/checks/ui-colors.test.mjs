import assert from 'node:assert/strict';
import { test } from 'node:test';

import { compareCounts } from './ratchet.mjs';
import {
  collectDefinedTokens,
  countSemanticTokenViolations,
  findBannedColors,
  findTokenReferenceViolations,
  formatBannedReport,
  isCheckedFile,
  stripComments,
} from './ui-colors.mjs';

const VUE_FILE = 'apps/desktop/src/renderer/features/chat/Example.vue';
const CSS_FILE = 'apps/desktop/src/renderer/features/chat/example.css';

await test('isCheckedFile covers renderer, shared UI packages and tests, skipping unrelated packages', () => {
  assert.equal(isCheckedFile(VUE_FILE), true);
  assert.equal(isCheckedFile(CSS_FILE), true);
  assert.equal(isCheckedFile('apps/desktop/packages/app-ui/src/style.css'), true);
  assert.equal(isCheckedFile('apps/desktop/src/renderer/screenshot/editor.ts'), true);
  assert.equal(isCheckedFile('apps/desktop/tests/renderer/screenshot-editor.browser.ts'), true);
  assert.equal(isCheckedFile('apps/desktop/tests/renderer/features/linkCard.test.ts'), false);
  assert.equal(isCheckedFile('apps/desktop/packages/app-ui/src/icons/logo.svg'), true);
  assert.equal(isCheckedFile('packages/agent-core-v2/src/loop.ts'), false);
  assert.equal(isCheckedFile('scripts/checks/ui-colors.test.mjs'), false);
});

await test('banned colors match hex, 8-digit hex, mixed case, rgb/rgba and alpha variants', () => {
  const hits = findBannedColors(
    [
      "const a = '#FF3849';",
      "const b = '#ff9500cc';",
      "const c = '#16C456';",
      'const d = "rgba(22, 196, 86, 0.1)";',
      'const e = "rgb(255 56 73 / 50%)";',
      'const f = "rgba(255,149,0,0.2)";',
    ].join('\n'),
    VUE_FILE,
  );
  assert.deepEqual(hits.map((hit) => hit.hex), ['#FF3849', '#FF9500', '#16C456', '#16C456', '#FF3849', '#FF9500']);
  assert.match(formatBannedReport(hits.map((hit) => ({ ...hit, file: VUE_FILE }))).join('\n'), /请和 maintainer 联系/);
});

await test('banned color detector ignores comments in TS, Vue SFC, CSS and SVG but keeps strings', () => {
  const ts = stripComments('// #ff3849\n/* #16c456 */\nconst ok = "#1783ff"; const re = /\\/\\//; // #ff9500\nconst bad = "#ff3849";', 'a.ts');
  assert.equal(findBannedColors(ts, 'a.ts').length, 1);
  const vue = [
    '<!-- #ff3849 -->',
    '<template><div class="c">ok</div></template>',
    '<script setup lang="ts">',
    '// #16c456',
    'const c = "#ff9500";',
    '</script>',
    '<style scoped>',
    '/* #ff3849 */',
    '.c { color: #16c456; }',
    '</style>',
  ].join('\n');
  const cleanedVue = stripComments(vue, VUE_FILE);
  assert.deepEqual(findBannedColors(cleanedVue, VUE_FILE).map((hit) => hit.hex), ['#FF9500', '#16C456']);
  const trickyVue = [
    '<template><code>/*</code><span>Don\'t</span><div :style="{ color: \'#ff3849\' }" /></template>',
    '<style scoped>',
    '/* #ff3849 */',
    '.c { color: #16c456; }',
    '</style>',
  ].join('\n');
  assert.deepEqual(findBannedColors(stripComments(trickyVue, VUE_FILE), VUE_FILE).map((hit) => hit.hex), ['#FF3849', '#16C456']);
  const css = stripComments('/* #ff3849 */\n.a { content: "/*"; color: #ff9500; }', CSS_FILE);
  assert.equal(findBannedColors(css, CSS_FILE).length, 1);
  const svg = stripComments('<!-- #16c456 --><path fill="#FF3849"/>', 'icon.svg');
  assert.equal(findBannedColors(svg, 'icon.svg').length, 1);
});

await test('nearby colors are not flagged as banned', () => {
  assert.equal(findBannedColors('#ff4756 #d97706 #0e7a38 #ff38490 #16c4566', VUE_FILE).length, 0);
});

await test('undefined and dynamically concatenated color tokens are rejected', () => {
  const defined = collectDefinedTokens([{ file: 'apps/desktop/packages/app-ui/src/style.css', text: ':root { --color-danger: #c0392b; --star: #eab308; }' }]);
  const ok = findTokenReferenceViolations('.a { color: var(--color-danger); border-color: var( --star ); }', CSS_FILE, defined);
  assert.equal(ok.length, 0);
  const bad = findTokenReferenceViolations(
    '.a { border: 1px solid var(--color-border); } const s = `var(--color-${tone})`;',
    VUE_FILE,
    defined,
  );
  assert.deepEqual(bad.map((hit) => hit.kind), ['undefined-token', 'dynamic-token']);
});

await test('semantic token ratchet ignores neutrals, var-based color-mix and exempt files, counts raw chromatic and private tokens', () => {
  const files = [
    {
      file: CSS_FILE,
      text: [
        '.a { color: #fff; background: rgba(0, 0, 0, 0.4); border-color: #808080; }',
        '.b { background: color-mix(in srgb, var(--color-accent) 10%, transparent); }',
        '.c { color: #1783ff; }',
        '.d { --feedback-red: light-dark(#c0392b, #f85149); --local-alias: var(--color-danger); --dot: color-mix(in srgb, var(--color-warning) 12%, transparent); }',
      ].join('\n'),
    },
    { file: 'apps/desktop/src/renderer/screenshot/editor.ts', text: "const c = '#ff3b30';" },
  ];
  assert.deepEqual(countSemanticTokenViolations(files), {
    'raw-chromatic-color': { [CSS_FILE]: 1 },
    'private-color-token': { [CSS_FILE]: 1 },
  });
});

await test('ratchet comparison rejects increases and requires lowering the baseline on removals', () => {
  const baseline = { 'raw-chromatic-color': { [CSS_FILE]: 2 } };
  assert.deepEqual(compareCounts(baseline, { 'raw-chromatic-color': { [CSS_FILE]: 3 } }), [
    { kind: 'added', rule: 'raw-chromatic-color', file: CSS_FILE, from: 2, to: 3 },
  ]);
  assert.deepEqual(compareCounts(baseline, {}), [
    { kind: 'removed', rule: 'raw-chromatic-color', file: CSS_FILE, from: 2, to: 0 },
  ]);
});
