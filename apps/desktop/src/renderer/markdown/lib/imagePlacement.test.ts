import { expect, it } from 'vitest';
import { imagePlacements } from './imagePlacement';
import { imageSources } from './imageSources';

function placed(text: string): Record<string, string> {
  const sources = imageSources(text);
  const placements = imagePlacements(text, sources);
  return Object.fromEntries(sources.map(({ src }, index) => [src, placements[index]!]));
}

it('tells images in the text apart from image addresses in code', () => {
  expect(placed([
    '![Shot](text.png) and `![Shot](inline.png)`',
    '<p align="center"><img src="html.png"></p>',
    '- item\n\n  ```html\n  <img src="list.png">\n  ```',
    '> ~~~\n> ![Quote](quote.png)\n> ~~~',
    'Example:\n\n    <img src="indented.png">',
    '```vue\n<img src="unclosed.png">',
  ].join('\n\n'))).toEqual({
    'text.png': 'text',
    'inline.png': 'code',
    'html.png': 'text',
    'list.png': 'code',
    'quote.png': 'code',
    'indented.png': 'code',
    'unclosed.png': 'code',
  });
});

it('marks images that only the preview of a Markdown code block shows', () => {
  expect(placed('````md\n![Demo](demo.png)\n\n```html\n<img src="nested.png">\n```\n\n`![Inline](inline.png)`\n````')).toEqual({
    'demo.png': 'preview',
    'nested.png': 'code',
    'inline.png': 'code',
  });
});

it('recognizes indented code in a text without backticks', () => {
  expect(placed('Example:\n\n    <img src="spaces.png">\n\nText ![Shot](text.png)')).toEqual({ 'spaces.png': 'code', 'text.png': 'text' });
  expect(placed('Example:\n\n\t<img src="tab.png">')).toEqual({ 'tab.png': 'code' });
});
