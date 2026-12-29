import { computed, type ComputedRef } from 'vue';
import type { ChatTurn, ToolCall } from '../../core/client/types';
import type { AssistantRenderBlock } from '../chatTurnRendering';
import {
  isCoordinatorAgent,
  isFinishedReport,
  parseReportRef,
  projectMessageReportOf,
  reportRef,
  THREAD_BRIEF_REF,
} from './projectMessageView';
import { projectToolKind, sentMessage, sentRecipients, toolMessageId } from './projectTools';

const REPORTS_TO_MERGE = 3;

export interface ForwardReceipt {
  threadId: string;
  messageId: string;
}

type Edge = 'line' | 'text' | 'none';

function toolsOf(turn: ChatTurn): readonly ToolCall[] {
  return turn.tools ?? turn.blocks?.flatMap((block) => (block.kind === 'tool' ? [block.tool] : [])) ?? [];
}

function isForward(tool: ToolCall): boolean {
  return tool.status !== 'error' && projectToolKind(tool) === 'forwardmessage';
}

function reportsToCoordinator(tool: ToolCall): boolean {
  const to = sentRecipients(tool);
  return tool.status !== 'error' && projectToolKind(tool) === 'sendmessage' && to !== undefined && isCoordinatorAgent(to[0]);
}

export function useProjectTranscript(options: {
  turns: () => readonly ChatTurn[];
  threadId: () => string | undefined;
  enabled: () => boolean;
  running: () => boolean;
  complete: () => boolean;
  visibleBlocks: (turn: ChatTurn) => readonly AssistantRenderBlock[];
  waitsOnYou: (threadId: string) => boolean;
  standsAlone: (messageId: string) => boolean;
}) {
  const relevant = computed(options.enabled);

  const groups = computed(() => {
    const leaders = new Map<ChatTurn, ChatTurn[]>();
    const merged = new Set<ChatTurn>();
    if (!relevant.value || options.threadId() !== undefined) return { leaders, merged };
    let run: ChatTurn[] = [];
    const flush = (): void => {
      if (run.length >= REPORTS_TO_MERGE) {
        leaders.set(run[0]!, run);
        for (const turn of run.slice(1)) merged.add(turn);
      }
      run = [];
    };
    for (const turn of options.turns()) {
      const alone = options.standsAlone(turn.projectMessage?.messageId ?? turn.id);
      if (alone || !isFinishedReport(turn)) flush();
      else run.push(turn);
    }
    flush();
    return { leaders, merged };
  });

  const forwards = computed(() => {
    const receipts = new Map<ChatTurn, ForwardReceipt[]>();
    if (!relevant.value) return receipts;
    let user: ChatTurn | undefined;
    for (const turn of options.turns()) {
      if (turn.role === 'user') user = turn;
      if (turn.role !== 'assistant' || user === undefined) continue;
      for (const tool of toolsOf(turn).filter(isForward)) {
        const sent = sentMessage(tool);
        receipts.set(user, [...(receipts.get(user) ?? []), ...sent.to.map((threadId) => ({ threadId, messageId: sent.id }))]);
      }
    }
    return receipts;
  });

  const waiting = computed(() => {
    const found = new Set<ChatTurn>();
    if (!relevant.value || options.threadId() !== undefined) return found;
    const seen = new Set<string>();
    for (const turn of options.turns().toReversed()) {
      const from = turn.projectMessage?.fromAgentId;
      if (turn.role !== 'project_message' || isCoordinatorAgent(from) || seen.has(from!)) continue;
      seen.add(from!);
      if (options.waitsOnYou(from!)) found.add(turn);
    }
    return found;
  });

  const reportRefs: ComputedRef<Record<string, string>> = computed(() => {
    const refs: Record<string, string> = {};
    const counts = new Map<string, number>();
    if (!relevant.value) return refs;
    for (const turn of options.turns().toReversed()) {
      const found = turn.role === 'project_message' ? projectMessageReportOf(turn) : undefined;
      if (found === undefined) continue;
      const threadId = turn.projectMessage!.fromAgentId;
      const fromEnd = counts.get(threadId) ?? 0;
      counts.set(threadId, fromEnd + 1);
      refs[turn.projectMessage!.messageId ?? turn.id] = reportRef(threadId, fromEnd, found.report.turnNumber);
    }
    return refs;
  });

  const runs = computed(() => {
    const list: ChatTurn[][] = [];
    if (options.threadId() === undefined) return list;
    for (const turn of options.turns()) {
      if (turn.projectMessage?.pending === true || turn.steered === true || turn.projectMessage?.delivery === 'steer') continue;
      if (turn.role === 'user' || turn.role === 'project_message') {
        list.push([turn]);
        continue;
      }
      if (turn.role !== 'assistant') continue;
      const current = list.at(-1);
      const before = current?.findLast((item) => item.role === 'assistant');
      const sameTurn = before === undefined || (before.daemonTurnId !== undefined && before.daemonTurnId === turn.daemonTurnId);
      if (current !== undefined && sameTurn) current.push(turn);
      else list.push([turn]);
    }
    return list;
  });

  const reported = computed(() => {
    const list: { turn: ChatTurn; ref: string; hasText: boolean }[] = [];
    const threadId = options.threadId();
    if (threadId === undefined) return list;
    for (const [at, run] of [...runs.value.entries()].toReversed()) {
      const last = run.at(-1)!;
      const unanswered = last.role !== 'assistant';
      if (unanswered && at === runs.value.length - 1 && options.running()) continue;
      const state = unanswered ? 'failed' : last.daemonTurnState;
      if (state !== 'completed' && state !== 'failed' && state !== 'cancelled') continue;
      const tools = run.flatMap(toolsOf);
      if (state === 'completed' && (last.daemonTurnContinuation === 'turn' || tools.some(reportsToCoordinator))) continue;
      const answers = run.filter((turn) => turn.role === 'assistant');
      const hasText = state === 'completed'
        && (answers.some((turn) => turn.text.trim() !== '') || tools.some((tool) => projectToolKind(tool) === 'wrapup'));
      list.push({ turn: last, ref: reportRef(threadId, list.length, last.forkTurnIndex), hasText });
    }
    return list;
  });
  const sent = computed(() => new Map(reported.value.filter((item) => item.hasText).map((item) => [item.turn.id, item.ref])));

  function runOf(turnNumber: number): ChatTurn | undefined {
    const numbered = (run: ChatTurn[]) => run.findLast((turn) => turn.role === 'assistant' && turn.daemonTurnId !== undefined);
    const lastNumber = (run: ChatTurn[]): number | undefined => {
      const turn = numbered(run);
      return turn?.forkTurnIndex ?? turn?.daemonTurnId;
    };
    const next = runs.value.findIndex((run) => (lastNumber(run) ?? -1) >= turnNumber);
    const previous = runs.value.slice(0, next < 0 ? undefined : next).findLastIndex((run) => lastNumber(run) !== undefined);
    const covers = next >= 0 && numbered(runs.value[next]!)!.daemonTurnId! <= turnNumber;
    if (covers) return runs.value[next]!.at(-1);
    if (previous < 0 && !options.complete()) return undefined;
    const since = turnNumber - (previous < 0 ? -1 : lastNumber(runs.value[previous]!)!);
    return runs.value[Math.min(previous + since, next < 0 ? runs.value.length - 1 : next)]?.at(-1);
  }

  const isMerged = (turn: ChatTurn): boolean => groups.value.merged.has(turn);

  function linesOf(turn: ChatTurn): { top: Edge; bottom: Edge; any: boolean; only: boolean } {
    if (turn.role === 'project_message') {
      const edge = turn.projectMessage?.forwarded === true ? 'text' : 'line';
      return { top: edge, bottom: edge, any: true, only: true };
    }
    if (turn.role !== 'assistant') return { top: 'none', bottom: 'none', any: false, only: false };
    const blocks = options.visibleBlocks(turn);
    const edge = (block: AssistantRenderBlock | undefined): Edge => (block?.kind !== 'project' || block.question !== undefined ? 'text' : 'line');
    const any = blocks.some((block) => block.kind === 'project');
    return { top: edge(blocks[0]), bottom: edge(blocks.at(-1)), any, only: any && blocks.every((block) => block.kind === 'project') };
  }

  function isEmptyForward(turn: ChatTurn): boolean {
    return turn.role === 'assistant' && toolsOf(turn).some(isForward) && options.visibleBlocks(turn).length === 0;
  }

  const isHidden = (turn: ChatTurn): boolean => relevant.value && (isMerged(turn) || isEmptyForward(turn));

  function previousOf(index: number): ChatTurn | undefined {
    const turns = options.turns();
    let before = index - 1;
    while (before > 0 && isHidden(turns[before]!)) before -= 1;
    return turns[before];
  }

  function gapStyle(turn: ChatTurn, index: number): { paddingTop: string } | undefined {
    if (!relevant.value || index === 0) return undefined;
    const previous = previousOf(index);
    if (previous === undefined) return undefined;
    const top = linesOf(turn).top;
    const bottom = linesOf(previous).bottom;
    if (top !== 'line' && bottom !== 'line') return undefined;
    if (top === 'line' && bottom === 'line') return { paddingTop: '2px' };
    if (top === 'line' && previous.role === 'user') return { paddingTop: '12px' };
    if (turn.role === 'user') return { paddingTop: '18px' };
    return { paddingTop: turn.role === 'assistant' && top === 'text' && bottom === 'line' ? '4px' : '14px' };
  }

  function resolve(reference: string): { turnId: string; messageId: string } | undefined {
    const turns = options.turns();
    if (reference === THREAD_BRIEF_REF) {
      const first = turns.find((turn) => turn.role === 'project_message') ?? turns[0];
      return first === undefined ? undefined : { turnId: first.id, messageId: first.projectMessage?.messageId ?? first.id };
    }
    const report = parseReportRef(reference);
    if (report !== undefined && report.threadId === options.threadId()) {
      const turn = report.turnNumber === undefined
        ? reported.value.find((item) => parseReportRef(item.ref)?.fromEnd === report.fromEnd)?.turn
        : runOf(report.turnNumber);
      if (turn === undefined) return undefined;
      return { turnId: turn.id, messageId: sent.value.get(turn.id) ?? turn.projectMessage?.messageId ?? turn.id };
    }
    const refs = report === undefined ? [] : Object.entries(reportRefs.value).flatMap(([id, ref]) => {
      const parsed = parseReportRef(ref);
      return parsed?.threadId === report.threadId ? [{ ...parsed, id }] : [];
    });
    const exact = report?.turnNumber === undefined ? undefined : refs.find((ref) => ref.turnNumber === report.turnNumber);
    const canCount = report?.turnNumber === undefined || options.complete() || refs.every((ref) => ref.turnNumber === undefined);
    const counted = canCount ? refs.find((ref) => ref.fromEnd === report?.fromEnd) : undefined;
    const id = report === undefined ? reference : (exact ?? counted)?.id;
    if (id === undefined) return undefined;
    for (const turn of turns) {
      if (turn.projectMessage?.messageId === id || turn.id === id) {
        const leader = [...groups.value.leaders].find(([, group]) => group.includes(turn))?.[0] ?? turn;
        return { turnId: leader.id, messageId: id };
      }
      if (forwards.value.get(turn)?.some((item) => item.messageId === id)) return { turnId: turn.id, messageId: id };
      if (toolsOf(turn).some((tool) => projectToolKind(tool) === 'sendmessage' && toolMessageId(tool) === id)) return { turnId: turn.id, messageId: id };
    }
    return undefined;
  }

  return {
    reportRefs,
    isMerged,
    isHidden,
    gapStyle,
    waiting,
    resolve,
    groupOf: (turn: ChatTurn): readonly ChatTurn[] | undefined => groups.value.leaders.get(turn),
    isBrief: (turn: ChatTurn): boolean => options.threadId() !== undefined && options.turns()[0] === turn,
    hasLines: (turn: ChatTurn): boolean => relevant.value && linesOf(turn).any,
    onlyLines: (turn: ChatTurn): boolean => relevant.value && turn.role === 'assistant' && linesOf(turn).only,
    receipts: (turn: ChatTurn): readonly ForwardReceipt[] => forwards.value.get(turn) ?? [],
    sentRef: (turn: ChatTurn): string | undefined => sent.value.get(turn.id),
  };
}
