import { join } from 'node:path';

import type { Scope } from '#/_base/di/scope';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { IAgentEnvironmentBindingService } from '#/agent/environmentBinding/environmentBinding';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IEventBus } from '#/app/event/eventBus';
import { IFileService } from '#/app/file/fileService';
import { IProjectService } from '#/app/project/project';
import { ISessionIndex } from '#/app/sessionIndex/sessionIndex';
import { reloadOnStale, resumeSessionById } from '#/app/sessionManager/sessionLookup';
import { Error2, ErrorCodes, isError2 } from '#/errors';
import { ISessionMediaStore } from '#/features/media/sessionMediaStore';
import { listProjectSkills } from '#/features/skill/catalog/projectSkills';
import { isUserActivatableSkillType } from '#/features/skill/catalog/types';
import { ISkillManager, type SkillEntry, type SkillFileTarget } from '#/features/skill/manager/skillManager';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import { IAgentSkillService } from '#/features/skill/skillService';
import { ISessionContext } from '#/session/sessionContext/sessionContext';

import { asKapOperation } from '../errors/engineErrors';
import { KapError } from '../errors/kapError';
import { ensureMainAgent } from '../mainAgent';
import { ErrorCode } from '../protocol/error-codes';
import {
  activateSkillRequestSchema,
  deleteSkillRequestSchema,
  listSkillEntriesQuerySchema,
  listSkillFilesQuerySchema,
  readSkillFileQuerySchema,
  setSkillEnabledRequestSchema,
  type ActivateSkillRequest,
  type ActivateSkillResult,
  type DeleteSkillRequest,
  type ListSkillEntriesQuery,
  type ListSkillEntriesResponse,
  type ListSkillFilesQuery,
  type ListSkillFilesResponse,
  type ListSkillsResponse,
  type ReadSkillFileQuery,
  type SetSkillEnabledRequest,
  type SkillEntryWire,
  type SkillFileContentWire,
} from '../protocol/rest-skill';
import type { SkillDescriptor } from '../protocol/skill';
import { beginPromptAttempt } from '../prompts/promptAttempts';
import {
  assertPromptFileRefs,
  assertPromptPathRefs,
  contentHasPathRefs,
  contentToCoreParts,
  environmentMediaTargets,
  resolvePromptMediaFiles,
  resolvePromptSessionMediaRefs,
  type PromptMediaPreparation,
} from '../prompts/promptMedia';
import { watchPromptSettlements } from '../prompts/promptTracking';
import { skillsForCheckout } from '../worktrees/checkoutSkillPaths';
import { holdSkillActivationForWorktree } from '../worktrees/worktreeHold';
import { parseActionSuffix } from './actionSuffix';
import type { KapOperationContext } from './context';
import { parseOperationInput } from './input';

type SkillContext = Pick<KapOperationContext, 'core'>;

/** What a host is told while a skill activation makes progress. */
export interface SkillActivationControl {
  /** The activation was accepted and its prompt is queued or running. */
  readonly onEnqueued?: () => void;
  /** The skill was activated in the session, not merely held for a worktree. */
  readonly onActivated?: () => void;
}

/** The skills a session can use. */
export async function listSessionSkills(
  { core }: SkillContext,
  { session_id }: { readonly session_id: string },
): Promise<ListSkillsResponse> {
  const session = await activatedSession(core, session_id);
  const catalog = session.accessor.get(ISessionSkillCatalog);
  await catalog.ready;
  return { skills: catalog.catalog.listSkills().map(toProtocolSkill) };
}

/** The skills a workspace offers, without needing a session. */
export async function listWorkspaceSkills(
  { core }: SkillContext,
  { workspace_id }: { readonly workspace_id: string },
): Promise<ListSkillsResponse> {
  const workspace = await core.accessor.get(IProjectService).get(workspace_id);
  if (workspace === undefined) {
    throw new KapError(ErrorCode.WORKSPACE_NOT_FOUND, `workspace ${workspace_id} does not exist`);
  }
  return {
    skills: (await listProjectSkills(core.accessor, workspace.root, workspace.additionalDirs)).map(toProtocolSkill),
  };
}

/**
 * The skills on this machine for managing them, optionally narrowed by where
 * they come from, where they apply and one project. Same-named and disabled
 * skills are all listed.
 */
export async function listSkillEntries(
  { core }: SkillContext,
  input: ListSkillEntriesQuery = {},
): Promise<ListSkillEntriesResponse> {
  const query = parseOperationInput(listSkillEntriesQuerySchema, input);
  try {
    const entries = await core.accessor.get(ISkillManager).list({
      ...(query.source === undefined ? {} : { sources: [query.source].flat() }),
      ...(query.scope === undefined ? {} : { scopes: [query.scope].flat() }),
      ...(query.project_id === undefined ? {} : { projectId: query.project_id }),
    });
    return { skills: entries.map(toSkillEntryWire) };
  } catch (error) {
    if (isError2(error) && error.code === ErrorCodes.WORKSPACE_NOT_FOUND) {
      throw new KapError(ErrorCode.WORKSPACE_NOT_FOUND, error.message);
    }
    throw error;
  }
}

/** Enables or disables one custom skill by the path of its `SKILL.md`. */
export async function setSkillEnabled({ core }: SkillContext, input: SetSkillEnabledRequest): Promise<SkillEntryWire> {
  const body = parseOperationInput(setSkillEnabledRequestSchema, input);
  return asSkillManagerOperation(async () =>
    toSkillEntryWire(await core.accessor.get(ISkillManager).setEnabled(body.path, body.enabled)),
  );
}

/** Deletes one custom skill, its directory included, by the path of its `SKILL.md`. */
export async function deleteSkillEntry({ core }: SkillContext, input: DeleteSkillRequest): Promise<{ ok: true }> {
  const body = parseOperationInput(deleteSkillRequestSchema, input);
  return asSkillManagerOperation(async () => {
    await core.accessor.get(ISkillManager).delete(body.path);
    return { ok: true as const };
  });
}

/** The files inside one skill directory, named by `path` or by `builtin`. */
export async function listSkillFiles({ core }: SkillContext, input: ListSkillFilesQuery): Promise<ListSkillFilesResponse> {
  const target = skillFileTarget(parseOperationInput(listSkillFilesQuerySchema, input));
  return asSkillManagerOperation(async () => ({
    files: (await core.accessor.get(ISkillManager).listFiles(target)).map((file) => ({ ...file })),
  }));
}

/** One file inside a skill directory, as text or as base64 when it is binary. */
export async function readSkillFile({ core }: SkillContext, input: ReadSkillFileQuery): Promise<SkillFileContentWire> {
  const query = parseOperationInput(readSkillFileQuerySchema, input);
  const target = skillFileTarget(query);
  return asSkillManagerOperation(async () => {
    const file = await core.accessor.get(ISkillManager).readFile(target, query.file);
    return {
      path: file.path,
      content: file.content,
      encoding: file.encoding,
      is_binary: file.isBinary,
      size: file.size,
    };
  });
}

/**
 * Activates the skill named before `:activate` in `tail`, as typing its slash
 * command would. Repeating a `prompt_id` returns the first answer, and a
 * session waiting for its worktree holds the activation until it is ready.
 */
export async function activateSkill(
  { core }: SkillContext,
  { session_id, tail }: { readonly session_id: string; readonly tail: string },
  input: ActivateSkillRequest = {},
  control: { readonly onActivated?: (skillName: string) => void } = {},
): Promise<ActivateSkillResult> {
  const body = parseOperationInput(activateSkillRequestSchema, input);
  const parsed = parseActionSuffix({ tail, allowedActions: ['activate'] as const, resourceLabel: 'skill_name' });
  if (parsed.kind !== 'action') {
    throw new KapError(ErrorCode.VALIDATION_FAILED, parsed.kind === 'invalid' ? parsed.reason : `unsupported action: ${tail}`);
  }
  return asKapOperation(async () => {
    const attempt = beginPromptAttempt(session_id, body.prompt_id, { route: 'skills', tail, body });
    if (attempt.earlier !== undefined) return attempt.earlier;
    try {
      const held = await holdSkillActivationForWorktree(core, session_id, attempt.id, parsed.id, body);
      if (held !== undefined) attempt.enqueued();
      const response =
        held ??
        (await runSkillActivation(core, session_id, parsed.id, body, attempt.id, {
          onEnqueued: () => {
            attempt.enqueued();
          },
          onActivated: () => control.onActivated?.(parsed.id),
        }));
      attempt.succeed(response);
      return response;
    } catch (error) {
      attempt.fail(error);
      throw error;
    }
  }) as Promise<ActivateSkillResult>;
}

/**
 * Activates a skill under a prompt id that is already settled on: resolves the
 * skill for the session's checkout, stages its attachments and starts it on the
 * main agent, retrying once on a session that went stale.
 */
export async function runSkillActivation(
  core: Scope,
  session_id: string,
  skillId: string,
  request: ActivateSkillRequest,
  promptId: string,
  control: SkillActivationControl = {},
): Promise<ActivateSkillResult> {
  const [skill] = (await skillsForCheckout(core, session_id, [{ name: skillId, path: request.path }])) ?? [];
  const body: ActivateSkillRequest = skill?.path === request.path ? request : { ...request, path: skill?.path };
  const activateOnce = async (): Promise<ActivateSkillResult> => {
    const session = await resumeSessionById(core.accessor, session_id);
    if (session === undefined) throw new Error2(ErrorCodes.SESSION_NOT_FOUND, await missingSessionMessage(core, session_id));

    let preparedMedia: PromptMediaPreparation | undefined;
    try {
      const attachments = body.attachments ?? [];
      const attachmentParts: ReturnType<typeof contentToCoreParts> = [];
      if (attachments.length > 0) {
        if (contentHasPathRefs(attachments)) {
          const mainAgent = await ensureMainAgent(session);
          if (mainAgent.accessor.get(IAgentEnvironmentBindingService).current.environmentId !== 'local') {
            throw new Error2(
              ErrorCodes.REQUEST_INVALID,
              'file attachments by server-local path require the local environment',
            );
          }
        }
        const catalog = session.accessor.get(ISessionSkillCatalog);
        await catalog.ready;
        const found = catalog.catalog.getSkill(skillId, body.path);
        if (found === undefined) {
          if (catalog.catalog.isDisabled(skillId, body.path)) {
            throw new Error2(ErrorCodes.SKILL_NOT_FOUND, `Skill "${skillId}" is disabled`);
          }
          throw new Error2(ErrorCodes.SKILL_NOT_FOUND, `Skill "${skillId}" was not found`);
        }
        if (!isUserActivatableSkillType(found.metadata.type)) {
          throw new Error2(ErrorCodes.SKILL_TYPE_UNSUPPORTED, `Skill "${found.name}" cannot be activated by the user`);
        }
        await assertPromptFileRefs(attachments, core.accessor.get(IFileService));
        await assertPromptPathRefs(attachments);
        const resolvedSessionMedia = await resolvePromptSessionMediaRefs(
          attachments,
          session.accessor.get(ISessionMediaStore),
          core.accessor.get(IFileService),
        );
        const sessionDir = session.accessor.get(ISessionContext).sessionDir;
        const mainAgent = await ensureMainAgent(session);
        const environmentMedia = environmentMediaTargets(
          mainAgent.accessor.get(IAgentEnvironmentBindingService).current,
          mainAgent.accessor.get(IAgentEnvironmentService),
        );
        try {
          preparedMedia = await resolvePromptMediaFiles(
            resolvedSessionMedia,
            core.accessor.get(IFileService),
            core.accessor.get(IBootstrapService).cacheDir,
            {
              providerType: mainAgent.accessor.get(IAgentLoopService).getModelProviderType(),
              resolveAttachmentsTarget:
                environmentMedia.resolveAttachmentsTarget ?? (async () => ({ dir: join(sessionDir, 'attachments') })),
            },
          );
        } finally {
          environmentMedia.dispose();
        }
        await preparedMedia.materializeToSession(session.accessor.get(ISessionMediaStore));
        attachmentParts.push(...contentToCoreParts(preparedMedia.content));
      }
      const mainAgent = await ensureMainAgent(session);
      const promptAttachments =
        preparedMedia !== undefined && preparedMedia.attachments.length > 0 ? preparedMedia.attachments : undefined;
      const activation = mainAgent.accessor.get(IAgentSkillService);
      const settlement = watchPromptSettlements(mainAgent.accessor.get(IEventBus));
      const staging = preparedMedia;
      let activated: Awaited<ReturnType<typeof activation.activate>>;
      try {
        activated = await activation.activate({
          name: skillId,
          path: body.path,
          args: body.args,
          promptId,
          clientMetadata: body.metadata === undefined ? undefined : [structuredClone(body.metadata)],
          content: attachmentParts,
          attachments: promptAttachments,
        });
      } catch (error) {
        settlement.dispose();
        throw error;
      }
      control.onEnqueued?.();
      settlement.settle(activated.prompt_id, () => staging?.discard() ?? undefined);
      preparedMedia = undefined;
      control.onActivated?.();
      return { activated: true, skill_name: skillId, prompt_id: activated.prompt_id };
    } catch (error) {
      await preparedMedia?.discardStaged();
      throw error;
    }
  };
  return reloadOnStale(core.accessor, session_id, activateOnce);
}

async function activatedSession(core: Scope, sessionId: string) {
  const session = await resumeSessionById(core.accessor, sessionId);
  if (session !== undefined) return session;
  throw new KapError(ErrorCode.SESSION_NOT_FOUND, await missingSessionMessage(core, sessionId));
}

async function missingSessionMessage(core: Scope, sessionId: string): Promise<string> {
  const summary = await core.accessor.get(ISessionIndex).get(sessionId);
  return summary === undefined
    ? `session ${sessionId} does not exist`
    : `session ${sessionId} is not activated, you need to activate it first`;
}

function skillFileTarget(query: { readonly path?: string; readonly builtin?: string }): SkillFileTarget {
  if ((query.path === undefined) === (query.builtin === undefined)) {
    throw new KapError(ErrorCode.VALIDATION_FAILED, 'Provide exactly one of path or builtin');
  }
  return query.path !== undefined ? { path: query.path } : { builtin: query.builtin! };
}

async function asSkillManagerOperation<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isError2(error)) {
      if (error.code === ErrorCodes.SKILL_NOT_FOUND) throw new KapError(ErrorCode.SKILL_NOT_FOUND, error.message);
      if (error.code === ErrorCodes.REQUEST_INVALID || error.code === ErrorCodes.CONFIG_INVALID) {
        throw new KapError(ErrorCode.VALIDATION_FAILED, error.message);
      }
    }
    throw error;
  }
}

function toSkillEntryWire(entry: SkillEntry): SkillEntryWire {
  return {
    name: entry.name,
    description: entry.description,
    source: entry.source,
    scope: entry.scope,
    ...(entry.path === undefined ? {} : { path: entry.path }),
    ...(entry.projectId === undefined ? {} : { project_id: entry.projectId }),
    ...(entry.projectDir === undefined ? {} : { project_dir: entry.projectDir }),
    ...(entry.plugin === undefined ? {} : { plugin: { ...entry.plugin } }),
    enabled: entry.enabled,
    toggleable: entry.toggleable,
    ...(entry.type === undefined ? {} : { type: entry.type }),
    ...(entry.overriddenBy === undefined
      ? {}
      : {
          overridden_by: {
            source: entry.overriddenBy.source,
            ...(entry.overriddenBy.scope === undefined ? {} : { scope: entry.overriddenBy.scope }),
            ...(entry.overriddenBy.projectId === undefined ? {} : { project_id: entry.overriddenBy.projectId }),
            ...(entry.overriddenBy.plugin === undefined ? {} : { plugin: { ...entry.overriddenBy.plugin } }),
          },
        }),
  };
}

type SkillElement = ReturnType<ISessionSkillCatalog['catalog']['listSkills']>[number];

function toProtocolSkill(skill: SkillElement): SkillDescriptor {
  const base: SkillDescriptor = {
    name: skill.name,
    description: skill.description,
    path: skill.path,
    source: skill.source,
    workspace_dir: skill.workspaceDir,
  };
  const type = skill.metadata.type;
  const disableModelInvocation = skill.metadata.disableModelInvocation;
  return {
    ...base,
    ...(type !== undefined ? { type } : {}),
    ...(disableModelInvocation !== undefined ? { disable_model_invocation: disableModelInvocation } : {}),
    scopes: skill.scopes === undefined ? undefined : [...skill.scopes],
  };
}
