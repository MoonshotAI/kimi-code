import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSession } from '../../../src/renderer/core/api';

import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client/deps';
import './clientModulesLoaded';

const clientApiMock: Record<string, unknown> = {};

const CLOUD_CONFIG = {
  enable: true,
  rules: [
    {
      from: 'k3',
      to: 'k3-256k',
      session_type: 'old',
      hint: { en: 'Cache note.', zh: '缓存提示。' },
      warning: { en: 'Highspeed note.', zh: '高速提示。' },
    },
  ],
};

const NEW_SESSION_CLOUD_CONFIG = {
  enable: true,
  rules: [
    {
      from: 'k3',
      to: 'k3-256k',
      session_type: 'new',
      hint: { en: 'Highspeed note.', zh: '高速提示。' },
      warning: { en: 'Old-session warning.', zh: '旧会话警告。' },
    },
  ],
};

const EFFORT_CLOUD_CONFIG = {
  descriptions: {
    enable: true,
    items: {
      low: { en: 'Light reasoning.', zh: '轻量思考。' },
      high: { en: 'Deeper reasoning.', zh: '深入思考。' },
      max: { en: 'Maximum reasoning.', zh: '最大思考强度。' },
    },
  },
  confirm: {
    enable: true,
    rules: [
      {
        from: '*',
        to: '*',
        session_type: 'all',
        hint: { en: 'Effort hint.', zh: '思考强度提示。' },
        warning: { en: 'Effort warning.', zh: '思考强度警告。' },
      },
    ],
  },
};

const CONFIG_MODELS = {
  'kimi-code/k3': { provider: 'kimi-code', model: 'k3' },
  'kimi-code/k3-256k': { provider: 'kimi-code', model: 'k3-256k' },
};

const MODELS = [
  { id: 'kimi-code/k3', provider: 'kimi-code', model: 'kimi-code/k3', displayName: 'K3', maxContextSize: 1048576 },
  { id: 'kimi-code/k3-256k', provider: 'kimi-code', model: 'kimi-code/k3-256k', displayName: 'K3-256k', maxContextSize: 262144 },
];

function makeSession(patch: Record<string, unknown> = {}): AppSession {
  return {
    id: 'sess-1',
    workspaceId: 'ws-1',
    title: 'demo',
    model: 'kimi-code/k3',
    lastPrompt: 'hello',
    busy: false,
    mainTurnActive: false,
    archived: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    cwd: '/tmp',
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      totalCostUsd: 0,
      contextTokens: 0,
      contextLimit: 0,
      turnCount: 0,
    },
    messageCount: 0,
    ...patch,
  } as unknown as AppSession;
}

beforeEach(() => {
  initClientApi(createFakeKimiWebApi(clientApiMock as never));
  setKimiClientDeps({ t: (key) => key });
  for (const key of Object.keys(clientApiMock)) delete clientApiMock[key];
});

afterEach(() => {
  resetClientApi();
  resetKimiClientDeps();
});

type Gate = Awaited<ReturnType<typeof freshGate>>;

function stubEventConnection(): void {
  clientApiMock.connectEvents = vi.fn(() => ({
    subscribeConversation: vi.fn(),
    unsubscribeConversation: vi.fn(),
    health: () => ({ connected: true, open: true, stale: false }),
    reconnect: vi.fn(),
    close: vi.fn(),
  }));
}

async function freshGate(options: { config?: unknown; effortConfig?: unknown } = {}) {
  vi.stubGlobal('WebSocket', class {});
  vi.resetModules();
  const { initClientApi: initFreshClientApi } = await import('../../../src/renderer/client/client/api');
  initFreshClientApi(createFakeKimiWebApi(clientApiMock as never));
  stubEventConnection();
  const { startKimiClient } = await import('../../../src/renderer/client/client/startKimiClient');
  startKimiClient();
  const { modelsStore } = await import('../../../src/renderer/client/stores/models');
  const { sessionsStore } = await import('../../../src/renderer/client/stores/sessions');
  const { configStore } = await import('../../../src/renderer/client/stores/config');
  const { modelSwitchConfirmStore } = await import('../../../src/renderer/client/stores/modelSwitchConfirm');
  const { effortSwitchStore } = await import('../../../src/renderer/client/stores/effortSwitch');
  const msc = modelSwitchConfirmStore();
  const effort = effortSwitchStore();
  msc.resetForTest();
  effort.resetForTest();
  msc.config = ('config' in options ? options.config : CLOUD_CONFIG) as never;
  effort.config = ('effortConfig' in options ? options.effortConfig : undefined) as never;
  modelsStore().setModels(MODELS as never);
  configStore().config = { models: CONFIG_MODELS } as never;
  clientApiMock.updateSession = vi.fn(async () => ({}));
  clientApiMock.setConfig = vi.fn(async (patch: Record<string, unknown>) => ({
    models: CONFIG_MODELS,
    ...patch,
  }));
  return {
    hooks: await import('../../../src/renderer/client/composables'),
    stores: await import('../../../src/renderer/client/stores'),
    msc,
    effort,
    sessions: sessionsStore(),
    models: modelsStore(),
    configStore: configStore(),
    updateSession: clientApiMock.updateSession as ReturnType<typeof vi.fn>,
  };
}

function activateSession(gate: Gate, patch: Record<string, unknown> = {}): AppSession {
  const session = makeSession(patch);
  gate.sessions.setSessions([session]);
  gate.sessions.setActiveSessionId(session.id);
  return session;
}

describe('model switch confirm gate', () => {
  it('gates a rule-matched switch behind the dialog and keeps the model on cancel', async () => {
    const gate = await freshGate();
    activateSession(gate);

    const p = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');

    expect(gate.msc.pending).toMatchObject({
      fromModel: 'K3',
      toModel: 'K3-256k',
      sessionType: 'old',
      hint: 'Cache note.',
      warning: 'Highspeed note.',
    });
    expect(gate.updateSession).not.toHaveBeenCalled();

    gate.msc.settle('cancel');
    await expect(p).resolves.toBe(false);
    expect(gate.msc.pending).toBeNull();
    expect(gate.updateSession).not.toHaveBeenCalled();
  });

  it('applies the switch on continue', async () => {
    const gate = await freshGate();
    activateSession(gate);

    const p = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');
    gate.msc.settle('continue');
    await expect(p).resolves.toBe(true);

    expect(gate.updateSession).toHaveBeenCalledWith(
      'sess-1',
      expect.objectContaining({ model: 'kimi-code/k3-256k' }),
    );
  });

  it('blocks model switch on a read-only session without opening the confirm gate', async () => {
    const gate = await freshGate();
    activateSession(gate);
    gate.stores.sessionAccessStore().setReadOnly('sess-1', { reason: 'in-use' });

    await expect(gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k')).resolves.toBe(false);

    expect(gate.msc.pending).toBeNull();
    expect(gate.updateSession).not.toHaveBeenCalled();
    gate.stores.sessionAccessStore().clearReadOnly('sess-1');
  });

  it('gates a rule-matched switch even while the session is busy', async () => {
    const gate = await freshGate();
    activateSession(gate, { busy: true, mainTurnActive: true });

    const p = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');

    expect(gate.msc.pending).toMatchObject({ fromModel: 'K3', toModel: 'K3-256k' });
    expect(gate.updateSession).not.toHaveBeenCalled();

    gate.msc.settle('cancel');
    await p;
    expect(gate.updateSession).not.toHaveBeenCalled();
  });

  it('applies continue while the session is busy', async () => {
    const gate = await freshGate();
    activateSession(gate, { busy: true, mainTurnActive: true });

    const p = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');
    gate.msc.settle('continue');
    await p;

    expect(gate.updateSession).toHaveBeenCalledWith(
      'sess-1',
      expect.objectContaining({ model: 'kimi-code/k3-256k' }),
    );
  });

  it('switches directly for the reverse direction', async () => {
    const gate = await freshGate();
    activateSession(gate, { model: 'kimi-code/k3-256k' });

    await gate.hooks.useModelSwitching().selectModel('kimi-code/k3');

    expect(gate.msc.pending).toBeNull();
    expect(gate.updateSession).toHaveBeenCalledWith('sess-1', expect.objectContaining({ model: 'kimi-code/k3' }));
  });

  it('switches directly when the feature is disabled or the config is missing', async () => {
    const disabled = await freshGate({ config: { enable: false, rules: CLOUD_CONFIG.rules } });
    activateSession(disabled);
    await disabled.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');
    expect(disabled.msc.pending).toBeNull();
    expect(disabled.updateSession).toHaveBeenCalled();

    const missing = await freshGate({ config: undefined });
    activateSession(missing);
    await missing.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');
    expect(missing.msc.pending).toBeNull();
    expect(missing.updateSession).toHaveBeenCalled();
  });

  it('switches directly when the alias has no upstream id in config.models', async () => {
    const gate = await freshGate();
    activateSession(gate, { model: 'kimi-code/k2' });

    await gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');

    expect(gate.msc.pending).toBeNull();
  });

  it('gates a session without prompts as a new session', async () => {
    const gate = await freshGate({ config: NEW_SESSION_CLOUD_CONFIG });
    activateSession(gate, { lastPrompt: undefined });

    const p = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');

    expect(gate.msc.pending).toMatchObject({
      fromModel: 'K3',
      toModel: 'K3-256k',
      sessionType: 'new',
      hint: 'Highspeed note.',
      warning: 'Old-session warning.',
    });
    gate.msc.settle('continue');
    await p;
    expect(gate.updateSession).toHaveBeenCalledWith(
      'sess-1',
      expect.objectContaining({ model: 'kimi-code/k3-256k' }),
    );
  });

  it('gates a draft-model switch without an active session', async () => {
    const gate = await freshGate({ config: NEW_SESSION_CLOUD_CONFIG });
    gate.models.setDraftModel('kimi-code/k3');

    const p = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');

    expect(gate.msc.pending).toMatchObject({
      fromModel: 'K3',
      toModel: 'K3-256k',
      sessionType: 'new',
      hint: 'Highspeed note.',
      warning: 'Old-session warning.',
    });
    expect(gate.models.draftModel).toBe('kimi-code/k3');
    gate.msc.settle('continue');
    await p;
    expect(gate.models.draftModel).toBe('kimi-code/k3-256k');
    expect(gate.updateSession).not.toHaveBeenCalled();
  });

  it('loads missing cloud and model config before matching', async () => {
    const gate = await freshGate({ config: undefined });
    gate.configStore.config = null;
    clientApiMock.getConfig = vi.fn(async () => ({ models: CONFIG_MODELS }));
    clientApiMock.getClientConfig = vi.fn(async () => NEW_SESSION_CLOUD_CONFIG);
    gate.models.setDraftModel('kimi-code/k3');

    const p = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');

    await vi.waitFor(() => {
      expect(gate.msc.pending).toMatchObject({ sessionType: 'new', hint: 'Highspeed note.' });
    });
    expect(clientApiMock.getConfig).toHaveBeenCalled();
    expect(clientApiMock.getClientConfig).toHaveBeenCalled();
    gate.msc.settle('continue');
    await p;
    expect(gate.models.draftModel).toBe('kimi-code/k3-256k');
  });

  it('discards an older selection that was waiting for config', async () => {
    const gate = await freshGate({ config: undefined });
    activateSession(gate);
    let release!: () => void;
    clientApiMock.getClientConfig = vi.fn(
      () =>
        new Promise((resolve) => {
          release = () => resolve(null);
        }),
    );

    const first = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');
    const second = gate.hooks.useModelSwitching().selectModel('kimi-code/k3');
    release();
    await Promise.all([first, second]);

    expect(gate.updateSession).toHaveBeenCalledTimes(1);
    expect(gate.updateSession).toHaveBeenCalledWith('sess-1', expect.objectContaining({ model: 'kimi-code/k3' }));
  });

  it('discards a selection when the session changes while config is loading', async () => {
    const gate = await freshGate({ config: undefined });
    activateSession(gate);
    let release!: () => void;
    clientApiMock.getClientConfig = vi.fn(
      () =>
        new Promise((resolve) => {
          release = () => resolve(null);
        }),
    );

    const selection = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');
    activateSession(gate, { id: 'sess-2' });
    release();
    await selection;

    expect(gate.msc.pending).toBeNull();
    expect(gate.updateSession).not.toHaveBeenCalled();
  });

  it('treats a session with messages but no lastPrompt as old', async () => {
    const gate = await freshGate();
    activateSession(gate, { lastPrompt: undefined, messageCount: 3 });

    const p = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');

    await vi.waitFor(() => {
      expect(gate.msc.pending).toMatchObject({ sessionType: 'old', hint: 'Cache note.' });
    });
    gate.msc.settle('cancel');
    await p;
    expect(gate.updateSession).not.toHaveBeenCalled();
  });

  it('switches only after the compaction completes', async () => {
    const gate = await freshGate();
    activateSession(gate);
    clientApiMock.compactSession = vi.fn(async () => ({ acceptedAs: 'compact' as const, promptId: 'cmd_compact' }));

    const p = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');
    gate.msc.settle('compact');
    await vi.waitFor(() => expect(clientApiMock.compactSession).toHaveBeenCalled());
    expect(gate.updateSession).not.toHaveBeenCalled();

    gate.msc.noteCompactionSettled('sess-1', 'completed');
    await p;
    expect(gate.updateSession).toHaveBeenCalledWith(
      'sess-1',
      expect.objectContaining({ model: 'kimi-code/k3-256k' }),
    );
  });

  it('does not queue a pre-switch compaction behind queued prompts that would run on the old model', async () => {
    const gate = await freshGate();
    activateSession(gate);
    clientApiMock.compactSession = vi.fn(async () => ({ acceptedAs: 'queue' as const, promptId: 'cmd_compact' }));
    const { promptStore } = await import('../../../src/renderer/client/stores/prompt');
    const { warningsStore } = await import('../../../src/renderer/client/stores/warnings');
    promptStore().queueBySession = {
      'sess-1': [{ promptId: 'p_queued', content: [{ type: 'text', text: 'follow up' }], createdAt: '2026-11-06T00:00:00.000Z' }],
    };

    try {
      const p = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');
      gate.msc.settle('compact');
      await p;
      expect(clientApiMock.compactSession).not.toHaveBeenCalled();
      expect(gate.updateSession).not.toHaveBeenCalled();
      expect(warningsStore().warnings.length).toBeGreaterThan(0);
    } finally {
      promptStore().queueBySession = {};
    }
  });

  it('holds prompts submitted during compact-then-switch until the model update completes', async () => {
    const gate = await freshGate();
    activateSession(gate);
    const { promptStore } = await import('../../../src/renderer/client/stores/prompt');
    const order: string[] = [];
    clientApiMock.compactSession = vi.fn(async () => ({ acceptedAs: 'compact' as const, promptId: 'cmd_compact' }));
    clientApiMock.submitPrompt = vi.fn(async (_sid: string, req: { promptId: string }) => {
      order.push('submit');
      return { promptId: req.promptId, userMessageId: req.promptId, acceptedAs: 'turn' as const };
    });
    let releaseModelUpdate!: (value: Record<string, never>) => void;
    const updateSession = vi.fn(() => {
      order.push('update-model');
      return new Promise<Record<string, never>>((resolve) => {
        releaseModelUpdate = resolve;
      });
    });
    clientApiMock.updateSession = updateSession;

    try {
      const p = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');
      gate.msc.settle('compact');
      await vi.waitFor(() => expect(clientApiMock.compactSession).toHaveBeenCalled());

      await expect(gate.hooks.usePromptPipeline().sendPrompt(gate.hooks.usePromptPipeline().createPromptEnvelope({ text: 'follow up' }))).resolves.toBe('queued');
      await expect(gate.hooks.usePromptPipeline().steerPrompt(gate.hooks.usePromptPipeline().createPromptEnvelope({ text: 'steer while compacting' }))).resolves.toBe('queued');
      expect(clientApiMock.submitPrompt).not.toHaveBeenCalled();
      expect((promptStore().queuedBySession['sess-1'] ?? []).map((entry) => entry.text)).toEqual([
        'follow up',
        'steer while compacting',
      ]);

      promptStore().noteCompactionSettled('sess-1');
      gate.msc.noteCompactionSettled('sess-1', 'completed');
      await vi.waitFor(() => expect(updateSession).toHaveBeenCalled());
      expect(clientApiMock.submitPrompt).not.toHaveBeenCalled();

      releaseModelUpdate({});
      await expect(p).resolves.toBe(true);
      await vi.waitFor(() => expect(clientApiMock.submitPrompt).toHaveBeenCalledTimes(1));
      expect(order).toEqual(['update-model', 'submit']);
      expect(gate.msc.holdsPromptQueue('sess-1')).toBe(false);
    } finally {
      promptStore().queuedBySession = {};
    }
  });

  it('releases the prompt queue hold when compact-then-switch is cancelled', async () => {
    const gate = await freshGate();
    activateSession(gate);
    const { promptStore } = await import('../../../src/renderer/client/stores/prompt');
    clientApiMock.compactSession = vi.fn(async () => ({ acceptedAs: 'compact' as const, promptId: 'cmd_compact' }));
    clientApiMock.submitPrompt = vi.fn(async (_sid: string, req: { promptId: string }) => ({
      promptId: req.promptId,
      userMessageId: req.promptId,
      acceptedAs: 'turn' as const,
    }));

    try {
      const p = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');
      gate.msc.settle('compact');
      await vi.waitFor(() => expect(clientApiMock.compactSession).toHaveBeenCalled());

      await expect(gate.hooks.usePromptPipeline().sendPrompt(gate.hooks.usePromptPipeline().createPromptEnvelope({ text: 'follow up' }))).resolves.toBe('queued');
      expect(clientApiMock.submitPrompt).not.toHaveBeenCalled();

      promptStore().noteCompactionSettled('sess-1');
      gate.msc.noteCompactionSettled('sess-1', 'cancelled');
      await expect(p).resolves.toBe(false);
      expect(gate.updateSession).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(clientApiMock.submitPrompt).toHaveBeenCalledTimes(1));
      expect(gate.msc.holdsPromptQueue('sess-1')).toBe(false);
    } finally {
      promptStore().queuedBySession = {};
    }
  });

  it('keeps the model unchanged when the compaction is cancelled', async () => {
    const gate = await freshGate();
    activateSession(gate);
    clientApiMock.compactSession = vi.fn(async () => ({ acceptedAs: 'compact' as const, promptId: 'cmd_compact' }));

    const p = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');
    gate.msc.settle('compact');
    await vi.waitFor(() => expect(clientApiMock.compactSession).toHaveBeenCalled());

    gate.msc.noteCompactionSettled('sess-1', 'cancelled');
    await p;
    expect(gate.updateSession).not.toHaveBeenCalled();
  });

  it('tolerates choosing compact twice without a spurious failure', async () => {
    const gate = await freshGate();
    activateSession(gate);
    const { promptStore } = await import('../../../src/renderer/client/stores/prompt');
    const { warningsStore } = await import('../../../src/renderer/client/stores/warnings');
    let calls = 0;
    clientApiMock.compactSession = vi.fn(async () => {
      calls += 1;
      if (calls > 1) throw new Error('already compacting');
      return { acceptedAs: 'compact' as const, promptId: 'cmd_compact' };
    });

    const first = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');
    gate.msc.settle('compact');
    await vi.waitFor(() => expect(clientApiMock.compactSession).toHaveBeenCalledTimes(1));

    const second = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');
    gate.msc.settle('compact');
    await Promise.resolve();
    expect(clientApiMock.compactSession).toHaveBeenCalledTimes(1);

    promptStore().settleCompactStart('sess-1');
    const third = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');
    gate.msc.settle('compact');
    await vi.waitFor(() => expect(clientApiMock.compactSession).toHaveBeenCalledTimes(2));

    gate.msc.noteCompactionSettled('sess-1', 'completed');
    await first;
    await second;
    await third;
    const modelSwitchFailures = warningsStore().warnings.filter(
      (w) => typeof w === 'object' && w.details?.some((d) => d.value === 'modelSwitch'),
    );
    expect(modelSwitchFailures).toHaveLength(0);
    expect(gate.updateSession).toHaveBeenCalledWith(
      'sess-1',
      expect.objectContaining({ model: 'kimi-code/k3-256k' }),
    );
  });

  it('aborts the switch immediately when the compact request is rejected', async () => {
    const gate = await freshGate();
    activateSession(gate);
    clientApiMock.compactSession = vi.fn(async () => {
      throw new Error('429 too many requests');
    });

    const p = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');
    gate.msc.settle('compact');
    await p;

    expect(gate.updateSession).not.toHaveBeenCalled();
    expect(gate.msc.hasCompactionWait('sess-1')).toBe(false);

    gate.msc.noteCompactionSettled('sess-1', 'completed');
    await Promise.resolve();
    expect(gate.updateSession).not.toHaveBeenCalled();
  });

  it('does not apply the switch when a newer selection superseded it during compaction', async () => {
    const gate = await freshGate();
    activateSession(gate);
    clientApiMock.compactSession = vi.fn(async () => ({ acceptedAs: 'compact' as const, promptId: 'cmd_compact' }));

    const first = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');
    gate.msc.settle('compact');
    await vi.waitFor(() => expect(clientApiMock.compactSession).toHaveBeenCalled());

    await gate.hooks.useModelSwitching().selectModel('kimi-code/k3');

    gate.msc.noteCompactionSettled('sess-1', 'completed');
    await first;

    expect(gate.updateSession).not.toHaveBeenCalledWith(
      'sess-1',
      expect.objectContaining({ model: 'kimi-code/k3-256k' }),
    );
  });

  it('stays silent when a superseded compaction wait settles without completing', async () => {
    const gate = await freshGate();
    activateSession(gate);
    clientApiMock.compactSession = vi.fn(async () => ({ acceptedAs: 'compact' as const, promptId: 'cmd_compact' }));
    const { warningsStore } = await import('../../../src/renderer/client/stores/warnings');

    const first = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');
    gate.msc.settle('compact');
    await vi.waitFor(() => expect(clientApiMock.compactSession).toHaveBeenCalled());

    await gate.hooks.useModelSwitching().selectModel('kimi-code/k3');

    gate.msc.noteCompactionSettled('sess-1', 'cancelled');
    await first;

    expect(
      warningsStore().warnings.filter((w) => JSON.stringify(w).includes('modelSwitch')),
    ).toHaveLength(0);
  });

  it('does not act when the active session changed while the dialog was open', async () => {
    const gate = await freshGate();
    activateSession(gate);
    clientApiMock.compactSession = vi.fn(async () => ({ acceptedAs: 'compact' as const, promptId: 'cmd_compact' }));

    const p = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');
    activateSession(gate, { id: 'sess-2' });
    gate.msc.settle('compact');
    await p;

    expect(clientApiMock.compactSession).not.toHaveBeenCalled();
    expect(gate.updateSession).not.toHaveBeenCalled();
  });

  it('applies the switch to the original session when the active session changes during compaction', async () => {
    const gate = await freshGate();
    const first = activateSession(gate);
    gate.sessions.setSessions([first, makeSession({ id: 'sess-2' })]);
    clientApiMock.compactSession = vi.fn(async () => ({ acceptedAs: 'compact' as const, promptId: 'cmd_compact' }));
    const { warningsStore } = await import('../../../src/renderer/client/stores/warnings');
    warningsStore().resetWarnings();

    const p = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');
    gate.msc.settle('compact');
    await vi.waitFor(() => expect(clientApiMock.compactSession).toHaveBeenCalled());

    gate.sessions.setActiveSessionId('sess-2');
    gate.msc.noteCompactionSettled('sess-1', 'completed');
    await p;

    expect(gate.updateSession).toHaveBeenCalledWith(
      'sess-1',
      expect.objectContaining({ model: 'kimi-code/k3-256k' }),
    );
    expect(gate.sessions.sessions.find((s) => s.id === 'sess-1')?.model).toBe('kimi-code/k3-256k');
    expect(gate.sessions.sessions.find((s) => s.id === 'sess-2')?.model).toBe('kimi-code/k3');
    expect(gate.updateSession).not.toHaveBeenCalledWith('sess-2', expect.anything());
    expect(clientApiMock.setConfig).not.toHaveBeenCalled();
    expect(
      warningsStore().warnings.filter((w) => JSON.stringify(w).includes('modelSwitch')),
    ).toHaveLength(0);
  });

  it('does not supersede a pending compaction switch when another session selects a model', async () => {
    const gate = await freshGate();
    const first = activateSession(gate);
    gate.sessions.setSessions([first, makeSession({ id: 'sess-2' })]);
    clientApiMock.compactSession = vi.fn(async () => ({ acceptedAs: 'compact' as const, promptId: 'cmd_compact' }));

    const p = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');
    gate.msc.settle('compact');
    await vi.waitFor(() => expect(clientApiMock.compactSession).toHaveBeenCalled());

    gate.sessions.setActiveSessionId('sess-2');
    const other = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');
    gate.msc.settle('continue');
    await other;

    gate.msc.noteCompactionSettled('sess-1', 'completed');
    await p;

    expect(gate.updateSession).toHaveBeenCalledWith(
      'sess-1',
      expect.objectContaining({ model: 'kimi-code/k3-256k' }),
    );
    expect(gate.updateSession).toHaveBeenCalledWith(
      'sess-2',
      expect.objectContaining({ model: 'kimi-code/k3-256k' }),
    );
  });

  it('does not apply the switch when a direct session model selection superseded it during compaction', async () => {
    const gate = await freshGate();
    const first = activateSession(gate);
    gate.sessions.setSessions([first, makeSession({ id: 'sess-2' })]);
    clientApiMock.compactSession = vi.fn(async () => ({ acceptedAs: 'compact' as const, promptId: 'cmd_compact' }));

    const p = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');
    gate.msc.settle('compact');
    await vi.waitFor(() => expect(clientApiMock.compactSession).toHaveBeenCalled());

    gate.sessions.setActiveSessionId('sess-2');
    await gate.hooks.useModelSwitching().setSessionModel('sess-1', 'kimi-code/k3');
    gate.msc.noteCompactionSettled('sess-1', 'completed');
    await p;

    expect(gate.updateSession).toHaveBeenCalledWith(
      'sess-1',
      expect.objectContaining({ model: 'kimi-code/k3' }),
    );
    expect(gate.updateSession).not.toHaveBeenCalledWith(
      'sess-1',
      expect.objectContaining({ model: 'kimi-code/k3-256k' }),
    );
  });

  it('keeps concurrent compact-and-switch waits independent across sessions', async () => {
    const gate = await freshGate();
    const first = activateSession(gate);
    gate.sessions.setSessions([first, makeSession({ id: 'sess-2' })]);
    clientApiMock.compactSession = vi.fn(async () => ({ acceptedAs: 'compact' as const, promptId: 'cmd_compact' }));
    const { warningsStore } = await import('../../../src/renderer/client/stores/warnings');
    warningsStore().resetWarnings();

    const p1 = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');
    gate.msc.settle('compact');
    await vi.waitFor(() => expect(clientApiMock.compactSession).toHaveBeenCalledTimes(1));

    gate.sessions.setActiveSessionId('sess-2');
    const p2 = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');
    gate.msc.settle('compact');
    await vi.waitFor(() => expect(clientApiMock.compactSession).toHaveBeenCalledTimes(2));

    gate.msc.noteCompactionSettled('sess-1', 'completed');
    gate.msc.noteCompactionSettled('sess-2', 'completed');
    await Promise.all([p1, p2]);

    expect(gate.updateSession).toHaveBeenCalledWith(
      'sess-1',
      expect.objectContaining({ model: 'kimi-code/k3-256k' }),
    );
    expect(gate.updateSession).toHaveBeenCalledWith(
      'sess-2',
      expect.objectContaining({ model: 'kimi-code/k3-256k' }),
    );
    expect(
      warningsStore().warnings.filter((w) => JSON.stringify(w).includes('modelSwitch')),
    ).toHaveLength(0);
  });

  it('does not overwrite a newer model synced from the server while compacting in the background', async () => {
    const gate = await freshGate();
    const first = activateSession(gate);
    gate.sessions.setSessions([first, makeSession({ id: 'sess-2' })]);
    clientApiMock.compactSession = vi.fn(async () => ({ acceptedAs: 'compact' as const, promptId: 'cmd_compact' }));

    const p = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');
    gate.msc.settle('compact');
    await vi.waitFor(() => expect(clientApiMock.compactSession).toHaveBeenCalled());

    gate.sessions.setActiveSessionId('sess-2');
    gate.sessions.updateSession('sess-1', (s) => ({ ...s, model: 'kimi-code/k3-other' }));
    gate.msc.noteCompactionSettled('sess-1', 'completed');
    await p;

    expect(gate.updateSession).not.toHaveBeenCalled();
    expect(gate.sessions.sessions.find((s) => s.id === 'sess-1')?.model).toBe('kimi-code/k3-other');
  });

  it('does not overwrite a newer model synced from the server while compacting in the foreground', async () => {
    const gate = await freshGate();
    activateSession(gate);
    clientApiMock.compactSession = vi.fn(async () => ({ acceptedAs: 'compact' as const, promptId: 'cmd_compact' }));

    const p = gate.hooks.useModelSwitching().selectModel('kimi-code/k3-256k');
    gate.msc.settle('compact');
    await vi.waitFor(() => expect(clientApiMock.compactSession).toHaveBeenCalled());

    gate.sessions.updateSession('sess-1', (s) => ({ ...s, model: 'kimi-code/k3-other' }));
    gate.msc.noteCompactionSettled('sess-1', 'completed');
    await p;

    expect(gate.updateSession).not.toHaveBeenCalled();
    expect(gate.sessions.sessions.find((s) => s.id === 'sess-1')?.model).toBe('kimi-code/k3-other');
  });

});


describe('effort switch confirm gate', () => {
  function useEffortModels(gate: Gate, provider: string): void {
    gate.models.setModels(
      MODELS.map((model) => ({
        ...model,
        provider,
        capabilities: ['thinking'],
        supportEfforts: ['low', 'high', 'max'],
        defaultEffort: 'high',
      })) as never,
    );
  }

  function useManagedModels(gate: Gate): void {
    useEffortModels(gate, 'managed:kimi-code');
  }

  async function setCurrentHigh(gate: Gate): Promise<void> {
    useEffortModels(gate, 'kimi-code');
    await gate.hooks.useModelSwitching().setThinking('high');
    useManagedModels(gate);
  }

  it('keeps effort unchanged on cancel and applies it on continue for an OAuth model', async () => {
    const cancelled = await freshGate({ effortConfig: EFFORT_CLOUD_CONFIG });
    activateSession(cancelled);
    await setCurrentHigh(cancelled);

    const cancelPending = cancelled.hooks.useModelSwitching().setThinking('max');
    expect(cancelled.effort.pending).toMatchObject({
      fromEffort: 'high',
      toEffort: 'max',
      sessionType: 'old',
      hint: 'Effort hint.',
      warning: 'Effort warning.',
    });
    expect(cancelled.stores.modeStore().thinking).toBe('high');
    cancelled.effort.settle('cancel');
    await expect(cancelPending).resolves.toBe(false);
    expect(cancelled.stores.modeStore().thinking).toBe('high');

    const continued = await freshGate({ effortConfig: EFFORT_CLOUD_CONFIG });
    activateSession(continued);
    await setCurrentHigh(continued);
    const continuePending = continued.hooks.useModelSwitching().setThinking('max');
    continued.effort.settle('continue');
    await expect(continuePending).resolves.toBe(true);
    expect(continued.stores.modeStore().thinking).toBe('max');
  });

  it('blocks effort switch on a read-only session without opening the confirm gate', async () => {
    const gate = await freshGate({ effortConfig: EFFORT_CLOUD_CONFIG });
    activateSession(gate);
    await setCurrentHigh(gate);
    gate.updateSession.mockClear();
    gate.stores.sessionAccessStore().setReadOnly('sess-1', { reason: 'in-use' });

    await expect(gate.hooks.useModelSwitching().setThinking('max')).resolves.toBe(false);

    expect(gate.effort.pending).toBeNull();
    expect(gate.stores.modeStore().thinking).toBe('high');
    expect(gate.updateSession).not.toHaveBeenCalled();
    gate.stores.sessionAccessStore().clearReadOnly('sess-1');
  });

  it('switches effort directly for a non-OAuth model', async () => {
    const gate = await freshGate({ effortConfig: EFFORT_CLOUD_CONFIG });
    activateSession(gate);
    useEffortModels(gate, 'kimi-code');
    await gate.hooks.useModelSwitching().setThinking('high');

    await expect(gate.hooks.useModelSwitching().setThinking('max')).resolves.toBe(true);

    expect(gate.effort.pending).toBeNull();
    expect(gate.stores.modeStore().thinking).toBe('max');
  });

  it('shows hint and warning for a new-session effort confirmation', async () => {
    const gate = await freshGate({ effortConfig: EFFORT_CLOUD_CONFIG });
    activateSession(gate, { lastPrompt: undefined });
    await setCurrentHigh(gate);

    const pending = gate.hooks.useModelSwitching().setThinking('max');

    expect(gate.effort.pending).toMatchObject({
      sessionType: 'new',
      hint: 'Effort hint.',
      warning: 'Effort warning.',
    });
    gate.effort.settle('cancel');
    await pending;
    expect(gate.stores.modeStore().thinking).toBe('high');
  });

  it('uses the default OAuth model when the active session has no model yet', async () => {
    const gate = await freshGate({ effortConfig: EFFORT_CLOUD_CONFIG });
    activateSession(gate, { model: '' });
    await setCurrentHigh(gate);
    gate.models.setDefaultModel('kimi-code/k3');

    const pending = gate.hooks.useModelSwitching().setThinking('max');

    expect(gate.effort.pending).toMatchObject({ fromEffort: 'high', toEffort: 'max', sessionType: 'old' });
    gate.effort.settle('cancel');
    await pending;
  });

  it('matches effort confirmation rules by upstream model_id', async () => {
    const matchedConfig = {
      ...EFFORT_CLOUD_CONFIG,
      confirm: {
        enable: true,
        rules: [
          {
            from: '*',
            to: '*',
            session_type: 'all',
            model_id: 'k3',
            hint: { en: 'K3 only.', zh: '仅 K3。' },
          },
        ],
      },
    };
    const matched = await freshGate({ effortConfig: matchedConfig });
    activateSession(matched);
    await setCurrentHigh(matched);

    const pending = matched.hooks.useModelSwitching().setThinking('max');
    expect(matched.effort.pending).toMatchObject({ hint: 'K3 only.' });
    matched.effort.settle('continue');
    await expect(pending).resolves.toBe(true);

    const unmatchedConfig = {
      ...matchedConfig,
      confirm: {
        enable: true,
        rules: [
          {
            from: '*',
            to: '*',
            session_type: 'all',
            model_id: 'k3-256k',
            hint: { en: 'K3-256k only.', zh: '仅 K3-256k。' },
          },
        ],
      },
    };
    const unmatched = await freshGate({ effortConfig: unmatchedConfig });
    activateSession(unmatched);
    await setCurrentHigh(unmatched);

    await expect(unmatched.hooks.useModelSwitching().setThinking('max')).resolves.toBe(true);
    expect(unmatched.effort.pending).toBeNull();
    expect(unmatched.stores.modeStore().thinking).toBe('max');
  });

  it('matches effort confirmation rules by upstream model_id on an SSH host', async () => {
    const gate = await freshGate({
      effortConfig: {
        ...EFFORT_CLOUD_CONFIG,
        confirm: {
          enable: true,
          rules: [
            {
              from: '*',
              to: '*',
              session_type: 'all',
              model_id: 'remote-k3',
              hint: { en: 'Remote K3 only.' },
            },
          ],
        },
      },
    });
    activateSession(gate, { model: 'remote/k3' });
    useEffortModels(gate, 'kimi-code');
    await gate.hooks.useModelSwitching().setThinking('high');

    const remoteModels = [
      { id: 'remote/k3', provider: 'managed:kimi-code', model: 'remote/k3', displayName: 'Remote K3', capabilities: ['thinking'], supportEfforts: ['low', 'high', 'max'], defaultEffort: 'high', maxContextSize: 1048576 },
    ];
    clientApiMock.deviceApi = vi.fn(() => ({
      ...clientApiMock,
      listModels: async () => remoteModels,
      getConfig: async () => ({ models: { 'remote/k3': { provider: 'managed:kimi-code', model: 'remote-k3' } } }),
      listProviders: async () => [],
    }));
    await gate.models.loadHostCatalog('host-1');
    gate.models.setActiveHost('host-1');

    const pending = gate.hooks.useModelSwitching().setThinking('max');
    expect(gate.effort.pending).toMatchObject({ hint: 'Remote K3 only.' });
    gate.effort.settle('continue');
    await expect(pending).resolves.toBe(true);
    expect(gate.stores.modeStore().thinking).toBe('max');
  });

  it('discards an effort selection when the session changes while config is loading', async () => {
    const gate = await freshGate({ effortConfig: undefined });
    activateSession(gate);
    await setCurrentHigh(gate);
    let release!: () => void;
    clientApiMock.getClientConfig = vi.fn(
      () =>
        new Promise((resolve) => {
          release = () => resolve(EFFORT_CLOUD_CONFIG);
        }),
    );

    const pending = gate.hooks.useModelSwitching().setThinking('max');
    activateSession(gate, { id: 'sess-2' });
    release();
    await expect(pending).resolves.toBe(false);

    expect(gate.effort.pending).toBeNull();
    expect(gate.stores.modeStore().thinking).toBe('high');
  });
});
