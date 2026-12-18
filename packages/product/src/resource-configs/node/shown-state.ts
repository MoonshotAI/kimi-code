import { join } from 'node:path';

import { z } from 'zod';

import { readJsonFile, writeJsonFile } from '#/shared/node/json-file';
import type { ResourceConfigDefinition } from '../common/definition';
import type { ResourceConfigShownState } from '../common/rules';

const shownRecordSchema = z.object({ lastShownAt: z.string().min(1) }).strict();

const shownStateSchema = z.preprocess(
  (value) => {
    if (typeof value !== 'object' || value === null) return value;
    const shown = (value as { shown?: unknown }).shown;
    if (typeof shown !== 'object' || shown === null) {
      return { ...(value as Record<string, unknown>), shown: {} };
    }
    const normalized: Record<string, { lastShownAt: string }> = {};
    for (const [id, record] of Object.entries(shown)) {
      if (id.length === 0 || typeof record !== 'object' || record === null) continue;
      const lastShownAt = (record as { lastShownAt?: unknown }).lastShownAt;
      if (typeof lastShownAt !== 'string' || Number.isNaN(Date.parse(lastShownAt))) continue;
      normalized[id] = { lastShownAt };
    }
    return { ...(value as Record<string, unknown>), shown: normalized };
  },
  z
    .object({
      version: z.literal(1),
      shown: z.record(z.string().min(1), shownRecordSchema),
    })
    .strict(),
);

export function emptyResourceConfigShownState(): ResourceConfigShownState {
  return { version: 1, shown: {} };
}

export function resourceConfigShownStateFile(
  definition: Pick<ResourceConfigDefinition<unknown>, 'name' | 'client'>,
  cacheDir: string,
): string {
  return join(cacheDir, 'resource-configs', definition.client, `${definition.name}.json`);
}

export async function readResourceConfigShownState(file: string): Promise<ResourceConfigShownState> {
  try {
    return (await readJsonFile(file, shownStateSchema)) ?? emptyResourceConfigShownState();
  } catch {
    return emptyResourceConfigShownState();
  }
}

export async function writeResourceConfigShownState(
  file: string,
  state: ResourceConfigShownState,
): Promise<void> {
  await writeJsonFile(file, shownStateSchema, state);
}
