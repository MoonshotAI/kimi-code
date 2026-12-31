import { describe, expect, it } from 'vitest';
import { streamSafeMarkdown } from '@/lib/streamMarkdown';

const EXAMPLE = '- $\\nabla\\times\\mathbf{u}$：速度的**旋度**，结果是向量；';

describe('streamSafeMarkdown (issue #4759)', () => {
  it('keeps fully-closed content untouched so the final render is exact', () => {
    expect(streamSafeMarkdown(EXAMPLE)).toBe(EXAMPLE);
    expect(streamSafeMarkdown('a **b** and `c`')).toBe('a **b** and `c`');
    expect(streamSafeMarkdown('no delimiters')).toBe('no delimiters');
  });

  it('hides an inline-math delimiter that has not been closed yet', () => {
    expect(streamSafeMarkdown('- $\\nabla\\times\\mathbf{u}')).toBe('- ');
    expect(streamSafeMarkdown('$E = mc^2')).toBe('');
  });

  it('hides an unpaired emphasis run but keeps the closed part', () => {
    expect(streamSafeMarkdown('- $\\nabla\\times\\mathbf{u}$：速度的**')).toBe('- $\\nabla\\times\\mathbf{u}$：速度的');
    expect(streamSafeMarkdown('plain **bold')).toBe('plain ');
  });

  it('releases the formula once its closing delimiter arrives, then hides the next open emphasis', () => {
    const afterFragment2 = '- $\\nabla\\times\\mathbf{u}$：速度的**';
    expect(streamSafeMarkdown(afterFragment2)).toBe('- $\\nabla\\times\\mathbf{u}$：速度的');
    expect(streamSafeMarkdown(EXAMPLE)).toBe(EXAMPLE);
  });

  it('keeps partial code lines of an open fence visible instead of blanking the block', () => {
    const partial = 'before\n```python\nprint(1)\nprint(2)';
    expect(streamSafeMarkdown(partial)).toBe(partial);
    expect(streamSafeMarkdown('```js\nconst a = 1;')).toBe('```js\nconst a = 1;');
  });

  it('keeps a closed code fence intact', () => {
    const closed = 'before\n```python\nprint(1)\n```\nafter';
    expect(streamSafeMarkdown(closed)).toBe(closed);
  });

  it('does not treat an underscore inside a closed math span as unmatched emphasis', () => {
    expect(streamSafeMarkdown('$x_i$')).toBe('$x_i$');
    expect(streamSafeMarkdown('value is $a_b$ here')).toBe('value is $a_b$ here');
    expect(streamSafeMarkdown('$$\\mathbf{u}_{i} = 1$$')).toBe('$$\\mathbf{u}_{i} = 1$$');
  });

  it('treats a matching double-dollar run as one math span and skips its body', () => {
    const closed = '$$\\mathbf{u}_{i} = 1$$ after';
    expect(streamSafeMarkdown(closed)).toBe(closed);
  });

  it('closes a nested emphasis run without leaving the outer opener on the stack', () => {
    const closed = '**bold *and italic*** tail';
    expect(streamSafeMarkdown(closed)).toBe(closed);
  });

  it('does not treat a dollar inside a closed code fence or inline code as open math', () => {
    const fenced = '```sh\necho $HOME\n```\nprose after';
    expect(streamSafeMarkdown(fenced)).toBe(fenced);
    expect(streamSafeMarkdown('run `echo $HOME` now')).toBe('run `echo $HOME` now');
  });

  it('does not treat intraword underscores or a list bullet as open emphasis', () => {
    expect(streamSafeMarkdown('foo_bar baz')).toBe('foo_bar baz');
    expect(streamSafeMarkdown('* item one\n* item two')).toBe('* item one\n* item two');
  });

  it('still treats an open fence line whose marker is followed by text as code, not a closer', () => {
    expect(streamSafeMarkdown('```\n```not-a-close\nprose line\n')).toBe('```\n```not-a-close\nprose line\n');
  });
});
