import { describe, expectTypeOf, it } from 'vitest';

import type { ApprovalRequest, ApprovalResponse, Event, QuestionRequest } from '#/index';

type EventByType<T extends Event['type']> = Extract<Event, { readonly type: T }>;

describe('Event public types', () => {
  it('narrows assistant deltas by type', () => {
    expectTypeOf<EventByType<'assistant.delta'>['delta']>().toEqualTypeOf<string>();
  });

  it('narrows hook results by type', () => {
    expectTypeOf<EventByType<'hook.result'>['hookEvent']>().toEqualTypeOf<string>();
    expectTypeOf<EventByType<'hook.result'>['content']>().toEqualTypeOf<string>();
    expectTypeOf<EventByType<'hook.result'>['blocked']>().toEqualTypeOf<boolean | undefined>();
  });

  it('narrows tool calls by type', () => {
    expectTypeOf<EventByType<'tool.call.started'>['toolCallId']>().toEqualTypeOf<string>();
    expectTypeOf<EventByType<'tool.call.started'>['name']>().toEqualTypeOf<string>();
    expectTypeOf<EventByType<'tool.call.started'>['args']>().toEqualTypeOf<unknown>();
    expectTypeOf<EventByType<'tool.updated'>['taskId']>().toEqualTypeOf<string>();
    expectTypeOf<EventByType<'tool.updated'>['fields']>().toEqualTypeOf<
      Readonly<Record<string, unknown>>
    >();
    expectTypeOf<EventByType<'tool.updated'>['output']>().toEqualTypeOf<
      { readonly offset: number; readonly text: string } | undefined
    >();
    expectTypeOf<EventByType<'mcp.server.status'>['server']['nextRetryAt']>().toEqualTypeOf<
      number | undefined
    >();
  });

  it('exposes LLM stream timing on step completion events', () => {
    expectTypeOf<EventByType<'turn.step.completed'>['llmFirstTokenLatencyMs']>().toEqualTypeOf<
      number | undefined
    >();
    expectTypeOf<EventByType<'turn.step.completed'>['llmStreamDurationMs']>().toEqualTypeOf<
      number | undefined
    >();
    expectTypeOf<EventByType<'turn.step.completed'>['llmRequestBuildMs']>().toEqualTypeOf<
      number | undefined
    >();
    expectTypeOf<EventByType<'turn.step.completed'>['llmServerFirstTokenMs']>().toEqualTypeOf<
      number | undefined
    >();
    expectTypeOf<EventByType<'turn.step.completed'>['llmServerDecodeMs']>().toEqualTypeOf<
      number | undefined
    >();
    expectTypeOf<EventByType<'turn.step.completed'>['llmClientConsumeMs']>().toEqualTypeOf<
      number | undefined
    >();
    expectTypeOf<EventByType<'turn.step.completed'>['llmClientBlockedMs']>().toEqualTypeOf<
      number | undefined
    >();
  });

  it('narrows agent lifecycle events by type', () => {
    expectTypeOf<EventByType<'agent.opened'>['agentId']>().toEqualTypeOf<string>();
    expectTypeOf<EventByType<'agent.opened'>['runInBackground']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<EventByType<'agent.opened'>['parentToolCallId']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<EventByType<'agent.closed'>['reason']>().toEqualTypeOf<
      'remove' | 'session_close' | 'evicted' | 'open_failed'
    >();
  });

  it('narrows cron fired events by type', () => {
    expectTypeOf<EventByType<'cron.fired'>['prompt']>().toEqualTypeOf<string>();
    expectTypeOf<EventByType<'cron.fired'>['origin']['kind']>().toEqualTypeOf<'cron_job'>();
  });

  it('exposes approval and question reverse-RPC requests', () => {
    expectTypeOf<ApprovalRequest['turnId']>().toEqualTypeOf<number | undefined>();
    expectTypeOf<ApprovalRequest['toolName']>().toEqualTypeOf<string>();
    expectTypeOf<ApprovalRequest['agentId']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<QuestionRequest['agentId']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<QuestionRequest['questions'][number]['question']>().toEqualTypeOf<string>();
  });

  it('exposes optional continuation info on turn.ended', () => {
    expectTypeOf<EventByType<'turn.ended'>['continuation']>().toEqualTypeOf<
      'turn' | 'background' | 'none' | undefined
    >();
  });

  it('narrows compaction schedule changes by type', () => {
    expectTypeOf<EventByType<'compaction.schedule_changed'>['promptId']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<EventByType<'compaction.schedule_changed'>['instruction']>().toEqualTypeOf<string | undefined>();
  });

  it('exposes optional session scope on approval responses', () => {
    expectTypeOf<ApprovalResponse['scope']>().toEqualTypeOf<'session' | undefined>();
  });

  it('covers every event in exhaustive switches', () => {
    function handle(event: Event): void {
      switch (event.type) {
        case 'agent.status.updated':
        case 'session.meta.updated':
        case 'event.session.created':
        case 'event.session.status_changed':
        case 'event.session.work_changed':
        case 'event.workspace.created':
        case 'event.workspace.updated':
        case 'event.workspace.deleted':
        case 'event.config.changed':
        case 'event.config.warning':
        case 'event.model_catalog.changed':
        case 'event.plugin.changed':
        case 'event.capability.changed':
        case 'goal.updated':
        case 'skill.activated':
        case 'plugin_command.activated':
        case 'environment.status.changed':
        case 'error':
        case 'warning':
        case 'turn.started':
        case 'turn.ended':
        case 'turn.step.started':
        case 'turn.step.completed':
        case 'turn.step.retrying':
        case 'turn.step.interrupted':
        case 'turn.step.stream_reset':
        case 'assistant.delta':
        case 'hook.result':
        case 'thinking.delta':
        case 'tool.call.delta':
        case 'tool.call.started':
        case 'tool.updated':
        case 'auto_review.decision':
        case 'shell.output':
        case 'shell.started':
        case 'shell.completed':
        case 'tool.result':
        case 'tool.list.updated':
        case 'mcp.server.status':
        case 'agent.opened':
        case 'agent.closed':
        case 'compaction.started':
        case 'compaction.blocked':
        case 'compaction.schedule_changed':
        case 'compaction.cancelled':
        case 'compaction.completed':
        case 'task.started':
        case 'task.terminated':
        case 'background.task.started':
        case 'background.task.terminated':
        case 'cron.fired':
        case 'prompt.submitted':
        case 'prompt.completed':
        case 'prompt.aborted':
        case 'prompt.steered':
        case 'prompt.queued':
          return;
        default:
          assertNever(event);
      }
    }

    expectTypeOf(handle).toEqualTypeOf<(event: Event) => void>();
  });
});

function assertNever(value: never): never {
  throw new Error(String(value));
}
