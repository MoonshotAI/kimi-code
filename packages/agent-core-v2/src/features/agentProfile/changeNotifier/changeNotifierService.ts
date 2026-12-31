import { createHash } from 'node:crypto';

import { Disposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IHostEnvironment } from '#/os/interface/hostEnvironment';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentLoopService } from '#/agent/loop/loop';
import {
  extractAgentsMdPathsFromSystemPrompt,
  splitAgentsMdFiles,
  type LoadedAgentsMd,
} from '#/features/agentProfile/agent/context';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import {
  globalAgentsMdPaths,
  isGlobalAgentsMdPath,
} from '#/features/worktree/agent/workdirMoveReminder';

import {
  IAgentChangeNotifierService,
  type BeliefsSeed,
  type ReloadNotificationGuard,
} from './changeNotifier';
import {
  ChangeNotifierSnapshotEvent,
  changeNotifierSnapshotKey,
  type ChangeNotifierSnapshotState,
} from './changeNotifierOps';

export class AgentChangeNotifierService extends Disposable implements IAgentChangeNotifierService {
  declare readonly _serviceBrand: undefined;

  private muted = false;

  constructor(
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @IAgentStateService private readonly states: IAgentStateService,
    @IHostEnvironment private readonly localEnvironment: IHostEnvironment,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @ILogService private readonly log: ILogService,
  ) {
    super();
    this.states.contributeState(changeNotifierSnapshotKey);
  }

  private get snapshot(): ChangeNotifierSnapshotState {
    return this.states.get(changeNotifierSnapshotKey);
  }

  mute(): void {
    this.muted = true;
  }

  unmute(): void {
    this.muted = false;
  }

  prepareForReload(): ReloadNotificationGuard {
    this.mute();
    return {
      restoreAfterFailure: async () => {
        this.unmute();
        await this.notifyAllChanges().catch(() => undefined);
      },
    };
  }

  // Dynamic context is delivered by state reminders at step.starting; kept for reload callers.
  async notifyAllChanges(): Promise<void> {}

  async seedBeliefs(seed: BeliefsSeed): Promise<void> {
    if (this.scopeContext.agentId !== MAIN_AGENT_ID || this.muted) return;
    try {
      const files = hashAgentsMdContents(splitAgentsMdFiles(seed.agentsMd, seed.agentsMdPaths));
      await this.recordSnapshot({
        agentsMdHash: undefined,
        agentsMdFiles: files,
      });
    } catch (error) {
      this.log.warn('change notifier belief seeding failed', { error });
    }
  }

  async syncAgentsMdSnapshot(loaded: LoadedAgentsMd): Promise<void> {
    if (this.scopeContext.agentId !== MAIN_AGENT_ID) return;
    const globals = globalAgentsMdPaths(this.localEnvironment.homeDir, this.bootstrap.homeDir);
    const profileData = this.loop.data();
    const promptPaths =
      profileData.agentsMdPaths ?? extractAgentsMdPathsFromSystemPrompt(profileData.systemPrompt);
    const previousFiles =
      this.snapshot.agentsMdFiles ??
      hashAgentsMdContents(splitAgentsMdFiles(profileData.systemPrompt, promptPaths));
    const agentsMdFiles: Record<string, string> = {};
    for (const [path, fileHash] of Object.entries(previousFiles)) {
      if (isGlobalAgentsMdPath(path, globals)) {
        agentsMdFiles[path] = fileHash;
      }
    }
    for (const [path, content] of loaded.files) {
      if (!isGlobalAgentsMdPath(path, globals)) {
        agentsMdFiles[path] = hashText(content);
      }
    }
    await this.recordSnapshot({ agentsMdHash: undefined, agentsMdFiles });
  }

  private async recordSnapshot(patch: Partial<ChangeNotifierSnapshotState>): Promise<void> {
    const previous = this.snapshot;
    const next = { ...previous, ...patch };
    await this.dispatcher.dispatch(
      new ChangeNotifierSnapshotEvent({
        agentId: this.scopeContext.agentId,
        agentsMdHash: next.agentsMdHash ?? null,
        agentsMdFiles: next.agentsMdFiles !== undefined ? { ...next.agentsMdFiles } : null,
        skillsHash: next.skillsHash ?? null,
        subagentNames: next.subagentNames !== undefined ? [...next.subagentNames] : null,
        modelPool:
          next.modelPool !== undefined
            ? { ...next.modelPool, models: { ...next.modelPool.models } }
            : null,
        workspacePrimaryByWorkspace:
          next.workspacePrimaryByWorkspace !== undefined
            ? { ...next.workspacePrimaryByWorkspace }
            : null,
        workspaceAdditionalDirs:
          next.workspaceAdditionalDirs !== undefined ? [...next.workspaceAdditionalDirs] : null,
      }),
    );
  }
}

function hashText(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function hashAgentsMdContents(contents: ReadonlyMap<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [path, content] of contents) {
    result[path] = hashText(content);
  }
  return result;
}
