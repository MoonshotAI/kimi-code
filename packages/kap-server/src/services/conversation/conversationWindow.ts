import { createHash } from 'node:crypto';

import type { WireRecord } from '@moonshot-ai/agent-core-v2/wire/record';

import type { ConversationTurn } from '../../protocol/conversation';
import {
  feedbackOf, mediaOf, opensWithUserInput, PAGE_BYTES, PAGE_ENVELOPE_BYTES, turnBytes, withLoadedMedia,
  type ConversationPageOptions,
} from './conversationFeed';
import {
  applyConversationRecord, createConversationState, settleOrphanTurns,
  type ConversationState, type FeedbackTurnAttribution, type StepTrack, type ToolTrack,
} from './conversationFold';
import { withModelContext, type DebugConversationTurn, type ModelContextEntry } from './modelContext';
import { PageChanged } from './pageSubscription';
import { conversationRecord, snapshotRecords, type TurnPageSource } from './turnPages';
import type { TurnPageFiles, TurnPageStore } from './turnPageStore';

interface Payload {
  turn: ConversationTurn;
  context?: ModelContextEntry[];
  steps?: StepTrack[];
  feedback?: FeedbackTurnAttribution;
  tools: [string, ToolTrack][];
}

interface Block {
  hash?: string;
  text: string;
  bytes: number;
}

interface Sealed extends ReturnType<typeof describe> {
  block?: Block;
  digest: string;
  start: number;
  end: number;
  bytes: number;
  debugBytes: number;
}

function describe(turn: ConversationTurn) {
  const first = turn.items[0];
  const last = turn.items.findLast(item => item.type === 'user_message' && item.prompt_ids.length > 0);
  return {
    id: turn.turn_id, agent: turn.kind === 'agent', ended: turn.status === 'ended',
    notification: first?.type === 'notification' ? first.item_id : undefined,
    prompt: last?.type === 'user_message' ? last.prompt_ids.at(-1) : undefined,
    continuable: turn.status === 'ended' && (turn.outcome === 'interrupted' || (turn.outcome === 'failed' && turn.end_reason !== 'blocked')),
  };
}

export class ConversationWindow {
  private cold = new Map<number, Sealed>();
  private links = new Map<string, number>();
  private sizes = new Map<string, number>();
  private restored?: number;
  private count = 0;
  private readonly batch: WireRecord[] = [];
  private revision = 0;
  private writing = false;
  private pending: Block = { text: '', bytes: 0 };
  private throughSeq: number;
  private readonly current: () => boolean;
  private readonly loadMedia: TurnPageSource['loadMedia'];
  readonly generation: string;
  readonly branch: string;
  readonly debug: boolean;

  private constructor(
    private state: ConversationState,
    private readonly store: TurnPageStore,
    private readonly files: TurnPageFiles,
    private readonly source: TurnPageSource,
  ) {
    this.throughSeq = source.throughSeq;
    this.current = source.isCurrent;
    this.loadMedia = source.loadMedia;
    this.generation = source.generation;
    this.branch = source.branch;
    this.debug = source.debug;
  }

  static async restore(store: TurnPageStore, source: TurnPageSource, signal?: AbortSignal) {
    return store.serialize(async () => {
      signal?.throwIfAborted();
      if (!source.local || !source.isCurrent()) throw new PageChanged();
      const files = await store.open(source.sessionId, source.agentId, source.debug);
      if (!files) throw new Error('Turn page storage unavailable');
      const state = createConversationState(source.agentId, source.fork, true);
      const window = new ConversationWindow(state, store, files, source);
      try {
        for await (const record of snapshotRecords(source, signal)) {
          await window.fold(record);
          window.count++;
        }
        window.restored = window.count;
        window.state = settleOrphanTurns(state, { turnNumber: source.runningTurn });
        await window.shrink();
        await window.flushBlock();
      } finally {
        await store.trim();
      }
      window.check(window.revision, signal);
      return window;
    });
  }

  private check(revision: number, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (this.writing || revision !== this.revision || !this.current()) throw new PageChanged();
  }

  async append(throughSeq: number, records: readonly WireRecord[]) {
    this.check(this.revision);
    if (throughSeq <= this.throughSeq) throw new PageChanged();
    this.writing = true;
    this.revision++;
    try {
      const next = await this.store.serialize(async () => {
        if (!this.current()) throw new PageChanged();
        const draft = new ConversationWindow(structuredClone(this.state), this.store, this.files, this.source);
        draft.cold = new Map(this.cold);
        draft.links = new Map(this.links);
        draft.sizes = new Map(this.sizes);
        draft.count = this.count;
        draft.restored = this.restored;
        draft.throughSeq = this.throughSeq;
        const initial = draft.pending;
        try {
          for (const record of records) {
            await draft.fold(record);
            draft.batch.push(record);
          }
          await draft.flushBlock();
          return draft;
        } finally {
          if (initial !== draft.pending) await this.store.trim();
        }
      });
      if (!this.current()) throw new PageChanged();
      this.state = next.state;
      this.cold = next.cold;
      this.links = next.links;
      this.sizes = next.sizes;
      this.count += records.length;
      this.throughSeq = throughSeq;
    } finally {
      this.writing = false;
    }
  }

  private async fold(raw: WireRecord) {
    const state = this.state;
    const record = conversationRecord(state.agentId, raw);
    if (!record) return;
    const { event, message, info, request } = record as Record<string, Record<string, unknown> | undefined>;
    const count = record['count'];
    const anchor = record.type === 'context.undo' && typeof count === 'number' && count > 0 && Number.isInteger(count)
      ? state.anchors.at(-count) : undefined;
    const targets = new Set<number>();
    const add = (key: string, value: unknown) => {
      if (typeof value !== 'number' && typeof value !== 'string') return;
      const ordinal = this.links.get(`${key}:${value}`);
      if (ordinal !== undefined) targets.add(ordinal);
    };
    add('id', anchor?.turnId);
    add('number', record['turnId'] ?? event?.['turnId'] ?? request?.['turnId']);
    add('step', event?.['uuid'] ?? event?.['stepUuid']);
    add('message', record['messageId'] ?? record['promptId']);
    add('tool', record['parentToolCallId'] ?? record['toolCallId'] ?? event?.['toolCallId'] ?? message?.['toolCallId'] ?? info?.['parentToolCallId'] ?? info?.['toolCallId']);
    const calls = message?.['toolCalls'] as { id: string }[] | undefined;
    for (const call of calls ?? []) add('tool', call.id);
    if (record.type === 'context.apply_compaction') targets.add(state.nextOrdinal - 1);
    for (const ordinal of targets) await this.hydrate(ordinal);
    const undoTurn = anchor && state.turns.find(turn => turn.turn_id === anchor.turnId);
    applyConversationRecord(state, record);
    if (!this.debug) {
      state.modelContext = {};
      state.pendingModelContext = [];
      state.modelContextSnapshot = {};
    }
    if (undoTurn && anchor) state.nextOrdinal = undoTurn.ordinal + Number(anchor.itemCount > 0);
    if (undoTurn || record.type === 'context.clear') {
      for (const ordinal of this.cold.keys()) if (ordinal >= state.nextOrdinal) this.cold.delete(ordinal);
      for (const [key, ordinal] of this.links) if (ordinal >= state.nextOrdinal) this.links.delete(key);
      this.sizes.clear();
    }
    await this.shrink();
  }

  private payload(turn: ConversationTurn, state = this.state): Payload {
    const id = turn.turn_id;
    const tools: Payload['tools'] = [];
    for (const item of turn.items) {
      const track = state.tools[item.item_id];
      if (item.type === 'tool_call' && track?.turnId === id) tools.push([item.item_id, track]);
    }
    const context = this.debug ? state.modelContext[id] : undefined;
    return { turn, tools, steps: state.steps[id], context, feedback: state.feedbackAttribution.get(id) };
  }

  private async shrink() {
    let bytes = 0;
    let count = 0;
    const { turns, tools, interactions } = this.state;
    const pinned = new Set(Object.values(interactions).map(call => tools[call]?.turnId));
    for (let i = turns.length - 1; i >= 0; i--) {
      const turn = turns[i]!;
      const id = turn.turn_id;
      if (turn.status !== 'ended' || pinned.has(id)) {
        this.sizes.delete(id);
        continue;
      }
      let size = this.sizes.get(id);
      const ordinal = turn.ordinal;
      if (size === undefined) {
        const payload = this.payload(turn);
        size = Buffer.byteLength(JSON.stringify(payload));
        this.sizes.set(id, size);
        this.links.set(`id:${id}`, ordinal);
        if (turn.turn_number !== undefined) this.links.set(`number:${turn.turn_number}`, ordinal);
        for (const step of payload.steps ?? []) this.links.set(`step:${step.id}`, ordinal);
        for (const item of turn.items) {
          if (item.type !== 'user_message' && item.type !== 'notification') continue;
          this.links.set(`message:${item.item_id}`, ordinal);
          if (item.type === 'user_message') for (const prompt of item.prompt_ids) this.links.set(`message:${prompt}`, ordinal);
        }
        for (const [call] of payload.tools) this.links.set(`tool:${call}`, ordinal);
      }
      bytes += size;
      if (++count <= 20 && bytes <= 4 * PAGE_BYTES) continue;
      const payload = this.payload(turn);
      const text = JSON.stringify(payload);
      const inline = turn.items.flatMap(mediaOf).some(media => media.url && !media.url.startsWith('blobref:'));
      const length = Buffer.byteLength(text) + 1;
      if (this.pending.bytes + length > PAGE_BYTES) await this.flushBlock();
      const block = inline ? undefined : this.pending;
      const start = block?.text.length ?? 0;
      if (block) {
        block.text += text + '\n';
        block.bytes += length;
        if (block.bytes >= PAGE_BYTES) await this.flushBlock();
      }
      this.cold.set(ordinal, {
        ...describe(turn), block, start, end: start + text.length, digest: createHash('sha256').update(text).digest('hex'),
        bytes: turnBytes(turn), debugBytes: turnBytes(withModelContext(turn, payload.context)),
      });
      for (const [call] of payload.tools) delete tools[call];
      delete this.state.steps[id];
      delete this.state.modelContext[id];
      this.state.feedbackAttribution.delete(id);
      this.sizes.delete(id);
      turns.splice(i, 1);
    }
  }

  private async flushBlock() {
    if (!this.pending.bytes) return;
    this.pending.hash = await this.files.put(this.pending.text);
    this.pending.text = '';
    this.pending = { text: '', bytes: 0 };
  }

  private async replay(ordinal: number, signal?: AbortSignal) {
    const { agentId, fork, runningTurn } = this.source;
    let state = createConversationState(agentId, fork, true);
    const apply = (raw: WireRecord) => {
      const record = conversationRecord(agentId, raw);
      if (record) applyConversationRecord(state, record);
    };
    let count = 0;
    for await (const { record, line } of this.source.stream('restorable', signal)) {
      signal?.throwIfAborted();
      if (count === this.count || line > this.throughSeq) break;
      apply(record);
      if (++count === this.restored) state = settleOrphanTurns(state, { turnNumber: runningTurn });
    }
    if (count !== this.count || !this.current()) throw new PageChanged();
    for (const raw of this.batch) apply(raw);
    const recovered = new Map<number, string>();
    let bytes = 0;
    for (let i = ordinal; i >= 0 && bytes < PAGE_BYTES; i--) {
      const sealed = this.cold.get(i);
      const turn = state.turns[i];
      if (!sealed || !turn || turn.turn_id !== sealed.id) break;
      const text = JSON.stringify(this.payload(turn, state));
      if (createHash('sha256').update(text).digest('hex') !== sealed.digest) break;
      bytes += Buffer.byteLength(text);
      if (i === ordinal || bytes <= PAGE_BYTES) recovered.set(i, text);
    }
    if (!recovered.has(ordinal)) throw new PageChanged();
    return recovered;
  }

  private async read(ordinal: number, cache: { hash?: string; text?: string; recovered?: Map<number, string> } | 'writer', signal?: AbortSignal): Promise<Payload> {
    const revision = this.revision;
    const sealed = this.cold.get(ordinal);
    if (sealed) {
      const { block, start, end } = sealed;
      const data = cache === 'writer' ? {} : cache;
      const recovered = data.recovered?.get(ordinal);
      if (recovered) return JSON.parse(recovered) as Payload;
      if (block) {
        if (!block.hash) return JSON.parse(block.text.slice(start, end)) as Payload;
        if (data.hash !== block.hash) {
          data.text = await this.files.block(block.hash);
          data.hash = block.hash;
        }
        if (data.text) return JSON.parse(data.text.slice(start, end)) as Payload;
      }
      const rebuild = async () => {
        this.check(revision, signal);
        return this.replay(ordinal, signal);
      };
      data.recovered = cache === 'writer' ? await rebuild() : await this.store.serialize(rebuild);
      return JSON.parse(data.recovered.get(ordinal)!) as Payload;
    } else {
      const turn = this.state.turns.find(t => t.ordinal === ordinal);
      if (turn) return JSON.parse(JSON.stringify(this.payload(turn))) as Payload;
    }
    throw new Error('Missing conversation turn');
  }

  private async hydrate(ordinal: number) {
    if (!this.cold.has(ordinal)) {
      const hot = this.state.turns.find(turn => turn.ordinal === ordinal);
      if (hot) this.sizes.delete(hot.turn_id);
      return;
    }
    const { turn, context, feedback, steps, tools } = await this.read(ordinal, 'writer');
    const state = this.state;
    this.cold.delete(ordinal);
    state.turns.push(turn);
    state.turns.sort((a, b) => a.ordinal - b.ordinal);
    if (context) state.modelContext[turn.turn_id] = context;
    if (feedback) state.feedbackAttribution.set(turn.turn_id, feedback);
    if (steps) state.steps[turn.turn_id] = steps;
    for (const [id, track] of tools) state.tools[id] ??= track;
  }

  retained() {
    this.check(this.revision);
    return { sealed: this.sizes.size, active: this.state.turns.length - this.sizes.size, bytes: [...this.sizes.values()].reduce((a, b) => a + b, 0) };
  }

  private entry(ordinal: number) {
    return this.cold.get(ordinal) ?? describe(this.state.turns.find(turn => turn.ordinal === ordinal)!);
  }

  summary() {
    this.check(this.revision);
    let last;
    let prompt;
    for (let i = this.state.nextOrdinal - 1; i >= 0; i--) {
      const entry = this.entry(i);
      if (entry.agent) last ??= entry;
      prompt ??= entry.prompt;
      if (last && prompt) break;
    }
    const owner = this.state.trailingRejectedPrompt ? undefined : last;
    return {
      throughSeq: this.throughSeq, latestAgentTurnId: last?.id, latestAgentEnded: last?.ended ?? false,
      continuable: owner?.continuable ?? false,
      ownerPromptId: owner ? this.state.latestPromptId ?? owner.notification ?? prompt : undefined,
    };
  }

  private ordinal(id: string) {
    return this.state.turns.find(turn => turn.turn_id === id)?.ordinal ?? this.links.get(`id:${id}`);
  }

  async feedbackTurn(id: string, replyId?: string) {
    const revision = this.revision;
    this.check(revision);
    const ordinal = this.ordinal(id);
    if (ordinal === undefined) return;
    const { turn, steps, feedback } = await this.read(ordinal, {});
    this.check(revision);
    return feedbackOf(turn, replyId, feedback, steps?.at(-1)?.index);
  }

  async undoPlan(id: string) {
    const revision = this.revision;
    this.check(revision);
    const ordinal = this.ordinal(id);
    if (ordinal === undefined) return;
    const { turn } = await this.read(ordinal, {});
    this.check(revision);
    const removed = new Set<string>();
    for (let i = ordinal; i < this.state.nextOrdinal; i++) removed.add(this.entry(i).id);
    const anchors = this.state.anchors.filter(anchor => removed.has(anchor.turnId)).length;
    return opensWithUserInput(turn) && anchors > 0 ? { anchors, removed: [...removed] } : undefined;
  }

  async firstPage(limit: number, signal: AbortSignal) {
    const revision = this.revision;
    const page = await this.page(undefined, limit, { debugContext: this.debug }, signal);
    this.check(revision, signal);
    const context = this.debug ? structuredClone(this.state.modelContextSnapshot) : undefined;
    return { throughSeq: this.throughSeq, page, context };
  }

  async page(before: number | undefined, limit: number, options: ConversationPageOptions = {}, signal?: AbortSignal) {
    if (options.debugContext && !this.debug) throw new Error('Debug context unavailable');
    const revision = this.revision;
    this.check(revision, signal);
    let index = Math.min(before ?? Infinity, this.state.nextOrdinal) - 1;
    let remaining = PAGE_BYTES - PAGE_ENVELOPE_BYTES;
    const turns: DebugConversationTurn[] = [];
    const cache = {};
    for (; index >= 0 && turns.length < limit; index--) {
      const entry = this.cold.get(index);
      if (turns.length && entry && (options.debugContext ? entry.debugBytes : entry.bytes) > remaining) break;
      const { turn, context } = await this.read(index, cache, signal);
      this.check(revision, signal);
      const dto = options.debugContext ? withModelContext(turn, context) : turn;
      if (turns.length && turnBytes(dto) > remaining) break;
      const loaded = this.loadMedia ? await withLoadedMedia(dto, this.loadMedia) : dto;
      this.check(revision, signal);
      const size = turnBytes(loaded);
      if (turns.length && size > remaining) break;
      turns.unshift(loaded);
      remaining -= size;
    }
    return { turns, has_more: index >= 0 };
  }
}
