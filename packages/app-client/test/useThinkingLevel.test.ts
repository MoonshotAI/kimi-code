import { beforeEach, describe, expect, it } from 'vitest';
import { nextTick } from 'vue';
import type { AppModel, AppSession, ThinkingLevel } from '@moonshot-ai/app-core/api';
import { normalizeSessionId, useThinkingLevel } from '../src/composables/useThinkingLevel';
import { agentStatesStore } from '../src/stores/agentStates';
import { configStore } from '../src/stores/config';
import { modelsStore } from '../src/stores/models';
import { sessionRuntimeStore } from '../src/stores/sessionRuntime';
import { sessionsStore } from '../src/stores/sessions';

const effortModel: AppModel = {
  id: 'provider/effort-model',
  provider: 'provider',
  model: 'effort-model',
  maxContextSize: 128_000,
  capabilities: ['thinking'],
  supportEfforts: ['low', 'high', 'max'],
  defaultEffort: 'high',
};
const toggleModel: AppModel = {
  id: 'provider/toggle-model',
  provider: 'provider',
  model: 'toggle-model',
  maxContextSize: 128_000,
  capabilities: ['thinking'],
};
const maxOnlyModel: AppModel = {
  id: 'provider/max-only-model',
  provider: 'provider',
  model: 'max-only-model',
  maxContextSize: 128_000,
  capabilities: ['always_thinking'],
  supportEfforts: ['max'],
  defaultEffort: 'max',
};
const lowHighModel: AppModel = {
  id: 'provider/low-high-model',
  provider: 'provider',
  model: 'low-high-model',
  maxContextSize: 128_000,
  capabilities: ['thinking'],
  supportEfforts: ['low', 'high'],
};

function session(id: string, model: string): AppSession {
  return { id, model, cwd: '/project', usage: { turnCount: 0 }, messageCount: 0 } as unknown as AppSession;
}

function report(sessionId: string, thinking: ThinkingLevel | undefined): void {
  agentStatesStore().setState(sessionId, 'main', {
    status: 'idle',
    compacting: false,
    planMode: false,
    swarmMode: false,
    towerMode: false,
    ...(thinking === undefined ? {} : { thinking }),
  });
}

function setConfigThinking(thinking: { enabled?: boolean; effort?: string } | undefined): void {
  configStore().config = thinking === undefined ? null : ({ providers: {}, thinking } as never);
}

beforeEach(() => {
  const models = modelsStore();
  models.setActiveHost(undefined);
  models.setModels([effortModel, toggleModel, maxOnlyModel, lowHighModel]);
  models.setDefaultModel(effortModel.id);
  models.setDraftModel(null);
  models.setDraftThinking(undefined);
  sessionsStore().setSessions([]);
  sessionsStore().setActiveSessionId(undefined);
  agentStatesStore().resetAgentStates();
  sessionRuntimeStore().pendingThinkingBySession = {};
  sessionRuntimeStore().unavailableModelBySession = {};
  setConfigThinking(undefined);
});

describe('normalizeSessionId', () => {
  it('treats empty and missing ids as the new-chat draft', () => {
    expect(normalizeSessionId('')).toBeNull();
    expect(normalizeSessionId(undefined)).toBeNull();
    expect(normalizeSessionId(null)).toBeNull();
    expect(normalizeSessionId('s1')).toBe('s1');
  });
});

describe('useThinkingLevel', () => {
  describe('getDefaultThinkingLevel', () => {
    it('uses the configured level for the default model when the model supports it', () => {
      setConfigThinking({ enabled: true, effort: 'max' });

      expect(useThinkingLevel().getDefaultThinkingLevel(effortModel.id)).toBe('max');
    });

    it('ignores the configured level for models other than the default model', () => {
      setConfigThinking({ enabled: true, effort: 'low' });

      expect(useThinkingLevel().getDefaultThinkingLevel(lowHighModel.id)).toBe('high');
      expect(useThinkingLevel().getDefaultThinkingLevel(maxOnlyModel.id)).toBe('max');
    });

    it('falls back to the model default when the default model does not support the configured level', () => {
      setConfigThinking({ enabled: true, effort: 'xhigh' });

      expect(useThinkingLevel().getDefaultThinkingLevel(effortModel.id)).toBe('high');
    });

    it('applies a disabled config to the default model when it can turn thinking off', () => {
      setConfigThinking({ enabled: false });
      modelsStore().setDefaultModel(toggleModel.id);

      expect(useThinkingLevel().getDefaultThinkingLevel(toggleModel.id)).toBe('off');
    });

    it('takes the middle effort when the model declares no default', () => {
      expect(useThinkingLevel().getDefaultThinkingLevel(lowHighModel.id)).toBe('high');
    });

    it('matches the default model by its bare model name', () => {
      setConfigThinking({ enabled: true, effort: 'max' });
      modelsStore().setDefaultModel(effortModel.model);

      expect(useThinkingLevel().getDefaultThinkingLevel(effortModel.id)).toBe('max');
    });

    it('is undefined for a model outside the model list', () => {
      expect(useThinkingLevel().getDefaultThinkingLevel('provider/retired-model')).toBeUndefined();
      expect(useThinkingLevel().getDefaultThinkingLevel(undefined)).toBeUndefined();
    });
  });

  describe('getThinkingLevel for the new-chat draft', () => {
    it('uses the default model and its default level when nothing is picked', () => {
      setConfigThinking({ enabled: true, effort: 'low' });
      const reader = useThinkingLevel();

      expect(reader.getSessionModelId(null)).toBe(effortModel.id);
      expect(reader.getThinkingLevel(null)).toBe('low');
    });

    it('keeps a stored draft level the draft model supports, even after the config changes', () => {
      modelsStore().setDraftThinking('max');
      setConfigThinking({ enabled: true, effort: 'low' });

      expect(useThinkingLevel().getThinkingLevel(null)).toBe('max');
    });

    it('falls back to the default rule when the draft model no longer supports the stored level', () => {
      modelsStore().setDraftModel(lowHighModel.id);
      modelsStore().setDraftThinking('max');

      expect(useThinkingLevel().getThinkingLevel(null)).toBe('high');
    });

    it('resolves the draft level for an explicitly given model', () => {
      modelsStore().setDraftThinking('max');

      expect(useThinkingLevel().getThinkingLevel(null, toggleModel.id)).toBe('on');
      expect(useThinkingLevel().getThinkingLevel(null, maxOnlyModel.id)).toBe('max');
    });

    it('is undefined while the model list has not loaded', () => {
      modelsStore().setModels([]);

      expect(useThinkingLevel().getThinkingLevel(null)).toBeUndefined();
    });
  });

  describe('getThinkingLevel for a session', () => {
    beforeEach(() => {
      sessionsStore().setSessions([session('s1', effortModel.id), session('s2', lowHighModel.id)]);
    });

    it('uses the level the server reports when the model supports it', () => {
      setConfigThinking({ enabled: true, effort: 'low' });
      report('s1', 'max');

      expect(useThinkingLevel().getThinkingLevel('s1')).toBe('max');
    });

    it('uses the default rule before the server reports a level', () => {
      setConfigThinking({ enabled: true, effort: 'low' });

      expect(useThinkingLevel().getStoredThinkingLevel('s1')).toBeUndefined();
      expect(useThinkingLevel().getThinkingLevel('s1')).toBe('low');
      expect(useThinkingLevel().getThinkingLevel('s2')).toBe('high');
    });

    it('shows the default rule instead of a reported level the model does not support', () => {
      setConfigThinking({ enabled: true, effort: 'low' });
      report('s1', 'xhigh');
      report('s2', 'max');

      expect(useThinkingLevel().getThinkingLevel('s1')).toBe('low');
      expect(useThinkingLevel().getThinkingLevel('s2')).toBe('high');
    });

    it('treats an empty session model as the default model', () => {
      sessionsStore().setSessions([session('s3', '')]);
      setConfigThinking({ enabled: true, effort: 'max' });

      expect(useThinkingLevel().getSessionModelId('s3')).toBe(effortModel.id);
      expect(useThinkingLevel().getThinkingLevel('s3')).toBe('max');
    });

    it('resolves a bare model name to its catalog id', () => {
      sessionsStore().setSessions([session('s3', lowHighModel.model)]);

      expect(useThinkingLevel().getSessionModelId('s3')).toBe(lowHighModel.id);
    });

    it('has no model or level while the session model is marked unavailable', () => {
      sessionRuntimeStore().setUnavailableModel('s1', 'retired');

      expect(useThinkingLevel().getSessionModelId('s1')).toBeUndefined();
      expect(useThinkingLevel().getThinkingLevel('s1')).toBeUndefined();
    });

    it('has no model for a session outside the session list', () => {
      expect(useThinkingLevel().getSessionModelId('missing')).toBeUndefined();
    });
  });

  describe('in-flight writes', () => {
    beforeEach(() => {
      sessionsStore().setSessions([session('s1', effortModel.id)]);
      report('s1', 'low');
    });

    it('shows the written level while the write is in flight, ignoring reports that arrive meanwhile', () => {
      const runtime = sessionRuntimeStore();
      runtime.markThinkingPending('s1', 'max', agentStatesStore().stateOf('s1', 'main'));
      report('s1', 'low');

      expect(useThinkingLevel().getThinkingLevel('s1')).toBe('max');
    });

    it('keeps the written level after success until a newer server report arrives', () => {
      const runtime = sessionRuntimeStore();
      const token = runtime.markThinkingPending('s1', 'max', agentStatesStore().stateOf('s1', 'main'));
      runtime.settleThinkingPending('s1', token, true, agentStatesStore().stateOf('s1', 'main'));
      expect(useThinkingLevel().getThinkingLevel('s1')).toBe('max');

      report('s1', 'high');

      expect(useThinkingLevel().getThinkingLevel('s1')).toBe('high');
    });

    it('keeps the written level after success when only a stale report arrived during the write', () => {
      const runtime = sessionRuntimeStore();
      const token = runtime.markThinkingPending('s1', 'max', agentStatesStore().stateOf('s1', 'main'));
      report('s1', 'low');
      runtime.settleThinkingPending('s1', token, true, agentStatesStore().stateOf('s1', 'main'));

      expect(useThinkingLevel().getThinkingLevel('s1')).toBe('max');

      report('s1', 'high');

      expect(useThinkingLevel().getThinkingLevel('s1')).toBe('high');
    });

    it('lets the server state win at settle time when it carries a newer profile revision', () => {
      const runtime = sessionRuntimeStore();
      agentStatesStore().setState('s1', 'main', {
        status: 'idle', compacting: false, planMode: false, swarmMode: false, towerMode: false, thinking: 'low', profileRevision: 1,
      });
      const token = runtime.markThinkingPending('s1', 'max', agentStatesStore().stateOf('s1', 'main'));
      agentStatesStore().applySettings('s1', 'main', {
        status: 'idle', compacting: false, planMode: false, swarmMode: false, towerMode: false, thinking: 'high', profileRevision: 2,
      });
      runtime.settleThinkingPending('s1', token, true, agentStatesStore().stateOf('s1', 'main'));

      expect(useThinkingLevel().getThinkingLevel('s1')).toBe('high');
    });

    it('returns to the server level as soon as the write fails', () => {
      const runtime = sessionRuntimeStore();
      const token = runtime.markThinkingPending('s1', 'max', agentStatesStore().stateOf('s1', 'main'));
      runtime.settleThinkingPending('s1', token, false, agentStatesStore().stateOf('s1', 'main'));

      expect(useThinkingLevel().getThinkingLevel('s1')).toBe('low');
    });

    it('only lets the latest write settle the in-flight level', () => {
      const runtime = sessionRuntimeStore();
      const base = agentStatesStore().stateOf('s1', 'main');
      const first = runtime.markThinkingPending('s1', 'high', base);
      runtime.markThinkingPending('s1', 'max', base);
      runtime.settleThinkingPending('s1', first, false, agentStatesStore().stateOf('s1', 'main'));

      expect(useThinkingLevel().getThinkingLevel('s1')).toBe('max');
    });

    it('shows the written level for a session that has no server state yet', () => {
      sessionsStore().setSessions([session('s2', effortModel.id)]);
      const runtime = sessionRuntimeStore();
      const token = runtime.markThinkingPending('s2', 'max', undefined);
      runtime.settleThinkingPending('s2', token, true, agentStatesStore().stateOf('s2', 'main'));

      expect(useThinkingLevel().getThinkingLevel('s2')).toBe('max');

      report('s2', 'low');

      expect(useThinkingLevel().getThinkingLevel('s2')).toBe('low');
    });

    it('forgets the in-flight level when the session is reset', () => {
      const runtime = sessionRuntimeStore();
      runtime.markThinkingPending('s1', 'max', agentStatesStore().stateOf('s1', 'main'));
      runtime.$resetSession('s1');

      expect(useThinkingLevel().getThinkingLevel('s1')).toBe('low');
    });
  });

  describe('activeThinkingLevel', () => {
    it('follows the active session, its model and its reports', async () => {
      sessionsStore().setSessions([session('s1', effortModel.id), session('s2', maxOnlyModel.id)]);
      report('s1', 'low');
      const { activeThinkingLevel } = useThinkingLevel();

      sessionsStore().setActiveSessionId('s1');
      await nextTick();
      expect(activeThinkingLevel.value).toBe('low');

      sessionsStore().setActiveSessionId('s2');
      await nextTick();
      expect(activeThinkingLevel.value).toBe('max');

      report('s1', 'high');
      sessionsStore().setActiveSessionId('s1');
      await nextTick();
      expect(activeThinkingLevel.value).toBe('high');
    });

    it('follows config changes for a new-chat draft without a stored level', async () => {
      const { activeThinkingLevel } = useThinkingLevel();
      expect(activeThinkingLevel.value).toBe('high');

      setConfigThinking({ enabled: true, effort: 'low' });
      await nextTick();

      expect(activeThinkingLevel.value).toBe('low');
    });

    it('treats an empty active session id as the new-chat draft', () => {
      sessionsStore().setActiveSessionId('');
      modelsStore().setDraftThinking('max');

      expect(useThinkingLevel().activeThinkingLevel.value).toBe('max');
    });
  });
});
