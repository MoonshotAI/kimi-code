import { shallowRef, toRaw } from 'vue';
import type {
  BrowserChatLayerCommand,
  BrowserChatLayerPaneCommand,
} from '../../shared/browser-chat-layer';

interface EncodedFile {
  kimiLayerFile: true;
  name: string;
  type: string;
  lastModified: number;
  bytes: Uint8Array;
}

function isEncodedFile(value: unknown): value is EncodedFile {
  return typeof value === 'object' && value !== null && (value as Partial<EncodedFile>).kimiLayerFile === true;
}

function plain(value: unknown): unknown {
  const raw: unknown = toRaw(value);
  if (raw === undefined) return undefined;
  return JSON.parse(JSON.stringify(raw)) as unknown;
}

async function encodeArg(value: unknown): Promise<unknown> {
  if (value instanceof File) {
    return {
      kimiLayerFile: true,
      name: value.name,
      type: value.type,
      lastModified: value.lastModified,
      bytes: new Uint8Array(await value.arrayBuffer()),
    } satisfies EncodedFile;
  }
  if (Array.isArray(value) && value.some((item) => item instanceof File)) {
    return Promise.all(value.map(encodeArg));
  }
  return plain(value);
}

export function encodeBrowserChatLayerArgs(args: readonly unknown[]): Promise<unknown[]> {
  return Promise.all(args.map(encodeArg));
}

export function createOrderedArgSender<T>(deliver: (encoded: unknown[], payload: T) => void): (args: readonly unknown[], payload: T) => void {
  let tail: Promise<void> = Promise.resolve();
  return (args, payload) => {
    const encoded = encodeBrowserChatLayerArgs(args);
    tail = tail.then(async () => deliver(await encoded, payload)).catch(() => undefined);
  };
}

function decodeArg(value: unknown): unknown {
  if (isEncodedFile(value)) {
    return new File([value.bytes.slice().buffer], value.name, { type: value.type, lastModified: value.lastModified });
  }
  if (Array.isArray(value)) return value.map(decodeArg);
  return value;
}

export function decodeBrowserChatLayerArgs(args: readonly unknown[]): unknown[] {
  return args.map(decodeArg);
}

export interface BrowserChatLayerPaneState {
  composerEmpty: boolean;
  insertable: boolean;
  popupOpen: boolean;
}

export type RemoteConversationPane = Record<BrowserChatLayerPaneCommand, (...args: unknown[]) => boolean> & {
  isComposerEmpty: () => boolean;
  hasInsertableComposer: () => boolean;
  composerPopupOpen: () => boolean;
  setState: (state: BrowserChatLayerPaneState) => void;
};

const INSERT_COMMANDS = new Set<BrowserChatLayerPaneCommand>([
  'fillComposerDraft',
  'insertComposerQuote',
  'insertComposerPathMention',
  'insertScreenshotAnnotation',
  'addComposerFiles',
]);

export function createRemoteConversationPane(send: (command: BrowserChatLayerCommand) => void): RemoteConversationPane {
  const state = shallowRef<BrowserChatLayerPaneState>({ composerEmpty: true, insertable: false, popupOpen: false });
  const sendOrdered = createOrderedArgSender<BrowserChatLayerPaneCommand>((encoded, method) => send({ method, args: encoded }));
  const command = (method: BrowserChatLayerPaneCommand) => (...args: unknown[]): boolean => {
    sendOrdered(args, method);
    return INSERT_COMMANDS.has(method) ? state.value.insertable : true;
  };
  return {
    loadComposerForEdit: command('loadComposerForEdit'),
    fillComposerDraft: command('fillComposerDraft'),
    insertComposerQuote: command('insertComposerQuote'),
    insertComposerPathMention: command('insertComposerPathMention'),
    insertScreenshotAnnotation: command('insertScreenshotAnnotation'),
    addComposerFiles: command('addComposerFiles'),
    clearComposerAfterDispatch: command('clearComposerAfterDispatch'),
    focusComposer: command('focusComposer'),
    notifyUndone: command('notifyUndone'),
    selectAllRegion: command('selectAllRegion'),
    focusGoal: command('focusGoal'),
    closeDockPanel: command('closeDockPanel'),
    restoreScroll: command('restoreScroll'),
    isComposerEmpty: () => state.value.composerEmpty,
    hasInsertableComposer: () => state.value.insertable,
    composerPopupOpen: () => state.value.popupOpen,
    setState: (next) => {
      state.value = next;
    },
  };
}
