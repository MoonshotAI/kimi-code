import { createHash, randomBytes } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

import { resolveConfigPath } from '@moonshot-ai/kimi-code-sdk/lite';
import type { Command } from 'commander';
import { parse as parseToml } from 'smol-toml';
import { z } from 'zod';

import { getTuiConfigPath, parseTuiConfig } from '#/tui/config';

import type { DoctorDeps } from './doctor';

export type ConfigTarget = 'config' | 'tui';

export interface ConfigToolDeps extends DoctorDeps {
  readonly now?: () => Date;
  readonly nonce?: () => string;
  readonly validateTuiToml?: (text: string, path: string) => string | void | Promise<string | void>;
}

type ResolvedConfigToolDeps = Required<ConfigToolDeps>;

export interface ConfigDraftOptions {
  readonly target?: string;
  readonly path?: string;
  readonly candidate?: string;
  readonly print?: boolean;
}

export interface ConfigApplyOptions {
  readonly target?: string;
  readonly path?: string;
  readonly candidate?: string;
}

interface MaskMetadata {
  readonly version: 1;
  readonly target: ConfigTarget;
  readonly sourcePath: string;
  readonly sourceExisted: boolean;
  readonly sourceSha256: string;
  readonly nonce: string;
}

interface DiffEntry {
  readonly kind: '+' | '-' | '~';
  readonly path: string;
}

const CHANGE_SUMMARY_LIMIT = 40;

export async function handleConfigDraft(
  depsInput: ConfigToolDeps,
  options: ConfigDraftOptions = {},
): Promise<number> {
  const deps = resolveDeps(depsInput);
  const paths = await resolveConfigPaths(deps, options);
  if (paths === undefined) return 1;
  const { target, sourcePath, candidatePath } = paths;

  let originalText = '';
  let sourceExisted = false;
  try {
    sourceExisted = deps.fileExists(sourcePath);
    originalText = sourceExisted ? await deps.readTextFile(sourcePath) : '';
  } catch (error) {
    deps.stderr.write(`Cannot read ${sourcePath}: ${errorMessage(error)}\n`);
    return 1;
  }

  const masker = await import('@moonshot-ai/agent-core-v2');
  let masked: ReturnType<typeof masker.maskConfigSecrets>;
  try {
    masked = masker.maskConfigSecrets(originalText, { nonce: deps.nonce() });
  } catch (error) {
    deps.stderr.write(
      `Cannot parse ${sourcePath} as TOML: ${masker.formatConfigTomlParseError(error)}. The source file was not modified.\n`,
    );
    return 1;
  }

  if (options.print === true) {
    if (!sourceExisted) {
      deps.stdout.write(`# ${sourcePath} does not exist; built-in defaults apply (no file written).\n`);
      return 0;
    }
    deps.stdout.write(masked.maskedText);
    return 0;
  }

  const metadata: MaskMetadata = {
    version: 1,
    target,
    sourcePath: resolve(sourcePath),
    sourceExisted,
    sourceSha256: sha256Hex(originalText),
    nonce: masked.nonce,
  };
  const metaPath = metadataPath(candidatePath);
  const candidateText =
    originalText.trim().length === 0 ? `# ${candidatePath}\n` : masked.maskedText;

  try {
    await writeFileAtomic(candidatePath, candidateText, 0o600);
    await writeFileAtomic(metaPath, `${JSON.stringify(metadata, null, 2)}\n`, 0o600);
  } catch (error) {
    deps.stderr.write(`Failed to write masked draft files: ${errorMessage(error)}\n`);
    return 1;
  }

  deps.stdout.write(
    formatDraftSummary(
      target,
      sourcePath,
      sourceExisted,
      candidatePath,
      masked,
      (secret) => masker.formatSecretPreview(secret),
    ),
  );
  return 0;
}

export async function handleConfigApply(
  depsInput: ConfigToolDeps,
  options: ConfigApplyOptions = {},
): Promise<number> {
  const deps = resolveDeps(depsInput);
  const paths = await resolveConfigPaths(deps, options);
  if (paths === undefined) return 1;
  const { target, sourcePath, candidatePath } = paths;

  if (!deps.fileExists(candidatePath)) {
    deps.stderr.write(
      `Candidate file not found: ${candidatePath}. Run "kimi config draft ${target}" first.\n`,
    );
    return 1;
  }

  const metaPath = metadataPath(candidatePath);
  let metadata: MaskMetadata;
  try {
    metadata = parseMetadata(await deps.readTextFile(metaPath));
  } catch {
    deps.stderr.write(
      `Mask metadata missing or invalid for ${candidatePath}. Re-run "kimi config draft ${target}" and re-apply your edits.\n`,
    );
    return 1;
  }

  if (metadata.target !== target || !pathsEqual(metadata.sourcePath, sourcePath)) {
    deps.stderr.write(
      'Candidate mask metadata does not match the requested target or source path. Re-run "kimi config draft" for this target.\n',
    );
    return 1;
  }

  let sourceNowExists = false;
  let currentSourceText = '';
  let draftText = '';
  try {
    sourceNowExists = deps.fileExists(sourcePath);
    currentSourceText = sourceNowExists ? await deps.readTextFile(sourcePath) : '';
    draftText = await deps.readTextFile(candidatePath);
  } catch (error) {
    deps.stderr.write(`Failed to read source or candidate file: ${errorMessage(error)}\n`);
    return 1;
  }

  if (sourceNowExists !== metadata.sourceExisted || sha256Hex(currentSourceText) !== metadata.sourceSha256) {
    deps.stderr.write(
      `Source file ${sourcePath} changed on disk since the draft was created. Re-run "kimi config draft ${target}" and re-apply your edits; source file was left untouched.\n`,
    );
    return 1;
  }

  const masker = await import('@moonshot-ai/agent-core-v2');
  const { tokenValues } = masker.maskConfigSecrets(currentSourceText, { nonce: metadata.nonce });
  const secrets = [...tokenValues.values()];
  const restored = masker.restoreConfigSecrets(draftText, tokenValues, metadata.nonce);
  if (!restored.ok) {
    deps.stderr.write(
      `${masker.redactSecretValues(restored.error, secrets)}\nSource file was not modified; candidate kept at ${candidatePath}.\n`,
    );
    return 1;
  }

  let warnings: string | undefined;
  try {
    const warning =
      target === 'config'
        ? await deps.validateConfigToml(restored.text, sourcePath)
        : await deps.validateTuiToml(restored.text, sourcePath);
    warnings = warning === undefined ? undefined : warning;
  } catch (error) {
    const details = masker.redactSecretValues(formatValidationError(error), secrets);
    deps.stderr.write(
      `Candidate failed validation; source file was not modified.\n${details}\nFix ${candidatePath} and re-run apply.\n`,
    );
    return 1;
  }

  let backupPath: string | undefined;
  try {
    const mode = sourceNowExists ? statSync(sourcePath).mode & 0o777 : 0o600;
    if (sourceNowExists) {
      backupPath = await writeBackup(sourcePath, mode, deps.now());
    }
    await writeFileAtomic(sourcePath, restored.text, mode);
  } catch (error) {
    deps.stderr.write(`Failed to write ${sourcePath}: ${errorMessage(error)}\n`);
    return 1;
  }

  for (const path of [candidatePath, metaPath]) {
    await rm(path, { force: true }).catch(() => undefined);
  }

  deps.stdout.write(
    formatApplySummary({
      target,
      sourcePath,
      backupPath,
      resolvedCount: restored.resolvedCount,
      originalText: currentSourceText,
      nextText: restored.text,
      warnings: warnings === undefined ? undefined : masker.redactSecretValues(warnings, secrets),
    }),
  );
  return 0;
}

export function registerConfigCommand(parent: Command, deps?: Partial<ConfigToolDeps>): void {
  const config = parent
    .command('config')
    .description('Inspect and edit Kimi Code config files with secret values masked.');

  config
    .command('draft')
    .description('Create a masked candidate TOML file to Read and Edit, leaving the original untouched.')
    .argument('[target]', 'Config target: config or tui.', 'config')
    .option('--path <path>', 'Source TOML path. Defaults to the active config.toml or tui.toml.')
    .option('--candidate <path>', 'Candidate TOML path. Defaults to <name>-new.toml next to the source.')
    .option('--print', 'Print masked TOML to stdout without writing any files.', false)
    .action(async (target: string, options: Omit<ConfigDraftOptions, 'target'>) => {
      await runConfigDraftCommand(deps, { ...options, target });
    });

  config
    .command('apply')
    .description('Restore secret placeholders locally, validate, back up, and apply a masked candidate.')
    .argument('[target]', 'Config target: config or tui.', 'config')
    .option('--path <path>', 'Source TOML path. Defaults to the active config.toml or tui.toml.')
    .option('--candidate <path>', 'Candidate TOML path to apply. Defaults to <name>-new.toml next to the source.')
    .action(async (target: string, options: Omit<ConfigApplyOptions, 'target'>) => {
      await runConfigApplyCommand(deps, { ...options, target });
    });
}

async function runConfigDraftCommand(
  deps: Partial<ConfigToolDeps> | undefined,
  options: ConfigDraftOptions,
): Promise<void> {
  const resolved = resolveDeps(deps);
  const code = await handleConfigDraft(resolved, options);
  if (code !== 0) resolved.exit(code);
}

async function runConfigApplyCommand(
  deps: Partial<ConfigToolDeps> | undefined,
  options: ConfigApplyOptions,
): Promise<void> {
  const resolved = resolveDeps(deps);
  const code = await handleConfigApply(resolved, options);
  if (code !== 0) resolved.exit(code);
}

async function defaultValidateConfigToml(text: string, path: string): Promise<string | void> {
  const { validateConfigTomlV2 } = await import('../v2/validate-config');
  return validateConfigTomlV2(text, path);
}

function resolveDeps(deps: Partial<ConfigToolDeps> | undefined): ResolvedConfigToolDeps {
  return {
    now: deps?.now ?? (() => new Date()),
    nonce: deps?.nonce ?? (() => randomBytes(6).toString('hex')),
    validateTuiToml:
      deps?.validateTuiToml ??
      ((text) => {
        parseTuiConfig(text);
      }),
    stdout: deps?.stdout ?? process.stdout,
    stderr: deps?.stderr ?? process.stderr,
    exit: deps?.exit ?? ((code) => process.exit(code)),
    cwd: deps?.cwd ?? (() => process.cwd()),
    fileExists: deps?.fileExists ?? existsSync,
    readTextFile: deps?.readTextFile ?? ((path) => readFile(path, 'utf-8')),
    defaultConfigPath: deps?.defaultConfigPath ?? (() => resolveConfigPath({})),
    defaultTuiConfigPath: deps?.defaultTuiConfigPath ?? getTuiConfigPath,
    validateConfigToml: deps?.validateConfigToml ?? defaultValidateConfigToml,
  };
}

interface ConfigPaths {
  readonly target: ConfigTarget;
  readonly sourcePath: string;
  readonly candidatePath: string;
}

async function resolveConfigPaths(
  deps: ResolvedConfigToolDeps,
  options: { readonly target?: string; readonly path?: string; readonly candidate?: string },
): Promise<ConfigPaths | undefined> {
  const rawTarget = options.target ?? 'config';
  if (rawTarget !== 'config' && rawTarget !== 'tui') {
    deps.stderr.write(`Unknown config target "${rawTarget}". Expected "config" or "tui".\n`);
    return undefined;
  }
  const target: ConfigTarget = rawTarget;
  const sourcePath = await resolveSourcePath(deps, target, options.path);
  const candidatePath = resolveCandidatePath(deps, sourcePath, options.candidate);
  if (pathsEqual(sourcePath, candidatePath)) {
    deps.stderr.write('Candidate path must differ from the source config path.\n');
    return undefined;
  }
  return { target, sourcePath, candidatePath };
}

async function resolveSourcePath(
  deps: ResolvedConfigToolDeps,
  target: ConfigTarget,
  input: string | undefined,
): Promise<string> {
  if (input !== undefined) return resolveInputPath(input, deps.cwd());
  return target === 'config' ? deps.defaultConfigPath() : deps.defaultTuiConfigPath();
}

function resolveCandidatePath(
  deps: ResolvedConfigToolDeps,
  sourcePath: string,
  input: string | undefined,
): string {
  if (input !== undefined) return resolveInputPath(input, deps.cwd());
  const stem = basename(sourcePath).replace(/\.toml$/i, '');
  return join(dirname(sourcePath), `${stem}-new.toml`);
}

function resolveInputPath(input: string, cwd: string): string {
  return isAbsolute(input) ? input : resolve(cwd, input);
}

function pathsEqual(a: string, b: string): boolean {
  const left = resolve(a);
  const right = resolve(b);
  return process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

function metadataPath(candidatePath: string): string {
  return `${candidatePath}.mask.json`;
}

function parseMetadata(text: string): MaskMetadata {
  const value = JSON.parse(text) as Partial<MaskMetadata> | null;
  if (
    value === null ||
    typeof value !== 'object' ||
    value.version !== 1 ||
    (value.target !== 'config' && value.target !== 'tui') ||
    typeof value.sourcePath !== 'string' ||
    typeof value.sourceExisted !== 'boolean' ||
    typeof value.sourceSha256 !== 'string' ||
    typeof value.nonce !== 'string'
  ) {
    throw new Error('Invalid mask metadata');
  }
  return value as MaskMetadata;
}

async function writeFileAtomic(filePath: string, content: string, mode: number): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${String(process.pid)}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await writeFile(tempPath, content, { encoding: 'utf-8', mode });
    await chmod(tempPath, mode);
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function writeBackup(sourcePath: string, mode: number, now: Date): Promise<string> {
  const bytes = await readFile(sourcePath);
  const base = `${sourcePath}.${formatTimestamp(now)}.bak`;
  let candidate = base;
  let attempt = 0;
  for (;;) {
    try {
      await writeFile(candidate, bytes, { mode, flag: 'wx' });
      await chmod(candidate, mode);
      return candidate;
    } catch (error) {
      if (!isNodeErrorCode(error, 'EEXIST')) throw error;
      attempt += 1;
      candidate = `${base}.${String(attempt)}`;
    }
  }
}

function formatTimestamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return (
    `${String(date.getFullYear())}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf-8').digest('hex');
}

function formatDraftSummary(
  target: ConfigTarget,
  sourcePath: string,
  sourceExisted: boolean,
  candidatePath: string,
  masked: {
    readonly tokenValues: ReadonlyMap<string, string>;
    readonly placeholderCount: number;
  },
  previewOf: (secret: string) => string,
): string {
  const lines = [
    `Masked draft: ${candidatePath}`,
    `Source (do not edit or Read raw): ${sourcePath} (${sourceExisted ? 'exists' : 'missing; new file on apply'})`,
    `Secret placeholders: ${String(masked.placeholderCount)} occurrence(s), ${String(masked.tokenValues.size)} distinct value(s)`,
  ];
  if (masked.tokenValues.size > 0) {
    lines.push('Placeholder previews (hints only; never write these previews into files):');
    for (const [token, secret] of masked.tokenValues) {
      lines.push(`  ${token} -> ${previewOf(secret)}`);
    }
  }
  lines.push(
    'Rules: Read and Edit only the draft file. Keep tokens unchanged to preserve a secret; reuse a token to share that secret; replace a token with a user-provided value to rotate it. api_key_env and oauth references are already visible.',
    `Validate: kimi doctor ${target} ${quoteShellArg(candidatePath)}`,
    `Apply:    kimi config apply ${target} --path ${quoteShellArg(sourcePath)} --candidate ${quoteShellArg(candidatePath)}`,
    '',
  );
  return lines.join('\n');
}

function formatApplySummary(input: {
  readonly target: ConfigTarget;
  readonly sourcePath: string;
  readonly backupPath: string | undefined;
  readonly resolvedCount: number;
  readonly originalText: string;
  readonly nextText: string;
  readonly warnings: string | undefined;
}): string {
  const changes = diffKeyPaths(input.originalText, input.nextText);
  const lines = [
    `Updated ${input.sourcePath}`,
    `Backup: ${input.backupPath ?? 'none (new file)'}`,
    `Secret placeholders resolved locally: ${String(input.resolvedCount)}`,
    'Changes (key paths only, values omitted):',
  ];
  if (changes.length === 0) {
    lines.push('  (no key changes)');
  } else {
    for (const entry of changes.slice(0, CHANGE_SUMMARY_LIMIT)) {
      lines.push(`  ${entry.kind} ${entry.path}`);
    }
    if (changes.length > CHANGE_SUMMARY_LIMIT) {
      lines.push(`  ... and ${String(changes.length - CHANGE_SUMMARY_LIMIT)} more`);
    }
  }
  if (input.warnings !== undefined && input.warnings.length > 0) {
    lines.push('Warnings:');
    for (const line of input.warnings.split('\n')) lines.push(`  ${line}`);
  }
  lines.push(
    input.target === 'config'
      ? 'Reload: run /reload in the TUI (only while idle), or start a new session.'
      : 'Reload: run /reload-tui in the TUI (or /reload for both files), or start a new session.',
    '',
  );
  return lines.join('\n');
}

function diffKeyPaths(originalText: string, nextText: string): DiffEntry[] {
  try {
    const before = originalText.trim().length === 0 ? {} : (parseToml(originalText) as unknown);
    const after = nextText.trim().length === 0 ? {} : (parseToml(nextText) as unknown);
    const entries: DiffEntry[] = [];
    walkDiff(before, after, [], entries);
    entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.kind.localeCompare(b.kind)));
    return entries;
  } catch {
    return [];
  }
}

function walkDiff(before: unknown, after: unknown, path: readonly string[], out: DiffEntry[]): void {
  if (isPlainRecord(before) && isPlainRecord(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
    for (const key of keys) {
      const childPath = [...path, key];
      const inBefore = Object.hasOwn(before, key);
      const inAfter = Object.hasOwn(after, key);
      if (!inBefore) out.push({ kind: '+', path: childPath.join('.') });
      else if (!inAfter) out.push({ kind: '-', path: childPath.join('.') });
      else walkDiff(before[key], after[key], childPath, out);
    }
    return;
  }
  if (canonicalJson(before) !== canonicalJson(after)) {
    out.push({ kind: '~', path: path.length === 0 ? '<root>' : path.join('.') });
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) => {
    if (isPlainRecord(entry)) {
      return Object.fromEntries(Object.keys(entry).toSorted().map((key) => [key, entry[key]]));
    }
    return entry;
  });
}

function formatValidationError(error: unknown): string {
  const issues = extractIssues(error);
  if (issues !== undefined) {
    return ['Validation issues:', ...issues.map((issue) => `  ${formatIssuePath(issue.path)}: ${issue.message}`)].join('\n');
  }
  return errorMessage(error);
}

function extractIssues(
  error: unknown,
): readonly { readonly path: readonly PropertyKey[]; readonly message: string }[] | undefined {
  if (typeof error === 'object' && error !== null) {
    const details = 'details' in error ? (error as { details?: unknown }).details : undefined;
    if (typeof details === 'object' && details !== null && 'validationIssues' in details) {
      const list = (details as { validationIssues?: unknown }).validationIssues;
      if (Array.isArray(list) && list.every(isIssueLike)) return list;
    }
  }
  if (error instanceof z.ZodError) return error.issues;
  if (error instanceof Error && error.cause instanceof z.ZodError) return error.cause.issues;
  return undefined;
}

function isIssueLike(value: unknown): value is { path: readonly PropertyKey[]; message: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'message' in value &&
    typeof (value as { message?: unknown }).message === 'string' &&
    'path' in value &&
    Array.isArray((value as { path?: unknown }).path)
  );
}

function formatIssuePath(path: readonly PropertyKey[]): string {
  if (path.length === 0) return '<root>';
  return path
    .map((segment, index) => {
      const text = String(segment);
      if (typeof segment === 'number') return `[${text}]`;
      return index === 0 ? camelToSnake(text) : `.${camelToSnake(text)}`;
    })
    .join('')
    .replaceAll('.[', '[');
}

function camelToSnake(value: string): string {
  return value.replaceAll(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`);
}

function quoteShellArg(value: string): string {
  if (value.length > 0 && /^[A-Za-z0-9_@%+=:,./-]+$/.test(value)) return value;
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function isNodeErrorCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === code;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
