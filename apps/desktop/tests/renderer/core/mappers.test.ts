
import { describe, expect, it } from 'vitest';

import { toAppSession, wireEventSessionId,
  toAppAgentState,
  toAppConfig,
  toAppEvent,
  toAppGoal,
  toAppPromptContent,
  toAppInteractionEvent,
  toAppFsEntry,
  toAppWorkspace,
  toWireMessageContent,
} from '../../../src/renderer/core/api/daemon/mappers';
import type { WireInteraction } from '../../../src/renderer/core/api/daemon/wire';

describe('toAppFsEntry symlink directories', () => {
  it('maps the directory target marker without changing the symlink kind', () => {
    const entry = toAppFsEntry({
      path: 'link',
      name: 'link',
      kind: 'symlink',
      modified_at: '2026-01-01T00:00:00.000Z',
      is_directory: true,
    });
    expect(entry.kind).toBe('symlink');
    expect(entry.isDirectory).toBe(true);
  });
});

describe('toWireMessageContent media sources', () => {
  it('keeps a sessionMedia source in the session-scoped wire namespace', () => {
    expect(
      toWireMessageContent({ type: 'image', source: { kind: 'sessionMedia', fileId: 'f_sess' } }),
    ).toEqual({ type: 'image', source: { kind: 'session_media', file_id: 'f_sess' } });
  });

  it('preserves media names', () => {
    expect(
      toWireMessageContent({
        type: 'image',
        source: { kind: 'sessionMedia', fileId: 'f_sess' },
        name: 'photo.png',
      }),
    ).toEqual({
      type: 'image',
      source: { kind: 'session_media', file_id: 'f_sess' },
      name: 'photo.png',
    });
  });
});

describe('messages waiting on the server', () => {
  it('keeps text, files and pictures of every origin, and marks what the composer cannot show', () => {
    expect([
      { type: 'text', text: 'hello' },
      { type: 'file', file_id: 'f1', name: 'a.pdf', media_type: 'application/pdf', size: 3 },
      { type: 'image', source: { kind: 'file', file_id: 'f2' }, name: 'a.png' },
      { type: 'video', source: { kind: 'session_media', file_id: 'f3' } },
      { type: 'image', source: { kind: 'url', url: 'https://example.com/a.png' } },
      { type: 'image', source: { kind: 'base64', media_type: 'image/png', data: 'AAAA' } },
      { type: 'thinking', thinking: 'hm' },
    ].map((part) => toAppPromptContent(part as Parameters<typeof toAppPromptContent>[0]))).toEqual([
      { type: 'text', text: 'hello' },
      { type: 'file', fileId: 'f1', name: 'a.pdf', mediaType: 'application/pdf', size: 3 },
      { type: 'image', source: { kind: 'file', fileId: 'f2' }, name: 'a.png' },
      { type: 'video', source: { kind: 'sessionMedia', fileId: 'f3' } },
      { type: 'image', source: { kind: 'url', url: 'https://example.com/a.png' } },
      { type: 'image', source: { kind: 'base64', mediaType: 'image/png', data: 'AAAA' } },
      { type: 'unknown', raw: { type: 'thinking', thinking: 'hm' } },
    ]);
  });
});

describe('toAppEvent session', () => {
  function frame(change: 'created' | 'updated' | 'archived' | 'restored' | 'deleted') {
    return {
      type: 'session' as const,
      change,
      event_created_at: '2026-01-01T00:00:00.000Z',
      session: {
        id: 'sess_1',
        workspace_id: 'wd_1',
        cwd: '/work/app',
        title: 'Renamed',
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-02T00:00:00.000Z',
        activity: 'background' as const,
        archived: false,
        last_prompt: 'hello',
      },
    };
  }

  it('maps archived and restored changes', () => {
    expect(toAppEvent(frame('archived'))).toEqual({
      type: 'sessionArchived',
      sessionId: 'sess_1',
      workspaceId: 'wd_1',
    });
    expect(toAppEvent(frame('restored'))).toEqual({ type: 'sessionRestored', sessionId: 'sess_1' });
  });

  it('maps deleted changes', () => {
    expect(toAppEvent(frame('deleted'))).toEqual({ type: 'sessionDeleted', sessionId: 'sess_1' });
  });

  it('maps the full session on updates', () => {
    expect(toAppEvent(frame('updated'))).toMatchObject({
      type: 'sessionWorkChanged',
      sessionId: 'sess_1',
      busy: true,
      mainTurnActive: false,
      session: {
        title: 'Renamed',
        lastPrompt: 'hello',
        cwd: '/work/app',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z',
      },
    });
  });

  it('keeps the session host and maps host status events', () => {
    expect(toAppEvent({ ...frame('updated'), session: { ...frame('updated').session, host_id: 'dev' } }))
      .toMatchObject({ session: { hostId: 'dev' } });
    expect(toAppEvent({
      type: 'event.host.changed',
      event_created_at: '2026-01-01T00:00:00.000Z',
      hosts: [{ id: 'dev', host: 'dev@example.test', status: 'ready' }],
    })).toEqual({
      type: 'hostsChanged',
      hosts: [{ id: 'dev', host: 'dev@example.test', status: 'ready' }],
    });
  });
});

describe('session access and access_changed mappings', () => {
  it('maps event.session.access_changed to camelCase AppEvent and resolves wireEventSessionId', () => {
    const wire = {
      type: 'event.session.access_changed',
      event_created_at: '2026-12-23T00:00:00.000Z',
      session_id: 'sess_take',
      writable: false,
      reason: 'takeover',
      holder: {
        pid: 4321,
        hostname: 'host',
        client_identity: 'kimi_code_cli',
        client_display_name: 'Kimi Code CLI',
        started_at: 123,
      },
    } as never;
    expect(toAppEvent(wire)).toEqual({
      type: 'sessionAccessChanged',
      sessionId: 'sess_take',
      writable: false,
      reason: 'takeover',
      holder: {
        pid: 4321,
        hostname: 'host',
        clientIdentity: 'kimi_code_cli',
        clientDisplayName: 'Kimi Code CLI',
        startedAt: 123,
      },
    });
    expect(wireEventSessionId(wire)).toBe('sess_take');
  });

  it('maps wire session_access onto AppSession.sessionAccess', () => {
    const app = toAppSession({
      id: 'sess_a',
      workspace_id: 'ws_1',
      cwd: '/work/a',
      title: 't',
      created_at: '2026-12-23T00:00:00.000Z',
      updated_at: '2026-12-23T00:00:00.000Z',
      activity: 'idle',
      session_access: {
        writable: false,
        holder: { pid: 1, hostname: 'h', client_identity: 'kimi_code_desktop', started_at: 5 },
      },
    } as never);
    expect(app.sessionAccess).toEqual({
      writable: false,
      holder: { pid: 1, hostname: 'h', clientIdentity: 'kimi_code_desktop', startedAt: 5 },
    });
  });
});

describe('toAppInteractionEvent', () => {
  const approval: WireInteraction = {
    type: 'interaction',
    session_id: 's1',
    agent_id: 'agent-2',
    event_created_at: '2026-01-01T00:00:00.000Z',
    interaction_id: 'a1',
    kind: 'approval',
    status: 'pending',
    tool_call_id: 'tc-1',
    request: {
      tool_name: 'Bash',
      action: 'run',
      tool_input_display: { kind: 'command' },
      expires_at: '2026-01-02T00:00:00.000Z',
    },
  };

  it('maps a pending approval with its agent', () => {
    expect(toAppInteractionEvent(approval)).toEqual({
      type: 'approvalRequested',
      sessionId: 's1',
      approval: {
        approvalId: 'a1',
        sessionId: 's1',
        agentId: 'agent-2',
        toolCallId: 'tc-1',
        toolName: 'Bash',
        action: 'run',
        display: { kind: 'command' },
      },
    });
  });

  it('falls back to the interaction id when an approval has no tool call id', () => {
    const event = toAppInteractionEvent({ ...approval, tool_call_id: undefined });
    expect(event.type === 'approvalRequested' && event.approval.toolCallId).toBe('a1');
  });

  it('maps a pending question', () => {
    const event = toAppInteractionEvent(
      ({
        type: 'interaction',
        session_id: 's1',
        agent_id: 'main',
        event_created_at: '2026-01-01T00:00:00.000Z',
        interaction_id: 'q1',
        kind: 'question',
        status: 'pending',
        request: { questions: [{ id: 'q_0', question: 'Pick', options: [{ id: 'o1', label: 'A' }] }] },
      } satisfies WireInteraction),
    );
    expect(event).toMatchObject({
      type: 'questionRequested',
      question: { questionId: 'q1', agentId: 'main', questions: [{ id: 'q_0', options: [{ id: 'o1', label: 'A' }] }] },
    });
  });

  it('maps an ended approval with its outcome and response', () => {
    expect(
      toAppInteractionEvent(
        {
          ...approval,
          status: 'ended',
          outcome: 'rejected',
          response: { decision: 'rejected', feedback: 'no', selected_label: 'Revise' },
        },
      ),
    ).toEqual({
      type: 'interactionEnded',
      sessionId: 's1',
      interactionId: 'a1',
      kind: 'approval',
      outcome: 'rejected',
      feedback: 'no',
      selectedLabel: 'Revise',
    });
  });
});

describe('toAppWorkspace', () => {
  it('preserves the registered kind and additional directories from the wire contract', () => {
    expect(toAppWorkspace({
      id: 'wm_1',
      root: '/a',
      name: 'A',
      kind: 'implicit',
      additional_dirs: ['/b', '/c'],
      session_count: 2,
    })).toEqual({
      id: 'wm_1',
      root: '/a',
      name: 'A',
      kind: 'implicit',
      additionalDirs: ['/b', '/c'],
      lastOpenedAt: undefined,
      sessionCount: 2,
    });
  });
});

describe('agent feed frames', () => {
  it('maps the agent frame mode switches', () => {
    expect(
      toAppAgentState({
        type: 'agent',
        session_id: 's1',
        agent_id: 'main',
        event_created_at: '2026-01-01T00:00:00.000Z',
        status: 'running',
        model: 'k2',
        permission_mode: 'auto',
        plan_mode: true,
        swarm_mode: false,
        tower_mode: false,
      }),
    ).toEqual({
      status: 'running',
      model: 'k2',
      thinking: undefined,
      permissionMode: 'auto',
      planMode: true,
      swarmMode: false,
      towerMode: false,
    });
  });

  it('keeps the compacting flag of the agent frame beside its status', () => {
    expect(
      toAppAgentState({
        type: 'agent',
        session_id: 's1',
        agent_id: 'main',
        event_created_at: '2026-01-01T00:00:00.000Z',
        status: 'running',
        compacting: true,
        plan_mode: false,
        swarm_mode: false,
        tower_mode: false,
      }),
    ).toMatchObject({ status: 'running', compacting: true });
  });

  it('maps the compaction start time of the agent frame to epoch milliseconds', () => {
    expect(
      toAppAgentState({
        type: 'agent',
        session_id: 's1',
        agent_id: 'main',
        event_created_at: '2026-01-01T00:00:05.000Z',
        status: 'idle',
        compacting: true,
        compacting_started_at: '2026-01-01T00:00:00.000Z',
        plan_mode: false,
        swarm_mode: false,
        tower_mode: false,
      }),
    ).toMatchObject({ compacting: true, compactingStartedAt: Date.parse('2026-01-01T00:00:00.000Z') });
  });

  it('treats a goal frame without a goal as no goal', () => {
    expect(toAppGoal(undefined)).toBeNull();
  });

  it('maps auto_review fields on WireConfig into AppConfig.autoReview', () => {
    expect(
      toAppConfig({
        providers: {},
        auto_review: { model: 'custom/fast', effort: 'low', timeoutMs: 25000 },
      } as never).autoReview,
    ).toEqual({
      model: 'custom/fast',
      effort: 'low',
      timeoutMs: 25000,
    });
    expect(toAppConfig({ providers: {} } as never).autoReview).toBeUndefined();
  });

  it('maps prompt_prediction enabled state and defaults to undefined when absent', () => {
    expect(toAppConfig({ providers: {} } as never).promptPrediction).toBeUndefined();
    expect(toAppConfig({ providers: {}, prompt_prediction: { enabled: false } } as never).promptPrediction).toEqual({ enabled: false });
    expect(toAppConfig({ providers: {}, prompt_prediction: { enabled: true } } as never).promptPrediction).toEqual({ enabled: true });
  });
});
