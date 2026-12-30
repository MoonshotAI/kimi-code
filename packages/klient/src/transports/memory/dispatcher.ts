import {
  getLiveSessionById,
  IEventService,
  isServiceAvailableInScope,
  MAIN_AGENT_ID,
  resolveRouteScope,
  resolveServiceRoute,
  type IAgentScopeHandle,
  type ResolvedRouteScope,
  type ServiceIdentifier,
} from '@moonshot-ai/agent-core-v2';
import { agentContextOf } from '@moonshot-ai/agent-core-v2/agent/scopeContext/scopeContext';
import {
  INTERACTION_TAG_AGENT_ID,
  INTERACTION_TAG_SESSION_ID,
  type Interaction,
  type InteractionKind,
  type InteractionRequest,
} from '@moonshot-ai/agent-core-v2/human/interaction/interaction';
import { interactions } from '@moonshot-ai/agent-core-v2/human/interaction/facade';
import { IAgentLoopService, type LoopNotifyMessage, type PromptPayload } from '@moonshot-ai/agent-core-v2/agent/loop/loop';
import { AgentLoopEvent } from '@moonshot-ai/agent-core-v2/agent/loop/agentLoopEvent';
import type { LlmRequestContent, LlmRequestModel, LlmRequestProfile } from '@moonshot-ai/core/llm/request';
import type { InitializedLlmRequestPart } from '@moonshot-ai/core/llm/requester';
import { streamLlmRequest } from '@moonshot-ai/core/llm/stream';
import { credentialRecovery } from '@moonshot-ai/core/llm/policy/credentials';
import {
  fromCoreToolOutput,
  toCorePart,
  type ContentPart as LegacyContentPart,
} from '@moonshot-ai/agent-core-v2/human/message';
import type { SkillActivationOrigin } from '@moonshot-ai/agent-core-v2/agent/contextMemory/types';
import { ITelemetryService } from '@moonshot-ai/agent-core-v2/app/telemetry/telemetry';
import type {
  PromptWithSkillsInput,
  SkillActivationInput,
} from '@moonshot-ai/agent-core-v2/features/skill/skill';
import { IAgentSkillService } from '@moonshot-ai/agent-core-v2/features/skill/skillService';
import { IEventBus } from '@moonshot-ai/agent-core-v2/app/event/eventBus';
import { recordPromptVisibility } from '@moonshot-ai/agent-core-v2/session/sessionMetadata/promptMetadata';
import { ISessionMetadata } from '@moonshot-ai/agent-core-v2/session/sessionMetadata/sessionMetadata';
import { ISessionContext } from '@moonshot-ai/agent-core-v2/session/sessionContext/sessionContext';
import { IBootstrapService } from '@moonshot-ai/agent-core-v2/app/bootstrap/bootstrap';
import { visibilityClientKind } from '@moonshot-ai/agent-core-v2/app/clientKind/clientKind';
import type {
  FileMeta,
  GetResult,
  SaveOptions,
} from '@moonshot-ai/agent-core-v2/app/file/fileService';
import { FileErrors } from '@moonshot-ai/agent-core-v2/app/file/fileService';
import { Error2, ErrorCodes } from '@moonshot-ai/agent-core-v2/errors';

import { Readable } from 'node:stream';

import type { EventSourceRef, IDisposable, ScopeRef } from '../../core/channel.js';
import { RPCError } from '../../core/errors.js';
import { IProviderCatalogService } from '@moonshot-ai/agent-core-v2/features/providerCatalog/catalog/providerCatalogService';

const providerCatalogRoutes: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  modelService: {
    get: 'getModelRecord',
    list: 'listModelRecords',
    set: 'setModelRecord',
    delete: 'deleteModelRecord',
  },
  providerService: {
    get: 'getProviderConfig',
    list: 'listProviderConfigs',
    set: 'setProviderConfig',
    delete: 'deleteProviderConfig',
  },
  modelResolver: {
    listModels: 'listModels',
    listProviders: 'listProviders',
    getProvider: 'getProvider',
    setDefaultModel: 'setDefaultModel',
  },
};

export interface ScopeLike {
  readonly accessor: {
    get<T>(id: ServiceIdentifier<T>): T;
  };
}

export function wireClone<T>(value: T): T {
  return cloneAsJson(value, '') as T;
}

function cloneAsJson(input: unknown, key: string): unknown {
  const value = hasToJson(input) ? input.toJSON(key) : input;
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return value;
    case 'number':
      if (!Number.isFinite(value)) return null;
      return value === 0 ? 0 : value;
    case 'object':
      break;
    case 'bigint':
      throw new TypeError('A BigInt cannot be sent to a client');
    case 'undefined':
    case 'function':
    case 'symbol':
      return undefined;
  }
  if (value === null) return null;
  if (Array.isArray(value)) {
    return Array.from(value, (item, index) => cloneAsJson(item, String(index)) ?? null);
  }
  const entries: [string, unknown][] = [];
  for (const [name, member] of Object.entries(value)) {
    const cloned = cloneAsJson(member, name);
    if (cloned !== undefined) entries.push([name, cloned]);
  }
  if (value instanceof Error) {
    if (!entries.some(([name]) => name === 'name')) entries.unshift(['name', value.name]);
    if (!entries.some(([name]) => name === 'message')) entries.push(['message', value.message]);
    if (value.cause !== undefined && !entries.some(([name]) => name === 'cause')) {
      const cause = cloneAsJson(value.cause, 'cause');
      if (cause !== undefined) entries.push(['cause', cause]);
    }
  }
  return Object.fromEntries(entries);
}

function hasToJson(value: unknown): value is { toJSON(key: string): unknown } {
  return typeof value === 'object' && value !== null && 'toJSON' in value && typeof value.toJSON === 'function';
}

function projectAgentEvent(event: unknown): unknown {
  if (
    typeof event !== 'object' ||
    event === null ||
    !('type' in event) ||
    event.type !== 'tool.result' ||
    !('output' in event)
  ) {
    return event;
  }
  return { ...event, output: fromCoreToolOutput(event.output) };
}

function pendingInteractionsOfSession(sessionId: string): readonly Interaction[] {
  return interactions.findAll({
    resolved: false,
    tags: { [INTERACTION_TAG_SESSION_ID]: sessionId },
  });
}

function pendingIdsOfSession(sessionId: string): readonly string[] {
  return pendingInteractionsOfSession(sessionId).map((i) => i.id);
}

function respondScoped(sessionId: string, id: string, response: unknown): boolean {
  if (
    interactions.findOne({
      id,
      resolved: false,
      tags: { [INTERACTION_TAG_SESSION_ID]: sessionId },
    }) === undefined
  ) {
    return false;
  }
  return interactions.respond(id, response);
}

function withSessionTags<TPayload>(
  sessionId: string,
  req: InteractionRequest<TPayload>,
): InteractionRequest<TPayload> {
  return {
    ...req,
    tags: {
      ...req.tags,
      [INTERACTION_TAG_AGENT_ID]: req.tags?.[INTERACTION_TAG_AGENT_ID] ?? MAIN_AGENT_ID,
      [INTERACTION_TAG_SESSION_ID]: sessionId,
    },
  };
}

function interactionServiceView(sessionId: string): Record<string, unknown> {
  return {
    request: (req: InteractionRequest) =>
      interactions.request(withSessionTags(sessionId, req)),
    enqueue: (req: InteractionRequest) =>
      interactions.enqueue(withSessionTags(sessionId, req)),
    respond: (id: string, response: unknown) => {
      respondScoped(sessionId, id, response);
    },
    listPending: (kind?: InteractionKind) =>
      interactions.findAll({
        kind,
        resolved: false,
        tags: { [INTERACTION_TAG_SESSION_ID]: sessionId },
      }),
    isRecentlyResolved: (id: string) =>
      interactions.findOne({
        id,
        resolved: true,
        tags: { [INTERACTION_TAG_SESSION_ID]: sessionId },
      }) !== undefined,
    onDidChangePending: (listener: (event: unknown) => void) =>
      interactions.onDidChangePending(listener),
    onDidResolve: (listener: (event: unknown) => void) =>
      interactions.onDidResolve(listener),
  };
}

function approvalServiceView(sessionId: string): Record<string, unknown> {
  return {
    listPending: () =>
      pendingInteractionsOfSession(sessionId)
        .filter((i) => i.kind === 'approval')
        .map((i) => ({ ...(i.payload as Record<string, unknown>), id: i.id })),
    decide: (id: string, response: unknown) => {
      respondScoped(sessionId, id, response);
    },
  };
}

function questionServiceView(sessionId: string): Record<string, unknown> {
  return {
    listPending: () =>
      pendingInteractionsOfSession(sessionId)
        .filter((i) => i.kind === 'question')
        .map((i) => ({ ...(i.payload as Record<string, unknown>), id: i.id })),
    answer: (id: string, result: unknown) => {
      respondScoped(sessionId, id, result);
    },
    dismiss: (id: string) => {
      respondScoped(sessionId, id, null);
    },
  };
}

type LegacyPromptPayload = Omit<PromptPayload, 'input'> & {
  readonly input: readonly LegacyContentPart[];
};
type LegacySteerEntry = Omit<LoopNotifyMessage, 'content'> & {
  readonly content: readonly LegacyContentPart[];
};
type LegacyPromptWithSkillsInput = Omit<PromptWithSkillsInput, 'input'> & {
  readonly input: readonly LegacyContentPart[];
};

interface SkillSubmission {
  readonly promptId?: string;
  readonly controller: AbortController;
}

const skillSubmissionsByLoop = new WeakMap<object, Set<SkillSubmission>>();

function skillSubmissionsOf(agent: IAgentScopeHandle): Set<SkillSubmission> {
  const loop = agent.accessor.get(IAgentLoopService);
  let submissions = skillSubmissionsByLoop.get(loop);
  if (submissions === undefined) {
    submissions = new Set();
    skillSubmissionsByLoop.set(loop, submissions);
  }
  return submissions;
}

async function trackSkillSubmission<T>(
  agent: IAgentScopeHandle,
  promptId: string | undefined,
  submit: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const submissions = skillSubmissionsOf(agent);
  const submission: SkillSubmission = { promptId, controller: new AbortController() };
  submissions.add(submission);
  try {
    return await submit(submission.controller.signal);
  } finally {
    submissions.delete(submission);
  }
}

function stopSkillSubmission(agent: IAgentScopeHandle, promptId?: string): boolean {
  for (const submission of skillSubmissionsOf(agent)) {
    if (submission.controller.signal.aborted) continue;
    if (promptId !== undefined && submission.promptId !== promptId) continue;
    submission.controller.abort();
    return true;
  }
  return false;
}

function agentSkillServiceView(agent: IAgentScopeHandle): Record<string, unknown> {
  const skill = agent.accessor.get(IAgentSkillService);
  return {
    activate: (input: SkillActivationInput) =>
      trackSkillSubmission(agent, input.promptId, (signal) => skill.activate(input, { signal })),
    promptWithSkills: (input: LegacyPromptWithSkillsInput) =>
      trackSkillSubmission(agent, input.promptId, (signal) =>
        skill.promptWithSkills({ ...input, input: input.input.map(toCorePart) }, { signal })),
    recordModelToolActivation: (origin: SkillActivationOrigin) => {
      skill.recordModelToolActivation(origin);
    },
  };
}

function agentLoopServiceView(agent: IAgentScopeHandle): Record<string, unknown> {
  const loop = agent.accessor.get(IAgentLoopService);
  return {
    submit: async (input: LegacyPromptPayload) => {
      await loop.ready();
      if (input.rejectIfBusy === true && !loop.canDispatchImmediately()) {
        throw new Error2(ErrorCodes.TURN_AGENT_BUSY, 'another turn is already in progress');
      }
      const result = loop.submit({
        role: 'user',
        content: input.input.map(toCorePart),
        attributes: {
          origin: { kind: 'user' },
          ...(input.promptId === undefined ? {} : { promptId: input.promptId }),
        },
      });
      if (agentContextOf(agent).agentId === MAIN_AGENT_ID) {
        void recordPromptVisibility({
          metadata: agent.accessor.get(ISessionMetadata),
          eventService: agent.accessor.get(IEventService),
          sessionId: agent.accessor.get(ISessionContext).sessionId,
          clientKind: visibilityClientKind(agent.accessor.get(IBootstrapService).clientKind),
        });
      }
      return {
        prompt_id: result.id,
        submitted: true as const,
        accepted_as: result.acceptedAs,
      };
    },
    notifyClient: (input: LegacySteerEntry) =>
      loop.notifyClient({
        ...input,
        content: input.content.map(toCorePart),
      }),
    get: () => loop.messages(),
    cancelFromUser: (turnId?: number) => {
      const snapshot = loop.snapshot();
      if (snapshot.state === 'running') {
        agent.accessor.get(ITelemetryService).track2('cancel', {
          from: 'streaming',
          request_id: snapshot.activeRequestId,
        });
      }
      if (loop.cancel(turnId === undefined ? undefined : { turnId }) || turnId !== undefined) return;
      stopSkillSubmission(agent);
    },
    cancelPrompt: (promptId: string) => {
      try {
        loop.cancel({ promptId });
      } catch (error) {
        if (!(error instanceof Error2) || error.code !== ErrorCodes.PROMPT_NOT_FOUND || !stopSkillSubmission(agent, promptId)) throw error;
      }
    },
  };
}

export interface MemoryDispatcher {
  call(scope: ScopeRef, service: string, method: string, args: unknown[]): Promise<unknown>;
  stream(scope: ScopeRef, service: string, method: string, args: unknown[]): AsyncIterable<unknown>;
  listen(
    scope: ScopeRef,
    source: EventSourceRef,
    handler: (data: unknown) => void,
    onError?: (error: Error) => void,
  ): IDisposable;
}

const REQUEST_INVALID = 40001;
const NOT_FOUND = 40404;
const MCP_SERVER_NOT_FOUND = 40408;
const MCP_OAUTH_FAILED = 40929;
const PROMPT_ID_CONFLICT = 40927;

const MCP_MANAGEMENT_SERVICE = 'mcpManagementService';

const AGENT_CONTEXT_SERVICES: ReadonlySet<string> = new Set([
  'agentTokenCountingService',
  'agentUsageService',
]);

function rethrowFileErrorAsRpc(error: unknown): never {
  if (error instanceof Error2 && error.code === FileErrors.codes.FILE_NOT_FOUND) {
    throw new RPCError(NOT_FOUND, error.message, error.details);
  }
  throw error;
}

function rethrowMcpManagementErrorAsRpc(error: unknown): never {
  if (error instanceof Error2) {
    switch (error.code) {
      case ErrorCodes.MCP_SERVER_NOT_FOUND:
        throw new RPCError(MCP_SERVER_NOT_FOUND, error.message, error.details);
      case ErrorCodes.REQUEST_INVALID:
      case ErrorCodes.CONFIG_INVALID:
        throw new RPCError(REQUEST_INVALID, error.message, error.details);
      case ErrorCodes.MCP_OAUTH_FAILED:
        throw new RPCError(MCP_OAUTH_FAILED, error.message, error.details);
    }
  }
  throw error;
}

type FileServiceWireTarget = {
  save(source: Readable, filename: string, options?: SaveOptions): Promise<FileMeta>;
  get(fileId: string): Promise<GetResult>;
};

export function createMemoryDispatcher(root: ScopeLike): MemoryDispatcher {
  async function resolveScope(scope: ScopeRef): Promise<ResolvedRouteScope> {
    const resolved = await resolveRouteScope(root, scope);
    if (resolved !== undefined) return resolved;
    if (scope.sessionId !== undefined && getLiveSessionById(root.accessor, scope.sessionId) === undefined) {
      throw new RPCError(NOT_FOUND, `session not found: ${scope.sessionId}`);
    }
    if (scope.agentId === MAIN_AGENT_ID) {
      throw new RPCError(NOT_FOUND, 'main agent was not found');
    }
    throw new RPCError(NOT_FOUND, `agent not found: ${scope.agentId}`);
  }

  function sessionInteractionView(
    resolved: ResolvedRouteScope,
    service: string,
  ): Record<string, unknown> | undefined {
    if (resolved.kind !== 'session') return undefined;
    const sessionId = resolved.sessionId as string;
    if (service === 'sessionInteractionService') return interactionServiceView(sessionId);
    if (service === 'sessionApprovalService') return approvalServiceView(sessionId);
    if (service === 'sessionQuestionService') return questionServiceView(sessionId);
    return undefined;
  }

  function resolveService(resolved: ResolvedRouteScope, service: string): Record<string, unknown> {
    if (
      service === 'sessionInteractionService' ||
      service === 'sessionApprovalService' ||
      service === 'sessionQuestionService'
    ) {
      const view = sessionInteractionView(resolved, service);
      if (view === undefined) {
        throw new RPCError(REQUEST_INVALID, `service not available in ${resolved.kind} scope: ${service}`);
      }
      return view;
    }
    if (service === 'agentSkillService') {
      if (resolved.kind !== 'agent') {
        throw new RPCError(REQUEST_INVALID, `service not available in ${resolved.kind} scope: ${service}`);
      }
      return agentSkillServiceView(resolved.handle as IAgentScopeHandle);
    }
    if (service === 'agentLoopService' || service === 'agentContextMemoryService') {
      if (resolved.kind !== 'agent') {
        throw new RPCError(REQUEST_INVALID, `service not available in ${resolved.kind} scope: ${service}`);
      }
      return agentLoopServiceView(resolved.handle as IAgentScopeHandle);
    }
    const routedService = providerCatalogRoutes[service] === undefined ? service : 'providerCatalog';
    const route = resolveServiceRoute(routedService);
    if (route === undefined) {
      throw new RPCError(REQUEST_INVALID, `unknown service: ${service}`);
    }
    if (!isServiceAvailableInScope(route.scope, resolved.kind)) {
      throw new RPCError(REQUEST_INVALID, `service not available in ${resolved.kind} scope: ${service}`);
    }
    return resolved.handle.accessor.get(route.id) as Record<string, unknown>;
  }

  function subscribeStream(
    resolved: ResolvedRouteScope,
    name: string,
    handler: (data: unknown) => void,
  ): IDisposable {
    if (resolved.kind === 'core' && name === 'events') {
      const bus = resolved.handle.accessor.get(IEventService);
      return bus.subscribe((event) => {
        handler(wireClone(event));
      });
    }
    if (resolved.kind === 'session' && name === 'interactions') {
      const sessionId = resolved.sessionId as string;
      let last = pendingIdsOfSession(sessionId).join('');
      return {
        dispose: interactions.onDidChangePending(() => {
          const next = pendingIdsOfSession(sessionId).join('');
          if (next === last) return;
          last = next;
          handler(wireClone(pendingInteractionsOfSession(sessionId)));
        }),
      };
    }
    if (resolved.kind === 'session' && name === 'interactions:resolved') {
      const sessionId = resolved.sessionId as string;
      const known = new Set(pendingIdsOfSession(sessionId));
      const detachChange = interactions.onDidChangePending(() => {
        for (const id of pendingIdsOfSession(sessionId)) known.add(id);
      });
      const detachResolve = interactions.onDidResolve((resolution) => {
        if (!known.delete(resolution.id)) return;
        handler(wireClone(resolution));
      });
      return {
        dispose: () => {
          detachChange();
          detachResolve();
        },
      };
    }
    if (resolved.kind === 'agent' && name === 'events') {
      const agent = resolved.handle as IAgentScopeHandle;
      const bus = agent.accessor.get(IEventBus);
      let loop: IAgentLoopService | undefined;
      try {
        loop = agent.accessor.get(IAgentLoopService);
      } catch {
        loop = undefined;
      }
      const busSub = bus.subscribe((event) => {
        if (event instanceof AgentLoopEvent || event.type === AgentLoopEvent.type) {
          const loopEvent = event as AgentLoopEvent;
          handler(wireClone({
            type: AgentLoopEvent.type,
            agentId: loopEvent.agentId,
            time: loopEvent.time,
            event: loopEvent.event,
          }));
          return;
        }
        handler(wireClone(projectAgentEvent(event)));
      });
      const promptSub = typeof loop?.onDidSettlePrompt === 'function'
        ? loop.onDidSettlePrompt((notice) => {
            if (notice.state === 'cancelled') {
              handler(wireClone({
                type: 'prompt.aborted',
                time: notice.time,
                promptId: notice.promptId,
                abortedAt: new Date(notice.time).toISOString(),
              }));
              return;
            }
            handler(wireClone({
              type: 'prompt.completed',
              time: notice.time,
              promptId: notice.promptId,
              finishedAt: new Date(notice.time).toISOString(),
              reason: notice.state,
            }));
          })
        : undefined;
      return {
        dispose: () => {
          busSub.dispose();
          promptSub?.dispose();
        },
      };
    }
    throw new RPCError(REQUEST_INVALID, `unknown event stream: ${name} (${resolved.kind})`);
  }

  function subscribeSource(
    resolved: ResolvedRouteScope,
    source: EventSourceRef,
    handler: (data: unknown) => void,
  ): IDisposable {
    if (source.kind === 'stream') {
      return subscribeStream(resolved, source.name, handler);
    }
    if (!/^on[A-Z]/.test(source.event)) {
      throw new RPCError(REQUEST_INVALID, `not an event property: ${source.event}`);
    }
    const instance = resolveService(resolved, source.service);
    const emitter = instance[source.event];
    if (typeof emitter !== 'function') {
      throw new RPCError(REQUEST_INVALID, `event not found: ${source.service}.${source.event}`);
    }
    return (emitter as (listener: (data: unknown) => void) => IDisposable).call(
      instance,
      (data) => {
        handler(wireClone(data));
      },
    );
  }

  return {
    async call(scope, service, method, args) {
      const resolved = await resolveScope(scope);
      const instance = resolveService(resolved, service);
      const routes = providerCatalogRoutes[service];
      const routedMethod = routes === undefined ? method : routes[method];
      if (service === 'fileService' && method === 'save') {
        const [data, filename, options] = args as [string, string, SaveOptions | undefined];
        const files = instance as FileServiceWireTarget;
        try {
          const meta = await files.save(
            Readable.from(Buffer.from(data, 'base64')),
            filename,
            options,
          );
          return wireClone(meta);
        } catch (error) {
          rethrowFileErrorAsRpc(error);
        }
      }
      if (service === 'fileService' && method === 'get') {
        const [fileId] = args as [string];
        const files = instance as FileServiceWireTarget;
        try {
          const { meta, stream } = await files.get(fileId);
          const chunks: Buffer[] = [];
          for await (const chunk of stream()) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
          }
          return { meta: wireClone(meta), data: Buffer.concat(chunks).toString('base64') };
        } catch (error) {
          rethrowFileErrorAsRpc(error);
        }
      }
      const member = routedMethod === undefined ? undefined : instance[routedMethod];
      if (member === undefined) {
        throw new RPCError(REQUEST_INVALID, `method not found: ${service}.${method}`);
      }
      if (typeof member !== 'function') {
        return wireClone(member);
      }
      const clonedArgs = args.map(wireClone);
      const callArgs = AGENT_CONTEXT_SERVICES.has(service)
        ? [agentContextOf(resolved.handle as IAgentScopeHandle), ...clonedArgs]
        : clonedArgs;
      try {
        const result = await (member as (...a: unknown[]) => unknown).apply(instance, callArgs);
        return wireClone(result);
      } catch (error) {
        if (service === 'modelsDevImport' && error instanceof Error2) {
          throw new RPCError(REQUEST_INVALID, error.message, error.details);
        }
        if (service === MCP_MANAGEMENT_SERVICE) {
          rethrowMcpManagementErrorAsRpc(error);
        }
        if (error instanceof Error2 && error.code === ErrorCodes.PROMPT_ID_CONFLICT) {
          throw new RPCError(PROMPT_ID_CONFLICT, error.message, error.details);
        }
        if (service === 'agentLoopService' && method === 'submit' && error instanceof Error2 && error.code === ErrorCodes.TURN_AGENT_BUSY) {
          throw new RPCError(REQUEST_INVALID, error.message, { code: error.code });
        }
        throw error;
      }
    },

    stream(scope, service, method, args): AsyncIterable<unknown> {
      if (service === 'modelResolver' && method === 'generate') {
        return {
          [Symbol.asyncIterator]() {
            let source: AsyncIterator<unknown> | undefined;
            let started: Promise<void> | undefined;
            const controller = new AbortController();

            const ensureStarted = (): Promise<void> => {
              started ??= (async () => {
                const resolved = await resolveScope(scope);
                const [modelId, input, params] = args;
                const providerCatalog = resolved.handle.accessor.get(IProviderCatalogService);
                const model = providerCatalog.get(modelId as string);
                const requester = providerCatalog.createRequester(
                  model,
                  wireClone(params) as InitializedLlmRequestPart | undefined,
                );
                const resolvedInput = wireClone(input) as LlmRequestProfile &
                  LlmRequestContent &
                  Pick<LlmRequestModel, 'responseFormat'>;
                source = streamLlmRequest(
                  requester.request({
                    model: { responseFormat: resolvedInput.responseFormat },
                    profile: {
                      systemPrompt: resolvedInput.systemPrompt,
                      tools: resolvedInput.tools,
                    },
                    content: { messages: resolvedInput.messages },
                    policy: {
                      retry: { maxAttemptsPerStep: 1 },
                      recoveries: [credentialRecovery],
                    },
                  }),
                  { signal: controller.signal },
                )[Symbol.asyncIterator]();
              })();
              return started;
            };

            return {
              async next() {
                await ensureStarted();
                const result = await source!.next();
                if (result.done) return { done: true, value: undefined };
                return { done: false, value: wireClone(result.value) };
              },
              async return(value?: unknown) {
                controller.abort();
                await source?.return?.(value);
                return { done: true as const, value: undefined };
              },
            };
          },
        };
      }

      return {
        [Symbol.asyncIterator]() {
          let source: AsyncIterator<unknown> | undefined;
          let started: Promise<void> | undefined;

          const ensureStarted = (): Promise<void> => {
            started ??= (async () => {
              const resolved = await resolveScope(scope);
              const instance = resolveService(resolved, service);
              const member = instance[method];
              if (member === undefined) {
                throw new RPCError(REQUEST_INVALID, `method not found: ${service}.${method}`);
              }
              if (typeof member !== 'function') {
                throw new RPCError(REQUEST_INVALID, `not a streaming method: ${service}.${method}`);
              }
              const clonedArgs = args.map(wireClone);
              const iterable = (member as (...a: unknown[]) => unknown).apply(
                instance,
                clonedArgs,
              ) as AsyncIterable<unknown>;
              source = iterable[Symbol.asyncIterator]();
            })();
            return started;
          };

          return {
            async next() {
              await ensureStarted();
              const result = await source!.next();
              if (result.done) return { done: true, value: undefined };
              return { done: false, value: wireClone(result.value) };
            },
            async return(value?: unknown) {
              await source?.return?.(value);
              return { done: true as const, value: undefined };
            },
          };
        },
      };
    },

    listen(scope, source, handler, onError) {
      let inner: IDisposable | undefined;
      let disposed = false;
      void resolveScope(scope).then(
        (resolved) => {
          if (disposed) return;
          try {
            inner = subscribeSource(resolved, source, handler);
          } catch (error) {
            onError?.(error instanceof Error ? error : new Error(String(error)));
          }
        },
        (error: unknown) => {
          onError?.(error instanceof Error ? error : new Error(String(error)));
        },
      );
      return {
        dispose: () => {
          disposed = true;
          inner?.dispose();
        },
      };
    },
  };
}
