import type { AppSubagentPhase } from '../api/types';
import type { SwarmMember } from './swarmGroups';
import type { SwarmResult, SwarmResultSubagent } from '../lib/parseSwarmResult';

export interface SwarmCardRow {
  id: string;
  agentId?: string;
  taskId?: string;
  name: string;
  activity: string;
  detail: string;
  phase: AppSubagentPhase;
  suspendedReason?: string;
  subagentType?: string;
  model?: string;
  thinkingEffort?: string;
}

export interface SwarmPlannedItem {
  readonly index: number;
  readonly name: string;
  readonly subagentType?: string;
  readonly model?: string;
  readonly resume?: boolean;
  readonly agentId?: string;
}

export interface SwarmInputPlan {
  readonly description?: string;
  readonly items: SwarmPlannedItem[];
}

export function parseSwarmInputPlan(arg: string | undefined): SwarmInputPlan | undefined {
  if (!arg) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(arg);
  } catch {
    return undefined;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const defaultType = nonEmptyString(obj['subagent_type']);
  const defaultModel = nonEmptyString(obj['model']);
  const resume = recordOf(obj['resume_agent_ids']);
  const items: SwarmPlannedItem[] = [];

  for (const [agentId, prompt] of Object.entries(resume)) {
    items.push({
      index: items.length + 1,
      name: shortPromptLabel(typeof prompt === 'string' ? prompt : agentId),
      resume: true,
      agentId: agentId.trim() || undefined,
    });
  }

  const tasks = Array.isArray(obj['tasks']) ? obj['tasks'] : [];
  for (const entry of tasks) {
    const task = typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>) : {};
    const prompt = nonEmptyString(task['prompt']) ?? '';
    const label = nonEmptyString(task['description']) ?? shortPromptLabel(prompt);
    const subagentType = nonEmptyString(task['subagent_type']) ?? defaultType;
    const model = nonEmptyString(task['model']) ?? defaultModel;
    items.push({
      index: items.length + 1,
      name: label,
      ...(subagentType === undefined ? {} : { subagentType }),
      ...(model === undefined ? {} : { model }),
    });
  }

  return {
    ...(nonEmptyString(obj['description']) === undefined ? {} : { description: obj['description'] as string }),
    items,
  };
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function shortPromptLabel(prompt: string): string {
  const line = prompt.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0) ?? prompt;
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

function lastNonEmptyLine(text: string | undefined): string {
  if (!text) return '';
  return text.split('\n').map((l) => l.trimEnd()).filter(Boolean).at(-1) ?? '';
}

export function swarmMemberActivity(member: SwarmMember): string {
  return (
    member.suspendedReason ||
    lastNonEmptyLine(member.text) ||
    lastNonEmptyLine(member.outputLines?.join('\n')) ||
    ''
  );
}

export function swarmMemberDetail(member: SwarmMember): string {
  return (member.text || member.outputLines?.join('\n') || member.stopReason || '').trim();
}

function stripAgentType(name: string, subagentType: string | undefined): string {
  if (subagentType === undefined) return name;
  const suffix = ` (${subagentType})`;
  return name.endsWith(suffix) ? name.slice(0, name.length - suffix.length) : name;
}

function outcomeToPhase(outcome: string): AppSubagentPhase {
  if (outcome === 'completed') return 'completed';
  if (outcome === 'failed') return 'failed';
  if (outcome === 'aborted') return 'cancelled';
  return 'working';
}

function resultRow(sub: SwarmResultSubagent, index: number, fallbackName?: string): SwarmCardRow {
  return {
    id: sub.agentId ?? sub.item ?? `result-${index}`,
    agentId: sub.agentId,
    name: sub.item ?? fallbackName ?? `subagent ${index + 1}`,
    activity: sub.body.split('\n')[0] ?? '',
    detail: sub.body,
    phase: outcomeToPhase(sub.outcome),
    subagentType: sub.subagentType,
    model: sub.model,
  };
}

function memberCoversResult(member: SwarmMember, sub: SwarmResultSubagent): boolean {
  if (sub.agentId && member.agentId === sub.agentId) return true;
  if (sub.item && member.name.includes(sub.item)) return true;
  return false;
}

function sharedTypeOf(members: readonly SwarmMember[]): string | undefined {
  return members.length > 0 &&
    members.every((m) => m.subagentType !== undefined && m.subagentType === members[0]?.subagentType)
    ? members[0]?.subagentType
    : undefined;
}

function rowFromMember(m: SwarmMember, sharedType: string | undefined, planned?: SwarmPlannedItem): SwarmCardRow {
  const rawName = planned !== undefined && planned.name.length > 0 ? planned.name : m.name;
  return {
    id: m.id,
    agentId: m.agentId ?? planned?.agentId,
    taskId: m.id,
    name: stripAgentType(rawName, sharedType),
    activity: swarmMemberActivity(m),
    detail: swarmMemberDetail(m),
    phase: m.phase,
    suspendedReason: m.suspendedReason,
    subagentType: m.subagentType ?? planned?.subagentType,
    model: m.model ?? planned?.model,
    thinkingEffort: m.thinkingEffort,
  };
}

function rowFromPlanned(p: SwarmPlannedItem): SwarmCardRow {
  return {
    id: `planned-${String(p.index)}`,
    agentId: p.agentId,
    name: p.name || `subagent ${p.index}`,
    activity: '',
    detail: '',
    phase: 'queued',
    subagentType: p.subagentType,
    model: p.model,
  };
}

export function buildSwarmCardRows(
  members: SwarmMember[],
  result: SwarmResult | null,
  planned?: readonly SwarmPlannedItem[],
): SwarmCardRow[] {
  const sharedType = sharedTypeOf(members);
  if (planned === undefined || planned.length === 0) {
    const memberRows = members.map((m) => rowFromMember(m, sharedType));
    if (!result) return memberRows;

    const resultOnly = result.subagents
      .filter(
        (sub) =>
          (sub.outcome === 'aborted' || sub.state === 'not_started') &&
          !members.some((m) => memberCoversResult(m, sub)),
      )
      .map((sub, i) => resultRow(sub, i));

    return memberRows.length > 0 ? [...memberRows, ...resultOnly] : result.subagents.map((s, i) => resultRow(s, i));
  }

  const liveByIndex = new Map<number, SwarmMember>();
  for (const member of members) {
    if (!liveByIndex.has(member.swarmIndex)) liveByIndex.set(member.swarmIndex, member);
  }
  const matched = new Set<string>();
  const orderedPlanned = [...planned].toSorted((a, b) => a.index - b.index);
  const pairedByPlan = new Map<number, SwarmMember>();
  for (const p of orderedPlanned) {
    const live = liveByIndex.get(p.index);
    if (live !== undefined && !matched.has(live.id)) {
      pairedByPlan.set(p.index, live);
      matched.add(live.id);
    }
  }
  const unmatchedLive = members.filter((m) => !matched.has(m.id));
  for (const p of orderedPlanned) {
    if (pairedByPlan.has(p.index)) continue;
    const next = unmatchedLive.shift();
    if (next === undefined) break;
    pairedByPlan.set(p.index, next);
    matched.add(next.id);
  }

  const rows = orderedPlanned.map((p) => {
    const live = pairedByPlan.get(p.index);
    if (live !== undefined) {
      matched.add(live.id);
      const row = rowFromMember(live, sharedType, p);
      const sub = result?.subagents[p.index - 1];
      if (sub !== undefined && row.detail.length === 0 && sub.body.length > 0) {
        row.detail = sub.body;
        row.activity = sub.body.split('\n')[0] ?? row.activity;
      }
      return row;
    }
    const sub = result?.subagents[p.index - 1];
    if (sub !== undefined) {
      const row = resultRow(sub, p.index - 1, p.name);
      return {
        ...row,
        name: row.name.length > 0 ? row.name : p.name,
        subagentType: row.subagentType ?? p.subagentType,
        model: row.model ?? p.model,
      };
    }
    return rowFromPlanned(p);
  });

  for (const m of members) {
    if (!matched.has(m.id)) rows.push(rowFromMember(m, sharedType));
  }
  return rows;
}
