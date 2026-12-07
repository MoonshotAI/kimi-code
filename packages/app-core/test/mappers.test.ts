
import { describe, expect, it } from 'vitest';

import {
  toAppAgentState,
  toAppEvent,
  toAppGoal,
  toAppInteractionEvent,
  toAppFsEntry,
  toAppWorkspace,
  toWireMessageContent,
} from '../src/api/daemon/mappers';
import type { WireInteraction } from '../src/api/daemon/wire';

function envelope(type: string, payload: Record<string, unknown>, sessionId = '__global__'): never {
  return {
    type,
    session_id: sessionId,
    timestamp: '2026-01-01T00:00:00.000Z',
    payload,
  } as never;
}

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
        updated_at: '2026-01-01T00:00:00.000Z',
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

  it('maps the new session work event envelope', () => {
    expect(toAppEvent({
      type: 'event.session.work_changed',
      event_created_at: '2026-01-01T00:00:00.000Z',
      session_id: 'sess_1',
      payload: {
        busy: true,
        main_turn_active: true,
        pending_interaction: 'none',
        last_turn_reason: 'completed',
      },
    } as never)).toEqual({
      type: 'sessionWorkChanged',
      sessionId: 'sess_1',
      busy: true,
      mainTurnActive: true,
      pendingInteraction: 'none',
      lastTurnReason: 'completed',
    });
  });

  it('maps the external owner carried by a work change and its release', () => {
    const wire = {
      type: 'event.session.work_changed',
      event_created_at: '2026-01-01T00:00:00.000Z',
      session_id: 'sess_1',
      payload: {
        busy: false,
        external_owner: {
          client_identity: 'kimi_code_cli',
          client_display_name: 'Kimi Code CLI',
          pid: 42,
        },
      },
    };
    expect(toAppEvent(wire as never)).toMatchObject({
      type: 'sessionWorkChanged',
      externalOwner: {
        clientIdentity: 'kimi_code_cli',
        clientDisplayName: 'Kimi Code CLI',
        pid: 42,
      },
    });
    expect(
      toAppEvent({ ...wire, payload: { busy: false, external_owner: null } } as never),
    ).toMatchObject({ type: 'sessionWorkChanged', externalOwner: null });
  });

  it('maps the full session on updates', () => {
    expect(toAppEvent(frame('updated'))).toMatchObject({
      type: 'sessionWorkChanged',
      sessionId: 'sess_1',
      busy: true,
      mainTurnActive: false,
      session: { title: 'Renamed', lastPrompt: 'hello', cwd: '/work/app' },
    });
  });

  it('keeps the session host and maps host status events', () => {
    expect(toAppEvent({ ...frame('updated'), session: { ...frame('updated').session, host_id: 'dev' } }))
      .toMatchObject({ session: { hostId: 'dev' } });
    expect(toAppEvent(envelope('event.host.changed', {
      hosts: [{ id: 'dev', host: 'dev@example.test', status: 'ready' }],
    }))).toEqual({
      type: 'hostsChanged',
      hosts: [{ id: 'dev', host: 'dev@example.test', status: 'ready' }],
    });
  });
});

describe('toAppEvent envelope frames', () => {
  const base = {
    event_created_at: '2026-01-01T00:00:00.000Z',
    agentId: 'main',
  };

  it('maps a host snapshot carried in the payload', () => {
    expect(toAppEvent(envelope('event.host.changed', {
      ...base,
      hosts: [
        { id: 'dev', host: 'dev@example.test', status: 'ready', remote_version: '2.8.0' },
        { id: 'off', host: 'off@example.test', status: 'disconnected', connect_error: 'reset' },
      ],
    }))).toEqual({
      type: 'hostsChanged',
      hosts: [
        {
          id: 'dev',
          host: 'dev@example.test',
          identityFile: undefined,
          remoteBin: undefined,
          name: undefined,
          enabled: undefined,
          status: 'ready',
          remoteVersion: '2.8.0',
          connectError: undefined,
          connectFailure: undefined,
        },
        {
          id: 'off',
          host: 'off@example.test',
          identityFile: undefined,
          remoteBin: undefined,
          name: undefined,
          enabled: undefined,
          status: 'disconnected',
          remoteVersion: undefined,
          connectError: 'reset',
          connectFailure: undefined,
        },
      ],
    });
  });

  it('never turns a malformed host frame into an empty snapshot', () => {
    expect(toAppEvent(envelope('event.host.changed', { ...base }))).toMatchObject({ type: 'unknown' });
  });

  it('maps a ui preferences change carried in the payload', () => {
    expect(toAppEvent(envelope('ui_preferences', {
      ...base,
      revision: 3,
      changed: { 'sidebar.pinned_sessions': ['s1'] },
      client_id: 'web-a',
    }))).toEqual({
      type: 'uiPreferencesChanged',
      revision: 3,
      changed: { 'sidebar.pinned_sessions': ['s1'] },
    });
  });

  it('never turns a malformed ui preferences frame into a change', () => {
    expect(toAppEvent(envelope('ui_preferences', { ...base }))).toMatchObject({ type: 'unknown' });
  });

  it('maps a capability install progress carried in the payload', () => {
    expect(toAppEvent(envelope('event.capability.changed', {
      ...base,
      capability_id: 'notify',
      install: { running: true, step: 'download', percent: 40, confirmationRequired: 'stop-processes' },
    }))).toEqual({
      type: 'capabilityChanged',
      capabilityId: 'notify',
      install: {
        running: true,
        step: 'download',
        percent: 40,
        error: undefined,
        note: undefined,
        confirmationRequired: 'stop-processes',
      },
    });
  });

  it('maps session lifecycle events that name their session inside the payload', () => {
    expect(toAppEvent(envelope('event.session.archived', { ...base, sessionId: 'sess_9', workspace_id: 'wd_9' })))
      .toEqual({ type: 'sessionArchived', sessionId: 'sess_9', workspaceId: 'wd_9' });
    expect(toAppEvent(envelope('event.session.restored', { ...base, sessionId: 'sess_9' })))
      .toEqual({ type: 'sessionRestored', sessionId: 'sess_9' });
    expect(toAppEvent(envelope('event.session.deleted', { ...base, sessionId: 'sess_9', workspace_id: 'wd_9' })))
      .toEqual({ type: 'sessionDeleted', sessionId: 'sess_9' });
  });

  it('maps a created session and keeps it idle when the wire carries no activity', () => {
    const event = toAppEvent(envelope('event.session.created', {
      ...base,
      sessionId: 'sess_9',
      session: {
        id: 'sess_9',
        workspace_id: 'wd_9',
        cwd: '/work/app',
        title: 'New',
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
        busy: false,
        archived: false,
      },
    }));
    expect(event).toMatchObject({ type: 'sessionCreated', session: { id: 'sess_9', busy: false, workspaceId: 'wd_9' } });
  });

  it('maps workspace lifecycle events carried in the payload', () => {
    const workspace = {
      id: 'wm_1',
      root: '/srv/app',
      name: 'app',
      kind: 'managed',
      additional_dirs: [],
      session_count: 2,
    };
    expect(toAppEvent(envelope('event.workspace.created', { ...base, workspace })))
      .toMatchObject({ type: 'workspaceCreated', workspace: { id: 'wm_1', sessionCount: 2 } });
    expect(toAppEvent(envelope('event.workspace.updated', { ...base, workspace })))
      .toMatchObject({ type: 'workspaceUpdated', workspace: { id: 'wm_1' } });
    expect(toAppEvent(envelope('event.workspace.deleted', { ...base, workspace_id: 'wm_1', root: '/srv/app' })))
      .toEqual({ type: 'workspaceDeleted', workspaceId: 'wm_1', root: '/srv/app' });
  });

  it('maps config and model catalog events carried in the payload', () => {
    expect(toAppEvent(envelope('event.config.changed', {
      ...base,
      changedFields: ['providers'],
      changed_fields: ['providers'],
      config: { providers: {}, default_provider: 'kimi', default_model: 'k2' },
    }))).toMatchObject({
      type: 'configChanged',
      changedFields: ['providers'],
      config: { defaultProvider: 'kimi', defaultModel: 'k2' },
    });

    expect(toAppEvent(envelope('event.model_catalog.changed', {
      ...base,
      changed: [{ provider_id: 'p1', provider_name: 'P1', added: 2, removed: 1 }],
      unchanged: ['p2'],
      failed: [{ provider: 'p3', reason: 'boom' }],
    }))).toEqual({
      type: 'modelCatalogChanged',
      changed: [{ providerId: 'p1', providerName: 'P1', added: 2, removed: 1 }],
      unchanged: ['p2'],
      failed: [{ provider: 'p3', reason: 'boom' }],
    });
  });

  it('maps plugin changes and session meta updates', () => {
    expect(toAppEvent(envelope('event.plugin.changed', { ...base }))).toEqual({ type: 'pluginsChanged' });
    expect(toAppEvent(envelope('session.meta.updated', {
      ...base,
      sessionId: 'sess_9',
      title: 'Generated',
      patch: { title: 'Generated', lastPrompt: 'hello' },
    }, 'sess_9'))).toEqual({
      type: 'sessionMetaUpdated',
      sessionId: 'sess_9',
      title: 'Generated',
      lastPrompt: 'hello',
    });
  });

  it('leaves an unrecognized event frame unknown', () => {
    expect(toAppEvent(envelope('event.config.warning', { ...base, warnings: [{ message: 'x' }] })))
      .toMatchObject({ type: 'unknown' });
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
        plan_mode_available: false,
        swarm_mode_available: true,
        tower_mode_available: false,
        goal_mode_available: false,
      }),
    ).toEqual({
      status: 'running',
      model: 'k2',
      thinking: undefined,
      permissionMode: 'auto',
      planMode: true,
      swarmMode: false,
      towerMode: false,
      planModeAvailable: false,
      swarmModeAvailable: true,
      towerModeAvailable: false,
      goalModeAvailable: false,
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
        plan_mode_available: true,
        swarm_mode_available: true,
        tower_mode_available: true,
        goal_mode_available: true,
      }),
    ).toMatchObject({ status: 'running', compacting: true });
  });

  it('treats a goal frame without a goal as no goal', () => {
    expect(toAppGoal(undefined)).toBeNull();
  });
});
