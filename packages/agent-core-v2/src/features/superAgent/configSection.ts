import { z } from 'zod';

import { type ConfigStripEnv, type EnvBindings, envBindings } from '#/app/config/config';
import { registerConfigSection } from '#/app/config/configSectionContributions';
import {
  camelToSnake,
  isPlainObject,
  plainObjectToToml,
  setDefined,
  snakeToCamel,
} from '#/app/config/toml';

export const SUPERAGENT_SECTION = 'superagent';
export const SUPERAGENT_ACCEPT_MODES = ['off', 'observe', 'auto'] as const;
export const SUPERAGENT_COMMENTS_ON = ['mention', 'thread', 'all'] as const;
export const SUPERAGENT_DEFAULT_ACCEPT_MODE = 'observe';
export const SUPERAGENT_DEFAULT_MAX_WORKERS = 3;
export const SUPERAGENT_DEFAULT_PER_PAGE = 50;
export const SUPERAGENT_MAX_PER_PAGE = 100;
export const SUPERAGENT_DEFAULT_INBOX_SOURCE_ID = 'inbox';
export const SUPERAGENT_DEFAULT_OPERATOR_SOURCE_ID = 'operator';
export const SUPERAGENT_OPERATOR_ACTOR_ID = 'operator';
export const SUPERAGENT_DEFAULT_GITHUB_SOURCE_ID = 'github';
export const SUPERAGENT_DEFAULT_FEISHU_SOURCE_ID = 'feishu';
export const SUPERAGENT_RULE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;
export const SUPERAGENT_RULE_ID_MAX_LENGTH = 64;
export const SUPERAGENT_RULE_NAME_MAX_LENGTH = 80;
export const SUPERAGENT_RULE_INSTRUCTION_MAX_LENGTH = 2000;

export const SuperAgentRuleSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(SUPERAGENT_RULE_ID_MAX_LENGTH)
      .regex(
        SUPERAGENT_RULE_ID_PATTERN,
        'id must be a lowercase slug of a-z, 0-9, "-" and "_"',
      ),
    name: z.string().min(1).max(SUPERAGENT_RULE_NAME_MAX_LENGTH),
    enabled: z.boolean().default(true),
    instruction: z.string().min(1).max(SUPERAGENT_RULE_INSTRUCTION_MAX_LENGTH),
  })
  .strict();

export type SuperAgentRuleConfig = z.infer<typeof SuperAgentRuleSchema>;

export const SUPERAGENT_DEFAULT_RULES: readonly SuperAgentRuleConfig[] = [
  {
    id: 'copy',
    name: 'Copy fixes',
    enabled: true,
    instruction:
      'Explicit requests to correct a typo, wording, punctuation or an existing translation. Preserve product promises and business meaning.',
  },
  {
    id: 'bug-report',
    name: 'Reproducible bug reports',
    enabled: true,
    instruction:
      'A bug report that names a reproducible failure in this repository: reproduce it, find the cause, and prepare a fix or a precise diagnosis without changing behavior the report does not name.',
  },
];

export const SuperAgentRulesSchema = z.array(SuperAgentRuleSchema).superRefine((rules, ctx) => {
  const seen = new Set<string>();
  for (const [index, rule] of rules.entries()) {
    if (seen.has(rule.id)) {
      ctx.addIssue({
        code: 'custom',
        message: `duplicate rule id "${rule.id}"`,
        path: [index, 'id'],
      });
    }
    seen.add(rule.id);
  }
});

export const SuperAgentGitHubSchema = z
  .object({
    repo: z
      .string()
      .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, 'repo must be in "owner/name" form')
      .refine((value) => !value.includes('..'), 'repo must be in "owner/name" form')
      .optional(),
    tokenEnv: z.string().min(1).optional(),
    baseUrl: z.string().min(1).optional(),
    me: z.string().min(1).optional(),
    mention: z.string().min(1).optional(),
    bots: z.array(z.string().min(1)).optional(),
    allowed: z.array(z.string().min(1)).optional(),
    comments: z.boolean().optional(),
    commentsOn: z.enum(SUPERAGENT_COMMENTS_ON).optional(),
    issues: z.boolean().optional(),
    pullRequests: z.boolean().optional(),
    perPage: z.number().int().min(1).max(SUPERAGENT_MAX_PER_PAGE).optional(),
    backfill: z.boolean().optional(),
    timeoutMs: z.number().int().min(1).optional(),
  })
  .strict();

export type SuperAgentGitHubConfig = z.infer<typeof SuperAgentGitHubSchema>;

export const SuperAgentFeishuSchema = z
  .object({
    appId: z.string().min(1),
    appSecretEnv: z.string().min(1).optional(),
    verificationTokenEnv: z.string().min(1).optional(),
    encryptKeyEnv: z.string().min(1).optional(),
    mention: z.string().min(1).optional(),
    allowedChats: z.array(z.string().min(1)).optional(),
    allowedUsers: z.array(z.string().min(1)).optional(),
    baseUrl: z.string().min(1).optional(),
    timeoutMs: z.number().int().min(1).optional(),
    timestampToleranceMs: z.number().int().min(1).optional(),
  })
  .strict();

export type SuperAgentFeishuConfig = z.infer<typeof SuperAgentFeishuSchema>;

export const SuperAgentConfigSchema = z.object({
  workspaceId: z.string().min(1).optional(),
  acceptMode: z.enum(SUPERAGENT_ACCEPT_MODES).default(SUPERAGENT_DEFAULT_ACCEPT_MODE),
  maxWorkers: z.number().int().min(1).default(SUPERAGENT_DEFAULT_MAX_WORKERS),
  reviewReady: z.boolean().default(false),
  routerModel: z.string().min(1).optional(),
  workerModel: z.string().min(1).optional(),
  pollIntervalMs: z.number().int().min(50).optional(),
  drainIntervalMs: z.number().int().min(20).optional(),
  sourceStaleMs: z.number().int().min(1).optional(),
  workerInactiveMs: z.number().int().min(1).optional(),
  attentionTtlMs: z.number().int().min(1).optional(),
  inboxDir: z.string().min(1).optional(),
  worktreeSetupScript: z.string().min(1).optional(),
  allowed: z.array(z.string().min(1)).default([]),
  rules: SuperAgentRulesSchema.default([...SUPERAGENT_DEFAULT_RULES]),
  github: SuperAgentGitHubSchema.optional(),
  feishu: SuperAgentFeishuSchema.optional(),
});

export type SuperAgentConfig = z.infer<typeof SuperAgentConfigSchema>;

export const DEFAULT_SUPERAGENT_CONFIG: SuperAgentConfig = {
  acceptMode: SUPERAGENT_DEFAULT_ACCEPT_MODE,
  maxWorkers: SUPERAGENT_DEFAULT_MAX_WORKERS,
  reviewReady: false,
  allowed: [],
  rules: [...SUPERAGENT_DEFAULT_RULES],
};

function deepFromToml(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(deepFromToml);
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    out[snakeToCamel(key)] = deepFromToml(entry);
  }
  return out;
}

function deepToToml(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(deepToToml);
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    setDefined(out, camelToSnake(key), deepToToml(entry));
  }
  return out;
}

export const superAgentFromToml = (rawSnake: unknown): unknown => deepFromToml(rawSnake);

export const superAgentToToml = (value: unknown, rawSnake: unknown): unknown =>
  deepToToml(plainObjectToToml(isPlainObject(value) ? value : {}, rawSnake));

const on = (raw: string): boolean => raw === '1' || raw.toLowerCase() === 'true';

function positiveInteger(raw: string): number | undefined {
  const parsed = Number(raw.trim());
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function acceptModeOf(raw: string): SuperAgentConfig['acceptMode'] | undefined {
  const value = raw.trim();
  return (SUPERAGENT_ACCEPT_MODES as readonly string[]).includes(value)
    ? (value as SuperAgentConfig['acceptMode'])
    : undefined;
}

export const superAgentEnvBindings: EnvBindings<SuperAgentConfig> = envBindings(
  SuperAgentConfigSchema,
  {
    workspaceId: 'KIMI_SUPERAGENT_WORKSPACE_ID',
    acceptMode: { env: 'KIMI_SUPERAGENT_ACCEPT_MODE', parse: acceptModeOf },
    maxWorkers: { env: 'KIMI_SUPERAGENT_MAX_WORKERS', parse: positiveInteger },
    reviewReady: { env: 'KIMI_SUPERAGENT_REVIEW_READY', parse: on },
    routerModel: 'KIMI_SUPERAGENT_ROUTER_MODEL',
    workerModel: 'KIMI_SUPERAGENT_WORKER_MODEL',
    inboxDir: 'KIMI_SUPERAGENT_INBOX_DIR',
    worktreeSetupScript: 'KIMI_SUPERAGENT_WORKTREE_SETUP_SCRIPT',
    github: {
      repo: 'KIMI_SUPERAGENT_GITHUB_REPO',
      tokenEnv: 'KIMI_SUPERAGENT_GITHUB_TOKEN_ENV',
      comments: { env: 'KIMI_SUPERAGENT_GITHUB_COMMENTS', parse: on },
    },
    feishu: {
      appId: 'KIMI_SUPERAGENT_FEISHU_APP_ID',
      appSecretEnv: 'KIMI_SUPERAGENT_FEISHU_APP_SECRET_ENV',
      verificationTokenEnv: 'KIMI_SUPERAGENT_FEISHU_VERIFICATION_TOKEN_ENV',
      encryptKeyEnv: 'KIMI_SUPERAGENT_FEISHU_ENCRYPT_KEY_ENV',
    },
  },
);

export const stripSuperAgentEnv: ConfigStripEnv<SuperAgentConfig> = () => {};

registerConfigSection(SUPERAGENT_SECTION, SuperAgentConfigSchema, {
  defaultValue: DEFAULT_SUPERAGENT_CONFIG,
  env: superAgentEnvBindings,
  stripEnv: stripSuperAgentEnv,
  fromToml: superAgentFromToml,
  toToml: superAgentToToml,
});
