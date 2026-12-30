import type { AgentHandle, Klient } from '@moonshot-ai/klient';

export async function bindListedDefaultModel(klient: Klient, agent: AgentHandle): Promise<void> {
  const { value } = await klient.global.config.inspect<string>('defaultModel');
  if (value === undefined) return;
  const models = await klient.global.kosong.listModels();
  if (models.some((item) => item.model === value)) await agent.setModel(value);
}

export interface ModelSearch {
  readonly found: boolean;
  readonly hasModels: boolean;
  readonly missingKey?: string;
}

export async function findUsableModel(klient: Klient): Promise<ModelSearch> {
  const { value } = await klient.global.config.inspect<string>('defaultModel');
  const models = await klient.global.kosong.listModels();
  if (models.some((item) => item.model === value)) return { found: false, hasModels: true };
  let missingKey: string | undefined;
  const signedOutProviders = new Set<string>();
  for (const { model, provider } of models) {
    if (signedOutProviders.has(provider)) continue;
    try {
      await klient.global.auth.ensureReady(model);
      return { found: true, hasModels: true };
    } catch (error) {
      if (error instanceof Error && error.name === 'AuthCredentialEnvMissingError') missingKey ??= error.message;
      if (isMissingCredential(error)) signedOutProviders.add(provider);
    }
  }
  return { found: false, hasModels: models.length > 0, missingKey };
}

function isMissingCredential(error: unknown): boolean {
  const { code, name } = (error ?? {}) as { readonly code?: unknown; readonly name?: unknown };
  return code === 'auth.token_missing' || name === 'AuthCredentialEnvMissingError';
}

export interface UnavailableModel {
  readonly id: string;
  readonly alternatives: boolean;
}

export function unavailableModelMessage({ id, alternatives }: UnavailableModel): string {
  if (id === '') {
    return alternatives
      ? 'No default model is available. Choose a model to continue.'
      : 'No models are available. Sign in or add a provider to continue.';
  }
  return alternatives
    ? `Model "${id}" is no longer available. Choose another model to continue.`
    : `Model "${id}" is no longer available, and there are no other models. Sign in or add a provider to continue.`;
}

export interface ReplacedModel {
  readonly from: string;
  readonly to: string;
}

export function replacedModelMessage({ from, to }: ReplacedModel): string {
  return `Model "${from}" is no longer offered by its provider. This session now uses "${to}", the replacement the provider chose.`;
}
