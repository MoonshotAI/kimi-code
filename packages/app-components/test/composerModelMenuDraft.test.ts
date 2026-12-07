import { describe, expect, it } from 'vitest';
import { applyModelMenuDraft, type ModelMenuDraft } from '../src/composer/modelMenuDraft';

function makeDraftHarness(applyModel = true, nextSessionId: string | null | undefined = 'sess', switched = applyModel) {
  let modelId = 'old';
  let sessionId: string | null | undefined = 'sess';
  const calls: string[] = [];
  const options = {
    currentModelId: 'old',
    currentSessionId: 'sess',
    getCurrentModelId: () => modelId,
    getCurrentSessionId: () => sessionId,
    selectModel: async (id: string) => {
      calls.push(`model:${id}`);
      if (applyModel) modelId = id;
      sessionId = nextSessionId;
      return switched;
    },
    setThinking: async (effort: string) => {
      calls.push(`effort:${effort}`);
    },
    saveSelection: async (id: string) => {
      calls.push(`save:${id}`);
      return true;
    },
  };
  return { calls, options };
}

async function apply(
  draft: ModelMenuDraft,
  applyModel = true,
  nextSessionId: string | null | undefined = 'sess',
  switched = applyModel,
) {
  const harness = makeDraftHarness(applyModel, nextSessionId, switched);
  await applyModelMenuDraft(draft, harness.options);
  return harness.calls;
}

describe('Composer model selection', () => {
  it('applies only fields that changed', async () => {
    expect(await apply({ modelId: 'old' })).toEqual([]);
    expect(await apply({ modelId: 'new' })).toEqual(['model:new']);
    expect(await apply({ modelId: 'old', effort: 'max' })).toEqual(['effort:max']);
  });

  it('applies model before effort when both change', async () => {
    expect(await apply({ modelId: 'new', effort: 'max' })).toEqual(['model:new', 'effort:max']);
  });

  it('does not apply effort when the model switch is cancelled', async () => {
    expect(await apply({ modelId: 'new', effort: 'max' }, false)).toEqual(['model:new']);
  });

  it('does not apply effort after the session changes during model confirmation', async () => {
    expect(await apply({ modelId: 'new', effort: 'max' }, true, 'other')).toEqual(['model:new']);
  });

  it('saves the picked model as the default after applying the model and effort', async () => {
    expect(await apply({ modelId: 'new', effort: 'max', picked: true })).toEqual(['model:new', 'effort:max', 'save:new']);
    expect(await apply({ modelId: 'old', picked: true })).toEqual(['save:old']);
  });

  it('does not save a default without a pick or when the model switch does not land', async () => {
    expect(await apply({ modelId: 'new', effort: 'max' })).toEqual(['model:new', 'effort:max']);
    expect(await apply({ modelId: 'new', picked: true }, false)).toEqual(['model:new']);
    expect(await apply({ modelId: 'new', picked: true }, true, 'other')).toEqual(['model:new']);
  });

  it('does not apply effort or save a default when the model switch fails to persist', async () => {
    expect(await apply({ modelId: 'new', effort: 'max', picked: true }, true, 'sess', false)).toEqual(['model:new']);
  });
});
