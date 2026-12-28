import { z } from 'zod';

import type { Protocol } from '#/features/providerCatalog/catalog/protocol/protocol';
import type { OAuthRef } from '../provider/provider';

export const modelUpgradeSchema = z.object({
  model: z.string().min(1),
  migrationMarkdown: z.string(),
  retirementAt: z.string().optional(),
});
export type ModelUpgrade = z.infer<typeof modelUpgradeSchema>;

export interface ModelOverride {
  maxContextSize?: number;
  maxInputSize?: number;
  maxOutputSize?: number;
  capabilities?: string[];
  displayName?: string;
  reasoningKey?: string;
  adaptiveThinking?: boolean;
  supportEfforts?: string[];
  defaultEffort?: string;
  offEffort?: string;
  fold?: boolean;
}

export interface ModelRecord {
  providerId?: string;

  baseUrl?: string;
  apiKey?: string;
  oauth?: OAuthRef;

  protocol?: Protocol;

  name?: string;
  aliases?: string[];

  provider?: string;
  model?: string;
  maxContextSize?: number;
  maxInputSize?: number;
  maxOutputSize?: number;
  capabilities?: string[];
  displayName?: string;
  reasoningKey?: string;
  adaptiveThinking?: boolean;
  betaApi?: boolean;
  supportEfforts?: string[];
  defaultEffort?: string;
  offEffort?: string;
  fold?: boolean;
  upgrade?: ModelUpgrade;

  overrides?: ModelOverride;

  [key: string]: unknown;
}

export type ModelsSection = Record<string, ModelRecord>;

export interface ModelsChangedEvent {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly changed: readonly string[];
}

export interface DefaultModelChangedEvent {
  readonly id: string | undefined;
}

