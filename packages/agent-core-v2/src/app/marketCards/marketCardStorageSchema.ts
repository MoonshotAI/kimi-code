import { z } from 'zod';

const text = z.string().trim().min(1);
const timestamp = z.iso.datetime({ offset: true });
const adjustment = z.enum(['unadjusted', 'forward', 'backward']);
export const marketId = z.uuid();
export const bindingSchema = z.strictObject({
  securityCode: text,
  marketTimezone: text,
  currency: text,
  unit: text,
  adjustment,
  adapterId: text,
  dataSourceName: text,
  actualSource: text,
});
export const inputSchema = z.strictObject({
  securityCode: text,
  requestedDate: z.iso.date(),
  adjustment,
  title: text.optional(),
  idempotencyKey: text,
  sourceSessionId: text.optional(),
});
export const identitySchema = z.strictObject({
  schemaVersion: z.literal(1),
  cardId: marketId,
  workspaceId: text,
  title: text,
  createdAt: timestamp,
  creationKey: text,
  binding: bindingSchema,
  sourceSessionId: text.optional(),
});
export const runSchema = z
  .strictObject({
    runId: marketId,
    idempotencyKey: text,
    requestedDate: z.iso.date(),
    startedAt: timestamp,
    finishedAt: timestamp.optional(),
    state: z.enum(['running', 'success', 'empty', 'invalid', 'error', 'interrupted']),
    queryParameters: z.record(z.string(), z.json()),
    pluginToolCallId: text.optional(),
    providerRequestId: text.optional(),
    error: text.optional(),
  })
  .refine(
    (run) =>
      (run.state === 'running') === (run.finishedAt === undefined) &&
      (!['invalid', 'error', 'interrupted'].includes(run.state) || Boolean(run.error))
  );
export const quoteSchema = z.strictObject({
  securityCode: text,
  tradeDate: z.iso.date(),
  close: z
    .string()
    .regex(/^\d+(?:\.\d+)?$/u)
    .regex(/[1-9]/u),
  currency: text,
  unit: text,
  adjustment,
  actualSource: text,
  finalized: z.literal(true),
});
const digest = z.hash('sha256');
export const admissionRecordSchema = z.strictObject({
  schemaVersion: z.literal(1),
  workspaceId: text,
  cardId: marketId,
  runId: marketId,
  key: text,
  requestDigest: digest,
});
export const artifactKinds = ['raw', 'table', 'response'] as const;
export const artifactKind = z.enum(artifactKinds);
const artifactRef = z.strictObject({
  fileName: z
    .string()
    .regex(/^[^/\\:\p{C}]+$/u)
    .min(1),
  mimeType: text,
  digest,
});
export const manifestSchema = z.strictObject({
  run: runSchema,
  quote: quoteSchema.optional(),
  artifacts: z.partialRecord(artifactKind, artifactRef),
});
export const runRef = z.strictObject({
  runId: marketId,
  publication: marketId.optional(),
  requestDigest: digest.optional(),
  digest,
});
export const revisionSchema = z.strictObject({
  revision: z.number().int().positive(),
  cardId: marketId,
  identityDigest: digest,
  attempt: runRef.optional(),
  success: runRef.optional(),
});
export type Revision = z.infer<typeof revisionSchema>;
export type RunRef = z.infer<typeof runRef>;
export type Manifest = z.infer<typeof manifestSchema>;
