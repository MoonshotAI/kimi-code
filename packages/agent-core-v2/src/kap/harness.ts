import type { ServiceClassRecipe } from '#/_base/di/fiber';
import type { IDisposable } from '#/_base/di/lifecycle';
import type { Scope, ScopeSeed } from '#/_base/di/scope';
import { logSeed, resolveLoggingConfig, type LoggingConfig } from '#/_base/log/logConfig';
import { resolveBootstrapOptions, type BootstrapInput } from '#/app/bootstrap/bootstrap';
import { bootstrap } from '#/app/composition/bootstrap';
import { prepareAppShutdown, shutdownApp, type ShutdownAppOptions } from '#/app/composition/shutdown';
import { IFeatureManager } from '#/app/feature/featureManager';
import { IFlagService } from '#/app/flag/flag';
import { IProjectService } from '#/app/project/project';
import { ISessionIndex } from '#/app/sessionIndex/sessionIndex';

import { ConversationService } from './events/conversationService';
import { subscribeConversation, type ConversationMessageListener } from './events/conversationSubscription';
import type { KapOperationContext } from './operations/context';

const SESSION_INDEX_STARTUP_BUDGET_MS = 3000;

export interface HarnessLogger {
  warn(details: Record<string, unknown>, message: string): void;
}

export interface HarnessOptions extends BootstrapInput {
  readonly seeds?: ScopeSeed;
  readonly features?: readonly ServiceClassRecipe[];
  readonly logging?: LoggingConfig;
  readonly logger?: HarnessLogger;
  readonly beforeReady?: (core: Scope) => void | Promise<void>;
}

export interface HarnessSubscribeParams {
  readonly session_id: string;
  readonly agent_id?: string;
}

export interface Harness {
  readonly core: Scope;
  readonly context: KapOperationContext;
  readonly conversations: ConversationService;
  subscribe(params: HarnessSubscribeParams, listener: ConversationMessageListener): Promise<IDisposable>;
  close(options?: ShutdownAppOptions): Promise<void>;
}

export async function createHarness(options: HarnessOptions): Promise<Harness> {
  const { seeds, features, logging, logger, beforeReady, ...input } = options;
  const { app: core } = bootstrap(input, [...logSeed(logging ?? defaultLogging(input)), ...(seeds ?? [])]);
  try {
    const featureManager = core.accessor.get(IFeatureManager);
    for (const feature of features ?? []) featureManager.provideUnit(feature);
    await beforeReady?.(core);
    await whenReady(core, logger);
  } catch (error) {
    await shutdownApp(core).catch(() => undefined);
    throw error;
  }
  prepareAppShutdown(core);

  const conversations = new ConversationService(core);
  const subscriptions = new Set<IDisposable>();
  let closing: Promise<void> | undefined;

  return {
    core,
    context: { core, conversations },
    conversations,
    subscribe: async (params, listener) => {
      const subscription = subscribeConversation(
        conversations,
        { sessionId: params.session_id, agentId: params.agent_id },
        listener,
      );
      const handle: IDisposable = {
        dispose: () => {
          subscriptions.delete(handle);
          subscription.dispose();
        },
      };
      subscriptions.add(handle);
      await subscription.ready;
      return handle;
    },
    close: (shutdown = {}) => {
      closing ??= (async () => {
        for (const subscription of subscriptions) subscription.dispose();
        conversations.dispose();
        await shutdownApp(core, shutdown);
      })();
      return closing;
    },
  };
}

async function whenReady(core: Scope, logger: HarnessLogger | undefined): Promise<void> {
  await core.accessor.get(IFlagService).ready;

  try {
    await core.accessor.get(IProjectService).list();
  } catch (error) {
    logger?.warn({ err: messageOf(error) }, 'workspace catalog startup sync failed');
  }

  try {
    const startedAt = Date.now();
    const status = await core.accessor.get(ISessionIndex).prepare({ deadlineMs: SESSION_INDEX_STARTUP_BUDGET_MS });
    if (status.state === 'preparing' || status.state === 'degraded') {
      logger?.warn(
        { state: status.state, reason: status.reason, elapsedMs: Date.now() - startedAt },
        'session index not ready within startup budget; serving authoritative reads until ready',
      );
    }
  } catch (error) {
    logger?.warn({ err: messageOf(error) }, 'session index prepare failed; falling back to on-demand reads');
  }
}

function defaultLogging(input: BootstrapInput): LoggingConfig {
  const { homeDir, env } = resolveBootstrapOptions(input);
  return resolveLoggingConfig({ homeDir, env });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
