import { beforeEach, describe, expect, it } from 'vitest';
import type { AppModel, AppSession, ThinkingLevel } from '@moonshot-ai/app-core/api';
import { useModelSwitchDraft } from '../src/composables/useModelSwitchDraft';
import { agentStatesStore } from '../src/stores/agentStates';
import { configStore } from '../src/stores/config';
import { modelsStore } from '../src/stores/models';
import { sessionRuntimeStore } from '../src/stores/sessionRuntime';
import { sessionsStore } from '../src/stores/sessions';

const toggleModel: AppModel = {
  id: 'provider/toggle-model',
  provider: 'provider',
  model: 'toggle-model',
  maxContextSize: 262_144,
  capabilities: ['thinking'],
};
const effortModel: AppModel = {
  id: 'provider/always-effort-model',
  provider: 'provider',
  model: 'always-effort-model',
  maxContextSize: 262_144,
  capabilities: ['thinking', 'always_thinking'],
  supportEfforts: ['low', 'high', 'max'],
};
const gptModel: AppModel = {
  id: 'openai/gpt',
  provider: 'openai',
  model: 'gpt',
  maxContextSize: 262_144,
  capabilities: ['thinking'],
  supportEfforts: ['low', 'medium', 'high'],
  defaultEffort: 'medium',
};
const plainModel: AppModel = {
  id: 'openai/plain',
  provider: 'openai',
  model: 'plain',
  maxContextSize: 128_000,
  capabilities: [],
};

function setConfigThinking(thinking: { enabled?: boolean; effort?: string } | undefined): void {
  configStore().config = thinking === undefined ? null : ({ providers: {}, thinking } as never);
}

function setActive(sessionId: string | undefined): void {
  sessionsStore().setActiveSessionId(sessionId);
}

function addSession(id: string, model: string, thinking?: ThinkingLevel): void {
  const row = { id, model, cwd: '/project', usage: { turnCount: 0 }, messageCount: 0 } as unknown as AppSession;
  sessionsStore().setSessions([...sessionsStore().sessions, row]);
  if (thinking !== undefined) {
    agentStatesStore().setState(id, 'main', {
      status: 'idle',
      compacting: false,
      planMode: false,
      swarmMode: false,
      towerMode: false,
      thinking,
    });
  }
}

function useDraft(modelId: string, thinking?: ThinkingLevel): void {
  modelsStore().setDraftModel(modelId);
  modelsStore().setDraftThinking(thinking);
}

beforeEach(() => {
  const models = modelsStore();
  models.setActiveHost(undefined);
  models.setModels([toggleModel, effortModel, gptModel, plainModel]);
  models.setDefaultModel(gptModel.id);
  models.setDraftModel(null);
  models.setDraftThinking(undefined);
  sessionsStore().setSessions([]);
  setActive(undefined);
  agentStatesStore().resetAgentStates();
  sessionRuntimeStore().pendingThinkingBySession = {};
  sessionRuntimeStore().unavailableModelBySession = {};
  setConfigThinking(undefined);
});

describe('useModelSwitchDraft', () => {
  describe('preview', () => {
    it('previews the stored level of the target when nothing is staged', () => {
      setConfigThinking({ enabled: true, effort: 'max' });
      addSession('s1', effortModel.id, 'low');
      setActive('s1');
      const draft = useModelSwitchDraft();

      draft.open('s1');

      expect(draft.model.value?.id).toBe(effortModel.id);
      expect(draft.thinking.value).toBe('low');
    });

    it('corrects a stored level the target model does not support with the default rule', () => {
      setConfigThinking({ enabled: true, effort: 'low' });
      addSession('s1', gptModel.id, 'max');
      setActive('s1');
      const draft = useModelSwitchDraft();

      draft.open('s1');

      expect(draft.thinking.value).toBe('low');
    });

    it.each([
      ['a new chat draft', undefined, null],
      ['a new chat draft reported as an empty session id', '', ''],
      ['the active session', 's1', 's1'],
      ['a background session', 's1', 's2'],
    ])('uses the target model default instead of the config default when switching models on %s', (_label, active, sessionId) => {
      setConfigThinking({ enabled: true, effort: 'max' });
      useDraft(toggleModel.id, 'on');
      addSession('s1', toggleModel.id, 'on');
      addSession('s2', toggleModel.id, 'on');
      setActive(active);
      const draft = useModelSwitchDraft();
      draft.open(sessionId);

      draft.setModel(effortModel.id);

      expect(draft.thinking.value).toBe('high');
      expect(draft.close()).toEqual({ sessionId: sessionId || null, modelId: effortModel.id, thinking: 'high' });
    });

    it('uses the default effort the target model declares', () => {
      setConfigThinking({ enabled: true, effort: 'max' });
      useDraft(effortModel.id, 'max');
      const draft = useModelSwitchDraft();
      draft.open(null);

      draft.setModel(gptModel.id);

      expect(draft.thinking.value).toBe('medium');
    });

    it('uses the configured level when switching to the default model', () => {
      setConfigThinking({ enabled: true, effort: 'low' });
      useDraft(effortModel.id, 'max');
      const draft = useModelSwitchDraft();
      draft.open(null);

      draft.setModel(gptModel.id);

      expect(draft.thinking.value).toBe('low');
    });

    it('does not carry the current level over to the new model', () => {
      useDraft(effortModel.id, 'low');
      const draft = useModelSwitchDraft();
      draft.open(null);

      draft.setModel(gptModel.id);

      expect(draft.thinking.value).toBe('medium');
    });

    it('ignores a disabled config when switching to a model other than the default model', () => {
      setConfigThinking({ enabled: false });
      modelsStore().setDefaultModel(toggleModel.id);
      useDraft(effortModel.id, 'max');
      const draft = useModelSwitchDraft();
      draft.open(null);

      draft.setModel(gptModel.id);

      expect(draft.thinking.value).toBe('medium');
    });

    it('applies the config to the default model without a stored level when the model is unchanged', () => {
      setConfigThinking({ enabled: false });
      const draft = useModelSwitchDraft();

      draft.open(null);

      expect(draft.model.value?.id).toBe(gptModel.id);
      expect(draft.thinking.value).toBe('off');
    });

    it('previews an effort picked together with the model', () => {
      setConfigThinking({ enabled: true, effort: 'max' });
      useDraft(toggleModel.id, 'on');
      const draft = useModelSwitchDraft();
      draft.open(null);

      draft.setModel(effortModel.id, 'low');

      expect(draft.thinking.value).toBe('low');
    });

    it('resets a picked effort when a different model is selected afterwards', () => {
      useDraft(effortModel.id, 'high');
      const draft = useModelSwitchDraft();
      draft.open(null);

      draft.setEffort('low');
      draft.setModel(gptModel.id);

      expect(draft.thinking.value).toBe('medium');
    });

    it('restores the stored level when switching back to the anchor model', () => {
      setConfigThinking({ enabled: true, effort: 'max' });
      useDraft(effortModel.id, 'low');
      const draft = useModelSwitchDraft();
      draft.open(null);

      draft.setModel(gptModel.id);
      draft.setModel(effortModel.id);

      expect(draft.thinking.value).toBe('low');
      expect(draft.close()).toBeNull();
    });

    it('ignores models outside the catalog and efforts the model does not support', () => {
      useDraft(gptModel.id, 'low');
      const draft = useModelSwitchDraft();
      draft.open(null);

      draft.setModel('missing/model');
      draft.setEffort('max');
      draft.setModel(effortModel.id, 'medium');

      expect(draft.model.value?.id).toBe(effortModel.id);
      expect(draft.thinking.value).toBe('high');
    });

    it('resolves a bare model name to its catalog id', () => {
      useDraft(gptModel.model, 'low');
      const draft = useModelSwitchDraft();

      draft.open(null);

      expect(draft.anchorModelId.value).toBe(gptModel.id);
      expect(draft.model.value?.id).toBe(gptModel.id);
    });

    it('follows config changes for a target without a stored level while the menu is open', () => {
      setConfigThinking({ enabled: true, effort: 'low' });
      const draft = useModelSwitchDraft();
      draft.open(null);
      expect(draft.thinking.value).toBe('low');

      setConfigThinking({ enabled: true, effort: 'high' });

      expect(draft.thinking.value).toBe('high');
    });

    it('does not let config changes move a switch to another model while the menu is open', () => {
      setConfigThinking({ enabled: true, effort: 'low' });
      useDraft(toggleModel.id, 'on');
      const draft = useModelSwitchDraft();
      draft.open(null);
      draft.setModel(effortModel.id);

      setConfigThinking({ enabled: true, effort: 'max' });

      expect(draft.thinking.value).toBe('high');
    });
  });

  describe('close', () => {
    it('returns no plan when nothing changed', () => {
      useDraft(gptModel.id, 'low');
      const draft = useModelSwitchDraft();
      draft.open(null);

      expect(draft.close()).toBeNull();
      expect(draft.isOpen.value).toBe(false);
    });

    it('returns no plan when the picked effort equals the current level', () => {
      useDraft(gptModel.id, 'low');
      const draft = useModelSwitchDraft();
      draft.open(null);

      draft.setEffort('low');

      expect(draft.close()).toBeNull();
    });

    it('returns an effort-only plan when only the effort changed', () => {
      addSession('s1', gptModel.id, 'low');
      setActive('s1');
      const draft = useModelSwitchDraft();
      draft.open('s1');

      draft.setEffort('high');

      expect(draft.close()).toEqual({ sessionId: 's1', modelId: gptModel.id, thinking: 'high' });
    });

    it('always carries the resolved level on a model switch, even when it equals the previous level', () => {
      useDraft(effortModel.id, 'high');
      const draft = useModelSwitchDraft();
      draft.open(null);

      draft.setModel(gptModel.id, 'high');

      expect(draft.close()).toEqual({ sessionId: null, modelId: gptModel.id, thinking: 'high' });
    });

    it('commits off for a model without thinking support', () => {
      setConfigThinking({ enabled: true, effort: 'max' });
      useDraft(effortModel.id, 'max');
      const draft = useModelSwitchDraft();
      draft.open(null);

      draft.setModel(plainModel.id);

      expect(draft.close()).toMatchObject({ modelId: plainModel.id, thinking: 'off' });
    });

    it('returns no plan after the active session changed while the menu was open', () => {
      addSession('s1', gptModel.id, 'low');
      setActive('s1');
      const draft = useModelSwitchDraft();
      draft.open('s1');
      draft.setModel(effortModel.id);

      setActive('s2');

      expect(draft.close()).toBeNull();
    });

    it('drops the staged choice when discarded', () => {
      useDraft(gptModel.id, 'low');
      const draft = useModelSwitchDraft();
      draft.open(null);
      draft.setModel(effortModel.id);

      draft.discard();

      expect(draft.isOpen.value).toBe(false);
      expect(draft.close()).toBeNull();
    });

    it('returns no plan when the target model is missing and nothing was selected', () => {
      addSession('s1', gptModel.id, 'low');
      addSession('s2', 'missing/model');
      setActive('s1');
      const draft = useModelSwitchDraft();

      draft.open('s2');

      expect(draft.model.value).toBeUndefined();
      expect(draft.anchorModelId.value).toBe('missing/model');
      expect(draft.close()).toBeNull();
    });

    it('repairs a missing background session model with the target model default', () => {
      addSession('s1', gptModel.id, 'low');
      addSession('s2', 'missing/model');
      setActive('s1');
      const draft = useModelSwitchDraft();
      draft.open('s2');

      draft.setModel(effortModel.id);

      expect(draft.close()).toEqual({ sessionId: 's2', modelId: effortModel.id, thinking: 'high' });
    });

    it('keeps the raw session model as the anchor while the model is marked unavailable', () => {
      addSession('s1', 'retired/model', 'low');
      setActive('s1');
      sessionRuntimeStore().setUnavailableModel('s1', 'retired/model');
      const draft = useModelSwitchDraft();

      draft.open('s1');

      expect(draft.anchorModelId.value).toBe('retired/model');
      expect(draft.model.value).toBeUndefined();
    });
  });

  describe('previewsActiveSession', () => {
    it('is true only while the menu targets the session it was opened from', () => {
      setActive('');
      const draft = useModelSwitchDraft();
      expect(draft.previewsActiveSession.value).toBe(false);

      draft.open('');
      expect(draft.previewsActiveSession.value).toBe(true);

      setActive('s1');
      expect(draft.previewsActiveSession.value).toBe(false);
    });

    it('is false for a background session target', () => {
      addSession('s1', gptModel.id, 'low');
      addSession('s2', gptModel.id, 'low');
      setActive('s1');
      const draft = useModelSwitchDraft();

      draft.open('s2');

      expect(draft.previewsActiveSession.value).toBe(false);
      expect(draft.targetSessionId.value).toBe('s2');
    });
  });

  describe('reconcile after a catalog refresh', () => {
    it('falls back to the anchor model when the staged model disappears', () => {
      useDraft(gptModel.id, 'low');
      const draft = useModelSwitchDraft();
      draft.open(null);
      draft.setModel(effortModel.id, 'max');

      modelsStore().setModels([toggleModel, gptModel, plainModel]);
      draft.reconcile();

      expect(draft.model.value?.id).toBe(gptModel.id);
      expect(draft.thinking.value).toBe('low');
      expect(draft.close()).toBeNull();
    });

    it('clears the staged model when both the staged and anchor models disappear', () => {
      addSession('s1', gptModel.id, 'low');
      addSession('s2', 'missing/model');
      setActive('s1');
      const draft = useModelSwitchDraft();
      draft.open('s2');
      draft.setModel(effortModel.id);

      modelsStore().setModels([toggleModel, gptModel, plainModel]);
      draft.reconcile();

      expect(draft.model.value).toBeUndefined();
      expect(draft.close()).toBeNull();
    });

    it('drops a picked effort the refreshed model no longer supports', () => {
      useDraft(gptModel.id, 'low');
      const draft = useModelSwitchDraft();
      draft.open(null);
      draft.setEffort('high');

      modelsStore().setModels([toggleModel, effortModel, { ...gptModel, supportEfforts: ['low', 'medium'] }, plainModel]);
      draft.reconcile();

      expect(draft.thinking.value).toBe('low');
      expect(draft.close()).toBeNull();
    });
  });
});
