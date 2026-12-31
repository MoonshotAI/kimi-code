import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'pathe';
import { z } from 'zod';

import { describeUnknownError } from '#/app/config/configPure';
import { HookDefSchema } from '#/features/externalHooks/hookConfig';
import {
  KIMI_PLUGIN_ROOT_PATH,
  PLUGIN_SYSTEM_PROMPT_MAX_BYTES,
} from '#/features/plugin/app/manifest';
import { normalizePluginId, PLUGIN_NAME_REGEX } from '#/features/plugin/app/types';
import { McpServerConfigSchema } from '#/mcpCore/config-schema';
import { Error2 } from '#/errors';

import { ManagedPolicyErrors } from './errors';
import {
  isPluginAllowedByPolicy,
  type ManagedPluginDescriptor,
  type ManagedPluginsPolicy,
  type ManagedPolicyDiagnostic,
} from './managedPolicy';
import type { IManagedPolicyTrustChecker } from './trust';

const relativePathListSchema = z.union([z.string(), z.array(z.string())]);

const ManagedPluginManifestSchema = z
  .object({
    id: z.string().trim().min(1).regex(PLUGIN_NAME_REGEX).optional(),
    name: z.string().optional(),
    main: z.string().trim().min(1).optional(),
    backend: z
      .union([
        z.string().trim().min(1),
        z.object({
          entry: z.string().trim().min(1),
          env: z.record(z.string().min(1), z.string()).optional(),
        }),
      ])
      .optional(),
    skills: relativePathListSchema.optional(),
    agents: relativePathListSchema.optional(),
    commands: relativePathListSchema.optional(),
    mcpServers: z.record(z.string().trim().min(1), McpServerConfigSchema).optional(),
    hooks: z.array(HookDefSchema).optional(),
    interface: z.object({ locales: z.string().optional() }).optional(),
    systemPrompt: z.string().optional(),
    systemPromptPath: z.string().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.id !== undefined) return;
    const legacyId = val.name?.trim() ?? '';
    if (legacyId.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['name'], message: '"name" is required' });
      return;
    }
    if (!PLUGIN_NAME_REGEX.test(legacyId)) {
      ctx.addIssue({
        code: 'custom',
        path: ['name'],
        message: `"name" must match ${PLUGIN_NAME_REGEX} (got "${legacyId}")`,
      });
    }
  });

type ManagedPluginManifest = z.infer<typeof ManagedPluginManifestSchema>;

export interface ManagedPluginsLoadResult {
  readonly pluginsDir?: string;
  readonly plugins: readonly ManagedPluginDescriptor[];
  readonly loadedFiles: readonly string[];
  readonly skippedFiles: readonly string[];
}

interface LoadManagedPluginsInput {
  readonly rootDir: string;
  readonly policy: ManagedPluginsPolicy;
  readonly trust: IManagedPolicyTrustChecker;
  readonly diagnostics: ManagedPolicyDiagnostic[];
}

function invalidPlugin(path: string, reason: string, cause?: unknown): Error2 {
  return new Error2(
    ManagedPolicyErrors.codes.MANAGED_POLICY_INVALID,
    `Invalid managed plugin file ${path}: ${reason}`,
    { cause, details: { path } },
  );
}

function isWithin(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function collectTreePaths(root: string): string[] {
  let stats;
  try {
    stats = lstatSync(root);
  } catch (error) {
    throw invalidPlugin(root, describeUnknownError(error), error);
  }
  if (!stats.isDirectory() || stats.isSymbolicLink()) return [root];
  let names: string[];
  try {
    names = readdirSync(root);
  } catch (error) {
    throw invalidPlugin(root, describeUnknownError(error), error);
  }
  return [root, ...names.toSorted().flatMap((name) => collectTreePaths(join(root, name)))];
}

function toPathArray(value: string | readonly unknown[] | undefined): readonly string[] {
  if (value === undefined) return [];
  if (typeof value === 'string') return [value];
  return value.filter((item): item is string => typeof item === 'string');
}

function resolveContainedPath(input: {
  readonly pluginRoot: string;
  readonly pluginRootReal: string;
  readonly manifestPath: string;
  readonly field: string;
  readonly value: string;
  readonly expect: 'directory' | 'file' | 'any';
}): string {
  const { pluginRoot, pluginRootReal, manifestPath, field, value, expect } = input;
  if (!value.startsWith('./')) {
    throw invalidPlugin(manifestPath, `"${field}" path must start with "./" (got "${value}")`);
  }
  const absolute = resolve(pluginRoot, value);
  let real: string;
  try {
    real = realpathSync(absolute);
  } catch (error) {
    throw invalidPlugin(manifestPath, `"${field}" path does not exist (${value})`, error);
  }
  if (!isWithin(real, pluginRootReal)) {
    throw invalidPlugin(manifestPath, `"${field}" path resolves outside the plugin (${value})`);
  }
  const stats = statSync(real);
  if (expect === 'directory' && !stats.isDirectory()) {
    throw invalidPlugin(manifestPath, `"${field}" path is not a directory (${value})`);
  }
  if (expect === 'file' && !stats.isFile()) {
    throw invalidPlugin(manifestPath, `"${field}" path is not a file (${value})`);
  }
  if (expect === 'any' && !stats.isDirectory() && !(stats.isFile() && real.endsWith('.md'))) {
    throw invalidPlugin(manifestPath, `"${field}" entry must be a directory or .md file (${value})`);
  }
  return real;
}

function validateManifestPaths(
  pluginRoot: string,
  pluginRootReal: string,
  manifestPath: string,
  manifest: ManagedPluginManifest,
): void {
  for (const field of ['skills', 'agents'] as const) {
    for (const entry of toPathArray(manifest[field])) {
      resolveContainedPath({
        pluginRoot,
        pluginRootReal,
        manifestPath,
        field,
        value: entry,
        expect: 'directory',
      });
    }
  }
  for (const entry of toPathArray(manifest.commands)) {
    resolveContainedPath({
      pluginRoot,
      pluginRootReal,
      manifestPath,
      field: 'commands',
      value: entry,
      expect: 'any',
    });
  }
  if (manifest.main !== undefined) {
    resolveContainedPath({
      pluginRoot,
      pluginRootReal,
      manifestPath,
      field: 'main',
      value: manifest.main,
      expect: 'file',
    });
  }
  if (manifest.interface?.locales !== undefined) {
    resolveContainedPath({
      pluginRoot,
      pluginRootReal,
      manifestPath,
      field: 'interface.locales',
      value: manifest.interface.locales,
      expect: 'directory',
    });
  }
  if (manifest.backend !== undefined) {
    const rawBackendEntry =
      typeof manifest.backend === 'string' ? manifest.backend : manifest.backend.entry;
    if (rawBackendEntry.split(/[\\/]+/).includes('..')) {
      throw invalidPlugin(
        manifestPath,
        `"backend" path resolves outside the plugin (${rawBackendEntry})`,
      );
    }
    const normalizedBackendEntry = rawBackendEntry.startsWith('./')
      ? rawBackendEntry
      : `./${rawBackendEntry}`;
    resolveContainedPath({
      pluginRoot,
      pluginRootReal,
      manifestPath,
      field: 'backend',
      value: normalizedBackendEntry,
      expect: 'file',
    });
  }
  for (const [name, config] of Object.entries(manifest.mcpServers ?? {})) {
    if (config.transport !== 'stdio') continue;
    const field = `mcpServers.${name}`;
    if (config.command.startsWith('./')) {
      resolveContainedPath({
        pluginRoot,
        pluginRootReal,
        manifestPath,
        field: `${field}.command`,
        value: config.command,
        expect: 'file',
      });
    } else if (
      config.command.includes('/') ||
      config.command.includes('\\') ||
      isAbsolute(config.command)
    ) {
      throw invalidPlugin(
        manifestPath,
        `"${field}.command" must be a PATH command or start with "./"`,
      );
    }
    if (config.cwd !== undefined) {
      resolveContainedPath({
        pluginRoot,
        pluginRootReal,
        manifestPath,
        field: `${field}.cwd`,
        value: config.cwd,
        expect: 'directory',
      });
    }
  }
}

function readManagedSystemPrompt(
  pluginRoot: string,
  pluginRootReal: string,
  manifestPath: string,
  manifest: ManagedPluginManifest,
): string | undefined {
  const parts: string[] = [];
  const inline = manifest.systemPrompt?.trim();
  if (inline !== undefined && inline.length > 0) {
    const bytes = Buffer.byteLength(inline, 'utf8');
    if (bytes > PLUGIN_SYSTEM_PROMPT_MAX_BYTES) {
      throw invalidPlugin(
        manifestPath,
        `"systemPrompt" is ${bytes} bytes, exceeding the ${PLUGIN_SYSTEM_PROMPT_MAX_BYTES} byte limit`,
      );
    }
    parts.push(inline);
  }
  if (manifest.systemPromptPath !== undefined) {
    const value = manifest.systemPromptPath.trim();
    const resolved = resolveContainedPath({
      pluginRoot,
      pluginRootReal,
      manifestPath,
      field: 'systemPromptPath',
      value,
      expect: 'file',
    });
    const size = statSync(resolved).size;
    if (size > PLUGIN_SYSTEM_PROMPT_MAX_BYTES) {
      throw invalidPlugin(
        manifestPath,
        `"systemPromptPath" is ${size} bytes, exceeding the ${PLUGIN_SYSTEM_PROMPT_MAX_BYTES} byte limit (${value})`,
      );
    }
    let text: string;
    try {
      text = readFileSync(resolved, 'utf8').replace(/^\uFEFF/, '').trim();
    } catch (error) {
      throw invalidPlugin(manifestPath, `failed to read "systemPromptPath" (${value})`, error);
    }
    if (text.length > 0) parts.push(text);
  }
  return parts.length === 0 ? undefined : parts.join('\n\n');
}

function loadPluginDescriptor(
  pluginRoot: string,
  readManifest: (manifestPath: string) => ManagedPluginManifest,
): ManagedPluginDescriptor {
  const manifestPath = join(pluginRoot, KIMI_PLUGIN_ROOT_PATH);
  if (!existsSync(manifestPath)) {
    throw invalidPlugin(pluginRoot, `no manifest at ${KIMI_PLUGIN_ROOT_PATH}`);
  }
  const manifest = readManifest(manifestPath);
  const pluginRootReal = realpathSync(pluginRoot);
  validateManifestPaths(pluginRoot, pluginRootReal, manifestPath, manifest);
  const systemPrompt = readManagedSystemPrompt(pluginRoot, pluginRootReal, manifestPath, manifest);
  return {
    id: normalizePluginId((manifest.id ?? manifest.name ?? '').trim()),
    root: pluginRootReal,
    manifestPath,
    systemPrompt,
  };
}

export function loadManagedPlugins(input: LoadManagedPluginsInput): ManagedPluginsLoadResult {
  const pluginsDir = join(input.rootDir, 'plugins');
  if (!existsSync(pluginsDir)) {
    return { plugins: [], loadedFiles: [], skippedFiles: [] };
  }
  const dirReason = input.trust.checkPaths([pluginsDir]).get(pluginsDir);
  if (dirReason !== undefined) {
    input.diagnostics.push({
      severity: 'warning',
      path: pluginsDir,
      message: `Skipping untrusted managed directory ${pluginsDir}: ${dirReason}`,
    });
    return { pluginsDir, plugins: [], loadedFiles: [], skippedFiles: [pluginsDir] };
  }

  let entries: string[];
  try {
    entries = readdirSync(pluginsDir)
      .filter((name) => !name.startsWith('.'))
      .toSorted();
  } catch (error) {
    throw invalidPlugin(pluginsDir, describeUnknownError(error), error);
  }

  const plugins: ManagedPluginDescriptor[] = [];
  const loadedFiles: string[] = [];
  const skippedFiles: string[] = [];
  const seenIds = new Map<string, string>();

  const readManifest = (manifestPath: string): ManagedPluginManifest => {
    let raw: unknown;
    try {
      const text = readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, '');
      raw = text.trim().length === 0 ? undefined : JSON.parse(text);
    } catch (error) {
      throw invalidPlugin(manifestPath, describeUnknownError(error), error);
    }
    const parsed = ManagedPluginManifestSchema.safeParse(raw);
    if (!parsed.success) throw invalidPlugin(manifestPath, parsed.error.message);
    return parsed.data;
  };

  for (const name of entries) {
    const pluginRoot = join(pluginsDir, name);
    const violations = input.trust.checkPaths(collectTreePaths(pluginRoot));
    if (violations.size > 0) {
      for (const [path, reason] of violations) {
        input.diagnostics.push({
          severity: 'warning',
          path,
          message: `Skipping untrusted managed plugin "${name}" (${path}): ${reason}`,
        });
      }
      skippedFiles.push(pluginRoot);
      continue;
    }
    if (!lstatSync(pluginRoot).isDirectory()) {
      input.diagnostics.push({
        severity: 'warning',
        path: pluginRoot,
        message: `Skipping non-directory entry in managed plugins ${pluginRoot}`,
      });
      skippedFiles.push(pluginRoot);
      continue;
    }
    const descriptor = loadPluginDescriptor(pluginRoot, readManifest);
    const existing = seenIds.get(descriptor.id);
    if (existing !== undefined) {
      throw invalidPlugin(
        descriptor.manifestPath,
        `duplicate managed plugin id "${descriptor.id}" (already declared in ${existing})`,
      );
    }
    seenIds.set(descriptor.id, descriptor.manifestPath);
    loadedFiles.push(descriptor.manifestPath);
    if (!isPluginAllowedByPolicy(input.policy, descriptor.id, true)) continue;
    plugins.push(descriptor);
  }

  return { pluginsDir, plugins, loadedFiles, skippedFiles };
}
