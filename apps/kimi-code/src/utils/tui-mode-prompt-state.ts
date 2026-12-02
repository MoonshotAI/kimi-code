import { z } from 'zod';

import { getTuiModePromptStateFile } from '#/utils/paths';
import { readJsonFile, writeJsonFileSync } from '#/utils/persistence';

const TuiModePromptStateSchema = z.object({
  version: z.literal(1),
  settledAt: z.string(),
});

export async function isTuiModePromptSettled(
  filePath: string = getTuiModePromptStateFile(),
): Promise<boolean> {
  try {
    const state = await readJsonFile(filePath, TuiModePromptStateSchema.optional(), undefined);
    return state !== undefined;
  } catch {
    return true;
  }
}

export function markTuiModePromptSettled(filePath: string = getTuiModePromptStateFile()): void {
  writeJsonFileSync(filePath, TuiModePromptStateSchema, {
    version: 1,
    settledAt: new Date().toISOString(),
  });
}
