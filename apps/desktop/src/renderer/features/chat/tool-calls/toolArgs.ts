
import { buildEditDiffLines, buildWriteContent, diffStats, type SwarmCardRow, type SwarmMember } from '../../../core/client';
import type { DiffViewLine, ToolCall } from '../../../core/client/types';
import { basename, parsePartialArg } from '../../../core/lib';

export function parseArgRecord(arg: string): Record<string, unknown> | null {
  return parsePartialArg(arg);
}

function looksLikeJson(s: string): boolean {
  if (s === 'null' || /^\{\s*("|\}|$)/.test(s) || /^\[\s*("|\{|\]|-?\d|true\b|false\b|null\b|$)/.test(s)) return true;
  if (!/^[[{]/.test(s)) return false;
  try {
    JSON.parse(s);
    return true;
  } catch {
    return false;
  }
}

export function argFallbackText(arg: string): string {
  const s = (arg ?? '').replace(/^·\s*/, '').trim();
  return looksLikeJson(s) ? '' : s;
}

export function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

export function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

export function argFilePath(d: Record<string, unknown> | null): string | undefined {
  if (!d) return undefined;
  return str(d.path) ?? str(d.file_path) ?? str(d.filePath) ?? str(d.filename);
}

export function pathDirname(p: string): string {
  const m = /^(.*)[\\/][^\\/]+[\\/]?$/.exec(p);
  return m?.[1] ?? '';
}

export function urlHost(url: string): string {
  try {
    const u = new URL(url);
    const seg = u.pathname.split('/').filter(Boolean)[0];
    return seg ? `${u.host}/${seg}` : u.host;
  } catch {
    return url.replace(/^https?:\/\//, '');
  }
}

export interface TodoItem {
  title: string;
  status: 'pending' | 'in_progress' | 'done';
}

export function parseTodoItems(arg: string): TodoItem[] {
  const d = parseArgRecord(arg);
  const items = d && Array.isArray(d.todos) ? d.todos : d && Array.isArray(d.items) ? d.items : undefined;
  if (!items) return [];
  const out: TodoItem[] = [];
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as Record<string, unknown>;
    const title = str(rec.title) ?? str(rec.content) ?? str(rec.activeForm) ?? str(rec.text);
    if (!title) continue;
    const s = str(rec.status) ?? 'pending';
    out.push({
      title,
      status: s === 'in_progress' ? 'in_progress' : s === 'done' || s === 'completed' ? 'done' : 'pending',
    });
  }
  return out;
}

export function parseBashToolArgs(arg: string): { command: string; cwd: string } {
  const d = parseArgRecord(arg);
  const cmd = str(d?.command) ?? str(d?.cmd) ?? str(d?.script) ?? str(d?.CommandLine);
  return {
    command: (cmd ?? argFallbackText(arg)).trim(),
    cwd: str(d?.cwd) ?? str(d?.workdir) ?? str(d?.directory) ?? '',
  };
}

export function parseReadLineRange(args: Record<string, unknown> | null): {
  startLine?: number;
  endLine?: number;
  range: string;
} {
  const startLine = args ? (num(args.offset) ?? num(args.line_start) ?? num(args.start_line)) : undefined;
  const len = args ? (num(args.limit) ?? num(args.length)) : undefined;
  const endLine = args
    ? (num(args.line_end) ?? num(args.end_line) ?? (startLine !== undefined && len !== undefined ? startLine + len : undefined))
    : undefined;
  const range = startLine !== undefined && endLine !== undefined
    ? `:${startLine}-${endLine}`
    : startLine !== undefined
      ? `:${startLine}`
      : '';
  return { startLine, endLine, range };
}

export interface GrepMatch {
  path?: string;
  line?: number;
  text: string;
}

export function parseGrepToolArgs(args: Record<string, unknown> | null): { pattern: string; scope: string } {
  return {
    pattern: str(args?.pattern) ?? str(args?.query) ?? str(args?.regex) ?? '',
    scope: str(args?.path) ?? str(args?.glob) ?? str(args?.include) ?? '',
  };
}

const DENY_RULE_NOTICE = /^Files covered by a .+ deny rule are never included in the results\.$/;

export function searchResultLines(output: readonly string[] | undefined): string[] {
  return (output ?? []).filter((line) => line.trim().length > 0 && !DENY_RULE_NOTICE.test(line));
}

export function parseGrepMatches(output: readonly string[] | undefined): GrepMatch[] {
  return searchResultLines(output)
    .map((raw) => {
      const m = /^(.+?):(\d+)[:-](.*)$/.exec(raw);
      if (m) return { path: m[1], line: Number(m[2]), text: (m[3] ?? '').trim() };
      return { text: raw };
    });
}

export function parseGlobToolArgs(args: Record<string, unknown> | null): { pattern: string; dir: string } {
  return {
    pattern: str(args?.pattern) ?? str(args?.glob) ?? str(args?.query) ?? '',
    dir: str(args?.path) ?? str(args?.dir) ?? str(args?.directory) ?? str(args?.cwd) ?? '',
  };
}

export interface AgentToolInput {
  description?: string;
  subagentType?: string;
  runInBackground?: boolean;
}

export function parseAgentToolInput(arg: string): AgentToolInput {
  const obj = parseArgRecord(arg);
  if (!obj) return {};
  return {
    description: str(obj['description']),
    subagentType: str(obj['subagent_type']),
    runInBackground: obj['run_in_background'] === true,
  };
}

export interface SwarmInput {
  description?: string;
  itemCount?: number;
}

export function parseSwarmInput(arg: string): SwarmInput {
  const obj = parseArgRecord(arg);
  if (!obj) return {};
  const items = Array.isArray(obj['items']) ? obj['items'] : undefined;
  return {
    description: str(obj['description']),
    itemCount: items?.length,
  };
}

export type SwarmRowStatus = 'running' | 'queued' | 'suspended' | 'error' | 'cancelled' | 'finished';

export const SWARM_ROW_STATUS_KEYS: Record<SwarmRowStatus, string> = {
  running: 'tools.swarm.phaseWorking',
  queued: 'tools.swarm.phaseQueued',
  suspended: 'tools.swarm.phaseSuspended',
  error: 'tools.swarm.phaseFailed',
  cancelled: 'tools.swarm.phaseCancelled',
  finished: 'tools.swarm.phaseCompleted',
};

export function swarmRowStatus(row: SwarmCardRow): SwarmRowStatus {
  if (row.phase === 'queued' || row.phase === 'suspended') return row.phase;
  if (row.phase === 'failed') return 'error';
  if (row.phase === 'cancelled') return 'cancelled';
  if (row.phase === 'completed') return 'finished';
  return 'running';
}

export function swarmRowPanelTarget(row: SwarmCardRow): string | undefined {
  if (row.agentId !== undefined) return row.agentId;
  const live = row.phase === 'queued' || row.phase === 'working' || row.phase === 'suspended';
  return live ? row.taskId : undefined;
}

export function canExpandSwarmRow(row: SwarmCardRow): boolean {
  if (swarmRowPanelTarget(row) !== undefined) return false;
  if (row.phase !== 'completed' && row.phase !== 'cancelled' && row.phase !== 'failed') return false;
  return row.detail.length > 0;
}

export function swarmHeaderMeta(
  members: readonly SwarmMember[],
  modelDisplay?: (alias: string | undefined) => string | undefined,
  subagentEffort?: (effort: string | undefined) => string | undefined,
): string {
  let modelLabel: string | undefined;
  let mixed = false;
  for (const member of members) {
    const display = modelDisplay?.(member.model);
    const effort = subagentEffort?.(member.thinkingEffort);
    const parts = [display, effort].filter((part) => part !== undefined);
    if (parts.length === 0) continue;
    const current = parts.join(' · ');
    if (modelLabel === undefined) {
      modelLabel = current;
    } else if (modelLabel !== current) {
      mixed = true;
      break;
    }
  }
  const firstType = members[0]?.subagentType;
  const agentType = firstType !== undefined && members.every((member) => member.subagentType === firstType)
    ? firstType
    : undefined;
  return [agentType, mixed ? undefined : modelLabel].filter(Boolean).join(' · ');
}

export interface EditToolView {
  path: string;
  fileName: string;
  pathText: string;
  dirName: string;
  editDiff: DiffViewLine[] | null;
  writeContent: ReturnType<typeof buildWriteContent>;
  stats: { added: number; removed: number };
  hasStats: boolean;
  showDiff: boolean;
  showContent: boolean;
}

export function parseEditToolView(tool: ToolCall): EditToolView {
  const path = argFilePath(parseArgRecord(tool.arg)) ?? '';
  const editDiff = buildEditDiffLines(tool);
  const writeContent = buildWriteContent(tool);
  const ok = tool.status !== 'error';
  const stats = editDiff && ok ? diffStats(editDiff) : { added: 0, removed: 0 };
  return {
    path,
    fileName: path ? basename(path) : '',
    pathText: path || argFallbackText(tool.arg),
    dirName: path ? pathDirname(path) : '',
    editDiff,
    writeContent,
    stats,
    hasStats: stats.added > 0 || stats.removed > 0,
    showDiff: editDiff !== null && ok,
    showContent: writeContent !== null && ok,
  };
}
