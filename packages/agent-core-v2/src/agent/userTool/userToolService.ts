import { randomUUID } from 'node:crypto';

import type { ContentPart } from '@moonshot-ai/core/llm/message';
import type { ToolExecuteContext, ToolReturn } from '@moonshot-ai/core/tool/types';
import { type IDisposable } from '#/_base/di/lifecycle';
import { Service } from '#/_base/di/service';
import { abortable } from '#/_base/utils/abort';
import { IAgentLoopService } from '#/agent/loop/loop';
import type { AgentCoreTool, AgentToolContext, AgentToolFields } from '#/agent/toolExecutor/toolExecutor';
import type { AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import {
  contentToolReturn,
  failedContentToolReturn,
} from '#/agent/toolExecutor/toolPrepared';
import { IAgentToolPolicyService } from '#/features/permission/agent/toolPolicy/toolPolicy';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IAgentStateService } from '#/agent/state/agentState';
import {
  INTERACTION_TAG_AGENT_ID,
  INTERACTION_TAG_SESSION_ID,
  INTERACTION_TAG_TOOL_CALL_ID,
  INTERACTION_TAG_TURN_ID,
  type InteractionTags,
} from '#/human/interaction/interaction';
import { interactions } from '#/human/interaction/facade';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { IEventDispatcher } from '#/state/eventDispatcher';

import { IAgentUserToolService, type UserToolRegistration } from './userTool';
import {
  ToolsRegisterUserTool,
  ToolsUnregisterUserTool,
  userToolKey,
} from './userToolOps';

interface UserToolExecutionRequest {
  readonly turnId?: number;
  readonly toolCallId: string;
  readonly name: string;
  readonly args: unknown;
}

export interface UserToolExecutionResult {
  readonly output: string | ContentPart[];
  readonly isError?: boolean | undefined;
}

export class AgentUserToolService extends Service implements IAgentUserToolService {
  declare readonly _serviceBrand: undefined;

  private readonly registrations = new Map<string, IDisposable>();

  constructor(
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentToolRegistryService private readonly registry: IAgentToolRegistryService,
    @IAgentToolPolicyService private readonly toolPolicy: IAgentToolPolicyService,
    @IAgentLoopService private readonly profile: IAgentLoopService,
    @ISessionContext private readonly session: ISessionContext,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IAgentStateService private readonly agentState: IAgentStateService,
  ) {
    super();
    this.agentState.contributeState(userToolKey);
    this._register(
      this.dispatcher.afterRestore('user-tool', () => {
        this.restoreRegisteredTools();
      }),
    );
  }

  list(): readonly UserToolRegistration[] {
    return [...this.agentState.get(userToolKey).values()];
  }

  inheritUserTools(
    parent: IAgentUserToolService,
    activeToolNames?: readonly string[],
  ): void {
    for (const registration of parent.list()) {
      void this.dispatcher.dispatch(
        new ToolsRegisterUserTool({ ...registration, agentId: this.scopeContext.agentId }),
      );
      const activate =
        activeToolNames === undefined || activeToolNames.includes(registration.name);
      this.applyRegister(registration, { activate });
    }
  }

  register(input: UserToolRegistration): void {
    void this.dispatcher.dispatch(
      new ToolsRegisterUserTool({ ...input, agentId: this.scopeContext.agentId }),
    );
    this.applyRegister(input);
  }

  unregister(name: string): void {
    void this.dispatcher.dispatch(
      new ToolsUnregisterUserTool({ agentId: this.scopeContext.agentId, name }),
    );
    this.applyUnregister(name);
  }

  private restoreRegisteredTools(): void {
    const persistedActive = this.profile.getActiveToolNames();
    for (const registration of this.agentState.get(userToolKey).values()) {
      const activate =
        persistedActive === undefined || persistedActive.includes(registration.name);
      this.applyRegister(registration, { activate });
    }
  }

  private applyRegister(input: UserToolRegistration, options?: { readonly activate?: boolean }): void {
    const { name, description, parameters } = input;
    this.applyUnregister(name);
    const existing = this.registry.listReferences().find((ref) => ref.name === name);
    if (existing?.source === 'builtin' && !this.toolPolicy.isToolSupported(name, 'builtin')) {
      this.registry.unregister(name);
    }
    const tool: AgentCoreTool = {
      name,
      description,
      parameters,
      prepare: () => ({
        type: 'execute',
        prepared: { approvalRule: name },
      }),
      execute: (ctx) => this.executeUserTool(ctx, name, ctx.args),
    };
    this.registrations.set(
      name,
      this._register(
        this.registry.register(tool, { source: 'user', disclosure: input.disclosure }),
      ),
    );
    if (options?.activate === false) return;
    this.profile.addActiveTool(name);
  }

  private applyUnregister(name: string): void {
    const registration = this.registrations.get(name);
    if (registration === undefined) return;
    registration.dispose();
    this.registrations.delete(name);
    this.profile.removeActiveTool(name);
  }

  private async executeUserTool(
    ctx: ToolExecuteContext<unknown, AgentToolContext, AgentToolFields, AgentToolPrepared>,
    name: string,
    args: unknown,
  ): Promise<ToolReturn> {
    const id = `user_tool_${randomUUID()}`;
    const toolCallId = ctx.call.id;
    const { turnId } = ctx.context;
    const tags: InteractionTags = {
      [INTERACTION_TAG_AGENT_ID]: this.scopeContext.agentId,
      [INTERACTION_TAG_SESSION_ID]: this.session.sessionId,
      [INTERACTION_TAG_TOOL_CALL_ID]: toolCallId,
    };
    if (turnId !== undefined) tags[INTERACTION_TAG_TURN_ID] = turnId;
    const request = interactions.request<UserToolExecutionRequest, UserToolExecutionResult>({
      id,
      kind: 'user_tool',
      payload: {
        turnId,
        toolCallId,
        name,
        args,
      },
      tags,
    });
    let result: UserToolExecutionResult;
    try {
      result = await abortable(request, ctx.signal);
    } catch (error) {
      if (ctx.signal.aborted) {
        interactions.respond(id, {
          output: `User tool "${name}" was aborted.`,
          isError: true,
        });
      }
      throw error;
    }
    if (result.isError === true) {
      return failedContentToolReturn(result.output, `User tool "${name}" returned an error.`);
    }
    if (result.isError === false) ctx.set({ isError: false });
    return contentToolReturn(result.output);
  }
}
