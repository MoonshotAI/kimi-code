import { describe, expect, it } from 'vitest';

import type { ContextMessage } from '#/agent/contextMemory/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { toDisposable } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { IConfigService } from '#/app/config/config';
import { IFlagService } from '#/app/flag/flag';
import { AgentPluginDevService } from '#/features/plugin/agent/pluginDevMode';
import { IPluginService } from '#/features/plugin/app/plugin';
import { IPluginUiGovernanceService } from '#/features/plugin/app/uiGovernance';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import type { ContextInjectionContext, ContextInjectionProvider } from '#/features/reminder/types';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { IEventDispatcher } from '#/state/eventDispatcher';

import { stubFlag } from '../../../app/flag/stubs';
import { StubConfigService } from '../../../stubs';
import { createReminderStub } from '../../reminder/stubs';

function assistantMessage(text: string): ContextMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text }],
    toolCalls: [],
  };
}

function userMessage(text: string): ContextMessage {
  return {
    role: 'user',
    content: [{ type: 'text', text }],
  };
}

describe('AgentPluginDevService reminder cadence and Node execution architecture anchor', () => {
  it('delivers the 3-tier execution model in full reminders and preserves the backend / mcpServers / hooks anchor in sparse reminders', async () => {
    const history: ContextMessage[] = [];
    let registeredProvider: ContextInjectionProvider | undefined;

    const ix = new TestInstantiationService();
    ix.set(IAgentScopeContext, {
      _serviceBrand: undefined,
      agentId: 'main',
    } as unknown as IAgentScopeContext);
    ix.set(ISessionContext, {
      _serviceBrand: undefined,
      sessionId: 'sess-1',
      cwd: '/tmp',
    } as unknown as ISessionContext);
    ix.set(ISessionMetadata, {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      read: async () => ({ custom: {} }),
      update: async () => {},
      onDidChangeMetadata: () => toDisposable(() => {}),
    } as unknown as ISessionMetadata);
    ix.set(IAgentToolRegistryService, {
      _serviceBrand: undefined,
      resolve: () => undefined,
      isReserved: () => false,
      register: () => toDisposable(() => {}),
    } as unknown as IAgentToolRegistryService);
    ix.set(IAgentLoopService, {
      _serviceBrand: undefined,
      messages: () => history,
      addActiveTool: () => {},
      removeActiveTool: () => {},
      addLoopHook: () => toDisposable(() => {}),
    } as unknown as IAgentLoopService);
    ix.set(
      IAgentReminderService,
      createReminderStub({
        register: (_variant, provider) => {
          registeredProvider = provider as ContextInjectionProvider;
          return toDisposable(() => {});
        },
      }),
    );
    ix.set(IPluginService, { _serviceBrand: undefined } as unknown as IPluginService);
    ix.set(
      IPluginUiGovernanceService,
      { _serviceBrand: undefined } as unknown as IPluginUiGovernanceService,
    );
    ix.set(IFlagService, stubFlag(true));
    ix.set(IConfigService, new StubConfigService({}));
    ix.set(IEventDispatcher, {
      _serviceBrand: undefined,
      afterRestore: () => toDisposable(() => {}),
      dispatch: async () => {},
    } as unknown as IEventDispatcher);

    const service = ix.createInstance(AgentPluginDevService);
    try {
      expect(registeredProvider).toBeDefined();
      await service.enter();
      expect(service.isActive).toBe(true);

      const evalReminder = async (
        ctx: Partial<ContextInjectionContext>,
      ): Promise<Awaited<ReturnType<ContextInjectionProvider>>> =>
        registeredProvider!({
          injectedPositions: [],
          lastInjectedAt: null,
          lastInjection: undefined,
          lastDisclosure: undefined,
          isNewTurn: true,
          ...ctx,
        });

      const firstFull = await evalReminder({ injectedPositions: [], lastInjectedAt: null });
      expect(typeof firstFull).toBe('string');
      expect(firstFull).toContain('Plugin Dev mode is active across turns');
      expect(firstFull).toContain('Background & Local Node.js Execution Model (3 Tiers)');
      expect(firstFull).toContain('KIMI_BUNDLED_NODE_PATH');
      expect(firstFull).toContain('"backend": "./backend/index.mjs"');
      expect(firstFull).toContain('ctx.backend.call');
      expect(firstFull).toContain('ctx.mcp.callTool');
      expect(firstFull).toContain('"hooks"');
      expect(firstFull).toContain('127.0.0.1:<port>');

      history.push(userMessage('injected full reminder'));
      history.push(assistantMessage('turn 1'));

      const deduped = await evalReminder({ injectedPositions: [0], lastInjectedAt: 0 });
      expect(deduped).toBeUndefined();

      history.push(userMessage('can plugins run node or background.js?'));
      history.push(assistantMessage('turn 2'));

      const sparse = await evalReminder({ injectedPositions: [0], lastInjectedAt: 0 });
      expect(typeof sparse).toBe('string');
      expect(sparse).toContain('Plugin Dev mode remains active.');
      expect(sparse).toContain('<iframe sandbox="allow-scripts">');
      expect(sparse).toContain('activationEvents');
      expect(sparse).toContain('tools:register');
      expect(sparse).toContain('mcpServers');
      expect(sparse).toContain('ctx.tools.register');
      expect(sparse).toContain('"backend": "./backend/index.mjs"');
      expect(sparse).toContain('ctx.backend.call(method, args)');
      expect(sparse).toContain('hooks');
      expect(sparse).toContain('trustLevel: "local-process"');
      expect(sparse).toContain('never self-host a `127.0.0.1` HTTP server');

      history.push(assistantMessage('turn 3'));
      history.push(assistantMessage('turn 4'));
      history.push(assistantMessage('turn 5'));

      const refreshedFull = await evalReminder({ injectedPositions: [0], lastInjectedAt: 0 });
      expect(typeof refreshedFull).toBe('string');
      expect(refreshedFull).toContain('Background & Local Node.js Execution Model (3 Tiers)');

      await service.exit();
      const exitResult = await evalReminder({ injectedPositions: [0], lastInjectedAt: 0 });
      expect(exitResult).toEqual({
        content: expect.stringContaining('Plugin Dev mode is now off'),
        disclosure: 'exit',
      });
    } finally {
      service.dispose();
    }
  });
});
