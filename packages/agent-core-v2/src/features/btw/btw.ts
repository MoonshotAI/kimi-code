import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

export const BTW_READONLY_TOOLS = new Set(['Read', 'Grep', 'Glob']);

export const BTW_AGENT_LABEL = 'btw';

function formatToolList(tools: readonly string[]): string {
  if (tools.length <= 1) return tools[0] ?? '';
  if (tools.length === 2) return `${tools[0]} and ${tools[1]}`;
  return `${tools.slice(0, -1).join(', ')}, and ${tools[tools.length - 1]}`;
}

export function formatToolCallDisabledMessage(tools: readonly string[]): string {
  if (tools.length === 0) {
    return 'No tools are available for side questions. All tool calls are disabled.';
  }
  const noun = tools.length === 1 ? 'tool' : 'tools';
  const verb = tools.length === 1 ? 'is' : 'are';
  return `Only the read-only ${noun} ${formatToolList(tools)} ${verb} available for side questions. Other tool calls are disabled.`;
}

export function formatSideQuestionReminder(tools: readonly string[]): string {
  const toolBullet =
    tools.length === 0
      ? `- All tools are disabled for side-channel questions and will be rejected, even
  though their definitions are visible in this request (they exist only for
  technical reasons — prompt cache).`
      : `- You may use the read-only ${tools.length === 1 ? 'tool' : 'tools'} ${formatToolList(tools)} to inspect files when
  the answer depends on current file contents. All other tools are disabled
  and will be rejected, even though their definitions are visible in this
  request (they exist only for technical reasons — prompt cache).`;
  const reachLine =
    tools.length === 0
      ? `- Answer only from what you already know from the conversation and this
  side-channel conversation.`
      : `- Prefer answering from what you already know from the conversation and this
  side-channel conversation; reach for the read-only ${tools.length === 1 ? 'tool' : 'tools'} only when needed.`;
  return `
This is a side-channel conversation with the user. You should answer user questions directly.

IMPORTANT:
- You are a separate, lightweight instance.
- The main agent continues independently; do not reference being interrupted.
${toolBullet}
${reachLine}
- Follow-up turns may happen in this side-channel conversation.
- If you do not know the answer, say so directly.
`.trim();
}

export const TOOL_CALL_DISABLED_MESSAGE = formatToolCallDisabledMessage([...BTW_READONLY_TOOLS]);

export const SIDE_QUESTION_SYSTEM_REMINDER = formatSideQuestionReminder([...BTW_READONLY_TOOLS]);

export interface ISessionBtwService {
  readonly _serviceBrand: undefined;

  start(): Promise<string>;
  close(agentId: string): Promise<void>;
}

export const ISessionBtwService: ServiceIdentifier<ISessionBtwService> =
  createDecorator<ISessionBtwService>('sessionBtwService');
