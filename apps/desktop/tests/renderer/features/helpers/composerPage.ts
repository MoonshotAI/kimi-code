import { vi } from 'vitest';
import {
  initClientApi,
  resetClientApi,
  resetKimiClientDeps,
  setKimiClientDeps,
  startKimiClient,
} from '../../../../src/renderer/client/client';
import { authStore, configStore, modelsStore, modeStore, permissionsStore, sessionsStore } from '../../../../src/renderer/client/stores';
import { appSession, createFakeKimiWebApi, showOnlyWorkspace } from '../../../../src/renderer/client/testing';
import { composerSessionScope } from '../../../../src/renderer/core/lib';
import type { AppModel, AppSession, AppSkill, AppWorkspace, KimiWebApi, UpdateSessionInput } from '../../../../src/renderer/core/api';
import { liveComposerEditorFor } from '../../../../src/renderer/editor/runtime';
import Composer, {
  type ComposerCommandPayload,
  type ComposerSteerPayload,
  type ComposerSubmitPayload,
} from '../../../../src/renderer/features/composer/Composer.vue';
import { cleanup, msg, nextMillisecond, render, screen, settle, type RenderOptions } from './dom';

export const WORKSPACE = 'ws-1';

export const MODELS: AppModel[] = [
  {
    id: 'acme/atlas',
    provider: 'acme',
    model: 'atlas',
    displayName: 'Atlas',
    maxContextSize: 200_000,
    capabilities: ['thinking'],
    supportEfforts: ['low', 'high'],
    defaultEffort: 'high',
  },
  { id: 'acme/borea', provider: 'acme', model: 'borea', displayName: 'Borea', maxContextSize: 100_000 },
];

let sequence = 0;
let stopClient: (() => void) | undefined;

export function installComposerBrowser(options: { mobile?: boolean } = {}): void {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
    clear: () => { storage.clear(); },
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
  if (options.mobile === true) vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile');
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    font: '',
    measureText: (text: string) => ({ width: text.length * 8 }),
  } as never);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [new DOMRect()] as unknown as DOMRectList;
  document.elementFromPoint = () => null;
  HTMLMediaElement.prototype.load = vi.fn();
  HTMLMediaElement.prototype.pause = vi.fn();
  let blobs = 0;
  URL.createObjectURL = vi.fn(() => `blob:preview-${++blobs}`);
  URL.revokeObjectURL = vi.fn();
}

export interface ComposerPageOptions {
  api?: Partial<KimiWebApi>;
  sessionId?: string;
  session?: Partial<AppSession> | null;
  models?: AppModel[];
  defaultModel?: string | null;
  skills?: AppSkill[];
  flags?: Record<string, boolean>;
  workspace?: Partial<AppWorkspace>;
  props?: Record<string, unknown>;
  render?: RenderOptions;
}

export async function openComposer(options: ComposerPageOptions = {}) {
  sequence += 1;
  const sessionId = options.sessionId ?? `session-${sequence}`;
  const updateSession = vi.fn(async (id: string, patch: UpdateSessionInput) => ({
    session: appSession({ id, workspaceId: WORKSPACE, cwd: '/ws-1', model: patch.model ?? sessionsStore().sessions.find((entry) => entry.id === id)?.model ?? '' }),
  }));
  const models = options.models ?? MODELS;
  const scripted: Partial<KimiWebApi> = {
    updateSession,
    listModels: async () => models,
    refreshAllProviders: async () => ({ changed: [], unchanged: [], failed: [] }),
    ...options.api,
  };
  initClientApi(createFakeKimiWebApi(scripted));
  setKimiClientDeps({ t: msg as never });
  stopClient ??= startKimiClient();
  modelsStore().setModels(models);
  modelsStore().setDefaultModel(options.defaultModel === undefined ? (models[0]?.id ?? null) : options.defaultModel);
  configStore().experimentalFlags = options.flags ?? {};
  showOnlyWorkspace(WORKSPACE, options.workspace);
  if (options.session === null) {
    sessionsStore().sessions = [];
    sessionsStore().activeSessionId = undefined;
    modelsStore().setSkillsForWorkspace(WORKSPACE, options.skills ?? []);
    modelsStore().skillsFetchedByWorkspace = { [WORKSPACE]: true };
  } else {
    sessionsStore().sessions = [
      appSession({ id: sessionId, workspaceId: WORKSPACE, model: models[0]?.id ?? '', cwd: '/ws-1', ...options.session }),
    ];
    modelsStore().setSkillsForSession(sessionId, options.skills ?? []);
    modelsStore().skillsFetchedBySession = { [sessionId]: true };
    permissionsStore().foldDaemonMode(sessionId, 'manual');
    sessionsStore().activeSessionId = sessionId;
  }
  const on = {
    submit: vi.fn<(payload: ComposerSubmitPayload) => void>(),
    steer: vi.fn<(payload: ComposerSteerPayload) => void>(),
    command: vi.fn<(payload: ComposerCommandPayload) => void>(),
    steerQueued: vi.fn<(promptId: string) => void>(),
    interrupt: vi.fn(),
    focusGoal: vi.fn(),
    login: vi.fn(),
    configureModel: vi.fn(),
  };
  let instance!: InstanceType<typeof Composer>;
  const rendered = render(Composer, {
    onSubmit: on.submit,
    onSteer: on.steer,
    onCommand: on.command,
    onSteerQueued: on.steerQueued,
    onInterrupt: on.interrupt,
    onFocusGoal: on.focusGoal,
    onLogin: on.login,
    onConfigureModel: on.configureModel,
    ...options.props,
    ref: (value: unknown) => {
      if (value !== null) instance = value as InstanceType<typeof Composer>;
    },
  }, options.render);
  await settle();
  const editor = () => {
    const live = liveComposerEditorFor(composerSessionScope(options.session === null ? undefined : sessionId));
    if (live === undefined) throw new Error('The message field is not ready');
    return live;
  };
  const type = async (text: string): Promise<void> => {
    const caret = editor().selectionStart ?? editor().getText().length;
    editor().replaceTextRange({ start: caret, end: caret }, text);
    await settle();
  };
  return {
    sessionId,
    type,
    text: () => editor().getText(),
    erase: async (start: number, end: number): Promise<void> => {
      editor().replaceTextRange({ start, end }, '');
      await settle();
    },
    placeCaret: async (offset: number): Promise<void> => {
      editor().setSelectionRange(offset, offset);
      await settle();
    },
    on,
    updateSession,
    ...rendered,
    get composer() { return instance; },
  };
}

export function closeComposer(): void {
  cleanup();
  sessionsStore().activeSessionId = undefined;
  sessionsStore().sessions = [];
  modeStore().resetMode();
  permissionsStore().$reset();
  modelsStore().setDraftModel(null);
  authStore().managedProviderStatus = null;
  stopClient?.();
  stopClient = undefined;
  resetClientApi();
  resetKimiClientDeps();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
}

export function field(): HTMLElement {
  return screen.getByRole('combobox', { name: msg('composer.inputLabel') });
}

export async function pressKey(key: string, modifiers: KeyboardEventInit = {}, legacyCode?: number): Promise<KeyboardEvent> {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers });
  if (legacyCode !== undefined) Object.defineProperty(event, 'keyCode', { value: legacyCode });
  field().dispatchEvent(event);
  await settle();
  return event;
}

export function eventually(check: () => void): Promise<void> {
  return vi.waitFor(check, { interval: 5, timeout: 4_000 });
}

export function fileTransfer(files: File[], data: Record<string, string> = {}): DataTransfer {
  return {
    items: files.map((file) => ({ kind: 'file', type: file.type, getAsFile: () => file, webkitGetAsEntry: () => null })),
    files,
    types: ['Files', ...Object.keys(data)],
    getData: (type: string) => data[type] ?? '',
  } as unknown as DataTransfer;
}

export async function dropFiles(files: File[], target: EventTarget = field(), data?: Record<string, string>): Promise<void> {
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: fileTransfer(files, data) });
  target.dispatchEvent(event);
  await settle();
  await nextMillisecond();
}

export async function pasteFiles(files: File[], target: EventTarget = field(), data?: Record<string, string>): Promise<void> {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: fileTransfer(files, data) });
  target.dispatchEvent(event);
  await settle();
  await nextMillisecond();
}
