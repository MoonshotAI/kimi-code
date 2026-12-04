import { describe, expect, it } from 'vitest';
import { ref } from 'vue';
import type { AppModel, ThinkingLevel } from '@moonshot-ai/app-core/api';
import { useModelSwitchDraft, type ModelSwitchTarget } from '../src/composables/useModelSwitchDraft';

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

function setup(options: { config?: { enabled?: boolean; effort?: string }; activeSessionId?: string | null } = {}) {
  const models = ref<AppModel[]>([toggleModel, effortModel, gptModel, plainModel]);
  const config = ref(options.config);
  const activeSessionId = ref<string | null>(options.activeSessionId ?? null);
  const draft = useModelSwitchDraft({
    models: () => models.value,
    configThinking: () => config.value,
    activeSessionId: () => activeSessionId.value,
  });
  return { draft, models, config, activeSessionId };
}

function target(modelId: string | undefined, thinking: ThinkingLevel | undefined, sessionId: string | null = null): ModelSwitchTarget {
  return { sessionId, modelId, thinking };
}

describe('useModelSwitchDraft', () => {
  describe('preview', () => {
    it('previews the stored level of the target when nothing is staged', () => {
      const { draft } = setup({ config: { enabled: true, effort: 'max' }, activeSessionId: 's1' });
      draft.open(target(effortModel.id, 'low', 's1'));

      expect(draft.model.value?.id).toBe(effortModel.id);
      expect(draft.thinking.value).toBe('low');
    });

    it('corrects a stored level the target model does not declare with the same rule as a switch', () => {
      const { draft } = setup({ config: { enabled: true, effort: 'low' }, activeSessionId: 's1' });
      draft.open(target(gptModel.id, 'max', 's1'));

      expect(draft.thinking.value).toBe('low');
    });

    it.each([
      ['a new chat draft', null, null],
      ['a new chat draft reported as an empty session id', '', ''],
      ['the active session', 's1', 's1'],
      ['a background session', 's1', 's2'],
    ])('resolves the config default when switching models on %s', (_label, active, sessionId) => {
      const { draft } = setup({ config: { enabled: true, effort: 'max' }, activeSessionId: active });
      draft.open(target(toggleModel.id, 'on', sessionId));

      draft.selectModel(effortModel.id);

      expect(draft.thinking.value).toBe('max');
      expect(draft.close()).toEqual({
        sessionId: sessionId || null,
        modelId: effortModel.id,
        modelChanged: true,
        thinking: 'max',
      });
    });

    it('falls back to the target model default when the config default does not apply', () => {
      const { draft } = setup({ config: { enabled: true, effort: 'max' } });
      draft.open(target(effortModel.id, 'max'));

      draft.selectModel(gptModel.id);

      expect(draft.thinking.value).toBe('medium');
    });

    it('does not carry the current level over to the new model', () => {
      const { draft } = setup();
      draft.open(target(effortModel.id, 'low'));

      draft.selectModel(gptModel.id);

      expect(draft.thinking.value).toBe('medium');
    });

    it('applies a disabled config default on a model that can turn thinking off', () => {
      const { draft } = setup({ config: { enabled: false } });
      draft.open(target(effortModel.id, 'max'));

      draft.selectModel(gptModel.id);

      expect(draft.thinking.value).toBe('off');
    });

    it('previews an effort picked together with the model', () => {
      const { draft } = setup({ config: { enabled: true, effort: 'max' } });
      draft.open(target(toggleModel.id, 'on'));

      draft.selectModel(effortModel.id, 'low');

      expect(draft.thinking.value).toBe('low');
    });

    it('resets a picked effort when a different model is selected afterwards', () => {
      const { draft } = setup();
      draft.open(target(effortModel.id, 'high'));

      draft.selectEffort('low');
      draft.selectModel(gptModel.id);

      expect(draft.thinking.value).toBe('medium');
    });

    it('restores the stored level when switching back to the anchor model', () => {
      const { draft } = setup({ config: { enabled: true, effort: 'max' } });
      draft.open(target(effortModel.id, 'low'));

      draft.selectModel(gptModel.id);
      draft.selectModel(effortModel.id);

      expect(draft.thinking.value).toBe('low');
      expect(draft.close()).toBeNull();
    });

    it('ignores models outside the catalog and efforts the model does not declare', () => {
      const { draft } = setup();
      draft.open(target(gptModel.id, 'low'));

      draft.selectModel('missing/model');
      draft.selectEffort('max');
      draft.selectModel(effortModel.id, 'medium');

      expect(draft.model.value?.id).toBe(effortModel.id);
      expect(draft.thinking.value).toBe('high');
    });

    it('resolves a bare model name to its catalog id', () => {
      const { draft } = setup();
      draft.open(target(gptModel.model, 'low'));

      expect(draft.anchorModelId.value).toBe(gptModel.id);
      expect(draft.model.value?.id).toBe(gptModel.id);
    });

    it('follows config changes while the menu is open', () => {
      const { draft, config } = setup({ config: { enabled: true, effort: 'low' } });
      draft.open(target(toggleModel.id, 'on'));
      draft.selectModel(effortModel.id);

      config.value = { enabled: true, effort: 'max' };

      expect(draft.thinking.value).toBe('max');
    });
  });

  describe('close', () => {
    it('returns no plan when nothing changed', () => {
      const { draft } = setup();
      draft.open(target(gptModel.id, 'low'));

      expect(draft.close()).toBeNull();
      expect(draft.isOpen.value).toBe(false);
    });

    it('returns no plan when the picked effort equals the current level', () => {
      const { draft } = setup();
      draft.open(target(gptModel.id, 'low'));

      draft.selectEffort('low');

      expect(draft.close()).toBeNull();
    });

    it('returns an effort-only plan when only the effort changed', () => {
      const { draft } = setup({ activeSessionId: 's1' });
      draft.open(target(gptModel.id, 'low', 's1'));

      draft.selectEffort('high');

      expect(draft.close()).toEqual({ sessionId: 's1', modelId: gptModel.id, modelChanged: false, thinking: 'high' });
    });

    it('always carries the resolved level on a model switch, even when it equals the previous level', () => {
      const { draft } = setup();
      draft.open(target(effortModel.id, 'high'));

      draft.selectModel(gptModel.id, 'high');

      expect(draft.close()).toEqual({ sessionId: null, modelId: gptModel.id, modelChanged: true, thinking: 'high' });
    });

    it('commits off for a model without thinking support', () => {
      const { draft } = setup({ config: { enabled: true, effort: 'max' } });
      draft.open(target(effortModel.id, 'max'));

      draft.selectModel(plainModel.id);

      expect(draft.close()).toMatchObject({ modelId: plainModel.id, thinking: 'off' });
    });

    it('returns no plan after the active session changed while the menu was open', () => {
      const { draft, activeSessionId } = setup({ activeSessionId: 's1' });
      draft.open(target(gptModel.id, 'low', 's1'));
      draft.selectModel(effortModel.id);

      activeSessionId.value = 's2';

      expect(draft.close()).toBeNull();
    });

    it('drops the staged choice when discarded', () => {
      const { draft } = setup();
      draft.open(target(gptModel.id, 'low'));
      draft.selectModel(effortModel.id);

      draft.discard();

      expect(draft.isOpen.value).toBe(false);
      expect(draft.close()).toBeNull();
    });

    it('returns no plan when the target model is missing and nothing was selected', () => {
      const { draft } = setup({ activeSessionId: 's1' });
      draft.open(target('missing/model', undefined, 's2'));

      expect(draft.model.value).toBeUndefined();
      expect(draft.close()).toBeNull();
    });

    it('repairs a missing background session model with the resolved level', () => {
      const { draft } = setup({ activeSessionId: 's1' });
      draft.open(target('missing/model', undefined, 's2'));

      draft.selectModel(gptModel.id);

      expect(draft.close()).toEqual({ sessionId: 's2', modelId: gptModel.id, modelChanged: true, thinking: 'medium' });
    });
  });

  describe('previewsActiveSession', () => {
    it('is true only while the menu targets the session it was opened from', () => {
      const { draft, activeSessionId } = setup({ activeSessionId: '' });
      expect(draft.previewsActiveSession.value).toBe(false);

      draft.open(target(gptModel.id, 'low', ''));
      expect(draft.previewsActiveSession.value).toBe(true);

      activeSessionId.value = 's1';
      expect(draft.previewsActiveSession.value).toBe(false);
    });

    it('is false for a background session target', () => {
      const { draft } = setup({ activeSessionId: 's1' });
      draft.open(target(gptModel.id, 'low', 's2'));

      expect(draft.previewsActiveSession.value).toBe(false);
      expect(draft.targetSessionId.value).toBe('s2');
    });
  });

  describe('reconcile after a catalog refresh', () => {
    it('falls back to the anchor model when the staged model disappears', () => {
      const { draft, models } = setup();
      draft.open(target(gptModel.id, 'low'));
      draft.selectModel(effortModel.id, 'max');

      models.value = models.value.filter((model) => model.id !== effortModel.id);
      draft.reconcile();

      expect(draft.model.value?.id).toBe(gptModel.id);
      expect(draft.thinking.value).toBe('low');
      expect(draft.close()).toBeNull();
    });

    it('clears the staged model when both the staged and anchor models disappear', () => {
      const { draft, models } = setup({ activeSessionId: 's1' });
      draft.open(target('missing/model', undefined, 's2'));
      draft.selectModel(effortModel.id);

      models.value = models.value.filter((model) => model.id !== effortModel.id);
      draft.reconcile();

      expect(draft.model.value).toBeUndefined();
      expect(draft.close()).toBeNull();
    });

    it('drops a picked effort the refreshed model no longer declares', () => {
      const { draft, models } = setup();
      draft.open(target(gptModel.id, 'low'));
      draft.selectEffort('high');

      models.value = models.value.map((model) =>
        model.id === gptModel.id ? { ...model, supportEfforts: ['low', 'medium'] } : model,
      );
      draft.reconcile();

      expect(draft.thinking.value).toBe('low');
      expect(draft.close()).toBeNull();
    });
  });
});
