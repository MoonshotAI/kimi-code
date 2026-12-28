import { shallowReactive, nextTick } from 'vue';
import { v4 as randomUUID } from 'uuid';

import { parseComposerSnapshot, type ComposerDocumentSnapshot } from '../../editor/model';
import { draftAttachmentsStorageKey, draftSnapshotStorageKey, draftStorageKey, safeGetString } from '../../core/lib';
import { persistComposerDraftSnapshot } from './composerDraftLifecycle';
import { discardStashedEditorState } from '../../editor/runtime';
import { composerAttachmentStore } from './composerAttachmentStore';

export interface SavedInput {
  text: string;
  snapshot?: ComposerDocumentSnapshot;
}

export interface FirstPrompt {
  id: string;
  workspace: string;
  session?: string;
  promptId?: string;
  original?: SavedInput;
  followUp?: SavedInput;
  status: 'pending' | 'failed' | 'unknown' | 'accepted';
  entry?: number;
  storageError?: boolean;
  clearSourceOnAcceptance?: () => void;
}

const prefix = 'kimi-web.first-prompt.';
const followPrefix = 'kimi-web.first-follow-up.';
const records = shallowReactive(new Map<string, FirstPrompt>());
let loaded = false;

function parseInput(input: unknown): SavedInput | undefined {
  if (!input || typeof input !== 'object' || !('text' in input) || typeof input.text !== 'string') return;
  const snapshot = 'snapshot' in input ? parseComposerSnapshot(input.snapshot) : null;
  if (!input.text && !snapshot) return;
  return { text: input.text, ...(snapshot ? { snapshot } : {}) };
}

function readTab() {
  if (loaded) return;
  loaded = true;
  try {
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      try {
        const data = JSON.parse(sessionStorage.getItem(key) ?? 'null') as FirstPrompt | null;
        if (!data || typeof data.workspace !== 'string' || typeof data.id !== 'string' || key !== prefix + data.id) continue;
        if (!data.id.startsWith('first:')) continue;
        const original = parseInput(data.original);
        const followUp = parseInput(JSON.parse(sessionStorage.getItem(followPrefix + data.id) ?? 'null'));
        if (!original && !followUp) continue;
        records.set(data.id, shallowReactive<FirstPrompt>({
          id: data.id, workspace: data.workspace, original, followUp,
          session: typeof data.session === 'string' ? data.session : undefined,
          promptId: typeof data.promptId === 'string' ? data.promptId : undefined,
          status: data.status === 'failed' ? 'failed' : 'unknown',
        }));
      } catch {
        continue;
      }
    }
  } catch {
    return;
  }
}

function save(item: FirstPrompt, typing = false) {
  const key = prefix + item.id;
  const finished = !item.original && !item.followUp;
  if (finished) records.delete(item.id);
  try {
    if (finished) sessionStorage.removeItem(key);
    else if (!typing || item.storageError) {
      const { id, workspace, session, promptId, original, status } = item;
      sessionStorage.setItem(key, JSON.stringify({ id, workspace, session, promptId, original, status }));
    }
    const draft = followPrefix + item.id;
    if (item.followUp) sessionStorage.setItem(draft, JSON.stringify(item.followUp));
    else sessionStorage.removeItem(draft);
    item.storageError = false;
  } catch {
    item.storageError = true;
  }
}

export function firstPromptsFor(workspace: string | undefined | null, session: string | undefined, entry: number) {
  readTab();
  return Array.from(records.values()).filter(item => {
    if (session) return item.session === session;
    return item.workspace === workspace && (item.status !== 'pending' || item.entry === entry);
  });
}

export function isFirstDraftScope(key: string | undefined) {
  return key?.startsWith('first:') === true;
}

export function hasPendingFirstDraft() {
  return Array.from(records.values()).some(item => item.status === 'pending');
}

export function pendingFirstPrompt(key: string | undefined) {
  const item = key ? records.get(key) : undefined;
  return item?.status === 'pending' ? item : undefined;
}

export function beginFirstPrompt(workspace: string, entry: number, original: SavedInput, clear?: () => void) {
  readTab();
  if (Array.from(records.values()).some(item => item.workspace === workspace && item.status === 'pending')) return;
  const item = shallowReactive<FirstPrompt>({
    id: 'first:' + randomUUID(), workspace, original, entry, status: 'pending',
  });
  save(item);
  if (item.storageError) item.clearSourceOnAcceptance = retainedSource(original);
  else clear?.();
  records.set(item.id, item);
  return item;
}

function retainedSource(original: SavedInput) {
  const snapshotKey = draftSnapshotStorageKey(undefined);
  const textKey = draftStorageKey(undefined);
  const attachmentsKey = draftAttachmentsStorageKey(undefined);
  const snapshot = safeGetString(snapshotKey);
  const text = safeGetString(textKey);
  const attachments = safeGetString(attachmentsKey);
  if (original.snapshot) {
    if (snapshot !== JSON.stringify(original.snapshot)) return;
  } else if (snapshot !== null || text !== original.text || attachments !== null) return;
  return () => {
    if (safeGetString(snapshotKey) === snapshot && safeGetString(textKey) === text &&
        safeGetString(attachmentsKey) === attachments) {
      persistComposerDraftSnapshot(undefined, '');
    }
  };
}

export async function deliverFirstPrompt(
  workspace: string,
  entry: number,
  original: SavedInput,
  clear: () => void,
  send: (first: FirstPrompt) => Promise<{
    sessionId: string | null;
    promptRejected: boolean;
    promptStopped?: boolean;
    unconfirmed?: boolean;
  }>,
) {
  const first = beginFirstPrompt(workspace, entry, original, clear);
  if (!first) return;
  let outcome: Exclude<FirstPrompt['status'], 'pending'> = 'unknown';
  try {
    const result = await send(first);
    if (!result.unconfirmed) {
      outcome = result.promptRejected || result.promptStopped || !result.sessionId ? 'failed' : 'accepted';
    }
  } finally {
    await whenFirstDraftSettles(first);
    settleFirstPrompt(first, outcome);
    await nextTick();
    discardStashedEditorState(first.id);
    composerAttachmentStore.clear(first.id);
  }
}

export function bindFirstPrompt(item: FirstPrompt, session: string) {
  item.session = session;
  save(item);
}

export function noteFirstSubmission(item: FirstPrompt, promptId: string) {
  item.promptId = promptId;
  save(item);
}

export function writeFollowUp(item: FirstPrompt, input: SavedInput | undefined) {
  item.followUp = input;
  save(item, true);
}

export function settleFirstPrompt(item: FirstPrompt, status: Exclude<FirstPrompt['status'], 'pending'>) {
  if (status === 'accepted') {
    item.clearSourceOnAcceptance?.();
    item.clearSourceOnAcceptance = undefined;
    item.original = undefined;
  }
  item.status = status;
  save(item);
}

export function takeFirstDraft(item: FirstPrompt, field: 'original' | 'followUp') {
  item[field] = undefined;
  save(item);
}

const compositions = new Map<string, { promise: Promise<void>; resolve: () => void }>();

export function setFirstPromptComposition(key: string, composing: boolean) {
  if (composing) {
    if (compositions.has(key)) return;
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    compositions.set(key, { promise, resolve });
  } else {
    compositions.get(key)?.resolve();
    compositions.delete(key);
  }
}

export async function whenFirstDraftSettles(item: FirstPrompt) {
  const uploading = () => item.followUp?.snapshot?.attachments.some(entry =>
    entry.uploading && composerAttachmentStore.entry(item.id, entry.attId)?.uploading,
  );
  while (compositions.has(item.id) || uploading()) {
    const composition = compositions.get(item.id);
    if (composition) await composition.promise;
    else {
      let stop: (() => void) | undefined;
      await new Promise<void>(resolve => {
        stop = composerAttachmentStore.subscribe(item.id, () => {
          if (!uploading()) resolve();
        });
      });
      stop?.();
    }
  }
}
