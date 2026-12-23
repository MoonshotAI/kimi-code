import {
  FullCompactionBegin,
  FullCompactionCancel,
  FullCompactionComplete,
  InteractionRequestEvent,
  InteractionResolvedEvent,
  PromptCompleted,
  SubagentSpawned,
} from '@moonshot-ai/agent-core-v2';
import {
  ContextAppendLoopEvent,
  ContextAppendMessage,
  ContextApplyCompaction,
  ContextClear,
  ContextUndo,
} from '@moonshot-ai/agent-core-v2/agent/contextMemory/contextEvents';
import { LlmToolsSnapshot } from '@moonshot-ai/agent-core-v2/agent/loop/llmRequestOps';
import { TurnCancel, TurnEnded, TurnPrompt, TurnSteer } from '@moonshot-ai/agent-core-v2/agent/loop/turnOps';
import { ConfigUpdate, ProfileBind } from '@moonshot-ai/agent-core-v2/agent/profile/profileOps';
import { TaskStarted } from '@moonshot-ai/agent-core-v2/features/task/agent/taskOps';

import type { ConversationTurn, Media } from '../../protocol/conversation';
import type { FeedbackTurnAttribution } from './conversationFold';
import { mediaTypeOf } from './conversationItems';
import type { DebugConversationItem, DebugConversationTurn } from './modelContext';

const UNDOABLE_ORIGINS: ReadonlySet<string> = new Set(['user', 'skill', 'plugin_command']);

export const RECORD_EVENTS = [
  TurnPrompt,
  ContextAppendMessage,
  ContextAppendLoopEvent,
  TurnSteer,
  TurnCancel,
  TurnEnded,
  PromptCompleted,
  InteractionRequestEvent,
  InteractionResolvedEvent,
  SubagentSpawned,
  TaskStarted,
  FullCompactionBegin,
  ContextApplyCompaction,
  FullCompactionComplete,
  FullCompactionCancel,
  ContextClear,
  ContextUndo,
  ProfileBind,
  ConfigUpdate,
  LlmToolsSnapshot,
];

const BLOBREF_PREFIX = 'blobref:';
export const PAGE_BYTES = 1024 * 1024;
export const PAGE_ENVELOPE_BYTES = 4 * 1024;

export function feedbackOf(
  turn: ConversationTurn | undefined,
  replyId: string | undefined,
  saved: FeedbackTurnAttribution | undefined,
  lastStep: number | undefined,
): FeedbackTurnAttribution | undefined {
  if (turn?.kind !== 'agent' || turn.status !== 'ended') return undefined;
  const replyIndex = turn.items.findLastIndex((item) =>
    item.type === 'assistant_message' && item.text.trim().length > 0 &&
    (replyId === undefined || item.item_id === replyId),
  );
  if (replyIndex === -1) return undefined;
  const stepIndex = turn.items[replyIndex]?.step_index;
  const step = saved?.modelSteps?.find(entry => entry.step === stepIndex && entry.role === 'step');
  if (step !== undefined) return {
    requestId: step.requestId,
    replyModel: step,
    modelSteps: saved?.modelSteps?.filter(entry => entry.step <= step.step),
  };
  const finalRequest = lastStep === undefined
    ? turn.outcome === 'completed' && replyIndex === turn.items.length - 1
    : lastStep === stepIndex;
  if (!finalRequest || saved?.modelSteps !== undefined) return {};
  const lastReplyIndex = turn.items.findLastIndex(item =>
    (item.type === 'assistant_message' && item.text.trim().length > 0) || (item.type === 'user_message' && item.placement === 'steer'),
  );
  if (replyIndex !== lastReplyIndex) return {};
  return saved ?? {};
}

export function opensWithUserInput(turn: ConversationTurn): boolean {
  const opener = turn.items.find((item) => item.type === 'user_message' && item.placement === 'opener');
  return turn.kind === 'agent' && opener?.type === 'user_message' && UNDOABLE_ORIGINS.has(opener.origin.kind);
}

export async function withLoadedMedia(
  turn: DebugConversationTurn,
  loadBlob: (ref: string, kind: Media['kind']) => Promise<string | undefined>,
): Promise<DebugConversationTurn> {
  const refs = new Map<string, Media['kind']>();
  for (const media of turn.items.flatMap(mediaOf)) {
    if (media.kind !== 'file' && media.url?.startsWith(BLOBREF_PREFIX) === true) refs.set(media.url, media.kind);
  }
  if (refs.size === 0) return turn;
  const loaded = new Map<string, string>();
  await Promise.all([...refs].map(async ([ref, kind]) => {
    const url = await loadBlob(ref, kind);
    if (url !== undefined) loaded.set(ref, url);
  }));
  return loaded.size === 0 ? turn : { ...turn, items: turn.items.map((item) => withLoadedUrls(item, loaded)) };
}

export function mediaOf(item: DebugConversationItem): readonly { readonly kind: Media['kind'] | 'file'; readonly url?: string }[] {
  if (item.type === 'user_message') return item.attachments;
  return item.type === 'tool_call' ? item.media ?? [] : [];
}

function withLoadedUrls(item: DebugConversationItem, loaded: ReadonlyMap<string, string>): DebugConversationItem {
  const swap = <M extends { readonly url?: string; readonly media_type?: string }>(media: M): M => {
    const url = media.url === undefined ? undefined : loaded.get(media.url);
    return url === undefined ? media : { ...media, url, media_type: mediaTypeOf(url) };
  };
  if (item.type === 'user_message') return { ...item, attachments: item.attachments.map(swap) };
  return item.type === 'tool_call' && item.media !== undefined ? { ...item, media: item.media.map(swap) } : item;
}

export function turnBytes(turn: DebugConversationTurn): number {
  return Buffer.byteLength(JSON.stringify(turn)) + 1;
}
