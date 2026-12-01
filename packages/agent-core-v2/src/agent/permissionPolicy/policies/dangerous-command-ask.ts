import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import type { PermissionPolicy, PermissionPolicyResult } from '#/agent/permissionPolicy/types';
import { isDangerousCommandGuardEnabled } from '#/agent/permissionRules/configSection';
import type { ResolvedToolExecutionHookContext } from '#/agent/toolExecutor/toolHooks';
import {
  IBashParserService,
  type BashParseResult,
  type BashSyntaxNode,
  normalizeBashCommandName,
} from '#/app/bashParser/bashParser';
import { IConfigService } from '#/app/config/config';

const PARSE_OPTIONS = { timeoutMs: 500, maxNodes: 10_000 } as const;

const MAX_NESTED_SHELL_DEPTH = 4;

const UNSAFE_OPERAND = /[$`*?[\]~]/;

const SKIPPED_COMMAND_CHILDREN: ReadonlySet<string> = new Set([
  'variable_assignment',
  'file_redirect',
  'heredoc_redirect',
]);

const SIMPLE_DANGEROUS_COMMANDS: ReadonlySet<string> = new Set([
  'shutdown',
  'halt',
  'poweroff',
  'reboot',
  'bcdedit',
  'diskpart',
  'format',
  'restart-computer',
  'stop-computer',
  'mkfs',
  'wipefs',
]);

const PRIVILEGE_WRAPPERS: ReadonlySet<string> = new Set(['sudo', 'doas']);

const PRIVILEGE_VALUE_OPTIONS: ReadonlySet<string> = new Set([
  '-u',
  '--user',
  '-g',
  '--group',
  '-h',
  '--host',
  '-p',
  '--prompt',
  '-C',
  '--close-from',
  '-T',
  '--command-timeout',
  '-U',
  '--other-user',
  '-r',
  '--role',
  '-t',
  '--type',
]);

const NESTED_SHELLS: ReadonlySet<string> = new Set(['sh', 'bash', 'dash', 'zsh', 'ksh', 'ash']);

const NESTED_SHELL_VALUE_OPTIONS: ReadonlySet<string> = new Set([
  '-o',
  '+o',
  '-O',
  '+O',
  '--init-file',
  '--rcfile',
]);

const LAUNCH_WRAPPERS: ReadonlySet<string> = new Set([
  'env',
  'command',
  'exec',
  'nohup',
  'builtin',
  'nice',
  'timeout',
  'xargs',
  'stdbuf',
]);

const NO_VALUE_OPTIONS: ReadonlySet<string> = new Set();

const WRAPPER_VALUE_OPTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  env: new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string']),
  exec: new Set(['-a']),
  nice: new Set(['-n', '--adjustment']),
  timeout: new Set(['-s', '--signal', '-k', '--kill-after']),
  xargs: new Set([
    '-a',
    '--arg-file',
    '-d',
    '--delimiter',
    '-E',
    '-e',
    '--eof',
    '--eof-str',
    '-I',
    '-i',
    '--replace',
    '-L',
    '-l',
    '--max-lines',
    '-n',
    '--max-args',
    '-P',
    '--max-procs',
    '-s',
    '--max-chars',
    '--process-slot-var',
  ]),
  stdbuf: new Set(['-i', '--input', '-o', '--output', '-e', '--error']),
};

const FIND_EXEC_ACTIONS: ReadonlySet<string> = new Set([
  '-exec',
  '-execdir',
  '-ok',
  '-okdir',
]);

const SYSTEMCTL_DANGEROUS_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'poweroff',
  'reboot',
  'halt',
  'kexec',
]);

const SYSTEMCTL_VALUE_OPTIONS: ReadonlySet<string> = new Set(['-H', '--host', '-M', '--machine']);

const DD_SAFE_DEVICE_TARGETS: ReadonlySet<string> = new Set([
  '/dev/null',
  '/dev/zero',
  '/dev/full',
  '/dev/random',
  '/dev/urandom',
  '/dev/stdin',
  '/dev/stdout',
  '/dev/stderr',
]);

const RM_SAFE_TEMP_ROOTS: readonly string[] = ['/tmp', '/temp'];

function isSafeTempRmOperand(operand: string): boolean {
  for (const segment of operand.split('/')) {
    if (segment === '..') return false;
  }
  return RM_SAFE_TEMP_ROOTS.some((root) => operand === root || operand.startsWith(`${root}/`));
}

type DangerousVerdict =
  | { readonly kind: 'dangerous'; readonly command: string }
  | { readonly kind: 'unanalyzable' };

export class DangerousCommandAskPermissionPolicyService implements PermissionPolicy {
  readonly name = 'dangerous-command-ask';

  constructor(
    @IBashParserService private readonly bashParser: IBashParserService,
    @IAgentPermissionModeService private readonly modeService: IAgentPermissionModeService,
    @IConfigService private readonly config: IConfigService,
  ) {}

  evaluate(context: ResolvedToolExecutionHookContext): PermissionPolicyResult | undefined {
    if (!isDangerousCommandGuardEnabled(this.config)) return undefined;
    if (this.modeService.mode === 'auto') return undefined;
    if (context.toolCall.name !== 'Bash') return undefined;
    const command = bashCommandText(context.args);
    const verdict =
      command === undefined
        ? ({ kind: 'unanalyzable' } as const)
        : analyzeSource(command, 0, (source) => this.bashParser.parse(source, PARSE_OPTIONS));
    if (verdict === undefined) return undefined;
    if (verdict.kind === 'dangerous') {
      return { kind: 'ask', reason: { dangerous_command: verdict.command } };
    }
    if (this.modeService.mode === 'yolo') return undefined;
    return { kind: 'ask', reason: { unanalyzable_command: true } };
  }
}

function bashCommandText(args: unknown): string | undefined {
  if (typeof args !== 'object' || args === null) return undefined;
  const command = (args as { readonly command?: unknown }).command;
  return typeof command === 'string' ? command : undefined;
}

function analyzeSource(
  source: string,
  depth: number,
  parse: (source: string) => BashParseResult,
): DangerousVerdict | undefined {
  const parsed = parse(source);
  if (!parsed.ok || parsed.hasError) return { kind: 'unanalyzable' };
  const commands: CollectedCommand[] = [];
  collectCommands(parsed.root, commands);
  for (const command of commands) {
    const verdict = analyzeCommand(command, depth, parse);
    if (verdict !== undefined) return verdict;
  }
  return undefined;
}

interface CollectedCommand {
  readonly node: BashSyntaxNode;
  readonly heredocs: BashSyntaxNode[];
}

function collectCommands(node: BashSyntaxNode, out: CollectedCommand[]): void {
  if (node.type === 'command') out.push({ node, heredocs: [] });
  if (node.type === 'heredoc_redirect') out.at(-1)?.heredocs.push(node);
  for (const child of node.children) collectCommands(child, out);
}

function analyzeCommand(
  command: CollectedCommand,
  depth: number,
  parse: (source: string) => BashParseResult,
): DangerousVerdict | undefined {
  const nameIndex = command.node.children.findIndex((child) => child.type === 'command_name');
  const nameNode = nameIndex >= 0 ? command.node.children[nameIndex] : undefined;
  const nameWord = nameNode?.children.find((child) => child.isNamed);
  const rawName = nameWord === undefined ? undefined : literalText(nameWord);
  if (rawName === undefined || rawName.length === 0) return { kind: 'unanalyzable' };
  const args: string[] = [];
  const heredocs: string[] = [];
  let dropped = false;
  for (const child of command.node.children.slice(nameIndex + 1)) {
    if (SKIPPED_COMMAND_CHILDREN.has(child.type)) continue;
    const value = literalText(child);
    if (value === undefined) {
      dropped = true;
    } else if (value.length > 0) {
      args.push(value);
    }
  }
  for (const heredoc of command.heredocs) {
    const body = heredoc.children.find((child) => child.type === 'heredoc_body');
    if (body !== undefined) heredocs.push(body.text);
  }
  return analyzeInvocation(normalizeCommandName(rawName), args, dropped, depth, parse, heredocs);
}

function analyzeInvocation(
  name: string,
  args: readonly string[],
  dropped: boolean,
  depth: number,
  parse: (source: string) => BashParseResult,
  heredocs: readonly string[],
): DangerousVerdict | undefined {
  if (PRIVILEGE_WRAPPERS.has(name)) {
    const rest = dropLeadingAssignments(dropLeadingOptions(args, PRIVILEGE_VALUE_OPTIONS));
    const inner = rest[0];
    if (inner === undefined) return dropped ? { kind: 'unanalyzable' } : undefined;
    return analyzeInvocation(
      normalizeCommandName(inner),
      rest.slice(1),
      dropped,
      depth,
      parse,
      heredocs,
    );
  }
  if (LAUNCH_WRAPPERS.has(name)) {
    if (name === 'command') {
      for (const arg of args) {
        if (arg === '--') break;
        if (arg === '-') continue;
        if (!arg.startsWith('-')) break;
        if (/[vV]/.test(arg)) return undefined;
      }
    }
    const rest = dropLaunchWrapperOperands(name, args);
    const innerArgs = name === 'timeout' ? rest.slice(1) : rest;
    const inner = innerArgs[0];
    if (inner === undefined) return dropped ? { kind: 'unanalyzable' } : undefined;
    return analyzeInvocation(
      normalizeCommandName(inner),
      innerArgs.slice(1),
      dropped,
      depth,
      parse,
      heredocs,
    );
  }
  if (NESTED_SHELLS.has(name)) {
    let payloadIndex = -1;
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i]!;
      if (arg === '--') break;
      if (arg.startsWith('-')) {
        if (NESTED_SHELL_VALUE_OPTIONS.has(arg)) {
          i += 1;
          continue;
        }
        if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(arg)) payloadIndex = i + 1;
        continue;
      }
      break;
    }
    if (payloadIndex < 0) {
      if (heredocs.length === 0) return dropped ? { kind: 'unanalyzable' } : undefined;
      if (dropped || depth >= MAX_NESTED_SHELL_DEPTH) return { kind: 'unanalyzable' };
      for (const body of heredocs) {
        const verdict = analyzeSource(body, depth + 1, parse);
        if (verdict !== undefined) return verdict;
      }
      return undefined;
    }
    const payload = args[payloadIndex];
    if (payload === undefined || depth >= MAX_NESTED_SHELL_DEPTH) {
      return { kind: 'unanalyzable' };
    }
    return analyzeSource(payload, depth + 1, parse);
  }
  if (name === 'eval') {
    if (args.length === 0) return dropped ? { kind: 'unanalyzable' } : undefined;
    if (dropped || depth >= MAX_NESTED_SHELL_DEPTH) return { kind: 'unanalyzable' };
    return analyzeSource(args.join(' '), depth + 1, parse);
  }
  if (name === 'busybox') {
    const applet = args[0];
    if (applet === undefined || applet.startsWith('-')) {
      return dropped ? { kind: 'unanalyzable' } : undefined;
    }
    return analyzeInvocation(
      normalizeCommandName(applet),
      args.slice(1),
      dropped,
      depth,
      parse,
      heredocs,
    );
  }
  if (name === 'find') {
    for (let index = 0; index < args.length; index += 1) {
      if (!FIND_EXEC_ACTIONS.has(args[index]!)) continue;
      const inner: string[] = [];
      for (let next = index + 1; next < args.length; next += 1) {
        const token = args[next]!;
        if (token === ';' || token === '+') break;
        inner.push(token);
      }
      const innerName = inner[0];
      if (innerName === undefined) continue;
      const verdict = analyzeInvocation(
        normalizeCommandName(innerName),
        inner.slice(1),
        dropped,
        depth,
        parse,
        heredocs,
      );
      if (verdict?.kind === 'dangerous') return verdict;
    }
    return undefined;
  }
  if (SIMPLE_DANGEROUS_COMMANDS.has(name) || name.startsWith('mkfs.')) {
    return { kind: 'dangerous', command: name };
  }
  if (name === 'init' || name === 'telinit') {
    if (args.some((arg) => arg === '0' || arg === '6')) {
      return { kind: 'dangerous', command: name };
    }
    return dropped ? { kind: 'unanalyzable' } : undefined;
  }
  if (name === 'systemctl') {
    const subcommand = dropLeadingOptions(args, SYSTEMCTL_VALUE_OPTIONS)[0];
    if (subcommand !== undefined && SYSTEMCTL_DANGEROUS_SUBCOMMANDS.has(subcommand)) {
      return { kind: 'dangerous', command: `systemctl ${subcommand}` };
    }
    return dropped ? { kind: 'unanalyzable' } : undefined;
  }
  if (name === 'dd') {
    for (const arg of args) {
      if (!arg.startsWith('of=')) continue;
      const target = arg.slice('of='.length);
      if (target.startsWith('/dev/') && !DD_SAFE_DEVICE_TARGETS.has(target)) {
        return { kind: 'dangerous', command: 'dd' };
      }
    }
    return dropped ? { kind: 'unanalyzable' } : undefined;
  }
  if (name === 'rm') {
    let recursive = false;
    let force = false;
    let noPreserveRoot = false;
    const operands: string[] = [];
    let optionsEnded = false;
    for (const arg of args) {
      if (!optionsEnded && arg === '--') {
        optionsEnded = true;
        continue;
      }
      if (optionsEnded) {
        operands.push(arg);
        continue;
      }
      if (arg === '--recursive') {
        recursive = true;
      } else if (arg === '--force') {
        force = true;
      } else if (arg === '--no-preserve-root') {
        noPreserveRoot = true;
      } else if (/^-[a-zA-Z]+$/.test(arg)) {
        if (/[rR]/.test(arg)) recursive = true;
        if (arg.includes('f')) force = true;
      } else {
        operands.push(arg);
      }
    }
    if (noPreserveRoot || recursive) {
      if (
        !noPreserveRoot &&
        !dropped &&
        operands.length > 0 &&
        operands.every(isSafeTempRmOperand)
      ) {
        return undefined;
      }
      return {
        kind: 'dangerous',
        command: noPreserveRoot ? 'rm --no-preserve-root' : force ? 'rm -rf' : 'rm -r',
      };
    }
    return dropped ? { kind: 'unanalyzable' } : undefined;
  }
  return undefined;
}

function normalizeCommandName(raw: string): string {
  return normalizeBashCommandName(raw);
}

function dropLeadingOptions(args: readonly string[], valueOptions: ReadonlySet<string>): string[] {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === '--') return args.slice(i + 1);
    if (arg === '-' || !arg.startsWith('-')) return args.slice(i);
    if (!arg.includes('=') && valueOptions.has(arg)) i += 1;
  }
  return [];
}

function dropLeadingAssignments(args: readonly string[]): string[] {
  let index = 0;
  while (index < args.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(args[index]!)) index += 1;
  return args.slice(index);
}

function dropLaunchWrapperOperands(name: string, args: readonly string[]): string[] {
  let rest = dropLeadingOptions(args, WRAPPER_VALUE_OPTIONS[name] ?? NO_VALUE_OPTIONS);
  if (name === 'env') {
    const bare = rest[0] === '-' ? rest.slice(1) : rest;
    rest = dropLeadingAssignments(bare);
  }
  return rest;
}

function literalText(node: BashSyntaxNode): string | undefined {
  switch (node.type) {
    case 'word': {
      const raw = node.text;
      if (UNSAFE_OPERAND.test(raw)) return undefined;
      const unescaped = raw.replaceAll(/\\(.)/gs, '$1');
      return UNSAFE_OPERAND.test(unescaped) ? undefined : unescaped;
    }
    case 'number':
      return node.text;
    case 'raw_string': {
      if (node.text.length < 2) return undefined;
      const value = node.text.slice(1, -1);
      return UNSAFE_OPERAND.test(value) ? undefined : value;
    }
    case 'string': {
      let value = '';
      for (const child of node.children) {
        if (child.type === 'string_content') {
          value += child.text;
        } else if (child.isNamed) {
          return undefined;
        }
      }
      return UNSAFE_OPERAND.test(value) ? undefined : value;
    }
    default:
      return undefined;
  }
}
