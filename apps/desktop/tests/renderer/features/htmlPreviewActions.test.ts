// @vitest-environment jsdom
import { createApp, h, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { OpenWithDefaultAppKey } from '../../../src/renderer/client/contracts';
import { OpenHtmlFileInPanelKey } from '../../../src/renderer/core/contracts';
import type { FileData } from '../../../src/renderer/core/client/types';
import FilePreview from '../../../src/renderer/features/FilePreview.vue';

vi.mock('../../../src/renderer/markdown', () => ({
  Markdown: { template: '<div />' },
}));

const workspaceLocation = vi.hoisted(() => ({ local: { value: true } }));
vi.mock('../../../src/renderer/client/stores', () => ({
  useWarningsStore: () => ({ pushWarning: () => {} }),
}));
vi.mock('../../../src/renderer/client/composables', async () => {
  const { toRef } = await import('vue');
  return {
    useWorkspaceViews: () => ({ isLocalWorkspace: toRef(() => workspaceLocation.local.value) }),
    useIsMobile: () => toRef(() => false),
  };
});

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  workspaceLocation.local.value = true;
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

const SYSTEM_LABEL = 'Open in system browser';
const PANEL_LABEL = 'Open in side panel browser';

function mount(component: object, props: Record<string, unknown>, injections: { openWithDefaultApp?: (path: string) => Promise<boolean>; openInPanel?: (target: { path: string }) => void } = {}) {
  app = createApp({ render: () => h(component, props) });
  app.use(createKimiI18n({ locale: 'en' }));
  if (injections.openWithDefaultApp !== undefined) app.provide(OpenWithDefaultAppKey, injections.openWithDefaultApp);
  if (injections.openInPanel !== undefined) app.provide(OpenHtmlFileInPanelKey, () => injections.openInPanel);
  app.mount(host);
  return host;
}

function htmlFile(path = '/work/site/index.html'): FileData {
  return { path, content: '<h1>Hi</h1>', encoding: 'utf-8', mime: 'text/html', isBinary: false, size: 12 };
}

describe('file preview toolbar', () => {
  it('shows both open actions for an HTML file and routes them with its path', () => {
    const openWithDefaultApp = vi.fn(async () => true);
    const openInPanel = vi.fn();
    const el = mount(FilePreview, { file: htmlFile(), loading: false }, { openWithDefaultApp, openInPanel });
    const system = el.querySelector<HTMLButtonElement>(`button[aria-label="${SYSTEM_LABEL}"]`);
    const panel = el.querySelector<HTMLButtonElement>(`button[aria-label="${PANEL_LABEL}"]`);
    expect(system).not.toBeNull();
    expect(panel).not.toBeNull();
    system!.click();
    expect(openWithDefaultApp).toHaveBeenCalledWith('/work/site/index.html');
    panel!.click();
    expect(openInPanel).toHaveBeenCalledWith({ path: '/work/site/index.html' });
  });

  it('shows no open actions for an HTML file on a remote device', () => {
    workspaceLocation.local.value = false;
    const el = mount(FilePreview, { file: htmlFile(), loading: false }, { openWithDefaultApp: vi.fn(async () => true), openInPanel: vi.fn() });
    expect(el.querySelector(`button[aria-label="${SYSTEM_LABEL}"]`)).toBeNull();
    expect(el.querySelector(`button[aria-label="${PANEL_LABEL}"]`)).toBeNull();
  });

  it('shows no open actions for a non-HTML file', () => {
    const el = mount(FilePreview, { file: { ...htmlFile('/work/src/main.ts'), mime: 'text/plain', languageId: 'typescript' }, loading: false }, { openWithDefaultApp: vi.fn(async () => true), openInPanel: vi.fn() });
    expect(el.querySelector(`button[aria-label="${SYSTEM_LABEL}"]`)).toBeNull();
    expect(el.querySelector(`button[aria-label="${PANEL_LABEL}"]`)).toBeNull();
  });

  it('shows no open actions for an HTML file without an HTML extension', () => {
    const openInPanel = vi.fn();
    const el = mount(FilePreview, { file: { ...htmlFile('/work/site/template'), languageId: 'html' }, loading: false }, { openWithDefaultApp: vi.fn(async () => true), openInPanel });
    expect(el.querySelector(`button[aria-label="${SYSTEM_LABEL}"]`)).toBeNull();
    expect(el.querySelector(`button[aria-label="${PANEL_LABEL}"]`)).toBeNull();
    expect(openInPanel).not.toHaveBeenCalled();
  });
});
