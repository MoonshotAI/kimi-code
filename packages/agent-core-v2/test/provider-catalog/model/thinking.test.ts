import { describe, expect, it } from 'vitest';

import {
  drivesThinkingThroughTraits,
  requiresStrictThinkingValidation,
} from '#/provider-catalog/model/thinking';
import { defaultThinkingConfigFor, resolveDefaultThinkingEffort } from '#/provider-catalog/model/default-thinking-effort';
import {
  declaredDefaultEffortForModel,
  defaultThinkingEffortForModel,
  modelSupportsThinkingEffort,
  resolveForcedThinkingEffort,
  resolveThinkingEffortForModel,
  resolveThinkingKeep,
} from '@moonshot-ai/core/llm/thinking';
import type { LlmModelSpec } from '@moonshot-ai/core/llm/request';
import { ProviderCatalogService } from '#/provider-catalog/providerCatalogService';

const registry = new ProviderCatalogService();

function spec(input: {
  readonly capabilities?: readonly string[];
  readonly supportEfforts?: readonly string[];
  readonly defaultEffort?: string;
  readonly alwaysThinking?: boolean;
  readonly adaptiveThinking?: boolean;
}): LlmModelSpec {
  const declared = new Set(input.capabilities ?? []);
  return {
    provider: "test",
    name: "test",
    capability: {
      image_in: declared.has("image_in"),
      video_in: declared.has("video_in"),
      audio_in: declared.has("audio_in"),
      thinking: declared.has("thinking") || declared.has("always_thinking"),
      tool_use: declared.has("tool_use"),
    },
    thinking: {
      supportEfforts: input.supportEfforts,
      defaultEffort: input.defaultEffort,
      alwaysThinking: input.alwaysThinking,
      adaptiveThinking: input.adaptiveThinking,
    },
  };
}

describe('registry-driven vendor verdicts', () => {
  it('drivesThinkingThroughTraits: trait-driven vendors only, no string branches', () => {
    expect(drivesThinkingThroughTraits('kimi')).toBe(true);
    expect(drivesThinkingThroughTraits('openai')).toBe(false);
    expect(drivesThinkingThroughTraits('anthropic')).toBe(false);
    expect(drivesThinkingThroughTraits('never-registered')).toBe(false);
    expect(drivesThinkingThroughTraits(undefined)).toBe(false);
  });

  it('requiresStrictThinkingValidation: only the strict-validation thinking driver', () => {
    expect(requiresStrictThinkingValidation(registry, 'openai', 'kimi')).toBe(true);
    expect(requiresStrictThinkingValidation(registry, 'anthropic', 'kimi')).toBe(false);
    expect(requiresStrictThinkingValidation(registry, 'openai', 'openai')).toBe(false);
    expect(requiresStrictThinkingValidation(registry, 'openai', undefined)).toBe(false);
    expect(requiresStrictThinkingValidation(registry, 'anthropic', 'anthropic')).toBe(false);
  });
});

describe('resolveDefaultThinkingEffort', () => {
  const declared = spec({ capabilities: ['thinking'], supportEfforts: ['low', 'medium', 'high', 'max'], defaultEffort: 'high' });
  const undeclared = spec({ capabilities: ['thinking'], supportEfforts: ['low', 'medium', 'high'] });
  const always = spec({ capabilities: ['always_thinking'], alwaysThinking: true, supportEfforts: ['low', 'high'], defaultEffort: 'high' });

  it('uses the configured effort only for the default model', () => {
    expect(resolveDefaultThinkingEffort({ effort: 'max' }, declared, true)).toBe('max');
    expect(resolveDefaultThinkingEffort({ effort: ' Low ' }, declared, true)).toBe('low');
    expect(resolveDefaultThinkingEffort({ effort: 'max' }, declared, false)).toBe('high');
    expect(resolveDefaultThinkingEffort({ effort: 'max' }, undeclared, false)).toBe('medium');
  });

  it('falls back to the model default when the default model does not declare the configured effort', () => {
    expect(resolveDefaultThinkingEffort({ effort: 'max' }, undeclared, true)).toBe('medium');
    expect(resolveDefaultThinkingEffort({ effort: 'on' }, declared, true)).toBe('high');
  });

  it('passes the configured effort through for a default model that declares no effort levels', () => {
    expect(resolveDefaultThinkingEffort({ effort: 'high' }, spec({ capabilities: ['thinking'] }), true)).toBe('high');
    expect(resolveDefaultThinkingEffort({ effort: 'high' }, spec({}), true)).toBe('high');
    expect(resolveDefaultThinkingEffort({ effort: 'on' }, spec({ capabilities: ['thinking'] }), true)).toBe('on');
    expect(resolveDefaultThinkingEffort({ effort: 'high' }, spec({ capabilities: ['thinking'] }), false)).toBe('on');
    expect(resolveDefaultThinkingEffort({ effort: 'high' }, spec({}), false)).toBe('off');
    expect(resolveDefaultThinkingEffort(undefined, spec({}), true)).toBe('off');
  });

  it('uses the model default when nothing is configured', () => {
    expect(resolveDefaultThinkingEffort(undefined, declared, true)).toBe('high');
    expect(resolveDefaultThinkingEffort({ enabled: true }, undeclared, true)).toBe('medium');
  });

  it('turns thinking off only for the default model and never for an always-thinking model', () => {
    expect(resolveDefaultThinkingEffort({ enabled: false, effort: 'max' }, declared, true)).toBe('off');
    expect(resolveDefaultThinkingEffort({ effort: 'off' }, declared, true)).toBe('off');
    expect(resolveDefaultThinkingEffort({ enabled: false }, declared, false)).toBe('high');
    expect(resolveDefaultThinkingEffort({ enabled: false, effort: 'low' }, always, true)).toBe('low');
    expect(resolveDefaultThinkingEffort({ enabled: false }, always, true)).toBe('high');
    expect(resolveDefaultThinkingEffort({ effort: 'off' }, always, true)).toBe('high');
  });
});

describe('defaultThinkingConfigFor', () => {
  it.each([
    ['off', { enabled: false }],
    ['on', { enabled: true }],
    ['low', { enabled: true, effort: 'low' }],
    ['high', { enabled: true, effort: 'high' }],
    ['max', { enabled: true, effort: 'max' }],
  ] as const)('maps %s → %o without model efforts', (effort, expected) => {
    expect(defaultThinkingConfigFor(effort, undefined)).toEqual(expected);
  });

  it.each([
    ['low', { enabled: true, effort: 'low' }],
    ['high', { enabled: true, effort: 'high' }],
    ['max', { enabled: true, effort: 'high' }],
    ['ultra', { enabled: true, effort: 'ultra' }],
  ] as const)('maps %s → %o for [low, high, max] without a default', (effort, expected) => {
    expect(defaultThinkingConfigFor(effort, spec({ capabilities: ['thinking'], supportEfforts: ['low', 'high', 'max'] }))).toEqual(
      expected,
    );
  });

  it('treats a single declared level as the top tier', () => {
    expect(defaultThinkingConfigFor('max', spec({ capabilities: ['thinking'], supportEfforts: ['max'] }))).toEqual({ enabled: true });
  });

  it.each([
    ['low', { enabled: true, effort: 'low' }],
    ['high', { enabled: true, effort: 'high' }],
    ['max', { enabled: true, effort: 'high' }],
  ] as const)('maps %s → %o for [low, high, max] with default high', (effort, expected) => {
    expect(
      defaultThinkingConfigFor(effort, spec({
        capabilities: ['thinking'],
        supportEfforts: ['low', 'high', 'max'],
        defaultEffort: 'high',
      })),
    ).toEqual(expected);
  });

  it('persists the top tier when the delivered default is the top tier', () => {
    expect(
      defaultThinkingConfigFor('max', spec({
        capabilities: ['thinking'],
        supportEfforts: ['low', 'high', 'max'],
        defaultEffort: 'max',
      })),
    ).toEqual({ enabled: true, effort: 'max' });
  });

  it('saves the delivered default instead of a non-top pick above it', () => {
    expect(
      defaultThinkingConfigFor('high', spec({
        capabilities: ['thinking'],
        supportEfforts: ['low', 'high', 'max'],
        defaultEffort: 'low',
      })),
    ).toEqual({ enabled: true, effort: 'low' });
  });

  it('falls back to the top-tier rule when the declared default is not a listed level', () => {
    expect(
      defaultThinkingConfigFor('max', spec({
        capabilities: ['thinking'],
        supportEfforts: ['low', 'high', 'max'],
        defaultEffort: 'ultra',
      })),
    ).toEqual({ enabled: true, effort: 'high' });
  });

  it.each([
    ['low', { enabled: true, effort: 'low' }],
    ['medium', { enabled: true, effort: 'medium' }],
    ['high', { enabled: true, effort: 'high' }],
    ['xhigh', { enabled: true, effort: 'high' }],
    ['max', { enabled: true, effort: 'high' }],
  ] as const)(
    'maps %s → %o for [low, medium, high, xhigh, max] with default high',
    (effort, expected) => {
      expect(
        defaultThinkingConfigFor(effort, spec({
          capabilities: ['thinking'],
          supportEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
          defaultEffort: 'high',
        })),
      ).toEqual(expected);
    },
  );
});

describe('resolveThinkingEffortForModel', () => {
  const thinkingModel = spec({
    capabilities: ['thinking'],
    supportEfforts: ['low', 'medium', 'high'],
    defaultEffort: 'high',
  });

  it('prefers the normalized request, then config, then the model default', () => {
    expect(resolveThinkingEffortForModel('HIGH', undefined, thinkingModel, true)).toBe('high');
    expect(resolveThinkingEffortForModel(undefined, { effort: 'low' }, thinkingModel, true)).toBe('low');
    expect(resolveThinkingEffortForModel(undefined, undefined, thinkingModel, true)).toBe('high');
    expect(resolveThinkingEffortForModel(undefined, { enabled: false }, thinkingModel, true)).toBe('off');
  });

  it('picks the middle effort when the model declares no default', () => {
    expect(
      defaultThinkingEffortForModel(spec({ capabilities: ['thinking'], supportEfforts: ['low', 'medium', 'high'] })),
    ).toBe('medium');
    expect(defaultThinkingEffortForModel(spec({ capabilities: ['thinking'] }))).toBe('on');
    expect(defaultThinkingEffortForModel(undefined)).toBe('off');
  });

  it('normalizes unknown efforts back to the model default under kimi semantics', () => {
    expect(resolveThinkingEffortForModel('extreme', undefined, thinkingModel, true)).toBe('high');
    expect(resolveThinkingEffortForModel('extreme', undefined, thinkingModel, false)).toBe('extreme');
    expect(resolveThinkingEffortForModel('on', undefined, thinkingModel, true)).toBe('high');
  });

  it('keeps always-thinking models on under kimi semantics', () => {
    const always = spec({
      capabilities: ['always_thinking'],
      alwaysThinking: true,
      supportEfforts: ['low', 'high'],
      defaultEffort: 'low',
    });
    expect(resolveThinkingEffortForModel('off', undefined, always, true)).toBe('low');
    expect(resolveThinkingEffortForModel('off', undefined, thinkingModel, true)).toBe('off');
  });

  it('modelSupportsThinkingEffort validates against the declared effort list', () => {
    expect(modelSupportsThinkingEffort('high', thinkingModel, true)).toBe(true);
    expect(modelSupportsThinkingEffort('extreme', thinkingModel, true)).toBe(false);
    expect(modelSupportsThinkingEffort('off', thinkingModel, true)).toBe(true);
    expect(modelSupportsThinkingEffort('extreme', thinkingModel, false)).toBe(true);
  });

  it('declaredDefaultEffortForModel returns the declared default only when the model lists it', () => {
    expect(declaredDefaultEffortForModel(thinkingModel)).toBe('high');
    expect(
      declaredDefaultEffortForModel(spec({
        capabilities: ['thinking'],
        supportEfforts: ['low', 'medium'],
        defaultEffort: 'high',
      })),
    ).toBeUndefined();
    expect(
      declaredDefaultEffortForModel(spec({ capabilities: ['thinking'], supportEfforts: ['low'] })),
    ).toBeUndefined();
    expect(
      declaredDefaultEffortForModel(spec({ supportEfforts: ['max'], defaultEffort: 'max' })),
    ).toBeUndefined();
    expect(declaredDefaultEffortForModel(undefined)).toBeUndefined();
  });
});

describe('resolveForcedThinkingEffort', () => {
  it('applies the forced effort only for trait-driven vendors with thinking on', () => {
    expect(resolveForcedThinkingEffort('low', 'high', true)).toBe('low');
    expect(resolveForcedThinkingEffort('low', 'off', true)).toBeUndefined();
    expect(resolveForcedThinkingEffort('low', 'high', false)).toBeUndefined();
    expect(resolveForcedThinkingEffort(undefined, 'high', true)).toBeUndefined();
  });
});

describe('resolveThinkingKeep', () => {
  it('never keeps when thinking is off', () => {
    expect(resolveThinkingKeep('all', 'all', 'off')).toBeUndefined();
  });

  it('honors explicit off-values as a specified disable', () => {
    expect(resolveThinkingKeep('off', undefined, 'on')).toBeUndefined();
    expect(resolveThinkingKeep('0', 'all', 'on')).toBeUndefined();
    expect(resolveThinkingKeep(undefined, 'none', 'on')).toBeUndefined();
  });

  it('env wins over config; the default is all', () => {
    expect(resolveThinkingKeep('summary', 'all', 'on')).toBe('summary');
    expect(resolveThinkingKeep(undefined, 'summary', 'on')).toBe('summary');
    expect(resolveThinkingKeep(undefined, undefined, 'on')).toBe('all');
  });
});
