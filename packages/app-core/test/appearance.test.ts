// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
});

describe('useAppearance mermaid preference', () => {
  it('defaults to enabled and persists a disabled choice', async () => {
    const first = await import('../src/composables/useAppearance');
    const appearance = first.useAppearance();
    expect(appearance.mermaidEnabled.value).toBe(true);

    appearance.setMermaidEnabled(false);
    expect(localStorage.getItem('kimi-web.mermaid-enabled')).toBe('0');

    vi.resetModules();
    const second = await import('../src/composables/useAppearance');
    expect(second.useAppearance().mermaidEnabled.value).toBe(false);
  });
});
