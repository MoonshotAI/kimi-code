// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({
  session: 0,
  notify: vi.fn(),
  uploadImage: vi.fn<(file: Blob, name?: string) => Promise<{ fileId: string; mediaType: string } | null>>(),
}));

vi.mock('../../../src/renderer/client/composables', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/composables')>()),
    useConversationStatus: () => ({ status: vue.ref({}) }),
    useModelProvider: () => ({ models: vue.ref([]), recentModelIds: vue.ref([]) }),
    useActiveSkills: () => ({ skills: vue.ref([]), skillsLoaded: vue.ref(true) }),
    useModelSwitching: () => ({ setThinking: vi.fn(), selectModel: vi.fn() }),
    useQueuedPrompts: () => ({ queued: vue.ref([]) }),
    usePromptPipeline: () => ({ uploadImage: client.uploadImage }),
    useChatGate: () => ({ chatGateVerdict: vue.ref(null) }),
    usePromptPrediction: () => ({
      promptPrediction: vue.ref(null),
      acceptPromptPrediction: vi.fn(() => null),
      handlePromptPredictionInput: vi.fn(),
      handlePromptPredictionSubmit: vi.fn(),
    }),
    useSessionActivity: () => ({
      activity: vue.ref('idle'),
      working: vue.ref(false),
      isStartingFirstPrompt: vue.ref(false),
      inFlight: vue.ref(false),
    }),
    useActiveSession: () => ({ activeSessionEnvironment: vue.ref('local') }),
    useConversationViews: () => ({ goal: vue.ref(null), activationBadges: vue.ref([]) }),
  };
});
vi.mock('../../../src/renderer/client/stores', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/stores')>()),
    configStore: () => vue.reactive({ experimentalFlags: vue.ref({}) }),
    warningsStore: () => vue.reactive({ pushWarning: client.notify }),
    modeStore: () => vue.reactive({
      thinking: vue.ref('high'),
      planMode: vue.ref(false),
      planArmed: vue.ref(false),
      swarmMode: vue.ref(false),
      towerMode: vue.ref(false),
      goalMode: vue.ref(false),
      toggleGoalMode: vi.fn(),
      togglePlanMode: vi.fn(),
      toggleSwarmMode: vi.fn(),
      toggleTowerMode: vi.fn(),
    }),
    permissionsStore: () => vue.reactive({ setPermission: vi.fn() }),
  };
});
vi.mock('../../../src/renderer/client/client', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const vue = await import('vue');
  return {
    ...actual,
    useKimiWebClient: () => ({
      activeSessionId: vue.ref(`session-${client.session}`),
    }),
  };
});

import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { createFakeKimiWebApi, showOnlyWorkspace } from '../../../src/renderer/client/testing';
import type { TurnAttachment } from '../../../src/renderer/core/client/types';
import Composer, { type ComposerSubmitPayload } from '../../../src/renderer/features/composer/Composer.vue';
import { cleanup, msg, press, render, settle } from './helpers/dom';

const onSubmit = vi.fn<(payload: ComposerSubmitPayload) => void>();
let composer: InstanceType<typeof Composer>;

const input = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>('.composer [contenteditable="true"]');
  if (found === null) throw new Error('The message field is missing');
  return found;
};
const send = async (): Promise<void> => {
  press(input(), 'Enter');
  await settle();
};
const recall = async (text: string, attachments: TurnAttachment[]): Promise<void> => {
  composer.loadForEdit(text);
  composer.loadAttachmentsForEdit(attachments);
  await settle();
};
const sentFiles = (): (string | undefined)[] | undefined =>
  onSubmit.mock.lastCall?.[0].attachments?.map((attachment) => attachment.fileId);

function mount(workspace: Parameters<typeof showOnlyWorkspace>[1] = {}): void {
  showOnlyWorkspace('ws-1', workspace);
  render(Composer, {
    onSubmit,
    ref: (value: unknown) => {
      if (value !== null) composer = value as InstanceType<typeof Composer>;
    },
  });
}

beforeEach(() => {
  client.session += 1;
  client.notify.mockReset();
  onSubmit.mockReset();
  client.uploadImage.mockReset().mockResolvedValue({ fileId: 'uploaded-again', mediaType: 'image/png' });
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
    clear: () => storage.clear(),
    key: (index: number) => [...storage.keys()][index] ?? null,
    get length() { return storage.size; },
  });
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () => ({ font: '', measureText: (text: string) => ({ width: text.length * 8 }) }),
  });
  URL.createObjectURL = vi.fn(() => 'blob:preview');
  URL.revokeObjectURL = vi.fn();
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [new DOMRect()] as unknown as DOMRectList;
  initClientApi(createFakeKimiWebApi());
});

afterEach(() => {
  cleanup();
  resetClientApi();
  vi.unstubAllGlobals();
});

describe('editing a message that had attachments', () => {
  const image: TurnAttachment = { kind: 'image', url: 'data:image/png;base64,AAAA', name: 'layout.png', mediaType: 'image/png' };
  const file: TurnAttachment = { kind: 'file', url: '', fileId: 'notes-file', name: 'notes.txt', size: 12 };

  it('shows a file of the original message and sends it again', async () => {
    mount();
    await recall('Read the notes', [file]);
    expect(input().textContent).toContain('notes.txt');

    await send();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(sentFiles()).toEqual(['notes-file']);
  });

  it('uploads an image that has no stored file again and waits for it before sending', async () => {
    let finishUpload!: () => void;
    client.uploadImage.mockReturnValue(
      new Promise((resolve) => {
        finishUpload = () => resolve({ fileId: 'uploaded-again', mediaType: 'image/png' });
      }),
    );
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Blob(['png'], { type: 'image/png' }))));
    mount();
    await recall('Fix this layout', [image]);
    await vi.waitFor(() => expect(client.uploadImage).toHaveBeenCalledTimes(1));
    expect(client.uploadImage.mock.calls[0]![1]).toBe('layout.png');

    await send();
    expect(onSubmit).not.toHaveBeenCalled();

    finishUpload();
    await settle();
    await send();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(sentFiles()).toEqual(['uploaded-again']);
  });

  it('does not send the message without its image when the image cannot be read any more', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
    mount();
    await recall('Fix this layout', [image]);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    await settle();

    await send();
    expect(client.uploadImage).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(input().textContent).toContain('Fix this layout');
  });
});

describe('dropping a folder on the message field', () => {
  const drop = async (path: string): Promise<void> => {
    const folder = new File([], path.split('/').pop()!);
    vi.stubGlobal('kimiDesktop', { getPathForFile: () => path });
    const event = new MouseEvent('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', {
      value: {
        items: [{ kind: 'file', type: '', getAsFile: () => folder, webkitGetAsEntry: () => ({ isDirectory: true, isFile: false }) }],
        files: [folder],
      },
    });
    input().closest('.composer')!.dispatchEvent(event);
    await settle();
  };

  it('puts the folder into the message and sends its path', async () => {
    mount();
    await settle();
    await drop('/work/shared-assets');
    expect(input().textContent).toContain('shared-assets');

    await send();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.lastCall![0].text).toContain('/work/shared-assets');
  });

  it('warns instead of adding a local folder to a project on another host', async () => {
    mount({ hostId: 'build-server' });
    await settle();
    await drop('/work/shared-assets');

    expect(client.notify).toHaveBeenCalledExactlyOnceWith({ severity: 'warning', title: msg('composer.localFolderOnRemote') });
    expect(input().textContent).not.toContain('shared-assets');
  });
});
