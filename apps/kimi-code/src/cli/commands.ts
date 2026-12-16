import { CLI_COMMAND_NAME } from '#/constant/app';
import { registerMigrateCommand, type MigrateCommandOptions } from '#/migration/index';
import { registerImportSessionsCommand } from '#/session-import/index';
import { Command, InvalidArgumentError, Option } from 'commander';

import { EXEC_SERVER_COMMAND } from './exec-server';
import type { CLIOptions } from './options';
import type { InstallIntent, UpdateChannel } from './update/types';
import { registerAcpCommand } from './sub/acp';
import { registerDoctorCommand } from './sub/doctor';
import { registerExportCommand } from './sub/export';
import { registerForkCommand } from './sub/fork';
import { registerAppCommand } from './sub/app';
import { registerInstallDesktopCommand } from './sub/install-desktop';
import { registerLoginCommand } from './sub/login';
import { registerProviderCommand } from './sub/provider';
import { registerSessionCommand } from './sub/session';
import { registerVisCommand } from './sub/vis';
import { registerWebCommand } from './sub/web';

export type MainCommandHandler = (opts: CLIOptions) => void;
export type MigrateCommandHandler = (options: MigrateCommandOptions) => void;
export type PluginNodeRunnerHandler = (entry: string, args: readonly string[]) => void;
export type UpgradeCommandHandler = (yes: boolean) => void | Promise<void>;
export type UpdateDownloadHandler = (
  version: string,
  manual: boolean,
  intent: InstallIntent,
  channel: UpdateChannel,
) => void;
export type ExecServerCommandHandler = (listen: string) => void;

export function createProgram(
  version: string,
  onMain: MainCommandHandler,
  onMigrate: MigrateCommandHandler,
  onPluginNodeRunner: PluginNodeRunnerHandler = () => {},
  onUpgrade: UpgradeCommandHandler = () => {},
  onUpdateDownload: UpdateDownloadHandler = () => {},
  onExecServer: ExecServerCommandHandler = () => {},
): Command {
  const program = new Command(CLI_COMMAND_NAME)
    .description('The Starting Point for Next-Gen Agents')
    .version(version, '-V, --version')
    .allowUnknownOption(false)
    .enablePositionalOptions()
    .configureHelp({ helpWidth: 100 })
    .helpOption('-h, --help', 'Show help.')
    .usage('[options] [command]')
    .addHelpText('after', '\nDocumentation:        https://moonshotai.github.io/kimi-code/\n');

  program
    .addOption(
      new Option(
        '-S, --session [id]',
        'Resume a session (alias: -r, --resume). With ID: resume that session. Without ID: interactively pick.',
      ).argParser((val: string | boolean) => (val === true ? '' : (val as string))),
    )
    .addOption(
      new Option(
        '-r, --resume [id]',
        'Alias for --session. Resume a session by ID, or interactively pick when omitted.',
      ).argParser((val: string | boolean) => (val === true ? '' : (val as string))),
    )
    .option('-c, --continue', 'Continue the previous session for the working directory.', false)
    .addOption(new Option('-C').hideHelp().default(false))
    .option('-y, --yolo', 'Start in Ask When Needed mode: routine edits and commands run automatically; risky actions, questions, and plans still ask.', false)
    .option('--auto', 'Start in Never Ask mode: everything runs and is decided automatically; only plans in Plan mode wait for your review.', false)
    .addOption(
      new Option(
        '-m, --model <model>',
        'LLM model alias to use for this invocation. Defaults to default_model in config.toml.',
      ),
    )
    .addOption(
      new Option(
        '-p, --prompt [prompt]',
        'Run one prompt non-interactively and print the response. Use --stdin or --file to read the prompt.',
      ),
    )
    .option('--stdin', 'Read the prompt from standard input. Requires --prompt.', false)
    .option('--file <file-path>', 'Read the prompt from a file. Requires --prompt.')
    .addOption(
      new Option(
        '--output-format <format>',
        'Output format for prompt mode. Defaults to text.',
      ).choices(['text', 'stream-json']),
    )
    .addOption(
      new Option(
        '--skills-dir <dir>',
        'Load skills from this directory instead of auto-discovered user and project directories. Can be repeated.',
      )
        .argParser((value: string, previous: string[] | undefined) => [...(previous ?? []), value])
        .default([]),
    )
    .addOption(
      new Option(
        '--agent <name>',
        'Agent profile name for a new session (catalog / discovered profiles). Mutually exclusive with --agent-file. Cannot be combined with --session/--resume/--continue.',
      )
        .argParser((value: string, previous: string | undefined) => {
          if (previous !== undefined) {
            throw new InvalidArgumentError('--agent may only be specified once.');
          }
          return value;
        })
        .conflicts('agentFile'),
    )
    .addOption(
      new Option(
        '--agent-file <path>',
        'Load one agent Markdown file for a new session (tools/disallowedTools in frontmatter restrict the tool set). Mutually exclusive with --agent. Cannot be combined with --session/--resume/--continue.',
      )
        .argParser((value: string, previous: string[] | undefined) => {
          if ((previous?.length ?? 0) > 0) {
            throw new InvalidArgumentError('--agent-file may only be specified once.');
          }
          return [value];
        })
        .conflicts('agent')
        .default([]),
    )
    .addOption(
      new Option(
        '--add-dir <dir>',
        'Add an additional workspace directory for this session. Can be repeated.',
      )
        .argParser((value: string, previous: string[] | undefined) => [...(previous ?? []), value])
        .default([]),
    )
    .addOption(new Option('--yes').hideHelp().default(false))
    .addOption(new Option('--auto-approve').hideHelp().default(false))
    .addOption(
      new Option('--environment <id>', 'Bind the new session to the configured environment <id>.')
        .hideHelp(),
    )
    .addOption(
      new Option(
        '--environment-cwd <path>',
        'Set the working directory on the environment selected by --environment.',
      ).hideHelp(),
    )
    .addOption(
      new Option('-w, --worktree [name]', 'Start a new session in a new git worktree, optionally named <name>.')
        .hideHelp()
        .argParser((val: string | boolean) => (val === true ? '' : (val as string))),
    )
    .addOption(
      new Option('--worktree-base <ref>', 'Create the -w worktree from <ref> instead of HEAD.').hideHelp(),
    )
    .option('--plan', 'Start in plan mode.', false);

  registerExportCommand(program);
  registerForkCommand(program);
  registerProviderCommand(program);
  registerSessionCommand(program);
  registerAcpCommand(program);
  registerWebCommand(program);
  registerLoginCommand(program);
  registerDoctorCommand(program);
  registerVisCommand(program);
  registerInstallDesktopCommand(program);
  registerAppCommand(program);
  registerMigrateCommand(program, onMigrate);
  registerImportSessionsCommand(program);
  program
    .command('upgrade')
    .alias('update')
    .description('Upgrade Kimi Code to the latest version.')
    .option('-y, --yes', 'Skip the confirmation prompt and install the update directly.', false)
    .action(async (options: { yes?: boolean }) => {
      await onUpgrade(options.yes === true);
    });

  program
    .command('__plugin_run_node', { hidden: true })
    .argument('<entry>')
    .argument('[args...]')
    .allowUnknownOption(true)
    .action((entry: string, args: string[]) => {
      onPluginNodeRunner(entry, args);
    });

  program
    .command('__update_download', { hidden: true })
    .argument('<version>')
    .option('--manual', 'the stage answers an explicit user-initiated upgrade')
    .option('--switch-channel', 'the stage changes the selected update channel')
    .option('--channel <channel>', 'the selected update channel')
    .action((targetVersion: string, options: { manual?: boolean; switchChannel?: boolean; channel?: UpdateChannel }) => {
      onUpdateDownload(
        targetVersion,
        options.manual === true,
        options.switchChannel === true ? 'switch-channel' : 'upgrade',
        options.channel ?? 'latest',
      );
    });

  program
    .command(EXEC_SERVER_COMMAND, { hidden: true })
    .option('--listen <transport>', 'Transport to listen on. Only "stdio" is supported.', 'stdio')
    .allowExcessArguments(false)
    .action((options: { listen: string }) => {
      onExecServer(options.listen);
    });

  program.argument('[args...]').action((args: string[]) => {
    if (args.length > 0) {
      program.error(`unknown command '${args[0]}'. See '${CLI_COMMAND_NAME} --help'.`);
    }

    const raw = program.opts<Record<string, unknown>>();

    const rawSession = raw['session'] ?? raw['resume'];
    const sessionValue = rawSession === true ? '' : (rawSession as string | undefined);
    const yoloValue = raw['yolo'] === true || raw['yes'] === true || raw['autoApprove'] === true;
    const autoValue = raw['auto'] === true;

    const opts: CLIOptions = {
      session: sessionValue,
      continue: raw['continue'] === true || raw['C'] === true,
      yolo: yoloValue,
      auto: autoValue,
      plan: raw['plan'] as boolean,
      model: raw['model'] as string | undefined,
      outputFormat: raw['outputFormat'] as CLIOptions['outputFormat'],
      print: raw['prompt'] !== undefined,
      prompt: raw['prompt'] === true ? undefined : (raw['prompt'] as string | undefined),
      promptStdin: raw['stdin'] === true,
      promptFile: raw['file'] as string | undefined,
      skillsDirs: raw['skillsDir'] as string[],
      agent: raw['agent'] as string | undefined,
      agentFiles: raw['agentFile'] as string[],
      addDirs: raw['addDir'] as string[],
      environment: raw['environment'] as string | undefined,
      environmentCwd: raw['environmentCwd'] as string | undefined,
      worktree: raw['worktree'] === true ? '' : (raw['worktree'] as string | undefined),
      worktreeBase: raw['worktreeBase'] as string | undefined,
    };

    onMain(opts);
  });

  return program;
}
