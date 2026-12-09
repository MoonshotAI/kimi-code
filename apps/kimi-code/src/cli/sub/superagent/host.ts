import { createInterface } from 'node:readline';

import {
  cursorSeen,
  feishuEventOf,
  feishuSourceConfig,
  FeishuSeen,
  IConfigService,
  ISuperAgentService,
  nextSeen,
  resolveFeishuSecret,
  SUPERAGENT_DEFAULT_FEISHU_SOURCE_ID,
  SUPERAGENT_SECTION,
  type FeishuSourceConfig,
  type ServicesAccessor,
} from '@moonshot-ai/agent-core-v2';

import { t } from '#/i18n';
import {
  SuperAgentApiError,
  type SuperAgentClient,
  type SuperAgentEvaluationFilter,
  type SuperAgentPolicyPatch,
  type SuperAgentTicketFilter,
} from '#/tui/commands/superagent';
import {
  createInProcessSuperAgentClient,
  engineAccessorOf,
} from '#/tui/controllers/superagent-runtime';

export interface SuperAgentHostRequest {
  readonly id: number;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

export interface SuperAgentHostResponse {
  readonly id: number;
  readonly ok: boolean;
  readonly data?: unknown;
  readonly error?: { readonly code: string; readonly message: string };
}

export const SUPERAGENT_HOST_SHUTDOWN = 'host.shutdown';

class HostMethodError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'HostMethodError';
  }
}

function ticketFilterOf(params: Record<string, unknown>): SuperAgentTicketFilter {
  return {
    ...(params['attentionOnly'] === true ? { attentionOnly: true } : {}),
    ...(typeof params['state'] === 'string'
      ? { state: params['state'] as SuperAgentTicketFilter['state'] }
      : {}),
    ...(typeof params['action'] === 'string'
      ? { action: params['action'] as SuperAgentTicketFilter['action'] }
      : {}),
    ...(typeof params['limit'] === 'number' ? { limit: params['limit'] } : {}),
  };
}

function requiredString(params: Record<string, unknown>, key: string): string {
  const value = params[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new HostMethodError('invalid_params', t('cli.superagent.hostParamRequired', { key }));
  }
  return value;
}

function optionalString(params: Record<string, unknown>, key: string): string | undefined {
  const value = params[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export async function dispatchSuperAgentHostMethod(
  client: SuperAgentClient,
  method: string,
  params: Record<string, unknown>,
): Promise<unknown> {
  switch (method) {
    case 'superagent.status':
      return client.status();
    case 'superagent.list_tickets':
      return client.listTickets(ticketFilterOf(params));
    case 'superagent.list_spaces':
      return client.listSpaces();
    case 'superagent.ticket':
      return client.ticket(requiredString(params, 'ticketId'));
    case 'superagent.list_sources':
      return client.listSources();
    case 'superagent.poll_source':
      return client.pollSource(requiredString(params, 'sourceId'));
    case 'superagent.health':
      return client.health();
    case 'superagent.policy':
      return client.policy();
    case 'superagent.update_policy':
      return client.updatePolicy(params as unknown as SuperAgentPolicyPatch);
    case 'superagent.reset_policy':
      return client.resetPolicy();
    case 'superagent.list_evaluations':
      return client.listEvaluations(params as SuperAgentEvaluationFilter);
    case 'superagent.stop_ticket':
      return client.stopTicket(requiredString(params, 'ticketId'));
    case 'superagent.retry_ticket':
      return client.retryTicket(requiredString(params, 'ticketId'));
    case 'superagent.resume_ticket':
      return client.resumeTicket(requiredString(params, 'ticketId'));
    case 'superagent.answer_ticket':
      return client.answerTicket(
        requiredString(params, 'ticketId'),
        requiredString(params, 'answer'),
        optionalString(params, 'attentionId'),
      );
    case 'superagent.pause':
      return client.pause();
    case 'superagent.resume':
      return client.resume();
    default:
      throw new HostMethodError(
        'unknown_method',
        t('cli.superagent.hostUnknownMethod', { method }),
      );
  }
}

export function responseFor(request: SuperAgentHostRequest, result: unknown): SuperAgentHostResponse {
  return { id: request.id, ok: true, data: result ?? null };
}

export function errorFor(request: SuperAgentHostRequest, error: unknown): SuperAgentHostResponse {
  if (error instanceof SuperAgentApiError) {
    return { id: request.id, ok: false, error: { code: String(error.code), message: error.message } };
  }
  if (error instanceof HostMethodError) {
    return { id: request.id, ok: false, error: { code: error.code, message: error.message } };
  }
  return {
    id: request.id,
    ok: false,
    error: { code: 'internal_error', message: error instanceof Error ? error.message : String(error) },
  };
}

export interface SuperAgentHostSession {
  readonly client: SuperAgentClient;
  readonly service: ISuperAgentService;
  readonly accessor: ServicesAccessor;
}

export async function openSuperAgentHostSession(
  harness: unknown,
): Promise<SuperAgentHostSession | undefined> {
  const accessor: ServicesAccessor | undefined = engineAccessorOf(harness);
  if (accessor === undefined) return undefined;
  const service = accessor.get(ISuperAgentService);
  await service.start();
  return { client: createInProcessSuperAgentClient(service), service, accessor };
}

async function feishuConfigOf(session: SuperAgentHostSession): Promise<unknown> {
  const config = session.accessor.get(IConfigService);
  await config.ready;
  return config.get<{ feishu?: unknown } | undefined>(SUPERAGENT_SECTION)?.feishu;
}

export async function feishuConnectConfig(
  session: SuperAgentHostSession,
  fetchImpl: typeof fetch = fetch,
): Promise<Record<string, unknown>> {
  const raw = await feishuConfigOf(session).catch(() => undefined);
  if (raw === undefined) return { enabled: false };
  let config: FeishuSourceConfig;
  try {
    config = feishuSourceConfig(raw);
  } catch {
    return { enabled: false };
  }
  if (!/^cli_[0-9a-fA-F]{16}$/.test(config.appId)) return { enabled: false };
  const secret = resolveFeishuSecret('appSecret', config, (name) => process.env[name]);
  if (secret === undefined) return { enabled: false };
  let body: { code?: number; data?: { URL?: string; ClientConfig?: { PingInterval?: number } } };
  try {
    const response = await fetchImpl(`${config.baseUrl}/callback/ws/endpoint`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', locale: 'zh' },
      body: JSON.stringify({ AppID: config.appId, AppSecret: secret }),
      signal: AbortSignal.timeout(config.timeoutMs),
    });
    body = (await response.json()) as typeof body;
  } catch {
    return { enabled: false };
  }
  const url = body.data?.URL;
  if (body.code !== 0 || typeof url !== 'string' || url.length === 0) return { enabled: false };
  let serviceId = '';
  try {
    serviceId = new URL(url).searchParams.get('service_id') ?? '';
  } catch {
    return { enabled: false };
  }
  return {
    enabled: true,
    url,
    service_id: serviceId,
    ping_interval_sec: body.data?.ClientConfig?.PingInterval ?? 120,
  };
}

export async function intakeFeishuEvent(
  service: ISuperAgentService,
  config: FeishuSourceConfig,
  event: unknown,
): Promise<{ readonly applied: boolean; readonly reason?: string }> {
  await service.ensureStarted();
  const seen = new FeishuSeen();
  const before = service.sources().find((source) => source.id === SUPERAGENT_DEFAULT_FEISHU_SOURCE_ID);
  if (before !== undefined) seen.seed(cursorSeen(before.cursor));
  const mapping = feishuEventOf(event, {
    instanceId: SUPERAGENT_DEFAULT_FEISHU_SOURCE_ID,
    config,
    now: Date.now(),
    seen,
  });
  if (mapping.kind === 'ignored') return { applied: false, reason: mapping.reason };
  const trigger = mapping.trigger;
  let intake: Awaited<ReturnType<ISuperAgentService['intake']>>;
  try {
    intake = await service.intake(trigger);
  } catch (error) {
    seen.forget(trigger.externalId);
    throw error;
  }
  if (intake.outcome === 'paused') {
    seen.forget(trigger.externalId);
    throw new Error(t('cli.superagent.eventNotProcessed'));
  }
  const after = service.sources().find((source) => source.id === SUPERAGENT_DEFAULT_FEISHU_SOURCE_ID);
  await service.recordSourceCursor(SUPERAGENT_DEFAULT_FEISHU_SOURCE_ID, {
    ...after?.cursor,
    seen: nextSeen(cursorSeen(after?.cursor), [trigger.externalId]),
  });
  return { applied: true };
}

export interface SuperAgentHostIO {
  readonly input: NodeJS.ReadableStream;
  readonly write: (line: string) => void;
}

export async function serveSuperAgentHost(
  session: SuperAgentHostSession,
  io: SuperAgentHostIO,
): Promise<void> {
  const reader = createInterface({ input: io.input });
  for await (const line of reader) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    let request: SuperAgentHostRequest;
    try {
      request = JSON.parse(trimmed) as SuperAgentHostRequest;
    } catch {
      io.write(
        JSON.stringify({
          id: 0,
          ok: false,
          error: { code: 'invalid_request', message: t('cli.superagent.hostInvalidRequest') },
        }) + '\n',
      );
      continue;
    }
    if (request.method === SUPERAGENT_HOST_SHUTDOWN) {
      io.write(JSON.stringify({ id: request.id, ok: true, data: null }) + '\n');
      reader.close();
      return;
    }
    if (request.method === 'host.feishu_connect') {
      try {
        const result = await feishuConnectConfig(session);
        io.write(JSON.stringify(responseFor(request, result)) + '\n');
      } catch (error) {
        io.write(JSON.stringify(errorFor(request, error)) + '\n');
      }
      continue;
    }
    if (request.method === 'superagent.intake_feishu_event') {
      try {
        const raw = await feishuConfigOf(session);
        if (raw === undefined) {
          throw new HostMethodError(
            'feishu_not_configured',
            t('cli.superagent.hostFeishuNotConfigured'),
          );
        }
        const result = await intakeFeishuEvent(
          session.service,
          feishuSourceConfig(raw),
          (request.params ?? {})['event'],
        );
        io.write(JSON.stringify(responseFor(request, result)) + '\n');
      } catch (error) {
        io.write(JSON.stringify(errorFor(request, error)) + '\n');
      }
      continue;
    }
    try {
      await session.service.ensureStarted();
      const result = await dispatchSuperAgentHostMethod(
        session.client,
        request.method,
        request.params ?? {},
      );
      io.write(JSON.stringify(responseFor(request, result)) + '\n');
    } catch (error) {
      io.write(JSON.stringify(errorFor(request, error)) + '\n');
    }
  }
}

export async function runSuperAgentHost(): Promise<number> {
  const { createCliHarness } = await import('#/cli/harness');
  const harness = createCliHarness({ uiMode: 'cli' });
  const session = await openSuperAgentHostSession(harness).catch(() => undefined);
  if (session === undefined) {
    process.stderr.write(`${t('cli.superagent.hostNoEngine')}\n`);
    await harness.close().catch(() => undefined);
    return 1;
  }
  try {
    await serveSuperAgentHost(session, {
      input: process.stdin,
      write: (line) => {
        process.stdout.write(line);
      },
    });
  } finally {
    await session.service.stop().catch(() => undefined);
    await harness.close().catch(() => undefined);
  }
  return 0;
}
