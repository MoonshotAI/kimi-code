import type { AvailableCommand } from '@agentclientprotocol/sdk';
import type {
  AgentHandle,
  AgentTaskInfo,
  Klient,
  McpServerEntry,
  SessionHandle,
  UsageStatus,
} from '@moonshot-ai/klient';

export const ACP_BUILTIN_SLASH_COMMANDS = [
  {
    name: 'compact',
    description: 'Compact the conversation context',
    input: { hint: '<optional custom summarization instructions>' },
  },
  {
    name: 'undo',
    description: 'Take back your last message and everything after it (files are not changed)',
    input: { hint: '<optional number of messages>' },
  },
  {
    name: 'status',
    description: 'Show current session status',
  },
  {
    name: 'usage',
    description: 'Show session token usage',
  },
  {
    name: 'mcp',
    description: 'Show MCP server status',
  },
  {
    name: 'tasks',
    description: 'List background tasks',
  },
  {
    name: 'help',
    description: 'Show available ACP commands',
  },
] as const satisfies readonly AvailableCommand[];

export type AcpBuiltinSlashCommandName = (typeof ACP_BUILTIN_SLASH_COMMANDS)[number]['name'];

export const ACP_BUILTIN_SLASH_COMMAND_NAMES = new Set<string>(
  ACP_BUILTIN_SLASH_COMMANDS.map((command) => command.name),
);

export function isAcpBuiltinSlashCommand(name: string): name is AcpBuiltinSlashCommandName {
  return ACP_BUILTIN_SLASH_COMMAND_NAMES.has(name);
}

export interface BuiltinCommandDeps {
  readonly klient: Klient;
  readonly session: SessionHandle;
  readonly agent: AgentHandle;
  readonly sessionId: string;
  readonly modelId: string;
  readonly thinkingEnabled: boolean;
  readonly modeId: string;
  readonly availableCommands: readonly AvailableCommand[];
  readonly args: string;
  readonly takeBack: (count: number) => Promise<TakenBack>;
}

export type TakenBack = { readonly first: string } | { readonly enough: number | undefined };

export async function runBuiltinSlashCommand(
  name: Exclude<AcpBuiltinSlashCommandName, 'compact'>,
  deps: BuiltinCommandDeps,
): Promise<string> {
  switch (name) {
    case 'help':
      return helpText(deps.availableCommands);
    case 'status':
      return statusText(await deps.session.get(), deps);
    case 'usage':
      return usageText(
        await deps.agent.getUsage(),
        await deps.agent.getContext(),
        (await deps.klient.global.kosong.listModels()).find((item) => item.model === deps.modelId)
          ?.max_context_size,
      );
    case 'undo':
      return undoText(deps);
    case 'tasks':
      return tasksText(await deps.agent.getTasks({ activeOnly: true }));
    case 'mcp':
      return mcpText(await deps.agent.getMcpServers());
  }
}

const QUOTE_LENGTH = 60;

function quoted(text: string): string {
  const [...characters] = text.replaceAll(/\s+/g, ' ').trim();
  return characters.length > QUOTE_LENGTH ? `"${characters.slice(0, QUOTE_LENGTH).join('')}…"` : `"${characters.join('')}"`;
}

async function undoText({ args, takeBack }: BuiltinCommandDeps): Promise<string> {
  const count = args === '' ? 1 : /^[1-9]\d{0,5}$/.test(args) ? Number(args) : undefined;
  if (count === undefined) return 'Usage: /undo [number of messages], for example /undo 2.';
  const result = await takeBack(count);
  if (!('first' in result)) {
    const next = result.enough === undefined ? 'No earlier message has reached Kimi.' : `Send /undo ${result.enough} to take back the last message that did.`;
    return `${count === 1 ? 'Your last message was' : `Your last ${count} messages were`} blocked before ${count === 1 ? 'it' : 'they'} reached Kimi, so there was nothing to take back. ${next}`;
  }
  const quote = result.first.trim() === '' ? '' : quoted(result.first);
  const taken = count === 1
    ? `your ${quote === '' ? 'last message' : `message ${quote}`} and everything after it`
    : `your last ${count} messages${quote === '' ? '' : `, starting with ${quote},`} and everything after them`;
  return `Took back ${taken}. Kimi no longer sees that part, even if it is still shown here. Files, goals, scheduled tasks and running commands are unchanged.`;
}

function helpText(commands: readonly AvailableCommand[]): string {
  const lines = commands.map((command) => `/${command.name} — ${command.description}`);
  return ['Available commands:', ...lines].join('\n');
}

function statusText(
  meta: { readonly title?: string; readonly cwd?: string },
  deps: BuiltinCommandDeps,
): string {
  const lines = [
    `Session: ${deps.sessionId}`,
    `Model: ${deps.modelId === '' ? '(unbound)' : deps.modelId} (thinking: ${deps.thinkingEnabled ? 'on' : 'off'})`,
    `Mode: ${deps.modeId}`,
    `Working directory: ${meta.cwd ?? '(unknown)'}`,
  ];
  if (meta.title !== undefined && meta.title !== '') {
    lines.splice(1, 0, `Title: ${meta.title}`);
  }
  return lines.join('\n');
}

function usageText(
  usage: UsageStatus,
  context: { readonly tokenCount: number },
  contextSize: number | undefined,
): string {
  const lines = [
    contextSize !== undefined
      ? `Context: ${context.tokenCount} / ${contextSize} tokens (${Math.round((context.tokenCount / contextSize) * 100)}%)`
      : `Context: ${context.tokenCount} tokens`,
  ];
  const total = usage.total;
  if (total === undefined) {
    lines.push('Session total: no LLM calls yet');
  } else {
    const input =
      total.inputCacheRead === undefined
        ? undefined
        : total.inputOther + total.inputCacheRead + total.inputCacheCreation;
    lines.push(
      input === undefined
        ? `Session total: input unknown, ${total.output} output`
        : `Session total: ${input} input, ${total.output} output`,
    );
  }
  return lines.join('\n');
}

function tasksText(tasks: readonly AgentTaskInfo[]): string {
  if (tasks.length === 0) return 'No background tasks.';
  const lines = tasks.map((task) => `- ${task.taskId}: ${task.description} (${task.status})`);
  return [`Background tasks (${tasks.length}):`, ...lines].join('\n');
}

function mcpText(servers: readonly McpServerEntry[]): string {
  if (servers.length === 0) return 'No MCP servers configured for this session.';
  const lines = servers.map((server) => {
    const line = `- ${server.name} (${server.transport}): ${server.status}, ${server.toolCount} tools`;
    return server.error !== undefined && server.error !== '' ? `${line} — ${server.error}` : line;
  });
  return [`MCP servers (${servers.length}):`, ...lines].join('\n');
}
