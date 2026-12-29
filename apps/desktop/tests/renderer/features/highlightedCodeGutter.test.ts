// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import HighlightedCode from '../../../src/renderer/features/HighlightedCode.vue';

vi.mock('../../../src/renderer/core/composables', () => ({
  useIsDark: () => ref(false),
}));

vi.mock('../../../src/renderer/core/lib', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/renderer/core/lib')>()),
  codeLanguageFromPath: () => undefined,
  logWarn: vi.fn(),
}));

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

function mountCode(props: Record<string, unknown>): HTMLElement {
  const codeProps = ref(props);
  app = createApp({ render: () => h(HighlightedCode, codeProps.value) });
  app.mount(host);
  return host.firstElementChild as HTMLElement;
}

function gutterCh(el: HTMLElement): string {
  return el.style.getPropertyValue('--gutter-ch');
}

describe('HighlightedCode gutter width', () => {
  it('sizes the gutter to 1ch for single-digit line numbers', () => {
    const el = mountCode({ code: 'a\nb\nc', lineNumbers: [1, 2, 3] });
    expect(gutterCh(el)).toBe('1ch');
  });

  it('sizes the gutter to 2ch for 80 lines and expands for five digits', async () => {
    const numbers = Array.from({ length: 80 }, (_, i) => i + 1);
    const el = mountCode({ code: 'x', lineNumbers: numbers });
    expect(gutterCh(el)).toBe('2ch');

    app?.unmount();
    app = createApp({
      render: () => h(HighlightedCode, { code: 'x', lineNumbers: [1, 12345] }),
    });
    app.mount(host);
    await nextTick();
    expect(gutterCh(host.firstElementChild as HTMLElement)).toBe('5ch');
  });

  it('uses the larger of old and new line numbers for diffs and honors expectedMaxLine', () => {
    const diffEl = mountCode({
      lines: [
        { text: 'a', oldNo: 8, newNo: 120 },
        { text: 'b', oldNo: 99, newNo: 9 },
      ],
      lineNumbers: true,
    });
    expect(gutterCh(diffEl)).toBe('3ch');

    app?.unmount();
    app = createApp({
      render: () =>
        h(HighlightedCode, {
          lines: [{ text: 'a', oldNo: 5, newNo: 6 }],
          lineNumbers: true,
          expectedMaxLine: 4200,
        }),
    });
    app.mount(host);
    expect(gutterCh(host.firstElementChild as HTMLElement)).toBe('4ch');
  });
});
