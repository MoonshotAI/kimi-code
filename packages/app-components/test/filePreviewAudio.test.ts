// @vitest-environment jsdom
import { createApp, h, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { OpenInServiceKey, OpenWithDefaultAppKey } from '@moonshot-ai/app-client/contracts';
import type { FileData } from '@moonshot-ai/app-core/client/types';
import FilePreview from '../src/FilePreview.vue';

vi.mock('@moonshot-ai/app-markdown', () => ({
  Markdown: { template: '<div />' },
}));

vi.mock('@moonshot-ai/app-client/stores', () => ({ useWarningsStore: () => ({ pushWarning: () => {} }) }));

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  vi.unstubAllGlobals();
});

function audioFile(overrides: Partial<FileData> = {}): FileData {
  return {
    path: 'media/clip.mp3',
    content: '',
    encoding: 'base64',
    mime: 'audio/mpeg',
    isBinary: true,
    size: 2_048_000,
    ...overrides,
  };
}

function mount(file: FileData, mediaUrl?: string): HTMLDivElement {
  app = createApp({ render: () => h(FilePreview, { file, loading: false, mediaUrl }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(OpenInServiceKey, undefined);
  app.provide(OpenWithDefaultAppKey, undefined);
  app.mount(host);
  return host;
}

describe('audio file preview', () => {
  it('plays an mp3 through an audio element instead of the binary card', () => {
    const signedUrl = '/api/v1/sessions/s1/fs/media/clip.mp3:download?allow_external_symlinks=true&signature=sig';
    const el = mount(audioFile(), signedUrl);
    const audio = el.querySelector('audio');
    expect(audio).not.toBeNull();
    expect(audio!.getAttribute('src')).toBe(signedUrl);
    expect(audio!.hasAttribute('controls')).toBe(true);
    expect(el.textContent).not.toContain("Can't preview this file");
  });

  it('renders a WAV file through the same audio element', () => {
    const el = mount(audioFile({ path: 'media/clip.wav', mime: 'audio/wav' }), 'blob:wav');
    expect(el.querySelector('audio')?.getAttribute('src')).toBe('blob:wav');
  });

  it('reports an unavailable audio file when no source can be resolved', () => {
    const el = mount(audioFile());
    expect(el.querySelector('audio')).toBeNull();
    expect(el.textContent).toContain('Audio file');
  });
});