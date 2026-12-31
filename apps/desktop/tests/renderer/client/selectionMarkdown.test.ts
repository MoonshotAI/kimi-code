// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { extractCurrentSelectionMarkdown } from '../../../src/renderer/client/lib/selectionMarkdown';

function selectContainer(html: string, subSelector?: string): Selection {
  document.body.innerHTML = `<div id="root">${html}</div>`;
  const target = subSelector ? document.querySelector(subSelector)! : document.getElementById('root')!;
  const range = document.createRange();
  range.selectNodeContents(target);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  return sel;
}

describe('extractCurrentSelectionMarkdown', () => {
  afterEach(() => {
    window.getSelection()?.removeAllRanges();
    document.body.innerHTML = '';
  });

  it('serializes headings, inline formatting, safe links, blockquotes, lists, and fenced code blocks', () => {
    const sel = selectContainer(`
      <h2>Summary</h2>
      <p>Use <strong>MessageChannel</strong> with <em>zero</em> <code>kap-server</code> routes and <a href="https://example.com/docs">docs</a> or <a href="javascript:alert(1)">bad</a>.</p>
      <blockquote>Keep host clean</blockquote>
      <ul><li>First item</li><li>Second item</li></ul>
      <pre><div class="code-block-header"><button>Copy</button></div><code class="language-ts">export const x = 1;\n</code></pre>
    `);
    const md = extractCurrentSelectionMarkdown('fallback', { selection: sel, surface: 'chat' });
    expect(md).toBe(
      [
        '## Summary',
        '',
        'Use **MessageChannel** with *zero* `kap-server` routes and [docs](https://example.com/docs) or bad.',
        '',
        '> Keep host clean',
        '',
        '- First item\n- Second item',
        '',
        '```ts\nexport const x = 1;\n```',
      ].join('\n'),
    );
  });

  it('wraps partial code or file preview selections with inferred language fence and falls back on plain/terminal selections', () => {
    const inPre = selectContainer('<pre><code class="language-python">def add(a, b):\n  return a + b</code></pre>', 'code');
    expect(extractCurrentSelectionMarkdown('def add(a, b):\n  return a + b', { selection: inPre, surface: 'chat' })).toBe(
      '```python\ndef add(a, b):\n  return a + b\n```',
    );

    const inFile = selectContainer('<div class="fp-body"><span>const n = 42;</span></div>', 'span');
    expect(
      extractCurrentSelectionMarkdown('const n = 42;', { selection: inFile, surface: 'file', filePath: 'src/util.ts' }),
    ).toBe('```ts\nconst n = 42;\n```');

    const inStrong = selectContainer('<p><strong>bold</strong></p>', 'strong');
    expect(extractCurrentSelectionMarkdown('bold', { selection: inStrong, surface: 'chat' })).toBe('**bold**');
    const inLink = selectContainer('<p><a href="https://example.com/guide">guide</a></p>', 'a');
    expect(extractCurrentSelectionMarkdown('guide', { selection: inLink, surface: 'chat' })).toBe('[guide](https://example.com/guide)');

    const plain = selectContainer('<p>Plain paragraph without formatting</p>', 'p');
    expect(extractCurrentSelectionMarkdown('Plain paragraph without formatting', { selection: plain, surface: 'chat' })).toBe(
      'Plain paragraph without formatting',
    );
    expect(extractCurrentSelectionMarkdown('echo hi', { selection: inPre, surface: 'terminal' })).toBe('echo hi');
  });
});
