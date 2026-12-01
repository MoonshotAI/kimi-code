// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import { OpenInServiceKey } from '@moonshot-ai/app-client/contracts';
import type { FileData } from '@moonshot-ai/app-core/client/types';
import FilePreview from '../src/FilePreview.vue';
import OpenInMenu from '../src/chat/OpenInMenu.vue';

vi.mock('@moonshot-ai/app-markdown', () => ({ Markdown: { template: '<div />' } }));
vi.mock('@moonshot-ai/app-client/stores', () => ({ useWarningsStore: () => ({ pushWarning: () => {} }) }));

const TEXT_FILE: FileData = {
  path: '/work/notes.md',
  content: '# hi',
  encoding: 'utf8',
  mime: 'text/markdown',
  isBinary: false,
  size: 4,
};

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } });
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  Reflect.deleteProperty(navigator, 'clipboard');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount(component: unknown, props: Record<string, unknown>): void {
  app = createApp({ render: () => h(component as never, props) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('i', { 'data-icon': name }) }));
  app.provide(OpenInServiceKey, undefined);
  app.mount(host);
}

async function clickAndSettle(button: HTMLElement): Promise<void> {
  button.click();
  await vi.advanceTimersByTimeAsync(0);
  await nextTick();
}

describe('copy feedback timers', () => {
  it('keeps the FilePreview path feedback when the path is copied twice in a row', async () => {
    vi.useFakeTimers();
    mount(FilePreview, { file: TEXT_FILE, loading: false });
    await nextTick();
    const button = host.querySelector<HTMLElement>('button[aria-label="Copy path"]');
    expect(button).not.toBeNull();

    await clickAndSettle(button!);
    expect(host.querySelector('button.copied')).not.toBeNull();

    vi.advanceTimersByTime(600);
    await clickAndSettle(button!);
    expect(host.querySelector('button.copied')).not.toBeNull();

    // 1400 ms after the first copy: its timer must not clear the second copy's feedback.
    vi.advanceTimersByTime(800);
    await nextTick();
    expect(host.querySelector('button.copied')).not.toBeNull();

    vi.advanceTimersByTime(700);
    await nextTick();
    expect(host.querySelector('button.copied')).toBeNull();
  });

  it('keeps the OpenInMenu path feedback when the path is copied twice in a row', async () => {
    vi.useFakeTimers();
    mount(OpenInMenu, { filePath: '/work/notes.md' });
    await nextTick();
    const button = host.querySelector<HTMLElement>('button.open-in-main');
    expect(button).not.toBeNull();
    expect(host.querySelector('[data-icon="link"]')).not.toBeNull();

    await clickAndSettle(button!);
    expect(host.querySelector('[data-icon="check"]')).not.toBeNull();

    vi.advanceTimersByTime(500);
    await clickAndSettle(button!);
    expect(host.querySelector('[data-icon="check"]')).not.toBeNull();

    // 1200 ms after the first copy: its timer must not clear the second copy's feedback.
    vi.advanceTimersByTime(700);
    await nextTick();
    expect(host.querySelector('[data-icon="check"]')).not.toBeNull();

    vi.advanceTimersByTime(600);
    await nextTick();
    expect(host.querySelector('[data-icon="link"]')).not.toBeNull();
  });

  it('clears the pending OpenInMenu feedback timer on unmount', async () => {
    vi.useFakeTimers();
    mount(OpenInMenu, { filePath: '/work/notes.md' });
    await nextTick();
    await clickAndSettle(host.querySelector<HTMLElement>('button.open-in-main')!);
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    app?.unmount();
    app = null;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears the pending FilePreview feedback timer on unmount', async () => {
    vi.useFakeTimers();
    mount(FilePreview, { file: TEXT_FILE, loading: false });
    await nextTick();
    await clickAndSettle(host.querySelector<HTMLElement>('button[aria-label="Copy path"]')!);
    expect(host.querySelector('button.copied')).not.toBeNull();
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    app?.unmount();
    app = null;
    expect(vi.getTimerCount()).toBe(0);
  });
});
