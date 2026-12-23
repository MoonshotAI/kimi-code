import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/renderer/markdown', async () => {
  const vue = await import('vue');
  return {
    Markdown: vue.defineComponent({ name: 'Markdown', setup: () => () => vue.h('div') }),
  };
});

vi.mock('vue-i18n', async (importActual) => {
  const actual = await importActual<typeof import('vue-i18n')>();
  return { ...actual, useI18n: () => ({ t: (key: string) => key }) };
});

import { ChatPane, TurnFilesSummary } from '../../src/renderer/features';

function propDefault(component: unknown, name: string): unknown {
  const props = (component as { props?: Record<string, { default?: unknown }> }).props;
  return props?.[name]?.default;
}

describe('TurnFilesSummary interactivity', () => {
  it('defaults the interactive flag to true at both boundaries', () => {
    expect(propDefault(TurnFilesSummary, 'interactive')).toBe(true);
    expect(propDefault(ChatPane, 'turnFilesInteractive')).toBe(true);
  });
});
