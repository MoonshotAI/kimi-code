import {
  ErrorCodes,
  Error2,
  getLiveSessionById,
  isServiceAvailableInScope,
  resolveSessionAgentHandle,
  type IScopeHandle,
  type Scope,
  type ServiceRoute,
} from '@moonshot-ai/agent-core-v2';

import type { ScopeKind } from './channel';
import { resolveChannelRoute } from './channelRegistry';
import { assertSerializable } from './errors';

export type ChannelLookup = (name: string) => ServiceRoute | undefined;

export async function resolveScope(
  core: Scope,
  scopeKind: ScopeKind,
  params: Record<string, string>,
): Promise<Scope | IScopeHandle> {
  if (scopeKind === 'core') return core;
  const sessionId = params['session_id'] ?? '';
  const session = getLiveSessionById(core.accessor, sessionId);
  if (session === undefined) {
    throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${sessionId} not found`);
  }
  if (scopeKind === 'session') return session;
  const agentId = params['agent_id'] ?? '';
  const agent = await resolveSessionAgentHandle(session, agentId);
  if (agent === undefined) {
    throw new Error2(
      ErrorCodes.AGENT_NOT_FOUND,
      `agent ${agentId} not found in session ${sessionId}`,
    );
  }
  return agent;
}

export async function resolveService(
  core: Scope,
  scopeKind: ScopeKind,
  params: Record<string, string>,
  serviceName: string,
  lookup: ChannelLookup = (name) => resolveChannelRoute(core, name),
): Promise<object> {
  const scope = await resolveScope(core, scopeKind, params);
  const route = lookup(serviceName);
  if (route === undefined) {
    throw new Error2(ErrorCodes.REQUEST_INVALID, `unknown service: ${serviceName}`);
  }
  if (!isServiceAvailableInScope(route.scope, scopeKind)) {
    throw new Error2(
      ErrorCodes.REQUEST_INVALID,
      `service not available in ${scopeKind} scope: ${serviceName}`,
    );
  }
  try {
    return scope.accessor.get(route.id) as object;
  } catch {
    throw new Error2(
      ErrorCodes.REQUEST_INVALID,
      `service not available in ${scopeKind} scope: ${serviceName}`,
    );
  }
}

export async function dispatch(
  core: Scope,
  scopeKind: ScopeKind,
  params: Record<string, string>,
  serviceName: string,
  method: string,
  arg: unknown,
  lookup: ChannelLookup = (name) => resolveChannelRoute(core, name),
): Promise<unknown> {
  const service = await resolveService(core, scopeKind, params, serviceName, lookup);
  const member = (service as Record<string, unknown>)[method];
  if (member === undefined) {
    throw new Error2(ErrorCodes.REQUEST_INVALID, `method not found: ${serviceName}.${method}`);
  }

  if (typeof member !== 'function') {
    return assertSerializable(member);
  }

  const args = Array.isArray(arg) ? arg : arg === undefined ? [] : [arg];
  const result = await (member as (...a: unknown[]) => unknown).apply(service, args);
  return assertSerializable(result);
}
