import { basename, dirname, isAbsolute, join, normalize } from 'pathe';

import { Disposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import { defineState } from '#/state/state';
import { IBashParserService } from '#/features/bash/parser/bashParser';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import type { AgentsMdReminderShownEvent } from '#/app/telemetry/events';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IHostEnvironment } from '#/os/interface/hostEnvironment';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import type { WatchChange } from '#human/utils/watch';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { acquireEnvironmentLease } from '#/features/permission/agent/permissionPolicy/policies/environment-lease';
import { DEFAULT_ENVIRONMENT_HOST } from '#/environment/environmentDefaults';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionInstructionsProvider } from '#/session/sessionInstructions/instructionsProvider';
import { normalizeUserPath } from '#/tool/path-access';
import {
  AGENTS_MD_PLAIN_NAMES,
  agentsMdCandidatePaths,
  dirsRootToLeaf,
  findAgentsMdInDir,
  findProjectRoot,
  extractAgentsMdPathsFromSystemPrompt,
  loadAgentsMdDetailed,
} from '#/features/agentProfile/agent/context';
import { IInstantiationService } from '#/_base/di/instantiation';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import type {
  ContextInjectionContext,
  ContextInjectionResult,
} from '#/features/reminder/types';
import { changeNotifierSnapshotKey } from '#/features/agentProfile/changeNotifier/changeNotifierOps';
import {
  IAgentToolExecutorService,
  type AgentToolContext,
  type AgentToolFields,
} from '#/agent/toolExecutor/toolExecutor';
import {
  settledDidExecuteContextOf,
  type ToolDidExecuteContext,
} from '#/agent/toolExecutor/toolResult';
import type { AgentToolPreparation } from '#/agent/toolExecutor/toolPrepared';
import { IEventDispatcher } from '#/state/eventDispatcher';
import type { ToolExecutionEvent } from '@moonshot-ai/core/tool/types';

import { IAgentAgentsMdReminderService } from './agentsMdReminder';
import { registerAgentsMdContextReminder } from './agentsMdContextReminder';
import { extractBashTargetDirs } from './bashTargets';

const AGENTS_MD_BASENAMES: ReadonlySet<string> = new Set<string>(AGENTS_MD_PLAIN_NAMES);

const BASH_PARSE_OPTIONS = { timeoutMs: 500, maxNodes: 10_000 } as const;

const DISCOVERY_REMINDER_VARIANT = 'agents_md';

export const agentsMdReminderKnownKey = defineState<Set<string>>(
  'agentsMdReminder.known',
  () => new Set(),
);
export const agentsMdReminderCwdKey = defineState<string | undefined>(
  'agentsMdReminder.cwd',
  () => undefined as string | undefined,
);
export const agentsMdReminderSeededKey = defineState<boolean>(
  'agentsMdReminder.seeded',
  () => false,
);

export class AgentAgentsMdReminderService
  extends Disposable
  implements IAgentAgentsMdReminderService
{
  declare readonly _serviceBrand: undefined;

  private readonly remindQueue = new Set<string>();
  private readonly readRecently = new Set<string>();
  private readonly telemetryFired = new Set<string>();
  private readonly pendingProbes = new Set<Promise<void>>();

  constructor(
    @IAgentToolExecutorService toolExecutor: IAgentToolExecutorService,
    @IAgentReminderService private readonly reminder: IAgentReminderService,
    @IAgentStateService private readonly states: IAgentStateService,
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IAgentEnvironmentService private readonly environment: IAgentEnvironmentService,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IBashParserService private readonly bashParser: IBashParserService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @ISessionInstructionsProvider private readonly instructions: ISessionInstructionsProvider,
    @ILogService private readonly log: ILogService,
    @IInstantiationService private readonly instantiation: IInstantiationService,
    @IHostFileSystem localFs: IHostFileSystem,
    @IHostEnvironment localEnvironment: IHostEnvironment,
  ) {
    super();
    this.states.contributeState(agentsMdReminderKnownKey);
    this.states.contributeState(agentsMdReminderCwdKey);
    this.states.contributeState(agentsMdReminderSeededKey);
    this._register(
      this.reminder.register<readonly string[]>(DISCOVERY_REMINDER_VARIANT, (context) =>
        this.injectReminder(context),
      ),
    );
    this._register(
      registerAgentsMdContextReminder({
        reminder: this.reminder,
        environment: this.environment,
        localFs,
        localEnvironment,
        bootstrap: this.bootstrap,
        sessionContext: this.sessionContext,
        seedKnownPaths: (paths, cwd) => this.seedInjected(paths, cwd),
        instructionsOnDidChange: this.instructions.onDidChange,
      }),
    );
    this._register(
      this.instructions.onDidChange((changes) => {
        this.trackChanges(changes);
      }),
    );
    this._register(
      this.dispatcher.afterRestore('agentsMdReminder', () => {
        const profile = this.instantiation.invokeFunction((accessor) => accessor.get(IAgentLoopService)).data();
        const promptPaths =
          profile.agentsMdPaths ?? extractAgentsMdPathsFromSystemPrompt(profile.systemPrompt);
        let snapshotPaths: readonly string[] = [];
        try {
          const files = this.states.get(changeNotifierSnapshotKey).agentsMdFiles;
          if (files !== undefined) snapshotPaths = Object.keys(files);
        } catch {}
        const effectiveCwd = this.environment.workspaceRoots().workDir || this.sessionContext.cwd;
        this.seedInjected([...promptPaths, ...snapshotPaths], effectiveCwd);
      }),
    );
    this._register(toolExecutor.registerHook({
      observe: (
        event: Readonly<ToolExecutionEvent<AgentToolFields, AgentToolPreparation, AgentToolContext>>,
      ) => {
        if (event.type !== 'change') return;
        const ctx = settledDidExecuteContextOf(
          event.call,
          event.context,
          event.handler.snapshot(),
          new AbortController().signal,
        );
        if (ctx === undefined) return;
        const probe = this.probeAndRemind(ctx).finally(() => {
          this.pendingProbes.delete(probe);
        });
        this.pendingProbes.add(probe);
      },
    }));
  }

  seedInjected(paths: readonly string[], cwd: string): void {
    const known = new Set(this.known);
    for (const path of paths) known.add(normalize(path));
    this.states.set(agentsMdReminderKnownKey, known);
    for (const path of paths) this.remindQueue.delete(normalize(path));
    this.states.set(agentsMdReminderCwdKey, cwd);
    this.states.set(agentsMdReminderSeededKey, true);
  }

  private trackChanges(changes: readonly WatchChange[]): void {
    if (!this.states.get(agentsMdReminderSeededKey)) return;
    const entries = new Map<string, WatchChange>();
    for (const change of changes) {
      const path = normalize(change.path);
      entries.set(path, { ...change, path });
    }
    if (entries.size === 0) return;
    const list = [...entries.values()];
    this.markKnown(
      list.filter((change) => change.action === 'modified').map((change) => change.path),
    );
    this.markDeleted(
      list.filter((change) => change.action === 'deleted').map((change) => change.path),
    );
  }

  private get known(): Set<string> {
    return this.states.get(agentsMdReminderKnownKey);
  }

  private get agentCwd(): string {
    return this.states.get(agentsMdReminderCwdKey) ?? this.sessionContext.cwd;
  }

  async settled(): Promise<void> {
    if (this.pendingProbes.size > 0) await Promise.all(this.pendingProbes);
  }

  private async injectReminder(
    context: ContextInjectionContext<readonly string[]>,
  ): Promise<ContextInjectionResult<readonly string[]> | undefined> {
    await this.settled();
    const readRecently = new Set(this.readRecently);
    this.readRecently.clear();
    const known = this.known;
    const queued = [...this.remindQueue].filter(
      (path) => !known.has(path) && !readRecently.has(path),
    );
    this.remindQueue.clear();
    if (queued.length === 0) return undefined;
    const covered = context.lastDisclosure ?? [];
    const fresh = queued.filter((path) => !covered.includes(path));
    if (fresh.length === 0) return undefined;
    return { content: reminderText(fresh), disclosure: [...covered, ...fresh] };
  }

  private async ensureSeeded(): Promise<void> {
    if (this.states.get(agentsMdReminderSeededKey)) return;
    const lease = acquireEnvironmentLease(this.environment, ['fs']);
    if (lease === undefined) return;
    try {
      const homeDir = lease.environment.host?.homeDir;
      if (homeDir === undefined) return;
      const { paths } = await loadAgentsMdDetailed(
        { fs: lease.environment.fs!, homeDir },
        this.agentCwd,
        this.bootstrap.homeDir,
      );
      this.seedInjected(paths, this.agentCwd);
    } finally {
      lease.dispose();
    }
  }

  private async probeAndRemind(ctx: ToolDidExecuteContext): Promise<void> {
    if (ctx.outcome !== 'executed') return;
    try {
      await this.ensureSeeded();
      const { dirs, selfKnown } = this.targetDirs(ctx);
      const selfKnownSet = new Set(selfKnown);
      const discovered: string[] = [];
      for (const dir of dirs) {
        for (const path of await this.probeDir(dir)) {
          if (this.known.has(path) || this.remindQueue.has(path) || selfKnownSet.has(path)) {
            continue;
          }
          discovered.push(path);
        }
      }
      for (const path of selfKnown) {
        this.remindQueue.delete(path);
        this.readRecently.add(path);
      }
      if (discovered.length === 0) return;
      const untracked = discovered.filter((path) => !this.telemetryFired.has(path));
      if (untracked.length > 0) {
        const properties: AgentsMdReminderShownEvent = {
          turn_id: ctx.turnId,
          tool_name: ctx.toolCall.name,
          reminded_count: untracked.length,
          request_id: ctx.trace?.requestId,
        };
        this.telemetry.track2('agents_md_reminder_shown', properties);
        for (const path of untracked) this.telemetryFired.add(path);
      }
      for (const path of discovered) this.remindQueue.add(path);
    } catch {}
  }

  private markKnown(paths: readonly string[]): void {
    if (paths.length === 0) return;
    const known = new Set(this.known);
    for (const path of paths) known.add(path);
    this.states.set(agentsMdReminderKnownKey, known);
  }

  private markDeleted(paths: readonly string[]): void {
    if (paths.length === 0) return;
    const known = new Set(this.known);
    for (const path of paths) {
      known.delete(path);
      this.remindQueue.delete(path);
      this.telemetryFired.delete(path);
    }
    this.states.set(agentsMdReminderKnownKey, known);
  }

  private targetDirs(ctx: ToolDidExecuteContext): { dirs: string[]; selfKnown: string[] } {
    const selfKnown: string[] = [];
    const lease = acquireEnvironmentLease(this.environment);
    if (lease === undefined) return { dirs: [], selfKnown };
    const env = lease.environment.host ?? DEFAULT_ENVIRONMENT_HOST;
    lease.dispose();
    switch (ctx.toolCall.name) {
      case 'Read':
      case 'Edit':
      case 'Write':
      case 'Glob':
      case 'Grep':
        return this.targetDirsFromAccesses(ctx);
      case 'Bash': {
        const args = ctx.args;
        const command = stringArg(args, 'command');
        if (command === undefined) return { dirs: [], selfKnown };
        const cwdArg = stringArg(args, 'cwd');
        const base = hostPath(this.environment.workspaceRoots().workDir, env.pathClass);
        const normalizedCwdArg =
          cwdArg === undefined ? undefined : normalizeUserPath(cwdArg, env.pathClass);
        const effectiveCwd =
          normalizedCwdArg === undefined
            ? base
            : normalize(
                isAbsolute(normalizedCwdArg)
                  ? normalizedCwdArg
                  : join(base, normalizedCwdArg),
              );
        const parsed = this.bashParser.parse(command, BASH_PARSE_OPTIONS);
        if (!parsed.ok || parsed.hasError) {
          return normalizedCwdArg === undefined
            ? { dirs: [], selfKnown }
            : { dirs: [effectiveCwd], selfKnown };
        }
        const targets = extractBashTargetDirs(
          parsed.root,
          effectiveCwd,
          env.homeDir,
        ).map((target) => hostPath(target, env.pathClass));
        if (normalizedCwdArg !== undefined && !targets.includes(effectiveCwd)) {
          targets.unshift(effectiveCwd);
        }
        return { dirs: targets, selfKnown };
      }
      default:
        return { dirs: [], selfKnown };
    }
  }

  private targetDirsFromAccesses(ctx: ToolDidExecuteContext): {
    dirs: string[];
    selfKnown: string[];
  } {
    const dirs: string[] = [];
    const selfKnown: string[] = [];
    const targetsFiles =
      ctx.toolCall.name === 'Read' ||
      ctx.toolCall.name === 'Edit' ||
      ctx.toolCall.name === 'Write';
    for (const access of ctx.accesses ?? []) {
      if (access.kind !== 'file') continue;
      if (
        targetsFiles &&
        ctx.result.isError !== true &&
        AGENTS_MD_BASENAMES.has(basename(access.path))
      ) {
        selfKnown.push(access.path);
      }
      dirs.push(targetsFiles ? dirname(access.path) : access.path);
    }
    return { dirs: [...new Set(dirs)], selfKnown: [...new Set(selfKnown)] };
  }

  private async probeDir(dir: string): Promise<string[]> {
    const lease = acquireEnvironmentLease(this.environment, ['fs']);
    if (lease === undefined) return [];
    try {
      const fs = lease.environment.fs!;
      const anchor = await this.nearestExistingDir(fs, dir);
      if (anchor === undefined) return [];
      const deps = { fs };
      const projectRoot = await findProjectRoot(deps, anchor);
      const chain = dirsRootToLeaf(anchor, projectRoot);
      const found: string[] = [];
      for (const chainDir of chain) {
        const candidates = agentsMdCandidatePaths(chainDir);
        if (candidates.every((candidate) => this.known.has(normalize(candidate)))) continue;
        for (const path of await findAgentsMdInDir(deps, chainDir)) {
          found.push(normalize(path));
        }
      }
      return found;
    } finally {
      lease.dispose();
    }
  }

  private async nearestExistingDir(fs: IHostFileSystem, path: string): Promise<string | undefined> {
    let current = path;
    for (;;) {
      const stat = await fs.stat(current).catch(() => undefined);
      if (stat?.isDirectory === true) return current;
      const parent = dirname(current);
      if (parent === current) {
        this.log.debug('agentsMdReminder probe found no existing anchor directory', { path });
        return undefined;
      }
      current = parent;
    }
  }
}

function hostPath(path: string, pathClass: 'posix' | 'win32'): string {
  return normalize(normalizeUserPath(path, pathClass));
}

function stringArg(args: unknown, key: string): string | undefined {
  if (typeof args !== 'object' || args === null) return undefined;
  const value = (args as Record<string, unknown>)[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function reminderText(paths: readonly string[]): string {
  return (
    'The following AGENTS.md file(s) apply to paths accessed by your recent tool call, but were not included in your system prompt:\n' +
    paths.map((path) => `- ${path}`).join('\n') +
    '\nRead them before making changes in those directories.'
  );
}
