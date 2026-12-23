// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Uploaded = { fileId: string; name: string; mediaType: string } | null;

const client = vi.hoisted(() => ({ upload: vi.fn<() => Promise<Uploaded>>(), sessionId: '', sessions: 0 }));

vi.mock('../../../src/renderer/client/composables', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/composables')>()),
    useConversationStatus: () => ({ status: vue.ref({}) }),
    useActiveSkills: () => ({ skills: vue.ref([]), skillsLoaded: vue.ref(true) }),
  };
});
vi.mock('../../../src/renderer/client/stores', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/stores')>()),
    configStore: () => vue.reactive({ experimentalFlags: vue.ref({}) }),
  };
});
vi.mock('../../../src/renderer/client/client', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { ref } = await import('vue');
  const off = Object.fromEntries(
    ['working', 'isStartingFirstPrompt', 'inFlight', 'planMode', 'planArmed', 'swarmMode', 'towerMode', 'goalMode'].map((name) => [name, ref(false)]),
  );
  const none = Object.fromEntries(['goal', 'chatGateVerdict', 'promptPrediction'].map((name) => [name, ref(null)]));
  const lists = Object.fromEntries(['queued', 'activationBadges', 'models', 'recentModelIds'].map((name) => [name, ref([])]));
  return {
    ...actual,
    useKimiWebClient: () => ({
      ...off,
      ...none,
      ...lists,
      activeSessionId: ref(client.sessionId),
      activeSessionEnvironment: ref('local'),
      activity: ref('idle'),
      thinking: ref('high'),
      uploadImage: client.upload,
      acceptPromptPrediction: () => null,
      handlePromptPredictionInput: vi.fn(),
      handlePromptPredictionSubmit: vi.fn(),
    }),
  };
});

import { createKimiI18n } from '../../../src/renderer/i18n';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { createFakeKimiWebApi, showOnlyWorkspace } from '../../../src/renderer/client/testing';
import { liveComposerEditorFor } from '../../../src/renderer/editor/runtime';
import Composer from '../../../src/renderer/features/composer/Composer.vue';

interface Submitted {
  text: string;
  attachments?: readonly { fileId?: string }[];
}

let app: App;
let host: HTMLDivElement;
let submitted: Submitted[];

function drop(file: File): void {
  const item = { kind: 'file', type: file.type, getAsFile: () => file, webkitGetAsEntry: () => null };
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: { items: [item], files: [file], types: ['Files'], getData: () => '' } });
  host.querySelector('.composer')!.dispatchEvent(event);
}

function attachment(name: string): HTMLElement | null {
  return host.querySelector<HTMLElement>(`button[aria-label^="${name}"]`);
}

async function pressEnter(): Promise<void> {
  host.querySelector('.ProseMirror')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await nextTick();
}

beforeEach(() => {
  showOnlyWorkspace('ws-1');
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () => ({ font: '', measureText: (text: string) => ({ width: text.length * 8 }) }),
  });
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:dropped-image');
  vi.spyOn(URL, 'revokeObjectURL').mockReturnValue(undefined);
  initClientApi(createFakeKimiWebApi());
  client.sessionId = `session-${++client.sessions}`;
  submitted = [];
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(Composer, { onSubmit: (payload: Submitted) => submitted.push(payload) }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
});

afterEach(() => {
  app.unmount();
  host.remove();
  resetClientApi();
  client.upload.mockReset();
  vi.restoreAllMocks();
});

describe('an attachment whose upload fails', () => {
  it.each([
    ['the server refuses the file', async () => null],
    ['the upload throws', async () => { throw new Error('connection lost'); }],
  ])('is marked as failed and holds the message back until the user drops it again, when %s', async (_reason, fail) => {
    const image = new File(['pixels'], 'chart.png', { type: 'image/png', lastModified: 1 });
    liveComposerEditorFor(client.sessionId)!.insertTextAt(0, 'Read the chart');
    client.upload.mockImplementationOnce(fail);

    drop(image);
    await vi.waitFor(() => expect(attachment('chart.png')?.getAttribute('aria-label')).toBe('chart.png Failed'));
    await pressEnter();
    expect(submitted).toEqual([]);

    client.upload.mockResolvedValueOnce({ fileId: 'file-1', name: 'chart.png', mediaType: 'image/png' });
    drop(image);
    await vi.waitFor(() => expect(attachment('chart.png')?.getAttribute('aria-label')).toBe('chart.png'));
    await pressEnter();

    expect(submitted.map((payload) => payload.attachments?.map((item) => item.fileId))).toEqual([['file-1']]);
    expect(submitted[0]?.text).toContain('Read the chart');
  });
});
