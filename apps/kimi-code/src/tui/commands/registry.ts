import { readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';

import type { AutocompleteItem, TuiMode } from '@moonshot-ai/pi-tui';
import { basename, dirname, join, relative, resolve } from 'pathe';

import { t } from '#/i18n';

import { completeLeadingArg, type ArgCompletionSpec } from './complete-args';
import { isExperimentalFlagEnabled } from './experimental-flags';
import type { KimiSlashCommand, SlashCommandAvailability } from './types';

/**
 * Subcommands offered when autocompleting `/goal <…>`.
 *
 * These are lazy getters, not module-level constants: the i18n singleton picks
 * an env-detected locale at import time and the real one from `tui.toml` lands
 * later via `setLocale()`, so a translation evaluated at module load would stay
 * English forever. `test/i18n/module-level-guard.test.ts` enforces this.
 */
function goalArgCompletions(): readonly ArgCompletionSpec[] {
  return [
    { value: 'status', description: t('tui.messages.registryGoalShow') },
    { value: 'pause', description: t('tui.messages.registryGoalPause') },
    { value: 'resume', description: t('tui.messages.registryGoalResume') },
    { value: 'cancel', description: t('tui.messages.registryGoalCancel') },
    { value: 'replace', description: t('tui.messages.registryGoalReplace') },
    { value: 'next', description: t('tui.messages.registryGoalNext') },
  ];
}

function goalNextArgCompletions(): readonly ArgCompletionSpec[] {
  return [{ value: 'manage', description: t('tui.messages.registryGoalManage') }];
}

function swarmArgCompletions(): readonly ArgCompletionSpec[] {
  return [
    { value: 'on', description: t('tui.messages.registrySwarmOn') },
    { value: 'off', description: t('tui.messages.registrySwarmOff') },
  ];
}

function helloWorldArgCompletions(): readonly ArgCompletionSpec[] {
  return [
    { value: 'on', description: t('tui.messages.registryHelloWorldOn') },
    { value: 'off', description: t('tui.messages.registryHelloWorldOff') },
    { value: 'status', description: t('tui.messages.registryHelloWorldStatus') },
    { value: 'next', description: t('tui.messages.registryHelloWorldNext') },
    { value: 'phase', description: t('tui.messages.registryHelloWorldPhase') },
    { value: 'skip', description: t('tui.messages.registryHelloWorldSkip') },
  ];
}

function towerArgCompletions(): readonly ArgCompletionSpec[] {
  return [
    { value: 'status', description: t('tui.messages.registryTowerStatus') },
    { value: 'teardown', description: t('tui.messages.registryTowerTeardown') },
    { value: 'on', description: t('tui.messages.registryTowerOn') },
    { value: 'off', description: t('tui.messages.registryTowerOff') },
  ];
}

function addDirArgCompletions(): readonly ArgCompletionSpec[] {
  return [{ value: 'list', description: t('tui.messages.registryAddDirShow') }];
}

function advisorArgCompletions(): readonly ArgCompletionSpec[] {
  return [
    { value: 'on', description: t('tui.messages.registryAdvisorOn') },
    { value: 'off', description: t('tui.messages.registryAdvisorOff') },
    { value: 'status', description: t('tui.messages.registryAdvisorStatus') },
  ];
}

/** Argument autocompletion for the `/goal` command (subcommands). */
export function goalArgumentCompletions(argumentPrefix: string): AutocompleteItem[] | null {
  const nextMatch = argumentPrefix.match(/^next\s+(\S*)$/i);
  if (nextMatch !== null) {
    return (
      completeLeadingArg(goalNextArgCompletions(), nextMatch[1] ?? '')?.map((item) => ({
        ...item,
        value: `next ${item.value}`,
      })) ?? null
    );
  }
  return completeLeadingArg(goalArgCompletions(), argumentPrefix);
}

/** Argument autocompletion for the `/swarm` command (subcommands). */
export function swarmArgumentCompletions(argumentPrefix: string): AutocompleteItem[] | null {
  return completeLeadingArg(swarmArgCompletions(), argumentPrefix);
}

/** Argument autocompletion for the `/hello-world` command (subcommands). */
export function helloWorldArgumentCompletions(argumentPrefix: string): AutocompleteItem[] | null {
  return completeLeadingArg(helloWorldArgCompletions(), argumentPrefix);
}

/** Argument autocompletion for the `/tower` command (subcommands). */
export function towerArgumentCompletions(argumentPrefix: string): AutocompleteItem[] | null {
  return completeLeadingArg(towerArgCompletions(), argumentPrefix);
}

/** Argument autocompletion for the `/advisor` command (subcommands). */
export function advisorArgumentCompletions(argumentPrefix: string): AutocompleteItem[] | null {
  return completeLeadingArg(advisorArgCompletions(), argumentPrefix);
}

/** Argument autocompletion for the `/add-dir` command. */
export function addDirArgumentCompletions(argumentPrefix: string): AutocompleteItem[] | null {
  if (isPathLikeAddDirArgument(argumentPrefix)) {
    return completeAddDirPath(argumentPrefix);
  }
  return completeLeadingArg(addDirArgCompletions(), argumentPrefix);
}

function isPathLikeAddDirArgument(argumentPrefix: string): boolean {
  return (
    argumentPrefix === '.' ||
    argumentPrefix === '..' ||
    argumentPrefix.startsWith('./') ||
    argumentPrefix.startsWith('../') ||
    argumentPrefix.startsWith('/') ||
    argumentPrefix.startsWith('~') ||
    // Windows drive-letter paths: `C:/dir`, `C:\dir`.
    /^[a-zA-Z]:[/\\]/.test(argumentPrefix)
  );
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
    if (partialName.length > 0 && !entry.name.toLowerCase().startsWith(partialName.toLowerCase()))
      continue;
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
  if (argumentPrefix === '/') return '/';
  if (argumentPrefix === '~/') return homedir();
  if (argumentPrefix.endsWith('/')) return expandedPrefix.slice(0, -1);
  return dirname(expandedPrefix);
}

function resolveDirectoryCompletionParent(parentInput: string): string {
  if (parentInput === '~') return homedir();
  if (parentInput.startsWith('~/')) return join(homedir(), parentInput.slice(2));
  return resolve(parentInput);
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

function formatDirectoryCompletionValue(
  argumentPrefix: string,
  parentInput: string,
  entryName: string,
): string {
  if (argumentPrefix.startsWith('~/')) {
    const home = homedir();
    const homeRelative = relative(home, parentInput);
    return `~${homeRelative.length > 0 ? `/${homeRelative}` : ''}/${entryName}/`;
  }
  return `${join(parentInput, entryName).replaceAll('\\', '/')}/`;
}

export const BUILTIN_SLASH_COMMANDS = [
  {
    name: 'yolo',
    aliases: ['yes'],
    get description() {
      return t('tui.slashCommands.yolo');
    },
    priority: 101,
    availability: 'always',
  },
  {
    name: 'auto',
    aliases: [],
    get description() {
      return t('tui.slashCommands.auto');
    },
    priority: 99,
    availability: 'always',
  },
  {
    name: 'permission',
    aliases: [],
    get description() {
      return t('tui.slashCommands.permission');
    },
    priority: 100,
    availability: 'always',
  },
  {
    name: 'settings',
    aliases: ['config'],
    get description() {
      return t('tui.slashCommands.settings');
    },
    priority: 100,
    availability: 'always',
  },
  {
    name: 'plan',
    aliases: [],
    get description() {
      return t('tui.slashCommands.plan');
    },
    priority: 100,
    availability: (args) => (args.trim().toLowerCase() === 'clear' ? 'idle-only' : 'always'),
  },
  {
    name: 'spec',
    aliases: [],
    get description() {
      return t('tui.slashCommands.spec');
    },
    priority: 100,
    availability: 'idle-only',
  },
  {
    name: 'swarm',
    aliases: [],
    get description() {
      return t('tui.slashCommands.swarm');
    },
    priority: 100,
    argumentHint: '[on|off] | <task>',
    completeArgs: swarmArgumentCompletions,
    availability: 'idle-only',
  },
  {
    name: 'hello-world',
    aliases: [],
    get description() {
      return t('tui.slashCommands.helloWorld');
    },
    priority: 100,
    argumentHint: '[on|off] | <task> | status | next | phase <stage> | skip <item>',
    completeArgs: helloWorldArgumentCompletions,
    availability: 'idle-only',
  },
  {
    name: 'workflow',
    aliases: [],
    get description() {
      return t('tui.slashCommands.workflow');
    },
    priority: 80,
    argumentHint: '<name> [args...] | list | status <runId> | cancel <runId>',
    availability: 'always',
  },
  {
    name: 'tower',
    aliases: [],
    get description() {
      return t('tui.slashCommands.tower');
    },
    priority: 100,
    argumentHint: '[status|teardown|on|off] | <base-branch>',
    completeArgs: towerArgumentCompletions,
    // Every form stays available while busy: base selections apply to the next
    // TowerInit of the running coordinator turn, so /tower commands never wait
    // for the previous one to finish.
    availability: 'always',
    experimentalFlag: 'tower',
  },
  {
    name: 'model',
    aliases: [],
    get description() {
      return t('tui.slashCommands.model');
    },
    priority: 100,
    availability: 'always',
  },
  {
    name: 'secondary-model',
    aliases: ['subagent-model'],
    get description() {
      return t('tui.slashCommands.secondaryModel');
    },
    priority: 90,
    availability: 'always',
  },
  {
    name: 'advisor',
    aliases: [],
    get description() {
      return t('tui.slashCommands.advisor');
    },
    priority: 90,
    completeArgs: advisorArgumentCompletions,
    availability: 'always',
  },
  {
    name: 'effort',
    aliases: ['thinking'],
    get description() {
      return t('tui.slashCommands.effort');
    },
    priority: 95,
    availability: 'always',
  },
  {
    name: 'provider',
    aliases: ['providers'],
    get description() {
      return t('tui.slashCommands.provider');
    },
    priority: 95,
    availability: 'always',
  },
  {
    name: 'btw',
    aliases: [],
    get description() {
      return t('tui.slashCommands.btw');
    },
    priority: 90,
    availability: 'always',
  },
  {
    name: 'help',
    aliases: ['h', '?'],
    get description() {
      return t('tui.slashCommands.help');
    },
    priority: 80,
    availability: 'always',
  },
  {
    name: 'find',
    aliases: [],
    get description() {
      return t('tui.slashCommands.find');
    },
    priority: 80,
    argumentHint: '[query]',
    availability: 'always',
    visible: ({ tuiMode }) => tuiMode === 'fullscreen',
  },
  {
    name: 'new',
    aliases: ['clear'],
    get description() {
      return t('tui.slashCommands.new');
    },
    priority: 80,
  },
  {
    name: 'sessions',
    aliases: ['resume'],
    get description() {
      return t('tui.slashCommands.sessions');
    },
    priority: 80,
  },
  {
    name: 'worktree',
    aliases: [],
    get description() {
      return t('tui.slashCommands.worktree');
    },
    priority: 80,
  },
  {
    name: 'tasks',
    aliases: ['task'],
    get description() {
      return t('tui.slashCommands.tasks');
    },
    priority: 80,
    availability: 'always',
  },
  {
    name: 'cron',
    aliases: [],
    get description() {
      return t('tui.slashCommands.cron');
    },
    priority: 60,
    availability: 'always',
  },
  {
    name: 'superagent',
    aliases: [],
    get description() {
      return t('tui.slashCommands.superagent');
    },
    priority: 60,
    argumentHint: 'status|start|stop <ticket-id>|pause|resume|panel|policy|sources|tickets',
    availability: 'always',
    experimentalFlag: 'superagent',
  },
  {
    name: 'mcp',
    aliases: [],
    get description() {
      return t('tui.slashCommands.mcp');
    },
    priority: 60,
    availability: 'always',
  },
  {
    name: 'plugins',
    aliases: [],
    get description() {
      return t('tui.slashCommands.plugins');
    },
    priority: 60,
    availability: 'always',
  },
  {
    name: 'add-dir',
    aliases: [],
    get description() {
      return t('tui.slashCommands.addDir');
    },
    priority: 60,
    availability: 'idle-only',
    argumentHint: '[list] | <path>',
    completeArgs: addDirArgumentCompletions,
  },
  {
    name: 'experiments',
    aliases: ['experimental'],
    get description() {
      return t('tui.slashCommands.experiments');
    },
    priority: 60,
    availability: 'idle-only',
  },
  {
    name: 'reload',
    aliases: [],
    get description() {
      return t('tui.slashCommands.reload');
    },
    priority: 60,
    availability: 'idle-only',
  },
  {
    name: 'reload-tui',
    aliases: [],
    get description() {
      return t('tui.slashCommands.reloadTui');
    },
    priority: 60,
    availability: 'always',
  },
  {
    name: 'compact',
    aliases: [],
    get description() {
      return t('tui.slashCommands.compact');
    },
    priority: 80,
    argumentHint: '<instruction>',
  },
  {
    name: 'goal',
    aliases: [],
    get description() {
      return t('tui.slashCommands.goal');
    },
    priority: 80,
    argumentHint: '[status|pause|resume|cancel|replace|next] | <objective>',
    completeArgs: goalArgumentCompletions,
    // status / pause / cancel are always available; creation, replacement, and
    // resume start (or restart) a turn and so are idle-only.
    availability: (args) => {
      const trimmed = args.trim();
      if (trimmed === 'next' || trimmed.startsWith('next ')) return 'always';
      return trimmed === '' || trimmed === 'status' || trimmed === 'pause' || trimmed === 'cancel'
        ? 'always'
        : 'idle-only';
    },
  },
  {
    name: 'init',
    aliases: [],
    get description() {
      return t('tui.slashCommands.init');
    },
  },
  {
    name: 'fork',
    aliases: [],
    get description() {
      return t('tui.slashCommands.fork');
    },
    priority: 80,
  },
  {
    name: 'title',
    aliases: ['rename'],
    get description() {
      return t('tui.slashCommands.title');
    },
    priority: 60,
    argumentHint: '<title>',
    availability: 'always',
  },
  {
    name: 'usage',
    aliases: [],
    get description() {
      return t('tui.slashCommands.usage');
    },
    priority: 60,
    availability: 'always',
  },
  {
    name: 'status',
    aliases: [],
    get description() {
      return t('tui.slashCommands.status');
    },
    priority: 60,
    availability: 'always',
  },
  {
    name: 'workspace',
    aliases: [],
    description: t('tui.commands.workspace.description'),
    priority: 60,
  },
  {
    name: 'feedback',
    aliases: ['bug'],
    get description() {
      return t('tui.slashCommands.feedback');
    },
    priority: 60,
    availability: 'always',
  },
  {
    name: 'undo',
    aliases: [],
    get description() {
      return t('tui.slashCommands.undo');
    },
    priority: 80,
    availability: 'idle-only',
  },
  {
    name: 'operation',
    aliases: ['op'],
    get description() {
      return t('tui.slashCommands.operation');
    },
    priority: 80,
    argumentHint: '[list] | undo | redo | restore <operation-id>',
    availability: 'idle-only',
    experimentalFlag: 'operation_log',
  },
  {
    name: 'editor',
    aliases: [],
    get description() {
      return t('tui.slashCommands.editor');
    },
    priority: 60,
    availability: 'always',
  },
  {
    name: 'theme',
    aliases: [],
    get description() {
      return t('tui.slashCommands.theme');
    },
    priority: 60,
    availability: 'always',
  },
  {
    name: 'logout',
    aliases: ['disconnect'],
    get description() {
      return t('tui.slashCommands.logout');
    },
    priority: 40,
  },
  {
    name: 'login',
    aliases: [],
    get description() {
      return t('tui.slashCommands.login');
    },
    priority: 40,
  },
  {
    name: 'export-md',
    aliases: ['export'],
    get description() {
      return t('tui.slashCommands.exportMd');
    },
    priority: 40,
  },
  {
    name: 'export-debug-zip',
    aliases: [],
    get description() {
      return t('tui.slashCommands.exportDebugZip');
    },
    priority: 40,
  },
  {
    name: 'copy',
    aliases: [],
    get description() {
      return t('tui.slashCommands.copy');
    },
    priority: 40,
  },
  {
    name: 'clipboard',
    aliases: [],
    get description() {
      return t('tui.slashCommands.clipboard');
    },
    priority: 40,
  },
  {
    name: 'import-sessions',
    aliases: [],
    get description() {
      return t('tui.slashCommands.importSessions');
    },
    priority: 40,
    availability: 'idle-only',
  },
  {
    name: 'web',
    aliases: [],
    get description() {
      return t('tui.slashCommands.web');
    },
    priority: 40,
    availability: 'always',
  },
  {
    name: 'desktop',
    aliases: ['install-desktop'],
    get description() {
      return t('tui.messages.registryDesktop');
    },
    priority: 40,
    availability: 'always',
  },
  {
    name: 'remote-control',
    aliases: ['rc'],
    get description() {
      return t('tui.slashCommands.remoteControl');
    },
    priority: 40,
    availability: 'always',
  },
  {
    name: 'exit',
    aliases: ['quit', 'q'],
    get description() {
      return t('tui.slashCommands.exit');
    },
    priority: 20,
  },
  {
    name: 'version',
    aliases: [],
    get description() {
      return t('tui.slashCommands.version');
    },
    priority: 20,
    availability: 'always',
  },
] as const satisfies readonly KimiSlashCommand[];

export type BuiltinSlashCommand = (typeof BUILTIN_SLASH_COMMANDS)[number];
export type BuiltinSlashCommandName = BuiltinSlashCommand['name'];

export function isSlashCommandVisible(command: KimiSlashCommand, tuiMode: TuiMode): boolean {
  return (
    isExperimentalFlagEnabled(command.experimentalFlag) && (command.visible?.({ tuiMode }) ?? true)
  );
}

export function findBuiltInSlashCommand(commandName: string): BuiltinSlashCommand | undefined {
  const commands = BUILTIN_SLASH_COMMANDS as readonly KimiSlashCommand<BuiltinSlashCommandName>[];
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
  return sortSlashCommands(
    BUILTIN_SLASH_COMMANDS.filter((command) => isSlashCommandVisible(command, tuiMode)),
  );
}

export function resolveSlashCommandAvailability(
  command: KimiSlashCommand,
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
