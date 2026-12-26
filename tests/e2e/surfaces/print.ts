import { existsSync } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';

import {
  childProcessTree,
  kimiCliCommand,
  NETWORK_GUARD_PRELOAD,
  stopLeftoverProcesses,
  TIMEOUTS,
  until,
  type ProcessEntry,
  type TestHome,
} from '@moonshot-ai/testkit/fixtures';

import type { CommandEffects, Diagnostic, Frame, ReopenState, SurfaceDriver, SurfaceLaunch } from '../support/verbs';
import type { Recording } from '../support/replay';
import { pathKeyOf, productEnv, userBinOf } from './environment';
import { ObservedMismatch } from './observation';
import { offlineStubs } from './offline';
import { TerminalProcess, type TerminalExit } from './terminal-process';

const COLUMNS = 120;
const ROWS = 40;
const LAST_OUTPUT_MS = 1_000;

interface Command {
  readonly line: string;
  readonly terminal: TerminalProcess;
  started: readonly ProcessEntry[];
  checked: boolean;
}

export async function startPrint({ home, kimiAccount }: SurfaceLaunch): Promise<SurfaceDriver<'print'>> {
  const command = kimiCliCommand();
  await installKimi(userBinOf(home), [...(command.imports ?? []), NETWORK_GUARD_PRELOAD.href], command.entry);
  const env = { ...productEnv(home, kimiAccount), ...command.env };
  return new PrintDriver(home, bashOf(env), env);
}

async function installKimi(bin: string, imports: readonly string[], entry: string): Promise<void> {
  const words = [process.execPath, ...imports.flatMap((specifier) => ['--import', specifier]), entry];
  const file = join(bin, 'kimi');
  await mkdir(bin, { recursive: true });
  await writeFile(file, `#!/bin/sh\nexec ${words.map((word) => `'${word.replaceAll("'", String.raw`'\\''`)}'`).join(' ')} "$@"\n`);
  await chmod(file, 0o755);
}

function bashOf(env: Readonly<Record<string, string>>): string {
  if (process.platform !== 'win32') return '/bin/bash';
  const folders = (env[pathKeyOf(env)] ?? '').split(delimiter);
  const candidates = folders.filter((folder) => existsSync(join(folder, 'git.exe'))).flatMap((folder) => [join(dirname(folder), 'bin', 'bash.exe'), join(dirname(dirname(folder)), 'bin', 'bash.exe')]);
  const found = candidates.find((candidate) => existsSync(candidate));
  if (found === undefined) throw new Error(`Git Bash was not found next to a git.exe on PATH, and commands are typed in Git Bash on Windows. Looked at: ${candidates.join(', ') || 'no git.exe on PATH'}`);
  return found;
}

function exitCodeGitBashShows(code: number | undefined): number | undefined {
  return process.platform === 'win32' && code !== undefined && code > 0xff && code <= 0xff00 && code % 0x100 === 0 ? 128 + code / 0x100 : code;
}

class PrintDriver implements SurfaceDriver<'print'> {
  private readonly commands: Command[] = [];
  private readonly home: TestHome;
  private readonly shell: string;
  private readonly env: Readonly<Record<string, string>>;

  constructor(home: TestHome, shell: string, env: Readonly<Record<string, string>>) {
    this.home = home;
    this.shell = shell;
    this.env = env;
  }

  async typeCommand(line: string, _effects?: CommandEffects): Promise<void> {
    const previous = this.commands.at(-1);
    if (previous !== undefined && !previous.checked) throw new Error(`typeCommand() needs the previous command to have ended; check it with expectExitCode() first.\n${previous.terminal.describe()}`);
    const terminal = await TerminalProcess.startShell({
      label: line,
      shell: this.shell,
      line,
      cwd: this.home.workspace,
      env: this.env,
      logDir: this.home.root,
      fetchStubs: offlineStubs(),
      columns: COLUMNS,
      rows: ROWS,
    });
    this.commands.push({ line, terminal, started: [], checked: false });
  }

  async pressCtrlC(): Promise<void> {
    this.running('pressCtrlC').terminal.interrupt();
  }

  async expectStartedProcess(text: string): Promise<void> {
    const command = this.running('expectStartedProcess');
    let shown = '';
    await this.observe(
      `${JSON.stringify(text)} among the processes of the command`,
      async () => {
        const tree = await childProcessTree(command.terminal.pid);
        shown = tree.map((entry) => entry.command).join('\n');
        if (!tree.some((entry) => entry.pid !== command.terminal.pid && entry.command.includes(text))) return false;
        command.started = tree;
        return true;
      },
      command,
      () => `Processes:\n${shown}`,
    );
  }

  async expectOnTerminal(text: string): Promise<void> {
    const command = this.last('expectOnTerminal');
    await this.observe(`${JSON.stringify(text)} on the terminal`, async () => (await command.terminal.rows()).some((row) => row.includes(text)), command);
  }

  async expectNotOnTerminal(text: string): Promise<void> {
    const command = this.last('expectNotOnTerminal');
    if (!command.checked) throw new Error('expectNotOnTerminal() reads everything the command printed; wait for its end with expectExitCode() first.');
    if ((await command.terminal.rows()).some((row) => row.includes(text))) throw new ObservedMismatch(`The terminal shows ${JSON.stringify(text)}, which it should not.\n${command.terminal.describe()}`);
  }

  async expectExitCode(code: number): Promise<void> {
    const command = this.last('expectExitCode');
    let exit: TerminalExit | undefined;
    try {
      await until('the command to end', () => (exit = command.terminal.exit()) !== undefined, { timeoutMs: TIMEOUTS.server });
    } catch (cause) {
      throw new ObservedMismatch(`The command did not end.\n${command.terminal.describe()}`, { cause });
    }
    command.checked = true;
    const shown = exitCodeGitBashShows(exit?.code);
    if (shown !== code) throw new ObservedMismatch(`The command ended with exit code ${shown}, expected ${code}.\n${command.terminal.describe()}`);
    const left = await stopLeftoverProcesses(command.started);
    if (left !== undefined) throw new ObservedMismatch(`The command ended but left processes it had started still running: ${left}`);
  }

  async idle(): Promise<boolean> {
    return this.commands.every(({ terminal }) => terminal.exited);
  }

  reopenState(): ReopenState {
    return {};
  }

  async frame(): Promise<Frame> {
    const command = this.commands.at(-1);
    return { kind: 'text', text: command === undefined ? '（还没有敲过命令）' : [`$ ${command.line}`, ...(await command.terminal.rows())].join('\n').trimEnd() };
  }

  async close(): Promise<void> {
    const open = this.commands.filter(({ checked }) => !checked);
    if (open.length > 0) throw new Error(`The scenario never checked how this command ended; add product.expectExitCode():\n${open.map(({ terminal }) => terminal.describe()).join('\n')}`);
  }

  async quitDuringTurn(): Promise<void> {
    await this.pressCtrlC();
  }

  async kill(): Promise<void> {
    await Promise.all(this.commands.map(({ terminal }) => terminal.forceKill()));
  }

  processId(): number | undefined {
    const terminal = this.commands.at(-1)?.terminal;
    return terminal === undefined || terminal.exited ? undefined : terminal.pid;
  }

  async networkViolations(): Promise<readonly string[]> {
    return (await Promise.all(this.commands.map(({ terminal }) => terminal.networkViolations()))).flat();
  }

  async diagnostics(): Promise<readonly Diagnostic[]> {
    return this.commands.map(({ line, terminal }, index) => ({ name: `command-${index + 1}`, body: `$ ${line}\n${terminal.describe()}` }));
  }

  async mark(): Promise<void> {}

  async recordings(): Promise<readonly Recording[]> {
    return [];
  }

  private last(verb: string): Command {
    const command = this.commands.at(-1);
    if (command === undefined) throw new Error(`${verb}() needs a command; type one with typeCommand() first.`);
    return command;
  }

  private running(verb: string): Command {
    const command = this.last(verb);
    if (command.terminal.exited) throw new Error(`${verb}() needs a running command, but it already ended.\n${command.terminal.describe()}`);
    return command;
  }

  private async observe(description: string, seen: () => Promise<boolean>, command: Command, details: () => string = () => ''): Promise<void> {
    let endedAt: number | undefined;
    let outcome: 'seen' | 'ended';
    try {
      outcome = await until(
        description,
        async () => {
          if (command.terminal.exited) endedAt ??= performance.now();
          if (await seen()) return 'seen' as const;
          return endedAt !== undefined && performance.now() - endedAt > LAST_OUTPUT_MS ? ('ended' as const) : undefined;
        },
        { timeoutMs: TIMEOUTS.server },
      );
    } catch (cause) {
      throw new ObservedMismatch(`Expected ${description}.\n${details()}\n${command.terminal.describe()}`, { cause });
    }
    if (outcome === 'ended') throw new ObservedMismatch(`The command ended without ${description}.\n${details()}\n${command.terminal.describe()}`);
  }
}
