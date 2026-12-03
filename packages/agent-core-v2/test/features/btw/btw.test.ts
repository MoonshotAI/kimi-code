import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { Emitter } from '#/_base/event';
import type { AgentContext } from '#/agent/agentContext/agentContext';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentToolApprovalService } from '#/agent/toolApproval/toolApproval';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import {
  BTW_AGENT_LABEL,
  BTW_READONLY_TOOLS,
  ISessionBtwService,
  SIDE_QUESTION_SYSTEM_REMINDER,
  TOOL_CALL_DISABLED_MESSAGE,
} from '#/features/btw/btw';
import { SessionBtwService } from '#/features/btw/btwService';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import {
  IAgentLifecycleService,
  type AgentScopeCreatedEvent,
} from '#/session/agentLifecycle/agentLifecycle';
import type { ToolCall } from '#human/llm/message';

import { stubAgentContext } from '../../agent/agentContext/stubs';
import {
  stubToolExecutorEvents,
  type ToolExecutorEventStubs,
} from '../../agent/toolExecutor/stubs';

describe('SessionBtwService', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let fork: ReturnType<typeof jest.fn>;
  let appendReminder: ReturnType<typeof jest.fn>;
  let formatDenyMessage: ReturnType<typeof jest.fn>;
  let executorEvents: ToolExecutorEventStubs;
  let onDidCreateScope: Emitter<AgentScopeCreatedEvent>;
  let childContext: AgentContext;
  let child: AgentScopeCreatedEvent['handle'];
  let setChildPermissionMode: ReturnType<typeof jest.fn>;

  function fireScopeCreated(
    handle: AgentScopeCreatedEvent['handle'],
    labels?: Readonly<Record<string, string>>,
  ): void {
    onDidCreateScope.fire({
      context: childContext,
      handle,
      meta: { type: 'sub', parentAgentId: 'main', forkedFrom: 'main', labels },
    });
  }

  function bashDecision(events: ToolExecutorEventStubs, name: string) {
    const toolCall: ToolCall = { type: 'function', id: `call_${name}`, name, arguments: '{}' };
    return events.fireBeforeExecute({
      turnId: 0,
      signal: new AbortController().signal,
      toolCall,
      toolCalls: [toolCall],
      args: {},
      execution: { approvalRule: name, execute: async () => ({ output: '' }) },
    });
  }

  beforeEach(() => {
    disposables = new DisposableStore();
    ix = disposables.add(new TestInstantiationService());
    appendReminder = jest.fn(() => 'reminder-id');
    formatDenyMessage = jest.fn((message: string) => `${message} [worker guidance]`);
    executorEvents = stubToolExecutorEvents();
    onDidCreateScope = disposables.add(new Emitter<AgentScopeCreatedEvent>());
    childContext = stubAgentContext('agent-btw-1', 2);
    setChildPermissionMode = jest.fn();

    child = {
      id: 'agent-btw-1',
      accessor: {
        get: (id: unknown) => {
          if (id === IAgentToolApprovalService) return { formatDenyMessage };
          if (id === IAgentToolExecutorService) return executorEvents.executor;
          if (id === IAgentReminderService) return { notify: appendReminder };
          if (id === IAgentPermissionModeService) {
            return { mode: 'manual', setMode: setChildPermissionMode };
          }
          return undefined;
        },
      },
    } as unknown as AgentScopeCreatedEvent['handle'];
    const main = {
      id: 'main',
      accessor: {
        get: (id: unknown) => {
          if (id === IAgentScopeContext) {
            return {
              _serviceBrand: undefined,
              agentId: 'main',
              agentContext: stubAgentContext('main', 1),
              scope: (subKey?: string) => subKey ?? '',
            };
          }
          if (id === IAgentPermissionModeService) return { mode: 'yolo' };
          return undefined;
        },
      },
    };
    fork = jest.fn(
      async (_source: unknown, opts?: { labels?: Readonly<Record<string, string>> }) => {
        fireScopeCreated(child, opts?.labels);
        return childContext;
      },
    );
    ix.stub(IAgentLifecycleService, {
      _serviceBrand: undefined,
      fork,
      onDidCreateScope: onDidCreateScope.event,
      handleOf: (id: string) => {
        if (id === 'main') return main;
        if (id === 'agent-btw-1') return child;
        return undefined;
      },
    } as unknown as IAgentLifecycleService);
    ix.set(ISessionBtwService, new SyncDescriptor(SessionBtwService));
  });
  afterEach(() => disposables.dispose());

  it('forks main with the btw label and configures a side-question child agent', async () => {
    const svc = ix.get(ISessionBtwService);
    const id = await svc.start();

    expect(id).toBe('agent-btw-1');
    expect(fork).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'main', generation: 1 }), {
      labels: { [BTW_AGENT_LABEL]: 'true' },
    });
    expect(appendReminder).toHaveBeenCalledWith(SIDE_QUESTION_SYSTEM_REMINDER, {
      variant: 'btw',
    });
  });

  it('starts the side-question child in the permission mode main is using', async () => {
    const svc = ix.get(ISessionBtwService);
    await svc.start();

    expect(setChildPermissionMode).toHaveBeenCalledWith('yolo');
  });

  it('vetoes non-read-only tool calls on the child through the btw deny listener', async () => {
    const svc = ix.get(ISessionBtwService);
    await svc.start();

    for (const name of ['Bash', 'Write', 'Edit']) {
      const decision = await bashDecision(executorEvents, name);

      expect(decision).toEqual({
        veto: {
          output: `${TOOL_CALL_DISABLED_MESSAGE} [worker guidance]`,
          isError: true,
        },
      });
    }
    expect(formatDenyMessage).toHaveBeenCalledWith(TOOL_CALL_DISABLED_MESSAGE);
  });

  it('allows read-only tool calls (Read, Grep, Glob) on the child', async () => {
    const svc = ix.get(ISessionBtwService);
    await svc.start();

    for (const name of BTW_READONLY_TOOLS) {
      const decision = await bashDecision(executorEvents, name);

      expect(decision).toBeUndefined();
    }
  });

  it('re-attaches the read-only veto when a btw-labelled agent scope is recreated', async () => {
    ix.get(ISessionBtwService);
    const rebuiltEvents = stubToolExecutorEvents();
    const rebuilt = {
      id: 'agent-btw-1',
      accessor: {
        get: (id: unknown) => {
          if (id === IAgentToolApprovalService) return { formatDenyMessage };
          if (id === IAgentToolExecutorService) return rebuiltEvents.executor;
          return undefined;
        },
      },
    } as unknown as AgentScopeCreatedEvent['handle'];

    fireScopeCreated(rebuilt, { [BTW_AGENT_LABEL]: 'true' });

    expect(await bashDecision(rebuiltEvents, 'Bash')).toEqual({
      veto: {
        output: `${TOOL_CALL_DISABLED_MESSAGE} [worker guidance]`,
        isError: true,
      },
    });
    expect(await bashDecision(rebuiltEvents, 'Read')).toBeUndefined();
  });

  it('leaves agent scopes without the btw label unrestricted', async () => {
    ix.get(ISessionBtwService);
    fireScopeCreated(child, undefined);
    fireScopeCreated(child, { parentAgentId: 'main' });

    expect(await bashDecision(executorEvents, 'Bash')).toBeUndefined();
  });
});
