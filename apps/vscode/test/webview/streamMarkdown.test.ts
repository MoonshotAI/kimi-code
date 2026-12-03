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

  it('does not leak an unterminated code fence body as literal text', () => {
    expect(streamSafeMarkdown('before\n```python\nprint(1)\n')).toBe('before\n');
    expect(streamSafeMarkdown('before\n```python\nprint(1)')).toBe('before\n');
  });

  it('keeps a closed code fence intact', () => {
    const closed = 'before\n```python\nprint(1)\n```\nafter';
    expect(streamSafeMarkdown(closed)).toBe(closed);
  });
});
