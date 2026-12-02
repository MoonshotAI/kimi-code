export type UIMode = 'shell' | 'print';
export type PromptOutputFormat = 'text' | 'stream-json';

import { t } from '#/i18n';

/** Environment variable that sets the default `-p` output format (flag wins). */
export const OUTPUT_FORMAT_ENV = 'KIMI_MODEL_OUTPUT_FORMAT';

const OUTPUT_FORMATS = ['text', 'stream-json'] as const;

function isOutputFormat(value: string): value is PromptOutputFormat {
  return (OUTPUT_FORMATS as readonly string[]).includes(value);
}

/**
 * Resolve the effective `-p` output format.
 *
 * Precedence: explicit `--output-format` flag → `KIMI_MODEL_OUTPUT_FORMAT` env
 * (prompt mode only) → `text`. The env var is ignored outside prompt mode so an
 * ambient value never affects interactive `kimi`. An invalid env value fails
 * fast via `OptionConflictError`.
 */
export function resolveOutputFormat(
  opts: Pick<CLIOptions, 'prompt' | 'outputFormat'>,
  env: Readonly<Record<string, string | undefined>> = process.env,
): PromptOutputFormat {
  if (opts.outputFormat !== undefined) return opts.outputFormat;
  if (opts.prompt === undefined) return 'text';
  const raw = (env[OUTPUT_FORMAT_ENV] ?? '').trim();
  if (raw.length === 0) return 'text';
  if (!isOutputFormat(raw)) {
    throw new OptionConflictError(
      `Invalid ${OUTPUT_FORMAT_ENV} value "${raw}". Expected one of: text, stream-json.`,
    );
  }
  return raw;
}

export interface CLIOptions {
  session: string | undefined;
  continue: boolean;
  yolo: boolean;
  auto: boolean;
  plan: boolean;
  model: string | undefined;
  outputFormat: PromptOutputFormat | undefined;
  prompt: string | undefined;
  skillsDirs: string[];
  agent: string | undefined;
  agentFiles: string[];
  addDirs?: string[];
  /**
   * `--environment <id>`: one-shot override of the configured `[environments]`
   * default. Creation-only, like `--agent`: a resumed session restores its
   * recorded binding instead.
   */
  environment: string | undefined;
  /** `--environment-cwd <path>`: overrides the selected entry's `defaultCwd`. */
  environmentCwd?: string;
  /** `-w/--worktree [name]`: start a new session in a new Git worktree. */
  worktree?: string;
  /** `--worktree-base <ref>`: create the `-w` worktree from `<ref>` instead of HEAD. */
  worktreeBase?: string;
}

export interface ValidatedOptions {
  options: CLIOptions;
  uiMode: UIMode;
}

export class OptionConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OptionConflictError';
  }
}

export function worktreeFlagOffError(): OptionConflictError {
  return new OptionConflictError(
    `${t('errorCodes.worktreeDisabled')}. ${t('errorCodes.worktreeDisabledAction')}`,
  );
}

export function validateOptions(
  opts: CLIOptions,
  env: Readonly<Record<string, string | undefined>> = process.env,
): ValidatedOptions {
  const prompt = opts.prompt;
  const promptMode = prompt !== undefined;
  if (promptMode && prompt.trim().length === 0) {
    throw new OptionConflictError(t('cli.errors.promptEmpty'));
  }
  if (opts.model !== undefined && opts.model.trim().length === 0) {
    throw new OptionConflictError(t('cli.errors.modelEmpty'));
  }
  if (!promptMode && opts.outputFormat !== undefined) {
    throw new OptionConflictError(t('cli.errors.outputFormatPromptOnly'));
  }
  if (promptMode && opts.yolo) {
    throw new OptionConflictError(t('cli.errors.cannotCombinePromptAndYolo'));
  }
  if (promptMode && opts.auto) {
    throw new OptionConflictError(t('cli.errors.cannotCombinePromptAndAuto'));
  }
  if (promptMode && opts.plan) {
    throw new OptionConflictError(t('cli.errors.cannotCombinePromptAndPlan'));
  }
  if (opts.agent !== undefined && opts.agent.trim().length === 0) {
    throw new OptionConflictError(t('cli.errors.agentEmpty'));
  }
  if (opts.environment !== undefined && opts.environment.trim().length === 0) {
    throw new OptionConflictError(t('cli.errors.environmentEmpty'));
  }
  if (opts.environmentCwd !== undefined && opts.environmentCwd.trim().length === 0) {
    throw new OptionConflictError(t('cli.errors.environmentCwdEmpty'));
  }
  if (opts.environmentCwd !== undefined && opts.environment === undefined) {
    throw new OptionConflictError(t('cli.errors.environmentCwdRequiresEnvironment'));
  }
  if (opts.environment !== undefined && (opts.session !== undefined || opts.continue)) {
    throw new OptionConflictError(
      t('cli.errors.cannotCombineEnvironmentAndSession'),
    );
  }
  if (opts.agentFiles.length > 1) {
    throw new OptionConflictError(t('cli.errors.agentFileOnlyOnce'));
  }
  if (opts.agentFiles.some((file) => file.trim().length === 0)) {
    throw new OptionConflictError(t('cli.errors.agentFilePathEmpty'));
  }
  if (opts.agent !== undefined && opts.agentFiles.length > 0) {
    throw new OptionConflictError(t('cli.errors.cannotCombineAgentAndAgentFile'));
  }
  if (
    (opts.agent !== undefined || opts.agentFiles.length > 0) &&
    (opts.session !== undefined || opts.continue)
  ) {
    throw new OptionConflictError(t('cli.errors.cannotCombineAgentAndSession'));
  }
  if (promptMode && opts.session === '') {
    throw new OptionConflictError(t('cli.errors.sessionWithoutIdInPromptMode'));
  }
  if (opts.continue && opts.session !== undefined) {
    throw new OptionConflictError(t('cli.errors.cannotCombineContinueAndSession'));
  }
  if (opts.yolo && opts.auto) {
    throw new OptionConflictError(t('cli.errors.cannotCombineYoloAndAuto'));
  }
  if (opts.worktreeBase !== undefined && opts.worktree === undefined) {
    throw new OptionConflictError('--worktree-base requires -w/--worktree.');
  }
  if (opts.worktreeBase !== undefined && opts.worktreeBase.trim().length === 0) {
    throw new OptionConflictError('Worktree base cannot be empty.');
  }
  if (opts.worktree !== undefined && (opts.session !== undefined || opts.continue)) {
    throw new OptionConflictError(
      'Cannot combine -w/--worktree with -c/--continue or -S/--session: -w starts a new session in a new worktree.',
    );
  }
  if (opts.worktree !== undefined && opts.environment !== undefined) {
    throw new OptionConflictError(
      'Cannot combine -w/--worktree with --environment: a worktree session runs in a local checkout.',
    );
  }
  // Validate `KIMI_MODEL_OUTPUT_FORMAT` eagerly in prompt mode so a typo fails
  // fast through the friendly `error:` path instead of mid-run.
  if (promptMode) resolveOutputFormat(opts, env);
  return { options: opts, uiMode: promptMode ? 'print' : 'shell' };
}
