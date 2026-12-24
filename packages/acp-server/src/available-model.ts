import type { AgentHandle, Klient } from '@moonshot-ai/klient';

export async function bindListedDefaultModel(klient: Klient, agent: AgentHandle): Promise<void> {
  const { value } = await klient.global.config.inspect<string>('defaultModel');
  if (value === undefined) return;
  const models = await klient.global.kosong.listModels();
  if (models.some((item) => item.model === value)) await agent.setModel(value);
}

export async function couldPickModel(klient: Klient): Promise<boolean> {
  const { value } = await klient.global.config.inspect<string>('defaultModel');
  const models = await klient.global.kosong.listModels();
  if (models.some((item) => item.model === value)) return false;
  const signedOutProviders = new Set<string>();
  for (const { model, provider } of models) {
    if (signedOutProviders.has(provider)) continue;
    try {
      await klient.global.auth.ensureReady(model);
      return true;
    } catch (error) {
      if (isMissingCredential(error)) signedOutProviders.add(provider);
    }
  }
  return false;
}

function isMissingCredential(error: unknown): boolean {
  const { code, name } = (error ?? {}) as { readonly code?: unknown; readonly name?: unknown };
  return code === 'auth.token_missing' || name === 'AuthCredentialEnvMissingError';
}

export function unavailableModelMessage(model: string): string {
  return model === ''
    ? 'No default model is available. Choose a model to continue.'
    : `Model "${model}" is no longer available. Choose another model to continue.`;
}
