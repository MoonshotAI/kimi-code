import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, realpathSync, statSync, type Stats } from 'node:fs';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

import type { Command } from 'commander';
import { parse as parseToml } from 'smol-toml';
import { z } from 'zod';

import { getTuiConfigPath, parseTuiConfig } from '#/tui/config';
import { getDataDir } from '#/utils/paths';

import type { DoctorDeps } from './doctor';

export type ConfigTarget = 'config' | 'tui';

export interface ConfigToolDeps extends DoctorDeps {
  readonly now?: () => Date;
  readonly nonce?: () => string;
  readonly homeDir?: () => string;
  readonly cliCommand?: () => string;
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
  readonly realSourcePath: string;
  readonly sourceExisted: boolean;
  readonly sourceSha256: string;
  readonly nonce: string;
}

interface SourceState {
  readonly sourceExisted: boolean;
  readonly realSourcePath: string;
  readonly text: string;
}

interface ConfigPaths {
  readonly target: ConfigTarget;
  readonly sourcePath: string;
  readonly candidatePath: string;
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
  const paths = await resolveConfigPaths(deps, options, { forWrite: options.print !== true });
  if (paths === undefined) return 1;
  const { target, sourcePath, candidatePath } = paths;

  const initial = await readSourceState(deps, sourcePath);
  if (!initial.ok) {
    deps.stderr.write(initial.error);
    return 1;
  }
  const { sourceExisted, realSourcePath, text: originalText } = initial.state;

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

  const previewOf = (secret: string): string => masker.formatSecretPreview(secret);

  if (options.print === true) {
    deps.stdout.write(formatPrintableMasked(sourcePath, sourceExisted, masked.maskedText, masked.tokenValues, previewOf));
    return 0;
  }

  const metadata: MaskMetadata = {
    version: 1,
    target,
    sourcePath: resolve(sourcePath),
    realSourcePath,
    sourceExisted,
    sourceSha256: sha256Hex(originalText),
    nonce: masked.nonce,
  };
  const candidateText =
    originalText.trim().length === 0 ? `# ${candidatePath}\n` : masked.maskedText;

  try {
    await writeFileAtomic(candidatePath, candidateText, 0o600);
    await writeFileAtomic(metadataPath(candidatePath), `${JSON.stringify(metadata, null, 2)}\n`, 0o600);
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
      masked.tokenValues,
      masked.placeholderCount,
      previewOf,
      deps.cliCommand(),
    ),
  );
  return 0;
}

export async function handleConfigApply(
  depsInput: ConfigToolDeps,
  options: ConfigApplyOptions = {},
): Promise<number> {
  const deps = resolveDeps(depsInput);
  const paths = await resolveConfigPaths(deps, options, { forWrite: true });
  if (paths === undefined) return 1;
  const { target, sourcePath, candidatePath } = paths;

  let draftText = '';
  try {
    draftText = await deps.readTextFile(candidatePath);
  } catch (error) {
    deps.stderr.write(
      isNodeErrorCode(error, 'ENOENT')
        ? `Candidate file not found: ${candidatePath}. Run draft first to create a masked candidate.\n`
        : `Cannot read candidate ${candidatePath}: ${errorMessage(error)}\n`,
    );
    return 1;
  }

  const metaPath = metadataPath(candidatePath);
  let metadata: MaskMetadata;
  try {
    metadata = parseMetadata(await deps.readTextFile(metaPath));
  } catch {
    deps.stderr.write(
      `Mask metadata missing or invalid for ${candidatePath}. Re-run draft for this target and re-apply your edits.\n`,
    );
    return 1;
  }

  if (metadata.target !== target || canonicalPath(metadata.sourcePath) !== canonicalPath(sourcePath)) {
    deps.stderr.write(
      'Candidate mask metadata does not match the requested target or source path. Re-run draft for this target.\n',
    );
    return 1;
  }

  const initial = await readSourceState(deps, sourcePath);
  if (!initial.ok) {
    deps.stderr.write(initial.error);
    return 1;
  }
  if (!sourceMatchesMetadata(initial.state, metadata)) {
    return reportSourceConflict(deps, target, sourcePath, candidatePath);
  }

  const masker = await import('@moonshot-ai/agent-core-v2');
  const maskedSource = masker.maskConfigSecrets(initial.state.text, { nonce: metadata.nonce });
  const secrets = [...maskedSource.tokenValues.values()];
  const restored = masker.restoreConfigSecrets(draftText, maskedSource);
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
        ? await deps.validateConfigToml(restored.text, metadata.realSourcePath)
        : await deps.validateTuiToml(restored.text, metadata.realSourcePath);
    warnings = warning === undefined ? undefined : warning;
  } catch (error) {
    const details = masker.redactSecretValues(formatValidationError(error), secrets);
    deps.stderr.write(
      `Candidate failed validation; source file was not modified.\n${details}\nFix ${candidatePath} and re-run apply.\n`,
    );
    return 1;
  }

  const rechecked = await readSourceState(deps, sourcePath);
  if (!rechecked.ok) {
    deps.stderr.write(rechecked.error);
    return 1;
  }
  if (!sourceMatchesMetadata(rechecked.state, metadata)) {
    return reportSourceConflict(deps, target, sourcePath, candidatePath);
  }

  const mode = rechecked.state.sourceExisted
    ? statSync(rechecked.state.realSourcePath).mode & 0o777
    : 0o600;
  const tempPath = `${metadata.realSourcePath}.${String(process.pid)}.${randomBytes(4).toString('hex')}.tmp`;
  let backupPath: string | undefined;
  try {
    await mkdir(dirname(metadata.realSourcePath), { recursive: true });
    await writeFile(tempPath, restored.text, { encoding: 'utf-8', mode });
    await chmod(tempPath, mode);

    if (rechecked.state.sourceExisted) {
      backupPath = await writeBackupBytes(
        sourcePath,
        Buffer.from(rechecked.state.text, 'utf-8'),
        mode,
        deps.now(),
      );
    }

    const beforeRename = await readSourceState(deps, sourcePath);
    if (!beforeRename.ok || !sourceMatchesMetadata(beforeRename.state, metadata)) {
      if (backupPath !== undefined) await rm(backupPath, { force: true }).catch(() => undefined);
      return reportSourceConflict(deps, target, sourcePath, candidatePath);
    }

    await rename(tempPath, metadata.realSourcePath);
  } catch (error) {
    deps.stderr.write(`Failed to write ${sourcePath}: ${errorMessage(error)}\n`);
    return 1;
  } finally {
    await rm(tempPath, { force: true }).catch(() => undefined);
  }

  const leftoverDraftFiles: string[] = [];
  for (const path of [candidatePath, metaPath]) {
    try {
      await rm(path, { force: true });
    } catch {
      leftoverDraftFiles.push(path);
    }
  }

  deps.stdout.write(
    formatApplySummary({
      target,
      sourcePath,
      backupPath,
      resolvedCount: restored.resolvedCount,
      originalText: rechecked.state.text,
      nextText: restored.text,
      warnings: warnings === undefined ? undefined : masker.redactSecretValues(warnings, secrets),
      leftoverDraftFiles,
    }),
  );
  if (leftoverDraftFiles.length > 0) {
    deps.stderr.write(
      `Warning: source was updated, but draft cleanup failed for: ${leftoverDraftFiles.join(', ')}. Remove them manually and do not re-run apply on them.\n`,
    );
  }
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
    .option('--path <path>', 'Source TOML path with the same schema as the target (not project local.toml).')
    .option('--candidate <path>', 'Candidate TOML path. Defaults to <name>-new.toml next to the source.')
    .option('--print', 'Print masked TOML and preview comments to stdout without writing files.', false)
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
    homeDir: deps?.homeDir ?? homedir,
    cliCommand: deps?.cliCommand ?? defaultCliCommand,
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
    defaultConfigPath: deps?.defaultConfigPath ?? (() => join(getDataDir(), 'config.toml')),
    defaultTuiConfigPath: deps?.defaultTuiConfigPath ?? getTuiConfigPath,
    validateConfigToml: deps?.validateConfigToml ?? defaultValidateConfigToml,
  };
}

function defaultCliCommand(): string {
  const entry = process.argv[1];
  const exeBase = basename(process.execPath).toLowerCase();
  if (exeBase === 'node' || exeBase === 'node.exe') {
    if (entry !== undefined && /\.(?:mjs|cjs)$/i.test(entry)) {
      return `${quoteShellArg(process.execPath)} ${quoteShellArg(resolve(entry))}`;
    }
    return 'kimi';
  }
  return quoteShellArg(process.execPath);
}

async function resolveConfigPaths(
  deps: ResolvedConfigToolDeps,
  options: { readonly target?: string; readonly path?: string; readonly candidate?: string },
  mode: { readonly forWrite: boolean },
): Promise<ConfigPaths | undefined> {
  const rawTarget = options.target ?? 'config';
  if (rawTarget !== 'config' && rawTarget !== 'tui') {
    deps.stderr.write(`Unknown config target "${rawTarget}". Expected "config" or "tui".\n`);
    return undefined;
  }
  const target: ConfigTarget = rawTarget;
  const defaultPath = target === 'config' ? await deps.defaultConfigPath() : deps.defaultTuiConfigPath();
  const sourcePath =
    options.path !== undefined
      ? resolveInputPath(options.path, deps.cwd(), deps.homeDir())
      : resolveInputPath(defaultPath, deps.cwd(), deps.homeDir());
  const stem = basename(sourcePath).replace(/\.toml$/i, '');
  const candidatePath =
    options.candidate !== undefined
      ? resolveInputPath(options.candidate, deps.cwd(), deps.homeDir())
      : join(dirname(sourcePath), `${stem}-new.toml`);

  const defaultConfigResolved = resolveInputPath(await deps.defaultConfigPath(), deps.cwd(), deps.homeDir());
  const defaultTuiResolved = resolveInputPath(deps.defaultTuiConfigPath(), deps.cwd(), deps.homeDir());
  const cCandidate = canonicalPath(candidatePath);
  const reserved = [
    canonicalPath(sourcePath),
    canonicalPath(defaultConfigResolved),
    canonicalPath(defaultTuiResolved),
  ];
  if (reserved.some((item) => item === cCandidate)) {
    deps.stderr.write(
      'Candidate path must differ from the source config and active config.toml / tui.toml files.\n',
    );
    return undefined;
  }

  if (mode.forWrite) {
    const ownershipError = await checkCandidateOwnershipError(deps, candidatePath, target, sourcePath);
    if (ownershipError !== undefined) {
      deps.stderr.write(ownershipError);
      return undefined;
    }
  }

  return { target, sourcePath, candidatePath };
}

async function checkCandidateOwnershipError(
  deps: ResolvedConfigToolDeps,
  candidatePath: string,
  target: ConfigTarget,
  sourcePath: string,
): Promise<string | undefined> {
  let stats: Stats | undefined;
  try {
    stats = lstatOrUndefined(candidatePath);
  } catch (error) {
    return `Cannot inspect candidate path ${candidatePath}: ${errorMessage(error)}\n`;
  }
  if (stats === undefined) return undefined;
  if (stats.isSymbolicLink()) {
    return `Candidate path is a symbolic link; choose another --candidate path: ${candidatePath}\n`;
  }
  try {
    const existingMeta = parseMetadata(await deps.readTextFile(metadataPath(candidatePath)));
    if (
      existingMeta.target !== target ||
      canonicalPath(existingMeta.sourcePath) !== canonicalPath(sourcePath)
    ) {
      return `Candidate file belongs to a different draft target or source: ${candidatePath}. Choose another --candidate path.\n`;
    }
  } catch {
    return `Candidate file already exists and was not created by draft here: ${candidatePath}. Choose another --candidate path, or remove it after checking its contents.\n`;
  }
  return undefined;
}

async function readSourceState(
  deps: ResolvedConfigToolDeps,
  sourcePath: string,
): Promise<{ ok: true; state: SourceState } | { ok: false; error: string }> {
  let stats: Stats | undefined;
  try {
    stats = lstatOrUndefined(sourcePath);
  } catch (error) {
    return { ok: false, error: `Cannot access ${sourcePath}: ${errorMessage(error)}\n` };
  }
  let realSourcePath = sourcePath;
  if (stats !== undefined && stats.isSymbolicLink()) {
    try {
      realSourcePath = realpathSync(sourcePath);
    } catch (error) {
      return {
        ok: false,
        error: `Symbolic link ${sourcePath} points to an unreadable or missing target: ${errorMessage(error)}\n`,
      };
    }
  }
  realSourcePath = resolve(realSourcePath);
  try {
    const text = await deps.readTextFile(realSourcePath);
    return { ok: true, state: { sourceExisted: true, realSourcePath, text } };
  } catch (error) {
    if (isNodeErrorCode(error, 'ENOENT')) {
      if (stats !== undefined && stats.isSymbolicLink()) {
        return { ok: false, error: `Symbolic link target of ${sourcePath} does not exist.\n` };
      }
      return { ok: true, state: { sourceExisted: false, realSourcePath, text: '' } };
    }
    return { ok: false, error: `Cannot read ${sourcePath}: ${errorMessage(error)}\n` };
  }
}

function sourceMatchesMetadata(state: SourceState, metadata: MaskMetadata): boolean {
  return (
    state.sourceExisted === metadata.sourceExisted &&
    canonicalPath(state.realSourcePath) === canonicalPath(metadata.realSourcePath) &&
    sha256Hex(state.text) === metadata.sourceSha256
  );
}

function reportSourceConflict(
  deps: ResolvedConfigToolDeps,
  target: ConfigTarget,
  sourcePath: string,
  candidatePath: string,
): number {
  deps.stderr.write(
    `Source file ${sourcePath} changed on disk since the draft was created. Nothing was overwritten by apply. Your candidate is kept at ${candidatePath} for reference. Re-running draft creates a fresh candidate from the current source and starts with a new placeholder set, so copy or re-apply your intended edits (without reusing old placeholders) after running "draft ${target}".\n`,
  );
  return 1;
}

function resolveInputPath(input: string, cwd: string, home: string): string {
  let expanded = input;
  if (input === '~') expanded = home;
  else if (input.startsWith('~/') || (process.platform === 'win32' && input.startsWith('~\\'))) {
    expanded = join(home, input.slice(2));
  }
  return isAbsolute(expanded) ? resolve(expanded) : resolve(cwd, expanded);
}

function canonicalPath(p: string): string {
  try {
    return normalizeCase(realpathSync(p));
  } catch {
    const parent = dirname(p);
    if (parent === p) return normalizeCase(resolve(p));
    return normalizeCase(join(canonicalPath(parent), basename(p)));
  }
}

function normalizeCase(p: string): string {
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

function lstatOrUndefined(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if (isNodeErrorCode(error, 'ENOENT')) return undefined;
    throw error;
  }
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
    typeof value.realSourcePath !== 'string' ||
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

async function writeBackupBytes(
  sourcePath: string,
  bytes: Uint8Array,
  mode: number,
  now: Date,
): Promise<string> {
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

function formatPreviewLines(
  tokenValues: ReadonlyMap<string, string>,
  previewOf: (secret: string) => string,
): string[] {
  if (tokenValues.size === 0) return [];
  const lines = ['Placeholder previews (hints only; never write these previews into files):'];
  for (const [token, secret] of tokenValues) {
    lines.push(`  ${token} -> ${previewOf(secret)}`);
  }
  return lines;
}

function formatPrintableMasked(
  sourcePath: string,
  sourceExisted: boolean,
  maskedText: string,
  tokenValues: ReadonlyMap<string, string>,
  previewOf: (secret: string) => string,
): string {
  if (!sourceExisted) {
    return `# ${sourcePath} does not exist; built-in defaults apply (no file written).\n`;
  }
  const header = [
    `# Masked view of ${sourcePath} (valid TOML; hints are comments only, never write previews into files):`,
    ...formatPreviewLines(tokenValues, previewOf).map((line) => `# ${line}`),
  ];
  return `${header.join('\n')}\n${maskedText}`;
}

function formatDraftSummary(
  target: ConfigTarget,
  sourcePath: string,
  sourceExisted: boolean,
  candidatePath: string,
  tokenValues: ReadonlyMap<string, string>,
  placeholderCount: number,
  previewOf: (secret: string) => string,
  cliCommand: string,
): string {
  const lines = [
    `Masked draft: ${candidatePath}`,
    `Source (do not edit or Read raw): ${sourcePath} (${sourceExisted ? 'exists' : 'missing; new file on apply'})`,
    `Secret placeholders: ${String(placeholderCount)} occurrence(s), ${String(tokenValues.size)} distinct value(s)`,
    ...formatPreviewLines(tokenValues, previewOf),
    'Rules: Read and Edit only the draft file. Keep tokens unchanged to preserve a secret; reuse a token to share that secret; replace a token with a user-provided value to rotate it. api_key_env and oauth references are already visible.',
    `Validate: ${cliCommand} doctor ${target} ${quoteShellArg(candidatePath)}`,
    `Apply:    ${cliCommand} config apply ${target} --path ${quoteShellArg(sourcePath)} --candidate ${quoteShellArg(candidatePath)}`,
    '',
  ];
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
  readonly leftoverDraftFiles: readonly string[];
}): string {
  const changes = diffKeyPaths(input.originalText, input.nextText);
  const lines = [
    `Updated ${input.sourcePath}`,
    `Backup: ${input.backupPath ?? 'none (new file)'}`,
  ];
  if (input.backupPath !== undefined) {
    lines.push(
      `Restore from backup (local byte copy, secrets stay out of output): cp ${quoteShellArg(input.backupPath)} ${quoteShellArg(input.sourcePath)}`,
    );
  }
  lines.push(
    `Secret placeholders resolved locally: ${String(input.resolvedCount)}`,
    'Changes (key paths only, values omitted):',
  );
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
  if (input.leftoverDraftFiles.length > 0) {
    lines.push(
      `Cleanup warning: draft files were not removed (${input.leftoverDraftFiles.join(', ')}); remove them manually, do not re-run apply on them.`,
    );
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
    const cleanBefore = originalText.replace(/^\uFEFF/, '');
    const cleanNext = nextText.replace(/^\uFEFF/, '');
    const before = cleanBefore.trim().length === 0 ? {} : (parseToml(cleanBefore) as unknown);
    const after = cleanNext.trim().length === 0 ? {} : (parseToml(cleanNext) as unknown);
    const entries: DiffEntry[] = [];
    walkDiff(before, after, [], entries);
    return entries.toSorted((a, b) =>
      a.path < b.path ? -1 : a.path > b.path ? 1 : a.kind.localeCompare(b.kind),
    );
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
