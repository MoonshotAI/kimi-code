import { event2FromRecord, type Event2Class } from '@moonshot-ai/agent-core-v2/app/event/event2';
import { WIRE_PROTOCOL_VERSION } from '@moonshot-ai/agent-core-v2/wire/migration/migration';
import type { IWireService } from '@moonshot-ai/agent-core-v2/wire/wire';

import { mediaOf, PAGE_BYTES, PAGE_ENVELOPE_BYTES, RECORD_EVENTS, turnBytes, withLoadedMedia } from './conversationPage';
import {
  applyConversationRecord, createConversationState, settleOrphanTurns,
  type ConversationFork, type ConversationState, type FeedbackTurnAttribution,
} from './conversationFold';
import { withModelContext, type DebugConversationTurn, type DebugConversationTurnsPage } from './modelContext';
import { PageChanged } from './pageSubscription';
import type { TurnPageFiles, TurnPageStore } from './turnPageStore';

export interface TurnPageSource extends Pick<IWireService, 'stream'> {
  readonly local: boolean;
  readonly sessionId: string;
  readonly agentId: string;
  readonly generation: string;
  readonly branch: string;
  readonly throughSeq: number;
  readonly wireVersion: string;
  readonly debug: boolean;
  readonly fork?: ConversationFork;
  readonly runningTurn?: number;
  readonly loadMedia?: Parameters<typeof withLoadedMedia>[1];
  isCurrent(this: void): boolean;
  lineCount?: IWireService['lineCount'];
}

export async function* snapshotRecords(source: TurnPageSource, signal?: AbortSignal) {
  let last = 0;
  for await (const { record, line } of source.stream('restorable', signal)) {
    signal?.throwIfAborted();
    if (line > source.throughSeq) throw new PageChanged();
    last = line;
    yield record;
  }
  if ((source.lineCount?.() ?? last) !== source.throughSeq || !source.isCurrent()) throw new PageChanged();
}

interface TurnEntry {
  readonly id: string;
  readonly ordinal: number;
  readonly block: number;
  readonly bytes: number;
  readonly feedback?: FeedbackTurnAttribution;
  readonly lastStep?: number;
}

interface Block {
  readonly hash: string;
  readonly firstOrdinal: number;
  readonly lastOrdinal: number;
  readonly byteRange: [number, number];
}

interface Directory {
  readonly generation: string;
  readonly branch: string;
  readonly throughSeq: number;
  readonly blocks: Block[];
  readonly entries: TurnEntry[];
  readonly anchors: ConversationState['anchors'];
  readonly tools: [string, string][];
  readonly interactions: Record<string, string>;
  readonly latestAgentTurnId?: string;
  readonly ownerPromptId?: string;
  readonly continuable: boolean;
  readonly context?: ConversationState['modelContextSnapshot'];
}

function project(source: TurnPageSource, state: ConversationState): Directory {
  const last = state.turns.findLast(turn => turn.kind === 'agent');
  const first = last?.items[0];
  let ownerPromptId = state.latestPromptId ?? (first?.type === 'notification' ? first.item_id : undefined);
  for (let i = state.turns.length - 1; ownerPromptId === undefined && i >= 0; i--) {
    const item = state.turns[i]!.items.findLast(item => item.type === 'user_message' && item.prompt_ids.length > 0);
    if (item?.type === 'user_message') ownerPromptId = item.prompt_ids.at(-1);
  }
  return {
    generation: source.generation, branch: source.branch, throughSeq: source.throughSeq,
    blocks: [], entries: [], anchors: state.anchors, context: source.debug ? state.modelContextSnapshot : undefined,
    tools: Object.entries(state.tools).flatMap(([id, tool]) => tool.turnId ? [[id, tool.turnId]] : []),
    interactions: state.interactions, latestAgentTurnId: last?.turn_id,
    ownerPromptId: state.trailingRejectedPrompt || !last ? undefined : ownerPromptId,
    continuable: !state.trailingRejectedPrompt && last?.status === 'ended' &&
      (last.outcome === 'interrupted' || (last.outcome === 'failed' && last.end_reason !== 'blocked')),
  };
}

const events = new Map<string, Event2Class>(RECORD_EVENTS.map(event => [event.type, event]));
export function conversationRecord(agentId: string, record: Parameters<typeof event2FromRecord>[1]) {
  const cls = events.get(record.type);
  if (!cls || (cls.agentDomain && record['agentId'] !== undefined && record['agentId'] !== agentId)) return;
  return event2FromRecord(cls, cls.agentDomain ? { ...record, agentId } : record)?.serialize();
}

const missingBlock = new Error('Missing turn page');
type ReadTurn = (entry: TurnEntry) => Promise<DebugConversationTurn>;

export class TurnPages {
  static fromWire(
    store: TurnPageStore,
    wire: IWireService,
    options: Pick<TurnPageSource, 'sessionId' | 'agentId' | 'debug' | 'local' | 'fork' | 'runningTurn' | 'loadMedia' | 'isCurrent'>,
  ): TurnPages | undefined {
    const view = wire.spanView?.();
    const throughSeq = wire.lineCount();
    if (!options.local || !view || !view.get(throughSeq)) return undefined;
    const { file, size, generation, branch } = view.revision;
    return new TurnPages(store, {
      ...options, throughSeq, branch, generation: JSON.stringify([file, size, generation]), wireVersion: WIRE_PROTOCOL_VERSION,
      isCurrent: () => options.isCurrent() && view.current() && wire.lineCount() === throughSeq,
      stream: wire.stream.bind(wire), lineCount: wire.lineCount.bind(wire),
    });
  }

  private directory?: Directory;
  private hot = new Map<string, DebugConversationTurn>();
  private readonly version: string;

  constructor(private readonly store: TurnPageStore, private readonly source: TurnPageSource) {
    const { sessionId, agentId, generation, branch, throughSeq, wireVersion, debug, fork, runningTurn } = source;
    this.version = JSON.stringify([2, sessionId, agentId, generation, branch, throughSeq, wireVersion, debug, fork, runningTurn]);
  }

  get generation() {
    return this.source.generation;
  }

  get branch() {
    return this.source.branch;
  }

  get debug() {
    return this.source.debug;
  }

  summary(): Promise<Directory> {
    return this.query(async directory => structuredClone(directory));
  }

  turn(id: string) {
    return this.query(async ({ entries }, read) => {
      const entry = entries.find(entry => entry.id === id);
      if (!entry) return undefined;
      return { turn: await read(entry), feedback: structuredClone(entry.feedback), lastStep: entry.lastStep };
    });
  }

  async firstPage(limit: number, signal: AbortSignal) {
    return this.query(async (directory, read) => ({
      throughSeq: directory.throughSeq,
      page: await this.readPage(directory.entries, read, undefined, limit, signal),
      context: structuredClone(directory.context),
    }), signal);
  }

  page(before: number | undefined, limit: number): Promise<DebugConversationTurnsPage> {
    return this.query(({ entries }, read) => this.readPage(entries, read, before, limit));
  }

  private async readPage(entries: TurnEntry[], read: ReadTurn, before: number | undefined, limit: number, signal?: AbortSignal) {
    let index = before === undefined ? entries.length - 1 : entries.findLastIndex(entry => entry.ordinal < before);
    const turns: DebugConversationTurn[] = [];
    let remaining = PAGE_BYTES - PAGE_ENVELOPE_BYTES;
    for (; index >= 0 && turns.length < limit; index--) {
      signal?.throwIfAborted();
      const entry = entries[index]!;
      if (turns.length > 0 && entry.bytes > remaining) break;
      const turn = await read(entry);
      signal?.throwIfAborted();
      const loaded = this.source.loadMedia ? await withLoadedMedia(turn, this.source.loadMedia) : turn;
      const bytes = loaded === turn ? entry.bytes : turnBytes(loaded);
      if (turns.length > 0 && bytes > remaining) break;
      turns.unshift(loaded);
      remaining -= bytes;
    }
    return { turns, has_more: index >= 0 };
  }

  private check(): void {
    if (!this.source.local) throw new Error('Turn page source unavailable');
    if (!this.source.isCurrent()) throw new PageChanged();
  }

  private reader(directory: Directory, files: TurnPageFiles): ReadTurn {
    let current = -1;
    let turns: DebugConversationTurn[] = [];
    const hot = this.hot;
    return async entry => {
      if (entry.block < 0) return structuredClone(hot.get(entry.id)!);
      if (entry.block !== current) {
        const block = await files.block(directory.blocks[entry.block]!.hash);
        if (!block) throw missingBlock;
        turns = JSON.parse(block) as DebugConversationTurn[];
        current = entry.block;
      }
      return turns.find(turn => turn.turn_id === entry.id)!;
    };
  }

  private async query<T>(run: (directory: Directory, read: ReadTurn) => Promise<T>, firstFrame?: AbortSignal): Promise<T> {
    firstFrame?.throwIfAborted();
    this.check();
    const { sessionId, agentId, debug } = this.source;
    const files = await this.store.open(sessionId, agentId, debug);
    const checkIndex = async () => {
      const body = await files?.index(this.version);
      if (firstFrame && body === null) throw new PageChanged();
      firstFrame?.throwIfAborted();
      this.check();
      return body;
    };
    if (files && (firstFrame || !this.directory)) {
      const body = await checkIndex();
      if (body) this.directory = JSON.parse(body) as Directory;
    }
    if (files && this.directory) {
      try {
        const value = await run(this.directory, this.reader(this.directory, files));
        if (firstFrame) await checkIndex();
        this.check();
        return value;
      } catch (error) {
        if (error !== missingBlock) throw error;
      }
    }
    return this.store.serialize(async () => {
      this.check();
      const state = createConversationState(agentId, this.source.fork, true);
      firstFrame?.throwIfAborted();
      for await (const record of snapshotRecords(this.source, firstFrame)) {
        const normalized = conversationRecord(agentId, record);
        if (normalized) applyConversationRecord(state, normalized);
      }
      this.check();
      const settled = settleOrphanTurns(state, { turnNumber: this.source.runningTurn });
      const directory = project(this.source, settled);
      const turns = new Map<string, DebugConversationTurn>();
      for (const turn of settled.turns) {
        const id = turn.turn_id;
        const dto = debug ? withModelContext(turn, settled.modelContext[id]) : turn;
        turns.set(id, dto);
        directory.entries.push({ id, ordinal: turn.ordinal, bytes: turnBytes(dto), block: -1,
          feedback: settled.feedbackAttribution.get(id), lastStep: settled.steps[id]?.at(-1)?.index });
      }
      if (files) {
        if (firstFrame) await checkIndex();
        try {
          this.hot = await this.save(files, directory, turns);
          this.directory = directory;
        } catch {
          this.directory = undefined;
        }
        await this.store.trim().catch(() => undefined);
      }
      this.check();
      const value = await run(directory, async entry => JSON.parse(JSON.stringify(turns.get(entry.id))) as DebugConversationTurn);
      if (firstFrame) await checkIndex();
      this.check();
      return value;
    });
  }

  private async save(files: TurnPageFiles, directory: Directory, turns: Map<string, DebugConversationTurn>) {
    const { entries, blocks } = directory;
    const hot = new Map<string, DebugConversationTurn>();
    for (const [id, turn] of turns) {
      if (turn.status !== 'ended' || turn.items.flatMap(mediaOf).some(media => media.url && !media.url.startsWith('blobref:'))) {
        hot.set(id, JSON.parse(JSON.stringify(turn)) as DebugConversationTurn);
      }
    }
    for (let start = 0; start < entries.length;) {
      if (hot.has(entries[start]!.id)) {
        start++;
        continue;
      }
      let end = start;
      let size = 1;
      while (end < entries.length && !hot.has(entries[end]!.id) && (end === start || size + entries[end]!.bytes <= PAGE_BYTES)) {
        size += entries[end]!.bytes;
        entries[end] = { ...entries[end]!, block: blocks.length };
        end++;
      }
      const text = JSON.stringify(entries.slice(start, end).map(entry => turns.get(entry.id)));
      const hash = await files.put(text);
      blocks.push({ hash, firstOrdinal: entries[start]!.ordinal, lastOrdinal: entries[end - 1]!.ordinal, byteRange: [0, size] });
      start = end;
    }
    this.check();
    if (hot.size === 0) await files.commit(this.version, JSON.stringify(directory));
    return hot;
  }
}
