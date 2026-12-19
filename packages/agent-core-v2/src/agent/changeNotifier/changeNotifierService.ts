import { createHash } from 'node:crypto';

import { normalize } from 'pathe';

import { Disposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import { IConfigService } from '#/app/config/config';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IHostEnvironment } from '#/os/interface/hostEnvironment';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { IEventBus } from '#/app/event/eventBus';
import { ContextUndone } from '#/agent/undo/undoService';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import type {
  ContextInjectionContext,
  ContextInjectionResult,
} from '#/features/reminder/types';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import type { ProfileData } from '#/agent/profile/profile';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { IAgentEnvironmentBindingService } from '#/agent/environmentBinding/environmentBinding';
import { resolveEffectiveWorkspaceRoots, type EffectiveWorkspaceRoots } from '#/session/workspaceContext/workspaceRoots';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionProjectInfo } from '#/session/projectInfo/projectInfo';
import { ISessionInstructionsProvider } from '#/session/sessionInstructions/instructionsProvider';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import { formatModelSkill } from '#/features/skill/catalog/registry';
import type { SkillCatalog, SkillDefinition } from '#/features/skill/catalog/types';
import { isCompactionSummaryMessage } from '#/agent/contextMemory/compactionHandoff';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { ISessionAgentProfileCatalog } from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalog';
import {
  DEFAULT_AGENT_PROFILE_NAME,
  type AgentProfile,
  type AgentProfileContext,
} from '#/app/agentProfileCatalog/agentProfileCatalog';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import {
  extractAgentsMdPathsFromSystemPrompt,
  loadAgentsMdForRoots,
  splitAgentsMdFiles,
  type LoadedAgentsMd,
} from '#/agent/profile/context';
import {
  globalAgentsMdPaths,
  isGlobalAgentsMdPath,
} from '#/features/worktree/agent/workdirMoveReminder';
import { isToolActiveComposed } from '#/agent/toolPolicy/evaluate';
import { TOOLS_SECTION, type ToolsConfig } from '#/agent/toolPolicy/configSection';
import { ISessionToolPolicy } from '#/session/sessionToolPolicy/sessionToolPolicy';
import { ISessionToolPolicyGate } from '#/session/sessionToolPolicyGate/sessionToolPolicyGate';
import { workspaceRootKey } from '#/_base/utils/workdir-slug';

import {
  IAgentChangeNotifierService,
  type BeliefsSeed,
  type ReloadNotificationGuard,
  type SubagentChangesInput,
} from './changeNotifier';
import {
  ChangeNotifierSnapshotEvent,
  changeNotifierSnapshotKey,
  type ChangeNotifierSnapshotState,
} from './changeNotifierOps';

const AGENTS_MD_CHANGE_VARIANT = 'agents_md_change';
const SKILLS_CHANGE_VARIANT = 'skills_change';
const SUBAGENTS_CHANGE_VARIANT = 'subagents_change';
const WORKSPACE_DIRS_CHANGE_VARIANT = 'workspace_dirs_change';

const SKILL_LISTING_MARKER = 'DISREGARD any earlier skill listings';
const RESTORED_CHANGES_VARIANT = 'restored_changes';

interface AgentsMdChanges {
  readonly modified: readonly string[];
  readonly deleted: readonly string[];
  readonly added: readonly string[];
}

interface SkillsChangeSnapshotEntry {
  readonly name: string;
  readonly workspaceDir?: string;
  readonly hash: string;
}

interface SkillsChangeDisclosure {
  readonly kind: 'skills_change';
  readonly scope?: 'full' | 'delta';
  readonly hash: string;
  readonly skills?: Readonly<Record<string, SkillsChangeSnapshotEntry>>;
}

interface ProjectPrimaryChange {
  readonly workspaceId: string;
  readonly from: string;
  readonly to: string;
}

interface ProjectDirsChanges {
  readonly primary: readonly ProjectPrimaryChange[];
  readonly added: readonly string[];
  readonly removed: readonly string[];
}

export class AgentChangeNotifierService extends Disposable implements IAgentChangeNotifierService {
  declare readonly _serviceBrand: undefined;

  private muted = false;
  private restoredChangesPending = false;
  private workspaceDirsNotificationTail: Promise<void> = Promise.resolve();

  private legacySubagentBaseline:
    | {
        readonly names: readonly string[];
        readonly profiles: Readonly<Record<string, string>>;
      }
    | undefined;

  constructor(
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentLoopService private readonly profile: IAgentLoopService,
    @ISessionSkillCatalog private readonly skillCatalog: ISessionSkillCatalog,
    @ISessionAgentProfileCatalog private readonly agentCatalog: ISessionAgentProfileCatalog,
    @IAgentReminderService private readonly reminder: IAgentReminderService,
    @IAgentStateService private readonly states: IAgentStateService,
    @IAgentEnvironmentService private readonly environment: IAgentEnvironmentService,
    @IAgentEnvironmentBindingService private readonly environmentBinding: IAgentEnvironmentBindingService,
    @IHostFileSystem private readonly localFs: IHostFileSystem,
    @IHostEnvironment private readonly localEnvironment: IHostEnvironment,
    @IConfigService private readonly config: IConfigService,
    @ISessionContext private readonly sessionContext: ISessionContext,
    @ISessionProjectInfo private readonly projectInfo: ISessionProjectInfo,
    @ISessionInstructionsProvider private readonly instructions: ISessionInstructionsProvider,
    @ISessionToolPolicy private readonly sessionToolPolicy: ISessionToolPolicy,
    @ISessionToolPolicyGate private readonly toolPolicyGate: ISessionToolPolicyGate,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IEventBus private readonly eventBus: IEventBus,
    @ILogService private readonly log: ILogService,
  ) {
    super();
    this.states.contributeState(changeNotifierSnapshotKey);
    this._register(
      this.dispatcher.afterRestore('changeNotifier', () => {
        this.armRestoredChangesCheck();
      }),
    );
    this._register(
      this.eventBus.subscribe(ContextUndone, (event) => {
        if (event.agentId === this.scopeContext.agentId) this.armRestoredChangesCheck();
      }),
    );
    this._register(
      this.reminder.register(RESTORED_CHANGES_VARIANT, async () => {
        if (!this.restoredChangesPending) return undefined;
        this.restoredChangesPending = false;
        await this.notifyAllChanges();
        return undefined;
      }),
    );
    if (this.scopeContext.agentId === MAIN_AGENT_ID) {
      this._register(
        this.reminder.register<SkillsChangeDisclosure>(
          SKILLS_CHANGE_VARIANT,
          (context) => this.provideSkillsChangeReminder(context),
        ),
      );
    }
    this._register(
      this.instructions.onDidChange(() => {
        void this.notifyAgentsMdChanges();
      }),
    );
    this._register(
      this.agentCatalog.onDidChange(() => {
        void this.notifySubagentChanges();
      }),
    );
    this._register(
      this.projectInfo.onDidChange(() => {
        void this.notifyWorkspaceDirsChanges();
      }),
    );
    void this.agentCatalog.ready
      .then(() => {
        if (this.scopeContext.agentId !== MAIN_AGENT_ID) return;
        if (this.snapshot.subagentNames !== undefined) return;
        const profiles = this.agentCatalog.list();
        this.legacySubagentBaseline = {
          names: profiles.map((profile) => profile.name),
          profiles: hashSubagentProfiles(profiles),
        };
      })
      .catch((error: unknown) => {
        this.log.warn('subagent baseline seeding failed', { error });
      });
  }

  private armRestoredChangesCheck(): void {
    this.restoredChangesPending =
      this.scopeContext.agentId === MAIN_AGENT_ID && this.profile.data().profileName !== undefined;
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
    const previousSubagentNames = this.agentCatalog.list().map((profile) => profile.name);
    this.mute();
    return {
      previousSubagentNames,
      restoreAfterFailure: async () => {
        this.unmute();
        await this.notifyAllChanges().catch(() => undefined);
      },
    };
  }

  async notifyAllChanges(input?: SubagentChangesInput): Promise<void> {
    await this.notifyAgentsMdChanges();
    await this.notifySubagentChanges(input);
    await this.notifyWorkspaceDirsChanges();
  }

  async notifyAgentsMdChanges(): Promise<void> {
    if (this.scopeContext.agentId !== MAIN_AGENT_ID || this.muted) return;
    try {
      const profileData = this.profile.data();
      if (profileData.profileName === undefined) return;
      const lease = this.environment.acquire(['fs']);
      let fresh: LoadedAgentsMd;
      try {
        fresh = await loadAgentsMdForRoots(
          { fs: lease.environment.fs!, homeDir: this.localEnvironment.homeDir },
          this.bootstrap.homeDir,
          [this.environment.workspaceRoots().workDir],
          this.localFs,
        );
      } finally {
        lease.dispose();
      }
      const contents = fresh.files;
      const hash = hashText(`${fresh.paths.join('\n')}\n\n${fresh.content}`);
      const snapshot = this.snapshot;
      if (snapshot.agentsMdHash === hash || this.muted) return;
      const currentFiles = hashAgentsMdContents(contents);
      await this.recordSnapshot({ agentsMdHash: hash, agentsMdFiles: currentFiles });
      const changes =
        snapshot.agentsMdFiles !== undefined
          ? classifyAgainstBeliefs(snapshot.agentsMdFiles, fresh.paths, currentFiles)
          : classifyAgentsMdChanges(
              profileData.systemPrompt,
              profileData.agentsMdPaths ?? [],
              fresh.paths,
              contents,
            );
      if (changes.modified.length + changes.deleted.length + changes.added.length === 0) return;
      this.reminder.notify(agentsMdChangeText(changes), { variant: AGENTS_MD_CHANGE_VARIANT });
    } catch (error) {
      this.log.warn('agents.md change notification failed', { error });
    }
  }

  private async provideSkillsChangeReminder(
    context: ContextInjectionContext<SkillsChangeDisclosure>,
  ): Promise<ContextInjectionResult<SkillsChangeDisclosure> | undefined> {
    if (this.scopeContext.agentId !== MAIN_AGENT_ID || this.muted) return undefined;
    try {
      const profileData = this.profile.data();
      if (profileData.profileName === undefined) return undefined;
      await this.skillCatalog.ready;
      if (this.muted) return undefined;
      const catalog = this.skillCatalog.catalog;
      const listing = catalog.getModelSkillListing();
      const hash = hashText(listing);
      const hasFullBaseline = hasFullSkillsBaseline(this.profile.history());
      const previous =
        context.lastDisclosure?.kind === SKILLS_CHANGE_VARIANT ? context.lastDisclosure : undefined;
      const baselineHash = previous?.hash ?? this.snapshot.skillsHash;
      if (hasFullBaseline && baselineHash === hash) return undefined;
      const skills = modelSkillEntries(catalog);
      const snapshot = modelSkillSnapshot(skills);
      if (hasFullBaseline && previous?.skills !== undefined) {
        const delta = skillsChangeDeltaText(previous.skills, skills);
        if (delta === undefined) return undefined;
        return {
          content: delta,
          disclosure: { kind: SKILLS_CHANGE_VARIANT, scope: 'delta', hash, skills: snapshot },
        };
      }
      if (
        previous === undefined &&
        (baselineHash === hash ||
          (baselineHash === undefined && promptCoversSkillListing(profileData.systemPrompt, listing)))
      ) {
        return undefined;
      }
      return {
        content: skillsChangeText(listing),
        disclosure: { kind: SKILLS_CHANGE_VARIANT, scope: 'full', hash, skills: snapshot },
      };
    } catch (error) {
      context.signal?.throwIfAborted();
      this.log.warn('skill change notification failed', { error });
      return undefined;
    }
  }

  private toolActiveForBoundProfile(profileData: ProfileData, name: string): boolean {
    if (profileData.profileName === undefined) return false;
    return isToolActiveComposed(
      {
        workspaceDisabledTools: this.toolPolicyGate.disabledTools,
        profile: {
          tools: profileData.activeToolNames,
          disallowedTools: profileData.disallowedTools,
        },
        global: this.config.get<ToolsConfig>(TOOLS_SECTION),
        sessionDisabledTools: this.sessionToolPolicy.disabledTools(),
      },
      name,
    );
  }

  private boundExplicitAllowlist(profileData: ProfileData): readonly string[] | undefined {
    if (profileData.profileName === undefined || profileData.profileName === DEFAULT_AGENT_PROFILE_NAME) {
      return undefined;
    }
    const declared = profileData.subagents;
    if (declared === undefined || (declared.length === 1 && declared[0] === '*')) return undefined;
    return declared;
  }

  async notifySubagentChanges(input?: SubagentChangesInput): Promise<void> {
    if (this.scopeContext.agentId !== MAIN_AGENT_ID || this.muted) return;
    try {
      const profileData = this.profile.data();
      if (profileData.profileName === undefined) return;
      await this.agentCatalog.ready;
      const currentProfileList = this.agentCatalog.list();
      const currentProfiles = currentProfileList.map((profile) => profile.name);
      const currentHashes = hashSubagentProfiles(currentProfileList);
      const snapshot = this.snapshot;
      const namesUnchanged =
        snapshot.subagentNames !== undefined &&
        sameStringSet(currentProfiles, snapshot.subagentNames);
      if (namesUnchanged && snapshot.subagentProfiles === undefined) {
        await this.recordSnapshot({ subagentProfiles: currentHashes });
        return;
      }
      if (
        namesUnchanged &&
        snapshot.subagentProfiles !== undefined &&
        sameProfileHashes(currentHashes, snapshot.subagentProfiles)
      ) {
        return;
      }
      if (this.muted) return;
      const baseProfiles =
        snapshot.subagentNames ??
        input?.previousSubagentNames ??
        this.legacySubagentBaseline?.names ??
        currentProfiles;
      const baseHashes = snapshot.subagentProfiles ?? this.legacySubagentBaseline?.profiles;
      const profilesAdded = difference(currentProfiles, baseProfiles).map((name) => {
        const profile = currentProfileList.find((candidate) => candidate.name === name);
        return { name, description: profile?.description, whenToUse: profile?.whenToUse };
      });
      const profilesRemoved = difference(baseProfiles, currentProfiles);
      const profilesUpdated = currentProfileList
        .filter(
          (profile) =>
            baseProfiles.includes(profile.name) &&
            baseHashes?.[profile.name] !== undefined &&
            baseHashes[profile.name] !== currentHashes[profile.name],
        )
        .map((profile) => ({
          name: profile.name,
          description: profile.description,
          whenToUse: profile.whenToUse,
        }));
      const allowlist = this.boundExplicitAllowlist(profileData);
      const isVisible = (name: string): boolean =>
        allowlist === undefined || allowlist.includes(name);
      const visibleAdded = profilesAdded.filter((profile) => isVisible(profile.name));
      const visibleRemoved = profilesRemoved.filter(isVisible);
      const visibleUpdated = profilesUpdated.filter((profile) => isVisible(profile.name));
      await this.recordSnapshot({
        subagentNames: currentProfiles,
        subagentProfiles: currentHashes,
      });
      if (visibleAdded.length + visibleRemoved.length + visibleUpdated.length === 0) {
        return;
      }
      if (
        !this.toolActiveForBoundProfile(profileData, 'Agent') &&
        !this.toolActiveForBoundProfile(profileData, 'AgentSwarm')
      ) {
        return;
      }
      this.reminder.notify(
        subagentsChangeText({
          profilesAdded: visibleAdded,
          profilesRemoved: visibleRemoved,
          profilesUpdated: visibleUpdated,
        }),
        { variant: SUBAGENTS_CHANGE_VARIANT },
      );
    } catch (error) {
      this.log.warn('subagent change notification failed', { error });
    }
  }

  notifyWorkspaceDirsChanges(): Promise<void> {
    return this.enqueueWorkspaceDirsNotification(() => this.notifyWorkspaceDirsChangesNow());
  }

  private enqueueWorkspaceDirsNotification<T>(work: () => Promise<T>): Promise<T> {
    const run = this.workspaceDirsNotificationTail.then(work, work);
    this.workspaceDirsNotificationTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async notifyWorkspaceDirsChangesNow(): Promise<void> {
    if (this.scopeContext.agentId !== MAIN_AGENT_ID || this.muted) return;
    try {
      await this.projectInfo.ready;
      if (this.muted) return;
      const primaryByWorkspace = { ...this.projectInfo.primaryByWorkspace };
      const additionalDirs = [...this.projectInfo.additionalDirs];
      const snapshot = this.snapshot;
      if (
        samePrimarySnapshot(snapshot.workspacePrimaryByWorkspace, primaryByWorkspace) &&
        sameDirectorySnapshot(snapshot.workspaceAdditionalDirs, additionalDirs)
      ) {
        return;
      }
      if (this.muted) return;
      await this.recordSnapshot({
        workspacePrimaryByWorkspace: primaryByWorkspace,
        workspaceAdditionalDirs: additionalDirs,
      });
      if (this.muted) {
        await this.recordSnapshot({
          workspacePrimaryByWorkspace: snapshot.workspacePrimaryByWorkspace,
          workspaceAdditionalDirs: snapshot.workspaceAdditionalDirs,
        });
        return;
      }
      if (
        snapshot.workspacePrimaryByWorkspace === undefined &&
        snapshot.workspaceAdditionalDirs === undefined
      ) {
        return;
      }
      const changes = diffProjectDirs(
        snapshot.workspacePrimaryByWorkspace ?? {},
        snapshot.workspaceAdditionalDirs ?? [],
        primaryByWorkspace,
        additionalDirs,
      );
      if (changes.primary.length + changes.added.length + changes.removed.length === 0) return;
      let host;
      try {
        host = this.environment.inspect().host;
      } catch {
        host = undefined;
      }
      const binding = this.environmentBinding.current;
      const roots = resolveEffectiveWorkspaceRoots(
        this.sessionContext,
        binding,
        this.projectInfo,
        host,
      );
      this.reminder.notify(
        projectDirsChangeText(changes, roots, this.sessionContext.workspaceId, binding.cwd !== undefined),
        { variant: WORKSPACE_DIRS_CHANGE_VARIANT },
      );
    } catch (error) {
      this.log.warn('workspace directory change notification failed', { error });
    }
  }

  seedBeliefs(seed: BeliefsSeed): Promise<void> {
    if (this.scopeContext.agentId !== MAIN_AGENT_ID) return Promise.resolve();
    return this.enqueueWorkspaceDirsNotification(() => this.seedBeliefsNow(seed));
  }

  async syncAgentsMdSnapshot(loaded: LoadedAgentsMd): Promise<void> {
    if (this.scopeContext.agentId !== MAIN_AGENT_ID) return;
    const globals = globalAgentsMdPaths(this.localEnvironment.homeDir, this.bootstrap.homeDir);
    const profileData = this.profile.data();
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

  private async seedBeliefsNow(seed: BeliefsSeed): Promise<void> {
    try {
      await this.projectInfo.ready;
      const files = hashAgentsMdContents(splitAgentsMdFiles(seed.agentsMd, seed.agentsMdPaths));
      const snapshot = this.snapshot;
      const subagentProfiles = this.agentCatalog.list();
      await this.recordSnapshot({
        agentsMdHash: undefined,
        agentsMdFiles: files,
        skillsHash: hashText(seed.skillsListing),
        subagentNames: subagentProfiles.map((profile) => profile.name),
        subagentProfiles: hashSubagentProfiles(subagentProfiles),
        workspacePrimaryByWorkspace:
          snapshot.workspacePrimaryByWorkspace ?? { ...this.projectInfo.primaryByWorkspace },
        workspaceAdditionalDirs:
          snapshot.workspaceAdditionalDirs ?? [...this.projectInfo.additionalDirs],
      });
    } catch (error) {
      this.log.warn('change notifier belief seeding failed', { error });
    }
  }

  private async recordSnapshot(patch: Partial<ChangeNotifierSnapshotState>): Promise<void> {
    const next = { ...this.snapshot, ...patch };
    await this.dispatcher.dispatch(
      new ChangeNotifierSnapshotEvent({
        agentId: this.scopeContext.agentId,
        agentsMdHash: next.agentsMdHash ?? null,
        agentsMdFiles: next.agentsMdFiles !== undefined ? { ...next.agentsMdFiles } : null,
        skillsHash: next.skillsHash ?? null,
        subagentNames: next.subagentNames !== undefined ? [...next.subagentNames] : null,
        subagentProfiles:
          next.subagentProfiles !== undefined ? { ...next.subagentProfiles } : null,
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

function difference(left: readonly string[], right: readonly string[]): string[] {
  const rightSet = new Set(right);
  return left.filter((item) => !rightSet.has(item));
}

function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((item) => right.includes(item));
}

const PROFILE_FINGERPRINT_CONTEXT: AgentProfileContext = new Proxy(
  {},
  {
    get: (_target, key) => `$<${String(key)}>$`,
  },
);

function profilePromptFingerprint(profile: AgentProfile): string {
  if (typeof profile.systemPrompt !== 'function') return '';
  try {
    return profile.systemPrompt(PROFILE_FINGERPRINT_CONTEXT);
  } catch (error) {
    return `error:${error instanceof Error ? error.message : String(error)}`;
  }
}

function hashSubagentProfiles(profiles: readonly AgentProfile[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const profile of profiles) {
    result[profile.name] = hashText(
      JSON.stringify({
        description: profile.description ?? null,
        whenToUse: profile.whenToUse ?? null,
        tools: profile.tools ?? null,
        disallowedTools: profile.disallowedTools ?? null,
        subagents: profile.subagents ?? null,
        prompt: profilePromptFingerprint(profile),
      }),
    );
  }
  return result;
}

function sameProfileHashes(
  current: Readonly<Record<string, string>>,
  previous: Readonly<Record<string, string>>,
): boolean {
  const currentNames = Object.keys(current);
  const previousNames = Object.keys(previous);
  return (
    currentNames.length === previousNames.length &&
    currentNames.every((name) => current[name] === previous[name])
  );
}

function hashAgentsMdContents(contents: ReadonlyMap<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [path, content] of contents) {
    result[path] = hashText(content);
  }
  return result;
}

function classifyAgainstBeliefs(
  beliefs: Readonly<Record<string, string>>,
  currentPaths: readonly string[],
  currentFiles: Readonly<Record<string, string>>,
): AgentsMdChanges {
  const current = new Set(currentPaths.map(normalize));
  const beliefPaths = new Set(Object.keys(beliefs));
  const deleted = [...beliefPaths].filter((path) => !current.has(path));
  const added = [...current].filter((path) => !beliefPaths.has(path));
  const modified: string[] = [];
  for (const path of current) {
    if (!beliefPaths.has(path)) continue;
    const currentHash = currentFiles[path];
    if (currentHash === undefined) continue;
    if (beliefs[path] !== currentHash) modified.push(path);
  }
  return { modified, deleted, added };
}

function classifyAgentsMdChanges(
  systemPrompt: string,
  previousPaths: readonly string[],
  currentPaths: readonly string[],
  contents: ReadonlyMap<string, string>,
): AgentsMdChanges {
  const previous = new Set(previousPaths.map(normalize));
  const current = new Set(currentPaths.map(normalize));
  const deleted = [...previous].filter((path) => !current.has(path));
  const added = [...current].filter((path) => !previous.has(path));
  const modified: string[] = [];
  for (const path of current) {
    if (!previous.has(path)) continue;
    const content = contents.get(path);
    if (content === undefined) continue;
    const injected = `<!-- From: ${path} -->\n${content}`;
    if (systemPrompt.includes(`${injected}\n\n`) || systemPrompt.endsWith(injected)) continue;
    modified.push(path);
  }
  return { modified, deleted, added };
}

function agentsMdChangeText(changes: AgentsMdChanges): string {
  const sections: string[] = [];
  if (changes.modified.length + changes.deleted.length > 0) {
    const stale = new Set(changes.deleted);
    sections.push(
      'The AGENTS.md instruction file(s) below changed on disk after they were injected into the system prompt:\n' +
        [...changes.modified, ...changes.deleted]
          .map((path) => `- ${path}${stale.has(path) ? ' (deleted)' : ''}`)
          .join('\n') +
        '\nRead the current file(s) and follow the latest contents; the copies injected in the system prompt are stale.',
    );
  }
  if (changes.added.length > 0) {
    sections.push(
      'The following AGENTS.md file(s) exist in your workspace but were not included in your system prompt:\n' +
        changes.added.map((path) => `- ${path}`).join('\n') +
        '\nRead them before making changes in those directories.',
    );
  }
  return sections.join('\n\n');
}

function skillsChangeText(listing: string): string {
  if (listing === '') {
    return 'The skill catalog changed since your system prompt was rendered; no skills are currently available.';
  }
  return `The skill catalog changed since your system prompt was rendered; the listing below replaces it.\n\n${listing}`;
}

function promptCoversSkillListing(systemPrompt: string, listing: string): boolean {
  if (listing === '') return !systemPrompt.includes(SKILL_LISTING_MARKER);
  return systemPrompt.includes(`${listing}\n\n`) || systemPrompt.endsWith(listing);
}

function hasFullSkillsBaseline(history: readonly ContextMessage[]): boolean {
  let summaryIndex = -1;
  let fullIndex = -1;
  history.forEach((message, index) => {
    if (isCompactionSummaryMessage(message)) summaryIndex = index;
    if (
      message.origin?.kind === 'injection' &&
      message.origin.variant === SKILLS_CHANGE_VARIANT &&
      (message.origin.disclosure as SkillsChangeDisclosure | undefined)?.scope === 'full'
    ) {
      fullIndex = index;
    }
  });
  return summaryIndex < 0 || fullIndex > summaryIndex;
}

function modelSkillEntries(
  catalog: SkillCatalog,
): Map<string, { readonly skill: SkillDefinition; readonly block: string }> {
  const entries = new Map<string, { readonly skill: SkillDefinition; readonly block: string }>();
  for (const skill of catalog.listInvocableSkills()) {
    if (skill.metadata.isSubSkill === true) continue;
    entries.set(skill.path, { skill, block: formatModelSkill(skill).join('\n') });
  }
  return entries;
}

function modelSkillSnapshot(
  entries: ReadonlyMap<string, { readonly skill: SkillDefinition; readonly block: string }>,
): Record<string, SkillsChangeSnapshotEntry> {
  return Object.fromEntries(
    [...entries].map(([path, { skill, block }]) => [
      path,
      {
        name: skill.name,
        ...(skill.workspaceDir === undefined ? {} : { workspaceDir: skill.workspaceDir }),
        hash: hashText(block),
      },
    ]),
  );
}

function skillsChangeDeltaText(
  previous: Readonly<Record<string, SkillsChangeSnapshotEntry>>,
  current: ReadonlyMap<string, { readonly skill: SkillDefinition; readonly block: string }>,
): string | undefined {
  const added: Array<{ readonly name: string; readonly workspaceDir?: string; readonly hash: string; readonly block: string }> = [];
  const updated: string[] = [];
  const removed: SkillsChangeSnapshotEntry[] = [];
  for (const [path, { skill, block }] of current) {
    const hash = hashText(block);
    const before = previous[path];
    if (before === undefined) {
      added.push({ name: skill.name, workspaceDir: skill.workspaceDir, hash, block });
    } else if (before.name !== skill.name) {
      removed.push(before);
      added.push({ name: skill.name, workspaceDir: skill.workspaceDir, hash, block });
    } else if (before.hash !== hash) {
      updated.push(block);
    }
  }
  for (const [path, before] of Object.entries(previous)) {
    if (!current.has(path)) removed.push(before);
  }
  const addedBlocks: string[] = [];
  for (const entry of added) {
    const relocatedIndex = removed.findIndex(
      (candidate) => candidate.name === entry.name && candidate.workspaceDir === entry.workspaceDir,
    );
    if (relocatedIndex < 0) {
      addedBlocks.push(entry.block);
      continue;
    }
    const [relocated] = removed.splice(relocatedIndex, 1);
    if (relocated!.hash !== entry.hash) updated.push(entry.block);
  }
  if (addedBlocks.length + updated.length + removed.length === 0) return undefined;
  const sections = [
    current.size === 0
      ? 'The following skills were removed; no skills are currently available:'
      : 'The following skills were added, updated, or removed (all other skills remain unchanged):',
  ];
  if (addedBlocks.length > 0) sections.push(`Added:\n${addedBlocks.join('\n')}`);
  if (updated.length > 0) sections.push(`Updated:\n${updated.join('\n')}`);
  if (removed.length > 0) sections.push(`Removed:\n${removed.map(formatRemovedSkill).join('\n')}`);
  return sections.join('\n\n');
}

function formatRemovedSkill(entry: SkillsChangeSnapshotEntry): string {
  return entry.workspaceDir === undefined
    ? `- ${entry.name}`
    : `- ${entry.name}\n  Workspace: ${entry.workspaceDir}`;
}

function addedProfileLabel(profile: {
  readonly name: string;
  readonly description?: string;
  readonly whenToUse?: string;
}): string {
  const details = [profile.description, profile.whenToUse].filter(
    (part): part is string => part !== undefined && part.length > 0,
  );
  return details.length === 0 ? profile.name : `${profile.name} (${details.join('; ')})`;
}

function subagentsChangeText(diff: {
  readonly profilesAdded: readonly {
    readonly name: string;
    readonly description?: string;
    readonly whenToUse?: string;
  }[];
  readonly profilesRemoved: readonly string[];
  readonly profilesUpdated?: readonly {
    readonly name: string;
    readonly description?: string;
    readonly whenToUse?: string;
  }[];
}): string {
  const lines = ['The available subagent profiles changed:'];
  if (diff.profilesAdded.length > 0) {
    lines.push(`- Profiles added: ${diff.profilesAdded.map(addedProfileLabel).join(', ')}`);
  }
  if (diff.profilesRemoved.length > 0) {
    lines.push(`- Profiles removed: ${diff.profilesRemoved.join(', ')}`);
  }
  if (diff.profilesUpdated !== undefined && diff.profilesUpdated.length > 0) {
    lines.push(`- Profiles updated: ${diff.profilesUpdated.map(addedProfileLabel).join(', ')}`);
  }
  lines.push('You can use them right away — the Agent tool validates subagent_type against the live catalog.');
  if (diff.profilesUpdated !== undefined && diff.profilesUpdated.length > 0) {
    lines.push(
      'For updated profiles, follow the latest details above over any older descriptions in the frozen Agent tool schema; newly spawned subagents use the updated definitions.',
    );
  }
  return lines.join('\n');
}

function samePrimarySnapshot(
  previous: Readonly<Record<string, string>> | undefined,
  current: Readonly<Record<string, string>>,
): boolean {
  if (previous === undefined) return false;
  const previousIds = Object.keys(previous);
  const currentIds = Object.keys(current);
  return (
    previousIds.length === currentIds.length &&
    previousIds.every((id) => {
      const before = previous[id];
      const after = current[id];
      return (
        before !== undefined &&
        after !== undefined &&
        workspaceRootKey(before) === workspaceRootKey(after)
      );
    })
  );
}

function sameDirectorySnapshot(
  previous: readonly string[] | undefined,
  current: readonly string[],
): boolean {
  if (previous === undefined) return false;
  const before = directoryKeys(previous);
  const after = directoryKeys(current);
  return before.size === after.size && [...before].every((path) => after.has(path));
}

function directoryKeys(dirs: readonly string[]): Set<string> {
  return new Set(dirs.map((dir) => workspaceRootKey(dir)));
}

function directoryDifference(
  left: readonly string[],
  right: readonly string[],
  excluded: ReadonlySet<string>,
): string[] {
  const rightKeys = directoryKeys(right);
  const seen = new Set<string>();
  return left.filter((dir) => {
    const key = workspaceRootKey(dir);
    if (rightKeys.has(key) || excluded.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function diffProjectDirs(
  previousPrimary: Readonly<Record<string, string>>,
  previousDirs: readonly string[],
  currentPrimary: Readonly<Record<string, string>>,
  currentDirs: readonly string[],
): ProjectDirsChanges {
  const primary: ProjectPrimaryChange[] = [];
  for (const workspaceId of Object.keys(currentPrimary).toSorted()) {
    const from = previousPrimary[workspaceId];
    const to = currentPrimary[workspaceId];
    if (from === undefined || to === undefined) continue;
    if (workspaceRootKey(from) !== workspaceRootKey(to)) {
      primary.push({ workspaceId, from, to });
    }
  }
  const primaryPaths = new Set(
    primary.flatMap((change) => [workspaceRootKey(change.from), workspaceRootKey(change.to)]),
  );
  return {
    primary,
    added: directoryDifference(currentDirs, previousDirs, primaryPaths),
    removed: directoryDifference(previousDirs, currentDirs, primaryPaths),
  };
}

function projectDirsChangeText(
  changes: ProjectDirsChanges,
  roots: EffectiveWorkspaceRoots,
  workspaceId: string,
  explicitCwd: boolean,
): string {
  const lines = ['Project directory configuration changed.'];
  for (const change of changes.primary) {
    lines.push(
      `Primary directory for project ${change.workspaceId}: ${change.from} -> ${change.to}.`,
    );
  }
  if (changes.added.length > 0) lines.push(`Added directories: ${changes.added.join(', ')}.`);
  if (changes.removed.length > 0) {
    lines.push(`Removed directories: ${changes.removed.join(', ')}.`);
  }
  const primaryChange = changes.primary.find((change) => change.workspaceId === workspaceId);
  if (roots.followsPrimary && primaryChange !== undefined) {
    lines.push(`Default working directory: ${primaryChange.from} -> ${primaryChange.to}.`);
  } else if (explicitCwd) {
    lines.push(`Explicit session cwd remains ${roots.workDir}.`);
  } else {
    lines.push(`Default working directory: ${roots.workDir}.`);
  }
  lines.push(`Effective directories: ${[roots.workDir, ...roots.additionalDirs].join(', ')}.`);
  lines.push(
    'The updated directory set is already effective for subsequent tool calls and supersedes earlier directory information.',
  );
  return lines.join('\n');
}
