import {
  IPluginRuntimeProviderService,
  type RegisterPluginProviderInput,
  type Scope,
} from '@moonshot-ai/agent-core-v2';

import type { RegisterPluginProviderRequestWire } from '../../protocol/rest-plugin';

export async function registerPluginRuntimeProvider(
  core: Scope,
  pluginId: string,
  body: RegisterPluginProviderRequestWire,
): Promise<{ readonly provider_id: string; readonly model_ids: string[] }> {
  const input: RegisterPluginProviderInput = {
    id: body.id,
    name: body.name,
    transport:
      body.transport.kind === 'http'
        ? {
            kind: 'http',
            protocol: body.transport.protocol,
            baseUrl: body.transport.base_url,
            ...(body.transport.api_key !== undefined
              ? { apiKey: body.transport.api_key }
              : {}),
            ...(body.transport.headers !== undefined
              ? { headers: body.transport.headers }
              : {}),
          }
        : body.transport.kind === 'backend'
          ? {
              kind: 'backend',
              method: body.transport.method,
              ...(body.transport.params !== undefined
                ? { params: body.transport.params }
                : {}),
            }
          : {
              kind: 'acp',
              command: body.transport.command,
              ...(body.transport.args !== undefined ? { args: body.transport.args } : {}),
              ...(body.transport.cwd !== undefined ? { cwd: body.transport.cwd } : {}),
              ...(body.transport.env !== undefined ? { env: body.transport.env } : {}),
              ...(body.transport.scrub_env !== undefined
                ? { scrubEnv: body.transport.scrub_env }
                : {}),
            },
    models: body.models.map((m) => ({
      id: m.id,
      ...(m.name !== undefined ? { name: m.name } : {}),
      ...(m.wire_model !== undefined ? { wireModel: m.wire_model } : {}),
      ...(m.max_context_size !== undefined ? { maxContextSize: m.max_context_size } : {}),
      ...(m.capabilities !== undefined ? { capabilities: m.capabilities } : {}),
      ...(m.support_efforts !== undefined ? { supportEfforts: m.support_efforts } : {}),
      ...(m.default_effort !== undefined ? { defaultEffort: m.default_effort } : {}),
      ...(m.effort_wire_models !== undefined
        ? { effortWireModels: m.effort_wire_models }
        : {}),
    })),
  };
  const result = await core
    .accessor
    .get(IPluginRuntimeProviderService)
    .registerProvider(pluginId, input);
  return {
    provider_id: result.providerId,
    model_ids: [...result.modelIds],
  };
}

export async function unregisterPluginRuntimeProvider(
  core: Scope,
  pluginId: string,
  providerId: string,
): Promise<{ readonly ok: true; readonly removed: boolean }> {
  const removed = await core
    .accessor
    .get(IPluginRuntimeProviderService)
    .unregisterProvider(pluginId, providerId);
  return { ok: true, removed };
}
