import {
  MAIN_AGENT_ID,
  type KimiProjectMeta,
  type ProjectActivity,
  type PendingProjectMessage as CorePendingProjectMessage,
  type ProjectFileEntry,
  type ProjectFolderEntry as CoreProjectFolderEntry,
  type ProjectMemoryEntry,
  type ProjectMessageRecord,
  type ProjectModelFallback as CoreProjectModelFallback,
  type ProjectRoleAccess as CoreProjectRoleAccess,
  type ProjectOutcomeEntry as CoreProjectOutcomeEntry,
  type ProjectOutputEntry,
  type ProjectPinEntry,
  type ProjectRoleEntry,
  type ProjectSnapshot,
  type ProjectThreadCounts as CoreProjectThreadCounts,
  type ProjectThreadPullRequestSummary,
  type ProjectThreadRecord,
  type ProjectUsage as CoreProjectUsage,
  type ProjectDailyUsageReport as CoreProjectDailyUsageReport,
  type RoleFieldChange as CoreRoleFieldChange,
  type ThreadModelSwitch as CoreThreadModelSwitch,
  type ThreadTurnEnd as CoreThreadTurnEnd,
  type ThreadUsage as CoreThreadUsage,
  type ThreadWaitReason as CoreThreadWaitReason,
  type ThreadWorkspace as CoreThreadWorkspace,
} from '@moonshot-ai/agent-core-v2';

import type {
  PendingProjectMessage,
  ProjectDetail,
  ProjectFile,
  ProjectFolderEntry,
  ProjectMemoryEntry as WireProjectMemoryEntry,
  ProjectMessageReport,
  ProjectModelFallback,
  ProjectOutcomeEntry,
  ProjectOutput,
  ProjectPin,
  ProjectRole,
  ProjectRoleAccess,
  ProjectSummary,
  ProjectThread,
  ProjectThreadCounts,
  ProjectUsage,
  ProjectDailyUsage,
  RoleFieldChange,
  ThreadBrowserState,
  ThreadModelSwitch,
  ThreadPermissionMode,
  ThreadTurnEnd,
  ThreadUsage,
  ThreadWaitReason,
  ThreadWorkspace,
} from '../../protocol/rest-project';

function iso(at: number): string {
  return new Date(at).toISOString();
}

function optional<T, R>(value: T | undefined, convert: (value: T) => R): R | undefined {
  return value === undefined ? undefined : convert(value);
}

export function toWireProjectFile(file: ProjectFileEntry): ProjectFile {
  return {
    id: file.id,
    kind: file.kind,
    name: file.name,
    path: file.path,
    content: file.content,
    size: file.size,
    mime_type: file.mimeType,
    note: file.note,
    missing: file.missing,
    child_count: file.childCount,
    created_at: iso(file.createdAt),
    updated_at: iso(file.updatedAt),
  };
}

export function toWireProjectFolderEntry(entry: CoreProjectFolderEntry): ProjectFolderEntry {
  return {
    name: entry.name,
    path: entry.path,
    is_directory: entry.isDirectory,
    size: entry.size,
    mime_type: entry.mimeType,
    child_count: entry.childCount,
    updated_at: iso(entry.updatedAt),
  };
}

function toWireProjectOutput(output: ProjectOutputEntry): ProjectOutput {
  return {
    id: output.id,
    name: output.name,
    path: output.path,
    size: output.size,
    mime_type: output.mimeType,
    thread_id: output.threadId,
    updated_at: iso(output.updatedAt),
  };
}

function toWireProjectOutcome(entry: CoreProjectOutcomeEntry): ProjectOutcomeEntry {
  return {
    id: entry.id,
    name: entry.name,
    path: entry.path,
    kind: entry.kind,
    note: entry.note,
    thread_id: entry.by === MAIN_AGENT_ID ? undefined : entry.by,
    added_at: iso(entry.addedAt),
    replaced_at: optional(entry.replacedAt, iso),
    copied_from: entry.copiedFrom,
    written_as_text: entry.writtenAsText,
    file_count: entry.fileCount,
    size: entry.size,
    mime_type: entry.mimeType,
    child_count: entry.childCount,
  };
}

function toWireProjectPin(pin: ProjectPinEntry): ProjectPin {
  return {
    id: pin.id,
    name: pin.name,
    path: pin.path,
    kind: pin.kind,
    note: pin.note,
    thread_id: pin.threadId,
    pinned_at: iso(pin.pinnedAt),
    size: pin.size,
    mime_type: pin.mimeType,
    child_count: pin.childCount,
    missing: pin.missing === true ? true : undefined,
  };
}

export function toWireProjectMemory(entry: ProjectMemoryEntry): WireProjectMemoryEntry {
  return {
    file: entry.file,
    is_index: entry.isIndex,
    size: entry.size,
    updated_at: iso(entry.updatedAt),
    content: entry.content,
  };
}

function toWireRoleAccess(access: CoreProjectRoleAccess): ProjectRoleAccess {
  return {
    off: [...access.off],
    ...(access.offTools === undefined || access.offTools.length === 0 ? {} : { off_tools: [...access.offTools] }),
    servers: Object.fromEntries(
      Object.entries(access.servers).map(([name, choice]) => [name, typeof choice === 'string' ? choice : [...choice]]),
    ),
    new_servers: access.newServers,
  };
}

export function fromWireRoleAccess(access: ProjectRoleAccess): CoreProjectRoleAccess {
  return {
    off: access.off,
    ...(access.off_tools === undefined ? {} : { offTools: access.off_tools }),
    servers: access.servers,
    newServers: access.new_servers,
  };
}

export function toWireProjectRole(role: ProjectRoleEntry): ProjectRole {
  return {
    id: role.id,
    name: role.name,
    file: role.file,
    description: role.description,
    when_to_use: role.whenToUse,
    icon: role.icon,
    color: role.color,
    tools: role.tools === undefined ? undefined : [...role.tools],
    disallowed_tools: role.disallowedTools === undefined ? undefined : [...role.disallowedTools],
    models: role.models.map((entry) => ({ ...entry })),
    model: role.model,
    thinking: role.thinking,
    access: role.access === undefined ? undefined : toWireRoleAccess(role.access),
    access_unreadable: role.accessUnreadable,
    prompt: role.prompt,
    raw: role.raw,
    updated_at: iso(role.updatedAt),
  };
}

export function toWireRoleFieldChange(change: CoreRoleFieldChange): RoleFieldChange {
  return {
    field: change.field === 'whenToUse' ? 'when_to_use' : change.field,
    before: change.before,
    after: change.after,
  };
}

function toWireThreadCounts(counts: CoreProjectThreadCounts): ProjectThreadCounts {
  return {
    waiting_on_you: counts.waitingOnYou,
    working: counts.working,
    queued: counts.queued,
    idle: counts.idle,
    done: counts.done,
    failed: counts.failed,
    stopped: counts.stopped,
    interrupted: counts.interrupted,
  };
}

export interface ProjectSummaryFacts {
  readonly activity: ProjectActivity | undefined;
  readonly folderMissing: boolean;
}

export function toWireProjectSummary(
  meta: KimiProjectMeta,
  { activity, folderMissing }: ProjectSummaryFacts,
): ProjectSummary {
  return {
    id: meta.id,
    name: meta.name,
    description: meta.description,
    icon: meta.icon,
    color: meta.color,
    workspace_id: meta.workspaceId,
    workspace_path: meta.workspacePath,
    coordinator_session_id: meta.coordinatorSessionId,
    coordinator_models: meta.coordinatorModels.map((entry) => ({ ...entry })),
    coordinator_model: meta.coordinatorModel,
    coordinator_thinking: meta.coordinatorThinking,
    default_thread_models: meta.defaultThreadModels.map((entry) => ({ ...entry })),
    default_thread_model: meta.defaultThreadModel,
    default_thread_thinking: meta.defaultThreadThinking,
    model_switches: activity?.coordinator?.modelSwitches?.map(toWireModelSwitch),
    wait_reason: optional(activity?.coordinator?.waitReason, toWireWaitReason),
    max_concurrent_threads: meta.maxConcurrentThreads,
    continue_after_limit_reset: meta.continueAfterLimitReset,
    authorized_paths:
      meta.authorizedPaths === undefined || meta.authorizedPaths.length === 0
        ? undefined
        : [...meta.authorizedPaths],
    notifications: meta.notifications === undefined ? undefined : { ...meta.notifications },
    worktree:
      meta.worktree === undefined
        ? undefined
        : {
            mode: meta.worktree.mode,
            dir: meta.worktree.dir,
            reuse: meta.worktree.reuse,
            max_spares: meta.worktree.maxSpares,
            spare_ttl_days: meta.worktree.spareTtlDays,
          },
    archived_at: meta.archivedAt === undefined ? undefined : iso(meta.archivedAt),
    thread_counts: activity === undefined ? undefined : toWireThreadCounts(activity.counts),
    last_activity_at: iso(activity?.lastActivityAt ?? meta.updatedAt),
    folder_missing: folderMissing ? true : undefined,
    recent_finishes: (activity?.recentFinishes ?? []).map(({ threadId, at }) => ({ thread_id: threadId, at: iso(at) })),
    files: meta.files.map(toWireProjectFile),
    created_at: iso(meta.createdAt),
    updated_at: iso(meta.updatedAt),
  };
}

export function toWireProjectDetail(
  snapshot: ProjectSnapshot,
  facts: ProjectSummaryFacts,
  pins: readonly ProjectPinEntry[] = [],
): ProjectDetail {
  return {
    ...toWireProjectSummary(snapshot.meta, facts),
    instructions: snapshot.instructions,
    memory: snapshot.memory.map(toWireProjectMemory),
    outcome: snapshot.outcome.map(toWireProjectOutcome),
    outputs: snapshot.outputs.map(toWireProjectOutput),
    pins: pins.map(toWireProjectPin),
    roles: snapshot.roles.map(toWireProjectRole),
    paths: {
      root_dir: snapshot.paths.rootDir,
      files_dir: snapshot.paths.filesDir,
      memory_dir: snapshot.paths.memoryDir,
      outcome_dir: snapshot.paths.outcomeDir,
      outputs_dir: snapshot.paths.outputsDir,
      roles_dir: snapshot.paths.rolesDir,
    },
  };
}

function toWireThreadUsage(usage: CoreThreadUsage): ThreadUsage {
  return {
    input: usage.input,
    output: usage.output,
    cache_read: usage.cacheRead,
    cache_creation: usage.cacheCreation,
    turns: usage.turns,
    updated_at: iso(usage.updatedAt),
  };
}

export function toWireProjectUsage(usage: CoreProjectUsage): ProjectUsage {
  return {
    threads_done: usage.threadsDone,
    files_made: usage.filesMade,
    total: toWireThreadUsage(usage.total),
    coordinator: toWireThreadUsage(usage.coordinator),
    threads: usage.threads.map((thread) => ({
      session_id: thread.sessionId,
      thread_id: thread.threadId,
      title: thread.title,
      role: thread.role,
      role_name: thread.roleName,
      status: thread.status,
      usage: toWireThreadUsage(thread.usage),
    })),
    roles: usage.roles.map((role) => ({
      role: role.role,
      role_name: role.roleName,
      threads: role.threads,
      usage: toWireThreadUsage(role.usage),
    })),
  };
}

export function toWireProjectDailyUsage(report: CoreProjectDailyUsageReport): ProjectDailyUsage {
  return {
    time_zone: report.timeZone,
    days: report.days.map((day) => ({
      date: day.date,
      input: day.input,
      output: day.output,
      cache_read: day.cacheRead,
      cache_creation: day.cacheCreation,
    })),
  };
}

function toWireWaitReason(reason: CoreThreadWaitReason): ThreadWaitReason {
  switch (reason.kind) {
    case 'slot':
      return { kind: 'slot' };
    case 'disk':
      return { kind: 'disk', needed_bytes: reason.neededBytes };
    case 'usage_limit':
      return {
        kind: 'usage_limit',
        resume_at: reason.resumeAt === undefined ? undefined : iso(reason.resumeAt),
      };
    case 'worktree':
      return { kind: 'worktree', step: reason.step };
    case 'offline':
      return { kind: 'offline', retry_at: optional(reason.retryAt, iso) };
  }
}

function toWireModelSwitch({ from, to, reason, at, resetsAt }: CoreThreadModelSwitch): ThreadModelSwitch {
  return { from, to, reason, at: iso(at), resets_at: optional(resetsAt, iso) };
}

function toWireTurnEnd(turn: CoreThreadTurnEnd): ThreadTurnEnd {
  return {
    outcome: turn.outcome,
    reason: turn.reason,
    by: turn.by,
    step_index: turn.stepIndex,
    step_count: turn.stepCount,
    at: iso(turn.at),
  };
}

function toWireWorkspace(workspace: CoreThreadWorkspace): ThreadWorkspace {
  if (workspace.kind === 'main') return { kind: 'main', path: workspace.path };
  if (workspace.kind === 'folder') return { kind: 'folder', path: workspace.path };
  return {
    kind: 'worktree',
    worktree_id: workspace.worktreeId,
    path: workspace.path,
    branch: workspace.branch,
    base_ref: workspace.baseRef,
    base_commit: workspace.baseCommit,
    link: workspace.link,
  };
}

function toWireBrowserState(browser: NonNullable<ProjectThreadRecord['browser']>): ThreadBrowserState {
  return {
    browser_id: browser.browserId,
    url: browser.url,
    activity: browser.activity,
    control: browser.control,
  };
}

export function fromWireBrowserState(
  browser: ThreadBrowserState,
): NonNullable<ProjectThreadRecord['browser']> {
  return {
    browserId: browser.browser_id,
    url: browser.url,
    activity: browser.activity,
    control: browser.control,
  };
}

function disallowedToolsOf({ disallowedTools, roleLimits }: ProjectThreadRecord): string[] | undefined {
  const byRole = roleLimits?.disallowedTools;
  if (disallowedTools === undefined && byRole === undefined) return undefined;
  return [...new Set([...(byRole ?? []), ...(disallowedTools ?? [])])];
}

export function toWireProjectThread(
  thread: ProjectThreadRecord,
  effectivePermissionMode: ThreadPermissionMode,
  pullRequests?: readonly ProjectThreadPullRequestSummary[],
): ProjectThread {
  const linkedPullRequests: readonly ProjectThreadPullRequestSummary[] | undefined =
    pullRequests ?? thread.linkedPullRequests?.map((link) => ({ ...link, state: null }));
  return {
    id: thread.id,
    title: thread.title,
    brief: thread.brief,
    role: thread.role,
    role_name: thread.roleName,
    role_prompt: thread.rolePrompt,
    disallowed_tools: disallowedToolsOf(thread),
    status: thread.status,
    status_note: thread.statusNote,
    last_summary: thread.lastSummary,
    wait_reason: thread.waitReason === undefined ? undefined : toWireWaitReason(thread.waitReason),
    last_turn: thread.lastTurn === undefined ? undefined : toWireTurnEnd(thread.lastTurn),
    turn_intro: thread.turnIntro,
    turn_progress: thread.turnProgress?.map((item) => ({ ...item })),
    wrap_up:
      thread.wrapUp === undefined
        ? undefined
        : { recap: thread.wrapUp.recap, ask: thread.wrapUp.ask, updated_at: iso(thread.wrapUp.updatedAt) },
    model: thread.model,
    thinking: thread.thinking,
    model_switches: thread.modelSwitches?.map(toWireModelSwitch),
    permission_mode: thread.permissionMode,
    effective_permission_mode: effectivePermissionMode,
    workspace: thread.workspace === undefined ? undefined : toWireWorkspace(thread.workspace),
    main_folder_changes:
      thread.mainFolderChanges === undefined
        ? undefined
        : { files: [...thread.mainFolderChanges.files], at: iso(thread.mainFolderChanges.at) },
    usage: thread.usage === undefined ? undefined : toWireThreadUsage(thread.usage),
    browser: thread.browser === undefined ? undefined : toWireBrowserState(thread.browser),
    pull_requests:
      linkedPullRequests === undefined || linkedPullRequests.length === 0
        ? undefined
        : linkedPullRequests.map((item) => ({
            url: item.url,
            kind: item.kind,
            number: item.number,
            title: item.title,
            state: item.state,
          })),
    compactions: thread.compactions?.map((item) => ({ ...item, at: iso(item.at) })),
    created_at: iso(thread.createdAt),
    updated_at: iso(thread.updatedAt),
  };
}

export function toWireMessageReport(
  report: NonNullable<ProjectMessageRecord['report']>,
): ProjectMessageReport {
  return {
    status: report.status,
    outcome: report.outcome,
    reason: report.reason,
    step_index: report.stepIndex,
    step_count: report.stepCount,
    turn_number: report.turnNumber,
    branch: report.branch,
    ...(report.fullContent === undefined ? {} : { full_content: report.fullContent }),
    ...(report.pins === undefined ? {} : { pins: report.pins.map(({ name, path, kind }) => ({ name, path, kind })) }),
  };
}

export function toWirePendingProjectMessage(msg: CorePendingProjectMessage): PendingProjectMessage {
  return {
    id: msg.id,
    from: msg.from,
    from_label: msg.fromLabel,
    to: msg.to,
    target_label: msg.targetLabel,
    summary: msg.summary,
    content: msg.content,
    delivery: msg.delivery,
    forwarded: msg.forwarded === true ? true : undefined,
    note: msg.note,
    report: msg.report === undefined ? undefined : toWireMessageReport(msg.report),
    recipients: msg.recipients === undefined ? undefined : [...msg.recipients],
    created_at: iso(msg.createdAt),
  };
}

export function toWireModelFallback(fallback: CoreProjectModelFallback): ProjectModelFallback {
  return {
    setting: fallback.setting,
    requested: fallback.requested,
    used: fallback.used,
    dropped_thinking: fallback.droppedThinking,
  };
}
