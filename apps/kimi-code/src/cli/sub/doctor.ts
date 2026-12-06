import { existsSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

import type { Command } from 'commander';
import type { z } from 'zod';

import { t } from '#/i18n';
import { getDataDir } from '#/utils/paths';

interface WritableLike {
  write(chunk: string): boolean;
}

type MaybePromise<T> = T | Promise<T>;

export interface DoctorDeps {
  readonly cwd: () => string;
  readonly defaultConfigPath: () => MaybePromise<string>;
  readonly defaultTuiConfigPath: () => MaybePromise<string>;
  readonly stdout: WritableLike;
  readonly stderr: WritableLike;
  readonly exit: (code: number) => never;
  readonly fileExists?: (path: string) => boolean;
  readonly readTextFile?: (path: string) => Promise<string>;
  readonly validateConfigToml?: (text: string, path: string) => MaybePromise<string | void>;
}

export interface DoctorOptions {
  readonly target?: 'config' | 'tui';
  readonly path?: string;
}

interface CheckSpec {
  readonly label: 'config.toml' | 'tui.toml';
  readonly path: string;
  readonly explicit: boolean;
  readonly parse: (text: string, path: string) => MaybePromise<string | void>;
}

interface CheckResult {
  readonly label: CheckSpec['label'];
  readonly path: string;
  readonly status: 'OK' | 'SKIP' | 'ERROR';
  readonly message?: string;
}

interface ResolvedDoctorDeps {
  readonly cwd: () => string;
  readonly defaultConfigPath: () => MaybePromise<string>;
  readonly defaultTuiConfigPath: () => MaybePromise<string>;
  readonly stdout: WritableLike;
  readonly stderr: WritableLike;
  readonly exit: (code: number) => never;
  readonly fileExists: (path: string) => boolean;
  readonly readTextFile: (path: string) => Promise<string>;
  readonly validateConfigToml: (text: string, path: string) => MaybePromise<string | void>;
}

export async function handleDoctor(deps: DoctorDeps, options: DoctorOptions): Promise<number> {
  const resolved = resolveDeps(deps);
  const cwd = resolved.cwd();
  const specs = await buildCheckSpecs(resolved, options, cwd);
  const results = await Promise.all(specs.map((spec) => checkTomlFile(resolved, spec)));

  const issueCount = results.filter((result) => result.status === 'ERROR').length;
  const text = issueCount === 0 ? formatSuccess(results) : formatFailure(results, issueCount);
  if (issueCount === 0) {
    resolved.stdout.write(text);
  } else {
    resolved.stderr.write(text);
  }
  return issueCount === 0 ? 0 : 1;
}

export function registerDoctorCommand(parent: Command, deps?: Partial<DoctorDeps>): void {
  const doctor = parent
    .command('doctor')
    .description(t('cli.commandDescriptions.doctor'))
    .action(async () => {
      await runDoctorCommand(deps, {});
    });

  doctor
    .command('config')
    .description(t('cli.commandDescriptions.doctorConfig'))
    .argument('[path]', t('cli.optionDescriptions.doctorConfigPath'))
    .action(async (path: string | undefined) => {
      await runDoctorCommand(deps, { target: 'config', path });
    });

  doctor
    .command('tui')
    .description(t('cli.commandDescriptions.doctorTui'))
    .argument('[path]', t('cli.optionDescriptions.doctorTuiPath'))
    .action(async (path: string | undefined) => {
      await runDoctorCommand(deps, { target: 'tui', path });
    });
}

async function runDoctorCommand(
  deps: Partial<DoctorDeps> | undefined,
  options: DoctorOptions,
): Promise<void> {
  const resolved = resolveDeps(deps);
  const code = await handleDoctor(resolved, options);
  if (code !== 0) resolved.exit(code);
}

function resolveDeps(deps: Partial<DoctorDeps> | DoctorDeps | undefined): ResolvedDoctorDeps {
  return {
    cwd: deps?.cwd ?? (() => process.cwd()),
    defaultConfigPath: deps?.defaultConfigPath ?? (() => join(getDataDir(), 'config.toml')),
    // `#/tui/config` pulls the zod schema stack; resolve the default lazily so
    // registering the command group stays free of it.
    defaultTuiConfigPath:
      deps?.defaultTuiConfigPath ??
      (async () => {
        const { getTuiConfigPath } = await import('#/tui/config');
        return getTuiConfigPath();
      }),
    stdout: deps?.stdout ?? process.stdout,
    stderr: deps?.stderr ?? process.stderr,
    exit: deps?.exit ?? ((code) => process.exit(code)),
    fileExists: deps?.fileExists ?? existsSync,
    readTextFile: deps?.readTextFile ?? ((path) => Bun.file(path).text()),
    validateConfigToml:
      deps?.validateConfigToml ??
      (async (text, filePath) => {
        // Default v2 route: validate with the agent-core-v2 section registry
        // instead of a whole-document schema. Loaded lazily so the v2 module
        // graph stays off the doctor's startup path.
        const { validateConfigTomlV2 } = await import('../v2/validate-config');
        return validateConfigTomlV2(text, filePath);
      }),
  };
}

async function buildCheckSpecs(
  deps: ResolvedDoctorDeps,
  options: DoctorOptions,
  cwd: string,
): Promise<CheckSpec[]> {
  if (options.target === 'config') {
    return [
      makeConfigSpec(
        await resolveConfigTargetPath(deps, options.path, cwd),
        options.path !== undefined,
        deps,
      ),
    ];
  }

  if (options.target === 'tui') {
    return [
      makeTuiSpec(await resolveTuiTargetPath(deps, options.path, cwd), options.path !== undefined),
    ];
  }

  return [
    makeConfigSpec(await deps.defaultConfigPath(), false, deps),
    makeTuiSpec(await deps.defaultTuiConfigPath(), false),
  ];
}

function makeConfigSpec(path: string, explicit: boolean, deps: ResolvedDoctorDeps): CheckSpec {
  return {
    label: 'config.toml',
    path,
    explicit,
    parse: (text, filePath) => {
      return deps.validateConfigToml(text, filePath);
    },
  };
}

function makeTuiSpec(path: string, explicit: boolean): CheckSpec {
  return {
    label: 'tui.toml',
    path,
    explicit,
    parse: async (text) => {
      const { parseTuiConfig } = await import('#/tui/config');
      parseTuiConfig(text);
    },
  };
}

async function checkTomlFile(deps: ResolvedDoctorDeps, spec: CheckSpec): Promise<CheckResult> {
  if (!deps.fileExists(spec.path)) {
    return {
      label: spec.label,
      path: spec.path,
      status: spec.explicit ? 'ERROR' : 'SKIP',
      message: spec.explicit
        ? t('tui.statusMessages.doctorFileNotExist')
        : t('tui.statusMessages.doctorFileNotExistDefaults'),
    };
  }

  try {
    const text = await deps.readTextFile(spec.path);
    const warning = await spec.parse(text, spec.path);
    return { label: spec.label, path: spec.path, status: 'OK', message: warning ?? undefined };
  } catch (error) {
    return {
      label: spec.label,
      path: spec.path,
      status: 'ERROR',
      message: await formatErrorMessage(error, spec.path),
    };
  }
}

async function resolveConfigTargetPath(
  deps: ResolvedDoctorDeps,
  input: string | undefined,
  cwd: string,
): Promise<string> {
  return input === undefined ? deps.defaultConfigPath() : resolveInputPath(input, cwd);
}

function resolveTuiTargetPath(
  deps: ResolvedDoctorDeps,
  input: string | undefined,
  cwd: string,
): MaybePromise<string> {
  return input === undefined ? deps.defaultTuiConfigPath() : resolveInputPath(input, cwd);
}

function resolveInputPath(input: string, cwd: string): string {
  return isAbsolute(input) ? input : resolve(cwd, input);
}

function formatSuccess(results: readonly CheckResult[]): string {
  return [
    t('tui.statusMessages.doctorTitle'),
    '',
    ...formatResults(results),
    '',
    t('tui.statusMessages.doctorAllValid'),
    '',
  ].join('\n');
}

function formatFailure(results: readonly CheckResult[], issueCount: number): string {
  return [
    t('tui.statusMessages.doctorFoundIssues', {
      count: String(issueCount),
      plural: issueCount === 1 ? '' : 's',
    }),
    '',
    ...formatResults(results),
    '',
  ].join('\n');
}

function formatResults(results: readonly CheckResult[]): string[] {
  const lines: string[] = [];
  for (const result of results) {
    lines.push(`${result.status} ${result.label.padEnd(12)} ${result.path}`);
    if (result.message !== undefined) {
      for (const line of result.message.split('\n')) {
        lines.push(`  ${line}`);
      }
    }
  }
  return lines;
}

async function formatErrorMessage(error: unknown, filePath: string): Promise<string> {
  const validationIssues = findValidationIssues(error);
  if (validationIssues !== undefined) {
    return [
      t('tui.statusMessages.doctorInvalidConfig', { path: filePath }),
      t('tui.statusMessages.doctorValidationIssues'),
      ...validationIssues.map((issue) => `  ${formatIssuePath(issue.path)}: ${issue.message}`),
    ].join('\n');
  }

  const zodError = await findZodError(error);
  if (zodError !== undefined) {
    return [
      t('tui.statusMessages.doctorInvalidConfig', { path: filePath }),
      t('tui.statusMessages.doctorValidationIssues'),
      ...zodError.issues.map((issue) => `  ${formatIssuePath(issue.path)}: ${issue.message}`),
    ].join('\n');
  }
  return error instanceof Error ? error.message : String(error);
}

/** Validation-issue shape both the v2 config validator and the legacy SDK surfaced in `error.details`. */
interface ConfigValidationIssue {
  readonly path: readonly (string | number)[];
  readonly message: string;
}

function findValidationIssues(error: unknown): readonly ConfigValidationIssue[] | undefined {
  if (!(error instanceof Error)) return undefined;
  const details = 'details' in error ? error.details : undefined;
  if (!isRecord(details)) return undefined;
  const validationIssues = details['validationIssues'];
  return isValidationIssueArray(validationIssues) ? validationIssues : undefined;
}

function isValidationIssueArray(value: unknown): value is readonly ConfigValidationIssue[] {
  return Array.isArray(value) && value.every(isValidationIssue);
}

function isValidationIssue(value: unknown): value is ConfigValidationIssue {
  if (!isRecord(value) || typeof value['message'] !== 'string') return false;
  const path = value['path'];
  return (
    Array.isArray(path) &&
    path.every((segment) => typeof segment === 'string' || typeof segment === 'number')
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

async function findZodError(error: unknown): Promise<z.ZodError | undefined> {
  const { ZodError } = await import('zod');
  if (error instanceof ZodError) return error;
  if (error instanceof Error && error.cause instanceof ZodError) return error.cause;
  return undefined;
}

function formatIssuePath(path: readonly PropertyKey[]): string {
  if (path.length === 0) return '<root>';

  let out = '';
  for (const segment of path) {
    if (typeof segment === 'number') {
      out += `[${String(segment)}]`;
    } else if (out.length === 0) {
      out = camelToSnake(String(segment));
    } else {
      out += `.${camelToSnake(String(segment))}`;
    }
  }
  return out;
}

function camelToSnake(value: string): string {
  return value.replaceAll(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`);
}
