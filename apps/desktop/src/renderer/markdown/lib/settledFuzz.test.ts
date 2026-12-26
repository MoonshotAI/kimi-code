import { getMarkdown, parseMarkdownToStructure } from 'markstream-vue';
import { expect, it } from 'vitest';

import { splitDiffFences } from './codeFences';
import { configureMarkdownIt } from './inlineMath';
import { SECTION_MIN_LINES, splitSettledSections } from './settledSections';

const filler = Array.from({ length: SECTION_MIN_LINES }, (_, i) => `Line ${i} of plain text.`).join('\n');
const blocks = [
  '42', '1.', '2) ', '- ', '*', '-', '>', '> quote\n> - a\n> - b', '1. one\n2. two\n   - deep\n     1. deeper', '- a\n\n  para\n\n- b',
  '```ts\nconst a = 1;\n\n## not a heading\n```', '~~~\n```\n## x\n~~~', '````md\n```\n## x\n```\n````', '- item\n\n  ```sh\n  # comment\n\n  ls\n  ```', '    indented\n\n    ## code',
  '| a | b |\n|---|---|\n| 1 | 2 |', '| a | b |\n|---|---|', 'Title\n===', 'Title\n---', '---', '***',
  '$$\na^2 + b^2\n$$', '$$x = 1$$', 'The value is $$\nx = 1\n$$', '\\[\nx^2\n\\]', 'Costs $5 and $6.', 'Price $x$ and \\(y\\)', '[\nx = 1\n]', 'pid is $$ here',
  ':::', '::: warning\ntext\n\n### inside\n\nmore\n:::', '> [!NOTE]\n> text', '<div>\n\n### inside\n\n</div>', 'text <b>bold</b> <br> end', '- <details>\n  x\n  </details>', '<!-- note -->',
  '**unclosed bold', '`unclosed code', '[unclosed link', '[link](https://example.com', '![image](a.png', '*em', '~~gone', '==mark==', 'H~2~O and x^2^',
  '[ref]\n\n[ref]: https://example.com', 'note[^1]\n\n[^1]: the note', '*[HTML]: Hyper', 'Term\n: Definition', '- [ ] todo\n- [x] done', 'https://example.com/a_b', 'line  \nbreak', 'a\\\nb', '&copy; &amp;',
  'foo [bar\nbaz] qux', '{% raw %}', '@@ -1 +1 @@', '```diff\n-a\n+b\n```', '```\n', '\\begin{align}\nx\n\\end{align}', 'x = [1, 2]', '$$\na\n\n## b\n$$',
];

let seed = 7;
const random = (n: number) => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  return Math.floor((seed / 2_147_483_648) * n);
};

function plain(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plain);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key, child]) => child !== undefined && !/map|line|range|offset|^id$|^key$/i.test(key)).map(([key, child]) => [key, plain(child)]));
}

const parse = (text: string, final: boolean) => plain(parseMarkdownToStructure(text, configureMarkdownIt(getMarkdown('fuzz')), { final })) as unknown[];

function compare(text: string, final: boolean, settledFinal: boolean) {
  const parts = splitDiffFences(text);
  if (parts.length > 1) return undefined;
  const sections = splitSettledSections(text);
  if (sections.length < 2) return undefined;
  const whole = JSON.stringify(parse(text, final));
  const split = JSON.stringify(sections.flatMap((section, i) => parse(section, final || (settledFinal && i < sections.length - 1))));
  return whole === split;
}

it('reports every block that renders differently in sections', () => {
  const summary: Record<string, unknown> = {};
  for (const settledFinal of [false, true]) {
    for (const final of [false, true]) {
      const last = new Map<string, number>();
      for (const block of blocks) {
        for (const text of [`# A\n\n${filler}\n\n${block}\n\n## Next\n\nMore text`, `# A\n\n${filler}\n\n${block}\n\nAfter it.\n\n## Next\n\n${filler}\n\n## Last\n\n${block}`]) {
          if (compare(text, final, settledFinal) === false) last.set(block, (last.get(block) ?? 0) + 1);
        }
      }
      let cut = 0;
      const mixed: string[][] = [];
      for (let i = 0; i < 4000; i++) {
        const picked = Array.from({ length: 2 + random(4) }, () => blocks[random(blocks.length)]!);
        const text = `# A\n\n${filler}\n\n${picked.map((block, j) => (random(2) ? `## H${j}\n\n${block}` : block)).join('\n\n')}\n\n## Next\n\nMore`;
        const same = compare(text, final, settledFinal);
        if (same === undefined) continue;
        cut += 1;
        if (!same) mixed.push(picked);
      }
      const shortest = mixed.toSorted((a, b) => a.length - b.length).slice(0, 12);
      summary[`settledFinal=${settledFinal} final=${final}`] = { single: [...last], cut, different: mixed.length, shortest };
    }
  }
  process.stdout.write(`FUZZ ${JSON.stringify(summary, null, 1)}\n`);
  expect(Object.keys(summary)).toHaveLength(4);
}, 600_000);

it('reports random inline text that renders differently when a definition comes later', () => {
  const pieces = ['`', '``', '\\', '[', '[', 'docs', 'docs', ']', ']', '(', 'https://example.com', ')', ' ', '\n', '^', '$$', '$', '*', '_', '<', '>', '!', '"t"', 'a', '\n- ', '\n> ', ':', '[docs]', '[a][docs]', '[docs][]', '[^docs]', '[docs](', '\n\n', '|', '~~', '{', '}', '#', '&'];
  const definitions = '[docs]: https://example.com\n\n[a]: https://example.com/a\n\n[^docs]: the note';
  const summary: Record<string, unknown> = {};
  for (const final of [true, false]) {
    let cut = 0;
    const different: string[] = [];
    for (let i = 0; i < 40_000; i++) {
      const inline = Array.from({ length: 1 + random(9) }, () => pieces[random(pieces.length)]!).join('');
      const text = `# A\n\n${filler}\n\n${inline}\n\n## Next\n\n${definitions}`;
      const same = compare(text, final, true);
      if (same === undefined) continue;
      cut += 1;
      if (!same) different.push(inline);
    }
    summary[`final=${final}`] = { cut, different: different.length, shortest: different.toSorted((a, b) => a.length - b.length).slice(0, 40) };
  }
  process.stdout.write(`INLINE ${JSON.stringify(summary)}\n`);
  expect(Object.keys(summary)).toHaveLength(2);
}, 900_000);
