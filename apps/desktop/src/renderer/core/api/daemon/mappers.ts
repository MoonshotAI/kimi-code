
import { camelKeys, snakeKeys } from '../../lib/caseKeys';
import type {
  AppCapabilityInstallProgress,
  AppCapabilityStatus,
  AppCatalogProvider,
  AppConfig,
  AppEvent,
  AppSessionInteractions,
  AppHost,
  AppAgentState,
  AppGoal,
  AppMcpAuthBeginResult,
  AppMcpAuthStatus,
  AppMcpEditTarget,
  AppMcpEntry,
  AppMcpEntryContent,
  AppMcpParseResult,
  AppMcpServerLocator,
  AppModel,
  AppPluginBackendInfo,
  AppPluginCapabilities,
  AppCustomPluginMarketplace,
  AppPluginMarketplaceEntry,
  AppPluginMcpServerInfo,
  AppPluginSkillInfo,
  AppPluginSummary,
  AppProjectChangeArea,
  AppProjectDetail,
  AppProjectFile,
  AppProjectMemoryDetail,
  AppProjectMemoryEntry,
  AppProjectRole,
  AppProjectRoleAccess,
  AppProjectSummary,
  AppProjectThread,
  PutProjectRoleInput,
  PutProjectRoleResult,
  SessionThreadsSnapshot,
  AppPluginUiGovernance,
  AppPluginUiManifest,
  AppPluginUiPermissions,
  AppPluginUiSetting,
  AppProvider,
  AppQueuedInput,
  FsEntry,
  ImageSource,
  AppMessageContent,
  AppSession,
  AppSessionRatingReport,
  AppSessionRatingOffer,
  AppSessionUsage,
  AppSessionWorktree,
  AppSkillEntry,
  AppWorkspace,
  AppWorktree,
  AppWorktreeHeldPrompt,
  AppWorktreeRisk,
  AppWorktreeSessionRef,
  AppWorktreeSetupRequest,
  ApprovalResponse,
  DeleteSessionResult,
  GitCommitSummary,
  GitFileChange,
  GitRefSummary,
  GitRevisionChanges,
  GitStatusBatchResult,
  GitStatusEntry,
  PromptSubmission,
  PullRequestBatchResult,
  PullRequestResult,
  SessionWorktreeAction,
  SessionWorktreeRetryInput,
  WorkspaceGitBranches,
  WorktreeInspection,
  WorktreeList,
  WorktreeLookup,
  QuestionAnswer,
  QuestionItem,
  QuestionOption,
  QuestionResponse,
  SessionTask,
} from '../types';

import type {
  WireApprovalResponse,
  WireCapabilityInstallProgress,
  WireCapabilityStatus,
  WireCatalogProvider,
  WireAgentState,
  WireMcpAuthBeginResult,
  WireMcpAuthStatus,
  WireMcpEditTarget,
  WireMcpEntry,
  WireMcpEntryContent,
  WireMcpParseResult,
  WireMcpServerLocator,
  WirePluginBackendInfo,
  WirePluginCapabilities,
  WirePluginInfo,
  WireCustomPluginMarketplace,
  WirePluginMarketplaceEntry,
  WirePluginMcpServerInfo,
  WirePluginSkillInfo,
  WirePluginSummary,
  WireProjectDetail,
  WireProjectFile,
  WireProjectMemoryDetail,
  WireProjectMemoryEntry,
  WireProjectRole,
  WireProjectSummary,
  WireProjectThread,
  WireListSessionThreadsResponse,
  WirePutProjectRoleResponse,
  WirePluginUiGovernance,
  WirePluginUiManifest,
  WirePluginUiPermissions,
  WirePluginUiSetting,
  WireTaskState,
  WireFsEntry,
  WireImageSource,
  WireWorktreeHeldPrompt,
  WireMessageContent,
  WireModel,
  WirePromptSubmission,
  WireProvider,
  WireQueuedInput,
  WireQuestionAnswer,
  WireQuestionItem,
  WireQuestionOption,
  WireQuestionResponse,
  WireSession,
  WireSessionRatingReport,
  WireSessionRatingResult,
  WireSessionWorktree,
  WireSkillEntry,
  WireWorkspace,
  WireWorkspaceGitBranches,
  WireWorktree,
  WireWorktreeRisk,
  WireWorktreeSessionRef,
  WireWorktreeSetupRequest,
  WireDeleteSessionResponse,
  WireGitStatusBatchResult,
  WireGitStatusResult,
  WireInspectWorktreesResponse,
  WireListWorktreesResponse,
  WireLookupWorktreeResponse,
  WirePullRequest,
  WirePullRequestBatchResult,
  WirePullRequestLookupStatus,
  WireEvent,
  WireHost,
  WireConfig,
  WireInteraction,
  WirePendingInteraction,
} from './wire';

export function isPlaceholderSessionUsage(usage: AppSessionUsage): boolean {
  return (
    usage.contextTokens === 0 &&
    usage.contextLimit === 0 &&
    usage.inputTokens === 0 &&
    usage.outputTokens === 0 &&
    usage.turnCount === 0
  );
}

export function toAppSession(wire: WireSession): AppSession {
  return {
    id: wire.id,
    title: wire.title,
    createdAt: wire.created_at,
    updatedAt: wire.updated_at,
    busy: wire.activity !== 'idle',
    mainTurnActive: wire.activity === 'turn',
    pendingInteraction: wire.pending_interaction,
    lastTurnReason: wire.last_turn_outcome === 'interrupted' ? 'cancelled' : wire.last_turn_outcome,
    archived: wire.archived ?? false,
    archivedAt: wire.archived_at,
    lastPrompt: wire.last_prompt,
    cwd: wire.cwd,
    model: '',
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      totalCostUsd: 0,
      contextTokens: 0,
      contextLimit: 0,
      turnCount: 0,
    },
    messageCount: 0,
    workspaceId: wire.workspace_id && wire.workspace_id.length > 0 ? wire.workspace_id : undefined,
    ...(wire.project_id !== undefined && wire.project_id.length > 0 ? { projectId: wire.project_id } : {}),
    parentSessionId:
      typeof wire.metadata?.['parent_session_id'] === 'string'
        ? wire.metadata['parent_session_id']
        : undefined,
    pullRequest: wire.git === undefined ? undefined : (wire.git.pull_request ?? null),
    hostId: wire.host_id,
    ...(wire.worktree === undefined ? {} : { worktree: toAppSessionWorktree(wire.worktree) }),
    clientKind: wire.client_kind,
    visibility: wire.visibility,
    ...(wire.session_access === undefined
      ? {}
      : {
          sessionAccess: {
            writable: wire.session_access.writable,
            ...(wire.session_access.holder === undefined
              ? {}
              : { holder: toAppLockHolder(wire.session_access.holder) }),
          },
        }),
  };
}

export function toAppWorktreeSetupRequest(wire: WireWorktreeSetupRequest): AppWorktreeSetupRequest {
  return {
    sourceBranch: wire.source_branch,
    includeLocalChanges: wire.include_local_changes,
    useRemote: wire.use_remote,
  };
}

export function toWireWorktreeSetupRequest(app: AppWorktreeSetupRequest): WireWorktreeSetupRequest {
  const wire: WireWorktreeSetupRequest = { source_branch: app.sourceBranch };
  if (app.includeLocalChanges !== undefined) wire.include_local_changes = app.includeLocalChanges;
  if (app.useRemote !== undefined) wire.use_remote = app.useRemote;
  return wire;
}

export function toAppSessionWorktree(wire: WireSessionWorktree): AppSessionWorktree {
  const setup = wire.setup;
  return {
    path: wire.path,
    branch: wire.branch,
    base: wire.base === undefined ? undefined : { ref: wire.base.ref, remote: wire.base.remote, commit: wire.base.commit },
    includedLocalChanges: wire.included_local_changes,
    missing: wire.missing,
    branchMissing: wire.branch_missing,
    setup: {
      status: setup.status,
      purpose: setup.purpose,
      request: toAppWorktreeSetupRequest(setup.request),
      steps: setup.steps.map((step) => ({
        kind: step.kind,
        state: step.state,
        ref: step.ref,
        command: step.command,
        output: step.output,
        timedOut: step.timed_out,
      })),
      commandsRan: setup.commands_ran,
      startedAt: setup.started_at,
      endedAt: setup.ended_at,
      stoppedStep: setup.stopped_step,
      failure:
        setup.failure === undefined
          ? undefined
          : {
              kind: setup.failure.kind,
              remoteRef: setup.failure.remote_ref,
              conflictFiles: setup.failure.conflict_files,
              timeoutSeconds: setup.failure.timeout_seconds,
            },
    },
    ...(wire.held_prompt === undefined ? {} : { heldPrompt: toAppWorktreeHeldPrompt(wire.held_prompt) }),
  };
}

const SESSION_WORKTREE_ACTION_SEGMENTS: Record<SessionWorktreeAction, string> = {
  retry: 'retry',
  cancel: 'cancel',
  useLocal: 'use_local',
  recreate: 'recreate',
};

export function sessionWorktreeActionSegment(action: SessionWorktreeAction): string {
  return SESSION_WORKTREE_ACTION_SEGMENTS[action];
}

export function toWireSessionWorktreeRetry(input: SessionWorktreeRetryInput | undefined): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (input?.includeLocalChanges !== undefined) body['include_local_changes'] = input.includeLocalChanges;
  if (input?.useRemote !== undefined) body['use_remote'] = input.useRemote;
  return body;
}

function toAppWorktreeSessionRef(wire: WireWorktreeSessionRef): AppWorktreeSessionRef {
  return { id: wire.id, title: wire.title, archived: wire.archived, busy: wire.busy };
}

export function toAppWorktree(wire: WireWorktree): AppWorktree {
  return {
    path: wire.path,
    name: wire.name,
    repoRoot: wire.repo_root,
    workspaceId: wire.workspace_id,
    workspaceName: wire.workspace_name,
    branch: wire.branch,
    origin: wire.origin,
    sizeBytes: wire.size_bytes,
    sizeStatus: wire.size_status,
    sessions: (wire.sessions ?? []).map(toAppWorktreeSessionRef),
    ...(wire.project === undefined ? {} : { project: camelKeys(wire.project) }),
  };
}

export function toWorktreeList(wire: WireListWorktreesResponse): WorktreeList {
  return {
    items: (wire.items ?? []).map(toAppWorktree),
    totalSizeBytes: wire.total_size_bytes,
  };
}

export function toAppWorktreeRisk(wire: WireWorktreeRisk): AppWorktreeRisk {
  return {
    path: wire.path,
    branch: wire.branch,
    uncommittedFiles: wire.uncommitted_files,
    unpushedCommits: wire.unpushed_commits,
    sessions: (wire.sessions ?? []).map(toAppWorktreeSessionRef),
  };
}

export function toWorktreeInspection(wire: WireInspectWorktreesResponse): WorktreeInspection {
  return {
    items: (wire.items ?? []).map(toAppWorktreeRisk),
    errors: wire.errors ?? {},
  };
}

export function toWorktreeLookup(wire: WireLookupWorktreeResponse): WorktreeLookup | null {
  const found = wire.worktree;
  if (found === null || found === undefined) return null;
  return {
    repoRoot: found.repo_root,
    branch: found.branch,
    workspace: found.workspace === undefined ? undefined : toAppWorkspace(found.workspace),
    sessionCount: found.session_count,
  };
}

export function toWorkspaceGitBranches(wire: WireWorkspaceGitBranches): WorkspaceGitBranches {
  return {
    isRepo: wire.is_repo,
    headBranch: wire.head_branch,
    dirty: wire.dirty,
    remotes: wire.remotes,
    branches: (wire.branches ?? []).map((branch) => ({
      name: branch.name,
      committedAt: branch.committed_at,
      remoteRef: branch.remote_ref,
      remote: branch.remote,
      remoteSource: branch.remote_source,
    })),
    ...(wire.worktree_unavailable_reason === undefined
      ? {}
      : { worktreeUnavailableReason: wire.worktree_unavailable_reason }),
  };
}

export function toDeleteSessionResult(wire: WireDeleteSessionResponse): DeleteSessionResult {
  if (wire.worktree === undefined) return { deleted: true };
  return {
    deleted: true,
    worktree: {
      outcome: wire.worktree.outcome,
      branchDeleted: wire.worktree.branch_deleted,
      otherSessions: wire.worktree.other_sessions,
      reason: wire.worktree.reason,
      output: wire.worktree.output,
    },
  };
}

export function toGitStatusEntry(wire: WireGitStatusResult): GitStatusEntry {
  const entry: GitStatusEntry = {
    branch: wire.branch,
    ahead: wire.ahead,
    behind: wire.behind,
    entries: wire.entries,
    additions: wire.additions,
    deletions: wire.deletions,
    pullRequest: wire.pullRequest ?? null,
  };
  if (wire.upstream !== undefined) entry.upstream = wire.upstream;
  if (wire.head !== undefined) entry.head = wire.head;
  if (wire.detached !== undefined) entry.detached = wire.detached;
  if (wire.stats_error !== undefined) entry.statsError = wire.stats_error;
  if (wire.pull_request_status !== undefined) entry.pullRequestStatus = wire.pull_request_status;
  if (wire.pull_request_error !== undefined) entry.pullRequestError = wire.pull_request_error;
  if (wire.files !== undefined) entry.files = wire.files.map(toGitFileChange);
  if (wire.operation !== undefined) entry.operation = wire.operation;
  if (wire.commits !== undefined) entry.commits = wire.commits.map(toGitCommitSummary);
  if (wire.refs !== undefined) entry.refs = wire.refs.map(toGitRefSummary);
  if (wire.default_branch !== undefined) entry.defaultBranch = wire.default_branch;
  if (wire.revision !== undefined) entry.revision = toGitRevisionChanges(wire.revision);
  return entry;
}

function toGitFileChange(wire: NonNullable<WireGitStatusResult['files']>[number]): GitFileChange {
  return {
    path: wire.path,
    indexStatus: wire.index_status,
    worktreeStatus: wire.worktree_status,
    ...(wire.renamed_from !== undefined ? { renamedFrom: wire.renamed_from } : {}),
    ...(wire.staged_stats !== undefined ? { stagedStats: wire.staged_stats } : {}),
    ...(wire.unstaged_stats !== undefined ? { unstagedStats: wire.unstaged_stats } : {}),
    ...(wire.uncommitted_stats !== undefined ? { uncommittedStats: wire.uncommitted_stats } : {}),
  };
}

function toGitCommitSummary(wire: NonNullable<WireGitStatusResult['commits']>[number]): GitCommitSummary {
  return {
    sha: wire.sha,
    shortSha: wire.short_sha,
    parents: wire.parents,
    author: wire.author,
    email: wire.email,
    date: wire.date,
    subject: wire.subject,
    body: wire.body,
    local: wire.local,
  };
}

function toGitRefSummary(wire: NonNullable<WireGitStatusResult['refs']>[number]): GitRefSummary {
  return {
    name: wire.name,
    fullName: wire.full_name,
    kind: wire.kind,
    sha: wire.sha,
    ...(wire.upstream !== undefined ? { upstream: wire.upstream } : {}),
    ...(wire.is_head !== undefined ? { isHead: wire.is_head } : {}),
  };
}

function toGitRevisionChanges(wire: NonNullable<WireGitStatusResult['revision']>): GitRevisionChanges {
  return {
    files: wire.files.map(toGitFileChange),
    additions: wire.additions,
    deletions: wire.deletions,
    ...(wire.commit !== undefined ? { commit: toGitCommitSummary(wire.commit) } : {}),
    ...(wire.merge_base !== undefined ? { mergeBase: wire.merge_base } : {}),
    ...(wire.base !== undefined ? { base: wire.base } : {}),
  };
}

export function toGitStatusBatchResult(wire: WireGitStatusBatchResult): GitStatusBatchResult {
  const results: GitStatusBatchResult['results'] = {};
  for (const [root, value] of Object.entries(wire.results ?? {})) results[root] = toGitStatusEntry(value);
  return { results, errors: wire.errors ?? {} };
}

export function toPullRequestResult(data: WirePullRequest | null | undefined, details: unknown): PullRequestResult {
  const result: PullRequestResult = {
    pullRequest: data === null || data === undefined ? null : { number: data.number, state: data.state, url: data.url },
  };
  const lookup = (typeof details === 'object' && details !== null ? details : {}) as Partial<WirePullRequestLookupStatus>;
  if (lookup.pull_request_status !== undefined) result.status = lookup.pull_request_status;
  if (lookup.pull_request_error !== undefined) result.error = lookup.pull_request_error;
  return result;
}

export function toPullRequestBatchResult(wire: WirePullRequestBatchResult): PullRequestBatchResult {
  const statuses: PullRequestBatchResult['statuses'] = {};
  for (const [root, lookup] of Object.entries(wire.statuses ?? {})) {
    statuses[root] = { status: lookup.pull_request_status, error: lookup.pull_request_error };
  }
  return { results: wire.results ?? {}, statuses, errors: wire.errors ?? {} };
}

export function toAppWorkspace(wire: WireWorkspace): AppWorkspace {
  return {
    id: wire.id,
    root: wire.root,
    name: wire.name,
    kind: wire.kind,
    additionalDirs: wire.additional_dirs,
    lastOpenedAt: wire.last_opened_at,
    sessionCount: wire.session_count,
    clientKind: wire.client_kind,
    visibility: wire.visibility,
    ...(wire.host_id === undefined ? {} : { hostId: wire.host_id }),
  };
}

function toAppImageSource(wire: WireImageSource): ImageSource {
  switch (wire.kind) {
    case 'base64':
      return { kind: 'base64', mediaType: wire.media_type, data: wire.data };
    case 'file':
      return { kind: 'file', fileId: wire.file_id };
    case 'session_media':
      return { kind: 'sessionMedia', fileId: wire.file_id };
    case 'url':
      return { kind: 'url', url: wire.url };
  }
}

export function toAppPromptContent(wire: WireMessageContent): AppMessageContent {
  switch (wire.type) {
    case 'text':
      return { type: 'text', text: wire.text };
    case 'image':
    case 'video':
      return {
        type: wire.type,
        source: toAppImageSource(wire.source),
        ...(wire.name === undefined ? {} : { name: wire.name }),
      };
    case 'file':
      return { type: 'file', fileId: wire.file_id, name: wire.name, mediaType: wire.media_type, size: wire.size };
    case 'tool_use':
    case 'tool_result':
    case 'thinking':
      return { type: 'unknown', raw: wire };
  }
}

export function toAppWorktreeHeldPrompt(wire: WireWorktreeHeldPrompt): AppWorktreeHeldPrompt {
  return {
    promptId: wire.prompt_id,
    kind: wire.kind,
    createdAt: wire.created_at,
    content: wire.content.map(toAppPromptContent),
    ...(wire.skill === undefined ? {} : { skill: wire.skill }),
    ...(wire.skills === undefined ? {} : { skills: wire.skills }),
    ...(wire.metadata === undefined ? {} : { metadata: wire.metadata }),
    ...(wire.failure === undefined ? {} : { failure: wire.failure }),
  };
}

export function toWireMessageContent(app: AppMessageContent): WireMessageContent {
  switch (app.type) {
    case 'text':
      return { type: 'text', text: app.text };
    case 'toolUse':
      return {
        type: 'tool_use',
        tool_call_id: app.toolCallId,
        tool_name: app.toolName,
        input: app.input,
      };
    case 'toolResult':
      return {
        type: 'tool_result',
        tool_call_id: app.toolCallId,
        output: app.output,
        is_error: app.isError,
      };
    case 'image':
    case 'video': {
      const src = app.source;
      let wireSrc: WireImageSource;
      if (src.kind === 'base64') {
        wireSrc = { kind: 'base64', media_type: src.mediaType, data: src.data };
      } else if (src.kind === 'file') {
        wireSrc = { kind: 'file', file_id: src.fileId };
      } else if (src.kind === 'sessionMedia') {
        wireSrc = { kind: 'session_media', file_id: src.fileId };
      } else {
        wireSrc = { kind: 'url', url: src.url };
      }
      return {
        type: app.type,
        source: wireSrc,
        ...(app.name === undefined ? {} : { name: app.name }),
      };
    }
    case 'file':
      return {
        type: 'file',
        file_id: app.fileId,
        name: app.name,
        media_type: app.mediaType,
        size: app.size,
      };
    case 'thinking':
      return { type: 'thinking', thinking: app.thinking, signature: app.signature };
    case 'unknown':
      return app.raw as WireMessageContent;
  }
}

export function toWirePromptSubmission(input: PromptSubmission): WirePromptSubmission {
  return {
    delivery: input.delivery,
    content: input.content.map(toWireMessageContent),
    metadata: input.metadata,
    agent_id: input.agentId,
    model: input.model,
    thinking: input.thinking,
    permission_mode: input.permissionMode,
    plan_mode: input.planMode,
    swarm_mode: input.swarmMode,
    goal_objective: input.goalObjective,
    goal_control: input.goalControl === 'edit' ? undefined : input.goalControl,
    skills: input.skills,
  };
}

export function toAppQueuedInput(wire: WireQueuedInput): AppQueuedInput {
  return {
    promptId: wire.prompt_id,
    content: (wire.content ?? []).map(toAppPromptContent),
    ...(wire.skills === undefined ? {} : { skills: wire.skills }),
    ...(wire.client_metadata === undefined ? {} : { clientMetadata: wire.client_metadata }),
    createdAt: wire.created_at,
    ...(wire.steer === undefined ? {} : { steer: wire.steer }),
  };
}

export function toWireApprovalResponse(input: ApprovalResponse): WireApprovalResponse {
  return {
    decision: input.decision,
    scope: input.scope,
    feedback: input.feedback,
    selected_label: input.selectedLabel,
  };
}

function toAppQuestionOption(wire: WireQuestionOption): QuestionOption {
  return {
    id: wire.id,
    label: wire.label,
    description: wire.description,
    ...(wire.recommended === undefined ? {} : { recommended: wire.recommended }),
  };
}

function toAppQuestionItem(wire: WireQuestionItem): QuestionItem {
  return {
    id: wire.id,
    question: wire.question,
    header: wire.header,
    body: wire.body,
    options: wire.options.map(toAppQuestionOption),
    multiSelect: wire.multi_select,
    allowOther: wire.allow_other,
    otherLabel: wire.other_label,
    otherDescription: wire.other_description,
    ...(wire.folder_trust === undefined ? {} : { folderTrust: { ...wire.folder_trust } }),
  };
}

export function toAppSessionInteractions(items: readonly WirePendingInteraction[]): AppSessionInteractions {
  const approvals: AppSessionInteractions['approvals'] = [];
  const questions: AppSessionInteractions['questions'] = [];
  for (const item of items) {
    if (item.kind === 'approval') {
      approvals.push({
        approvalId: item.interaction_id,
        sessionId: item.session_id,
        agentId: item.agent_id,
        toolCallId: item.tool_call_id ?? item.interaction_id,
        toolName: item.request.tool_name,
        action: item.request.action,
        display: item.request.tool_input_display,
        approvalDetail: item.request.approval_detail,
      });
    } else {
      questions.push({
        questionId: item.interaction_id,
        sessionId: item.session_id,
        agentId: item.agent_id,
        toolCallId: item.tool_call_id,
        questions: item.request.questions.map(toAppQuestionItem),
      });
    }
  }
  return { approvals, questions };
}

export function toAppInteractionEvent(interaction: WireInteraction): AppEvent {
  const sessionId = interaction.session_id;
  if (interaction.status === 'ended') {
    const response = interaction.kind === 'approval' ? interaction.response : undefined;
    return {
      type: 'interactionEnded',
      sessionId,
      interactionId: interaction.interaction_id,
      kind: interaction.kind,
      outcome: interaction.outcome ?? 'cancelled',
      feedback: response?.feedback,
      selectedLabel: response?.selected_label,
    };
  }
  if (interaction.kind === 'approval') {
    return {
      type: 'approvalRequested',
      sessionId,
      approval: {
        approvalId: interaction.interaction_id,
        sessionId,
        agentId: interaction.agent_id,
        threadId: interaction.thread_id,
        toolCallId: interaction.tool_call_id ?? interaction.interaction_id,
        toolName: interaction.request.tool_name,
        action: interaction.request.action,
        display: interaction.request.tool_input_display,
        approvalDetail: interaction.request.approval_detail,
      },
    };
  }
  return {
    type: 'questionRequested',
    sessionId,
    question: {
      questionId: interaction.interaction_id,
      sessionId,
      agentId: interaction.agent_id,
      threadId: interaction.thread_id,
      toolCallId: interaction.tool_call_id,
      questions: interaction.request.questions.map(toAppQuestionItem),
    },
  };
}

function toWireQuestionAnswer(app: QuestionAnswer): WireQuestionAnswer {
  switch (app.kind) {
    case 'single':
      return { kind: 'single', option_id: app.optionId };
    case 'multi':
      return { kind: 'multi', option_ids: app.optionIds };
    case 'other':
      return { kind: 'other', text: app.text };
    case 'multiWithOther':
      return { kind: 'multi_with_other', option_ids: app.optionIds, other_text: app.otherText };
    case 'skipped':
      return { kind: 'skipped' };
  }
}

export function toWireQuestionResponse(input: QuestionResponse): WireQuestionResponse {
  const wireAnswers: Record<string, WireQuestionAnswer> = {};
  for (const [questionId, answer] of Object.entries(input.answers)) {
    wireAnswers[questionId] = toWireQuestionAnswer(answer);
  }
  return {
    answers: wireAnswers,
    method: input.method,
    note: input.note,
  };
}

export function toSessionTask(wire: WireTaskState): SessionTask {
  return {
    taskId: wire.task_id,
    kind: wire.kind,
    state: wire.status === 'running' ? 'running' : (wire.outcome ?? 'lost'),
    phase: wire.phase,
    detached: wire.detached,
    description: wire.description,
    agentId: wire.child_agent_id,
    parentToolCallId: wire.parent_tool_call_id,
    swarmIndex: wire.swarm_index,
    command: wire.command,
    startedAt: wire.started_at,
    endedAt: wire.ended_at,
    resultSummary: wire.result_summary,
    stateReason: wire.state_reason,
    model: wire.model,
    thinkingEffort: wire.thinking,
  };
}

export function toAppFsEntry(wire: WireFsEntry): FsEntry {
  return {
    path: wire.path,
    name: wire.name,
    kind: wire.kind,
    size: wire.size,
    modifiedAt: wire.modified_at,
    etag: wire.etag,
    mime: wire.mime,
    languageId: wire.language_id,
    isBinary: wire.is_binary,
    isDirectory: wire.is_directory,
    isSymlinkTo: wire.is_symlink_to,
    gitStatus: wire.git_status,
    childCount: wire.child_count,
  };
}

function recordString(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key];
  return typeof value === 'string' ? value : undefined;
}

function recordNumber(source: Record<string, unknown>, key: string): number | undefined {
  const value = source[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function recordNullableNumber(source: Record<string, unknown>, key: string): number | null {
  const value = source[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function toAppSessionRatingOffer(result: WireSessionRatingResult): AppSessionRatingOffer | null {
  return result.appearance === null
    ? null
    : { appearanceId: result.appearance.id, survey: result.appearance.survey };
}

export function toWireSessionRatingReport(report: AppSessionRatingReport): WireSessionRatingReport {
  return report.op === 'respond'
    ? { op: 'respond', appearance_id: report.appearanceId, response: report.response }
    : { op: report.op, appearance_id: report.appearanceId };
}

export function toAppAgentState(state: WireAgentState): AppAgentState {
  return {
    status: state.status,
    compacting: state.compacting,
    ...(state.compacting_started_at === undefined ? {} : { compactingStartedAt: Date.parse(state.compacting_started_at) }),
    ...(state.pending_compaction === undefined
      ? {}
      : {
          pendingCompaction: {
            promptId: state.pending_compaction.prompt_id,
            ...(state.pending_compaction.instruction === undefined ? {} : { instruction: state.pending_compaction.instruction }),
          },
        }),
    model: state.model,
    thinking: state.thinking,
    permissionMode: state.permission_mode,
    planMode: state.plan_mode,
    swarmMode: state.swarm_mode,
    towerMode: state.tower_mode,
    ...(state.plugin_dev_mode !== undefined ? { pluginDevMode: state.plugin_dev_mode } : {}),
    profileRevision: state.profile_revision,
  };
}

export function toAppGoal(snapshot: unknown): AppGoal | null {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const source = snapshot as Record<string, unknown>;
  const status = recordString(source, 'status');
  if (status !== 'active' && status !== 'paused' && status !== 'blocked' && status !== 'complete') {
    return null;
  }

  const budgetRaw = source['budget'];
  const budget = budgetRaw && typeof budgetRaw === 'object' ? budgetRaw as Record<string, unknown> : {};

  return {
    goalId: recordString(source, 'goalId') ?? recordString(source, 'goal_id') ?? 'goal',
    objective: recordString(source, 'objective') ?? '',
    completionCriterion: recordString(source, 'completionCriterion') ?? recordString(source, 'completion_criterion'),
    status,
    turnsUsed: recordNumber(source, 'turnsUsed') ?? recordNumber(source, 'turns_used') ?? 0,
    tokensUsed: recordNumber(source, 'tokensUsed') ?? recordNumber(source, 'tokens_used') ?? 0,
    wallClockMs: recordNumber(source, 'wallClockMs') ?? recordNumber(source, 'wall_clock_ms') ?? 0,
    terminalReason: recordString(source, 'terminalReason') ?? recordString(source, 'terminal_reason'),
    budget: {
      tokenBudget: recordNullableNumber(budget, 'tokenBudget') ?? recordNullableNumber(budget, 'token_budget'),
      remainingTokens: recordNullableNumber(budget, 'remainingTokens') ?? recordNullableNumber(budget, 'remaining_tokens'),
      turnBudget: recordNullableNumber(budget, 'turnBudget') ?? recordNullableNumber(budget, 'turn_budget'),
      remainingTurns: recordNullableNumber(budget, 'remainingTurns') ?? recordNullableNumber(budget, 'remaining_turns'),
      wallClockBudgetMs: recordNullableNumber(budget, 'wallClockBudgetMs') ?? recordNullableNumber(budget, 'wall_clock_budget_ms'),
      remainingWallClockMs: recordNullableNumber(budget, 'remainingWallClockMs') ?? recordNullableNumber(budget, 'remaining_wall_clock_ms'),
      overBudget: budget['overBudget'] === true || budget['over_budget'] === true,
    },
  };
}

export function toAppCapabilityInstallProgress(
  wire: WireCapabilityInstallProgress,
): AppCapabilityInstallProgress {
  return {
    running: wire.running,
    step: wire.step,
    percent: wire.percent,
    error: wire.error,
    note: wire.note,
    confirmationRequired: wire.confirmation_required,
  };
}

export function toAppCapabilityStatus(wire: WireCapabilityStatus): AppCapabilityStatus {
  return {
    id: wire.id,
    pluginId: wire.plugin_id,
    displayName: wire.display_name,
    description: wire.description,
    supported: wire.supported,
    ...(wire.unsupported_reason === undefined
      ? {}
      : {
          unsupportedReason: wire.unsupported_reason.code === 'macos-version'
            ? { code: 'macos-version', minVersion: wire.unsupported_reason.min_version ?? '' }
            : { code: wire.unsupported_reason.code },
        }),
    state: wire.state,
    version: wire.version,
    steps: wire.steps,
    install: toAppCapabilityInstallProgress(wire.install),
  };
}

export function toAppPluginUiPermissions(
  wire: WirePluginUiPermissions | undefined,
): AppPluginUiPermissions {
  if (wire === undefined) return {};
  return {
    ...(wire.network !== undefined ? { network: [...wire.network] } : {}),
    ...(wire.sandbox !== undefined ? { sandbox: [...wire.sandbox] } : {}),
    ...(wire.scopes !== undefined ? { scopes: [...wire.scopes] } : {}),
  };
}

export function toWirePluginUiPermissions(
  app: AppPluginUiPermissions | undefined,
): WirePluginUiPermissions | undefined {
  if (app === undefined) return undefined;
  return {
    ...(app.network !== undefined ? { network: [...app.network] } : {}),
    ...(app.sandbox !== undefined ? { sandbox: [...app.sandbox] } : {}),
    ...(app.scopes !== undefined ? { scopes: [...app.scopes] } : {}),
  };
}

function toAppPluginUiSetting(wire: WirePluginUiSetting): AppPluginUiSetting {
  return {
    key: wire.key,
    title: wire.title,
    ...(wire.description !== undefined ? { description: wire.description } : {}),
    type: wire.type,
    ...(wire.default !== undefined ? { default: wire.default } : {}),
    ...(wire.options !== undefined
      ? { options: wire.options.map((opt) => ({ label: opt.label, value: opt.value })) }
      : {}),
  };
}

export function toAppPluginUiManifest(
  wire: WirePluginUiManifest | undefined,
): AppPluginUiManifest | undefined {
  if (wire === undefined) return undefined;
  return {
    ...(wire.api_version !== undefined ? { apiVersion: wire.api_version } : {}),
    ...(wire.main !== undefined ? { main: wire.main } : {}),
    ...(wire.entry_path !== undefined ? { entryPath: wire.entry_path } : {}),
    ...(wire.display_name !== undefined ? { displayName: wire.display_name } : {}),
    ...(wire.icon !== undefined ? { icon: wire.icon } : {}),
    ...(wire.activation_events !== undefined
      ? { activationEvents: [...wire.activation_events] }
      : {}),
    ...(wire.pages !== undefined
      ? {
          pages: wire.pages.map((p) => ({
            id: p.id,
            title: p.title,
            ...(p.icon !== undefined ? { icon: p.icon } : {}),
            ...(p.url !== undefined ? { url: p.url } : {}),
          })),
        }
      : {}),
    ...(wire.panels !== undefined
      ? {
          panels: wire.panels.map((p) => ({
            id: p.id,
            title: p.title,
            ...(p.icon !== undefined ? { icon: p.icon } : {}),
            ...(p.url !== undefined ? { url: p.url } : {}),
            ...(p.expandable !== undefined ? { expandable: p.expandable } : {}),
            ...(p.keep_alive !== undefined ? { keepAlive: p.keep_alive } : {}),
          })),
        }
      : {}),
    ...(wire.session_cards !== undefined
      ? {
          sessionCards: wire.session_cards.map((c) => ({
            id: c.id,
            title: c.title,
            ...(c.url !== undefined ? { url: c.url } : {}),
            ...(c.order !== undefined ? { order: c.order } : {}),
            ...(c.collapsed !== undefined ? { collapsed: c.collapsed } : {}),
          })),
        }
      : {}),
    ...(wire.marketplaces !== undefined
      ? {
          marketplaces: wire.marketplaces.map((m) => ({
            id: m.id,
            title: m.title,
            url: m.url,
            ...(m.page !== undefined ? { page: m.page } : {}),
          })),
        }
      : {}),
    ...(wire.permissions !== undefined
      ? { permissions: toAppPluginUiPermissions(wire.permissions) }
      : {}),
    ...(wire.settings !== undefined
      ? { settings: wire.settings.map(toAppPluginUiSetting) }
      : {}),
    ...(wire.trust_level !== undefined ? { trustLevel: wire.trust_level } : {}),
  };
}

export function toAppPluginUiGovernance(wire: WirePluginUiGovernance): AppPluginUiGovernance {
  return {
    pluginId: wire.plugin_id,
    trustLevel: wire.trust_level,
    localProcessTrusted: wire.local_process_trusted,
    declaredPermissions: toAppPluginUiPermissions(wire.declared_permissions),
    grantedPermissions: toAppPluginUiPermissions(wire.granted_permissions),
    pendingPermissions: toAppPluginUiPermissions(wire.pending_permissions),
    hasPendingPermissions: wire.has_pending_permissions,
    disabledCapabilities: [...wire.disabled_capabilities],
    effectivePermissions: toAppPluginUiPermissions(wire.effective_permissions),
    scopeMode: wire.scope_mode,
    enabledWorkspaceIds: [...wire.enabled_workspace_ids],
    settingsSchema: wire.settings_schema.map(toAppPluginUiSetting),
    settings: { ...wire.settings },
    secretSetKeys: [...wire.secret_set_keys],
    dataDirBytes: wire.data_dir_bytes,
  };
}

export function toAppSkillEntry(wire: WireSkillEntry): AppSkillEntry {
  return {
    name: wire.name,
    description: wire.description,
    source: wire.source,
    scope: wire.scope,
    ...(wire.path === undefined ? {} : { path: wire.path }),
    ...(wire.project_id === undefined ? {} : { projectId: wire.project_id }),
    ...(wire.project_dir === undefined ? {} : { projectDir: wire.project_dir }),
    ...(wire.plugin === undefined ? {} : { plugin: { id: wire.plugin.id, name: wire.plugin.name } }),
    enabled: wire.enabled,
    toggleable: wire.toggleable,
    ...(wire.type === undefined ? {} : { type: wire.type }),
    ...(wire.overridden_by === undefined
      ? {}
      : {
          overriddenBy: {
            source: wire.overridden_by.source,
            ...(wire.overridden_by.scope === undefined ? {} : { scope: wire.overridden_by.scope }),
            ...(wire.overridden_by.project_id === undefined ? {} : { projectId: wire.overridden_by.project_id }),
            ...(wire.overridden_by.plugin === undefined
              ? {}
              : { plugin: { id: wire.overridden_by.plugin.id, name: wire.overridden_by.plugin.name } }),
          },
        }),
  };
}

export function toAppPluginSummary(wire: WirePluginSummary): AppPluginSummary {
  const ui = toAppPluginUiManifest(wire.ui);
  return {
    id: wire.id,
    displayName: wire.display_name,
    description: wire.description,
    shortDescription: wire.short_description,
    longDescription: wire.long_description,
    version: wire.version,
    enabled: wire.enabled,
    state: wire.state,
    skillCount: wire.skill_count,
    mcpServerCount: wire.mcp_server_count,
    enabledMcpServerCount: wire.enabled_mcp_server_count,
    hookCount: wire.hook_count,
    commandCount: wire.command_count,
    ...(wire.has_backend === true ? { hasBackend: true } : {}),
    hasErrors: wire.has_errors,
    diagnostics: wire.diagnostics,
    managed: wire.managed,
    source: wire.source,
    originalSource: wire.original_source,
    origin: wire.origin,
    installedAt: wire.installed_at,
    ...(wire.updated_at !== undefined ? { updatedAt: wire.updated_at } : {}),
    ...(wire.locally_modified === true ? { locallyModified: true } : {}),
    catalogId: wire.catalog_id,
    ...(wire.static_agents !== undefined
      ? {
          staticAgents: wire.static_agents.map((a) => ({
            name: a.name,
            description: a.description,
          })),
        }
      : {}),
    ...(wire.icon !== undefined ? { icon: wire.icon } : {}),
    ...(wire.trust_level !== undefined ? { trustLevel: wire.trust_level } : {}),
    ...(wire.engine_compatible !== undefined ? { engineCompatible: wire.engine_compatible } : {}),
    ...(wire.engine_required !== undefined ? { engineRequired: wire.engine_required } : {}),
    ...(wire.host_version !== undefined ? { hostVersion: wire.host_version } : {}),
    ...(wire.asset_token !== undefined ? { assetToken: wire.asset_token } : {}),
    ...(ui !== undefined ? { ui } : {}),
    ...(wire.ui_governance !== undefined
      ? { uiGovernance: toAppPluginUiGovernance(wire.ui_governance) }
      : {}),
    ...(wire.interface_locales !== undefined
      ? { interfaceLocales: wire.interface_locales }
      : {}),
  };
}

function toAppPluginSkillInfo(wire: WirePluginSkillInfo): AppPluginSkillInfo {
  return {
    name: wire.name,
    displayName: wire.display_name,
    description: wire.description,
  };
}

function toAppPluginMcpServerInfo(wire: WirePluginMcpServerInfo): AppPluginMcpServerInfo {
  return {
    name: wire.name,
    displayName: wire.display_name,
    description: wire.description,
    iconUrl: wire.icon_url,
    runtimeName: wire.runtime_name,
    enabled: wire.enabled,
    transport: wire.transport,
    command: wire.command,
    args: wire.args,
    cwd: wire.cwd,
    url: wire.url,
    envKeys: wire.env_keys,
    headerKeys: wire.header_keys,
  };
}

function toAppPluginBackendInfo(wire: WirePluginBackendInfo): AppPluginBackendInfo {
  return {
    entry: wire.entry,
    enabled: wire.enabled,
    ...(wire.env_keys !== undefined ? { envKeys: wire.env_keys } : {}),
  };
}

export function toAppPluginCapabilities(
  wire: WirePluginCapabilities | WirePluginInfo,
): AppPluginCapabilities {
  const ui = toAppPluginUiManifest(wire.ui);
  const uiGovernance =
    'ui_governance' in wire && wire.ui_governance !== undefined
      ? toAppPluginUiGovernance(wire.ui_governance)
      : undefined;
  const target =
    'target' in wire && wire.target !== undefined
      ? {
          id: wire.target.id,
          displayName: wire.target.display_name,
          ...(wire.target.version !== undefined ? { version: wire.target.version } : {}),
          ...(wire.target.description !== undefined ? { description: wire.target.description } : {}),
          ...(wire.target.icon !== undefined ? { icon: wire.target.icon } : {}),
          hookCount: wire.target.hook_count,
          ...(wire.target.has_backend === true ? { hasBackend: true } : {}),
        }
      : undefined;
  return {
    ...(target !== undefined ? { target } : {}),
    skills: wire.skills.map(toAppPluginSkillInfo),
    mcpServers: wire.mcp_servers.map(toAppPluginMcpServerInfo),
    ...(wire.hooks !== undefined
      ? {
          hooks: wire.hooks.map((h) => ({
            event: h.event,
            ...(h.matcher !== undefined ? { matcher: h.matcher } : {}),
            command: h.command,
            ...(h.timeout !== undefined ? { timeout: h.timeout } : {}),
          })),
        }
      : {}),
    ...(wire.backend !== undefined ? { backend: toAppPluginBackendInfo(wire.backend) } : {}),
    ...(wire.static_agents !== undefined
      ? {
          staticAgents: wire.static_agents.map((a) => ({
            name: a.name,
            description: a.description,
          })),
        }
      : {}),
    ...(wire.trust_level !== undefined ? { trustLevel: wire.trust_level } : {}),
    ...(ui !== undefined ? { ui } : {}),
    ...(uiGovernance !== undefined ? { uiGovernance } : {}),
  };
}

function toAppPluginMarketplaceLocale(
  locale: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (locale === undefined) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(locale)) {
    if (key === 'default_locale') {
      out['defaultLocale'] = value;
      continue;
    }
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      const block = value as Record<string, unknown>;
      out[key] = {
        displayName: block['display_name'] ?? block['displayName'],
        shortDescription: block['short_description'] ?? block['shortDescription'],
        longDescription: block['long_description'] ?? block['longDescription'],
        cliDescription: block['cli_description'] ?? block['cliDescription'],
      };
      continue;
    }
    out[key] = value;
  }
  return out;
}

export function toAppPluginMarketplaceEntry(
  wire: WirePluginMarketplaceEntry,
): AppPluginMarketplaceEntry {
  return {
    id: wire.id,
    tier: wire.tier,
    displayName: wire.display_name,
    description: wire.description,
    shortDescription: wire.short_description,
    longDescription: wire.long_description,
    cliDescription: wire.cli_description,
    homepage: wire.homepage,
    keywords: wire.keywords,
    version: wire.version,
    sha256sum: wire.sha256sum,
    source: wire.source,
    capabilityId: wire.capability_id,
    installed: wire.installed,
    updateAvailable: wire.update_available,
    iconUrl: wire.icon_url,
    defaultLocale: wire.default_locale,
    locale: toAppPluginMarketplaceLocale(wire.locale),
    platforms: wire.platforms,
    distribution:
      wire.distribution === undefined
        ? undefined
        : {
            category: wire.distribution.category,
            region: wire.distribution.region,
            defaultInstall: wire.distribution.default_install,
            weight: wire.distribution.weight,
            userLevel: wire.distribution.user_level,
          },
    billing: wire.billing,
  };
}

export function toAppCustomPluginMarketplace(
  wire: WireCustomPluginMarketplace,
): AppCustomPluginMarketplace {
  return {
    id: wire.id,
    pluginId: wire.plugin_id,
    title: wire.title,
    url: wire.url,
    entries: wire.entries.map((entry) => ({
      id: entry.id,
      displayName: entry.display_name,
      shortDescription: entry.short_description,
      longDescription: entry.long_description,
      version: entry.version,
      iconUrl: entry.icon_url,
      homepage: entry.homepage,
      shareUrl: entry.share_url,
      sha256sum: entry.sha256sum,
      installSource: entry.install_source,
    })),
    ...(wire.error !== undefined ? { error: wire.error } : {}),
  };
}

export function toAppMcpAuthStatus(wire: WireMcpAuthStatus): AppMcpAuthStatus {
  return {
    name: wire.name,
    authStatus: wire.auth_status,
  };
}

export function toWireMcpServerLocator(locator: AppMcpServerLocator): WireMcpServerLocator {
  if (locator.source === 'global') return { source: 'global', name: locator.name };
  return { source: 'plugin', plugin_id: locator.pluginId, server_name: locator.serverName };
}

export function toAppMcpAuthBeginResult(wire: WireMcpAuthBeginResult): AppMcpAuthBeginResult {
  if (wire.status === 'already-authorized') return { status: 'already-authorized' };
  return {
    status: 'authorization-required',
    flowId: wire.flow_id,
    authorizationUrl: wire.authorization_url,
  };
}

export function toWireMcpEditTarget(target: AppMcpEditTarget): WireMcpEditTarget {
  return target.scope === 'global' ? { scope: 'global' } : { scope: 'project', project_id: target.projectId };
}

export function toAppMcpEntry(wire: WireMcpEntry): AppMcpEntry {
  return {
    name: wire.name,
    source: wire.source,
    scope: wire.scope,
    ...(wire.config_path === undefined ? {} : { configPath: wire.config_path }),
    ...(wire.project_id === undefined ? {} : { projectId: wire.project_id }),
    ...(wire.project_dir === undefined ? {} : { projectDir: wire.project_dir }),
    ...(wire.plugin === undefined ? {} : { plugin: { id: wire.plugin.id, name: wire.plugin.name } }),
    ...(wire.description === undefined ? {} : { description: wire.description }),
    transport: wire.transport,
    summary: wire.summary,
    enabled: wire.enabled,
    editable: wire.editable,
    managed: wire.managed,
    ...(wire.overridden_by === undefined ? {} : { overriddenBy: { source: wire.overridden_by.source } }),
  };
}

export function toAppMcpEntryContent(wire: WireMcpEntryContent): AppMcpEntryContent {
  return {
    name: wire.name,
    scope: wire.scope,
    configPath: wire.config_path,
    entry: wire.entry,
  };
}

export function toAppMcpParseResult(wire: WireMcpParseResult): AppMcpParseResult {
  return {
    servers: wire.servers.map((server) => ({ name: server.name, transport: server.transport, entry: server.entry })),
    errors: wire.errors.map((error) => ({
      ...(error.server === undefined ? {} : { server: error.server }),
      code: error.code,
      ...(error.field === undefined ? {} : { field: error.field }),
      message: error.message,
    })),
  };
}

export function toAppEvent(wire: WireEvent): AppEvent {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const w = wire as any;
  switch (w.type) {
    case 'session': {
      const session = toAppSession(w.session);
      if (w.change === 'created') return { type: 'sessionCreated', session };
      if (w.change === 'deleted') return { type: 'sessionDeleted', sessionId: session.id };
      if (w.change === 'archived') {
        return { type: 'sessionArchived', sessionId: session.id, workspaceId: session.workspaceId };
      }
      if (w.change === 'restored') return { type: 'sessionRestored', sessionId: session.id };
      return {
        type: 'sessionWorkChanged',
        sessionId: session.id,
        busy: session.busy,
        mainTurnActive: session.mainTurnActive,
        pendingInteraction: session.pendingInteraction,
        lastTurnReason: session.lastTurnReason,
        session,
      };
    }

    case 'workspace':
      if (w.change === 'created') {
        return { type: 'workspaceCreated', workspace: toAppWorkspace(w.workspace) };
      }
      if (w.change === 'updated') {
        return { type: 'workspaceUpdated', workspace: toAppWorkspace(w.workspace) };
      }
      return {
        type: 'workspaceDeleted',
        workspaceId: w.workspace.id,
        root: w.workspace.root,
      };

    case 'config':
      return {
        type: 'configChanged',
        changedFields: [],
        config: toAppConfig(w.config),
        warnings: w.warnings,
      };

    case 'invalidated':
      if ((wire as { readonly kind?: unknown }).kind === 'plugins') {
        return { type: 'pluginsChanged' };
      }
      return { type: 'modelCatalogChanged', changed: [], unchanged: [], failed: [] };

    case 'event.plugin.changed':
      return { type: 'pluginsChanged' };

    case 'event.capability.changed':
      return {
        type: 'capabilityChanged',
        capabilityId: w.capability_id,
        install: toAppCapabilityInstallProgress(w.install),
      };

    case 'event.host.changed':
      return {
        type: 'hostsChanged',
        hosts: Array.isArray(w.hosts) ? w.hosts.map((host: WireHost) => toAppHost(host)) : [],
      };

    case 'ui_preferences': {
      const event = wire as { readonly revision?: unknown; readonly changed?: unknown };
      if (typeof event.revision !== 'number' || typeof event.changed !== 'object' || event.changed === null) {
        return { type: 'unknown', raw: wire };
      }
      return { type: 'uiPreferencesChanged', revision: event.revision, changed: event.changed as Record<string, unknown> };
    }

    case 'project.updated': {
      const event = wire as {
        readonly project_id?: unknown;
        readonly areas?: unknown;
        readonly area?: unknown;
        readonly created_at?: unknown;
        readonly updated_at?: unknown;
      };
      const areas = Array.isArray(event.areas)
        ? (event.areas.filter((item): item is string => typeof item === 'string') as AppProjectChangeArea[])
        : typeof event.area === 'string'
          ? [event.area as AppProjectChangeArea]
          : undefined;
      if (typeof event.project_id === 'string' && areas !== undefined) {
        const updatedAt =
          typeof event.updated_at === 'string'
            ? event.updated_at
            : typeof event.created_at === 'string'
              ? event.created_at
              : undefined;
        return {
          type: 'projectUpdated',
          projectId: event.project_id,
          areas,
          ...(updatedAt === undefined ? {} : { updatedAt }),
        };
      }
      return { type: 'unknown', raw: wire };
    }

    case 'session.threads.updated': {
      const event = wire as {
        readonly session_id?: unknown;
        readonly thread_id?: unknown;
        readonly threads?: unknown;
      };
      if (typeof event.session_id === 'string') {
        const rawThreads = Array.isArray(event.threads)
          ? (event.threads as WireProjectThread[]).map((thread) => toAppProjectThread(thread))
          : undefined;
        return {
          type: 'sessionThreadsUpdated',
          sessionId: event.session_id,
          ...(typeof event.thread_id === 'string' ? { threadId: event.thread_id } : {}),
          ...(rawThreads === undefined ? {} : { threads: rawThreads }),
        };
      }
      return { type: 'unknown', raw: wire };
    }

    case 'event.session.access_changed': {
      const w = wire as unknown as {
        session_id: string;
        writable: boolean;
        reason?: 'takeover' | 'released' | 'acquired';
        holder?: Parameters<typeof toAppLockHolder>[0];
      };
      return {
        type: 'sessionAccessChanged',
        sessionId: w.session_id,
        writable: w.writable,
        ...(w.reason === undefined ? {} : { reason: w.reason }),
        ...(w.holder === undefined ? {} : { holder: toAppLockHolder(w.holder) }),
      };
    }
    default:
      return { type: 'unknown', raw: wire };
  }
}

export function toAppHost(wire: WireHost): AppHost {
  return {
    id: wire.id,
    host: wire.host,
    identityFile: wire.identity_file,
    remoteBin: wire.remote_bin,
    name: wire.name,
    enabled: wire.enabled,
    status: wire.status,
    remoteVersion: wire.remote_version,
    connectError: wire.connect_error,
    connectFailure: wire.connect_failure as AppHost['connectFailure'],
  };
}

export function toAppModel(wire: WireModel): AppModel {
  return {
    id: wire.model,
    provider: wire.provider,
    model: wire.model,
    displayName: wire.display_name,
    maxContextSize: wire.max_context_size,
    capabilities: wire.capabilities,
    supportEfforts: wire.support_efforts,
    defaultEffort: wire.default_effort,
    fold: wire.fold,
    upgrade:
      wire.upgrade === undefined
        ? undefined
        : { model: wire.upgrade.model, retirementAt: wire.upgrade.retirement_at },
  };
}

export function toAppProvider(wire: WireProvider): AppProvider {
  return {
    id: wire.id,
    displayName: wire.display_name,
    type: wire.type,
    baseUrl: wire.base_url,
    defaultModel: wire.default_model,
    hasApiKey: wire.has_api_key,
    status: wire.status,
    models: wire.models,
    ...(wire.registry === undefined
      ? {}
      : {
          registry: {
            id: wire.registry.id,
            url: wire.registry.url,
            excluded: [...wire.registry.excluded],
          },
        }),
  };
}

export function toAppCatalogProvider(wire: WireCatalogProvider): AppCatalogProvider {
  return {
    id: wire.id,
    name: wire.name,
    wireType: wire.wire_type,
    baseUrl: wire.base_url,
    guessed: wire.guessed,
    needsBaseUrl: wire.needs_base_url,
    rejected: wire.rejected,
    rejectReason: wire.reject_reason,
    envKey: wire.env_key,
    models: wire.models.map((model) => ({
      id: model.id,
      name: model.name,
      maxContextSize: model.max_context_size,
      capabilities: model.capabilities,
      reasoning: model.reasoning,
      ...(model.max_output_size !== undefined ? { maxOutputSize: model.max_output_size } : {}),
      ...(model.support_efforts !== undefined ? { supportEfforts: model.support_efforts } : {}),
      ...(model.off_effort !== undefined ? { offEffort: model.off_effort } : {}),
    })),
  };
}

export function toAppConfig(wire: WireConfig): AppConfig {
  const providers: Record<string, { type: string; baseUrl?: string; defaultModel?: string; hasApiKey: boolean }> = {};
  for (const [id, provider] of Object.entries(wire.providers)) {
    providers[id] = {
      type: provider.type,
      baseUrl: provider.base_url,
      defaultModel: provider.default_model,
      hasApiKey: provider.has_api_key,
    };
  }
  return {
    providers,
    defaultProvider: wire.default_provider,
    defaultModel: wire.default_model,
    secondaryModel: wire.secondary_model as AppConfig['secondaryModel'],
    autoReview: isPlainAutoReview(wire['auto_review']),
    promptPrediction: isPlainPromptPrediction(wire['prompt_prediction']),
    models: wire.models,
    thinking: wire.thinking as { enabled?: boolean; effort?: string } | undefined,
    planMode: wire.plan_mode,
    yolo: wire.yolo,
    defaultPermissionMode: wire.default_permission_mode,
    defaultPlanMode: wire.default_plan_mode,
    autoSessionTitle: wire.auto_session_title,
    permission: wire.permission,
    hooks: wire.hooks,
    services: wire.services,
    mergeAllAvailableSkills: wire.merge_all_available_skills,
    extraSkillDirs: wire.extra_skill_dirs,
    loopControl: wire.loop_control,
    background: wire.background,
    experimental: wire.experimental,
    telemetry: wire.telemetry,
    disableFeedbackSurvey: wire.disable_feedback_survey,
    updateChannel: wire.update_channel,
    raw: wire.raw,
    warnings: wire.warnings,
  };
}

function isPlainAutoReview(raw: unknown): AppConfig['autoReview'] {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const model = typeof record['model'] === 'string' ? record['model'] : undefined;
  const effort = typeof record['effort'] === 'string' ? record['effort'] : undefined;
  const timeoutRaw = record['timeoutMs'] ?? record['timeout_ms'];
  const timeoutMs = typeof timeoutRaw === 'number' ? timeoutRaw : undefined;
  if (model === undefined && effort === undefined && timeoutMs === undefined) return {};
  return {
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  };
}

function isPlainPromptPrediction(raw: unknown): AppConfig['promptPrediction'] {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const enabled = (raw as Record<string, unknown>)['enabled'];
  return typeof enabled === 'boolean' ? { enabled } : {};
}

export function toAppProjectFile(wire: WireProjectFile): AppProjectFile {
  return camelKeys(wire);
}

export function toAppProjectMemoryEntry(wire: WireProjectMemoryEntry): AppProjectMemoryEntry {
  return camelKeys(wire);
}

export function toAppProjectMemoryDetail(wire: WireProjectMemoryDetail): AppProjectMemoryDetail {
  return camelKeys(wire);
}

function toAppProjectRole(wire: WireProjectRole): AppProjectRole {
  const { access, ...role } = wire;
  return { ...camelKeys(role), ...(access === undefined ? {} : { access: toAppRoleAccess(access) }) };
}

function toAppRoleAccess(wire: NonNullable<WireProjectRole['access']>): AppProjectRoleAccess {
  return {
    off: wire.off,
    ...(wire.off_tools === undefined || wire.off_tools.length === 0 ? {} : { offTools: wire.off_tools }),
    servers: wire.servers,
    newServers: wire.new_servers,
  };
}

export function toWireProjectRoleInput(input: PutProjectRoleInput): Record<string, unknown> {
  const { access, ...fields } = input;
  if (access === undefined || access === null) return { ...snakeKeys(fields), ...(access === null ? { access } : {}) };
  return {
    ...snakeKeys(fields),
    access: {
      off: access.off,
      ...(access.offTools === undefined || access.offTools.length === 0 ? {} : { off_tools: access.offTools }),
      servers: access.servers,
      new_servers: access.newServers,
    },
  };
}

export function toPutProjectRoleResult(wire: WirePutProjectRoleResponse): PutProjectRoleResult {
  return {
    role: toAppProjectRole(wire.role),
    created: wire.created,
    changes: wire.changes.map((change) => ({
      ...change,
      field: change.field === 'when_to_use' ? 'whenToUse' : change.field,
    })),
  };
}

export function toAppProjectSummary(wire: WireProjectSummary): AppProjectSummary {
  return camelKeys(wire);
}

export function toAppProjectDetail(wire: WireProjectDetail): AppProjectDetail {
  const { roles, pins, ...detail } = wire;
  return { ...camelKeys(detail), pins: camelKeys(pins), roles: roles.map(toAppProjectRole) };
}

export function toAppProjectThread(wire: WireProjectThread): AppProjectThread {
  return camelKeys(wire);
}

export function toSessionThreadsSnapshot(wire: WireListSessionThreadsResponse): SessionThreadsSnapshot {
  const { threads, pendingMessages = [], mainFolderUsers = [] } = camelKeys(wire);
  return { threads, pendingMessages, mainFolderUsers };
}

export function wireEventSessionId(wire: WireEvent): string {
  if ('session' in wire) return (wire.session as WireSession).id;
  if ('session_id' in wire && typeof wire.session_id === 'string') return wire.session_id;
  return '__global__';
}

function toAppLockHolder(wire: {
  pid: number;
  hostname: string;
  client_identity: string;
  client_display_name?: string;
  started_at: number;
}) {
  return {
    pid: wire.pid,
    hostname: wire.hostname,
    clientIdentity: wire.client_identity,
    ...(wire.client_display_name === undefined ? {} : { clientDisplayName: wire.client_display_name }),
    startedAt: wire.started_at,
  };
}
