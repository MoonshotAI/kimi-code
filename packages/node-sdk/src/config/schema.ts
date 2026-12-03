import { EnvironmentsSectionSchema } from '@moonshot-ai/agent-core-v2';
/**
 * Localized port of the v1 config document schema
 * (`agent-core/src/config/schema.ts`) — the `KimiConfig` TOML document shape
 * plus the section schemas, the `McpServerConfigSchema` used by the
 * user-global `mcp.json` store, and the default/validate helpers. Copied so
 * the SDK keeps the v1 document contract without importing `agent-core`;
 * keep it byte-identical to the v1 original.
 *
 * Import adaptations: errors come from the SDK's own `#/errors`, the hook
 * schema is defined locally, and `parsePattern` comes from agent-core-v2's
 * permission-rule matcher.
 */
import { parsePattern } from '@moonshot-ai/agent-core-v2/agent/permissionRules/matchesRule';
import {
  ExperimentalBucketSchema as CoreExperimentalBucketSchema,
  ExperimentalConfigSchema as CoreExperimentalConfigSchema,
} from '@moonshot-ai/agent-core-v2/app/flag/flag';
import { z } from 'zod';

const HOOK_EVENT_TYPES = [
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'PermissionResult',
  'UserPromptSubmit',
  'UserPromptQueued',
  'TurnStarted',
  'Stop',
  'StopFailure',
  'Interrupt',
  'SessionStart',
  'SessionEnd',
  'SessionHeartbeat',
  'SubagentStart',
  'SubagentStop',
  'TaskStarted',
  'PreCompact',
  'PostCompact',
  'Notification',
] as const;

import { ErrorCodes, KimiError } from '#/errors';

export const ProviderTypeSchema = z.enum([
  'anthropic',
  'openai',
  'kimi',
  'google-genai',
  'openai_responses',
  'bedrock',
  'vertexai',
]);

export type ProviderType = z.infer<typeof ProviderTypeSchema>;

export const OAuthRefSchema = z.object({
  storage: z.enum(['file', 'keyring']),
  key: z.string().min(1),
  oauthHost: z.string().min(1).optional(),
});

export type OAuthRef = z.infer<typeof OAuthRefSchema>;

const StringRecordSchema = z.record(z.string(), z.string());

export const ProviderConfigSchema = z.object({
  type: ProviderTypeSchema,
  displayName: z.string().optional(),
  apiKey: z.string().optional(),
  apiKeyEnv: z.string().optional(),
  baseUrl: z.string().optional(),
  searchUrl: z.string().optional(),
  feedbackUrl: z.string().optional(),
  defaultModel: z.string().optional(),
  oauth: OAuthRefSchema.optional(),
  env: StringRecordSchema.optional(),
  customHeaders: StringRecordSchema.optional(),
  source: z.record(z.string(), z.unknown()).optional(),
});

export type ProviderConfig = z.infer<typeof ProviderConfigSchema>;

const ModelUpgradeSchema = z.object({
  model: z.string().min(1),
  migrationMarkdown: z.string(),
  retirementAt: z.string().optional(),
});

const ModelAliasBaseSchema = z.object({
  provider: z.string(),
  model: z.string(),
  maxContextSize: z.number().int().min(1),
  // Declared prompt/input cap when below the total window (e.g. gpt-5: 400k
  // window, 272k input). Compaction and other prompt-budget checks prefer it
  // over max_context_size; completion budgeting keeps the total window.
  maxInputSize: z.number().int().min(1).optional(),
  maxOutputSize: z.number().int().min(1).optional(),
  capabilities: z.array(z.string()).optional(),
  displayName: z.string().optional(),
  reasoningKey: z.string().optional(),
  protocol: z.enum(['anthropic', 'openai', 'openai_responses']).optional(),
  // Explicitly declare adaptive-thinking support, overriding the kosong
  // model-name version inference. Needed for custom-named Anthropic endpoints
  // whose model name does not encode a parseable Claude version.
  adaptiveThinking: z.boolean().optional(),
  // Efforts (e.g. ["low", "high", "max"]) the model supports for
  // extended thinking, plus the catalog default. Generic to any provider:
  // managed models fill these from the catalog, others can be set by hand in
  // config.toml. The user's chosen effort is stored globally in thinking.effort.
  supportEfforts: z.array(z.string()).optional(),
  defaultEffort: z.string().optional(),
  // The effort value that encodes "thinking off" on the wire for this model
  // (models.dev declares it as the "none" entry, e.g. xai grok). When set,
  // turning thinking off sends this value instead of omitting the effort
  // field — required by models whose default is to reason.
  offEffort: z.string().optional(),
  // Route the Anthropic transport through the beta Messages API
  // (`POST /v1/messages?beta=true`) instead of the standard endpoint. Used by
  // managed Kimi Code models that declare `protocol: 'anthropic'`.
  betaApi: z.boolean().optional(),
  // Per-model endpoint override, paired with `protocol`. Catalog imports set
  // it when a gateway provider serves this model over a different endpoint
  // than the provider default.
  baseUrl: z.string().optional(),
  upgrade: ModelUpgradeSchema.optional(),
});

export const ModelAliasOverrideSchema = ModelAliasBaseSchema.omit({
  provider: true,
  model: true,
  protocol: true,
  betaApi: true,
  baseUrl: true,
  upgrade: true,
}).partial();

export type ModelAliasOverrides = z.infer<typeof ModelAliasOverrideSchema>;

export const ModelAliasSchema = ModelAliasBaseSchema.extend({
  overrides: ModelAliasOverrideSchema.optional(),
});

export type ModelAlias = z.infer<typeof ModelAliasSchema>;

export const SecondaryModelConfigSchema = z.object({
  model: z.string().min(1).optional(),
  defaultModel: z.string().min(1).optional(),
  models: z.record(z.string(), z.string()).optional(),
  defaultEffort: z.string().optional(),
});

export type SecondaryModelConfig = z.infer<typeof SecondaryModelConfigSchema>;

export const ThinkingConfigSchema = z.object({
  enabled: z.boolean().optional(),
  effort: z.string().optional(),
  // Moonshot Preserved Thinking passthrough (`thinking.keep`). The value is
  // forwarded verbatim to the wire; "all" enables it, an off-value
  // (false/0/no/off/none/null) disables it. Defaults to "all" when unset.
  keep: z.string().optional(),
});

export type ThinkingConfig = z.infer<typeof ThinkingConfigSchema>;

export const PermissionModeSchema = z.enum(['yolo', 'manual', 'auto']);

export const PermissionRuleDecisionSchema = z.enum(['allow', 'deny', 'ask']);
export const PermissionRuleScopeSchema = z.enum([
  'turn-override',
  'session-runtime',
  'project',
  'user',
]);

export const PermissionRuleSchema = z.object({
  decision: PermissionRuleDecisionSchema,
  scope: PermissionRuleScopeSchema.default('user'),
  pattern: z.string().min(1).refine(isValidPermissionPattern, {
    message: 'Invalid permission rule pattern',
  }),
  reason: z.string().optional(),
});

export const PermissionConfigSchema = z.object({
  rules: z.array(PermissionRuleSchema).optional(),
});

export type PermissionConfig = z.infer<typeof PermissionConfigSchema>;

export const LoopControlSchema = z.object({
  maxStepsPerTurn: z.number().int().min(0).optional(),
  maxRetriesPerStep: z.number().int().min(0).optional(),
  maxRalphIterations: z.number().int().min(-1).optional(), // -1 means unlimited
  reservedContextSize: z.number().int().min(0).optional(),
  compactionTriggerRatio: z.number().min(0.5).max(0.99).optional(),
  compactionMaxAttempts: z.number().int().min(1).optional(),
});

export type LoopControl = z.infer<typeof LoopControlSchema>;

export const BackgroundConfigSchema = z.object({
  maxRunningTasks: z.number().int().min(1).optional(),
  keepAliveOnExit: z.boolean().optional(),
  /**
   * When a foreground Bash command times out, move it to the background
   * instead of killing it. Defaults to true when unset.
   */
  bashAutoBackgroundOnTimeout: z.boolean().optional(),
  /**
   * Default timeout (seconds) for background Bash tasks when the call omits
   * `timeout`, also used to re-arm foreground commands moved to the
   * background. `0` means no timeout. Explicit per-call `timeout` values are
   * unaffected. Defaults to the Bash tool's built-in 600s when unset.
   */
  bashTaskTimeoutS: z.number().int().min(0).optional(),
  killGracePeriodMs: z.number().int().min(0).optional(),
  printWaitCeilingS: z.number().int().min(1).optional(),
  printBackgroundMode: z.enum(['exit', 'drain', 'steer']).optional(),
  printMaxTurns: z.number().int().min(1).optional(),
});

export type BackgroundConfig = z.infer<typeof BackgroundConfigSchema>;

export const SubagentConfigSchema = z.object({
  /**
   * Per-subagent (`Agent` / `AgentSwarm`, foreground and background) timeout
   * in milliseconds. `0` means no timeout. Defaults to 2 hours when unset.
   */
  timeoutMs: z.number().int().min(0).optional(),
});

export type SubagentConfig = z.infer<typeof SubagentConfigSchema>;

export const PromptOptimizerConfigSchema = z.object({
  /**
   * Whole-rewrite deadline in milliseconds. Defaults to 180s when unset.
   */
  timeoutMs: z.number().int().positive().optional(),
  /**
   * Thinking effort for the rewriter's fork. Absent means the fork follows
   * the main agent's level.
   */
  effort: z.string().optional(),
});

export type PromptOptimizerConfig = z.infer<typeof PromptOptimizerConfigSchema>;

export const AdvisorConfigSchema = z.object({
  enabled: z.boolean().optional(),
  model: z.string().min(1).optional(),
  effort: z.string().optional(),
  timeoutMs: z.number().int().positive().optional(),
});

export type AdvisorConfig = z.infer<typeof AdvisorConfigSchema>;

export const MAX_MCP_TIMEOUT_MS = 2_147_483_647;
const McpTimeoutMsSchema = z.number().int().min(1).max(MAX_MCP_TIMEOUT_MS);

export const McpConfigSchema = z.object({
  /**
   * Global default MCP server startup (connect + tool discovery) timeout in
   * milliseconds. A per-server `startupTimeoutMs` in `mcp.json` and the
   * KIMI_MCP_STARTUP_TIMEOUT_MS env var both win over this value. Defaults
   * to 30s when unset.
   */
  startupTimeoutMs: McpTimeoutMsSchema.optional(),
  /**
   * Global default single MCP tool-call timeout in milliseconds. A
   * per-server `toolTimeoutMs` in `mcp.json` and the
   * KIMI_MCP_TOOL_TIMEOUT_MS env var both win over this value. Falls back to
   * the client built-in default when unset.
   */
  toolTimeoutMs: McpTimeoutMsSchema.optional(),
  reconnectInitialDelayMs: McpTimeoutMsSchema.optional(),
  reconnectMaxDelayMs: McpTimeoutMsSchema.optional(),
});

export type McpConfig = z.infer<typeof McpConfigSchema>;

export const ImageConfigSchema = z.object({
  /**
   * Longest-edge ceiling (px) applied when compressing images for the model.
   * Overrides the built-in default; the KIMI_IMAGE_MAX_EDGE_PX env var wins
   * over this value.
   */
  maxEdgePx: z.number().int().min(1).optional(),
  /**
   * Raw-byte budget for images the model reads for itself (the Read tool's
   * default path). Overrides the built-in default; the
   * KIMI_IMAGE_READ_BYTE_BUDGET env var wins over this value. Explicit
   * region / full_resolution reads use the provider-scale per-image limit
   * instead.
   */
  readByteBudget: z.number().int().min(1).optional(),
});

export type ImageConfig = z.infer<typeof ImageConfigSchema>;

export const ModelCatalogConfigSchema = z.object({
  /** Interval (ms) between automatic provider-model refreshes. `0` disables. */
  refreshIntervalMs: z.number().int().min(0).optional(),
  /** Refresh once shortly after the daemon starts. */
  refreshOnStart: z.boolean().optional(),
});

export type ModelCatalogConfig = z.infer<typeof ModelCatalogConfigSchema>;

export const ExperimentalBucketSchema = CoreExperimentalBucketSchema;

export type ExperimentalBucketConfig = z.infer<typeof ExperimentalBucketSchema>;

export const ExperimentalConfigSchema = CoreExperimentalConfigSchema;

export type ExperimentalConfig = z.infer<typeof ExperimentalConfigSchema>;

export const EnvironmentsConfigSchema = EnvironmentsSectionSchema;

export type EnvironmentsConfig = z.infer<typeof EnvironmentsConfigSchema>;

export const HookDefSchema = z
  .object({
    event: z.enum(HOOK_EVENT_TYPES),
    matcher: z.string().optional(),
    command: z.string().min(1),
    timeout: z.number().int().min(1).max(600).optional(),
  })
  .strict();

export type HookDefConfig = z.infer<typeof HookDefSchema>;

export const MoonshotServiceConfigSchema = z.object({
  baseUrl: z.string().optional(),
  apiKey: z.string().optional(),
  oauth: OAuthRefSchema.optional(),
  env: StringRecordSchema.optional(),
  customHeaders: StringRecordSchema.optional(),
});

export type MoonshotServiceConfig = z.infer<typeof MoonshotServiceConfigSchema>;

export const ServicesConfigSchema = z.object({
  moonshotSearch: MoonshotServiceConfigSchema.optional(),
  moonshotFetch: MoonshotServiceConfigSchema.optional(),
});

export type ServicesConfig = z.infer<typeof ServicesConfigSchema>;

export const GithubConfigSchema = z.object({
  token: z.string().optional(),
  baseUrl: z.string().optional(),
});

export type GithubConfig = z.infer<typeof GithubConfigSchema>;

const McpServerCommonFields = {
  enabled: z.boolean().optional(),
  startupTimeoutMs: McpTimeoutMsSchema.optional(),
  toolTimeoutMs: McpTimeoutMsSchema.optional(),
  enabledTools: z.array(z.string()).optional(),
  disabledTools: z.array(z.string()).optional(),
} as const;

export const McpServerStdioConfigSchema = z.object({
  transport: z.literal('stdio'),
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  env: StringRecordSchema.optional(),
  cwd: z.string().optional(),
  ...McpServerCommonFields,
});

export type McpServerStdioConfig = z.infer<typeof McpServerStdioConfigSchema>;

export const McpServerHttpConfigSchema = z.object({
  transport: z.literal('http'),
  url: z.string().url(),
  headers: StringRecordSchema.optional(),
  // Backward-compatible UI marker. OAuth is still discovered from a remote
  // server's 401 response; this flag only records that the user explicitly
  // chose OAuth and lets hosts expose login/reset controls before connecting.
  auth: z.literal('oauth').optional(),
  // Indirect secret reference: the bearer token is looked up from
  // `process.env[bearerTokenEnvVar]` at connection time, never committed.
  bearerTokenEnvVar: z.string().min(1).optional(),
  env: StringRecordSchema.optional(),
  ...McpServerCommonFields,
});

export type McpServerHttpConfig = z.infer<typeof McpServerHttpConfigSchema>;

export const McpServerSseConfigSchema = z.object({
  transport: z.literal('sse'),
  url: z.string().url(),
  headers: StringRecordSchema.optional(),
  auth: z.literal('oauth').optional(),
  // Indirect secret reference: the bearer token is looked up from
  // `process.env[bearerTokenEnvVar]` at connection time, never committed.
  bearerTokenEnvVar: z.string().min(1).optional(),
  env: StringRecordSchema.optional(),
  ...McpServerCommonFields,
});

export type McpServerSseConfig = z.infer<typeof McpServerSseConfigSchema>;

export type McpRemoteServerConfig = McpServerHttpConfig | McpServerSseConfig;

const McpServerConfigDiscriminatedSchema = z.discriminatedUnion('transport', [
  McpServerStdioConfigSchema,
  McpServerHttpConfigSchema,
  McpServerSseConfigSchema,
]);

export const McpServerConfigSchema = z.preprocess((raw) => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return raw;
  const obj = raw as Record<string, unknown>;
  if ('transport' in obj) return obj;
  if (typeof obj['command'] === 'string' && typeof obj['url'] === 'string') return obj;
  if (typeof obj['command'] === 'string') return { ...obj, transport: 'stdio' };
  if (typeof obj['url'] === 'string') return { ...obj, transport: 'http' };
  return obj;
}, McpServerConfigDiscriminatedSchema);

export type McpServerConfig = z.infer<typeof McpServerConfigSchema>;

/** A named entry of the user-global `<KIMI_CODE_HOME>/mcp.json` store. */
export type GlobalMcpServerConfig = McpServerConfig & { readonly name: string };

export const KimiConfigSchema = z.object({
  providers: z.record(z.string(), ProviderConfigSchema).default({}),
  defaultProvider: z.string().optional(),
  defaultModel: z.string().optional(),
  models: z.record(z.string(), ModelAliasSchema).optional(),
  thinking: ThinkingConfigSchema.optional(),
  planMode: z.boolean().optional(),
  yolo: z.boolean().optional(),
  defaultPermissionMode: PermissionModeSchema.optional(),
  defaultPlanMode: z.boolean().optional(),
  autoSessionTitle: z.boolean().optional(),
  permission: PermissionConfigSchema.optional(),
  hooks: z.array(HookDefSchema).optional(),
  services: ServicesConfigSchema.optional(),
  github: GithubConfigSchema.optional(),
  mergeAllAvailableSkills: z.boolean().optional(),
  extraSkillDirs: z.array(z.string()).optional(),
  extraAgentDirs: z.array(z.string()).optional(),
  loopControl: LoopControlSchema.optional(),
  background: BackgroundConfigSchema.optional(),
  subagent: SubagentConfigSchema.optional(),
  secondaryModel: SecondaryModelConfigSchema.optional(),
  promptOptimizer: PromptOptimizerConfigSchema.optional(),
  advisor: AdvisorConfigSchema.optional(),
  mcp: McpConfigSchema.optional(),
  image: ImageConfigSchema.optional(),
  modelCatalog: ModelCatalogConfigSchema.optional(),
  experimental: ExperimentalConfigSchema.optional(),
  environments: EnvironmentsConfigSchema.optional(),
  telemetry: z.boolean().optional(),
  disableFeedbackSurvey: z.boolean().optional(),
  raw: z.record(z.string(), z.unknown()).optional(),
});

export type KimiConfig = z.infer<typeof KimiConfigSchema>;

const ProviderConfigPatchSchema = ProviderConfigSchema.partial();
const ModelAliasPatchSchema = ModelAliasSchema.partial();
const ThinkingConfigPatchSchema = ThinkingConfigSchema.partial();
const PermissionConfigPatchSchema = PermissionConfigSchema.partial();
const LoopControlPatchSchema = LoopControlSchema.partial();
const BackgroundConfigPatchSchema = BackgroundConfigSchema.partial();
const SubagentConfigPatchSchema = SubagentConfigSchema.partial();
const SecondaryModelConfigPatchSchema = SecondaryModelConfigSchema.partial();
const PromptOptimizerConfigPatchSchema = PromptOptimizerConfigSchema.partial();
const AdvisorConfigPatchSchema = AdvisorConfigSchema.partial();
const McpConfigPatchSchema = McpConfigSchema.partial();
const ImageConfigPatchSchema = ImageConfigSchema.partial();
const ModelCatalogConfigPatchSchema = ModelCatalogConfigSchema.partial();
const ExperimentalConfigPatchSchema = ExperimentalConfigSchema;
const MoonshotServiceConfigPatchSchema = MoonshotServiceConfigSchema.partial();
const GithubConfigPatchSchema = GithubConfigSchema.partial();
const ServicesConfigPatchSchema = z.object({
  moonshotSearch: MoonshotServiceConfigPatchSchema.optional(),
  moonshotFetch: MoonshotServiceConfigPatchSchema.optional(),
});

export const KimiConfigPatchSchema = z
  .object({
    providers: z.record(z.string(), ProviderConfigPatchSchema).optional(),
    defaultProvider: z.string().optional(),
    defaultModel: z.string().optional(),
    models: z.record(z.string(), ModelAliasPatchSchema).optional(),
    thinking: ThinkingConfigPatchSchema.optional(),
    planMode: z.boolean().optional(),
    yolo: z.boolean().optional(),
    defaultPermissionMode: PermissionModeSchema.optional(),
    defaultPlanMode: z.boolean().optional(),
    autoSessionTitle: z.boolean().optional(),
    permission: PermissionConfigPatchSchema.optional(),
    hooks: z.array(HookDefSchema).optional(),
    services: ServicesConfigPatchSchema.optional(),
    github: GithubConfigPatchSchema.optional(),
    mergeAllAvailableSkills: z.boolean().optional(),
    extraSkillDirs: z.array(z.string()).optional(),
    extraAgentDirs: z.array(z.string()).optional(),
    loopControl: LoopControlPatchSchema.optional(),
    background: BackgroundConfigPatchSchema.optional(),
    subagent: SubagentConfigPatchSchema.optional(),
    secondaryModel: SecondaryModelConfigPatchSchema.optional(),
    promptOptimizer: PromptOptimizerConfigPatchSchema.optional(),
    advisor: AdvisorConfigPatchSchema.optional(),
    mcp: McpConfigPatchSchema.optional(),
    image: ImageConfigPatchSchema.optional(),
    modelCatalog: ModelCatalogConfigPatchSchema.optional(),
    experimental: ExperimentalConfigPatchSchema.optional(),
    environments: EnvironmentsConfigSchema.optional(),
    telemetry: z.boolean().optional(),
    disableFeedbackSurvey: z.boolean().optional(),
  })
  .strict();

export type KimiConfigPatch = z.infer<typeof KimiConfigPatchSchema>;

export function getDefaultConfig(): KimiConfig {
  return {
    providers: {},
  };
}

export function validateConfig(config: unknown): KimiConfig {
  try {
    return KimiConfigSchema.parse(config);
  } catch (error) {
    throw new KimiError(
      ErrorCodes.CONFIG_INVALID,
      `Invalid configuration: ${formatConfigValidationError(error)}`,
      {
        cause: error,
      },
    );
  }
}

export function formatConfigValidationError(error: unknown): string {
  const missingModelContextSize = missingModelContextSizeMessage(error);
  if (missingModelContextSize !== undefined) return missingModelContextSize;
  return error instanceof Error ? error.message : String(error);
}

function missingModelContextSizeMessage(error: unknown): string | undefined {
  if (!(error instanceof z.ZodError)) return undefined;
  for (const issue of error.issues) {
    const [section, modelName, field] = issue.path;
    if (section === 'models' && typeof modelName === 'string' && field === 'maxContextSize') {
      return `Model "${modelName}" must define a positive max_context_size in config.toml.`;
    }
  }
  return undefined;
}

function isValidPermissionPattern(pattern: string): boolean {
  try {
    parsePattern(pattern);
    return true;
  } catch {
    return false;
  }
}
