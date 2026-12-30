import {
  renderToolResultForModel,
  type ContentPart,
  type Message as CoreMessage,
} from '@moonshot-ai/core/llm/message';
import {
  cutTurnUndo1x,
  decode1xRecords,
  type CanonicalEvent,
  type CanonicalReplayFrame,
} from '@moonshot-ai/agent-core-v2/wire/v1x';

import type {
  ConfigSnapshot,
  ContextMessage,
  ContextProjection,
  DiagnosticRecord,
  GoalSnapshot,
  PermissionMode,
  ProjectedMessage,
  PromptOrigin,
  TokenUsage,
  UsageTotals,
  WireEntry,
} from './agent-record-types';

export type {
  ConfigSnapshot,
  ContextProjection,
  GoalSnapshot,
  ProjectedMessage,
  UsageTotals,
} from './agent-record-types';

const ZERO: TokenUsage = { inputOther: 0, output: 0, inputCacheRead: 0, inputCacheCreation: 0 };

/**
 * Build the `vis` conversation timeline from `wire/v1x` canonical frames plus
 * physical wire lines:
 * - message and context transitions come from `decode1x` (`message.appended`,
 *   `context.settled`, `compaction.completed`), so step folding, interrupted
 *   tool closure, and compaction retention stay single-sourced in `wire/v1x`;
 * - physical `lineNo` markers and observational side-panel records (`usage.*`,
 *   `token_counting.*`, `micro_compaction.*`, `swarm_mode.*`, `context.undo`)
 *   are read from the migrated diagnostic records via weak field guards.
 */
export function projectContext(
  entries: ReadonlyArray<WireEntry>,
  mode: 'model' | 'full' = 'model',
  decodedFrames?: readonly CanonicalReplayFrame[],
): ContextProjection {
  const frames = decodedFrames ?? decodeDiagnosticFrames(entries, mode === 'model');
  let frameCursor = 0;
  let messages: ProjectedMessage[] = [];
  let modelMessages: ProjectedMessage[] = [];
  const usage: UsageTotals = {
    byScope: { session: { ...ZERO }, turn: { ...ZERO }, prediction: { ...ZERO } },
    byModel: {},
  };
  const config: ConfigSnapshot = {};
  let permissionMode: PermissionMode | null = null;
  let planActive = false;
  let planId: string | undefined;
  let contextTokens = 0;
  let goal: GoalSnapshot | null = null;
  let swarm: { active: boolean; trigger?: string } = { active: false };
  let microCutoff = 0;
  let stepOpen = false;
  let stepStartLine = 0;
  let stepUuid: string | undefined;
  let syntheticToolOrdinal = 0;
  let settledCompactionMessages: readonly CoreMessage[] | undefined;
  const toolResultLines = new Map<string, number>();
  const deferredMessageLines: number[] = [];
  let activeEntries: WireEntry[] = [];
  let overrideCompactionMessages: readonly CoreMessage[] | undefined;

  const pushModelMessage = (message: ProjectedMessage): void => {
    modelMessages.push(message);
    messages.push(message);
  };

  const onFrame = (frame: CanonicalReplayFrame, lineNo: number, rawRecord?: Partial<DiagnosticRecord<string>>): void => {
    const event = frame.event;
    if (event.type === 'message.appended') {
      const source = event.source;
      const message = toVisMessage(event.message as CoreMessage);
      let assignedLine = lineNo;
      let toolStepUuids: string[] = [];
      if (source === 'llm' && stepStartLine > 0) {
        assignedLine = stepStartLine;
        if (stepUuid !== undefined) toolStepUuids = [stepUuid];
      } else if (message.role === 'tool') {
        const directLine = message.toolCallId === undefined ? undefined : toolResultLines.get(message.toolCallId);
        if (message.toolCallId !== undefined) toolResultLines.delete(message.toolCallId);
        assignedLine = directLine ?? lineNo - 0.25 - syntheticToolOrdinal++ / 1000;
      } else if (deferredMessageLines.length > 0) {
        assignedLine = deferredMessageLines.shift()!;
      }
      pushModelMessage({
        lineNo: assignedLine,
        time: frame.time,
        source: 'append_message',
        message,
        toolStepUuids,
      });
      return;
    }
    if (event.type === 'context.settled') {
      const reason = (event as { reason?: string }).reason;
      if (reason === 'clear') {
        settledCompactionMessages = undefined;
        modelMessages = [];
        if (mode === 'model') {
          messages = [];
          microCutoff = 0;
        } else {
          messages.push({
            lineNo,
            time: frame.time,
            source: 'clear',
            message: { role: 'assistant', content: [], toolCalls: [] },
            toolStepUuids: [],
          });
        }
      } else if (reason === 'compaction') {
        settledCompactionMessages = overrideCompactionMessages ?? (event as { messages: CoreMessage[] }).messages;
        overrideCompactionMessages = undefined;
      }
      return;
    }
    if (event.type === 'compaction.completed') {
      const shapeMessages = settledCompactionMessages ?? [];
      settledCompactionMessages = undefined;
      const result: Partial<DiagnosticRecord<string>> =
        (event as { result?: Partial<DiagnosticRecord<string>> }).result ?? {};
      const legacyTail = rawRecord?.legacyTail === true || rawRecord?.keptUserMessageCount === undefined;
      const stats = {
        compactedCount: result.compactedCount ?? rawRecord?.count ?? 0,
        tokensBefore: typeof rawRecord?.tokensBefore === 'number'
          ? rawRecord.tokensBefore
          : legacyTail ? undefined : typeof result.tokensBefore === 'number' ? result.tokensBefore : undefined,
        tokensAfter: typeof result.tokensAfter === 'number' ? result.tokensAfter : undefined,
      };
      const summaryIndex = legacyTail
        ? (shapeMessages.length > 0 ? 0 : -1)
        : shapeMessages.findIndex((m) => (
            (m.attributes as { origin?: { kind?: string } } | undefined)?.origin?.kind === 'compaction_summary'
          ));
      const summaryCore = summaryIndex >= 0 ? shapeMessages[summaryIndex] : undefined;
      const fullSummaryText = rawSummaryText(rawRecord, result.contextSummary);
      const summaryBubble: ProjectedMessage = {
        lineNo,
        time: frame.time,
        source: 'compaction_summary',
        message: {
          role: 'user',
          content: [{ type: 'text', text: fullSummaryText }],
          origin: { kind: 'compaction_summary' },
        },
        toolStepUuids: [],
        compaction: stats,
      };
      const modelSummaryBubble: ProjectedMessage = summaryCore === undefined
        ? summaryBubble
        : { ...summaryBubble, message: toVisMessage(summaryCore) };

      const prior = [...modelMessages];
      const used = new Set<ProjectedMessage>();
      let syntheticOrdinal = 0;
      modelMessages = shapeMessages.map((core, index) => {
        if (index === summaryIndex) return modelSummaryBubble;
        const view = toVisMessage(core);
        const match = prior.find((candidate) => !used.has(candidate) && sameMessage(candidate.message, view));
        if (match !== undefined) {
          used.add(match);
          return match;
        }
        syntheticOrdinal += 1;
        return {
          lineNo: lineNo - 0.5 - syntheticOrdinal / 1000,
          time: frame.time,
          source: 'append_message',
          message: view,
          toolStepUuids: [],
        };
      });
      if (mode === 'model') {
        messages = [...modelMessages];
      } else {
        messages.push(summaryBubble);
      }
      microCutoff = 0;
      if (stats.tokensAfter !== undefined) contextTokens = stats.tokensAfter;
    }
  };

  const consumeUntil = (
    predicate: (event: CanonicalEvent) => boolean,
    lineNo: number,
    rawRecord?: Partial<DiagnosticRecord<string>>,
  ): void => {
    while (frameCursor < frames.length) {
      const frame = frames[frameCursor++]!;
      onFrame(frame, lineNo, rawRecord);
      if (predicate(frame.event)) return;
    }
  };

  const nextMessageFrame = (): Extract<CanonicalEvent, { type: 'message.appended' }> | undefined => {
    for (let cursor = frameCursor; cursor < frames.length; cursor++) {
      const event = frames[cursor]!.event;
      if (event.type === 'message.appended') return event as Extract<CanonicalEvent, { type: 'message.appended' }>;
      if (event.type === 'context.settled') return undefined;
    }
    return undefined;
  };

  for (const [entryIndex, entry] of entries.entries()) {
    syntheticToolOrdinal = 0;
    const rec: DiagnosticRecord<string> = entry.data;
    switch (rec.type) {
      case 'context.append_message': {
        if (stepOpen) {
          deferredMessageLines.push(entry.lineNo);
        } else if (rec.message !== undefined && nextMessageMatches(nextMessageFrame(), rec.message)) {
          consumeUntil((event) => event.type === 'message.appended', entry.lineNo, rec);
        }
        break;
      }
      case 'context.append_loop_event': {
        const ev = rec.event;
        if (ev?.type === 'step.begin') {
          stepOpen = true;
          stepStartLine = entry.lineNo;
          stepUuid = typeof ev.uuid === 'string' ? ev.uuid : undefined;
        } else if (ev?.type === 'content.part' || ev?.type === 'tool.call') {
          if (!stepOpen && frames[frameCursor]?.event.type !== 'turn.ended' && frames[frameCursor]?.event.type !== 'context.settled') {
            stepStartLine = entry.lineNo;
            stepUuid = typeof ev.stepUuid === 'string' ? ev.stepUuid : undefined;
            stepOpen = true;
          }
        } else if (ev?.type === 'tool.result') {
          if (typeof ev.toolCallId === 'string') toolResultLines.set(ev.toolCallId, entry.lineNo);
          if (!stepOpen && nextMessageMatches(nextMessageFrame(), { role: 'tool', toolCallId: ev.toolCallId })) {
            consumeUntil((event) => event.type === 'message.appended', entry.lineNo, rec);
          }
        } else if (ev?.type === 'step.end') {
          if (stepOpen) {
            consumeUntil((event) => event.type === 'step.ended', entry.lineNo, rec);
            stepOpen = false;
            stepStartLine = 0;
            stepUuid = undefined;
          }
          const stepUsage = ev.usage as TokenUsage | undefined;
          if (stepUsage?.inputCacheRead !== undefined) {
            const fill = stepUsage.inputCacheRead + stepUsage.inputCacheCreation + stepUsage.inputOther + stepUsage.output;
            if (fill > 0) contextTokens = fill;
          }
        }
        break;
      }
      case 'turn.ended':
        if (stepOpen || frames[frameCursor]?.event.type === 'turn.ended') {
          consumeUntil((event) => event.type === 'turn.ended', entry.lineNo, rec);
          stepOpen = false;
          stepStartLine = 0;
          stepUuid = undefined;
        }
        break;
      case 'context.apply_compaction': {
        if (mode === 'model') {
          const localFrames = decodeDiagnosticFrames([...activeEntries, entry], false);
          for (let cursor = localFrames.length - 1; cursor >= 0; cursor--) {
            const event = localFrames[cursor]!.event;
            if (event.type === 'context.settled' && (event as { reason?: string }).reason === 'compaction') {
              overrideCompactionMessages = (event as { messages: CoreMessage[] }).messages;
              break;
            }
          }
        }
        consumeUntil((event) => event.type === 'compaction.completed', entry.lineNo, rec);
        stepOpen = false;
        stepStartLine = 0;
        stepUuid = undefined;
        if (typeof rec.tokensAfter === 'number') contextTokens = rec.tokensAfter;
        break;
      }
      case 'context.clear':
        consumeUntil((event) => event.type === 'context.settled', entry.lineNo, rec);
        stepOpen = false;
        stepStartLine = 0;
        stepUuid = undefined;
        deferredMessageLines.length = 0;
        contextTokens = 0;
        break;
      case 'context.update_token_count':
        contextTokens = rec.tokenCount ?? 0;
        break;
      case 'usage.record': {
        const scope = (rec.usageScope ?? 'session') as keyof UsageTotals['byScope'];
        if (rec.usage !== undefined) {
          addUsage(usage.byScope[scope] ?? usage.byScope.session, rec.usage);
          if (typeof rec.model === 'string') {
            usage.byModel[rec.model] ??= { ...ZERO };
            addUsage(usage.byModel[rec.model]!, rec.usage);
          }
        }
        break;
      }
      case 'config.update': {
        if (rec.environmentDisclosure?.cwd !== undefined) config.cwd = rec.environmentDisclosure.cwd;
        if (rec.modelAlias !== undefined) config.modelAlias = rec.modelAlias;
        if (rec.profileName !== undefined) config.profileName = rec.profileName;
        const effort = rec.thinkingEffort ?? rec.thinkingLevel;
        if (effort !== undefined) config.thinkingEffort = effort;
        if (rec.systemPrompt !== undefined) config.systemPrompt = rec.systemPrompt;
        break;
      }
      case 'profile.bind': {
        if (rec.environmentDisclosure?.cwd !== undefined) config.cwd = rec.environmentDisclosure.cwd;
        if (rec.modelAlias !== undefined) config.modelAlias = rec.modelAlias;
        if (rec.profileName !== undefined) config.profileName = rec.profileName;
        config.thinkingEffort = rec.thinkingEffort;
        config.systemPrompt = rec.systemPrompt;
        break;
      }
      case 'permission.set_mode':
        permissionMode = rec.mode as PermissionMode;
        break;
      case 'plan_mode.enter':
        planActive = true; planId = rec.id; break;
      case 'plan_mode.cancel':
      case 'plan_mode.exit':
        planActive = false; planId = undefined; break;
      case 'context.undo': {
        const cut = cutTurnUndo1x(
          entries.slice(0, entryIndex).map((candidate) => ({
            record: candidate.data as never,
            line: candidate.lineNo,
          })),
          rec.count ?? 0,
        );
        const removedMessageCount = cut === undefined
          ? 0
          : modelMessages.filter((message) => message.lineNo > cut.line).length;
        if (cut !== undefined) {
          modelMessages = modelMessages.filter((message) => message.lineNo <= cut.line);
          if (mode === 'model') {
            const removedIndexes = new Set(
              entries.slice(cut.index, entryIndex)
                .filter((candidate) => isConversationRecordType(candidate.data.type))
                .map((candidate) => candidate.lineNo),
            );
            activeEntries = activeEntries.filter((candidate) => !removedIndexes.has(candidate.lineNo));
          }
          stepOpen = false;
          stepStartLine = 0;
          stepUuid = undefined;
          if (mode === 'model') {
            messages = messages.filter((message) => message.lineNo <= cut.line);
            microCutoff = Math.min(microCutoff, modelMessages.length);
          }
        }
        messages.push({
          lineNo: entry.lineNo,
          time: rec.time,
          source: 'undo',
          message: { role: 'assistant', content: [], toolCalls: [] },
          toolStepUuids: [],
          undo: { count: rec.count ?? 0, removedMessageCount },
        });
        break;
      }
      case 'micro_compaction.apply':
        microCutoff = rec.cutoff ?? 0;
        break;
      case 'goal.create':
        goal = {
          goalId: rec.goalId ?? '',
          objective: rec.objective ?? '',
          completionCriterion: rec.completionCriterion,
        };
        break;
      case 'goal.update':
        if (goal !== null) {
          const prev: GoalSnapshot = goal;
          goal = {
            ...prev,
            objective: rec.objective ?? prev.objective,
            status: rec.status ?? prev.status,
            actor: rec.actor ?? prev.actor,
            reason: rec.reason ?? prev.reason,
            tokensUsed: rec.tokensUsed ?? prev.tokensUsed,
            turnsUsed: rec.turnsUsed ?? prev.turnsUsed,
            wallClockMs: rec.wallClockMs ?? prev.wallClockMs,
          };
        }
        break;
      case 'goal.clear':
        goal = null;
        break;
      case 'swarm_mode.enter':
        swarm = { active: true, trigger: rec.trigger };
        break;
      case 'swarm_mode.exit':
        swarm = { active: false };
        break;
      case 'token_counting.measured':
      case 'token_counting.truncated':
      case 'token_counting.rebased':
      case 'token_counting.turn_recorded':
        contextTokens = rec.tokens ?? 0;
        break;
      default:
        break;
    }
    if (rec.type !== 'context.undo' && isConversationRecordType(rec.type)) {
      activeEntries.push(entry);
    }
  }

  const lastLine = entries.at(-1)?.lineNo ?? 0;
  while (frameCursor < frames.length) {
    onFrame(frames[frameCursor++]!, lastLine);
  }

  if (mode === 'model' && microCutoff > 0) {
    let historyIndex = 0;
    for (const pm of messages) {
      if (!isHistoryEntry(pm)) continue;
      if (historyIndex >= microCutoff) break;
      historyIndex++;
      const m = pm.message;
      if (
        m.role === 'tool' &&
        m.toolCallId !== undefined &&
        estimateContentTokens(m.content) >= MICRO_MIN_CONTENT_TOKENS
      ) {
        pm.message = { ...m, content: [{ type: 'text', text: MICRO_TRUNCATED_MARKER }] };
      }
    }
  }

  return {
    messages,
    usage,
    contextTokens,
    config,
    permission: { mode: permissionMode },
    planMode: { active: planActive, id: planId },
    goal,
    swarm,
  };
}

function decodeDiagnosticFrames(
  entries: ReadonlyArray<WireEntry>,
  pruneHistory: boolean,
): readonly CanonicalReplayFrame[] {
  const records = entries.map((entry) => entry.data as never);
  try {
    return decode1xRecords(records, { pruneHistory }).frames;
  } catch {
    const header = (records[0] as { type?: unknown } | undefined)?.type === 'metadata' ? [records[0]] : [];
    const kept = [...header];
    for (const record of records.slice(header.length)) {
      try {
        decode1xRecords([...header, record] as never[], { pruneHistory });
        kept.push(record);
      } catch {}
    }
    try {
      return decode1xRecords(kept as never[], { pruneHistory }).frames;
    } catch {
      return [];
    }
  }
}

function isConversationRecordType(type: string): boolean {
  return (
    type === 'turn.prompt' ||
    type === 'turn.steer' ||
    type === 'turn.cancel' ||
    type === 'turn.ended' ||
    type === 'context.append_message' ||
    type === 'context.append_loop_event' ||
    type === 'context.apply_compaction' ||
    type === 'context.clear'
  );
}

function nextMessageMatches(
  event: Extract<CanonicalEvent, { type: 'message.appended' }> | undefined,
  raw: { role?: unknown; content?: unknown; toolCallId?: unknown },
): boolean {
  if (event === undefined) return false;
  const message = event.message as CoreMessage;
  if (message.role !== raw.role) return false;
  if (message.role === 'tool') return raw.toolCallId === undefined || message.toolCallId === raw.toolCallId;
  return raw.content === undefined || JSON.stringify(message.content) === JSON.stringify(raw.content);
}

function toVisMessage(message: CoreMessage): ContextMessage {
  const attrs = (message.attributes ?? {}) as {
    readonly origin?: PromptOrigin;
    readonly promptId?: string;
    readonly isError?: boolean;
    readonly note?: string;
    readonly partial?: boolean;
  };
  const raw = {
    ...message,
    ...(attrs.origin !== undefined ? { origin: normalizeLegacyOrigin(attrs.origin) } : {}),
    ...(attrs.promptId !== undefined ? { id: attrs.promptId } : {}),
    ...(attrs.isError !== undefined ? { isError: attrs.isError } : {}),
    ...(attrs.note !== undefined ? { note: attrs.note } : {}),
    ...(attrs.partial === true ? { partial: true } : {}),
  } as ContextMessage;
  return modelFacingMessage(raw);
}

function addUsage(into: TokenUsage, src: TokenUsage): void {
  (into as any).inputOther += src.inputOther;
  (into as any).output += src.output;
  (into as any).inputCacheRead += src.inputCacheRead;
  (into as any).inputCacheCreation += src.inputCacheCreation;
}

const MICRO_TRUNCATED_MARKER = '[Old tool result content cleared]';
const MICRO_MIN_CONTENT_TOKENS = 100;

function estimateTokens(text: string): number {
  let asciiCount = 0;
  let nonAsciiCount = 0;
  for (const char of text) {
    if (char.codePointAt(0)! <= 127) {
      asciiCount++;
    } else {
      nonAsciiCount++;
    }
  }
  return Math.ceil(asciiCount / 4) + nonAsciiCount;
}

function estimateContentTokens(content: readonly ContentPart[]): number {
  let total = 0;
  for (const p of content) {
    if (p.type === 'text') total += estimateTokens(p.text);
    else if (p.type === 'think') total += estimateTokens(p.think);
  }
  return total;
}

function isHistoryEntry(pm: ProjectedMessage): boolean {
  return pm.source !== 'undo' && pm.source !== 'clear';
}

function modelFacingMessage(message: ContextMessage): ContextMessage {
  if (message.role !== 'tool') return message;
  return {
    ...message,
    content: renderToolResultForModel({
      output: message.content,
      isError: message.isError,
      note: message.note,
    }),
    note: undefined,
  };
}

function normalizeLegacyOrigin(origin: PromptOrigin): PromptOrigin {
  if (origin.kind !== 'background_task') return origin;
  return { ...origin, kind: 'task' };
}

function sameMessage(a: ContextMessage, b: ContextMessage): boolean {
  if (a.role !== b.role) return false;
  if (a.role === 'tool' && b.role === 'tool' && a.toolCallId !== b.toolCallId) return false;
  if (a.content.length !== b.content.length) return false;
  const aCalls = a.role === 'assistant' ? a.toolCalls : [];
  const bCalls = b.role === 'assistant' ? b.toolCalls : [];
  return JSON.stringify(a.content) === JSON.stringify(b.content) &&
    JSON.stringify(aCalls) === JSON.stringify(bCalls);
}

function rawSummaryText(rec: Partial<DiagnosticRecord<string>> | undefined, contextSummary: unknown): string {
  const rawSummary = rec?.summary;
  if (typeof rawSummary === 'string') return rawSummary;
  if (typeof rawSummary === 'object' && rawSummary !== null && 'content' in rawSummary) {
    const content = (rawSummary as { content?: unknown }).content;
    if (Array.isArray(content)) {
      return (content as ContentPart[])
        .filter((part): part is Extract<ContentPart, { type: 'text' }> => part?.type === 'text')
        .map((part) => part.text)
        .join('\n');
    }
  }
  return typeof contextSummary === 'string'
    ? contextSummary
    : typeof rec?.contextSummary === 'string' ? rec.contextSummary : '';
}
