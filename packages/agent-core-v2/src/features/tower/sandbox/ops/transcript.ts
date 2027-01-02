import type { ContentPart, Message } from '@moonshot-ai/core/llm/message';

import type { PromptOrigin } from '#/agent/contextMemory/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import { TowerProtocolError, type TowerStore } from '#/features/tower/protocol/index';
import type { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';

const TEXT_CLIP_CHARS = 1_000;
const TOOL_ERROR_CLIP_CHARS = 300;

export interface TowerWorkerTranscriptTurn {
  readonly index: number;
  readonly running: boolean;
  readonly entries: readonly string[];
}

export interface TowerWorkerTranscriptResult {
  readonly agentId: string;
  readonly name: string;
  readonly kind: 'worker' | 'reviewer';
  readonly live: boolean;
  readonly running: boolean;
  readonly diedAt?: string;
  readonly deathStatus?: string;
  readonly deathReason?: string;
  readonly totalTurns: number;
  readonly offset: number;
  readonly nextOffset?: number;
  readonly turns: readonly TowerWorkerTranscriptTurn[];
}

function isTextPart(part: ContentPart): part is Extract<ContentPart, { type: 'text' }> {
  return part.type === 'text';
}

function clip(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : `${text.slice(0, maxChars)}…`;
}

function textOf(message: Message): string {
  return message.content
    .filter(isTextPart)
    .map((part) => part.text)
    .join('\n')
    .trim();
}

export async function readTowerWorkerTranscript(input: {
  readonly store: TowerStore;
  readonly agentLifecycle: IAgentLifecycleService;
  readonly agentId: string;
  readonly turns: number;
  readonly offset: number;
}): Promise<TowerWorkerTranscriptResult> {
  const { store, agentLifecycle, agentId, turns: limit, offset } = input;
  const state = await store.load();
  const entry = store.resolveAgent(state, agentId);
  if (entry === undefined) {
    throw new TowerProtocolError(
      `agent "${agentId}" is not a tower participant — pass an agent_id from tower.status() roster or tower.spawn`,
    );
  }
  const death = {
    ...(entry.diedAt === undefined ? {} : { diedAt: entry.diedAt }),
    ...(entry.deathStatus === undefined ? {} : { deathStatus: entry.deathStatus }),
    ...(entry.deathReason === undefined ? {} : { deathReason: entry.deathReason }),
  };
  const handle = agentLifecycle.handleOf(entry.agentId);
  if (handle === undefined) {
    if (offset > 0) {
      throw new TowerProtocolError(
        `offset ${String(offset)} exceeds total turns (0) for inactive agent ${entry.name} (${entry.agentId})`,
      );
    }
    return {
      agentId: entry.agentId,
      name: entry.name,
      kind: entry.kind,
      live: false,
      running: false,
      ...death,
      totalTurns: 0,
      offset: 0,
      turns: [],
    };
  }

  const loop = handle.accessor.get(IAgentLoopService);
  const snapshot = loop.snapshot();
  const folded: { entries: string[]; calls: Map<string, string> }[] = [];
  for (const message of loop.messages()) {
    const origin = message.attributes?.origin as PromptOrigin | undefined;
    if (message.role === 'user' && origin?.kind !== 'injection') {
      folded.push({ entries: [], calls: new Map() });
    }
    let current = folded.at(-1);
    if (current === undefined) {
      current = { entries: [], calls: new Map() };
      folded.push(current);
    }
    if (message.role === 'user') {
      const text = textOf(message);
      if (text.length > 0) {
        const kind = origin?.kind === 'injection' ? 'steer' : 'task';
        current.entries.push(`${kind}: ${clip(text, TEXT_CLIP_CHARS)}`);
      }
      continue;
    }
    if (message.role === 'assistant') {
      const text = textOf(message);
      if (text.length > 0) current.entries.push(`assistant: ${clip(text, TEXT_CLIP_CHARS)}`);
      for (const call of message.toolCalls) current.calls.set(call.id, call.name);
      continue;
    }
    if (message.role === 'tool') {
      const name = current.calls.get(message.toolCallId) ?? message.toolCallId;
      current.entries.push(
        message.attributes?.isError === true
          ? `tool ${name} ERROR: ${clip(textOf(message), TOOL_ERROR_CLIP_CHARS)}`
          : `tool ${name}: ok`,
      );
    }
  }

  if (offset >= folded.length && folded.length > 0) {
    throw new TowerProtocolError(
      `offset ${String(offset)} exceeds total turns (${String(folded.length)}) for worker ${entry.name}`,
    );
  }
  const newestFirst = folded
    .map((turn, index) => ({
      index: index + 1,
      running: snapshot.state === 'running' && index === folded.length - 1,
      entries: turn.entries,
    }))
    .toReversed();
  const page = newestFirst.slice(offset, offset + limit);
  const nextOffset = offset + page.length;
  return {
    agentId: entry.agentId,
    name: entry.name,
    kind: entry.kind,
    live: true,
    running: snapshot.state === 'running',
    ...death,
    totalTurns: folded.length,
    offset,
    ...(nextOffset < folded.length ? { nextOffset } : {}),
    turns: page,
  };
}
