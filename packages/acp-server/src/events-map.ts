import { isAbsolute, resolve, win32 } from 'node:path';

import {
  type AvailableCommand,
  type PlanEntry,
  type PlanEntryStatus,
  RequestError,
  type SessionConfigOption,
  type SessionNotification,
  type ToolCallContent,
  type ToolCallLocation,
  type ToolKind,
} from '@agentclientprotocol/sdk';
import { isWindowsAbsolutePath } from '@moonshot-ai/agent-core-v2/_base/utils/paths';
import { isDaemonFileUrl } from '@moonshot-ai/agent-core-v2/agent/media/mediaRef';
import type { AgentEvent, ToolResultEvent } from '@moonshot-ai/agent-core-v2/events';
import type {
  AssistantDeltaEvent,
  ThinkingDeltaEvent,
} from '@moonshot-ai/agent-core-v2/agent/loop/turnEvents';
import type {
  ToolCallDeltaEvent,
  ToolCallStartedEvent,
  ToolUpdatedEvent,
} from '@moonshot-ai/agent-core-v2/agent/toolExecutor/toolExecutorEvents';
import type { ToolInputDisplay } from '@moonshot-ai/agent-core-v2/tool/toolInputDisplay';
import type { TurnOutcome } from '@moonshot-ai/core/loop/index';

import { type AcpImage, displayBlockToAcpContent, toolResultToAcpContent } from './convert';
import type { AcpStopReason } from './types';

export function assistantDeltaToSessionUpdate(
  sessionId: string,
  event: AssistantDeltaEvent,
  messageId?: string,
): SessionNotification {
  return {
    sessionId,
    update: {
      sessionUpdate: 'agent_message_chunk',
      ...(messageId !== undefined ? { messageId } : {}),
      content: { type: 'text', text: event.delta },
    },
  };
}

const PROVIDER_FILTERED_CODE = 'provider.filtered';
const INTERNAL_ERROR = -32603;

export interface TurnEndError {
  readonly code: string;
  readonly message?: string;
}

export type TurnEndAnswer =
  | { readonly stopReason: AcpStopReason }
  | { readonly error: RequestError };

export function answerForTurnEnd(
  reason: Extract<AgentEvent, { type: 'turn.ended' }>['reason'],
  error?: TurnEndError,
  truncated = false,
): TurnEndAnswer {
  switch (reason) {
    case 'completed':
      return { stopReason: truncated ? 'max_tokens' : 'end_turn' };
    case 'cancelled':
      return { stopReason: 'cancelled' };
    case 'blocked':
      return { stopReason: 'refusal' };
    case 'failed':
      if (error?.code === PROVIDER_FILTERED_CODE) return { stopReason: 'refusal' };
      if (isAuthError(error)) return { error: RequestError.authRequired(undefined, error?.message) };
      return {
        error: new RequestError(
          INTERNAL_ERROR,
          error?.message ?? 'The turn failed.',
          error === undefined ? undefined : { code: error.code },
        ),
      };
  }
}

export function answerForCoreTurnOutcome(outcome: TurnOutcome, error?: TurnEndError): TurnEndAnswer {
  switch (outcome.type) {
    case 'done':
      return { stopReason: 'end_turn' };
    case 'aborted':
      return { stopReason: 'cancelled' };
    case 'blocked':
      return { stopReason: 'refusal' };
    case 'failed':
      return answerForTurnEnd('failed', error);
  }
}

const AUTH_ERROR_CODES: ReadonlySet<string> = new Set([
  'provider.auth_error',
  'auth.login_required',
  'auth.token_missing',
  'auth.token_unauthorized',
  'auth.provisioning_required',
  'auth.model_not_resolved',
]);

export function isAuthError(error?: { readonly code: string }): boolean {
  return error !== undefined && AUTH_ERROR_CODES.has(error.code);
}

export interface RetryProgress {
  readonly failedAttempt: number;
  readonly nextAttempt: number;
  readonly maxAttempts: number;
  readonly delayMs: number;
  readonly errorName: string;
  readonly errorMessage: string;
  readonly statusCode?: number;
}

const RETRY_MESSAGE_MAX_CHARS = 240;

export function retryingToSessionUpdate(
  sessionId: string,
  event: RetryProgress,
  useNotice: boolean,
): SessionNotification {
  const title = `Model request failed; retrying (attempt ${event.nextAttempt})`;
  const delay =
    event.delayMs <= 0 ? 'immediately' : `in ${Math.ceil(event.delayMs / 1000)}s`;
  const message = event.errorMessage.replaceAll(/\s+/g, ' ').trim();
  const detail = [
    delay,
    event.errorName,
    event.statusCode === undefined ? undefined : String(event.statusCode),
    message,
  ]
    .filter((part): part is string => part !== undefined && part.length > 0)
    .join(' · ');
  const description =
    detail.length > RETRY_MESSAGE_MAX_CHARS
      ? `${detail.slice(0, RETRY_MESSAGE_MAX_CHARS - 1)}…`
      : detail;
  if (useNotice) {
    return {
      sessionId,
      update: { sessionUpdate: 'notice', severity: 'warning', title, description },
    };
  }
  return {
    sessionId,
    update: {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: `\n\n${title} · ${description}\n\n` },
    },
  };
}

export function acpToolCallId(turnId: number, toolCallId: string): string {
  return `${turnId}:${toolCallId}`;
}

export function inferToolKind(name: string): ToolKind {
  switch (name) {
    case 'Read':
      return 'read';
    case 'Glob':
    case 'Grep':
      return 'search';
    case 'Write':
    case 'Edit':
      return 'edit';
    case 'Bash':
    case 'Terminal':
      return 'execute';
    case 'FetchURL':
    case 'WebFetch':
    case 'WebSearch':
      return 'fetch';
    case 'Think':
      return 'think';
    case 'EnterPlanMode':
    case 'ExitPlanMode':
      return 'switch_mode';
    default:
      return 'other';
  }
}

export function stringifyArgs(args: unknown, indent?: number): string {
  try {
    return JSON.stringify(args, undefined, indent) ?? String(args);
  } catch {
    return String(args);
  }
}

const FILE_TOOL_NAMES: ReadonlySet<string> = new Set(['Read', 'Write', 'Edit', 'Glob', 'Grep']);

function argsPath(name: string, args: unknown): string | undefined {
  if (!FILE_TOOL_NAMES.has(name) || typeof args !== 'object' || args === null) return undefined;
  const record = args as Record<string, unknown>;
  for (const key of ['file_path', 'path']) {
    const value = record[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return undefined;
}

function firstLineRead(name: string, args: unknown): number | undefined {
  if (name !== 'Read' || typeof args !== 'object' || args === null) return undefined;
  const offset = (args as Record<string, unknown>)['line_offset'];
  return typeof offset === 'number' && Number.isInteger(offset) && offset > 0 ? offset : undefined;
}

export function toolCallLocations(
  name: string,
  args: unknown,
  display: ToolInputDisplay | undefined,
  cwd?: string,
): ToolCallLocation[] | undefined {
  const displayPath =
    display !== undefined && (display.kind === 'diff' || display.kind === 'file_io')
      ? display.path
      : undefined;
  const requested = argsPath(name, args);
  const argsLocation =
    requested === undefined ||
    cwd === undefined ||
    isAbsolute(requested) ||
    requested.startsWith('~') ||
    isDaemonFileUrl(requested)
      ? requested
      : resolve(cwd, requested);
  const path = [displayPath, argsLocation].find(
    (candidate): candidate is string => candidate !== undefined && isAbsolute(candidate),
  );
  if (path === undefined) return undefined;
  const line = firstLineRead(name, args);
  return [line === undefined ? { path } : { path, line }];
}

function searchedDirectory(cwd: string | undefined): string {
  if (cwd === undefined) return '.';
  return isWindowsAbsolutePath(cwd) ? win32.resolve(cwd) : cwd;
}

export function replayedToolTitle(name: string, args: unknown, cwd?: string): string | undefined {
  if (typeof args !== 'object' || args === null) return undefined;
  const text = (key: string): string | undefined => {
    const value = (args as Record<string, unknown>)[key];
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  };
  const titled = (prefix: string, value: string | undefined, max = Infinity): string | undefined =>
    value === undefined ? undefined : `${prefix}${value.length > max ? `${value.slice(0, max)}…` : value}`;
  const background = (args as Record<string, unknown>)['run_in_background'] === true;
  switch (name) {
    case 'Bash':
      return titled(background ? 'Starting background: ' : 'Running: ', text('command'), 50);
    case 'Read':
      return titled('Reading ', text('path'));
    case 'ReadMediaFile':
      return titled('Reading media: ', text('path'));
    case 'Write':
      return titled('Writing ', text('path'));
    case 'Edit':
      return titled('Editing ', text('path'));
    case 'Glob':
      return titled('Searching ', text('pattern'));
    case 'Grep':
      return titled('Searching for ', text('pattern') && `'${text('pattern')}' in ${text('path') ?? searchedDirectory(cwd)}`);
    case 'Agent':
      return titled(`Launching ${background ? 'background ' : ''}${text('resume') === undefined ? (text('subagent_type') ?? 'subagent') : 'subagent'} agent: `, text('description'));
    case 'AgentSwarm':
      return titled('Launching agent swarm: ', text('description'));
    case 'FetchURL':
      return titled('Fetching: ', text('url'), 50);
    case 'WebSearch':
      return titled('Searching: ', text('query'), 40);
    case 'Skill':
      return titled('Invoke skill ', text('skill'));
    case 'TodoList': {
      const { todos } = args as Record<string, unknown>;
      if (!Array.isArray(todos)) return 'Reading todo list';
      return todos.length === 0 ? 'Clearing todo list' : 'Updating todo list';
    }
    case 'ExitPlanMode':
      return 'Presenting plan and exiting plan mode';
    case 'AskUserQuestion':
      return (args as Record<string, unknown>)['background'] === true ? undefined : 'Asking user questions';
    case 'TaskList':
      return 'Listing background tasks';
    case 'TaskStop':
      return titled('Stopping task ', text('task_id'));
    case 'CreateGoal':
      return 'Creating a goal';
    case 'GetGoal':
      return 'Reading the current goal';
    case 'UpdateGoal':
      return titled('Setting goal status: ', text('status'));
    case 'CronList':
      return 'Listing scheduled cron jobs';
    case 'CronDelete':
      return titled('Deleting cron ', text('id'));
    default:
      return undefined;
  }
}

export function toolCallStartToSessionUpdate(
  sessionId: string,
  event: ToolCallStartedEvent,
): SessionNotification {
  const title = event.description ?? event.name;
  const content: ToolCallContent[] = [
    {
      type: 'content',
      content: { type: 'text', text: stringifyArgs(event.args) },
    },
  ];
  if (event.display) {
    const diff = displayBlockToAcpContent(event.display);
    if (diff !== null) {
      content.unshift(diff);
    }
  }
  return {
    sessionId,
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: acpToolCallId(event.turnId, event.toolCallId),
      title,
      kind: inferToolKind(event.name),
      status: 'in_progress',
      rawInput: event.args,
      locations: toolCallLocations(event.name, event.args, event.display),
      content,
    },
  };
}

export function toolCallDeltaToSessionUpdate(
  sessionId: string,
  event: ToolCallDeltaEvent,
  accumulator: { args: string },
): SessionNotification {
  accumulator.args += event.argumentsPart ?? '';
  return {
    sessionId,
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: acpToolCallId(event.turnId, event.toolCallId),
      status: 'in_progress',
      content: [
        {
          type: 'content',
          content: { type: 'text', text: accumulator.args },
        },
      ],
    },
  };
}

export function toolCallLazyCreateToSessionUpdate(
  sessionId: string,
  event: ToolCallDeltaEvent,
): SessionNotification {
  const name = event.name ?? 'tool';
  return {
    sessionId,
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: acpToolCallId(event.turnId, event.toolCallId),
      title: name,
      kind: event.name ? inferToolKind(event.name) : 'other',
      status: 'pending',
      content: [
        {
          type: 'content',
          content: { type: 'text', text: event.argumentsPart ?? '' },
        },
      ],
    },
  };
}

export function toolCallStartedUpgradeToSessionUpdate(
  sessionId: string,
  event: ToolCallStartedEvent,
): SessionNotification {
  const title = event.description ?? event.name;
  const content: ToolCallContent[] = [
    {
      type: 'content',
      content: { type: 'text', text: stringifyArgs(event.args) },
    },
  ];
  if (event.display) {
    const diff = displayBlockToAcpContent(event.display);
    if (diff !== null) {
      content.unshift(diff);
    }
  }
  return {
    sessionId,
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: acpToolCallId(event.turnId, event.toolCallId),
      title,
      kind: inferToolKind(event.name),
      status: 'in_progress',
      rawInput: event.args,
      locations: toolCallLocations(event.name, event.args, event.display),
      content,
    },
  };
}

export function toolUpdatedToSessionUpdate(
  sessionId: string,
  event: ToolUpdatedEvent,
): SessionNotification | null {
  const status = event.fields['status'];
  if (typeof status === 'string' && status.length > 0) {
    return {
      sessionId,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: acpToolCallId(event.turnId, event.toolCallId),
        title: status,
      },
    };
  }
  return null;
}

export function liveToolOutputToSessionUpdate(
  sessionId: string,
  toolCallId: string,
  text: string,
): SessionNotification {
  return {
    sessionId,
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId,
      content: [{ type: 'content', content: { type: 'text', text } }],
    },
  };
}

export function thinkingDeltaToSessionUpdate(
  sessionId: string,
  event: ThinkingDeltaEvent,
  messageId?: string,
): SessionNotification {
  return {
    sessionId,
    update: {
      sessionUpdate: 'agent_thought_chunk',
      ...(messageId !== undefined ? { messageId } : {}),
      content: { type: 'text', text: event.delta },
    },
  };
}

export function toolResultToSessionUpdate(
  sessionId: string,
  event: ToolResultEvent,
  locations?: ToolCallLocation[],
  diff?: ToolCallContent,
  images?: ReadonlyMap<string, AcpImage>,
): SessionNotification {
  const content = toolResultToAcpContent(event, images);
  return {
    sessionId,
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: acpToolCallId(event.turnId, event.toolCallId),
      status: event.isError ? 'failed' : 'completed',
      content: diff === undefined || event.isError === true ? content : [diff, ...content],
      rawOutput: event.output,
      locations,
    },
  };
}

export function toolCallAbandonedToSessionUpdate(sessionId: string, toolCallId: string): SessionNotification {
  return { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' } };
}

export function todoListToSessionUpdate(
  sessionId: string,
  items: ReadonlyArray<{ title: string; status: string }>,
): SessionNotification {
  const entries: PlanEntry[] = items.map((item) => ({
    content: item.title,
    priority: 'medium',
    status: mapTodoStatus(item.status),
  }));
  return {
    sessionId,
    update: {
      sessionUpdate: 'plan',
      entries,
    },
  };
}

function mapTodoStatus(status: string): PlanEntryStatus {
  switch (status) {
    case 'pending':
      return 'pending';
    case 'in_progress':
      return 'in_progress';
    case 'done':
    case 'completed':
      return 'completed';
    default:
      return 'pending';
  }
}

export function planFromDisplayBlock(
  sessionId: string,
  display: ToolInputDisplay,
): SessionNotification | null {
  if (display.kind !== 'todo_list') return null;
  return todoListToSessionUpdate(sessionId, display.items);
}

export function availableCommandsUpdateNotification(
  sessionId: string,
  commands: ReadonlyArray<AvailableCommand> = [],
): SessionNotification {
  return {
    sessionId,
    update: {
      sessionUpdate: 'available_commands_update',
      availableCommands: commands.slice(),
    },
  };
}

export function currentModeUpdateNotification(
  sessionId: string,
  currentModeId: string,
): SessionNotification {
  return {
    sessionId,
    update: {
      sessionUpdate: 'current_mode_update',
      currentModeId,
    },
  };
}

export function configOptionUpdateNotification(
  sessionId: string,
  configOptions: readonly SessionConfigOption[],
): SessionNotification {
  return {
    sessionId,
    update: {
      sessionUpdate: 'config_option_update',
      configOptions: [...configOptions],
    },
  };
}

export function usageUpdateNotification(
  sessionId: string,
  used: number,
  size: number,
): SessionNotification {
  return {
    sessionId,
    update: {
      sessionUpdate: 'usage_update',
      used,
      size,
    },
  };
}

export function sessionInfoUpdateNotification(
  sessionId: string,
  title: string | null,
): SessionNotification {
  return {
    sessionId,
    update: {
      sessionUpdate: 'session_info_update',
      title,
    },
  };
}
