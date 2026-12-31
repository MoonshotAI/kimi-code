import { join } from 'node:path';

import type { ISessionScopeHandle, Scope } from '#/_base/di/scope';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { IAgentEnvironmentBindingService } from '#/agent/environmentBinding/environmentBinding';
import { IAgentLoopService } from '#/agent/loop/loop';
import { ISessionMediaStore } from '#/features/media/sessionMediaStore';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { ProfileError } from '#/agent/profile/profile';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { visibilityClientKind, type ClientKind } from '#/app/clientKind/clientKind';
import { IEventService } from '#/app/event/event';
import { IEventBus } from '#/app/event/eventBus';
import { IFileService } from '#/app/file/fileService';
import { reloadOnStale, resumeSessionById } from '#/app/sessionManager/sessionLookup';
import { Error2, ErrorCodes } from '#/errors';
import { isUserActivatableSkillType } from '#/features/skill/catalog/types';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import type { PromptWithSkillsResult } from '#/features/skill/skill';
import { IAgentSkillService } from '#/features/skill/skillService';
import { IAgentSwarmService } from '#/features/swarm/agent/swarm';
import { getOrRestoreAgent } from '#/session/agentLifecycle/getOrRestoreAgent';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { recordPromptVisibility } from '#/session/sessionMetadata/promptMetadata';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';

import { projectPromptContentParts } from '../events/messageProjection';
import { ensureMainAgent, MAIN_AGENT_ID } from '../mainAgent';
import type { KapOperationContext } from '../operations/context';
import { applyThinking } from '../operations/sessionAgentConfig';
import type { PromptSkillActivation, PromptSubmission, PromptSubmitResult } from '../protocol/rest-prompt';
import {
  assertPromptFileRefs,
  assertPromptPathRefs,
  contentHasPathRefs,
  contentToCoreParts,
  environmentMediaTargets,
  resolvePromptMediaFiles,
  resolvePromptSessionMediaRefs,
  type PromptMediaPreparation,
} from './promptMedia';
import { skillsForCheckout } from '../worktrees/checkoutSkillPaths';
import { projectPromptSnapshot, projectSubmissionAck, type SubmissionOutcome } from './promptProjection';
import { watchPromptSettlements } from './promptTracking';

async function resolveSession(core: Scope, sessionId: string): Promise<ISessionScopeHandle> {
  const session = await resumeSessionById(core.accessor, sessionId);
  if (session === undefined) {
    throw new Error2('session.not_found', `session ${sessionId} does not exist`);
  }
  return session;
}

export async function resolvePrompt(core: Scope, sessionId: string, agentId?: string) {
  return resolvePromptFromSession(await resolveSession(core, sessionId), agentId);
}

async function resolvePromptFromSession(session: ISessionScopeHandle, agentId?: string) {
  const agent =
    agentId === undefined || agentId === MAIN_AGENT_ID
      ? await ensureMainAgent(session)
      : await getOrRestoreAgent(session, agentId);
  if (agent === undefined) {
    throw new Error2('agent.not_found', `agent ${agentId} does not exist`);
  }
  return {
    agentId: agent.id,
    prompt: agent.accessor.get(IAgentLoopService),
    skill: agent.accessor.get(IAgentSkillService),
    events: agent.accessor.get(IEventBus),
    profile: agent.accessor.get(IAgentLoopService),
    toolPolicy: agent.accessor.get(IAgentToolPolicyService),
    permissionMode: agent.accessor.get(IAgentPermissionModeService),
    binding: agent.accessor.get(IAgentEnvironmentBindingService),
    environment: agent.accessor.get(IAgentEnvironmentService),
    swarm: agent.accessor.get(IAgentSwarmService),
  };
}

async function assertActivatableSkills(
  catalog: ISessionSkillCatalog,
  skills: readonly PromptSkillActivation[],
): Promise<void> {
  await catalog.ready;
  for (const skill of skills) {
    const definition = catalog.catalog.getSkill(skill.name, skill.path);
    if (definition === undefined) {
      if (catalog.catalog.isDisabled(skill.name, skill.path)) {
        throw new Error2(ErrorCodes.SKILL_NOT_FOUND, `Skill "${skill.name}" is disabled`);
      }
      throw new Error2(ErrorCodes.SKILL_NOT_FOUND, `Skill "${skill.name}" was not found`);
    }
    if (!isUserActivatableSkillType(definition.metadata.type)) {
      throw new Error2(
        ErrorCodes.SKILL_TYPE_UNSUPPORTED,
        `Skill "${definition.name}" cannot be activated by the user`,
      );
    }
  }
}

export interface PromptSubmissionControl {
  readonly signal?: AbortSignal;
  enqueued(): void;
}

const UNTRACKED_SUBMISSION: PromptSubmissionControl = { enqueued: () => {} };

export async function runPromptSubmission(
  context: KapOperationContext,
  session_id: string,
  submission: PromptSubmission,
  promptId: string,
  directSteer: boolean,
  control: PromptSubmissionControl = UNTRACKED_SUBMISSION,
  clientKind?: ClientKind,
): Promise<PromptSubmitResult> {
  const outcome = await performPromptSubmission(context, session_id, submission, promptId, directSteer, control, clientKind);
  return projectSubmissionAck(outcome);
}

export async function performPromptSubmission(
  context: KapOperationContext,
  session_id: string,
  submission: PromptSubmission,
  promptId: string,
  directSteer: boolean,
  control: PromptSubmissionControl,
  clientKind?: ClientKind,
): Promise<SubmissionOutcome> {
  const { core } = context;
  const skills = await skillsForCheckout(core, session_id, submission.skills);
  const body: PromptSubmission = skills === undefined ? submission : { ...submission, skills };
  const clientMetadata = body.metadata === undefined ? undefined : [structuredClone(body.metadata)];
  const checkpoint = (): void => {
    control.signal?.throwIfAborted();
  };
  const submitOnce = async (): Promise<SubmissionOutcome> => {
    const session = await resolveSession(core, session_id);
    let resolved: Awaited<ReturnType<typeof resolvePromptFromSession>> | undefined;
    if (contentHasPathRefs(body.content)) {
      resolved = await resolvePromptFromSession(session, body.agent_id);
      if (resolved.binding.current.environmentId !== 'local') {
        throw new Error2(
          ErrorCodes.REQUEST_INVALID,
          'file attachments by server-local path require the local environment',
        );
      }
    }
    await assertPromptFileRefs(body.content, core.accessor.get(IFileService));
    await assertPromptPathRefs(body.content);
    if (body.skills !== undefined) {
      await assertActivatableSkills(
        session.accessor.get(ISessionSkillCatalog),
        body.skills,
      );
    }
    const resolvedSessionMedia = await resolvePromptSessionMediaRefs(
      body.content,
      session.accessor.get(ISessionMediaStore),
      core.accessor.get(IFileService),
    );
    resolved ??= await resolvePromptFromSession(session, body.agent_id);
    let preparedMedia: PromptMediaPreparation | undefined;
    let enqueued = false;
    try {
      checkpoint();
      const environmentMedia = environmentMediaTargets(resolved.binding.current, resolved.environment);
      try {
        preparedMedia = await resolvePromptMediaFiles(
          resolvedSessionMedia,
          core.accessor.get(IFileService),
          core.accessor.get(IBootstrapService).cacheDir,
          {
            providerType: resolved.profile.getModelProviderType(body.model),
            resolveAttachmentsTarget: environmentMedia.resolveAttachmentsTarget ?? (async () => {
              try {
                const session = await resumeSessionById(core.accessor, session_id);
                return session === undefined
                  ? undefined
                  : { dir: join(session.accessor.get(ISessionContext).sessionDir, 'attachments') };
              } catch {
                return undefined;
              }
            }),
          },
        );
      } finally {
        environmentMedia.dispose();
      }
      checkpoint();
      if (body.model !== undefined) await resolved.prompt.setModel(body.model);
      checkpoint();
      if (body.thinking !== undefined) applyThinking(resolved.profile, body.thinking);
      if (body.permission_mode !== undefined) resolved.permissionMode.setMode(body.permission_mode);
      if (body.swarm_mode !== undefined && resolved.swarm.isActive !== body.swarm_mode) {
        if (body.swarm_mode) resolved.swarm.enter('manual');
        else resolved.swarm.exit();
      }
      if (body.disabled_tools !== undefined) {
        try {
          await resolved.toolPolicy.setSessionDisabledTools(body.disabled_tools);
        } catch (error) {
          if (error instanceof ProfileError) {
            throw new Error2(ErrorCodes.REQUEST_INVALID, error.message);
          }
          throw error;
        }
      }
      checkpoint();
      await preparedMedia.materializeToSession(session.accessor.get(ISessionMediaStore));
      checkpoint();
      await resolved.prompt.ready();
      checkpoint();
      const parts = contentToCoreParts(preparedMedia.content);
      const promptAttachments = preparedMedia.attachments.length > 0 ? preparedMedia.attachments : undefined;
      const staging = preparedMedia;
      if (body.skills !== undefined) {
        const settlement = watchPromptSettlements(resolved.events);
        let result: PromptWithSkillsResult;
        try {
          result = await resolved.skill.promptWithSkills({
            input: parts,
            promptId: promptId,
            clientMetadata,
            skills: body.skills,
            attachments: promptAttachments,
            steerIfActive: directSteer || body.delivery === 'steer' || undefined,
          }, { signal: control.signal });
        } catch (error) {
          settlement.dispose();
          throw error;
        }
        control.enqueued();
        enqueued = true;
        settlement.settle(result.prompt_id, () => staging.discard());
        return {
          promptId: result.prompt_id,
          userMessageId: result.prompt_id,
          content: projectPromptContentParts(parts),
          createdAt: result.created_at.length > 0 ? result.created_at : new Date().toISOString(),
          ...(clientMetadata?.[0] !== undefined ? { metadata: clientMetadata[0] } : {}),
          acceptedAs: result.steered ? 'steer' : result.state === 'queued' ? 'queue' : 'turn',
          prompt: resolved.prompt,
          events: resolved.events,
        };
      }
      if (body.agent_id === undefined || body.agent_id === MAIN_AGENT_ID) {
        void recordPromptVisibility({
          metadata: session.accessor.get(ISessionMetadata),
          eventService: core.accessor.get(IEventService),
          sessionId: session_id,
          clientKind: visibilityClientKind(clientKind ?? core.accessor.get(IBootstrapService).clientKind),
        });
      }
      const entry = {
        role: 'user' as const,
        content: parts,
        attributes: {
          promptId: promptId,
          origin: { kind: 'user', attachments: promptAttachments, clientMetadata } as PromptOrigin,
        },
      };
      const settlement = watchPromptSettlements(resolved.events);
      const steer = (directSteer || body.delivery === 'steer') && resolved.prompt.loop.state.status === 'running';
      let submitted: { readonly id: string; readonly acceptedAs: 'turn' | 'steer' | 'queue' };
      try {
        submitted = steer ? resolved.prompt.sendNow(entry) : resolved.prompt.submit(entry);
      } catch (error) {
        settlement.dispose();
        throw error;
      }
      control.enqueued();
      enqueued = true;
      settlement.settle(submitted.id, () => staging.discard());
      const snap = resolved.prompt.promptSnapshot(submitted.id);
      const projected = snap === undefined ? undefined : projectPromptSnapshot(snap);
      return {
        promptId: submitted.id,
        userMessageId: snap?.userMessageId ?? promptId,
        content: projected?.content ?? projectPromptContentParts(parts),
        createdAt: snap?.createdAt ?? new Date().toISOString(),
        ...(projected?.metadata !== undefined ? { metadata: projected.metadata } : clientMetadata?.[0] !== undefined ? { metadata: clientMetadata[0] } : {}),
        acceptedAs: submitted.acceptedAs,
        prompt: resolved.prompt,
        events: resolved.events,
      };
    } catch (error) {
      if (!enqueued) await preparedMedia?.discardStaged();
      throw error;
    }
  };
  return reloadOnStale(core.accessor, session_id, submitOnce);
}
