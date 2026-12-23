import { join, normalize } from 'pathe';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import type { ContextInjectionContext, ContextInjectionResult } from '#/features/reminder/types';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';

import { ISessionProjectService } from './projectSession';
import { IProjectStoreService } from './projectStore';
import { ISessionThreadsService } from './sessionThreads';
import {
  PROJECT_MEMORY_INDEX_FILE,
  PROJECT_MEMORY_MAX_BYTES,
  PROJECT_MEMORY_MAX_LINES,
  type ProjectContentFingerprint,
  type ProjectSnapshot,
  type ProjectThreadRecord,
} from './projectTypes';

export const KIMI_PROJECT_CONTEXT_REMINDER_VARIANT = 'kimi_project_context';

interface ProjectContextDisclosure {
  readonly projectId: string;
  readonly fingerprint: ProjectContentFingerprint;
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
  ) {
    super();
    this._register(
      reminder.register<ProjectContextDisclosure>(
        KIMI_PROJECT_CONTEXT_REMINDER_VARIANT,
        (context) => this.provideContext(context),
      ),
    );
  }

  private async provideContext(
    context: ContextInjectionContext<ProjectContextDisclosure>,
  ): Promise<ContextInjectionResult<ProjectContextDisclosure> | undefined> {
    await this.sessionProject.ready;
    const projectId = this.sessionProject.projectId;
    if (projectId === undefined) return undefined;

    const isCoordinator = this.scopeContext.agentId === MAIN_AGENT_ID;
    const previous = context.lastDisclosure;

    if (context.lastInjectedAt === null || previous === undefined || previous.projectId !== projectId) {
      const [snapshot, fingerprint, threadList] = await Promise.all([
        this.store.getSnapshot(projectId),
        this.store.computeContentFingerprint(projectId),
        this.threads?.list().catch(() => [] as readonly ProjectThreadRecord[]) ?? Promise.resolve([]),
      ]);
      if (snapshot === undefined || fingerprint === undefined) return undefined;
      return {
        content: formatFullProjectContext(
          snapshot,
          isCoordinator,
          this.scopeContext.agentId,
          threadList,
          this.workspaceCtx,
        ),
        disclosure: { projectId, fingerprint },
      };
    }

    if (!context.isNewTurn) {
      return undefined;
    }

    const currentFingerprint = await this.store.computeContentFingerprint(projectId);
    if (currentFingerprint === undefined || fingerprintsEqual(previous.fingerprint, currentFingerprint)) {
      return undefined;
    }

    const snapshot = await this.store.getSnapshot(projectId);
    if (snapshot === undefined) return undefined;
    const delta = formatProjectDeltaUpdate(snapshot, previous.fingerprint, currentFingerprint);
    if (delta === undefined) return undefined;

    return {
      content: delta,
      disclosure: { projectId, fingerprint: currentFingerprint },
    };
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

function formatFullProjectContext(
  snapshot: ProjectSnapshot,
  isCoordinator: boolean,
  currentAgentId: string,
  threads: readonly ProjectThreadRecord[],
  workspaceCtx?: ISessionWorkspaceContext,
): string {
  const { meta, paths, instructions, memory, memoryIndexContent, outputs, roles } = snapshot;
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
    'Project directories (use standard Read/Write/Edit/Glob/Grep/ReadMediaFile tools directly):',
    `- Project memory (read/write, auto-approved): ${paths.memoryDir} ($KIMI_PROJECT_MEMORY)`,
    `- Project outputs / Library (read/write, auto-approved): ${paths.outputsDir} ($KIMI_PROJECT_OUTPUTS)`,
    `- Custom roles directory (${isCoordinator ? 'read/write for Coordinator' : 'read-only for Threads'}): ${paths.rolesDir} ($KIMI_PROJECT_ROLES)`,
    `- Memory index file: ${paths.memoryIndexFile}`,
  );

  if (isCoordinator) {
    lines.push(
      '',
      'Role: Project Coordinator.',
      '- Keep the main Coordinator conversation concise and high-signal. Answer lightweight questions directly; delegate substantive research, coding, browser tasks, or long-running work to Threads via ThreadCreate.',
      '- STRICT ANTI-POLLING RULE: NEVER call ThreadList repeatedly to poll or wait for running Threads! Threads run asynchronously in parallel and automatically send a message back to you when they finish a turn, hit a blocker, or need input. After launching (ThreadCreate) or messaging (SendMessage) Threads, immediately end your turn with a brief 1–3 sentence update to the user.',
      '- Forwarding vs Sending: Use ForwardMessage when the user message (including @thread messages, detailed logs, specs, or direct follow-ups) should be delivered verbatim to an existing Thread—ForwardMessage forwards the user text as-is and immediately ends your turn without wasting time paraphrasing. Use SendMessage when you need to synthesize your own instructions, coordinate across multiple threads, or continue speaking to the user in the same turn.',
      '- Conversational Custom Roles: When the user asks to create or refine a custom role, collaborate conversationally on its system prompt, when-to-use scenario, and preferred model (call ListModels if needed), then write `<kebab-case-name>.md` directly inside `' +
        paths.rolesDir +
        '` using YAML frontmatter (`name`, `description`, optional `whenToUse`, `model`, `thinking`) followed by the role system prompt Markdown body.',
      '- You cannot edit workspace files directly, but you can read files and write custom roles to roles/, shared notes to memory/, or deliverables to outputs/.',
      '- Use TurnProgress for multi-step Coordinator turns and WrapUp only at the end of substantive turns.',
    );
  } else {
    lines.push(
      '',
      'Role: Project Thread Worker.',
      '- Execute your assigned task thoroughly. Write durable deliverables to outputs/ and update memory/ only for durable cross-thread insights.',
      '- Use SendMessage(to="coordinator", ...) to report key results or ask the Coordinator to coordinate across threads.',
      '- Use TurnProgress to report progress within the current turn and WrapUp when finishing a turn.',
    );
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

  if (outputs.length > 0) {
    lines.push('', '<project_outputs>');
    for (const output of outputs) {
      lines.push(`- ${output.path}: ${output.absolutePath} (${String(output.size)} bytes)`);
    }
    lines.push('</project_outputs>');
  }

  if (roles.length > 0) {
    lines.push('', '<project_roles>');
    for (const role of roles) {
      const modelHint = role.model !== undefined ? ` [model: ${role.model}]` : '';
      const whenHint = role.whenToUse !== undefined ? ` (when: ${role.whenToUse})` : '';
      lines.push(`- ${role.name}${modelHint}: ${role.description}${whenHint}`);
    }
    lines.push('</project_roles>');
  }

  const visibleThreads = threads.filter((item) => item.id !== currentAgentId);
  if (visibleThreads.length > 0) {
    lines.push('', '<project_threads>');
    for (const thread of visibleThreads) {
      const modelMeta = [thread.model, thread.thinking].filter((v): v is string => v !== undefined).join(' · ');
      const suffix = modelMeta.length > 0 ? ` (${modelMeta})` : '';
      lines.push(`- [${thread.status}] ${thread.title} (${thread.id})${suffix}`);
    }
    lines.push('</project_threads>');
  }

  lines.push('</project_context>');
  return lines.join('\n');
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
      sections.push('Project custom roles list is now empty.');
    } else {
      const roleLines = ['Updated project custom roles:'];
      for (const role of roles) {
        const modelHint = role.model !== undefined ? ` [model: ${role.model}]` : '';
        const whenHint = role.whenToUse !== undefined ? ` (when: ${role.whenToUse})` : '';
        roleLines.push(`- ${role.name}${modelHint}: ${role.description}${whenHint}`);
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
    lines.push(`- [file] ${item.name} | path: ${item.path} | added: ${addedAt}${noteSuffix}`);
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
    normalize(snapshot.paths.outputsDir),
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
