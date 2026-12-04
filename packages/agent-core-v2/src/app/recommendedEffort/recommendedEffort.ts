import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { isManagedKimiCodeBaseUrl } from '@moonshot-ai/kimi-code-oauth';
import { z } from 'zod';

export const RECOMMENDED_EFFORT_CONFIG_NAME = 'recommended_effort';
export const RECOMMENDED_EFFORT_STATE_FILE_NAME = 'recommended-effort-state.json';

export interface RecommendedEffortEntry {
  readonly version: number;
  readonly recommended_default_effort: string;
}

export type RecommendedEffortConfig = Readonly<Record<string, RecommendedEffortEntry>>;

const recommendedEffortEntrySchema = z.object({
  version: z.number().int().min(0),
  recommended_default_effort: z.string(),
});

export function parseRecommendedEffortConfig(raw: unknown): RecommendedEffortConfig | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const config: Record<string, RecommendedEffortEntry> = {};
  for (const [model, entry] of Object.entries(raw)) {
    const parsed = recommendedEffortEntrySchema.safeParse(entry);
    if (parsed.success) config[model] = parsed.data;
  }
  return config;
}

const recommendedEffortResponseSchema = z.object({
  name: z.literal(RECOMMENDED_EFFORT_CONFIG_NAME),
  config: z.unknown(),
});

export function parseRecommendedEffortResponse(response: unknown): RecommendedEffortConfig | undefined {
  const parsed = recommendedEffortResponseSchema.safeParse(response);
  return parsed.success ? parseRecommendedEffortConfig(parsed.data.config) : undefined;
}

const recommendedEffortStateSchema = z.record(
  z.string(),
  z.object({
    version: z.number().int().min(0),
    applied_at: z.string(),
  }),
);

export type RecommendedEffortState = z.infer<typeof recommendedEffortStateSchema>;

export async function readRecommendedEffortState(filePath: string): Promise<RecommendedEffortState> {
  try {
    const parsed = recommendedEffortStateSchema.safeParse(JSON.parse(await readFile(filePath, 'utf8')));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

export async function writeRecommendedEffortState(
  filePath: string,
  state: RecommendedEffortState,
): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
}

interface RecommendedEffortModelEntry {
  readonly provider?: string;
  readonly model?: string;
  readonly baseUrl?: string;
  readonly supportEfforts?: readonly string[];
  readonly overrides?: { readonly supportEfforts?: readonly string[] };
}

export interface RecommendedEffortConfigSnapshot {
  readonly thinking?: { readonly enabled?: boolean; readonly effort?: string };
  readonly defaultModel?: string;
  readonly models?: Readonly<Record<string, RecommendedEffortModelEntry>>;
  readonly providers?: Readonly<Record<string, { readonly baseUrl?: string } | undefined>>;
}

export interface RecommendedEffortAppliedEvent {
  readonly model: string;
  readonly version: number;
  readonly effort: string;
  readonly previous_effort?: string;
}

export interface ApplyRecommendedEffortDeps {
  readonly fetchConfig: () => Promise<RecommendedEffortConfig | undefined>;
  readonly getConfig: () => Promise<RecommendedEffortConfigSnapshot>;
  readonly setThinkingEffort: (effort: string) => Promise<unknown>;
  readonly track: (event: RecommendedEffortAppliedEvent) => void;
  readonly stateFile: string;
  readonly now?: () => Date;
}

function eligibleModelEntry(config: RecommendedEffortConfigSnapshot): RecommendedEffortModelEntry | undefined {
  if (config.thinking?.enabled === false) return undefined;
  const alias = config.defaultModel;
  if (alias === undefined) return undefined;
  const entry = config.models?.[alias];
  if (entry === undefined) return undefined;
  const baseUrl = entry.baseUrl ?? (entry.provider === undefined ? undefined : config.providers?.[entry.provider]?.baseUrl);
  return isManagedKimiCodeBaseUrl(baseUrl) ? entry : undefined;
}

export async function applyRecommendedEffort(deps: ApplyRecommendedEffortDeps): Promise<void> {
  try {
    if (eligibleModelEntry(await deps.getConfig()) === undefined) return;
    const cloud = await deps.fetchConfig();
    if (cloud === undefined) return;

    const config = await deps.getConfig();
    const modelEntry = eligibleModelEntry(config);
    if (modelEntry?.model === undefined) return;
    const campaign = cloud[modelEntry.model];
    if (campaign === undefined) return;
    const supportEfforts = modelEntry.overrides?.supportEfforts ?? modelEntry.supportEfforts;
    if (!supportEfforts?.includes(campaign.recommended_default_effort)) return;

    const state = await readRecommendedEffortState(deps.stateFile);
    const applied = state[modelEntry.model];
    if (applied !== undefined && campaign.version <= applied.version) return;

    const previousEffort = config.thinking?.effort;
    if (previousEffort !== campaign.recommended_default_effort) {
      await deps.setThinkingEffort(campaign.recommended_default_effort);
    }
    await writeRecommendedEffortState(deps.stateFile, {
      ...state,
      [modelEntry.model]: {
        version: campaign.version,
        applied_at: (deps.now?.() ?? new Date()).toISOString(),
      },
    });
    deps.track({
      model: modelEntry.model,
      version: campaign.version,
      effort: campaign.recommended_default_effort,
      ...(previousEffort === undefined ? {} : { previous_effort: previousEffort }),
    });
  } catch {
  }
}
