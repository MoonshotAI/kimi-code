import {
  sessionAgentConfigPartialSchema,
  sessionWarningSchema,
  sessionWarningsResponseSchema,
  updateSessionProfileRequestSchema as engineUpdateSessionProfileRequestSchema,
} from '@moonshot-ai/agent-core-v2/app/sessionLegacy/sessionProtocol';
import { isoDateTimeSchema } from '@moonshot-ai/agent-core-v2/_base/utils/isoDateTime';
import { z } from 'zod';

import { ErrorCode } from './error-codes';
import { goalSnapshotSchema } from './goal';
import { workspaceIdSchema } from './workspace';
import { pendingInteractionSchema } from './interaction';
import { cursorQuerySchema, pageResponseSchema } from './pagination';
import { booleanQueryParam } from './query-params';
import {
  creationOnlyProfileSchema,
  sessionActivitySchema,
  sessionChildCreateSchema,
  sessionCreateSchema,
  sessionForkSchema,
  sessionSchema,
} from './session';

export { sessionWarningSchema, sessionWarningsResponseSchema };
export type {
  SessionWarning,
  SessionWarningsResponse,
} from '@moonshot-ai/agent-core-v2/app/sessionLegacy/sessionProtocol';

export const updateSessionProfileRequestSchema = engineUpdateSessionProfileRequestSchema
  .extend({
    agent_config: sessionAgentConfigPartialSchema
      .extend({ profile: creationOnlyProfileSchema })
      .optional(),
  })
  .strict();
export type UpdateSessionProfileRequest = z.infer<typeof updateSessionProfileRequestSchema>;

export const createSessionRequestSchema = sessionCreateSchema.strict();
export type CreateSessionRequest = z.infer<typeof createSessionRequestSchema>;

export const createSessionResponseSchema = sessionSchema;
export type CreateSessionResponse = z.infer<typeof createSessionResponseSchema>;

const repeatedParam = <T extends z.ZodTypeAny>(item: T) =>
  z.union([item, z.array(item).min(1)]).optional();

export const sessionsSortSchema = z.enum([
  'updated_at_desc',
  'updated_at_asc',
  'created_at_desc',
]);
export type SessionsSort = z.infer<typeof sessionsSortSchema>;

export const sessionsViewSchema = z.enum(['flat', 'by_workspace']);
export type SessionsView = z.infer<typeof sessionsViewSchema>;

export const sessionsArchivedFilterSchema = z.enum(['false', 'true', 'all']);
export type SessionsArchivedFilter = z.infer<typeof sessionsArchivedFilterSchema>;

const KNOWN_INCLUDE_DOMAINS = new Set(['git']);
const KNOWN_FIELDS = new Set(['id', 'archived']);
export const IDS_PROJECTION_PAGE_SIZE_MAX = 10000;
export const FULL_PAGE_SIZE_MAX = 100;
export const SESSIONS_BATCH_IDS_MAX = 5000;

export function parseSessionIncludeDomains(include: string | undefined): string[] {
  return (include ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

export function parseSessionFields(raw: string | undefined): string[] {
  return [
    ...new Set(
      (raw ?? '')
        .split(',')
        .map((value) => value.trim())
        .filter((value) => value.length > 0),
    ),
  ];
}

function isIdsProjection(fields: readonly string[]): boolean {
  return fields.length === 2 && fields.every((field) => KNOWN_FIELDS.has(field));
}

export const listSessionsQuerySchema = z
  .object({
    workspace_id: repeatedParam(z.string().min(1)),
    archived: sessionsArchivedFilterSchema.optional(),
    has_prompt: booleanQueryParam,
    busy: booleanQueryParam,
    activity: repeatedParam(sessionActivitySchema),
    updated_after: isoDateTimeSchema.optional(),
    updated_before: isoDateTimeSchema.optional(),
    sort: sessionsSortSchema.optional(),
    view: sessionsViewSchema.optional(),
    group_page_size: z.coerce.number().int().min(1).max(IDS_PROJECTION_PAGE_SIZE_MAX).optional(),
    include: z.string().optional(),
    fields: z.string().optional(),
    page_size: z.coerce.number().int().min(1).max(IDS_PROJECTION_PAGE_SIZE_MAX).optional(),
    page_token: z.string().min(1).optional(),
    page: z.coerce.number().int().min(1).optional(),
    before_id: z.string().min(1).optional(),
    after_id: z.string().min(1).optional(),
    include_archive: booleanQueryParam,
    exclude_empty: booleanQueryParam,
    archived_only: booleanQueryParam,
    hosts: z.literal('include').optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.hosts !== 'include') {
      const workspaceIds =
        value.workspace_id === undefined
          ? []
          : typeof value.workspace_id === 'string'
            ? [value.workspace_id]
            : value.workspace_id;
      for (const id of workspaceIds) {
        const parsed = workspaceIdSchema.safeParse(id);
        if (!parsed.success) {
          ctx.addIssue({
            code: 'custom',
            message: parsed.error.issues[0]?.message ?? 'invalid workspace_id',
            path: ['workspace_id'],
            params: { code: ErrorCode.VALIDATION_FAILED },
          });
        }
      }
    }
    if (value.archived_only === true && value.include_archive === true) {
      ctx.addIssue({
        code: 'custom',
        message: 'archived_only and include_archive are mutually exclusive',
        path: ['archived_only'],
        params: { code: ErrorCode.VALIDATION_FAILED },
      });
    }
    const cursorParams = [
      value.page_token !== undefined ? 'page_token' : undefined,
      value.page !== undefined ? 'page' : undefined,
      value.before_id !== undefined ? 'before_id' : undefined,
      value.after_id !== undefined ? 'after_id' : undefined,
    ].filter((entry): entry is string => entry !== undefined);
    if (cursorParams.length > 1) {
      ctx.addIssue({
        code: 'custom',
        message: `${cursorParams.join(' and ')} are mutually exclusive`,
        path: [cursorParams[0]!],
        params: { code: ErrorCode.VALIDATION_FAILED },
      });
    }
    if (
      value.view === 'by_workspace' &&
      (value.before_id !== undefined || value.after_id !== undefined)
    ) {
      ctx.addIssue({
        code: 'custom',
        message: "before_id and after_id are not supported with view='by_workspace'",
        path: [value.before_id !== undefined ? 'before_id' : 'after_id'],
        params: { code: ErrorCode.VALIDATION_FAILED },
      });
    }
    for (const domain of parseSessionIncludeDomains(value.include)) {
      if (!KNOWN_INCLUDE_DOMAINS.has(domain)) {
        ctx.addIssue({
          code: 'custom',
          message: `unknown domain '${domain}'`,
          path: ['include'],
          params: { code: ErrorCode.VALIDATION_FAILED },
        });
      }
    }
    const fields = parseSessionFields(value.fields);
    for (const field of fields) {
      if (!KNOWN_FIELDS.has(field)) {
        ctx.addIssue({
          code: 'custom',
          message: `unknown field '${field}'`,
          path: ['fields'],
          params: { code: ErrorCode.VALIDATION_FAILED },
        });
      }
    }
    const projection = fields.length > 0 && fields.every((field) => KNOWN_FIELDS.has(field));
    if (projection && !isIdsProjection(fields)) {
      ctx.addIssue({
        code: 'custom',
        message: "unsupported fields projection; the only supported value is 'id,archived'",
        path: ['fields'],
        params: { code: ErrorCode.VALIDATION_FAILED },
      });
    }
    if (projection && parseSessionIncludeDomains(value.include).includes('git')) {
      ctx.addIssue({
        code: 'custom',
        message: 'include=git is not available with the ids projection',
        path: ['include'],
        params: { code: ErrorCode.VALIDATION_FAILED },
      });
    }
    const pageSizeMax = projection ? IDS_PROJECTION_PAGE_SIZE_MAX : FULL_PAGE_SIZE_MAX;
    if (value.page_size !== undefined && value.page_size > pageSizeMax) {
      ctx.addIssue({
        code: 'custom',
        message: projection
          ? `page_size must be at most ${IDS_PROJECTION_PAGE_SIZE_MAX}`
          : `page_size must be at most ${FULL_PAGE_SIZE_MAX} without the ids projection`,
        path: ['page_size'],
        params: { code: ErrorCode.VALIDATION_FAILED },
      });
    }
    if (value.group_page_size !== undefined) {
      if (value.view !== 'by_workspace') {
        ctx.addIssue({
          code: 'custom',
          message: "group_page_size requires view='by_workspace'",
          path: ['group_page_size'],
          params: { code: ErrorCode.VALIDATION_FAILED },
        });
      } else if (value.group_page_size > pageSizeMax) {
        ctx.addIssue({
          code: 'custom',
          message: projection
            ? `group_page_size must be at most ${IDS_PROJECTION_PAGE_SIZE_MAX}`
            : `group_page_size must be at most ${FULL_PAGE_SIZE_MAX} without the ids projection`,
          path: ['group_page_size'],
          params: { code: ErrorCode.VALIDATION_FAILED },
        });
      }
    }
  });
export type ListSessionsQuery = z.infer<typeof listSessionsQuerySchema>;

export const sessionIdProjectionSchema = z.object({
  id: z.string().min(1),
  archived: z.boolean(),
  host_id: z.string().optional(),
});
export type SessionIdProjection = z.infer<typeof sessionIdProjectionSchema>;

export const listSessionsFlatResponseSchema = z.object({
  items: z.array(z.union([sessionSchema, sessionIdProjectionSchema])),
  total: z.number().int().nonnegative(),
  has_more: z.boolean(),
  next_page_token: z.string().min(1).optional(),
  unavailable_hosts: z.array(z.string()).optional(),
});
export type ListSessionsFlatResponse = z.infer<typeof listSessionsFlatResponseSchema>;

export const sessionWorkspaceGroupSchema = z.object({
  workspace_id: z.string().min(1),
  sessions: z.array(z.union([sessionSchema, sessionIdProjectionSchema])),
  total: z.number().int().nonnegative(),
  host_id: z.string().optional(),
});
export type SessionWorkspaceGroup = z.infer<typeof sessionWorkspaceGroupSchema>;

export const listSessionsGroupedResponseSchema = z.object({
  groups: z.array(sessionWorkspaceGroupSchema),
  total: z.number().int().nonnegative(),
  has_more: z.boolean(),
  next_page_token: z.string().min(1).optional(),
  unavailable_hosts: z.array(z.string()).optional(),
});
export type ListSessionsGroupedResponse = z.infer<typeof listSessionsGroupedResponseSchema>;

export const listSessionsResponseSchema = z.union([
  listSessionsFlatResponseSchema,
  listSessionsGroupedResponseSchema,
]);
export type ListSessionsResponse = z.infer<typeof listSessionsResponseSchema>;

export const batchSessionsRequestSchema = z
  .object({ ids: z.array(z.string().min(1)).min(1) })
  .strict()
  .superRefine((value, ctx) => {
    if (new Set(value.ids).size > SESSIONS_BATCH_IDS_MAX) {
      ctx.addIssue({
        code: 'custom',
        message: `ids must contain at most ${SESSIONS_BATCH_IDS_MAX} unique entries`,
        path: ['ids'],
        params: { code: ErrorCode.VALIDATION_FAILED },
      });
    }
  });
export type BatchSessionsRequest = z.infer<typeof batchSessionsRequestSchema>;

export const batchSessionsResponseSchema = z.object({
  results: z.array(
    z.object({
      id: z.string(),
      ok: z.boolean(),
      error: z.object({ code: z.number().int(), message: z.string() }).optional(),
    }),
  ),
  succeeded: z.number().int(),
  failed: z.number().int(),
});
export type BatchSessionsResponse = z.infer<typeof batchSessionsResponseSchema>;

export const getSessionResponseSchema = sessionSchema;
export type GetSessionResponse = z.infer<typeof getSessionResponseSchema>;

export const getSessionProfileResponseSchema = sessionSchema;
export type GetSessionProfileResponse = z.infer<typeof getSessionProfileResponseSchema>;

export const MAX_SESSION_EXPORT_WEB_LOG_BYTES = 256 * 1024;

export const exportSessionParamsSchema = z.object({
  session_id: z.string().min(1),
});
export type ExportSessionParams = z.infer<typeof exportSessionParamsSchema>;

export const exportSessionRequestSchema = z
  .object({
    web_log: z
      .string()
      .refine((value) => fitsUtf8ByteLimit(value, MAX_SESSION_EXPORT_WEB_LOG_BYTES), {
        message: `web_log must not exceed ${MAX_SESSION_EXPORT_WEB_LOG_BYTES} UTF-8 bytes`,
      })
      .optional(),
    desktop: z.boolean().optional(),
  })
  .strict();
export type ExportSessionRequest = z.infer<typeof exportSessionRequestSchema>;

export const updateSessionProfileResponseSchema = sessionSchema;
export type UpdateSessionProfileResponse = z.infer<typeof updateSessionProfileResponseSchema>;

export const updateSessionMetaRequestSchema = updateSessionProfileRequestSchema;
export type UpdateSessionMetaRequest = UpdateSessionProfileRequest;

export const updateSessionMetaResponseSchema = updateSessionProfileResponseSchema;
export type UpdateSessionMetaResponse = UpdateSessionProfileResponse;

export const updateSessionRequestSchema = updateSessionProfileRequestSchema;
export type UpdateSessionRequest = z.infer<typeof updateSessionRequestSchema>;

export const updateSessionResponseSchema = sessionSchema;
export type UpdateSessionResponse = z.infer<typeof updateSessionResponseSchema>;

export type SessionAction =
  | 'fork'
  | 'compact'
  | 'undo'
  | 'cancel'
  | 'wait'
  | 'continue'
  | 'btw'
  | 'predict-prompt'
  | 'cancel-prompt-prediction'
  | 'clear-plan'
  | 'init'
  | 'restore'
  | 'archive'
  | 'delete'
  | 'reload'
  | 'move'
  | 'takeover';

export const forkSessionRequestSchema = sessionForkSchema.strict();
export type ForkSessionRequest = z.infer<typeof forkSessionRequestSchema>;

export const moveSessionRequestSchema = z
  .object({
    work_dir: z.string().min(1),
  })
  .strict();
export type MoveSessionRequest = z.infer<typeof moveSessionRequestSchema>;

export const forkSessionResponseSchema = sessionSchema;
export type ForkSessionResponse = z.infer<typeof forkSessionResponseSchema>;

export const startBtwSessionResponseSchema = z.object({
  agent_id: z.string().min(1),
});
export type StartBtwSessionResponse = z.infer<typeof startBtwSessionResponseSchema>;

export const predictPromptRequestSchema = z
  .object({
    prediction_id: z.string().min(1),
    expected_turn_id: z.number().int().nonnegative(),
  })
  .strict();
export type PredictPromptRequest = z.infer<typeof predictPromptRequestSchema>;

export const predictPromptResponseSchema = z.object({
  prediction: z.string().nullable(),
});
export type PredictPromptResponse = z.infer<typeof predictPromptResponseSchema>;

export const cancelPromptPredictionRequestSchema = z.object({
  prediction_id: z.string().min(1),
  reason: z.enum([
    'input',
    'escape',
    'new_turn',
    'session',
    'dialog',
    'queue',
    'submit',
    'plan',
    'visibility',
    'shutdown',
    'disconnect',
    'activity_turn_started',
    'activity_turn_ended',
    'activity_background',
    'activity_interaction',
    'activity_agent_lifecycle',
    'agent_will_close',
    'agent_replaced',
    'agent_closed',
    'disposed',
    'unspecified',
  ]).optional(),
}).strict();
export type CancelPromptPredictionRequest = z.infer<typeof cancelPromptPredictionRequestSchema>;

export const cancelPromptPredictionResponseSchema = z.object({
  cancelled: z.boolean(),
});
export type CancelPromptPredictionResponse = z.infer<typeof cancelPromptPredictionResponseSchema>;

export const optimizePromptSessionRequestSchema = z
  .object({
    text: z.string(),
    recent_turns: z.array(z.string()).optional(),
    timeout_ms: z.number().int().positive().optional(),
    thinking: z.string().optional(),
  })
  .strict();
export type OptimizePromptSessionRequest = z.infer<typeof optimizePromptSessionRequestSchema>;

export const optimizePromptSessionResponseSchema = z.object({
  prompt: z.string(),
});
export type OptimizePromptSessionResponse = z.infer<typeof optimizePromptSessionResponseSchema>;

export const listSessionChildrenQuerySchema = cursorQuerySchema.and(
  z.object({
    busy: booleanQueryParam,
    include_archive: booleanQueryParam,
  }),
);
export type ListSessionChildrenQuery = z.infer<typeof listSessionChildrenQuerySchema>;

export const listSessionChildrenResponseSchema = pageResponseSchema(sessionSchema);
export type ListSessionChildrenResponse = z.infer<typeof listSessionChildrenResponseSchema>;

export const createSessionChildRequestSchema = sessionChildCreateSchema.strict();
export type CreateSessionChildRequest = z.infer<typeof createSessionChildRequestSchema>;

export const createSessionChildResponseSchema = sessionSchema;
export type CreateSessionChildResponse = z.infer<typeof createSessionChildResponseSchema>;

export const getSessionGoalResponseSchema = goalSnapshotSchema.nullable();
export type GetSessionGoalResponse = z.infer<typeof getSessionGoalResponseSchema>;

export const editSessionGoalRequestSchema = z
  .object({
    objective: z.string(),
  })
  .strict();
export type EditSessionGoalRequest = z.infer<typeof editSessionGoalRequestSchema>;

export const editSessionGoalResponseSchema = goalSnapshotSchema;
export type EditSessionGoalResponse = z.infer<typeof editSessionGoalResponseSchema>;

export const compactSessionBodySchema = z
  .object({
    instruction: z.string().optional(),
  })
  .strict();

export const compactSessionRequestSchema = z.preprocess(
  (value) => (value === undefined ? {} : value),
  z
    .object({
      instruction: z.string().optional(),
    })
    .strict(),
);
export type CompactSessionRequest = z.infer<typeof compactSessionRequestSchema>;

export const compactSessionResponseSchema = z.object({});
export type CompactSessionResponse = z.infer<typeof compactSessionResponseSchema>;

export const undoSessionRequestSchema = z
  .object({
    turn_id: z.string().min(1),
    agent_id: z.string().min(1).optional(),
  })
  .strict();
export type UndoSessionRequest = z.infer<typeof undoSessionRequestSchema>;

export const undoSessionResponseSchema = z.object({
  removed_turn_ids: z.array(z.string().min(1)),
});
export type UndoSessionResponse = z.infer<typeof undoSessionResponseSchema>;

export const undoUnavailableDataSchema = z.object({
  reason: z.enum(['empty', 'compaction_boundary', 'insufficient']),
  requested_count: z.number().int().nonnegative(),
  undoable_count: z.number().int().nonnegative(),
  requestedCount: z.number().int().nonnegative().meta({ deprecated: true }),
  undoableCount: z.number().int().nonnegative().meta({ deprecated: true }),
});
export type UndoUnavailableData = z.infer<typeof undoUnavailableDataSchema>;

export const archiveSessionResponseSchema = z.object({
  archived: z.literal(true),
});
export type ArchiveSessionResponse = z.infer<typeof archiveSessionResponseSchema>;

export const takeoverSessionResponseSchema = z.object({
  taken_over: z.literal(true),
});
export type TakeoverSessionResponse = z.infer<typeof takeoverSessionResponseSchema>;

export const restoreSessionResponseSchema = sessionSchema;
export type RestoreSessionResponse = z.infer<typeof restoreSessionResponseSchema>;

export const deleteSessionResponseSchema = z.object({
  deleted: z.literal(true),
});
export type DeleteSessionResponse = z.infer<typeof deleteSessionResponseSchema>;

export const sessionAbortResponseSchema = z.object({
  aborted: z.boolean(),
});
export type SessionAbortResponse = z.infer<typeof sessionAbortResponseSchema>;

export const cancelSessionBodySchema = z
  .object({
    agent_id: z.string().min(1).optional(),
    include_background: z.boolean().optional(),
  })
  .strict();

export const cancelSessionRequestSchema = z
  .object({
    agent_id: z.string().min(1).optional(),
    include_background: z.boolean().optional(),
  })
  .strict();
export type CancelSessionRequest = z.infer<typeof cancelSessionRequestSchema>;

export const sessionCancelResponseSchema = z.object({
  cancelled: z.boolean(),
});
export type SessionCancelResponse = z.infer<typeof sessionCancelResponseSchema>;

export const sessionContinueResponseSchema = z.object({
  continued: z.literal(true),
});
export type SessionContinueResponse = z.infer<typeof sessionContinueResponseSchema>;

export const DEFAULT_SESSION_WAIT_TIMEOUT_MS = 15_000;
export const MAX_SESSION_WAIT_TIMEOUT_MS = 60_000;

export const waitSessionBodySchema = z
  .object({
    timeout_ms: z.number().int().min(0).max(MAX_SESSION_WAIT_TIMEOUT_MS).optional(),
  })
  .strict();

export const waitSessionRequestSchema = z
  .object({
    timeout_ms: z.number().int().min(0).max(MAX_SESSION_WAIT_TIMEOUT_MS).optional(),
  })
  .strict();
export type WaitSessionRequest = z.infer<typeof waitSessionRequestSchema>;

export const waitSessionResponseSchema = z.object({
  session: sessionSchema,
  pending_interactions: z.array(pendingInteractionSchema),
  timed_out: z.boolean(),
});
export type WaitSessionResponse = z.infer<typeof waitSessionResponseSchema>;

export const clearPlanSessionResponseSchema = z.object({
  cleared: z.literal(true),
});
export type ClearPlanSessionResponse = z.infer<typeof clearPlanSessionResponseSchema>;

export const initSessionResponseSchema = z.object({
  initialized: z.literal(true),
});
export type InitSessionResponse = z.infer<typeof initSessionResponseSchema>;

export const sessionExportMarkdownResponseSchema = z.object({
  markdown: z.string(),
  filename: z.string().min(1),
});
export type SessionExportMarkdownResponse = z.infer<typeof sessionExportMarkdownResponseSchema>;

export const specStageSchema = z.enum(['specify', 'plan', 'tasks', 'implement']);

export const specDataSchema = z.object({
  id: z.string(),
  dir: z.string(),
  files: z.record(z.string(), z.string()),
  progress: z.string(),
  missing: z.array(z.enum(['requirements.md', 'design.md', 'tasks.md'])),
  complete: z.boolean(),
  stage: specStageSchema,
});
export type SpecDataWire = z.infer<typeof specDataSchema>;

export const specRunPhaseSchema = z.enum([
  'implementing',
  'verifying',
  'complete',
  'blocked',
  'cancelled',
]);

export const specBlockedKindSchema = z.enum([
  'budget',
  'verifier_error',
  'contract_tamper',
  'spec_defect',
  'impossible',
  'install_pending',
  'other',
]);

export const specRunWireSchema = z.object({
  phase: specRunPhaseSchema,
  round: z.number(),
  blockedKind: specBlockedKindSchema.optional(),
  blockedReason: z.string().optional(),
  lastVerdict: z
    .object({
      ok: z.boolean(),
      reason: z.string(),
      missing: z.array(z.string()),
    })
    .optional(),
});
export type SpecRunWire = z.infer<typeof specRunWireSchema>;

export const sessionSpecResponseSchema = z.object({
  active: z.boolean(),
  spec: specDataSchema.nullable(),
  run: specRunWireSchema.nullable(),
});
export type SessionSpecResponse = z.infer<typeof sessionSpecResponseSchema>;

export const sessionTowerStatusResponseSchema = z.object({
  status: z.string(),
});
export type SessionTowerStatusResponse = z.infer<typeof sessionTowerStatusResponseSchema>;

export const helloWorldStageSchema = z.enum([
  'requirements',
  'design',
  'implement',
  'test',
  'review',
  'docs',
  'deliver',
]);

export const helloWorldRunItemIdSchema = z.enum([
  'requirements-approved',
  'design-written',
  'tasks-complete',
  'tests-green',
  'review-done',
  'docs-updated',
  'changeset-ready',
]);

export const helloWorldRunItemSchema = z.object({
  id: helloWorldRunItemIdSchema,
  done: z.boolean(),
  evidence: z.string().optional(),
});

export const helloWorldRunStateSchema = z.object({
  stage: helloWorldStageSchema,
  task: z.string().optional(),
  items: z.array(helloWorldRunItemSchema),
  waivers: z.array(helloWorldRunItemIdSchema),
});
export type HelloWorldRunStateWire = z.infer<typeof helloWorldRunStateSchema>;

export const sessionHelloWorldResponseSchema = z.object({
  active: z.boolean(),
  run: helloWorldRunStateSchema.nullable(),
});
export type SessionHelloWorldResponse = z.infer<typeof sessionHelloWorldResponseSchema>;

export const advanceHelloWorldRequestSchema = z
  .object({
    stage: z.union([helloWorldStageSchema, z.literal('next')]),
  })
  .strict();
export type AdvanceHelloWorldRequest = z.infer<typeof advanceHelloWorldRequestSchema>;

export const waiveHelloWorldRequestSchema = z
  .object({
    item: helloWorldRunItemIdSchema,
  })
  .strict();
export type WaiveHelloWorldRequest = z.infer<typeof waiveHelloWorldRequestSchema>;

export const operationGitHeadSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('branch'), ref: z.string(), target: z.string() }),
  z.object({ kind: z.literal('detached'), target: z.string() }),
  z.object({ kind: z.literal('unborn'), ref: z.string() }),
]);

export const operationOriginSchema = z.object({
  sessionId: z.string().optional(),
  agentId: z.string().optional(),
  turnId: z.number().optional(),
  toolCallId: z.string().optional(),
  toolName: z.string().optional(),
});

export const operationRecordSchema = z.object({
  version: z.number(),
  id: z.string(),
  parents: z.array(z.string()),
  beforeViewId: z.string().optional(),
  viewId: z.string(),
  kind: z.enum(['capture', 'undo', 'redo', 'restore']),
  targetId: z.string().optional(),
  at: z.string(),
  description: z.string(),
  nonce: z.string(),
  origin: operationOriginSchema.optional(),
});
export type OperationRecordWire = z.infer<typeof operationRecordSchema>;

export const listOperationsQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).optional(),
  })
  .strict();

export const listOperationsResponseSchema = z.object({
  operations: z.array(operationRecordSchema),
});
export type ListOperationsResponse = z.infer<typeof listOperationsResponseSchema>;

export const restoreOperationRequestSchema = z
  .object({
    target_id: z.string().min(1),
  })
  .strict();

export const operationActionResponseSchema = z.object({
  operation: operationRecordSchema,
});
export type OperationActionResponse = z.infer<typeof operationActionResponseSchema>;

export const importSessionSourceSchema = z.enum(['claude-code', 'codex']);

export const importSessionCandidateSchema = z.object({
  session_id: z.string().min(1),
  source: importSessionSourceSchema,
  source_id: z.string().min(1),
  path: z.string().min(1),
  cwd: z.string(),
  title: z.string().optional(),
  modified_at: z.number(),
});
export type ImportSessionCandidateWire = z.infer<typeof importSessionCandidateSchema>;

export const listImportCandidatesResponseSchema = z.object({
  candidates: z.array(importSessionCandidateSchema),
  already_imported: z.number().int().nonnegative(),
  missing_folder: z.number().int().nonnegative(),
});
export type ListImportCandidatesResponse = z.infer<typeof listImportCandidatesResponseSchema>;

export const runImportSessionsRequestSchema = z
  .object({
    session_ids: z.array(z.string().min(1)).optional(),
    days: z.number().int().min(1).max(365).optional(),
  })
  .strict();

export const runImportSessionsResponseSchema = z.object({
  imported: z.array(z.string()),
  already_imported: z.number().int().nonnegative(),
  missing_folder: z.number().int().nonnegative(),
  in_use: z.number().int().nonnegative(),
  empty: z.number().int().nonnegative(),
  unsupported: z.number().int().nonnegative(),
  failed: z.array(z.object({ path: z.string(), message: z.string() })),
});
export type RunImportSessionsResponse = z.infer<typeof runImportSessionsResponseSchema>;

function fitsUtf8ByteLimit(value: string, limit: number): boolean {
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const codePoint = value.codePointAt(index)!;
    if (codePoint < 0x80) {
      bytes += 1;
    } else if (codePoint < 0x800) {
      bytes += 2;
    } else if (codePoint > 0xffff) {
      bytes += 4;
      index += 1;
    } else {
      bytes += 3;
    }
    if (bytes > limit) return false;
  }
  return true;
}

