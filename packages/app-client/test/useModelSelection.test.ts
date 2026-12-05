import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppModel, AppSession, ThinkingLevel } from '@moonshot-ai/app-core/api';
import { initClientApi, resetClientApi } from '../src/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../src/client/deps';
import { setModelSelectionHooks, useModelSelection, type ModelSelectionHooks } from '../src/composables/useModelSelection';
import { useThinkingLevel } from '../src/composables/useThinkingLevel';
import { agentStatesStore } from '../src/stores/agentStates';
import { configStore } from '../src/stores/config';
import { modelsStore } from '../src/stores/models';
import { modelSwitchConfirmStore } from '../src/stores/modelSwitchConfirm';
import { sessionRuntimeStore } from '../src/stores/sessionRuntime';
import { sessionsStore } from '../src/stores/sessions';
import { warningsStore } from '../src/stores/warnings';
import { workspacesStore } from '../src/stores/workspaces';
import { createFakeKimiWebApi } from '../src/testing/fakeKimiWebApi';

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

const setConfig = vi.fn(async (patch: Record<string, unknown>) => ({ providers: {}, ...patch }));
const persistSessionProfile = vi.fn<ModelSelectionHooks['persistSessionProfile']>(async () => true);
const hooks: ModelSelectionHooks = {
  persistSessionProfile,
  compactActiveSession: vi.fn(() => true),
  resumeAfterCompaction: vi.fn(),
};

function session(id: string, model: string): AppSession {
  return { id, model, cwd: '/project', usage: { turnCount: 0 }, messageCount: 0 } as unknown as AppSession;
}

function report(sessionId: string, thinking: ThinkingLevel): void {
  agentStatesStore().setState(sessionId, 'main', {
    status: 'idle',
    compacting: false,
    planMode: false,
    swarmMode: false,
    towerMode: false,
    thinking,
  });
}

function modelSwitchWarnings(): unknown[] {
  return warningsStore().warnings.filter((warning) => JSON.stringify(warning).includes('modelSwitch'));
}

beforeEach(() => {
  setKimiClientDeps({ t: (key) => key });
  initClientApi(createFakeKimiWebApi({ setConfig } as never));
  setConfig.mockClear();
  persistSessionProfile.mockReset();
  persistSessionProfile.mockResolvedValue(true);
  setModelSelectionHooks(hooks);
  const models = modelsStore();
  models.setActiveHost(undefined);
  models.setModels([effortModel, toggleModel, maxOnlyModel]);
  models.setDefaultModel(toggleModel.id);
  models.setDraftModel(null);
  models.setDraftThinking(undefined);
  models.$patch({ recentModelIds: [] });
  sessionsStore().setSessions([]);
  sessionsStore().setActiveSessionId(undefined);
  workspacesStore().workspaces = [];
  agentStatesStore().resetAgentStates();
  sessionRuntimeStore().pendingThinkingBySession = {};
  sessionRuntimeStore().unavailableModelBySession = {};
  configStore().config = { providers: {} } as never;
  modelSwitchConfirmStore().resetForTest();
  modelSwitchConfirmStore().config = { enable: false, rules: [] } as never;
  warningsStore().resetWarnings();
});

afterEach(() => {
  setModelSelectionHooks(null);
  resetClientApi();
  resetKimiClientDeps();
});

describe('useModelSelection', () => {
  describe('new-chat draft', () => {
    it('stores the model and level locally without writing a session profile', async () => {
      await expect(useModelSelection().setSelection(null, { modelId: effortModel.id, thinking: 'low' })).resolves.toBe(true);

      expect(modelsStore().draftModel).toBe(effortModel.id);
      expect(modelsStore().draftThinking).toBe('low');
      expect(useThinkingLevel().getThinkingLevel(null)).toBe('low');
      expect(persistSessionProfile).not.toHaveBeenCalled();
    });

    it('treats an empty session id as the draft', async () => {
      sessionsStore().setActiveSessionId('');

      await expect(useModelSelection().setSelection('', { modelId: effortModel.id, thinking: 'max' })).resolves.toBe(true);

      expect(modelsStore().draftThinking).toBe('max');
    });

    it('records the selected model before the previous one and saves it as the default model', async () => {
      await useModelSelection().setSelection(null, { modelId: effortModel.id, thinking: 'high' });

      expect(modelsStore().recentModelIds).toEqual([effortModel.id, toggleModel.id]);
      await vi.waitFor(() => expect(setConfig).toHaveBeenCalledWith({ defaultModel: effortModel.id }));
    });

    it('changes only the draft level when the model stays the same', async () => {
      await useModelSelection().setSelection(null, { thinking: 'off' });

      expect(modelsStore().draftModel).toBeNull();
      expect(modelsStore().draftThinking).toBe('off');
      expect(modelsStore().recentModelIds).toEqual([]);
    });
  });

  describe('sessions', () => {
    beforeEach(() => {
      sessionsStore().setSessions([session('s1', toggleModel.id), session('s2', effortModel.id)]);
      sessionsStore().setActiveSessionId('s1');
      report('s1', 'on');
      report('s2', 'high');
    });

    it('writes the model and the level in one profile write, even when the level is unchanged', async () => {
      await expect(useModelSelection().setSelection('s2', { modelId: maxOnlyModel.id, thinking: 'max' })).resolves.toBe(true);
      await expect(useModelSelection().setSelection('s1', { modelId: effortModel.id, thinking: 'high' })).resolves.toBe(true);

      expect(persistSessionProfile).toHaveBeenCalledWith({ model: maxOnlyModel.id, thinking: 'max' }, 's2');
      expect(persistSessionProfile).toHaveBeenCalledWith({ model: effortModel.id, thinking: 'high' }, 's1');
      expect(sessionsStore().sessions.map((row) => row.model)).toEqual([effortModel.id, maxOnlyModel.id]);
    });

    it('shows the new model and level while the write is in flight', async () => {
      let resolveWrite!: (ok: boolean) => void;
      persistSessionProfile.mockImplementationOnce(() => new Promise<boolean>((resolve) => { resolveWrite = resolve; }));

      const pending = useModelSelection().setSelection('s1', { modelId: effortModel.id, thinking: 'low' });
      await vi.waitFor(() => expect(persistSessionProfile).toHaveBeenCalled());

      expect(useThinkingLevel().getSessionModelId('s1')).toBe(effortModel.id);
      expect(useThinkingLevel().getThinkingLevel('s1')).toBe('low');

      resolveWrite(true);
      await expect(pending).resolves.toBe(true);
      expect(useThinkingLevel().getThinkingLevel('s1')).toBe('low');
    });

    it('returns to the server level when the write fails', async () => {
      persistSessionProfile.mockResolvedValueOnce(false);

      await expect(useModelSelection().setSelection('s2', { thinking: 'max' })).resolves.toBe(false);

      expect(useThinkingLevel().getThinkingLevel('s2')).toBe('high');
      expect(modelsStore().recentModelIds).toEqual([]);
    });

    it('writes only the level when the model stays the same', async () => {
      await useModelSelection().setSelection('s2', { thinking: 'low' });

      expect(persistSessionProfile).toHaveBeenCalledWith({ thinking: 'low' }, 's2');
      expect(modelsStore().recentModelIds).toEqual([]);
    });

    it('does nothing when neither the model nor the level changes', async () => {
      await expect(useModelSelection().setSelection('s2', { modelId: effortModel.id, thinking: 'high' })).resolves.toBe(true);

      expect(persistSessionProfile).not.toHaveBeenCalled();
    });

    it('saves the default model only for the foreground session on the local host', async () => {
      await useModelSelection().setSelection('s2', { modelId: maxOnlyModel.id, thinking: 'max' });
      await useModelSelection().setSelection('s1', { modelId: effortModel.id, thinking: 'high' });

      await vi.waitFor(() => expect(setConfig).toHaveBeenCalledTimes(1));
      expect(setConfig).toHaveBeenCalledWith({ defaultModel: effortModel.id });
    });

    it('does not save the default model for a session on a remote host', async () => {
      sessionsStore().setSessions([{ ...session('s1', toggleModel.id), hostId: 'devbox' } as AppSession]);

      await useModelSelection().setSelection('s1', { modelId: effortModel.id, thinking: 'high' });

      expect(setConfig).not.toHaveBeenCalled();
    });

    it('never writes the global thinking config', async () => {
      await useModelSelection().setSelection('s1', { modelId: effortModel.id, thinking: 'max' });
      await useModelSelection().setSelection('s2', { thinking: 'low' });
      await useModelSelection().setSelection(null, { modelId: maxOnlyModel.id, thinking: 'max' });

      for (const [patch] of setConfig.mock.calls) expect(patch).not.toHaveProperty('thinking');
    });

    it('clears the unavailable-model mark after a successful model switch', async () => {
      sessionRuntimeStore().setUnavailableModel('s1', 'retired');

      await useModelSelection().setSelection('s1', { modelId: effortModel.id, thinking: 'high' });

      expect(sessionRuntimeStore().unavailableModelBySession['s1']).toBeUndefined();
    });

    it('returns false for a session outside the session list', async () => {
      await expect(useModelSelection().setSelection('missing', { modelId: effortModel.id, thinking: 'high' })).resolves.toBe(false);

      expect(persistSessionProfile).not.toHaveBeenCalled();
    });
  });

  describe('rejections', () => {
    beforeEach(() => {
      sessionsStore().setSessions([session('s1', toggleModel.id)]);
    });

    it.each([
      ['the draft', null],
      ['a session', 's1'],
    ])('rejects a model outside the model list for %s without writing anything', async (_label, sessionId) => {
      await expect(useModelSelection().setSelection(sessionId, { modelId: 'provider/retired-model', thinking: 'high' })).resolves.toBe(false);

      expect(modelSwitchWarnings()).toHaveLength(1);
      expect(modelsStore().draftModel).toBeNull();
      expect(modelsStore().draftThinking).toBeUndefined();
      expect(sessionsStore().sessions[0]?.model).toBe(toggleModel.id);
      expect(modelsStore().recentModelIds).toEqual([]);
      expect(persistSessionProfile).not.toHaveBeenCalled();
      expect(setConfig).not.toHaveBeenCalled();
    });

    it('rejects a level the target model does not support', async () => {
      await expect(useModelSelection().setSelection('s1', { modelId: toggleModel.id, thinking: 'max' })).resolves.toBe(false);
      await expect(useModelSelection().setSelection('s1', { modelId: maxOnlyModel.id, thinking: 'off' })).resolves.toBe(false);

      expect(modelSwitchWarnings()).toHaveLength(2);
      expect(persistSessionProfile).not.toHaveBeenCalled();
    });

    it('rejects a level-only change while the session model is unavailable', async () => {
      sessionRuntimeStore().setUnavailableModel('s1', 'retired');

      await expect(useModelSelection().setSelection('s1', { thinking: 'on' })).resolves.toBe(false);

      expect(persistSessionProfile).not.toHaveBeenCalled();
    });

    it('reports instead of silently skipping a session write when the hooks are not installed', async () => {
      setModelSelectionHooks(null);

      await expect(useModelSelection().setSelection('s1', { modelId: effortModel.id, thinking: 'high' })).resolves.toBe(false);

      expect(modelSwitchWarnings()).toHaveLength(1);
    });
  });
});
