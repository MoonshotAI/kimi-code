import { randomUUID } from 'node:crypto';

import { createDecorator } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { userCancellationReason } from '#/_base/utils/abort';
import type {
  BundledSkillActivation,
  PromptOrigin,
  SkillActivationOrigin,
} from '#/agent/contextMemory/types';
import { IAgentLoopService, type PromptLaunchResult, type Turn } from '#/agent/loop/loop';
import { TurnCancel } from '#/agent/loop/turnOps';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IEventService } from '#/app/event/event';
import { IPluginService } from '#/app/plugin/plugin';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import type { SkillInvokedEvent } from '#/app/telemetry/events';
import { ErrorCodes, Error2 } from '#/errors';
import type { ContentPart } from '@moonshot-ai/core/llm/message';
import { skillActivationPart } from '@moonshot-ai/core/llm/origin';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { visibilityClientKind } from '#/app/clientKind/clientKind';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { applyPromptMetadataUpdate } from '#/session/sessionMetadata/promptMetadata';
import { IEventDispatcher } from '#/state/eventDispatcher';

import { isUserActivatableSkillType, type SkillDefinition } from './catalog/types';
import {
  promptMetadataTextFromBundledSkills,
  promptMetadataTextFromSkill,
  renderUserSlashSkillPrompt,
} from './prompt';
import { ISessionSkillCatalog } from './session/skillCatalog';
import type {
  PromptSkillActivation,
  PromptWithSkillsInput,
  PromptWithSkillsResult,
  SkillActivationInput,
} from './skill';
import { SkillActivated } from './skillOps';

export interface ModelToolSkillContext {
  readonly workspaceDir?: string;
}

export interface IAgentSkillService {
  readonly _serviceBrand: undefined;
  activate(input: SkillActivationInput): Promise<PromptLaunchResult>;
  promptWithSkills(input: PromptWithSkillsInput): Promise<PromptWithSkillsResult>;
  recordModelToolActivation(origin: SkillActivationOrigin): void;
  recordInvocationFailure(skillName: string, trigger: SkillInvokedEvent['trigger']): void;
  modelToolContext(): ModelToolSkillContext;
}

export const IAgentSkillService = createDecorator<IAgentSkillService>('agentSkillService');

export class AgentSkillService extends Disposable implements IAgentSkillService {
  declare readonly _serviceBrand: undefined;
  private modelToolParent?: { readonly turnId: number; readonly workspaceDir?: string };
  private ambiguousModelToolTurnId?: number;

  constructor(
    @ISessionSkillCatalog private readonly catalog: ISessionSkillCatalog,
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @ISessionMetadata private readonly metadata: ISessionMetadata,
    @IEventService private readonly eventService: IEventService,
    @ISessionContext private readonly sessionContext: ISessionContext,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IPluginService private readonly plugins?: IPluginService,
  ) {
    super();
    this._register(this.dispatcher.onDidDispatch(TurnCancel, (event) => {
      if (event.target !== 'active' || event.reason !== 'user_cancelled') return;
      for (const entry of this.loop.snapshot().queue) {
        if (entry.attributes?.origin?.kind !== 'skill_activation') continue;
        const promptId = entry.attributes.promptId;
        if (promptId === undefined) continue;
        this.loop.cancel({ promptId }, userCancellationReason());
      }
    }));
  }

  async activate(input: SkillActivationInput): Promise<PromptLaunchResult> {
    await this.catalog.ready;
    const skill = this.userActivatableSkill(input);

    const skillArgs = input.args ?? '';
    const skillContent = this.renderSkillPrompt(skill, skillArgs);
    const content: ContentPart[] = [
      {
        type: 'text',
        text: renderUserSlashSkillPrompt({
          skillName: skill.name,
          skillArgs,
          skillContent,
          skillSource: skill.source,
          skillDir: skill.dir,
        }),
      },
      ...(input.content ?? []),
    ];

    const origin: SkillActivationOrigin = {
      kind: 'skill_activation',
      activationId: randomUUID(),
      skillName: skill.name,
      trigger: 'user-slash',
      skillType: skill.metadata.type,
      skillPath: skill.path,
      skillSource: skill.source,
      skillArgs: input.args,
      attachments: input.attachments,
      clientMetadata: input.clientMetadata,
    };
    const turn = await this.recordActivation(origin, content, input.promptId);
    if (turn?.id !== undefined) this.rememberModelToolParent(origin, turn.id);
    if (turn === undefined) {
      throw new Error2(
        ErrorCodes.TURN_AGENT_BUSY,
        'Cannot activate skill while another turn is active',
      );
    }
    await turn.ready.catch(() => undefined);
    if (turn.id === undefined) {
      throw new Error2(ErrorCodes.INTERNAL, 'Skill activation turn ended before it started');
    }
    if (this.scopeContext.agentContext.agentId === MAIN_AGENT_ID) {
      await applyPromptMetadataUpdate(
        {
          metadata: this.metadata,
          eventService: this.eventService,
          sessionId: this.sessionContext.sessionId,
          clientKind: visibilityClientKind(this.bootstrap.clientKind),
        },
        promptMetadataTextFromSkill(input),
      );
    }
    return { turn_id: turn.id };
  }

  async promptWithSkills(input: PromptWithSkillsInput): Promise<PromptWithSkillsResult> {
    if (input.input.length === 0) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, 'promptWithSkills requires a non-empty prompt');
    }
    if (input.skills.length === 0) {
      throw new Error2(
        ErrorCodes.REQUEST_INVALID,
        'promptWithSkills requires at least one skill',
      );
    }
    const { id, prepared, steerable, queued } = await this.submitBundled(input);
    if (queued) {
      const queuedSnapshot = this.loop.promptSnapshot(id)!;
      if (prepared.length === 1) {
        void this.loop.waitPrompt(id, 'launched').then((turn) => {
          if (turn?.id !== undefined) this.rememberModelToolParent(prepared[0]!.origin, turn.id);
        });
      }
      return { prompt_id: id, created_at: queuedSnapshot.createdAt, state: 'queued', steered: false };
    }
    const { snapshot, turn } = await this.loop.waitPrompt(id, 'launched-or-completed');
    if (turn === undefined) {
      if (snapshot.state === 'cancelled') {
        return { prompt_id: id, created_at: snapshot.createdAt, state: 'queued', steered: false };
      }
      if (snapshot.state !== 'blocked') {
        throw new Error2(ErrorCodes.INTERNAL, 'promptWithSkills failed to launch a turn');
      }
    }
    if (turn?.id !== undefined) {
      if (prepared.length === 1) this.rememberModelToolParent(prepared[0]!.origin, turn.id);
      else if (this.modelToolParent?.turnId === turn.id) this.modelToolParent = undefined;
    }
    if (turn !== undefined) await turn.ready.catch(() => undefined);
    return {
      turn_id: turn?.id,
      prompt_id: id,
      created_at: snapshot.createdAt,
      state: snapshot.state === 'blocked' ? 'blocked' : 'running',
      steered: steerable,
    };
  }

  private async submitBundled(input: PromptWithSkillsInput) {
    const admission = this.loop.beginPromptAdmission(input.promptId);
    try {
      const catalog = this.catalog;
      await catalog.ready;
      const prepared = input.skills.map((skill) => this.prepareBundled(skill));
      if (this.scopeContext.agentContext.agentId === MAIN_AGENT_ID) {
        await applyPromptMetadataUpdate(
          {
            metadata: this.metadata,
            eventService: this.eventService,
            sessionId: this.sessionContext.sessionId,
            clientKind: visibilityClientKind(this.bootstrap.clientKind),
          },
          promptMetadataTextFromBundledSkills(input),
        );
      }
      for (const activation of prepared) {
        void this.recordActivation(activation.origin);
      }
      const status = this.loop.snapshot();
      const steerable = input.steerIfActive === true && status.state === 'running';
      const submission = {
        role: 'user' as const,
        content: [...prepared.map((activation) => activation.part), ...input.input],
        attributes: {
          promptId: input.promptId,
          origin: {
            kind: 'user',
            skillActivations: prepared.map((activation) => activation.entry),
            clientMetadata: input.clientMetadata,
            attachments: input.attachments,
          } as PromptOrigin,
        },
      };
      const { id } = steerable ? this.loop.sendNow(submission) : this.loop.submit(submission);
      if (admission.cancellation !== undefined) this.loop.cancel({ promptId: id }, admission.cancellation);
      return {
        id,
        prepared,
        steerable,
        queued: !steerable && (status.state === 'running' || status.paused || status.queue.length > 0),
      };
    } finally {
      admission.dispose();
    }
  }

  recordModelToolActivation(origin: SkillActivationOrigin): void {
    const turnId = this.loop.snapshot().activeTurnId;
    if (turnId !== undefined) this.rememberModelToolParent(origin, turnId);
    void this.recordActivation(origin);
  }

  recordInvocationFailure(skillName: string, trigger: SkillInvokedEvent['trigger']): void {
    this.telemetry.track2('skill_invoked', { skill_name: skillName, trigger, outcome: 'error' });
  }

  modelToolContext(): ModelToolSkillContext {
    const status = this.loop.snapshot();
    if (status.state !== 'running' || status.activeTurnId === undefined || this.modelToolParent?.turnId !== status.activeTurnId) {
      return {};
    }
    return {
      workspaceDir: this.modelToolParent.workspaceDir,
    };
  }

  private rememberModelToolParent(origin: SkillActivationOrigin, turnId: number): void {
    if (this.ambiguousModelToolTurnId === turnId) return;
    const parent = this.modelToolParent?.turnId === turnId ? this.modelToolParent : undefined;
    const workspaceDir = this.catalog.catalog.listSkills().find((skill) => skill.path === origin.skillPath)?.workspaceDir;
    if (origin.trigger === 'model-tool' && parent !== undefined && parent.workspaceDir !== workspaceDir) {
      this.modelToolParent = undefined;
      this.ambiguousModelToolTurnId = turnId;
      return;
    }
    this.modelToolParent = { turnId, workspaceDir };
  }

  private prepareBundled(input: PromptSkillActivation): {
    readonly origin: SkillActivationOrigin;
    readonly part: ContentPart;
    readonly entry: BundledSkillActivation;
  } {
    const skill = this.userActivatableSkill(input);

    const skillArgs = input.args ?? '';
    const skillContent = this.renderSkillPrompt(skill, skillArgs);
    const activationId = randomUUID();
    const origin: SkillActivationOrigin = {
      kind: 'skill_activation',
      activationId,
      skillName: skill.name,
      trigger: 'user-slash',
      skillType: skill.metadata.type,
      skillPath: skill.path,
      skillSource: skill.source,
      skillArgs: input.args,
    };
    return {
      origin,
      part: skillActivationPart(
        renderUserSlashSkillPrompt({
          skillName: skill.name,
          skillArgs,
          skillContent,
          skillSource: skill.source,
          skillDir: skill.dir,
        }),
        activationId,
      ),
      entry: {
        activationId: origin.activationId,
        skillName: origin.skillName,
        skillArgs: origin.skillArgs,
        skillType: origin.skillType,
        skillPath: origin.skillPath,
        skillSource: origin.skillSource,
      },
    };
  }

  private userActivatableSkill(input: PromptSkillActivation): SkillDefinition {
    const skill = this.catalog.catalog.getSkill(input.name, input.path);
    if (skill === undefined) {
      this.recordInvocationFailure(input.name, 'user-slash');
      if (this.catalog.catalog.isDisabled(input.name, input.path)) {
        throw new Error2(ErrorCodes.SKILL_NOT_FOUND, `Skill "${input.name}" is disabled`);
      }
      throw new Error2(ErrorCodes.SKILL_NOT_FOUND, `Skill "${input.name}" was not found`);
    }
    if (!isUserActivatableSkillType(skill.metadata.type)) {
      this.recordInvocationFailure(skill.name, 'user-slash');
      throw new Error2(
        ErrorCodes.SKILL_TYPE_UNSUPPORTED,
        `Skill "${skill.name}" cannot be activated by the user`,
      );
    }
    return skill;
  }

  private async recordActivation(
    origin: SkillActivationOrigin,
    input?: readonly ContentPart[],
    promptId?: string,
  ): Promise<Turn | undefined> {
    await this.dispatcher.dispatch(
      new SkillActivated({
        agentId: this.scopeContext.agentContext.agentId,
        activationId: origin.activationId,
        skillName: origin.skillName,
        trigger: origin.trigger,
        skillArgs: origin.skillArgs,
        skillPath: origin.skillPath,
        skillSource: origin.skillSource,
      }),
    );
    this.publishActivation(origin);

    if (input === undefined) return undefined;
    const status = this.loop.snapshot();
    const running = status.state === 'running';
    const submission = {
      role: 'user' as const,
      content: [...input],
      attributes: { promptId, origin },
    };
    const { id } = running ? this.loop.sendNow(submission) : this.loop.submit(submission);
    return this.loop.waitPrompt(id, 'launched');
  }

  private renderSkillPrompt(skill: SkillDefinition, rawArgs: string): string {
    return this.catalog.catalog.renderSkillPrompt(skill, rawArgs, {
      sessionId: this.sessionContext.sessionId,
    });
  }

  private publishActivation(origin: SkillActivationOrigin): void {
    const skill = this.catalog.catalog.getSkill(origin.skillName, origin.skillPath);
    const pluginId = skill?.plugin?.id;
    const pluginOrigin = pluginId === undefined ? undefined : this.plugins?.pluginOrigin(pluginId);
    const skillOrigin = skill?.source === 'builtin'
      ? 'builtin'
      : pluginId === undefined
        ? 'custom'
        : pluginOrigin;
    this.telemetry.track2('skill_invoked', {
      skill_name: origin.skillName,
      trigger: origin.trigger,
      ...(pluginId === undefined ? {} : { plugin_id: pluginId }),
      ...(skillOrigin === undefined ? {} : { origin: skillOrigin }),
      outcome: 'ok',
    });
    if (origin.skillType === 'flow') {
      this.telemetry.track2('flow_invoked', {
        flow_name: origin.skillName,
      });
    }
  }
}
