import type { ToolCall } from '@moonshot-ai/app-core/client/types';
import { normalizeToolName } from '@moonshot-ai/app-core/lib';
import { argFilePath, parseArgRecord, str } from './tool-calls/toolArgs';

const LINE_TOOLS = new Set([
  'sendmessage',
  'forwardmessage',
  'threadcreate',
  'threadstop',
  'resolvethreadinteraction',
  'rolewrite',
  'roledelete',
  'wrapup',
]);

const PROJECT_OUTPUT = /[\\/]projects[\\/][^\\/]+[\\/]outputs[\\/](.+)$/;

export function projectToolKind(tool: ToolCall): string {
  return normalizeToolName(tool.name);
}

export function projectOutputName(tool: ToolCall): string | undefined {
  if (projectToolKind(tool) !== 'write') return undefined;
  const path = argFilePath(parseArgRecord(tool.arg));
  return path === undefined ? undefined : PROJECT_OUTPUT.exec(path)?.[1];
}

export function isProjectLineTool(tool: ToolCall): boolean {
  if (tool.status === 'error') return false;
  return LINE_TOOLS.has(projectToolKind(tool)) || projectOutputName(tool) !== undefined;
}

export function projectToolResult(tool: ToolCall): Record<string, unknown> {
  const raw = (tool.resultText ?? tool.output?.join('\n') ?? '').trim();
  if (!raw.startsWith('{')) return {};
  for (const text of [raw, raw.slice(0, raw.lastIndexOf('}') + 1), raw.split('\n', 1)[0]!]) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      continue;
    }
  }
  return {};
}

export function toolThread(tool: ToolCall): { id?: string; title?: string } {
  const args = parseArgRecord(tool.arg) ?? {};
  const result = projectToolResult(tool);
  const thread = (typeof result.thread === 'object' && result.thread !== null ? result.thread : result) as Record<string, unknown>;
  return {
    id: str(args.thread_id) ?? str(thread.thread_id) ?? str(thread.id),
    title: str(thread.title) ?? str(args.title),
  };
}

export interface SentMessage {
  id: string;
  to: string[];
  body: string;
  note?: string;
}

function recipients(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string' && item !== '');
  return typeof value === 'string' && value !== '' ? [value] : [];
}

export function sentMessage(tool: ToolCall): SentMessage {
  const args = parseArgRecord(tool.arg) ?? {};
  const result = projectToolResult(tool);
  const to = recipients(args.to);
  return {
    id: str(result.message_id) ?? tool.id,
    to: to.length > 0 ? to : recipients(result.to),
    body: str(args.content) ?? str(args.message) ?? str(args.summary) ?? '',
    note: str(args.note) ?? str(result.note),
  };
}

export function toolMessageId(tool: ToolCall): string | undefined {
  const kind = projectToolKind(tool);
  return kind === 'sendmessage' || kind === 'forwardmessage' ? str(projectToolResult(tool).message_id) : undefined;
}
