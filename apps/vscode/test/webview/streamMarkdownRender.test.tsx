import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';

import { Markdown } from '@/components/Markdown';

function renderMarkdown(content: string, streaming: boolean): HTMLElement {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { container } = render(<Markdown content={content} streaming={streaming} />, { wrapper });
  return container;
}

describe('Markdown streaming render (issue #4759)', () => {
  it('does not show an unclosed inline-math delimiter as literal text while streaming', () => {
    const container = renderMarkdown('- $\\nabla\\times\\mathbf{u}', true);
    expect(container.textContent).not.toContain('nabla');
    expect(container.textContent).not.toContain('$');
  });

  it('does not show an unpaired bold delimiter as literal text while streaming', () => {
    const container = renderMarkdown('速度的**', true);
    expect(container.textContent).not.toContain('**');
    expect(container.textContent).toBe('速度的');
  });

  it('keeps the closed part of a partially streamed line visible while streaming', () => {
    const container = renderMarkdown('- $\\nabla\\times\\mathbf{u}$：速度的**', true);
    expect(container.textContent).toContain('速度的');
    expect(container.textContent).not.toContain('**');
  });

  it('renders the full content once streaming has finished', () => {
    const full = '- $\\nabla\\times\\mathbf{u}$：速度的**旋度**，结果是向量；';
    const container = renderMarkdown(full, false);
    expect(container.textContent).toContain('旋度');
    expect(container.textContent).toContain('nabla');
  });
});
