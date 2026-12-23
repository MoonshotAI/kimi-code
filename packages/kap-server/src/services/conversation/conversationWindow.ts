import { createHash } from 'node:crypto';

import type { IWireService } from '@moonshot-ai/agent-core-v2/wire/wire';
import { WIRE_PROTOCOL_VERSION } from '@moonshot-ai/agent-core-v2/wire/migration/migration';
import type { WireRecord } from '@moonshot-ai/agent-core-v2/wire/record';

import type { ConversationTurn } from '../../protocol/conversation';
import {
  feedbackOf, mediaOf, opensWithUserInput, PAGE_BYTES, PAGE_ENVELOPE_BYTES, turnBytes, withLoadedMedia,
} from './conversationPage';
import {
  applyConversationRecord, createConversationState, settleOrphanTurns,
  type ConversationState, type FeedbackTurnAttribution, type StepTrack, type ToolTrack,
} from './conversationFold';
import { withModelContext, type DebugConversationTurn, type ModelContextEntry } from './modelContext';
import type { ConversationPageOptions } from './conversationFeed';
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
  contextHash?: string;
  contexts?: string;
  contextBytes?: number;
  text: string;
  bytes: number;
}

interface Sealed extends ReturnType<typeof describe> {
  block?: Block;
  digest: string;
  start: number;
  end: number;
  context?: [number, number];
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

export function conversationSummary(state: ConversationState, cold?: ReadonlyMap<number, Sealed>) {
  let last;
  let prompt;
  let index = state.turns.length;
  for (let i = state.nextOrdinal - 1; i >= 0; i--) {
    const entry = cold?.get(i) ?? describe(state.turns[--index]!);
    if (entry.agent) last ??= entry;
    prompt ??= entry.prompt;
    if (last && prompt) break;
  }
  const owner = state.trailingRejectedPrompt ? undefined : last;
  return {
    latestAgentTurnId: last?.id, latestAgentEnded: last?.ended ?? false,
    continuable: owner?.continuable ?? false,
    ownerPromptId: owner ? state.latestPromptId ?? owner.notification ?? prompt : undefined,
  };
}

export interface FeedStorage {
  store: TurnPageStore;
  sessionId: string;
  keepWire?: boolean;
}

const HOT_TURNS = 20;
const liveSourceIsCurrent = () => true;

function version(file: string, fork: TurnPageSource['fork']) {
  return JSON.stringify(['window-2', WIRE_PROTOCOL_VERSION, file, fork]);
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
    private readonly contextFiles?: TurnPageFiles,
  ) {
    this.throughSeq = source.throughSeq;
    this.current = source.isCurrent;
    this.loadMedia = source.loadMedia;
    this.generation = source.generation;
    this.branch = source.branch;
    this.debug = source.debug;
  }

  static async seal(
    storage: FeedStorage, state: ConversationState, wire: IWireService, fork: TurnPageSource['fork'],
    current: () => boolean, previous?: ConversationWindow,
  ) {
    const { store, sessionId } = storage;
    const throughSeq = wire.lineCount();
    let view = wire.spanView?.();
    if (!view?.get(throughSeq) && current() && !wire.externallyModified()) {
      await wire.flush();
      view = wire.spanView?.();
    }
    if (!view?.get(throughSeq) || !current()) return;
    const { file, branch } = view.revision;
    const source: TurnPageSource = {
      local: true, sessionId, agentId: state.agentId, generation: file, branch, throughSeq, fork,
      wireVersion: WIRE_PROTOCOL_VERSION, debug: true, isCurrent: liveSourceIsCurrent, stream: wire.stream.bind(wire),
    };
    return store.serialize(async () => {
      if (!current()) return;
      const files = await store.open(sessionId, state.agentId, false);
      const contextFiles = await store.open(sessionId, state.agentId, true);
      if (!files || !contextFiles) return;
      const hot: ConversationState = {
        ...state, turns: [...state.turns], tools: { ...state.tools }, steps: { ...state.steps },
        modelContext: { ...state.modelContext }, feedbackAttribution: new Map(state.feedbackAttribution),
      };
      const window = new ConversationWindow(hot, store, files, source, contextFiles);
      if (previous) {
        window.links = new Map(previous.links);
        window.cold = new Map(previous.cold);
      }
      await window.shrink();
      await window.flushBlock();
      if (!current() || !view.current()) return;
      const blocks = new Set<Block>();
      const key = version(file, fork);
      let directory: string | undefined;
      if (hot.turns.every(turn => turn.status === 'ended')) {
        const entries = new Map(window.cold);
        for (const turn of hot.turns) entries.set(turn.ordinal, await window.pack(turn));
        await window.flushBlock();
        if (!current() || !view.current()) return;
        for (const entry of entries.values()) if (entry.block) blocks.add(entry.block);
        if (entries.size === hot.nextOrdinal && [...entries.values()].every(entry => entry.block?.hash && (!entry.context || entry.block.contextHash))) {
          directory = JSON.stringify({ branch, throughSeq, entries: [...entries] });
          await files.commit(key, directory);
        }
      }
      await store.trim();
      if (!current() || !view.current()) return;
      let verified = directory !== undefined && await files.index(key) === directory;
      for (const block of blocks) {
        if (!verified || !current()) break;
        verified = !!block.hash && await files.hasBlock(block.hash) &&
          (!block.contextHash || await contextFiles.hasBlock(block.contextHash));
      }
      if (!current() || !view.current()) return;
      const published = verified && wire.lineCount() === throughSeq ? { view, throughSeq } : undefined;
      return { window, hot, published };
    });
  }

  static async sealed(storage: FeedStorage, agentId: string, file: string, fork: TurnPageSource['fork'], current: () => boolean) {
    const { sessionId, store } = storage;
    const normal = await store.open(sessionId, agentId, false);
    const body = await normal?.index(version(file, fork));
    if (!normal || !body || !current()) return;
    const { branch, throughSeq, entries } = JSON.parse(body) as { branch: string; throughSeq: number; entries: [number, Sealed][] };

    const state = createConversationState(agentId);
    state.nextOrdinal = entries.length;
    const window = new ConversationWindow(state, store, normal, {
      sessionId, agentId, local: true, generation: file, branch, throughSeq, wireVersion: WIRE_PROTOCOL_VERSION,
      debug: false, isCurrent: current, stream() { throw new PageChanged(); },
    });
    window.cold = new Map(entries);
    return window;
  }

  invalidate() {
    this.revision++;
  }

  bind(state: ConversationState) {
    this.invalidate();
    this.state = state;
  }

  hasCold(id: string) {
    const ordinal = this.links.get(`id:${id}`);
    return ordinal !== undefined && this.cold.get(ordinal)?.id === id;
  }

  turnIds() {
    return Array.from({ length: this.state.nextOrdinal }, (_, i) => this.entry(i).id);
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

  async applyLive(record: WireRecord, before: number, signal: AbortSignal) {
    const draft = () => {
      const window = new ConversationWindow(structuredClone(this.state), this.store, this.files, this.source, this.contextFiles);
      window.throughSeq = before;
      window.cold = new Map(this.cold);
      window.links = new Map(this.links);
      return window;
    };
    let window = draft();
    if (this.state.turns.length > HOT_TURNS && record.type !== 'context.clear' && record.type !== 'context.undo' && this.touchesCold(record)) {
      await this.store.serialize(async () => {
        signal.throwIfAborted();
        try {
          await window.shrink();
          await window.flushBlock();
        } catch {
          window = draft();
        }
      });
    }
    signal.throwIfAborted();
    await window.fold(record, signal);
    window.throughSeq++;
    return { window, hot: window.state };
  }

  private async fold(raw: WireRecord, live?: AbortSignal) {
    const state = this.state;
    const record = live ? raw : conversationRecord(state.agentId, raw);
    if (!record) return;
    const count = record['count'];
    const anchor = record.type === 'context.undo' && typeof count === 'number' && count > 0 && Number.isInteger(count)
      ? state.anchors.at(-count) : undefined;
    const targets = this.targets(record);
    for (const ordinal of targets) await this.hydrate(ordinal, live);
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
    if (!live) await this.shrink();
  }

  touchesCold(record: WireRecord) {
    return record.type === 'context.undo' || record.type === 'context.clear' || [...this.targets(record)].some(i => this.cold.has(i));
  }

  private targets(record: WireRecord) {
    const state = this.state;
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
    add('step', event?.['uuid']);
    add('step', event?.['stepUuid']);
    const promptId = record['promptId'];
    if (typeof promptId === 'string') add('number', state.promptTurnNumbers.get(promptId));
    add('message', record['messageId'] ?? record['promptId']);
    add('tool', record['parentToolCallId'] ?? record['toolCallId'] ?? event?.['toolCallId'] ?? message?.['toolCallId'] ?? info?.['parentToolCallId'] ?? info?.['toolCallId']);
    const calls = message?.['toolCalls'] as { id: string }[] | undefined;
    for (const call of calls ?? []) add('tool', call.id);
    if (record.type === 'context.apply_compaction') targets.add(state.nextOrdinal - 1);
    return targets;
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
      if (turn.status !== 'ended' || pinned.has(id) || turn.items.some(item => item.type === 'tool_call' && item.status !== 'ended')) {
        this.sizes.delete(id);
        continue;
      }
      let size = this.sizes.get(id);
      const ordinal = turn.ordinal;
      const eligible = ++count <= HOT_TURNS && bytes < 4 * PAGE_BYTES;
      const payload = this.payload(turn);
      if (size === undefined) {
        if (eligible) size = Buffer.byteLength(JSON.stringify(payload));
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
      if (eligible && size !== undefined) {
        bytes += size;
        if (bytes <= 4 * PAGE_BYTES) {
          this.sizes.set(id, size);
          continue;
        }
      }
      this.cold.set(ordinal, await this.pack(turn, payload));
      for (const [call] of payload.tools) delete tools[call];
      delete this.state.steps[id];
      delete this.state.modelContext[id];
      this.state.feedbackAttribution.delete(id);
      this.sizes.delete(id);
      turns.splice(i, 1);
    }
  }

  private async pack(turn: ConversationTurn, payload = this.payload(turn)): Promise<Sealed> {
    const text = this.encode(payload);
    const inline = turn.items.flatMap(mediaOf).some(media => media.url && !media.url.startsWith('blobref:'));
    const length = Buffer.byteLength(text) + 1;
    if (this.pending.bytes + length > PAGE_BYTES) await this.flushBlock();
    const block = inline ? undefined : this.pending;
    const start = block?.bytes ?? 0;
    let context: [number, number] | undefined;
    if (block) {
      if (this.contextFiles && payload.context?.length) {
        const json = JSON.stringify(payload.context);
        const offset = block.contextBytes ?? 0;
        context = [offset, offset + Buffer.byteLength(json)];
        block.contexts = (block.contexts ?? '') + json + '\n';
        block.contextBytes = context[1] + 1;
      }
      block.text += text + '\n';
      block.bytes += length;
      if (block.bytes >= PAGE_BYTES) await this.flushBlock();
    }
    const bytes = turnBytes(turn);
    return {
      ...describe(turn), block, start, end: start + length - 1, context, digest: createHash('sha256').update(text).digest('hex'),
      bytes, debugBytes: payload.context?.length ? turnBytes(withModelContext(turn, payload.context)) : bytes,
    };
  }

  private encode(payload: Payload) {
    return JSON.stringify(this.contextFiles ? { ...payload, context: undefined } : payload);
  }

  private async flushBlock() {
    if (!this.pending.bytes) return;
    this.pending.hash = await this.files.put(this.pending.text);
    if (this.contextFiles && this.pending.contexts) {
      this.pending.contextHash = await this.contextFiles.put(this.pending.contexts);
      delete this.pending.contexts;
    }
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
      if (line > this.throughSeq || (this.restored !== undefined && count === this.count)) break;
      apply(record);
      if (++count === this.restored) state = settleOrphanTurns(state, { turnNumber: runningTurn });
    }
    if (this.restored === undefined) state = settleOrphanTurns(state, { turnNumber: this.state.turns.find(t => t.status === 'running')?.turn_number });
    else if (count !== this.count || !this.current()) throw new PageChanged();
    for (const raw of this.batch) apply(raw);
    const recovered = new Map<number, string>();
    let bytes = 0;
    for (let i = ordinal; i >= 0 && bytes < PAGE_BYTES; i--) {
      const sealed = this.cold.get(i);
      const turn = state.turns[i];
      if (!sealed || !turn || turn.turn_id !== sealed.id) break;
      const payload = this.payload(turn, state);
      const text = this.encode(payload);
      if (createHash('sha256').update(text).digest('hex') !== sealed.digest) break;
      bytes += Buffer.byteLength(text);
      if (i === ordinal || bytes <= PAGE_BYTES) recovered.set(i, JSON.stringify(payload));
    }
    if (!recovered.has(ordinal)) throw new PageChanged();
    return recovered;
  }

  private async read(ordinal: number, cache: { recovered?: Map<number, string> } | 'writer', signal?: AbortSignal, debug = false): Promise<Payload> {
    const revision = this.revision;
    const sealed = this.cold.get(ordinal);
    if (sealed) {
      const { block, start, end } = sealed;
      const data = cache === 'writer' ? {} : cache;
      const recovered = data.recovered?.get(ordinal);
      if (recovered) return JSON.parse(recovered) as Payload;
      if (block) {
        if (!block.hash) return JSON.parse(Buffer.from(block.text).toString('utf8', start, end)) as Payload;
        const text = await this.files.slice(block.hash, start, end);
        if (text) {
          const payload = JSON.parse(text) as Payload;
          if (!debug || !sealed.context || !block.contextHash) return payload;
          const context = await this.contextFiles?.slice(block.contextHash, ...sealed.context);
          if (context) {
            payload.context = JSON.parse(context) as ModelContextEntry[];
            return payload;
          }
        }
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

  private async hydrate(ordinal: number, live?: AbortSignal) {
    if (!this.cold.has(ordinal)) {
      const hot = this.state.turns.find(turn => turn.ordinal === ordinal);
      if (hot) this.sizes.delete(hot.turn_id);
      return;
    }
    const { turn, context, feedback, steps, tools } = await this.read(ordinal, live ? {} : 'writer', live, this.debug);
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
    return { throughSeq: this.throughSeq, ...conversationSummary(this.state, this.cold) };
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

  async page(before: number | undefined, limit: number, options: ConversationPageOptions = {}, signal?: AbortSignal,
    decorate?: (turn: DebugConversationTurn) => Promise<DebugConversationTurn>) {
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
      const { turn, context } = await this.read(index, cache, signal, options.debugContext);
      this.check(revision, signal);
      const dto = options.debugContext ? withModelContext(turn, context) : turn;
      if (turns.length && turnBytes(dto) > remaining) break;
      const loaded = decorate ? await decorate(dto) : this.loadMedia ? await withLoadedMedia(dto, this.loadMedia) : dto;
      this.check(revision, signal);
      const size = turnBytes(loaded);
      if (turns.length && size > remaining) break;
      turns.unshift(loaded);
      remaining -= size;
    }
    return { turns, has_more: index >= 0 };
  }
}
