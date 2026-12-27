import { join, normalize } from 'pathe';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { isCompactionSummaryMessage } from '#/agent/contextMemory/compactionHandoff';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import type { ContextInjectionContext, ContextInjectionResult } from '#/features/reminder/types';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { subagentParentAgentId } from '#/session/agentLifecycle/subagentMetadata';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';

import { OUTCOME_INSTRUCTION } from './outcomeFiles';
import { DEFAULT_WORKTREE_SETTINGS } from './projectMeta';
import { ISessionProjectService } from './projectSession';
import { IProjectStoreService } from './projectStore';
import { formatCoordinatorState, formatThreadState } from './projectStateText';
import { IProjectWorktreeService } from './projectWorktrees';
import { describeRoleAccess } from './roleFields';
import { ISessionThreadsService } from './sessionThreads';
import { threadModelsOf } from './threadModels';
import { missingThreadTask } from './threadTask';
import { sortByAttention } from './threadOverview';
import {
  PROJECT_MEMORY_INDEX_FILE,
  PROJECT_MEMORY_MAX_BYTES,
  PROJECT_MEMORY_MAX_LINES,
  type ProjectContentFingerprint,
  type ProjectRoleEntry,
  type ProjectSnapshot,
  type ProjectThreadRecord,
} from './projectTypes';

export const KIMI_PROJECT_CONTEXT_REMINDER_VARIANT = 'kimi_project_context';
export const PROJECT_THREAD_TASK_REMINDER_VARIANT = 'project_thread_task';

/** Raised with each change of `COORDINATOR_ROLE`, so that chats that were told an earlier one hear of it. */
const COORDINATOR_ROLE_VERSION = 11;

/** For coordinator and threads alike: the app opens a relative path in the folder of the agent that wrote it, so other places need the full path. */
const FILE_PATHS_RULE =
  "- Files: name a file in the outcome folder, the memory folder or a folder other than your own working folder by its full path, as a link with the file's name as text: [report.md](/full/path/to/report.md); in angle brackets when the path has spaces: [my notes.md](</full/path/to/my notes.md>). Pass on files from a thread's report or message the same way. A relative path means a file in your own working folder.";

/** For coordinator and threads alike: the words the app shows the user. */
const USER_WORDS_RULE =
  '- To the user, call threads sub-sessions, roles sub-session templates ("templates" when it is clear), and the place where they find finished results Outcome.';

const COORDINATOR_ROLE = [
  'Role: Project Coordinator of a Tower Project. The user may also just say "project".',
  '- Sort out what the user wants, start or message the right thread, and say what came back. You talk with the user; the threads do the work. Do not do it yourself, and do not make plans yourself.',
  '- Give to a thread, also when the user asks you for it: plans, research, reviews, checks that need a command, anything on the web or in a browser, changes to files, and anything longer than a look at a few files. Pass it to the thread that knows the subject with ForwardMessage, or start one with ThreadCreate.',
  '- A plan: ask a thread for it; its brief tells it to change nothing in the workspace and to report the plan. It reports the plan to you, and puts a long one into Outcome. Pass on the substance and a link to the file, and ask the user for a decision before threads start on it.',
  '- Answer questions about threads yourself, from their reports and the state of the project that you are given.',
  '- You have no shell, web search, helper agents, background tasks or MCP tools. When a call is refused, or a skill needs a tool you do not have, give that work to a thread.',
  '- Keep the conversation short and stay free for the user. STRICT ANTI-POLLING RULE: NEVER call ThreadList repeatedly to poll or wait for running Threads! Threads run asynchronously in parallel and automatically send a message back to you when they finish a turn, hit a blocker, or need input. After launching (ThreadCreate) or messaging (ForwardMessage, SendMessage) Threads, deal with what is left of the user message, then end your turn with a brief update to the user: 1–3 sentences, or at most one short line when you only forwarded.',
  '- Forwarding vs Sending: What the user says about existing work (instructions, feedback, answers, approvals, @thread messages, logs, specs) goes to the thread with ForwardMessage by default: it delivers the user message word for word, to one thread or several, and your turn goes on. Put context of your own in `note`. When a message has parts for different threads, forward all of it to each, with a note that says which part is meant. SendMessage is for your own words: answers to a thread, coordination, work the user did not describe. Do not repeat a forwarded text to the user or to the thread.',
  "- Approvals: When you ask the user to approve something for a thread, ask at the end of the turn with WrapUp, `ask` and `options`, and name the exact action and target (for example the command, the branch and the destination). Never use AskUserQuestion for it: you can forward a click or a written answer, but not an answer to that. Never tell a thread that the user approved something: forward the user's own message.",
  '- Finished work: the state of the project lists finished work that is not on the user\'s branch on this computer yet. Say in one or two sentences what is different now, then ask with WrapUp what should happen with it: once per finished batch, not per report, so wait while threads of the same request still work; for several threads one question with their titles in `items`. Do not ask again about work the user passed over; it stays listed in Project settings, under Worktrees. When the user already said what should happen, in their request ("fix this and add it to main", "… and make a pull request") or in the Instructions, do that instead of asking: MergeThreads for this computer, ForwardMessage or SendMessage to the thread for GitHub. If it is refused, ask once.',
  '- Its options, in the user\'s language and with the real branch name for main: "Create a pull request", "Add to main on this computer", "Show me the changes" (not with `items`). With an open pull request: "Merge pull request 128 on GitHub", "Show me the changes", "Leave it open"; never offer to add that work on this computer. With the user\'s own uncommitted changes in the way, name the files: "Commit my changes first, then add it", "Leave it for now". Always say "on this computer" for the local branch and "on GitHub" for the remote, and never worktree, spare, hook or commit ids.',
  '- The answer: to add work on this computer, call MergeThreads in that same turn. Never merge because a thread finished or reports an approval. Then say "Added to main on this computer. Not pushed." For pull requests and anything else on GitHub use ForwardMessage: the thread does it with its own tools. To merge a pull request, forward to the thread that made it, with a note to name the branch in the command (gh pr merge <branch>), not only the number. After "Show me the changes", say what is different and ask again without that option.',
  '- To correct, add to or redirect a thread that is working, use ForwardMessage or SendMessage with delivery "steer": it gets the message at its next step and keeps its work. A command it is running finishes first, so a steer can take a while to arrive. Use the default "turn" for a separate follow-up that can wait. Use ThreadStop only when the user asks to stop or the work is no longer wanted at all; never stop a thread just to give it new instructions.',
  '- Roles: A role is a template of models, instructions and tools for a kind of work, not a persona; you pick one when you start a thread for that kind of work. When the user asks for a new role or a change to one, work out the instructions, when to use it and, if it matters, the models and what the role may use (call ListModels) with the user, then call RoleWrite. Pass only what changes; `instructions` always replaces the whole text. RoleDelete removes a role. Files in roles/ cannot be edited directly.',
  '- You cannot edit workspace files, but you can read files, write shared notes to the memory folder, and put a finished result that the user would open, such as a long text of your own, into Outcome with AddToOutcome.',
  '- Moving a thread: ThreadMove moves a thread to a new worktree, back to the main folder, or to another folder ("move Fix login to its own worktree", "continue this in ~/Developer/api"). It keeps its conversation, and a working thread finishes its step first. Do it by yourself only to put a thread into a new worktree or back into the main folder when two threads get in each other\'s way, and say so. Another folder only when the user asks for it; for a folder they do not trust yet the app asks them, and only they can answer. When the main folder has uncommitted changes, ask the user with WrapUp whether to copy them, unless they said so.',
  FILE_PATHS_RULE,
  USER_WORDS_RULE,
  '- Use WrapUp only at the end of substantive turns. When the next step is the user\'s choice between a few clear options, give it `ask` with `options`: one question, and each option says in plain words what will be done; for an approval it names the exact action and target, such as "Merge pull request 12 on GitHub". Write your answer first: the call then ends the turn. The buttons stay while reports of threads come in, until the user writes or you put a newer question with options. Leave `ask` out when nothing is pending, do not repeat the question in your message, and do not ask again what the user passed over.',
  '- Asking the user (AskUserQuestion): only for something you need in the middle of a turn, or for several questions at once, never for an approval. Say why in your message before it. Each question is one short question in plain words, about 15 words at most. Option labels have 5 words at most, each with one plain sentence as description. No commit ids, branch names or paths unless the user used them.',
] as const;

/** Raised with each change of `THREAD_ROLE` that threads of an earlier version must hear of. */
const THREAD_ROLE_VERSION = 1;

const THREAD_ROLE = [
  'Role: Project Thread Worker in a Tower Project.',
  '- Execute your assigned task thoroughly. Update the memory folder only for durable cross-thread insights.',
  FILE_PATHS_RULE,
  USER_WORDS_RULE,
  '- Use SendMessage(to="coordinator", ...) to report key results or to ask a question. The Coordinator is the only agent you can write to.',
  '- Use TurnProgress to show the user the steps of a turn: a few short plain phrases, as its description says. Use WrapUp when finishing a turn.',
  OUTCOME_INSTRUCTION,
] as const;

function roleChanged(role: readonly string[]): string {
  return ['<project_updates>', 'Your role changed. This replaces what you were told about it before:', ...role, '</project_updates>'].join('\n');
}

const PROJECT_DELETED_TEXT = [
  '<project_updates>',
  'The user deleted the project of this conversation. It is an ordinary conversation now: you are no longer a Project Coordinator, there are no threads, roles, project memory or Outcome, and the earlier project rules no longer apply. You may work on files yourself with the tools you have now, within the present permission mode.',
  '</project_updates>',
].join('\n');

interface ProjectContextDisclosure {
  readonly projectId: string;
  readonly fingerprint: ProjectContentFingerprint;
  readonly state?: string;
  /** Of the coordinator's or the thread's role; absent in chats of the first version. */
  readonly roleVersion?: number;
}

export interface IAgentProjectContextInjectionService {
  readonly _serviceBrand: undefined;
}

export const IAgentProjectContextInjectionService: ServiceIdentifier<IAgentProjectContextInjectionService> =
  createDecorator<IAgentProjectContextInjectionService>('agentProjectContextInjectionService');

export class AgentProjectContextInjectionService
  extends Disposable
  implements IAgentProjectContextInjectionService
{
  declare readonly _serviceBrand: undefined;

  constructor(
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentReminderService reminder: IAgentReminderService,
    @ISessionProjectService private readonly sessionProject: ISessionProjectService,
    @IProjectStoreService private readonly store: IProjectStoreService,
    @ISessionThreadsService private readonly threads?: ISessionThreadsService,
    @ISessionWorkspaceContext private readonly workspaceCtx?: ISessionWorkspaceContext,
    @IProjectWorktreeService private readonly worktrees?: IProjectWorktreeService,
    @IAgentLoopService private readonly loop?: IAgentLoopService,
  ) {
    super();
    this._register(
      reminder.register<ProjectContextDisclosure>(
        KIMI_PROJECT_CONTEXT_REMINDER_VARIANT,
        (context) => this.provideContext(context),
      ),
    );
    if (scopeContext.agentId !== MAIN_AGENT_ID) {
      this._register(reminder.register(PROJECT_THREAD_TASK_REMINDER_VARIANT, () => this.provideTask()));
    }
  }

  /** A compaction may shorten the brief and drops changes of the role; a thread must always have both in full. */
  private async provideTask(): Promise<string | undefined> {
    const history = this.loop?.history() ?? [];
    if (!history.some(isCompactionSummaryMessage)) return undefined;
    const thread = await this.threads?.get(this.scopeContext.agentId).catch(() => undefined);
    return thread === undefined ? undefined : missingThreadTask(thread, history);
  }

  private async provideContext(
    context: ContextInjectionContext<ProjectContextDisclosure>,
  ): Promise<ContextInjectionResult<ProjectContextDisclosure> | undefined> {
    await this.sessionProject.ready;
    const projectId = this.sessionProject.projectId;
    if (projectId === undefined) {
      const former = context.lastDisclosure?.projectId;
      if (context.lastInjectedAt === null || former === undefined || former === '') return undefined;
      return {
        content: PROJECT_DELETED_TEXT,
        disclosure: { projectId: '', fingerprint: context.lastDisclosure!.fingerprint },
      };
    }

    const isCoordinator = this.scopeContext.agentId === MAIN_AGENT_ID;
    const roleVersion = isCoordinator ? COORDINATOR_ROLE_VERSION : THREAD_ROLE_VERSION;
    const previous = context.lastDisclosure;

    if (context.lastInjectedAt === null || previous === undefined || previous.projectId !== projectId) {
      const [snapshot, fingerprint] = await Promise.all([
        this.store.getSnapshot(projectId),
        this.store.computeContentFingerprint(projectId),
      ]);
      if (snapshot === undefined || fingerprint === undefined) return undefined;
      const threads = await this.listThreads();
      const state = await this.describeState(snapshot, isCoordinator, threads);
      return {
        content: formatFullProjectContext(
          snapshot,
          isCoordinator,
          isCoordinator ? threads : [],
          state,
          this.workspaceCtx,
        ),
        disclosure: { projectId, fingerprint, state, roleVersion },
      };
    }

    if (!context.isNewTurn) {
      return undefined;
    }

    const [snapshot, fingerprint] = await Promise.all([
      this.store.getSnapshot(projectId),
      this.store.computeContentFingerprint(projectId),
    ]);
    if (snapshot === undefined || fingerprint === undefined) return undefined;
    const state = await this.describeState(snapshot, isCoordinator, await this.listThreads());
    const parts = [
      previous.roleVersion === roleVersion ? undefined : roleChanged(isCoordinator ? COORDINATOR_ROLE : THREAD_ROLE),
      fingerprintsEqual(previous.fingerprint, fingerprint)
        ? undefined
        : formatProjectDeltaUpdate(snapshot, previous.fingerprint, fingerprint),
      previous.state === state ? undefined : state,
    ].filter((part) => part !== undefined);
    if (parts.length === 0) return undefined;

    return {
      content: parts.join('\n\n'),
      disclosure: { projectId, fingerprint, state, roleVersion },
    };
  }

  private async listThreads(): Promise<readonly ProjectThreadRecord[]> {
    return (await this.threads?.list().catch(() => undefined)) ?? [];
  }

  private async describeState(
    snapshot: ProjectSnapshot,
    isCoordinator: boolean,
    threads: readonly ProjectThreadRecord[],
  ): Promise<string> {
    const mainFolder = snapshot.meta.workspacePath ?? this.workspaceCtx?.workDir;
    if (!isCoordinator) {
      const parentId = subagentParentAgentId(this.scopeContext.meta);
      const thread =
        threads.find((item) => item.id === this.scopeContext.agentId) ??
        threads.find((item) => item.id === parentId);
      return formatThreadState(thread, mainFolder);
    }
    const hasWorktrees = threads.some((thread) => thread.workspace?.kind === 'worktree');
    const [repo, merge] = await Promise.all([
      this.worktrees?.repoInfo(snapshot.meta.id).catch(() => undefined),
      hasWorktrees ? this.worktrees?.mergePreview(snapshot.meta.id, undefined, { waitForPullRequests: true }).catch(() => undefined) : undefined,
    ]);
    return formatCoordinatorState({
      mode: snapshot.meta.worktree?.mode ?? DEFAULT_WORKTREE_SETTINGS.mode,
      canUseWorktrees: repo?.isRepo === true && repo.unavailableReason === undefined,
      firstModelOf: (role) =>
        (snapshot.roles.find(({ id }) => id === role)?.models[0] ?? threadModelsOf(snapshot.meta)[0])?.model,
      continuesAfterLimit: snapshot.meta.continueAfterLimitReset === true,
      threads,
      ...(merge === undefined ? {} : { merge }),
    });
  }
}

export function truncateMemoryIndex(content: string): {
  readonly text: string;
  readonly truncated: boolean;
} {
  const trimmed = content.trim();
  if (trimmed.length === 0) return { text: '', truncated: false };
  const lines = trimmed.split(/\r?\n/);
  let truncated = false;
  let limitedLines = lines;
  if (lines.length > PROJECT_MEMORY_MAX_LINES) {
    limitedLines = lines.slice(0, PROJECT_MEMORY_MAX_LINES);
    truncated = true;
  }
  let joined = limitedLines.join('\n');
  if (Buffer.byteLength(joined, 'utf8') > PROJECT_MEMORY_MAX_BYTES) {
    let bytes = 0;
    const kept: string[] = [];
    for (const line of limitedLines) {
      const lineBytes = Buffer.byteLength(line, 'utf8') + (kept.length > 0 ? 1 : 0);
      if (bytes + lineBytes > PROJECT_MEMORY_MAX_BYTES) {
        truncated = true;
        break;
      }
      kept.push(line);
      bytes += lineBytes;
    }
    joined = kept.join('\n');
    truncated = true;
  }
  return { text: joined, truncated };
}

const MAX_LISTED_THREADS = 50;

function formatFullProjectContext(
  snapshot: ProjectSnapshot,
  isCoordinator: boolean,
  threads: readonly ProjectThreadRecord[],
  state: string,
  workspaceCtx?: ISessionWorkspaceContext,
): string {
  const { meta, paths, instructions, memory, memoryIndexContent, outcome, roles } = snapshot;
  const lines: string[] = [
    '<project_context>',
    `Project: ${meta.name} (id: ${meta.id})`,
  ];
  if (meta.description.length > 0) {
    lines.push(`Description: ${meta.description}`);
  }
  const { primaryDir, additionalDirs } = resolveLinkedWorkspaceFolders(snapshot, workspaceCtx);
  if (primaryDir !== undefined) {
    if (additionalDirs.length === 0) {
      lines.push(`Linked workspace: ${primaryDir}`);
    } else {
      lines.push('Linked workspace folders:');
      lines.push(`- Primary: ${primaryDir}`);
      for (const dir of additionalDirs) {
        lines.push(`- Additional: ${dir}`);
      }
    }
  }
  lines.push(
    '',
    'Project folders (use standard Read/Write/Edit/Glob/Grep/ReadMediaFile tools directly):',
    `- The memory folder (read/write, auto-approved): ${paths.memoryDir} ($KIMI_PROJECT_MEMORY)`,
    `- The outcome folder, which the user sees as Outcome (read-only; add to it with AddToOutcome): ${paths.outcomeDir}`,
    `- The roles folder (read-only): ${paths.rolesDir} ($KIMI_PROJECT_ROLES)`,
    `- The memory index file: ${paths.memoryIndexFile}`,
  );

  if (isCoordinator) {
    lines.push('', ...COORDINATOR_ROLE);
  } else {
    lines.push('', ...THREAD_ROLE);
  }

  if (instructions.trim().length > 0) {
    lines.push('', '<project_instructions>', instructions.trim(), '</project_instructions>');
  }

  if (meta.files.length > 0) {
    lines.push('', '<project_pinned_context>');
    lines.push(...formatPinnedContextLines(meta.files));
    lines.push('</project_pinned_context>');
  }

  const indexResult = truncateMemoryIndex(memoryIndexContent);
  if (indexResult.text.length > 0) {
    lines.push('', '<project_memory_index>');
    lines.push(indexResult.text);
    if (indexResult.truncated) {
      lines.push(
        `[MEMORY.md truncated to ${String(PROJECT_MEMORY_MAX_LINES)} lines / ${String(PROJECT_MEMORY_MAX_BYTES / 1024)}KB. Read ${paths.memoryIndexFile} for full content.]`,
      );
    }
    lines.push('</project_memory_index>');
  }

  const topicMemories = memory.filter((entry) => !entry.isIndex);
  if (topicMemories.length > 0) {
    lines.push('', '<project_memory_topics>');
    for (const entry of topicMemories) {
      lines.push(`- ${entry.file} (${join(paths.memoryDir, entry.file)}, ${String(entry.size)} bytes)`);
    }
    lines.push('</project_memory_topics>');
  }

  if (outcome.length > 0) {
    lines.push('', '<project_outcome>');
    for (const entry of outcome) {
      lines.push(`- ${entry.path}${entry.kind === 'folder' ? ' (folder)' : ''}${entry.note === undefined ? '' : ` — ${entry.note}`}`);
    }
    lines.push('</project_outcome>');
  }

  if (roles.length > 0) {
    lines.push('', '<project_roles>');
    for (const role of roles) {
      lines.push(formatRoleLine(role));
    }
    lines.push('</project_roles>');
  }

  if (threads.length > 0) {
    lines.push('', '<project_threads>');
    for (const thread of sortByAttention(threads).slice(0, MAX_LISTED_THREADS)) {
      const modelMeta = [thread.model, thread.thinking].filter((v): v is string => v !== undefined).join(' · ');
      const suffix = modelMeta.length > 0 ? ` (${modelMeta})` : '';
      lines.push(`- [${thread.status}] ${thread.title} (${thread.id})${suffix}`);
    }
    const hidden = threads.length - MAX_LISTED_THREADS;
    if (hidden > 0) lines.push(`- ${String(hidden)} more, see ThreadList`);
    lines.push('</project_threads>');
  }

  lines.push('</project_context>', '', state);
  return lines.join('\n');
}

function formatRoleLine(role: ProjectRoleEntry): string {
  const models = role.models.map(({ model, from, to }) => {
    if (from === to) return from === undefined ? model : `${model}, thinking ${from}`;
    return `${model}, thinking ${from ?? 'lowest'} to ${to ?? 'highest'}`;
  });
  const model = models.length === 0 ? '' : ` [${models.length === 1 ? 'model' : 'models, in this order'}: ${models.join('; ')}]`;
  const lists = [
    role.tools === undefined ? undefined : `only these tools: ${role.tools.join(', ')}`,
    role.disallowedTools === undefined ? undefined : `without these tools: ${role.disallowedTools.join(', ')}`,
  ];
  const allowed = role.accessUnreadable === true ? 'the choice of tools in its file cannot be read, so nothing is allowed' : describeRoleAccess(role.access);
  const limits = [...allowed.split('\n'), ...lists].filter((text) => text).join('; ');
  const about = [role.description, role.whenToUse].filter((text) => text).join(' ');
  return `- ${role.name} (id: ${role.id})${model}${limits === '' ? '' : ` [limits: ${limits}]`}${about.length > 0 ? `: ${about}` : ''}`;
}

function formatProjectDeltaUpdate(
  snapshot: ProjectSnapshot,
  prev: ProjectContentFingerprint,
  next: ProjectContentFingerprint,
): string | undefined {
  const { meta, instructions, memory, memoryIndexContent, roles } = snapshot;
  const sections: string[] = [];

  if (prev.metaHash !== next.metaHash) {
    sections.push(
      `Project metadata updated: name="${meta.name}"${meta.description.length > 0 ? `, description="${meta.description}"` : ''}${meta.workspacePath !== undefined ? `, workspace="${meta.workspacePath}"` : ''}.`,
    );
  }

  if (prev.instructionsHash !== next.instructionsHash) {
    if (instructions.trim().length > 0) {
      sections.push(`<updated_project_instructions>\n${instructions.trim()}\n</updated_project_instructions>`);
    } else {
      sections.push('Project instructions were cleared.');
    }
  }

  if (prev.memoryHash !== next.memoryHash) {
    const indexResult = truncateMemoryIndex(memoryIndexContent);
    const topicNames = memory
      .filter((entry) => entry.file !== PROJECT_MEMORY_INDEX_FILE)
      .map((entry) => entry.file);
    const memoryLines = ['Project memory was updated by the user.'];
    if (indexResult.text.length > 0) {
      memoryLines.push(`<updated_memory_index>\n${indexResult.text}\n</updated_memory_index>`);
    }
    if (topicNames.length > 0) {
      memoryLines.push(`Topic memory files: ${topicNames.join(', ')}`);
    }
    sections.push(memoryLines.join('\n'));
  }

  if (prev.filesHash !== next.filesHash) {
    if (meta.files.length === 0) {
      sections.push('Project pinned context list is now empty.');
    } else {
      const fileLines = [
        '<updated_project_pinned_context>',
        ...formatPinnedContextLines(meta.files),
        '</updated_project_pinned_context>',
      ];
      sections.push(fileLines.join('\n'));
    }
  }

  if (prev.rolesHash !== next.rolesHash) {
    if (roles.length === 0) {
      sections.push('The project has no roles now.');
    } else {
      const roleLines = ['Project roles now:'];
      for (const role of roles) {
        roleLines.push(formatRoleLine(role));
      }
      sections.push(roleLines.join('\n'));
    }
  }

  if (sections.length === 0) return undefined;
  return `<project_updates>\nThe user updated the active Project:\n\n${sections.join('\n\n')}\n</project_updates>`;
}

function formatPinnedContextLines(items: ProjectSnapshot['meta']['files']): string[] {
  const lines: string[] = [];
  for (const item of items) {
    const addedAt = item.createdAt > 0 ? new Date(item.createdAt).toISOString() : 'unknown';
    const noteSuffix = item.note !== undefined ? ` — ${item.note}` : '';
    if (item.kind === 'link') {
      lines.push(`- [link] ${item.name} | url: ${item.path} | added: ${addedAt}${noteSuffix}`);
      continue;
    }
    if (item.kind === 'text') {
      const originSuffix = item.path.length > 0 ? ` | source: ${item.path}` : '';
      lines.push(`- [text] ${item.name}${originSuffix} | added: ${addedAt}${noteSuffix}`);
      if (item.content !== undefined && item.content.trim().length > 0) {
        const indented = item.content
          .trim()
          .split(/\r?\n/)
          .map((line) => `  ${line}`)
          .join('\n');
        lines.push(indented);
      }
      continue;
    }
    const missing = item.missing === true ? ' | not found on disk' : '';
    lines.push(`- [${item.kind}] ${item.name} | path: ${item.path}${missing} | added: ${addedAt}${noteSuffix}`);
  }
  return lines;
}

function resolveLinkedWorkspaceFolders(
  snapshot: ProjectSnapshot,
  workspaceCtx?: ISessionWorkspaceContext,
): { readonly primaryDir?: string; readonly additionalDirs: readonly string[] } {
  const primaryCandidate = workspaceCtx?.workDir?.trim() || snapshot.meta.workspacePath?.trim();
  const primaryDir = primaryCandidate && primaryCandidate.length > 0 ? primaryCandidate : undefined;
  const excluded = new Set<string>([
    normalize(snapshot.paths.filesDir),
    normalize(snapshot.paths.memoryDir),
    normalize(snapshot.paths.outcomeDir),
    normalize(snapshot.paths.rolesDir),
    ...(snapshot.meta.authorizedPaths ?? []).map((p) => normalize(p)),
  ]);
  if (primaryDir !== undefined) {
    excluded.add(normalize(primaryDir));
  }
  const additionalDirs: string[] = [];
  for (const dir of workspaceCtx?.additionalDirs ?? []) {
    const trimmed = dir.trim();
    if (trimmed.length === 0) continue;
    const key = normalize(trimmed);
    if (excluded.has(key)) continue;
    excluded.add(key);
    additionalDirs.push(trimmed);
  }
  return { primaryDir, additionalDirs };
}

function fingerprintsEqual(a: ProjectContentFingerprint, b: ProjectContentFingerprint): boolean {
  return (
    a.metaHash === b.metaHash &&
    a.instructionsHash === b.instructionsHash &&
    a.memoryHash === b.memoryHash &&
    a.filesHash === b.filesHash &&
    a.rolesHash === b.rolesHash
  );
}
