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
  ['a paragraph without a blank line', lines(SECTION_MIN_LINES)],
])('does not cut inside %s', (_, open) => {
  const text = `${open}## Two\n\nMore`;
  expect(splitSettledSections(text)).toEqual([text]);
});

it.each(['[docs]: https://example.com', '[^1]: A note'])('keeps text whole when %s can apply to all of it', definition => {
  const text = `${settled}## Two\n\n${definition}\n`;
  expect(splitSettledSections(text)).toEqual([text]);
});
