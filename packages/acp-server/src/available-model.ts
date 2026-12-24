import type { AgentHandle, Klient } from '@moonshot-ai/klient';

type ModelList = Awaited<ReturnType<Klient['global']['kosong']['listModels']>>;

export interface ModelSwitch {
  readonly from: string;
  readonly to: string;
}

async function listedDefaultModel(klient: Klient, models: ModelList): Promise<string | undefined> {
  const { value } = await klient.global.config.inspect<string>('defaultModel');
  return models.some((item) => item.model === value) ? value : undefined;
}

export async function findUsableModel(klient: Klient): Promise<string | undefined> {
  const models = await klient.global.kosong.listModels();
  const preferred = await listedDefaultModel(klient, models);
  if (preferred !== undefined) return preferred;
  const triedProviders = new Set<string>();
  for (const { model, provider } of models) {
    if (triedProviders.has(provider)) continue;
    triedProviders.add(provider);
    try {
      await klient.global.auth.ensureReady(model);
      return model;
    } catch {
      continue;
    }
  }
  return undefined;
}

async function findReplacementModel(klient: Klient, models: ModelList, removed: string): Promise<string | undefined> {
  return (
    (await listedDefaultModel(klient, models)) ??
    models.find((item) => item.provider !== '' && removed.startsWith(`${item.provider}/`))?.model
  );
}

export async function switchFromRemovedModel(klient: Klient, agent: AgentHandle): Promise<ModelSwitch | undefined> {
  const from = await agent.getModel();
  if (from.length === 0) return undefined;
  const models = await klient.global.kosong.listModels();
  if (models.some((item) => item.model === from)) return undefined;
  const to = await findReplacementModel(klient, models, from);
  if (to === undefined || (await agent.getModel()) !== from) return undefined;
  await agent.setModel(to);
  return { from, to };
}
