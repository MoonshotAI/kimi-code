import { z } from 'zod';

import type { ConfigChangedEvent, ConfigDiagnostic } from '@moonshot-ai/agent-core-v2/app/config/config';
import type { ModelsChangedEvent } from '@moonshot-ai/agent-core-v2/features/providerCatalog/catalog/model/model';
import type { ProvidersChangedEvent } from '@moonshot-ai/agent-core-v2/features/providerCatalog/catalog/provider/provider';
import type { ReloadSummary } from '@moonshot-ai/agent-core-v2/features/plugin/app/types';
import type { IProviderDiscoveryService, RetiredModel } from '@moonshot-ai/agent-core-v2/features/providerCatalog/config/discovery';

import { allowMissing, stringDeltaSchema } from '../helpers.js';
import { configDiagnosticSchema } from './config.js';
import { refreshProviderModelsResponseSchema } from './providerDiscovery.js';
import type { EventRegistration } from '../types.js';

export interface SessionArchivedPayload {
  readonly sessionId: string;
}

export interface SessionRestoredPayload {
  readonly sessionId: string;
}

export interface SessionMetaUpdatedPayload {
  readonly agentId: string;
  readonly sessionId: string;
  readonly title?: string;
  readonly patch: {
    readonly title?: string;
    readonly isCustomTitle?: boolean;
    readonly lastPrompt?: string;
  };
}

export type CatalogChangedPayload = Awaited<
  ReturnType<IProviderDiscoveryService['refreshProviderModels']>
>;

export interface KlientEventPayloads {
  'config.changed': ConfigChangedEvent;
  'config.sectionChanged': ConfigChangedEvent;
  'config.diagnosticsChanged': readonly ConfigDiagnostic[];
  'kosong.providers.changed': ProvidersChangedEvent;
  'kosong.models.changed': ModelsChangedEvent;
  'kosong.model.retired': RetiredModel;
  'plugins.reloaded': ReloadSummary;
  'session.archived': SessionArchivedPayload;
  'session.restored': SessionRestoredPayload;
  'session.metaUpdated': SessionMetaUpdatedPayload;
  'kosong.changed': CatalogChangedPayload;
}

export type KlientEventName = keyof KlientEventPayloads;

const configChangedSchema = z.object({
  domain: z.string(),
  source: z.enum(['load', 'reload', 'set']),
  value: allowMissing(z.unknown()),
  previousValue: allowMissing(z.unknown()),
});

const reloadSummarySchema = z.object({
  added: z.array(z.string()),
  removed: z.array(z.string()),
  errors: z.array(z.object({ id: z.string(), message: z.string() })),
});

const sessionMetaUpdatedSchema = z.object({
  agentId: z.string(),
  sessionId: z.string(),
  title: z.string().optional(),
  patch: z.object({
    title: z.string().optional(),
    isCustomTitle: z.boolean().optional(),
    lastPrompt: z.string().optional(),
  }),
}) satisfies z.ZodType<SessionMetaUpdatedPayload>;

export const catalogChangedSchema = refreshProviderModelsResponseSchema;

export const globalEvents = {
  'config.changed': {
    kind: 'emitter',
    service: 'configService',
    event: 'onDidChangeConfiguration',
    schema: configChangedSchema,
  },
  'config.sectionChanged': {
    kind: 'emitter',
    service: 'configService',
    event: 'onDidSectionChange',
    schema: configChangedSchema,
  },
  'config.diagnosticsChanged': {
    kind: 'emitter',
    service: 'configService',
    event: 'onDidChangeDiagnostics',
    schema: z.array(configDiagnosticSchema),
  },
  'kosong.providers.changed': {
    kind: 'emitter',
    service: 'providerService',
    event: 'onDidChangeProviders',
    schema: stringDeltaSchema,
  },
  'kosong.models.changed': {
    kind: 'emitter',
    service: 'modelService',
    event: 'onDidChangeModels',
    schema: stringDeltaSchema,
  },
  'kosong.model.retired': {
    kind: 'emitter',
    service: 'providerDiscovery',
    event: 'onDidRetireModel',
    schema: z.object({ from: z.string(), to: z.string(), fromDisplayName: z.string() }),
  },
  'plugins.reloaded': {
    kind: 'emitter',
    service: 'pluginService',
    event: 'onDidReload',
    schema: reloadSummarySchema,
  },
  'session.archived': {
    kind: 'bus',
    type: 'event.session.archived',
    schema: z.object({ sessionId: z.string() }),
  },
  'session.restored': {
    kind: 'bus',
    type: 'event.session.restored',
    schema: z.object({ sessionId: z.string() }),
  },
  'session.metaUpdated': {
    kind: 'bus',
    type: 'session.meta.updated',
    schema: sessionMetaUpdatedSchema,
  },
  'kosong.changed': {
    kind: 'bus',
    type: 'event.model_catalog.changed',
    schema: catalogChangedSchema,
  },
} satisfies Record<KlientEventName, EventRegistration>;
