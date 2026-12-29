// @vitest-environment jsdom
import { createApp, h, nextTick, ref, unref, type App, type Ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { OpenInServiceKey, OpenWithDefaultAppKey, type OpenInService } from '../../../src/renderer/client/contracts';
import type { AppHost } from '../../../src/renderer/core/api';
import type { FileData } from '../../../src/renderer/core/client/types';
import { hostsStore } from '../../../src/renderer/client/stores/hosts';
import FilePreview from '../../../src/renderer/features/FilePreview.vue';

const fakes = vi.hoisted(() => ({
  setLocal: (_local: boolean): void => {},
  pushWarning: vi.fn(),
}));

vi.mock('../../../src/renderer/client/composables/useWorkspaceViews', async () => {
  const { computed, ref: vueRef } = await import('vue');
  const local = vueRef(true);
  fakes.setLocal = (next) => { local.value = next; };
  return {
    useWorkspaceViews: () => ({
      isLocalWorkspace: computed(() => local.value),
      activeWorkspaceId: computed(() => null),
      visibleWorkspace: computed(() => (local.value ? null : { id: 'ws1', hostId: 'host-ssh-1' })),
      mergedWorkspaces: computed(() => []),
      workspaceRecencyKeys: computed(() => new Map()),
    }),
  };
});

vi.mock('../../../src/renderer/client/stores/warnings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/renderer/client/stores/warnings')>()),
  useWarningsStore: () => ({ pushWarning: fakes.pushWarning }),
}));

vi.mock('../../../src/renderer/markdown', () => ({ Markdown: { render: () => null } }));
vi.mock('../../../src/renderer/features/HighlightedCode.vue', () => ({ default: { render: () => null } }));

const REMOTE_FILE = '/srv/sample-notes-app/notes.md';
const TEXT_FILE: FileData = {
  path: REMOTE_FILE,
  content: 'sample note body',
  encoding: 'utf-8',
  mime: 'text/markdown',
  isBinary: false,
  size: 15,
};

let app: App | null = null;
let root: HTMLDivElement;
let localService: OpenInService & { open: ReturnType<typeof vi.fn> };
let bridge: {
  listOpenInApps: ReturnType<typeof vi.fn<(filePath?: string) => Promise<{ id: string; label: string }[]>>>;
  openInApp: ReturnType<typeof vi.fn>;
  openRemoteInApp: ReturnType<typeof vi.fn>;
};

async function mountPreview(options: {
  line?: number;
  openWithDefaultApp?: (path: string) => Promise<boolean>;
  file?: FileData | null;
  displayPath?: string | Ref<string>;
  downloadUrl?: string;
} = {}) {
  fakes.setLocal(false);
  root = document.createElement('div');
  document.body.append(root);
  app = createApp({
    render: () =>
      h(FilePreview, {
        file: options.file === undefined ? TEXT_FILE : options.file,
        loading: options.file === null,
        displayPath: unref(options.displayPath) ?? REMOTE_FILE,
        downloadUrl: options.downloadUrl,
        line: options.line,
        externalActions: false,
      }),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(OpenInServiceKey, localService);
  if (options.openWithDefaultApp !== undefined) app.provide(OpenWithDefaultAppKey, options.openWithDefaultApp);
  app.mount(root);
  await nextTick();
}

async function openMenu(): Promise<HTMLElement[]> {
  document.querySelector<HTMLButtonElement>('.open-in-caret')!.click();
  await nextTick();
  return Array.from(document.querySelectorAll<HTMLElement>('.open-in-menu .om-label'));
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  fakes.pushWarning.mockReset();
  localService = { catalog: vi.fn(async () => []), open: vi.fn(async () => true), icon: () => '' };
  hostsStore().byId = { 'host-ssh-1': { id: 'host-ssh-1', host: 'dev@sample-remote-box' } as AppHost };
  bridge = {
    listOpenInApps: vi.fn(async () => [
      { id: 'vscode', label: 'VS Code' },
      { id: 'cursor', label: 'Cursor' },
      { id: 'zed', label: 'Zed' },
      { id: 'finder', label: 'Finder' },
    ]),
    openInApp: vi.fn(async () => ({ ok: true })),
    openRemoteInApp: vi.fn(async () => ({ ok: true })),
  };
  (window as unknown as { kimiDesktop?: unknown }).kimiDesktop = bridge;
});

afterEach(() => {
  app?.unmount();
  app = null;
  document.body.innerHTML = '';
  delete (window as unknown as { kimiDesktop?: unknown }).kimiDesktop;
  vi.unstubAllGlobals();
});

describe('FilePreview Open in for SSH workspaces', () => {
  it('lists only whitelisted remote editors and opens with ssh host and line', async () => {
    await mountPreview({ line: 4 });

    await vi.waitFor(() => expect(root.querySelector('.open-in')).not.toBeNull());
    expect(bridge.listOpenInApps).toHaveBeenCalledWith(REMOTE_FILE);

    const items = await openMenu();
    expect(items.map((el) => el.textContent)).toEqual(['VS Code', 'Cursor', 'Zed']);

    items[1]!.closest('button')!.click();
    await vi.waitFor(() =>
      expect(bridge.openRemoteInApp).toHaveBeenCalledExactlyOnceWith({
        appId: 'cursor',
        path: REMOTE_FILE,
        host: 'dev@sample-remote-box',
        line: 4,
      }),
    );
    expect(localService.open).not.toHaveBeenCalled();
    expect(bridge.openInApp).not.toHaveBeenCalled();
  });

  it('omits line when absent and warns when remote open fails', async () => {
    bridge.listOpenInApps.mockResolvedValue([{ id: 'zed', label: 'Zed' }]);
    bridge.openRemoteInApp.mockResolvedValue({ ok: false, error: 'Failed to open URI' });
    await mountPreview();

    await vi.waitFor(() => expect(root.querySelector('.open-in-main')).not.toBeNull());
    root.querySelector<HTMLButtonElement>('.open-in-main')!.click();

    await vi.waitFor(() =>
      expect(fakes.pushWarning).toHaveBeenCalledWith(
        expect.objectContaining({ severity: 'warning', message: 'Failed to open URI' }),
      ),
    );
    expect(bridge.openRemoteInApp).toHaveBeenCalledExactlyOnceWith({
      appId: 'zed',
      path: REMOTE_FILE,
      host: 'dev@sample-remote-box',
    });
  });

  it('supports Windows drive paths for VS Code/Cursor while filtering out Zed and hiding Open in for UNC paths or PDFs', async () => {
    bridge.listOpenInApps.mockImplementation((filePath?: string) =>
      Promise.resolve(
        filePath?.endsWith('.pdf')
          ? [{ id: 'preview', label: 'Preview' }]
          : [
              { id: 'vscode', label: 'VS Code' },
              { id: 'cursor', label: 'Cursor' },
              { id: 'zed', label: 'Zed' },
            ],
      ),
    );
    const displayPath = ref(REMOTE_FILE);
    await mountPreview({ file: null, displayPath });

    await vi.waitFor(() => expect(root.querySelector('.open-in')).not.toBeNull());
    expect((await openMenu()).map((el) => el.textContent)).toEqual(['VS Code', 'Cursor', 'Zed']);

    displayPath.value = 'C:\\work\\notes.md';
    await vi.waitFor(async () => {
      expect(root.querySelector('.open-in')).not.toBeNull();
      expect((await openMenu()).map((el) => el.textContent)).toEqual(['VS Code', 'Cursor']);
    });

    displayPath.value = REMOTE_FILE;
    await vi.waitFor(async () => {
      expect(root.querySelector('.open-in')).not.toBeNull();
      expect((await openMenu()).map((el) => el.textContent)).toEqual(['VS Code', 'Cursor', 'Zed']);
    });

    displayPath.value = '/srv/docs/manual.pdf';
    await vi.waitFor(() => expect(root.querySelector('.open-in')).toBeNull());

    displayPath.value = '\\\\server\\share\\notes.md';
    await nextTick();
    expect(root.querySelector('.open-in')).toBeNull();
    expect(root.querySelector('button[aria-label="Copy path"]')).not.toBeNull();

    displayPath.value = REMOTE_FILE;
    bridge.listOpenInApps.mockResolvedValue([{ id: 'finder', label: 'Finder' }]);
    await vi.waitFor(() => expect(root.querySelector('.open-in')).toBeNull());
  });

  it('keeps copy content and download in the more-actions menu alongside Open in', async () => {
    await mountPreview({ downloadUrl: 'http://127.0.0.1:58627/files/notes.md' });

    await vi.waitFor(() => expect(root.querySelector('.open-in')).not.toBeNull());
    root.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!.click();
    await nextTick();

    expect(Array.from(root.querySelectorAll('.fp-menu button')).map((el) => el.textContent?.trim())).toEqual([
      'Copy',
      'Download',
    ]);
  });

  it('hides Open in default app for Office documents in SSH workspaces', async () => {
    const officeFile: FileData = {
      path: '/srv/docs/report.docx',
      content: '',
      encoding: 'base64',
      mime: 'application/octet-stream',
      isBinary: true,
      size: 4096,
    };
    await mountPreview({ file: officeFile, displayPath: officeFile.path, openWithDefaultApp: vi.fn(async () => true) });

    expect(root.textContent).not.toContain('Open in default app');
  });
});
