// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import type { FsEntry } from '@moonshot-ai/app-core/api';
import FileTree from '../src/FileTree.vue';

const fakes = vi.hoisted(() => ({
  files: { getSignedFileDownloadUrl: vi.fn() },
  warnings: { pushWarning: vi.fn() },
}));

vi.mock('@moonshot-ai/app-client/stores', () => ({
  filesStore: () => fakes.files,
  useWarningsStore: () => fakes.warnings,
  workspacesStore: () => ({ isLocalWorkspace: true }),
}));

let app: App | null = null;
let host: HTMLDivElement;

const ENTRY: FsEntry = {
  path: 'clip.mp4',
  name: 'clip.mp4',
  kind: 'file',
} as FsEntry;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

function mount(): HTMLDivElement {
  app = createApp({
    render: () => h(FileTree, {
      childrenOf: (path: string) => (path === '.' ? [ENTRY] : []),
      loadingOf: () => false,
      failedOf: () => false,
      expanded: {},
      selectedPath: null,
      cwd: '/workspace',
      rootPath: '.',
    }),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  return host;
}

async function openMenu(): Promise<void> {
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="More actions"]');
  expect(trigger).not.toBeNull();
  trigger!.click();
  await nextTick();
  await nextTick();
}

function menuItem(label: string): HTMLElement | null {
  const items = Array.from(document.body.querySelectorAll<HTMLElement>('.ui-menu-item'));
  return items.find((item) => item.textContent?.trim() === label) ?? null;
}

describe('file tree download action', () => {
  it('downloads through a signed server URL', async () => {
    let capturedHref: string | null = null;
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      capturedHref = this.getAttribute('href');
    });
    fakes.files.getSignedFileDownloadUrl.mockResolvedValue({
      url: '/api/v1/sessions/s1/fs/clip.mp4:download?signature=sig',
      expiresAt: Date.now() + 60_000,
    });
    mount();
    await openMenu();
    const item = menuItem('Download');
    expect(item).not.toBeNull();
    item!.click();
    await nextTick();
    await nextTick();
    expect(fakes.files.getSignedFileDownloadUrl).toHaveBeenCalledWith('clip.mp4');
    expect(click).toHaveBeenCalledOnce();
    expect(capturedHref).toBe('/api/v1/sessions/s1/fs/clip.mp4:download?signature=sig');
    expect(document.body.querySelector('a[download]')).toBeNull();
  });

  it('reports a failure when no signed URL is available', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    fakes.files.getSignedFileDownloadUrl.mockResolvedValue(null);
    mount();
    await openMenu();
    menuItem('Download')!.click();
    await nextTick();
    await nextTick();
    expect(click).not.toHaveBeenCalled();
    expect(fakes.warnings.pushWarning).toHaveBeenCalledWith({
      severity: 'error',
      title: 'Could not download this file',
    });
  });
});