// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { createApp, defineComponent, h, inject, nextTick, reactive, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  turns: { value: [] as unknown[] },
  status: { value: { cwd: '/srv/app' } as { cwd?: string } },
  showActionToast: vi.fn(),
  update: { value: { state: 'idle' } as Record<string, unknown> },
  check: vi.fn(async () => ({ outcome: 'latest' })),
  api: {
    getFileBlob: vi.fn(async (_file: string) => new Blob(['file'])),
    getSessionMediaBlob: vi.fn(async (_session: string, _file: string) => new Blob(['media'])),
    getClientConfig: vi.fn(async (_name: string, _options: unknown): Promise<unknown> => ({})),
  },
}));

vi.mock('../../src/renderer/lib/track', () => ({ track: vi.fn() }));
vi.mock('../../src/renderer/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getKimiWebApi: () => mocks.api,
}));
vi.mock('../../src/renderer/client/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getClientApi: () => mocks.api,
}));
vi.mock('../../src/renderer/client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/client/composables')>();
  const vue = await import('vue');
  mocks.update = vue.ref<Record<string, unknown>>({ state: 'idle' });
  return {
    ...actual,
    useMainTranscript: () => ({ turns: mocks.turns }),
    useConversationStatus: () => ({ status: mocks.status }),
    useSessionToasts: () => ({ showActionToast: mocks.showActionToast }),
    useUpdateStatus: () => ({ status: mocks.update, canCheck: true, check: mocks.check, download: vi.fn(), install: vi.fn(async () => {}) }),
  };
});

import { useAuthorizedMediaUrl } from '../../src/renderer/client/composables';
import { configStore } from '../../src/renderer/client/stores';
import { useForcedUpgrade } from '../../src/renderer/composables/useForcedUpgrade';
import { useMediaLightbox } from '../../src/renderer/composables/useMediaLightbox';
import { OpenMarkdownImageKey } from '../../src/renderer/core/contracts';

let app: App | undefined;

function mountHook<T>(setup: () => T, child?: () => void): T {
  let result!: T;
  const Child = defineComponent({ setup() { child?.(); return () => h('i'); } });
  app = createApp(defineComponent({ setup() { result = setup(); return () => h(Child); } }));
  app.mount(document.createElement('div'));
  return result;
}

async function flush(): Promise<void> {
  for (let round = 0; round < 10; round++) {
    await Promise.resolve();
    await nextTick();
  }
}
let urls: string[] = [];
let revoked: string[] = [];

beforeEach(() => {
  setActivePinia(createPinia());
  mocks.turns.value = [];
  mocks.status.value = { cwd: '/srv/app' };
  mocks.update.value = { state: 'idle' };
  urls = [];
  revoked = [];
  Object.assign(URL, {
    createObjectURL: () => { const url = `blob:${urls.length + 1}`; urls.push(url); return url; },
    revokeObjectURL: (url: string) => { revoked.push(url); },
  });
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  Reflect.deleteProperty(URL, 'createObjectURL');
  Reflect.deleteProperty(URL, 'revokeObjectURL');
});

describe('the media window', () => {
  const image = (fileId: string) => ({ kind: 'image', url: `https://media.example/${fileId}`, fileId, sessionId: 's1', name: `${fileId}.png` });

  it('opens on the requested picture and forgets everything once closed', () => {
    const lightbox = mountHook(() => useMediaLightbox());
    const media = { kind: 'image' as const, url: 'https://media.example/a' };
    const thumb = document.createElement('img');
    lightbox.onOpenMedia({ media, originImg: thumb, images: [media], imageIndex: 0 });
    expect(lightbox.mediaLightbox.value).toEqual(media);
    expect(lightbox.mediaLightboxImg.value).toBe(thumb);
    expect(lightbox.mediaLightboxImages.value).toEqual([media]);
    expect(lightbox.mediaLightboxIndex.value).toBe(0);
    lightbox.closeMediaLightbox();
    expect(lightbox.mediaLightbox.value).toBeNull();
    expect(lightbox.mediaLightboxImg.value).toBeNull();
    expect(lightbox.mediaLightboxImages.value).toBeUndefined();
    expect(lightbox.mediaLightboxIndex.value).toBeUndefined();
  });

  it.each([
    ['/srv/app', 'docs/a.png', '/srv/app/docs/a.png'],
    ['/srv/app', '/tmp/a.png', '/tmp/a.png'],
    [undefined, 'docs/a.png', undefined],
    ['/srv/app', undefined, undefined],
  ])('knows the file behind a markdown picture (project %s, path %s)', (cwd, path, expected) => {
    mocks.status.value = { cwd };
    let open: ((request: { src: string; alt: string; path?: string }) => void) | undefined;
    const lightbox = mountHook(() => useMediaLightbox(), () => { open = inject(OpenMarkdownImageKey) as typeof open; });
    open!({ src: 'https://media.example/a', alt: 'A', path });
    expect(lightbox.mediaLightbox.value).toMatchObject({ kind: 'image', url: 'https://media.example/a', name: 'A' });
    expect(lightbox.mediaLightbox.value?.path).toBe(expected);
  });

  it('steps through the pictures of the conversation only for one that belongs to it', () => {
    mocks.turns.value = [{ attachments: [image('a'), image('b')] }];
    const lightbox = mountHook(() => useMediaLightbox());
    lightbox.onAttachmentOpen(image('b'));
    expect(lightbox.mediaLightbox.value?.fileId).toBe('b');
    expect(lightbox.mediaLightboxImages.value?.map((item) => item.fileId)).toEqual(['a', 'b']);
    lightbox.onAttachmentOpen(image('elsewhere'));
    expect(lightbox.mediaLightbox.value?.fileId).toBe('elsewhere');
    expect(lightbox.mediaLightboxImages.value).toBeUndefined();
  });

  it('says so when a file cannot be shown, and downloads nothing', async () => {
    const lightbox = mountHook(() => useMediaLightbox());
    lightbox.onAttachmentOpen({ url: '', fileId: 'f1', name: 'archive.zip', mediaType: 'application/zip' });
    await flush();
    expect(mocks.showActionToast).toHaveBeenCalledExactlyOnceWith({ kind: 'attachmentOpen', name: 'archive.zip' });
    expect(mocks.api.getFileBlob).not.toHaveBeenCalled();
    expect(lightbox.mediaLightbox.value).toBeNull();
  });

  it('loads the preview of an attachment from its session, or from the uploads without one', async () => {
    const lightbox = mountHook(() => useMediaLightbox());
    expect(await lightbox.resolveAttachmentPreviewUrl({ fileId: 'f1', sessionId: 's1' })).toBe('blob:1');
    expect(mocks.api.getSessionMediaBlob).toHaveBeenCalledExactlyOnceWith('s1', 'f1');
    expect(await lightbox.resolveAttachmentPreviewUrl({ fileId: 'f2' })).toBe('blob:2');
    expect(mocks.api.getFileBlob).toHaveBeenCalledExactlyOnceWith('f2');
    mocks.api.getFileBlob.mockRejectedValueOnce(new Error('gone'));
    expect(await lightbox.resolveAttachmentPreviewUrl({ fileId: 'f3' })).toBeNull();
  });
});

describe('authorized media', () => {
  it('waits until it is near the screen before loading', async () => {
    let appear!: () => void;
    const disconnect = vi.fn();
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) { appear = () => callback([{ isIntersecting: true }]); }
      observe() {}
      disconnect() { disconnect(); }
    });
    const url = mountHook(() => useAuthorizedMediaUrl(ref(document.createElement('img')), { url: '/files/f1', fileId: 'f1', sessionId: 's1' }));
    await flush();
    expect(mocks.api.getSessionMediaBlob).not.toHaveBeenCalled();
    expect(url.value).toBe('');
    appear();
    await flush();
    expect(mocks.api.getSessionMediaBlob).toHaveBeenCalledExactlyOnceWith('s1', 'f1');
    expect(url.value).toBe('blob:1');
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it('drops an answer that arrives after another file was asked for, and frees the last one on leaving', async () => {
    const answers: Array<(blob: Blob) => void> = [];
    mocks.api.getFileBlob.mockImplementation(() => new Promise<Blob>((resolve) => { answers.push(resolve); }));
    const props = reactive({ url: '', fileId: 'old' });
    const url = mountHook(() => useAuthorizedMediaUrl(ref(null), props));
    await flush();
    props.fileId = 'new';
    await flush();
    answers[1]!(new Blob(['new']));
    await flush();
    expect(url.value).toBe('blob:1');
    answers[0]!(new Blob(['old']));
    await flush();
    expect(url.value).toBe('blob:1');
    expect(revoked).toEqual(['blob:2']);
    app!.unmount();
    app = undefined;
    expect(revoked).toEqual(['blob:2', 'blob:1']);
    mocks.api.getFileBlob.mockReset();
    mocks.api.getFileBlob.mockImplementation(async () => new Blob(['file']));
  });
});

describe('forced upgrade', () => {
  async function start(version: string) {
    vi.stubEnv('DEV', false);
    vi.stubGlobal('__KIMI_CLIENT_VERSION__', version);
    mocks.api.getClientConfig.mockResolvedValue({ desktopMinVersion: '2.0.0' });
    configStore().config = {} as never;
    const upgrade = mountHook(() => useForcedUpgrade());
    return { upgrade, required: await upgrade.evaluate() };
  }

  it('asks the server for the policy and is required below the minimum version', async () => {
    const { upgrade, required } = await start('1.0.0');
    expect(required).toBe(true);
    expect(mocks.api.getClientConfig).toHaveBeenCalledExactlyOnceWith('client_upgrade_policy', { background: false });
    expect(upgrade.minimumVersion.value).toBe('2.0.0');
    expect(upgrade.currentVersion).toBe('1.0.0');
  });

  it('is not required at the minimum version', async () => {
    expect((await start('2.0.0')).required).toBe(false);
  });

  it('does not even ask for a preview build', async () => {
    expect((await start('1.0.0-preview.1')).required).toBe(false);
    expect(mocks.api.getClientConfig).not.toHaveBeenCalled();
  });

  it('follows the progress and the notes of the update', async () => {
    const { upgrade } = await start('1.0.0');
    expect(upgrade.percent.value).toBe(0);
    mocks.update.value = { state: 'downloading', percent: 40, releaseNotes: { en: 'Faster' } };
    expect(upgrade.percent.value).toBe(40);
    expect(upgrade.releaseNotes.value).toEqual({ en: 'Faster' });
  });
});
