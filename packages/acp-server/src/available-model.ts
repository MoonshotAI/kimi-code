import type { AgentHandle, Klient } from '@moonshot-ai/klient';

import { projectModelCatalog } from './model-catalog';

type ModelList = Awaited<ReturnType<Klient['global']['kosong']['listModels']>>;

const KIMI_CODE_ALIAS_PREFIX = 'kimi-code/';

export interface ModelSwitch {
  readonly from: string;
  readonly to: string;
}

async function listedDefaultModel(klient: Klient, models: ModelList): Promise<ModelList[number] | undefined> {
  const { value } = await klient.global.config.inspect<string>('defaultModel');
  return models.find((item) => item.model === value);
}

export async function hasDefaultModel(klient: Klient): Promise<boolean> {
  return (await listedDefaultModel(klient, await klient.global.kosong.listModels())) !== undefined;
}

export async function* usableModels(klient: Klient): AsyncGenerator<string> {
  const models = await klient.global.kosong.listModels();
  const preferred = await listedDefaultModel(klient, models);
  if (preferred !== undefined) {
    yield preferred.model;
    return;
  }
  const signedOutProviders = new Set<string>();
  for (const { model, provider } of models) {
    if (signedOutProviders.has(provider)) continue;
    try {
      await klient.global.auth.ensureReady(model);
    } catch (error) {
      if (isMissingCredential(error)) signedOutProviders.add(provider);
      continue;
    }
    yield model;
  }
}

function isMissingCredential(error: unknown): boolean {
  const { code, name } = (error ?? {}) as { readonly code?: unknown; readonly name?: unknown };
  return code === 'auth.token_missing' || name === 'AuthCredentialEnvMissingError';
}

async function* replacementModels(klient: Klient, models: ModelList, removed: string): AsyncGenerator<string> {
  const siblings = models.filter(({ provider }) => {
    const prefix = provider.replace(/^managed:/, '');
    return prefix !== '' && removed.startsWith(`${prefix}/`);
  });
  const preferred = await listedDefaultModel(klient, models);
  if (preferred !== undefined && siblings.includes(preferred)) yield preferred.model;
  for (const item of siblings) {
    if (item !== preferred) yield item.model;
  }
  const signedOut = siblings.length === 0 && removed.startsWith(KIMI_CODE_ALIAS_PREFIX);
  if (preferred === undefined || siblings.includes(preferred) || signedOut) return;
  try {
    await klient.global.auth.ensureReady(preferred.model);
  } catch {
    return;
  }
  yield preferred.model;
}

export async function bindFirst(agent: AgentHandle, candidates: AsyncIterable<string>): Promise<string | undefined> {
  let failure: { readonly error: unknown } | undefined;
  for await (const model of candidates) {
    try {
      await agent.setModel(model);
      return model;
    } catch (error) {
      failure ??= { error };
    }
  }
  if (failure !== undefined) throw failure.error;
  return undefined;
}

export async function switchFromRemovedModel(klient: Klient, agent: AgentHandle): Promise<ModelSwitch | undefined> {
  const from = await agent.getModel();
  if (from.length === 0) return undefined;
  const models = await klient.global.kosong.listModels();
  if (models.some((item) => item.model === from)) return undefined;
  const to = await bindFirst(agent, replacementModels(klient, models, from));
  if (to === undefined) return undefined;
  await useSupportedThinking(agent, models, to);
  return { from, to };
}

async function useSupportedThinking(agent: AgentHandle, models: ModelList, model: string): Promise<void> {
  const entry = projectModelCatalog(models).find((item) => item.id === model);
  const level = await agent.getThinking();
  if (entry === undefined || level === 'off') return;
  if (!entry.thinkingSupported) {
    await agent.setThinking('off');
    return;
  }
  if (!(entry.supportEfforts ?? ['on']).includes(level)) await agent.setThinking(entry.defaultThinkingEffort);
}
