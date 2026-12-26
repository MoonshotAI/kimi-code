import { expect, it } from 'vitest';

import { SECTION_MIN_LINES, splitSettledSections } from './settledSections';

const lines = (count: number, line = 'A line of text.') => `${line}\n`.repeat(count);
const settled = `# One\n\n${lines(SECTION_MIN_LINES)}\n`;

it('starts a section at a heading once enough lines are settled', () => {
  expect(splitSettledSections(`${settled}## Two\n\nMore`)).toEqual([settled, '## Two\n\nMore']);
  expect(splitSettledSections('# One\n\nShort\n\n## Two\n\nMore')).toHaveLength(1);
});

it('keeps every section where it was while more text arrives', () => {
  const text = `${settled}## Two\n\n${lines(SECTION_MIN_LINES)}\n### Three\n\nThe end`;
  let before: string[] = [];
  for (let length = 1; length <= text.length; length++) {
    const now = splitSettledSections(text.slice(0, length));
    expect(now.join('')).toBe(text.slice(0, length));
    expect(now.slice(0, before.length - 1)).toEqual(before.slice(0, -1));
    before = now;
  }
  expect(before).toHaveLength(3);
});

it.each([
  ['a code fence', `\`\`\`md\n${lines(SECTION_MIN_LINES)}\n`],
  ['a longer code fence', `\`\`\`\`md\n\`\`\`\n${lines(SECTION_MIN_LINES)}\n`],
  ['a formula', `$$\n${lines(SECTION_MIN_LINES)}\n`],
  ['a bracketed formula', `\\[\n${lines(SECTION_MIN_LINES)}\n`],
  ['an HTML block', `<details>\n\n${lines(SECTION_MIN_LINES)}\n`],
  ['a callout box', `::: warning\n\n${lines(SECTION_MIN_LINES)}\n`],
  ['a paragraph without a blank line', lines(SECTION_MIN_LINES)],
])('does not cut inside %s', (_, open) => {
  const text = `${open}## Two\n\nMore`;
  expect(splitSettledSections(text)).toEqual([text]);
});

it.each(['See [the docs][docs].', 'See [docs].', 'See [the\ndocs].', 'See [the docs][the\ndocs].', 'See \\`[docs]\\`.', 'See \\\\[docs].', 'See `a\nb` [docs] `c`.', 'See [docs](not a link).', 'A claim.[^1]', '[docs]: https://example.com'])('does not cut after %s, which a later definition can change', reference => {
  const text = `${settled.trimEnd()}\n${reference}\n\n## Two\n\nMore`;
  expect(splitSettledSections(text)).toEqual([text]);
});

it.each(['Use `items[0]` here.', 'Use `a\\` here.', 'Not \\[a reference\\].', '[docs](https://example.com)', '[docs](https://example.com "Docs")', '- [x] Done', '- [ ] Not done'])('still cuts after %s', line => {
  const text = `${settled.trimEnd()}\n${line}\n\n## Two\n\nMore`;
  expect(splitSettledSections(text)).toHaveLength(2);
});

it('does not cut after a fence that its list item may have closed early', () => {
  const text = `- Item\n\n  \`\`\`js\n  a();\n\`\`\`\n\n${lines(SECTION_MIN_LINES)}\n## Two\n\nMore`;
  expect(splitSettledSections(text)).toEqual([text]);
});
