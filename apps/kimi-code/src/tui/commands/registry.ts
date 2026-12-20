import { readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, parse, sep } from 'node:path';
import { basename, dirname, join, relative, resolve } from 'pathe';

import type { AutocompleteItem, TuiMode } from '@moonshot-ai/pi-tui';

import { t } from '#/tui/i18n';

import { completeLeadingArg, type ArgCompletionSpec } from './complete-args';
import { isExperimentalFlagEnabled } from './experimental-flags';
import type {
  BuiltinSlashCommandSpec,
  KimiSlashCommand,
  SlashCommandAvailability,
  SlashCommandBase,
} from './types';

const GOAL_ARG_COMPLETIONS: readonly ArgCompletionSpec[] = [
  { value: 'status', description: { en: 'Show the current goal', zh: '查看当前目标' } },
  { value: 'pause', description: { en: 'Pause the active goal', zh: '暂停当前目标' } },
  { value: 'resume', description: { en: 'Resume a paused goal', zh: '继续已暂停的目标' } },
  {
    value: 'cancel',
    description: { en: 'Cancel and remove the current goal', zh: '取消并移除当前目标' },
  },
  {
    value: 'replace',
    description: {
      en: 'Replace the current goal with a new objective',
      zh: '用新目标替换当前目标',
    },
  },
  { value: 'next', description: { en: 'Queue an upcoming goal', zh: '添加后续目标' } },
];

const GOAL_NEXT_ARG_COMPLETIONS: readonly ArgCompletionSpec[] = [
  { value: 'manage', description: { en: 'Manage upcoming goals', zh: '管理后续目标' } },
];

const SWARM_ARG_COMPLETIONS: readonly ArgCompletionSpec[] = [
  { value: 'on', description: { en: 'Turn swarm mode on', zh: '开启 Swarm 模式' } },
  { value: 'off', description: { en: 'Turn swarm mode off', zh: '关闭 Swarm 模式' } },
];

const TOWER_ARG_COMPLETIONS: readonly ArgCompletionSpec[] = [
  { value: 'status', description: { en: 'Report tower status', zh: '查看 Tower 状态' } },
  { value: 'teardown', description: { en: 'Tear down the tower', zh: '清理 Tower' } },
  {
    value: 'handover',
    description: {
      en: 'Hand over a running tower to delegated decisions for a bounded window',
      zh: '将运行中的 Tower 交接给限时自主决策',
    },
  },
  { value: 'on', description: { en: 'Turn tower mode on', zh: '开启 Tower 模式' } },
  { value: 'off', description: { en: 'Turn tower mode off', zh: '关闭 Tower 模式' } },
];

const ADD_DIR_ARG_COMPLETIONS: readonly ArgCompletionSpec[] = [
  {
    value: 'list',
    description: {
      en: 'Show configured additional workspace directories',
      zh: '查看工作区的额外目录',
    },
  },
];

export function goalArgumentCompletions(argumentPrefix: string): AutocompleteItem[] | null {
  const nextMatch = argumentPrefix.match(/^next\s+(\S*)$/i);
  if (nextMatch !== null) {
    return (
      completeLeadingArg(GOAL_NEXT_ARG_COMPLETIONS, nextMatch[1] ?? '')?.map((item) => ({
        ...item,
        value: `next ${item.value}`,
      })) ?? null
    );
  }
  return completeLeadingArg(GOAL_ARG_COMPLETIONS, argumentPrefix);
}

export function swarmArgumentCompletions(argumentPrefix: string): AutocompleteItem[] | null {
  return completeLeadingArg(SWARM_ARG_COMPLETIONS, argumentPrefix);
}

export function towerArgumentCompletions(argumentPrefix: string): AutocompleteItem[] | null {
  return completeLeadingArg(TOWER_ARG_COMPLETIONS, argumentPrefix);
}

export function addDirArgumentCompletions(argumentPrefix: string): AutocompleteItem[] | null {
  const pathPrefix = sep === '\\' ? argumentPrefix.replaceAll('\\', '/') : argumentPrefix;
  if (isPathLikeAddDirArgument(pathPrefix)) {
    return completeAddDirPath(pathPrefix);
  }
  return completeLeadingArg(ADD_DIR_ARG_COMPLETIONS, argumentPrefix);
}

function isPathLikeAddDirArgument(argumentPrefix: string): boolean {
  return argumentPrefix === '.' || argumentPrefix === '..' || argumentPrefix.startsWith('./') || argumentPrefix.startsWith('../') || isAbsolute(argumentPrefix) || argumentPrefix.startsWith('~');
}

function completeAddDirPath(argumentPrefix: string): AutocompleteItem[] | null {
  const normalizedPrefix = argumentPrefix === '~' ? '~/' : argumentPrefix;
  const expandedPrefix = expandHomePrefix(normalizedPrefix);
  const parentInput = getDirectoryCompletionParentInput(normalizedPrefix, expandedPrefix);
  const partialName = normalizedPrefix.endsWith('/') ? '' : basename(expandedPrefix);
  const parentDir = resolveDirectoryCompletionParent(parentInput);
  let entries;
  try {
    entries = readdirSync(parentDir, { withFileTypes: true });
  } catch {
    return null;
  }

  const items: AutocompleteItem[] = [];
  for (const entry of entries) {
    if (entry.name === '.' || entry.name === '..' || entry.name.startsWith('.')) continue;
    if (partialName.length > 0 && !entry.name.toLowerCase().startsWith(partialName.toLowerCase())) continue;
    const absolutePath = join(parentDir, entry.name);
    if (!isDirectoryPath(absolutePath, entry.isDirectory(), entry.isSymbolicLink())) continue;
    const value = formatDirectoryCompletionValue(normalizedPrefix, parentInput, entry.name);
    items.push({
      value,
      label: `${entry.name}/`,
      description: absolutePath,
    });
  }

  return items.length > 0 ? items : null;
}

function expandHomePrefix(argumentPrefix: string): string {
  if (argumentPrefix === '~') return homedir();
  if (argumentPrefix.startsWith('~/')) return join(homedir(), argumentPrefix.slice(2));
  return argumentPrefix;
}

function getDirectoryCompletionParentInput(argumentPrefix: string, expandedPrefix: string): string {
  if (isFilesystemRoot(argumentPrefix)) return argumentPrefix;
  if (argumentPrefix === '~/') return homedir();
  if (argumentPrefix.endsWith('/')) return expandedPrefix.slice(0, -1);
  return dirname(expandedPrefix);
}

function resolveDirectoryCompletionParent(parentInput: string): string {
  if (isFilesystemRoot(parentInput)) return parentInput;
  if (parentInput === '~') return homedir();
  if (parentInput.startsWith('~/')) return join(homedir(), parentInput.slice(2));
  return resolve(parentInput);
}

function isFilesystemRoot(path: string): boolean {
  return path.length > 0 && parse(path).root === path;
}

function isDirectoryPath(path: string, isDirectory: boolean, isSymlink: boolean): boolean {
  if (isDirectory) return true;
  if (!isSymlink) return false;
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function formatDirectoryCompletionValue(argumentPrefix: string, parentInput: string, entryName: string): string {
  if (argumentPrefix.startsWith('~/')) {
    const home = homedir();
    const homeRelative = relative(home, parentInput);
    return `~${homeRelative.length > 0 ? `/${homeRelative}` : ''}/${entryName}/`;
  }
  if (argumentPrefix.startsWith('/')) {
    return `${join(parentInput, entryName)}/`;
  }
  return `${join(parentInput, entryName)}/`;
}

export const BUILTIN_SLASH_COMMANDS = [
  {
    name: 'yolo',
    aliases: ['yes'],
    description: {
      en: 'Ask When Needed mode: routine edits and commands run automatically; risky actions, questions, and plans still ask.',
      zh: '必要时询问模式：常规修改和命令自动执行；高危操作、提问和计划仍会等你处理。',
    },
    priority: 101,
    availability: 'always',
  },
  {
    name: 'auto',
    aliases: [],
    description: {
      en: 'Never Ask mode: everything runs and is decided automatically; only plans in Plan mode wait for your review.',
      zh: '完全自动模式：所有操作和判断自动完成，只有计划模式下的计划会等你审阅。',
    },
    priority: 99,
    availability: 'always',
  },
  {
    name: 'permission',
    aliases: [],
    description: { en: 'Select permission mode', zh: '选择权限模式' },
    priority: 100,
    availability: 'always',
  },
  {
    name: 'settings',
    aliases: ['config'],
    description: { en: 'Open TUI settings', zh: '打开 TUI 设置' },
    priority: 100,
    availability: 'always',
  },
  {
    name: 'plan',
    aliases: [],
    description: { en: 'Toggle plan mode', zh: '切换计划模式' },
    priority: 100,
    availability: (args) => (args.trim().toLowerCase() === 'clear' ? 'idle-only' : 'always'),
  },
  {
    name: 'swarm',
    aliases: [],
    description: {
      en: 'Toggle swarm mode or run one task in swarm mode',
      zh: '切换 Swarm 模式，或用 Swarm 模式执行一个任务',
    },
    priority: 100,
    argumentHint: { en: '[on|off] | <task>', zh: '[on|off] | <任务>' },
    completeArgs: swarmArgumentCompletions,
    availability: 'idle-only',
  },
  {
    name: 'tower',
    aliases: [],
    description: {
      en: 'Report tower status, toggle tower mode, hand over decisions, or turn it on with a base branch',
      zh: '查看 Tower 状态、切换 Tower 模式、交接决策或指定基准分支开启',
    },
    priority: 100,
    argumentHint: {
      en: '[status|teardown|handover|on|off] | <base-branch>',
      zh: '[status|teardown|handover|on|off] | <基准分支>',
    },
    completeArgs: towerArgumentCompletions,
    availability: 'always',
    experimentalFlag: 'tower',
  },
  {
    name: 'model',
    aliases: [],
    description: { en: 'Switch LLM model', zh: '切换模型' },
    priority: 100,
    availability: 'always',
  },
  {
    name: 'secondary-model',
    aliases: ['subagent-model'],
    description: {
      en: 'Configure the secondary model for subagents',
      zh: '设置子智能体使用的模型',
    },
    priority: 90,
    availability: 'always',
  },
  {
    name: 'effort',
    aliases: ['thinking'],
    description: { en: 'Switch thinking effort', zh: '切换思考强度' },
    priority: 95,
    availability: 'always',
  },
  {
    name: 'provider',
    aliases: ['providers'],
    description: {
      en: 'Manage AI providers (add / delete / refresh)',
      zh: '管理 AI 供应商（添加 / 删除 / 刷新）',
    },
    priority: 95,
    availability: 'always',
  },
  {
    name: 'btw',
    aliases: [],
    description: {
      en: 'Ask a forked side agent a question',
      zh: '在侧边聊天中向 fork 出的智能体提问',
    },
    priority: 90,
    availability: 'always',
  },
  {
    name: 'help',
    aliases: ['h', '?'],
    description: { en: 'Show available commands and shortcuts', zh: '查看可用命令和快捷键' },
    priority: 80,
    availability: 'always',
  },
  {
    name: 'find',
    aliases: [],
    description: { en: 'Search the conversation', zh: '搜索对话内容' },
    priority: 80,
    argumentHint: { en: '[query]', zh: '[关键词]' },
    availability: 'always',
    visible: ({ tuiMode }) => tuiMode === 'fullscreen',
  },
  {
    name: 'new',
    aliases: ['clear'],
    description: {
      en: 'Start a fresh session in the current environment',
      zh: '在当前环境中开始新会话',
    },
    priority: 80,
  },
  {
    name: 'sessions',
    aliases: ['resume'],
    description: { en: 'Browse and resume sessions', zh: '浏览并恢复会话' },
    priority: 80,
  },
  {
    name: 'worktree',
    aliases: [],
    description: {
      en: 'Open, create, or delete worktrees of this repository',
      zh: '打开、创建或删除这个仓库的工作树',
    },
    priority: 80,
  },
  {
    name: 'tasks',
    aliases: ['task'],
    description: {
      en: 'Browse background tasks and running foreground agents',
      zh: '浏览后台任务和运行中的前台智能体',
    },
    priority: 80,
    availability: 'always',
  },
  {
    name: 'mcp',
    aliases: [],
    description: { en: 'Show MCP server status', zh: '查看 MCP 服务器状态' },
    priority: 60,
    availability: 'always',
  },
  {
    name: 'plugins',
    aliases: [],
    description: { en: 'Manage plugins', zh: '管理插件' },
    priority: 60,
    availability: 'always',
  },
  {
    name: 'add-dir',
    aliases: [],
    description: {
      en: 'Add or list an additional workspace directory',
      zh: '添加或列出工作区的额外目录',
    },
    priority: 60,
    availability: 'idle-only',
    argumentHint: { en: '[list] | <path>', zh: '[list] | <路径>' },
    completeArgs: addDirArgumentCompletions,
  },
  {
    name: 'lab',
    aliases: ['experiments', 'experimental'],
    description: {
      en: 'Open Lab to manage Beta and Experimental features',
      zh: '打开实验室，管理 Beta 和实验性功能',
    },
    priority: 60,
    availability: 'idle-only',
  },
  {
    name: 'reload',
    aliases: [],
    description: {
      en: 'Reload session and apply config.toml settings plus tui.toml UI preferences',
      zh: '重新加载会话，并应用 config.toml 设置和 tui.toml 界面偏好',
    },
    priority: 60,
    availability: 'idle-only',
  },
  {
    name: 'reload-tui',
    aliases: [],
    description: { en: 'Reload only tui.toml UI preferences', zh: '只重新加载 tui.toml 界面偏好' },
    priority: 60,
    availability: 'always',
  },
  {
    name: 'compact',
    aliases: [],
    description: { en: 'Compact the conversation context', zh: '压缩对话上下文' },
    priority: 80,
    argumentHint: { en: '<instruction>', zh: '<指令>' },
  },
  {
    name: 'goal',
    aliases: [],
    description: { en: 'Start or manage an autonomous goal', zh: '开始或管理目标模式' },
    priority: 80,
    argumentHint: {
      en: '[status|pause|resume|cancel|replace|next] | <objective>',
      zh: '[status|pause|resume|cancel|replace|next] | <目标>',
    },
    completeArgs: goalArgumentCompletions,
    availability: (args) => {
      const trimmed = args.trim();
      if (trimmed === 'next' || trimmed.startsWith('next ')) return 'always';
      return trimmed === '' ||
        trimmed === 'status' ||
        trimmed === 'pause' ||
        trimmed === 'resume' ||
        trimmed === 'cancel'
        ? 'always'
        : 'idle-only';
    },
  },
  {
    name: 'init',
    aliases: [],
    description: {
      en: 'Analyze the codebase and generate AGENTS.md',
      zh: '分析代码库并生成 AGENTS.md',
    },
  },
  {
    name: 'fork',
    aliases: [],
    description: {
      en: 'Fork the current session into a copy without switching to it',
      zh: '把当前会话 fork 成一个副本，不切换过去',
    },
    priority: 80,
  },
  {
    name: 'title',
    aliases: ['rename'],
    description: { en: 'Set or show session title', zh: '设置或查看会话标题' },
    priority: 60,
    argumentHint: { en: '<title>', zh: '<标题>' },
    availability: 'always',
  },
  {
    name: 'usage',
    aliases: [],
    description: {
      en: 'Show session tokens + context window + plan quotas',
      zh: '查看会话 token 用量、上下文窗口和套餐额度',
    },
    priority: 60,
    availability: 'always',
  },
  {
    name: 'status',
    aliases: [],
    description: { en: 'Show current session and runtime status', zh: '查看当前会话和运行状态' },
    priority: 60,
    availability: 'always',
  },
  {
    name: 'workspace',
    aliases: [],
    description: {
      en: 'Switch to a business or personal workspace',
      zh: '切换到企业空间或个人空间',
    },
    priority: 60,
  },
  {
    name: 'feedback',
    aliases: ['bug'],
    description: {
      en: 'Send feedback to make Kimi Code better',
      zh: '发送反馈，帮助改进 Kimi Code',
    },
    priority: 60,
    availability: 'always',
  },
  {
    name: 'undo',
    aliases: [],
    description: { en: 'Withdraw the last prompt from the transcript', zh: '撤销上一条提示词' },
    priority: 80,
    availability: 'idle-only',
  },
  {
    name: 'editor',
    aliases: [],
    description: { en: 'Set the external editor for Ctrl-G', zh: '设置 Ctrl-G 使用的外部编辑器' },
    priority: 60,
    availability: 'always',
  },
  {
    name: 'theme',
    aliases: [],
    description: { en: 'Set the terminal UI theme', zh: '设置终端界面主题' },
    priority: 60,
    availability: 'always',
  },
  {
    name: 'logout',
    aliases: ['disconnect'],
    description: { en: 'Log out of a configured provider', zh: '退出已配置供应商的登录' },
    priority: 40,
  },
  {
    name: 'login',
    aliases: [],
    description: { en: 'Select a platform and authenticate', zh: '选择平台并登录' },
    priority: 40,
  },
  {
    name: 'export-md',
    aliases: ['export'],
    description: {
      en: 'Export current session as a Markdown file',
      zh: '将当前会话导出为 Markdown 文件',
    },
    priority: 40,
  },
  {
    name: 'export-debug-zip',
    aliases: [],
    description: {
      en: 'Export current session as a debug ZIP archive',
      zh: '将当前会话导出为调试用 ZIP 压缩包',
    },
    priority: 40,
  },
  {
    name: 'import-sessions',
    aliases: [],
    description: {
      en: 'Import recent Claude Code and Codex sessions',
      zh: '导入最近的 Claude Code 和 Codex 会话',
    },
    priority: 40,
    availability: 'idle-only',
  },
  {
    name: 'copy',
    aliases: [],
    description: {
      en: 'Copy the last assistant message to the clipboard',
      zh: '将最后一条 AI 回复复制到剪贴板',
    },
    priority: 40,
  },
  {
    name: 'web',
    aliases: [],
    description: {
      en: 'Open the current session in the Web UI by starting a new server',
      zh: '启动新的服务器，在 Web UI 中打开当前会话',
    },
    priority: 40,
    availability: 'always',
  },
  {
    name: 'desktop',
    aliases: ['install-desktop'],
    description: {
      en: 'Open the Kimi Code desktop app page in your browser',
      zh: '在浏览器中打开 Kimi Code 桌面端页面',
    },
    priority: 40,
    availability: 'always',
  },
  {
    name: 'remote-control',
    aliases: ['rc'],
    description: {
      en: 'Open the current session through Kimi Remote Control',
      zh: '通过 Kimi 远程控制打开当前会话',
    },
    priority: 40,
    availability: 'always',
  },
  {
    name: 'exit',
    aliases: ['quit', 'q'],
    description: { en: 'Exit the application', zh: '退出应用' },
    priority: 20,
  },
  {
    name: 'version',
    aliases: [],
    description: { en: 'Show version information', zh: '查看版本信息' },
    priority: 20,
    availability: 'always',
  },
] as const satisfies readonly BuiltinSlashCommandSpec[];

export type BuiltinSlashCommand = (typeof BUILTIN_SLASH_COMMANDS)[number];
export type BuiltinSlashCommandName = BuiltinSlashCommand['name'];

export function isSlashCommandVisible(
  command: SlashCommandBase,
  tuiMode: TuiMode,
): boolean {
  return (
    isExperimentalFlagEnabled(command.experimentalFlag) &&
    (command.visible?.({ tuiMode }) ?? true)
  );
}

export function findBuiltInSlashCommand(commandName: string): BuiltinSlashCommand | undefined {
  const commands =
    BUILTIN_SLASH_COMMANDS as readonly BuiltinSlashCommandSpec<BuiltinSlashCommandName>[];
  return commands.find(
    (command) => command.name === commandName || command.aliases.includes(commandName),
  ) as BuiltinSlashCommand | undefined;
}

export function findVisibleBuiltInSlashCommand(
  commandName: string,
  tuiMode: TuiMode,
): BuiltinSlashCommand | undefined {
  const command = findBuiltInSlashCommand(commandName);
  return command !== undefined && isSlashCommandVisible(command, tuiMode) ? command : undefined;
}

export function getVisibleBuiltInSlashCommands(tuiMode: TuiMode): KimiSlashCommand[] {
  const commands: readonly BuiltinSlashCommandSpec[] = BUILTIN_SLASH_COMMANDS;
  return sortSlashCommands(
    commands
      .filter((command) => isSlashCommandVisible(command, tuiMode))
      .map((command) => ({
        ...command,
        description: t(command.description),
        argumentHint: command.argumentHint === undefined ? undefined : t(command.argumentHint),
      })),
  );
}

export function resolveSlashCommandAvailability(
  command: SlashCommandBase,
  args: string,
): SlashCommandAvailability {
  const availability = command.availability ?? 'idle-only';
  return typeof availability === 'function' ? availability(args) : availability;
}

export function sortSlashCommands(commands: readonly KimiSlashCommand[]): KimiSlashCommand[] {
  return [...commands].toSorted(
    (a, b) => (b.priority ?? 0) - (a.priority ?? 0) || a.name.localeCompare(b.name),
  );
}
