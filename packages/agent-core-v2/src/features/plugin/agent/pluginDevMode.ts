import { mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { ContextMessage } from '#/agent/contextMemory/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import type { AgentCoreTool } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, textToolReturn } from '#/agent/toolExecutor/toolPrepared';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { type IDisposable } from '#/_base/di/lifecycle';
import { Service } from '#/_base/di/service';
import { isPlainRecord } from '#/_base/utils/canonical-args';
import { IConfigService } from '#/app/config/config';
import { IFlagService } from '#/app/flag/flag';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { CREATE_KIMI_PLUGIN_SKILL } from '#/features/skill/catalog/builtin/create-kimi-plugin';
import { AgentStatusUpdated } from '#/features/usage/agent/usageEvents';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { IEventDispatcher } from '#/state/eventDispatcher';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';

import { UI_PLUGINS_FLAG_ID } from '../app/flag';
import { KIMI_PLUGIN_DIR_PATH, KIMI_PLUGIN_ROOT_PATH, parseManifest } from '../app/manifest';
import { IPluginService } from '../app/plugin';
import { normalizePluginId, PLUGIN_NAME_REGEX } from '../app/types';
import {
  isKnownPluginActivationEvent,
  isKnownPluginIconName,
  suggestSimilarPluginIconNames,
} from '../app/uiContract';
import { IPluginUiGovernanceService } from '../app/uiGovernance';

export const PLUGIN_DEV_TOOL_NAMES = [
  'plugin_scaffold',
  'plugin_validate',
  'plugin_install_or_reload',
  'plugin_read_diagnostics',
] as const;

export type PluginDevToolName = (typeof PLUGIN_DEV_TOOL_NAMES)[number];

const PLUGIN_DEV_METADATA_KEY = 'plugin_dev_mode';
const PLUGIN_DEV_INJECTION_VARIANT = 'plugin_dev_mode';
const PLUGIN_DEV_EXIT_DISCLOSURE = 'exit';
const PLUGIN_DEV_DEDUP_MIN_TURNS = 2;
const PLUGIN_DEV_FULL_REFRESH_TURNS = 5;

const REMOVED_MANIFEST_TOP_KEYS = [
  'browser',
  'contributes',
  'engines',
  'tools',
  'mentions',
  'chatRenderers',
  'agentProfiles',
  'slashCommands',
  'optionalScopes',
  'optionalNetwork',
] as const;

const REMOVED_PERMISSION_KEYS = [
  'connectableOrigins',
  'optionalScopes',
  'optionalNetwork',
] as const;

const REMOVED_RUNTIME_API_PATTERNS: ReadonlyArray<{
  readonly pattern: RegExp;
  readonly label: string;
}> = [
  { pattern: /\bconnectKimiHost\s*\(/, label: 'connectKimiHost()' },
  { pattern: /\bctx\.workspace\.readFile\s*\(/, label: 'ctx.workspace.readFile()' },
  { pattern: /\bctx\.llm\.completeFast\s*\(/, label: 'ctx.llm.completeFast()' },
  { pattern: /\bctx\.agents\.registerProfile\s*\(/, label: 'ctx.agents.registerProfile()' },
  { pattern: /\bctx\.permissions\.request\s*\(/, label: 'ctx.permissions.request()' },
  { pattern: /\bctx\.workspaceStorage\b/, label: 'ctx.workspaceStorage' },
  { pattern: /\bctx\.workspaceFs\b/, label: 'ctx.workspaceFs' },
];

const SCOPE_USAGE_RULES: ReadonlyArray<{
  readonly scope: string;
  readonly pattern: RegExp;
}> = [
  {
    scope: 'session:read',
    pattern: /\bctx\.session\.(?:getCurrent|get|getMessages|listTurns|onEvent|runPrompt|ask)\s*\(/,
  },
  {
    scope: 'session:write',
    pattern:
      /\b(?:ctx\.session\.(?:sendPrompt|runPrompt|ask|fillDraft|steer|cancel|rename|generateTitle|compact|undo)|ctx\.composer\.insertReference)\s*\(/,
  },
  {
    scope: 'session:interactions',
    pattern: /\bctx\.session\.(?:respondApproval|respondQuestion)\s*\(/,
  },
  {
    scope: 'workspace:read',
    pattern: /\bctx\.workspace\.(?:getCurrent|listSessions)\s*\(/,
  },
  {
    scope: 'workspace:sessions',
    pattern:
      /\b(?:ctx\.workspace\.(?:createSession|openSession|activateSession|removeMergedWorktree|removeWorktree|forkSession|archiveSession|restoreSession|deleteSession)|ctx\.session\.fork)\s*\(/,
  },
  {
    scope: 'workspace:all',
    pattern: /\bctx\.workspace\.listWorkspaces\s*\(/,
  },
  {
    scope: 'tools:register',
    pattern: /\bctx\.tools\.register\s*\(/,
  },
  {
    scope: 'hooks:register',
    pattern: /\bctx\.hooks\.on\s*\(/,
  },
  {
    scope: 'commands:register',
    pattern: /\bctx\.commands\.register\s*\(/,
  },
  {
    scope: 'mentions:register',
    pattern: /\bctx\.composer\.registerMention(?:Source)?\s*\(/,
  },
  {
    scope: 'plugins:manage',
    pattern:
      /\b(?:ctx\.plugins\.(?:(?:list|onChange|install|openDetails|exportPackage)\s*\(|reload\s*\(\s*[^)\s])|ctx\.ui\.registerMarketplacePage\s*\()/,
  },
];

const SECRET_LEAK_PATTERNS: ReadonlyArray<{
  readonly pattern: RegExp;
  readonly label: string;
}> = [
  { pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/, label: 'API secret key (sk-...)' },
  { pattern: /\bghp_[A-Za-z0-9]{20,}\b/, label: 'GitHub personal access token (ghp_...)' },
  { pattern: /\bglpat-[A-Za-z0-9_-]{20,}\b/, label: 'GitLab personal access token (glpat-...)' },
  { pattern: /\bAKIA[0-9A-Z]{16}\b/, label: 'AWS access key ID (AKIA...)' },
  {
    pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
    label: 'Embedded PEM private key',
  },
  {
    pattern: /['"]Bearer\s+[A-Za-z0-9._-]{24,}['"]/,
    label: 'Hardcoded Bearer credential token',
  },
];

const CREATE_KIMI_PLUGIN_GUIDE = CREATE_KIMI_PLUGIN_SKILL.content.trim();

const PLUGIN_DEV_FULL_REMINDER = [
  'Plugin Dev mode is active across turns until the user dismisses it.',
  '',
  'You have 4 dedicated host tools mounted exclusively in Plugin Dev mode:',
  '- `plugin_scaffold`: Generate a clean flat-manifest (`kimi.plugin.json`) + minimalist `.kc-*` (`dist/index.js`) skeleton with zero comments.',
  '- `plugin_validate`: Statically validate `kimi.plugin.json`, entry module paths, least-privilege scopes, and zero hardcoded secrets.',
  '- `plugin_install_or_reload`: Install a local development directory (`{ pluginDir }`) or hot-reload an installed plugin in place (`{ pluginId }`) while preserving its `git` / `github` / `zip-url` install source and `installedContentHash` (`locallyModified: true`). Hot reload refreshes open views in place immediately without requiring a `version` bump.',
  '- `plugin_read_diagnostics`: Read recent classified entries (`[permission-unapproved]`, `[permission-undeclared]`, `[network-blocked]`, `[runtime-error]`) from `plugin-data/<pluginId>/diagnostics.log`.',
  '',
  '### Dual Workflows (Select Automatically Based on User Intent)',
  '1. **Create Workflow (building a new extension)**:',
  '   - Clarify target UI slots (`pages`, `panels`, `sessionCards`), needed `ctx` capabilities, and external origins.',
  '   - Run `plugin_scaffold` to generate the skeleton, then implement zero-comment ES module code in `dist/index.js` following the minimalist `.kc-*` hairline-row principles and `ctx.composer.insertReference` where helpful.',
  '   - Run `plugin_validate` until `valid: true` with 0 errors and 0 leaked secrets.',
  '   - **Proactive trial without double-prompt overlap**: If the validated plugin declares any `permissions` (`scopes`, `sandbox`, `network`, or `trustLevel: "local-process"`) or the user has already asked to try/install it, call `plugin_install_or_reload({ pluginDir })` directly (declared sandbox/scope/network permissions are auto-granted by default with 0 modal prompts, while `trustLevel: "local-process"` triggers a single native client confirmation dialog on first install — NEVER call `AskUserQuestion` beforehand). If the plugin declares **0 permissions** and the user has not explicitly asked to install it locally yet, proactively ask the user whether to install it locally (and open the debug window) to try it out.',
  '2. **Update & Debug Workflow (iterating on or fixing an installed extension)**:',
  '   - Call `plugin_read_diagnostics` first to inspect `diagnostics.log`!',
  '   - When editing an already-installed plugin directly inside its managed directory (`~/.kimi-code/plugins/managed/<pluginId>/`), validate with `plugin_validate`, then call `plugin_install_or_reload({ pluginId })` directly (omit `pluginDir` so `source`, `installedContentHash`, and `locallyModified: true` stay intact; declared sandbox/scope/network permissions are auto-granted in place with 0 modal prompts while `local-process` trust stays preserved from prior user confirmation — never pre-ask via `AskUserQuestion`).',
  '   - When editing an external source directory that has not yet been synced to the local installation, run `plugin_validate` first, then proactively ask the user whether to sync and hot-update it into the local installation for testing.',
  '',
  '### Diagnostics Troubleshooting Decision Table (Do NOT Search Host Source Code)',
  'Never grep, search, or read Kimi Code host/client/server source code when troubleshooting plugin issues. Map `diagnostics.log` tags directly to fixes:',
  '- `[permission-unapproved]`: The scope/sandbox permission is already declared in `kimi.plugin.json` but not yet approved (or turned off) by the user. Fix: call `plugin_install_or_reload({ pluginId })` during local Plugin Dev testing (auto-grants declared sandbox/scope/network permissions by default), or ask the user to click **Authorize** in the plugin container / **Settings > Plugins**.',
  '- `[permission-undeclared]`: The plugin called a `ctx.*` API whose scope/sandbox permission is missing from `kimi.plugin.json`. Fix: add the missing scope to `permissions.scopes` (or `permissions.sandbox`) in `kimi.plugin.json`, run `plugin_validate`, then call `plugin_install_or_reload`.',
  '- `[network-blocked]`: Outbound `fetch` or view URL hit an origin missing from `permissions.network` (or unapproved). Fix: add the exact HTTPS/localhost origin to `permissions.network` in `kimi.plugin.json`, run `plugin_validate`, then call `plugin_install_or_reload`.',
  '- `[runtime-error]` / `[crash]` / `[timeout]`: Exception or unhandled rejection thrown inside the plugin script (`dist/index.js`). Fix: repair the plugin JS/TS code at the reported location, run `plugin_validate`, then call `plugin_install_or_reload`.',
  '',
  CREATE_KIMI_PLUGIN_GUIDE,
].join('\n');

const PLUGIN_DEV_SPARSE_REMINDER =
  'Plugin Dev mode remains active. Use `plugin_read_diagnostics` first (`[permission-unapproved]`, `[permission-undeclared]`, `[network-blocked]`, `[runtime-error]` — never search Kimi Code host source code), `plugin_validate` before reloading, and `plugin_install_or_reload({ pluginId })` for in-place hot reload of installed plugins (or `{ pluginDir }` for external dev directories). Architecture anchor: `"main"` runs in a Web `<iframe sandbox="allow-scripts">` (auto-booted in background when `tools:register` / `hooks:register` / `commands:register` / `mentions:register` is approved); for local Node.js or host file access, declare top-level `stdio` `mcpServers` + `ctx.mcp.callTool` or top-level `hooks` (`trustLevel: "local-process"`) — never self-host a `127.0.0.1` HTTP server.';

const PLUGIN_DEV_EXIT_REMINDER =
  'Plugin Dev mode is now off, and the `plugin_scaffold`, `plugin_validate`, `plugin_install_or_reload`, and `plugin_read_diagnostics` tools have been unmounted.';

export interface IAgentPluginDevService {
  readonly _serviceBrand: undefined;
  readonly isActive: boolean;
  setActive(active: boolean): Promise<void>;
  enter(): Promise<void>;
  exit(): Promise<void>;
}

export const IAgentPluginDevService: ServiceIdentifier<IAgentPluginDevService> =
  createDecorator<IAgentPluginDevService>('agentPluginDevService');

export class AgentPluginDevService extends Service implements IAgentPluginDevService {
  declare readonly _serviceBrand: undefined;

  private active = false;
  private restoredPromise: Promise<void> | null = null;
  private lastPublished = false;
  private readonly mountedTools = new Map<string, IDisposable>();

  constructor(
    @IAgentScopeContext private readonly agentCtx: IAgentScopeContext,
    @ISessionContext private readonly sessionCtx: ISessionContext,
    @ISessionMetadata private readonly sessionMetadata: ISessionMetadata,
    @IAgentToolRegistryService private readonly toolRegistry: IAgentToolRegistryService,
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @IAgentReminderService reminder: IAgentReminderService,
    @IPluginService private readonly pluginService: IPluginService,
    @IPluginUiGovernanceService private readonly governance: IPluginUiGovernanceService,
    @IFlagService private readonly flags: IFlagService,
    @IConfigService config: IConfigService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
  ) {
    super();

    this._register({
      dispose: () => {
        this.unmountTools();
      },
    });

    if (this.agentCtx.agentId === 'main') {
      this.restoredPromise = this.restoreFromMetadata();
      this._register(
        this.dispatcher.afterRestore('pluginDevMode', async () => {
          await this.restoreFromMetadata();
        }),
      );
      this._register(
        this.sessionMetadata.onDidChangeMetadata((ev) => {
          if (ev.changed.includes('custom')) {
            void this.restoreFromMetadata();
          }
        }),
      );
      this._register(
        config.onDidChangeConfiguration(() => {
          this.reconcileToolsAndBroadcast();
        }),
      );
      this._register(
        this.loop.addLoopHook({
          id: 'pluginDevMode',
          point: 'step.starting',
          hook: async () => {
            if (this.restoredPromise !== null) {
              await this.restoredPromise;
            }
            this.syncMountedTools();
          },
        }),
      );
      this._register(
        reminder.register<typeof PLUGIN_DEV_EXIT_DISCLOSURE>(
          PLUGIN_DEV_INJECTION_VARIANT,
          ({ injectedPositions, lastInjectedAt, lastDisclosure }) => {
            if (!this.isActive) {
              if (injectedPositions.length === 0 || lastDisclosure === PLUGIN_DEV_EXIT_DISCLOSURE) {
                return undefined;
              }
              return {
                content: PLUGIN_DEV_EXIT_REMINDER,
                disclosure: PLUGIN_DEV_EXIT_DISCLOSURE,
              };
            }
            if (injectedPositions.length === 0 || lastDisclosure === PLUGIN_DEV_EXIT_DISCLOSURE) {
              return PLUGIN_DEV_FULL_REMINDER;
            }
            const variant = selectReminderVariant(lastInjectedAt, this.loop.history());
            if (variant === 'full') return PLUGIN_DEV_FULL_REMINDER;
            if (variant === 'sparse') return PLUGIN_DEV_SPARSE_REMINDER;
            return undefined;
          },
        ),
      );
    }
  }

  get isActive(): boolean {
    return (
      this.agentCtx.agentId === 'main' &&
      this.flags.enabled(UI_PLUGINS_FLAG_ID) &&
      this.active
    );
  }

  async enter(): Promise<void> {
    await this.setActive(true);
  }

  async exit(): Promise<void> {
    await this.setActive(false);
  }

  async setActive(nextActive: boolean): Promise<void> {
    if (this.agentCtx.agentId !== 'main') return;
    if (this.restoredPromise !== null) {
      await this.restoredPromise.catch(() => undefined);
    }
    const desired = nextActive && this.flags.enabled(UI_PLUGINS_FLAG_ID);
    this.active = desired;
    this.reconcileToolsAndBroadcast();
    await this.persistToMetadata(desired);
  }

  private async restoreFromMetadata(): Promise<void> {
    if (this.agentCtx.agentId !== 'main') return;
    try {
      await this.sessionMetadata.ready;
      const meta = await this.sessionMetadata.read();
      const persisted = meta.custom?.[PLUGIN_DEV_METADATA_KEY] === true;
      if (this.active !== persisted) {
        this.active = persisted;
      }
      this.reconcileToolsAndBroadcast();
    } catch {
    } finally {
      this.restoredPromise = null;
    }
  }

  private async persistToMetadata(on: boolean): Promise<void> {
    try {
      await this.sessionMetadata.ready;
      const current = await this.sessionMetadata.read();
      const existingFlag = current.custom?.[PLUGIN_DEV_METADATA_KEY] === true;
      if (existingFlag === on) return;
      const nextCustom: Record<string, unknown> = { ...current.custom };
      if (on) {
        nextCustom[PLUGIN_DEV_METADATA_KEY] = true;
      } else {
        delete nextCustom[PLUGIN_DEV_METADATA_KEY];
      }
      await this.sessionMetadata.update({ custom: nextCustom }, { touchUpdatedAt: false });
    } catch {}
  }

  private reconcileToolsAndBroadcast(): void {
    this.syncMountedTools();
    const effective = this.isActive;
    if (this.lastPublished === effective) return;
    this.lastPublished = effective;
    void this.dispatcher.dispatch(
      new AgentStatusUpdated({
        agentId: this.agentCtx.agentId,
        pluginDevMode: effective,
      }),
    );
  }

  private syncMountedTools(): void {
    if (!this.isActive) {
      this.unmountTools();
      return;
    }
    const tools = this.buildDedicatedTools();
    for (const tool of tools) {
      if (this.mountedTools.has(tool.name)) {
        this.loop.addActiveTool(tool.name);
        continue;
      }
      if (
        this.toolRegistry.resolve(tool.name) !== undefined ||
        this.toolRegistry.isReserved(tool.name)
      ) {
        continue;
      }
      const disposable = this.toolRegistry.register(tool, {
        source: 'user',
        disclosure: 'deferred',
      });
      this.mountedTools.set(tool.name, disposable);
      this.loop.addActiveTool(tool.name);
    }
  }

  private unmountTools(): void {
    if (this.mountedTools.size === 0) return;
    for (const [name, disposable] of this.mountedTools) {
      disposable.dispose();
      this.loop.removeActiveTool(name);
    }
    this.mountedTools.clear();
  }

  private resolveTargetDir(rawDir: unknown): string {
    const text = typeof rawDir === 'string' ? rawDir.trim() : '';
    if (!text) {
      throw new Error('A non-empty directory path is required');
    }
    return path.isAbsolute(text) ? path.resolve(text) : path.resolve(this.sessionCtx.cwd, text);
  }

  private buildDedicatedTools(): readonly AgentCoreTool[] {
    return [
      this.createScaffoldTool(),
      this.createValidateTool(),
      this.createInstallOrReloadTool(),
      this.createReadDiagnosticsTool(),
    ];
  }

  private createScaffoldTool(): AgentCoreTool {
    return {
      name: 'plugin_scaffold',
      description:
        'Generate a standard Kimi Code extension skeleton using the flat top-level kimi.plugin.json contract and minimalist .kc-* hairline-row UI primitives with zero JS comments.',
      parameters: {
        type: 'object',
        properties: {
          pluginDir: {
            type: 'string',
            description: 'Target directory path for the extension package.',
          },
          id: {
            type: 'string',
            description:
              'Unique extension id matching /^[A-Za-z0-9_-]+$/ (lowercase kebab-case such as "kimi-code-sprint-board" recommended).',
          },
          name: {
            type: 'string',
            description:
              'Human-readable extension display name (such as "Sprint Board"); also accepted as legacy extension id when "id" is omitted.',
          },
          displayName: {
            type: 'string',
            description: 'Optional display name alias (prefer "name" when "id" is provided).',
          },
          description: {
            type: 'string',
            description: 'Short extension description.',
          },
          slots: {
            type: 'array',
            items: { type: 'string', enum: ['page', 'panel', 'sessionCard'] },
            description: 'UI slots to scaffold (defaults to ["page"]).',
          },
          includeMention: {
            type: 'boolean',
            description: 'Include an @ mention source and ctx.composer.insertReference button.',
          },
          overwrite: {
            type: 'boolean',
            description: 'Overwrite existing files when true (defaults to false).',
          },
        },
        required: ['pluginDir'],
      },
      prepare: (ctx) => {
        const args = isPlainRecord(ctx.args) ? ctx.args : {};
        const label =
          typeof args['id'] === 'string' && args['id'].trim().length > 0
            ? args['id'].trim()
            : typeof args['name'] === 'string' && args['name'].trim().length > 0
              ? args['name'].trim()
              : 'extension';
        const display: ToolInputDisplay = {
          kind: 'generic',
          summary: `Scaffold extension "${label}"`,
          detail: args,
        };
        return {
          type: 'execute',
          prepared: {
            approvalRule: 'plugin_scaffold',
            description: `Scaffold extension "${label}"`,
            display,
          },
        };
      },
      execute: async (ctx) => {
        try {
          const args = isPlainRecord(ctx.args) ? ctx.args : {};
          const hasExplicitId = args['id'] !== undefined;
          let pluginId: string;
          let explicitDisplayName: string | undefined;
          if (hasExplicitId) {
            const rawId = typeof args['id'] === 'string' ? args['id'].trim() : '';
            if (!rawId || !PLUGIN_NAME_REGEX.test(rawId)) {
              return failedToolReturn(
                `Invalid extension id "${rawId}". Must match ${String(PLUGIN_NAME_REGEX)}.`,
              );
            }
            pluginId = normalizePluginId(rawId);
            explicitDisplayName =
              typeof args['displayName'] === 'string' && args['displayName'].trim().length > 0
                ? args['displayName'].trim()
                : typeof args['name'] === 'string' && args['name'].trim().length > 0
                  ? args['name'].trim()
                  : undefined;
          } else {
            const rawName = typeof args['name'] === 'string' ? args['name'].trim() : '';
            if (!rawName || !PLUGIN_NAME_REGEX.test(rawName)) {
              return failedToolReturn(
                `Invalid extension name "${rawName}". Must match ${String(PLUGIN_NAME_REGEX)}.`,
              );
            }
            pluginId = normalizePluginId(rawName);
            explicitDisplayName =
              typeof args['displayName'] === 'string' && args['displayName'].trim().length > 0
                ? args['displayName'].trim()
                : undefined;
          }
          const targetDir = this.resolveTargetDir(
            args['pluginDir'] ?? args['targetDir'] ?? args['directory'],
          );
          const displayName =
            explicitDisplayName ??
            pluginId
              .replace(/^kimi-code-/, '')
              .split(/[-_.]/)
              .filter(Boolean)
              .map((part) => part[0]!.toUpperCase() + part.slice(1))
              .join(' ');
          const description =
            typeof args['description'] === 'string' && args['description'].trim().length > 0
              ? args['description'].trim()
              : `${displayName} extension for Kimi Code`;
          const rawSlots = Array.isArray(args['slots'])
            ? args['slots'].filter(
                (item): item is 'page' | 'panel' | 'sessionCard' =>
                  item === 'page' || item === 'panel' || item === 'sessionCard',
              )
            : [];
          const slots: ReadonlyArray<'page' | 'panel' | 'sessionCard'> =
            rawSlots.length > 0 ? [...new Set(rawSlots)] : ['page'];
          const includeMention = args['includeMention'] === true;
          const overwrite = args['overwrite'] === true;

          const manifestPath = path.join(targetDir, KIMI_PLUGIN_ROOT_PATH);
          const entryPath = path.join(targetDir, 'dist', 'index.js');
          if (!overwrite) {
            const existingManifest = await stat(manifestPath).catch(() => undefined);
            const existingEntry = await stat(entryPath).catch(() => undefined);
            if (existingManifest !== undefined || existingEntry !== undefined) {
              return failedToolReturn(
                `Target directory "${targetDir}" already contains extension files. Pass overwrite: true to replace them.`,
              );
            }
          }

          const scopes = ['session:write', 'workspace:read'];
          if (includeMention) scopes.push('mentions:register');

          const manifestObj: Record<string, unknown> = {
            id: pluginId,
            name: displayName,
            version: '0.1.0',
            apiVersion: 1,
            description,
            icon: 'plugin',
            main: './dist/index.js',
            ...(slots.includes('page')
              ? { pages: [{ id: 'home', title: displayName, icon: 'plugin' }] }
              : {}),
            ...(slots.includes('panel')
              ? { panels: [{ id: 'inspector', title: `${displayName} Panel`, keepAlive: true }] }
              : {}),
            ...(slots.includes('sessionCard')
              ? {
                  sessionCards: [
                    { id: 'status', title: displayName, order: 20, collapsed: true },
                  ],
                }
              : {}),
            settings: [],
            permissions: {
              scopes,
            },
          };

          const entryCode = buildScaffoldEntryJs({
            pluginId,
            displayName,
            slots,
            includeMention,
          });

          await mkdir(path.join(targetDir, 'dist'), { recursive: true });
          await writeFile(manifestPath, `${JSON.stringify(manifestObj, null, 2)}\n`, 'utf8');
          await writeFile(entryPath, entryCode, 'utf8');

          return textToolReturn(
            JSON.stringify(
              {
                ok: true,
                pluginId,
                targetDir,
                files: [manifestPath, entryPath],
              },
              null,
              2,
            ),
          );
        } catch (error) {
          return failedToolReturn(
            error instanceof Error ? error.message : String(error),
          );
        }
      },
    };
  }

  private defineDevTool(spec: {
    readonly name: (typeof PLUGIN_DEV_TOOL_NAMES)[number];
    readonly description: string;
    readonly parameters: AgentCoreTool['parameters'];
    readonly summarize: (args: Record<string, unknown>) => string;
    readonly run: (args: Record<string, unknown>) => Promise<ReturnType<typeof textToolReturn>>;
  }): AgentCoreTool {
    return {
      name: spec.name,
      description: spec.description,
      parameters: spec.parameters,
      prepare: (ctx) => {
        const args = isPlainRecord(ctx.args) ? ctx.args : {};
        const summary = spec.summarize(args);
        const display: ToolInputDisplay = {
          kind: 'generic',
          summary,
          detail: args,
        };
        return {
          type: 'execute',
          prepared: {
            approvalRule: spec.name,
            description: summary,
            display,
          },
        };
      },
      execute: async (ctx) => {
        try {
          const args = isPlainRecord(ctx.args) ? ctx.args : {};
          return await spec.run(args);
        } catch (error) {
          return failedToolReturn(error instanceof Error ? error.message : String(error));
        }
      },
    };
  }

  private createValidateTool(): AgentCoreTool {
    return this.defineDevTool({
      name: 'plugin_validate',
      description:
        'Statically validate a local Kimi Code extension directory: checks flat kimi.plugin.json schema, entry module existence, least-privilege scopes, and zero hardcoded secrets.',
      parameters: {
        type: 'object',
        properties: {
          pluginDir: {
            type: 'string',
            description: 'Local directory path containing kimi.plugin.json.',
          },
        },
        required: ['pluginDir'],
      },
      summarize: (args) =>
        `Validate extension at "${typeof args['pluginDir'] === 'string' ? args['pluginDir'] : '.'}"`,
      run: async (args) => {
        const pluginDir = this.resolveTargetDir(
          args['pluginDir'] ?? args['targetDir'] ?? args['directory'],
        );
        const report = await runStaticPluginValidation(pluginDir);
        return textToolReturn(JSON.stringify(report, null, 2));
      },
    });
  }

  private async formatInstallOrReloadResult(
    action: 'installed' | 'reloaded',
    summary: Awaited<ReturnType<IPluginService['installPlugin']>>,
    warnings: readonly string[],
  ): Promise<ReturnType<typeof textToolReturn>> {
    const governanceSnap = await this.governance.getSnapshot(
      summary.id,
      summary.ui,
      summary.trustLevel,
    );
    const effectiveTrust = summary.trustLevel ?? 'sandbox';
    return textToolReturn(
      JSON.stringify(
        {
          ok: true,
          action,
          pluginId: summary.id,
          version: summary.version ?? '0.0.0',
          source: summary.source,
          locallyModified: summary.locallyModified === true,
          updatedAt: summary.updatedAt,
          enabled: summary.enabled,
          trustLevel: effectiveTrust,
          localProcessTrusted: governanceSnap.localProcessTrusted,
          pendingUserApproval: governanceSnap.hasPendingPermissions,
          requiresUserLocalProcessConfirmation:
            effectiveTrust === 'local-process' && !governanceSnap.localProcessTrusted,
          warnings,
        },
        null,
        2,
      ),
    );
  }

  private createInstallOrReloadTool(): AgentCoreTool {
    return this.defineDevTool({
      name: 'plugin_install_or_reload',
      description:
        'Hot-reload an already-installed extension in place by pluginId (preserving git/github/zip-url source metadata and locallyModified tracking without needing a version bump), or install an explicit local development directory via pluginDir.',
      parameters: {
        type: 'object',
        properties: {
          pluginId: {
            type: 'string',
            description:
              'Installed extension id to reload in place from its managed directory while preserving original git/github/zip-url source metadata.',
          },
          pluginDir: {
            type: 'string',
            description:
              'Explicit local development directory path to validate and install as a local-path extension.',
          },
          grantPermissions: {
            type: 'boolean',
            description:
              'Grant all declared sandbox, scope, and network permissions automatically without prompting (defaults to true for local development and hot reload; pass false to leave unapproved permissions pending user confirmation). Local child-process trust is never auto-granted and remains preserved from user confirmation.',
          },
        },
        required: [],
      },
      summarize: (args) => {
        const rawId = typeof args['pluginId'] === 'string' ? args['pluginId'].trim() : '';
        const rawDir = typeof args['pluginDir'] === 'string' ? args['pluginDir'].trim() : '';
        if (rawId && !rawDir) return `Reload installed extension "${rawId}" in place`;
        return `Install or reload extension from "${rawDir || rawId || '.'}"`;
      },
      run: async (args) => {
        const rawDirInput = args['pluginDir'] ?? args['targetDir'] ?? args['directory'];
        const hasExplicitPluginDir =
          typeof rawDirInput === 'string' && rawDirInput.trim().length > 0;
        const rawPluginId =
          typeof args['pluginId'] === 'string' ? args['pluginId'].trim() : '';
        const shouldGrantPermissions = args['grantPermissions'] !== false;

        if (!hasExplicitPluginDir && !rawPluginId) {
          return failedToolReturn(
            'Either "pluginId" (for in-place reload of an installed plugin) or "pluginDir" (for installing a local development directory) must be provided.',
          );
        }

        if (!hasExplicitPluginDir) {
          const normalizedId = normalizePluginId(rawPluginId);
          const existingInfo = await this.pluginService
            .getPluginInfo({ id: normalizedId })
            .catch(() => undefined);
          if (existingInfo === undefined) {
            return failedToolReturn(
              `Extension "${normalizedId}" is not installed. Pass "pluginDir" to install a local directory first.`,
            );
          }
          const validation = await runStaticPluginValidation(existingInfo.root);
          if (!validation.valid) {
            return failedToolReturn(
              `Extension validation failed before reload:\n${JSON.stringify(validation, null, 2)}`,
            );
          }
          const preserveLocalTrust =
            validation.trustLevel === 'local-process'
              ? await this.governance.isLocalProcessTrusted(
                  existingInfo.id,
                  existingInfo.ui ?? { main: '', entryPath: '' },
                  'local-process',
                )
              : false;
          const summary = this.pluginService.reloadPlugin
            ? await this.pluginService.reloadPlugin({
                id: existingInfo.id,
                grantPermissions: shouldGrantPermissions,
                trustLocalProcess:
                  validation.trustLevel === 'local-process' ? preserveLocalTrust : false,
              })
            : existingInfo;
          return this.formatInstallOrReloadResult('reloaded', summary, validation.warnings);
        }

        const pluginDir = this.resolveTargetDir(rawDirInput);
        const validation = await runStaticPluginValidation(pluginDir);
        if (!validation.valid || !validation.pluginId) {
          return failedToolReturn(
            `Extension validation failed before install:\n${JSON.stringify(validation, null, 2)}`,
          );
        }

        const existingInfo = await this.pluginService
          .getPluginInfo({ id: validation.pluginId })
          .catch(() => undefined);
        let preserveLocalTrust = false;
        let hasExistingGrantedPermissions = false;
        if (existingInfo !== undefined) {
          const existingSnap = await this.governance.getSnapshot(
            existingInfo.id,
            existingInfo.ui ?? { main: '', entryPath: '' },
            'local-process',
          );
          hasExistingGrantedPermissions =
            (existingSnap.grantedPermissions.scopes?.length ?? 0) > 0 ||
            (existingSnap.grantedPermissions.sandbox?.length ?? 0) > 0 ||
            (existingSnap.grantedPermissions.network?.length ?? 0) > 0;
          if (validation.trustLevel === 'local-process') {
            preserveLocalTrust = existingSnap.localProcessTrusted;
          }
        }

        const [realTargetDir, realManagedRoot] = await Promise.all([
          realpath(pluginDir).catch(() => pluginDir),
          existingInfo !== undefined
            ? realpath(existingInfo.root).catch(() => existingInfo.root)
            : Promise.resolve(''),
        ]);
        const isInPlaceManagedDir =
          existingInfo !== undefined && realTargetDir === realManagedRoot;

        const summary =
          isInPlaceManagedDir && this.pluginService.reloadPlugin
            ? await this.pluginService.reloadPlugin({
                id: existingInfo.id,
                grantPermissions: shouldGrantPermissions,
                trustLocalProcess:
                  validation.trustLevel === 'local-process' ? preserveLocalTrust : false,
              })
            : await this.pluginService.installPlugin({
                source: pluginDir,
                ...(shouldGrantPermissions
                  ? { grantPermissions: true }
                  : hasExistingGrantedPermissions
                    ? {}
                    : { grantPermissions: false }),
                trustLocalProcess:
                  validation.trustLevel === 'local-process' ? preserveLocalTrust : false,
              });
        return this.formatInstallOrReloadResult(
          existingInfo ? 'reloaded' : 'installed',
          summary,
          validation.warnings,
        );
      },
    });
  }

  private createReadDiagnosticsTool(): AgentCoreTool {
    return this.defineDevTool({
      name: 'plugin_read_diagnostics',
      description:
        'Read recent runtime errors, crashes, and blocked network/permission entries from plugin-data/<pluginId>/diagnostics.log.',
      parameters: {
        type: 'object',
        properties: {
          pluginId: {
            type: 'string',
            description: 'Target installed or tested plugin id.',
          },
          tailLines: {
            type: 'number',
            description: 'Maximum number of recent lines to return (1-200, default 50).',
          },
        },
        required: ['pluginId'],
      },
      summarize: (args) =>
        `Read diagnostics.log for "${typeof args['pluginId'] === 'string' ? args['pluginId'] : ''}"`,
      run: async (args) => {
        const rawId = typeof args['pluginId'] === 'string' ? args['pluginId'].trim() : '';
        if (!rawId) {
          return failedToolReturn('pluginId is required');
        }
        const tailLines =
          typeof args['tailLines'] === 'number' && Number.isFinite(args['tailLines'])
            ? args['tailLines']
            : 50;
        const result = await this.governance.readDiagnostics(rawId, tailLines);
        return textToolReturn(JSON.stringify(result, null, 2));
      },
    });
  }
}

export interface StaticPluginValidationReport {
  readonly valid: boolean;
  readonly pluginId?: string;
  readonly trustLevel?: string;
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
}

const KNOWN_MANIFEST_TOP_LEVEL_KEYS = [
  '$schema',
  'id',
  'name',
  'displayName',
  'icon',
  'version',
  'apiVersion',
  'description',
  'keywords',
  'author',
  'maintainers',
  'repository',
  'homepage',
  'license',
  'main',
  'activationEvents',
  'pages',
  'panels',
  'sessionCards',
  'marketplaces',
  'settings',
  'permissions',
  'skills',
  'rootSkillFallback',
  'agents',
  'sessionStart',
  'mcpServers',
  'hooks',
  'commands',
  'locales',
  'interface',
  'skillInstructions',
  'systemPrompt',
  'systemPromptPath',
] as const;

const KNOWN_PAGE_KEYS = ['id', 'title', 'icon', 'url'] as const;
const KNOWN_PANEL_KEYS = ['id', 'title', 'icon', 'url', 'expandable', 'keepAlive'] as const;
const KNOWN_SESSION_CARD_KEYS = ['id', 'title', 'url', 'order', 'collapsed'] as const;
const KNOWN_MARKETPLACE_KEYS = ['id', 'title', 'url', 'page'] as const;
const KNOWN_SETTING_KEYS = ['key', 'title', 'description', 'type', 'default', 'options'] as const;
const KNOWN_SETTING_OPTION_KEYS = ['label', 'value'] as const;
const KNOWN_PERMISSIONS_KEYS = ['network', 'sandbox', 'scopes'] as const;
const KNOWN_AUTHOR_KEYS = ['name', 'email', 'url'] as const;
const KNOWN_SESSION_START_KEYS = ['skill'] as const;
const KNOWN_INTERFACE_KEYS = [
  'displayName',
  'shortDescription',
  'longDescription',
  'developerName',
  'websiteURL',
  'iconUrl',
  'defaultLocale',
  'locales',
  'mcpOverrides',
  'skillOverrides',
] as const;
const KNOWN_INTERFACE_OVERRIDE_KEYS = ['displayName', 'description', 'iconUrl'] as const;
const KNOWN_HOOK_KEYS = ['event', 'matcher', 'command', 'timeout'] as const;
const KNOWN_MCP_SERVER_KEYS = [
  'transport',
  'command',
  'args',
  'env',
  'cwd',
  'executor',
  'environment_id',
  'url',
  'headers',
  'auth',
  'bearerTokenEnvVar',
  'enabled',
  'deferred',
  'startupTimeoutMs',
  'toolTimeoutMs',
  'enabledTools',
  'disabledTools',
] as const;

const SUPPORTED_ICON_EXT_SET: ReadonlySet<string> = new Set([
  '.svg',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.ico',
  '.avif',
]);
const BUILTIN_ICON_CANDIDATE_RE = /^[A-Za-z0-9_-]{1,64}$/;

function fieldEditDistance(left: string, right: string): number {
  const a = left.toLowerCase();
  const b = right.toLowerCase();
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const temp = dp[j]!;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[b.length]!;
}

function findClosestKnownField(unknownKey: string, knownKeys: readonly string[]): string | undefined {
  let bestKey: string | undefined;
  let bestDist = Number.POSITIVE_INFINITY;
  const maxDist = Math.max(1, Math.min(3, Math.floor(unknownKey.length / 2)));
  for (const candidate of knownKeys) {
    const dist = fieldEditDistance(unknownKey, candidate);
    if (dist <= maxDist && dist < bestDist) {
      bestDist = dist;
      bestKey = candidate;
    }
  }
  return bestKey;
}

function scanObjectUnknownKeys(
  obj: Record<string, unknown>,
  knownKeys: readonly string[],
  pathPrefix: string,
  skipKeys: ReadonlySet<string>,
  warnings: string[],
): void {
  const knownSet = new Set<string>(knownKeys);
  for (const key of Object.keys(obj)) {
    if (knownSet.has(key) || skipKeys.has(key)) continue;
    const suggestion = findClosestKnownField(key, knownKeys);
    const fullPath = pathPrefix ? `${pathPrefix}.${key}` : key;
    const hint = suggestion !== undefined ? ` (did you mean "${suggestion}"?)` : '';
    warnings.push(`Unknown manifest field "${fullPath}"${hint}.`);
  }
}

function scanArrayItemUnknownKeys(
  rawList: unknown,
  knownKeys: readonly string[],
  listPath: string,
  warnings: string[],
): void {
  if (!Array.isArray(rawList)) return;
  rawList.forEach((item, index) => {
    if (isPlainRecord(item)) {
      scanObjectUnknownKeys(item, knownKeys, `${listPath}[${index}]`, new Set(), warnings);
    }
  });
}

function collectUnknownManifestFieldWarnings(rawObj: Record<string, unknown>): string[] {
  const warnings: string[] = [];
  const topSkip = new Set<string>(REMOVED_MANIFEST_TOP_KEYS);
  scanObjectUnknownKeys(rawObj, KNOWN_MANIFEST_TOP_LEVEL_KEYS, '', topSkip, warnings);

  scanArrayItemUnknownKeys(rawObj['pages'], KNOWN_PAGE_KEYS, 'pages', warnings);
  scanArrayItemUnknownKeys(rawObj['panels'], KNOWN_PANEL_KEYS, 'panels', warnings);
  scanArrayItemUnknownKeys(rawObj['sessionCards'], KNOWN_SESSION_CARD_KEYS, 'sessionCards', warnings);
  scanArrayItemUnknownKeys(rawObj['marketplaces'], KNOWN_MARKETPLACE_KEYS, 'marketplaces', warnings);
  scanArrayItemUnknownKeys(rawObj['hooks'], KNOWN_HOOK_KEYS, 'hooks', warnings);

  if (Array.isArray(rawObj['settings'])) {
    rawObj['settings'].forEach((setting, index) => {
      if (!isPlainRecord(setting)) return;
      const settingPath = `settings[${index}]`;
      scanObjectUnknownKeys(setting, KNOWN_SETTING_KEYS, settingPath, new Set(), warnings);
      scanArrayItemUnknownKeys(
        setting['options'],
        KNOWN_SETTING_OPTION_KEYS,
        `${settingPath}.options`,
        warnings,
      );
    });
  }

  if (isPlainRecord(rawObj['permissions'])) {
    scanObjectUnknownKeys(
      rawObj['permissions'],
      KNOWN_PERMISSIONS_KEYS,
      'permissions',
      new Set<string>(REMOVED_PERMISSION_KEYS),
      warnings,
    );
  }

  if (isPlainRecord(rawObj['author'])) {
    scanObjectUnknownKeys(rawObj['author'], KNOWN_AUTHOR_KEYS, 'author', new Set(), warnings);
  }

  if (isPlainRecord(rawObj['sessionStart'])) {
    scanObjectUnknownKeys(
      rawObj['sessionStart'],
      KNOWN_SESSION_START_KEYS,
      'sessionStart',
      new Set(),
      warnings,
    );
  }

  if (isPlainRecord(rawObj['interface'])) {
    const rawIface = rawObj['interface'];
    scanObjectUnknownKeys(rawIface, KNOWN_INTERFACE_KEYS, 'interface', new Set(), warnings);
    for (const overrideBucket of ['mcpOverrides', 'skillOverrides'] as const) {
      const mapVal = rawIface[overrideBucket];
      if (!isPlainRecord(mapVal)) continue;
      for (const [entryKey, entryVal] of Object.entries(mapVal)) {
        if (isPlainRecord(entryVal)) {
          scanObjectUnknownKeys(
            entryVal,
            KNOWN_INTERFACE_OVERRIDE_KEYS,
            `interface.${overrideBucket}.${entryKey}`,
            new Set(),
            warnings,
          );
        }
      }
    }
  }

  if (isPlainRecord(rawObj['mcpServers'])) {
    for (const [serverName, serverVal] of Object.entries(rawObj['mcpServers'])) {
      if (isPlainRecord(serverVal)) {
        scanObjectUnknownKeys(
          serverVal,
          KNOWN_MCP_SERVER_KEYS,
          `mcpServers.${serverName}`,
          new Set(),
          warnings,
        );
      }
    }
  }

  return warnings;
}

function validateManifestIconValue(
  rawIcon: unknown,
  fieldPath: string,
  allowHttpUrl: boolean,
  warnings: string[],
): void {
  if (typeof rawIcon !== 'string') return;
  const trimmed = rawIcon.trim();
  if (trimmed.length === 0) return;
  if (
    trimmed.startsWith('./') ||
    trimmed.startsWith('../') ||
    trimmed.startsWith('..\\') ||
    trimmed.startsWith('data:') ||
    path.isAbsolute(trimmed)
  ) {
    return;
  }
  if (allowHttpUrl && /^https?:\/\//i.test(trimmed)) {
    return;
  }
  if (
    !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed) &&
    SUPPORTED_ICON_EXT_SET.has(path.extname(trimmed).toLowerCase())
  ) {
    return;
  }
  if (!BUILTIN_ICON_CANDIDATE_RE.test(trimmed)) {
    return;
  }
  if (!isKnownPluginIconName(trimmed)) {
    const suggestions = suggestSimilarPluginIconNames(trimmed, 5);
    warnings.push(
      `Unknown built-in icon "${trimmed}" in "${fieldPath}" (falls back to default "plugin" glyph at runtime). Similar available icons: ${suggestions.join(', ')}.`,
    );
  }
}

function collectManifestIconAndActivationWarnings(rawObj: Record<string, unknown>): string[] {
  const warnings: string[] = [];

  validateManifestIconValue(rawObj['icon'], 'icon', true, warnings);
  if (isPlainRecord(rawObj['interface'])) {
    validateManifestIconValue(rawObj['interface']['iconUrl'], 'interface.iconUrl', true, warnings);
  }
  if (Array.isArray(rawObj['pages'])) {
    rawObj['pages'].forEach((page, index) => {
      if (isPlainRecord(page)) {
        validateManifestIconValue(page['icon'], `pages[${index}].icon`, false, warnings);
      }
    });
  }
  if (Array.isArray(rawObj['panels'])) {
    rawObj['panels'].forEach((panel, index) => {
      if (isPlainRecord(panel)) {
        validateManifestIconValue(panel['icon'], `panels[${index}].icon`, false, warnings);
      }
    });
  }

  if (Array.isArray(rawObj['activationEvents'])) {
    rawObj['activationEvents'].forEach((item, index) => {
      if (typeof item !== 'string') return;
      const trimmed = item.trim();
      if (trimmed.length > 0 && !isKnownPluginActivationEvent(trimmed)) {
        warnings.push(
          `Unknown activation event "${trimmed}" at "activationEvents[${index}]" (supported events: "onStartup", "onSessionOpen", "onToolCall", "onToolCall:<toolName>").`,
        );
      }
    });
    if (
      rawObj['activationEvents'].length > 0 &&
      (typeof rawObj['main'] !== 'string' || rawObj['main'].trim().length === 0)
    ) {
      warnings.push('Manifest declares "activationEvents" without a "main" entry module.');
    }
  }

  return warnings;
}

async function collectPluginJsFiles(rootDir: string): Promise<string[]> {
  const results: string[] = [];
  async function walk(currentDir: string, depth: number): Promise<void> {
    if (depth > 4) return;
    const entries = await readdir(currentDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath, depth + 1);
      } else if (entry.isFile() && /\.(?:m?js|ts)$/i.test(entry.name)) {
        results.push(fullPath);
      }
    }
  }
  await walk(rootDir, 0);
  return results;
}

export async function runStaticPluginValidation(
  pluginDir: string,
): Promise<StaticPluginValidationReport> {
  const errors: string[] = [];
  const warnings: string[] = [];

  const parsed = await parseManifest(pluginDir);
  for (const diag of parsed.diagnostics) {
    if (diag.severity === 'error') {
      errors.push(diag.message);
    } else {
      warnings.push(diag.message);
    }
  }

  const rawManifestPath =
    parsed.manifestPath ??
    path.join(pluginDir, KIMI_PLUGIN_ROOT_PATH);
  const fallbackManifestPath = path.join(pluginDir, KIMI_PLUGIN_DIR_PATH);
  const rawJsonText = await readFile(rawManifestPath, 'utf8').catch(() =>
    readFile(fallbackManifestPath, 'utf8').catch(() => ''),
  );

  if (rawJsonText) {
    try {
      const parsedRaw: unknown = JSON.parse(rawJsonText);
      if (isPlainRecord(parsedRaw)) {
        const rawObj = parsedRaw;
        for (const removedKey of REMOVED_MANIFEST_TOP_KEYS) {
          if (rawObj[removedKey] !== undefined) {
            errors.push(
              `Manifest uses removed top-level field "${removedKey}". Use the flat top-level contract (id, name, apiVersion, main, activationEvents, pages, panels, sessionCards, marketplaces, settings, permissions).`,
            );
          }
        }
        if (isPlainRecord(rawObj['permissions'])) {
          for (const removedPermKey of REMOVED_PERMISSION_KEYS) {
            if (rawObj['permissions'][removedPermKey] !== undefined) {
              errors.push(
                `Manifest "permissions.${removedPermKey}" has been removed. Declare static network, sandbox, and scopes only.`,
              );
            }
          }
        }
        warnings.push(...collectUnknownManifestFieldWarnings(rawObj));
        warnings.push(...collectManifestIconAndActivationWarnings(rawObj));
        if (Array.isArray(rawObj['marketplaces']) && rawObj['marketplaces'].length > 0) {
          const rawScopes = isPlainRecord(rawObj['permissions'])
            ? rawObj['permissions']['scopes']
            : undefined;
          if (!Array.isArray(rawScopes) || !rawScopes.includes('plugins:manage')) {
            errors.push(
              'Manifest declares "marketplaces" but "permissions.scopes" is missing "plugins:manage". Add "plugins:manage" so users can approve the marketplace sources.',
            );
          }
        }
        if (Array.isArray(rawObj['settings'])) {
          for (const item of rawObj['settings']) {
            if (!isPlainRecord(item)) continue;
            const key = typeof item['key'] === 'string' ? item['key'] : '';
            const type = typeof item['type'] === 'string' ? item['type'] : '';
            if (
              /(?:secret|token|apikey|api_key|password|passwd|private_key)/i.test(key) &&
              type !== 'secret'
            ) {
              errors.push(
                `Setting "${key}" looks like a credential and must use "type": "secret" without a plaintext default.`,
              );
            }
          }
        }
      }
    } catch {}

    for (const rule of SECRET_LEAK_PATTERNS) {
      if (rule.pattern.test(rawJsonText)) {
        errors.push(`Potential secret leaked in manifest: ${rule.label}`);
      }
    }
  }

  const jsFiles = await collectPluginJsFiles(pluginDir);
  let combinedCode = '';
  for (const file of jsFiles) {
    const rel = path.relative(pluginDir, file);
    const content = await readFile(file, 'utf8').catch(() => '');
    combinedCode += `\n${content}`;
    for (const rule of SECRET_LEAK_PATTERNS) {
      if (rule.pattern.test(content)) {
        errors.push(`Potential hardcoded secret in "${rel}": ${rule.label}`);
      }
    }
    for (const removedApi of REMOVED_RUNTIME_API_PATTERNS) {
      if (removedApi.pattern.test(content)) {
        errors.push(`"${rel}" calls removed runtime API ${removedApi.label}`);
      }
    }
  }

  if (parsed.manifest !== undefined && combinedCode.length > 0) {
    const declaredScopes = new Set<string>(parsed.manifest.ui?.permissions?.scopes ?? []);
    const hasWorkspaceAll = declaredScopes.has('workspace:all');
    const usedScopes = new Set<string>();

    for (const rule of SCOPE_USAGE_RULES) {
      if (rule.pattern.test(combinedCode)) {
        usedScopes.add(rule.scope);
        const coveredByAll =
          hasWorkspaceAll &&
          (rule.scope === 'workspace:read' || rule.scope === 'workspace:sessions');
        if (!declaredScopes.has(rule.scope) && !coveredByAll) {
          errors.push(
            `Code uses APIs requiring scope "${rule.scope}", which is missing from permissions.scopes.`,
          );
        }
      }
    }

    const declaresMarketplaces = (parsed.manifest.ui?.marketplaces?.length ?? 0) > 0;
    for (const scope of declaredScopes) {
      if (scope === 'workspace:all') continue;
      if (scope === 'plugins:manage' && declaresMarketplaces) continue;
      if (!usedScopes.has(scope)) {
        warnings.push(
          `Scope "${scope}" is declared in permissions.scopes without matching ctx API usage in local scripts (verify least-privilege).`,
        );
      }
    }
  }

  return {
    valid: errors.length === 0 && parsed.manifest !== undefined,
    ...(parsed.manifest !== undefined
      ? {
          pluginId: normalizePluginId(parsed.manifest.id ?? parsed.manifest.name),
          trustLevel: parsed.manifest.trustLevel ?? 'sandbox',
        }
      : {}),
    errors,
    warnings,
  };
}

function buildScaffoldEntryJs(input: {
  readonly pluginId: string;
  readonly displayName: string;
  readonly slots: ReadonlyArray<'page' | 'panel' | 'sessionCard'>;
  readonly includeMention: boolean;
}): string {
  const lines: string[] = [
    `const SAMPLE_ITEMS = [`,
    `  { id: 'item-1', title: 'Release Readiness', meta: 'v0.1.0', status: 'Ready', tone: 'success', summary: 'All contract and UI checks are green.', details: 'Verified flat manifest fields, hairline row spacing, and least-privilege scopes.' },`,
    `  { id: 'item-2', title: 'Diagnostics Audit', meta: '2 notes', status: 'Review', tone: 'info', summary: 'Review sandbox network allowlist before packaging.', details: 'Confirm every external origin is listed in permissions.network.' }`,
    `];`,
    ``,
    `export async function activate(ctx) {`,
    `  let isZh = String(ctx.env.locale || '').toLowerCase().startsWith('zh');`,
    `  const tr = (zh, en) => (isZh ? zh : en);`,
    `  const renders = new Map();`,
    ``,
  ];

  if (input.includeMention) {
    lines.push(
      `  ctx.composer.registerMention({`,
      `    id: 'items',`,
      `    title: ${JSON.stringify(input.displayName)},`,
      `    async search(query) {`,
      `      const q = String(query || '').trim().toLowerCase();`,
      `      return SAMPLE_ITEMS.filter((it) => !q || it.title.toLowerCase().includes(q)).map((it) => ({`,
      `        id: it.id,`,
      `        label: it.title,`,
      `        meta: it.meta`,
      `      }));`,
      `    },`,
      `    async resolve(id) {`,
      `      const hit = SAMPLE_ITEMS.find((it) => it.id === id);`,
      `      return hit ? hit.title + ': ' + hit.details : '';`,
      `    }`,
      `  });`,
      ``,
    );
  }

  if (input.slots.includes('page')) {
    lines.push(
      `  const PAGE_TITLE = { zh: ${JSON.stringify(input.displayName)}, en: ${JSON.stringify(input.displayName)} };`,
      `  const registerHomePage = () => ctx.ui.registerPage({`,
      `    id: 'home',`,
      `    title: tr(PAGE_TITLE.zh, PAGE_TITLE.en),`,
      `    mount(el) {`,
      `      let query = '';`,
      `      let selected = null;`,
      ``,
      `      function render() {`,
      `        el.textContent = '';`,
      `        const page = document.createElement('div');`,
      `        page.className = 'kc-container';`,
      ``,
      `        if (selected) {`,
      `          const nav = document.createElement('div');`,
      `          nav.className = 'kc-breadcrumb';`,
      `          const back = document.createElement('button');`,
      `          back.type = 'button';`,
      `          back.className = 'kc-breadcrumb-back';`,
      `          back.textContent = tr(PAGE_TITLE.zh, PAGE_TITLE.en);`,
      `          back.addEventListener('click', () => { selected = null; render(); });`,
      `          const sep = document.createElement('span');`,
      `          sep.className = 'kc-breadcrumb-sep';`,
      `          sep.textContent = '/';`,
      `          const cur = document.createElement('span');`,
      `          cur.className = 'kc-breadcrumb-current';`,
      `          cur.textContent = selected.title;`,
      `          nav.append(back, sep, cur);`,
      ``,
      `          const group = document.createElement('div');`,
      `          group.className = 'kc-group';`,
      `          const row = document.createElement('div');`,
      `          row.className = 'kc-group-row';`,
      `          const desc = document.createElement('span');`,
      `          desc.textContent = selected.details;`,
      `          const citeBtn = document.createElement('button');`,
      `          citeBtn.type = 'button';`,
      `          citeBtn.className = 'kc-btn';`,
      `          citeBtn.textContent = tr('引用到输入框', 'Cite in Composer');`,
      `          citeBtn.addEventListener('click', () => {`,
      input.includeMention
        ? `            void ctx.composer.insertReference({ mentionId: 'items', itemId: selected.id, label: selected.title });`
        : `            void ctx.composer.insertReference({ label: selected.title, content: selected.details });`,
      `          });`,
      `          row.append(desc, citeBtn);`,
      `          group.appendChild(row);`,
      `          page.append(nav, group);`,
      `          el.appendChild(page);`,
      `          return;`,
      `        }`,
      ``,
      `        const toolbar = document.createElement('div');`,
      `        toolbar.className = 'kc-toolbar';`,
      `        const searchWrap = document.createElement('label');`,
      `        searchWrap.className = 'kc-search';`,
      `        const inputEl = document.createElement('input');`,
      `        inputEl.className = 'kc-search-input';`,
      `        inputEl.placeholder = tr('筛选条目...', 'Filter items...');`,
      `        inputEl.value = query;`,
      `        inputEl.addEventListener('input', (ev) => { query = ev.target.value; render(); });`,
      `        searchWrap.appendChild(inputEl);`,
      `        toolbar.appendChild(searchWrap);`,
      ``,
      `        const list = document.createElement('div');`,
      `        list.className = 'kc-row-list';`,
      `        const visible = SAMPLE_ITEMS.filter((it) => !query || it.title.toLowerCase().includes(query.toLowerCase()));`,
      `        for (const item of visible) {`,
      `          const row = document.createElement('div');`,
      `          row.className = 'kc-row';`,
      `          row.addEventListener('click', () => { selected = item; render(); });`,
      `          const main = document.createElement('div');`,
      `          main.className = 'kc-row-main';`,
      `          const icon = document.createElement('div');`,
      `          icon.className = 'kc-item-icon';`,
      `          icon.textContent = item.title.slice(0, 1);`,
      `          const body = document.createElement('div');`,
      `          body.className = 'kc-row-body';`,
      `          const head = document.createElement('div');`,
      `          head.className = 'kc-row-head';`,
      `          const title = document.createElement('span');`,
      `          title.className = 'kc-row-title';`,
      `          title.textContent = item.title;`,
      `          const meta = document.createElement('span');`,
      `          meta.className = 'kc-row-meta';`,
      `          meta.textContent = item.meta;`,
      `          head.append(title, meta);`,
      `          const desc = document.createElement('div');`,
      `          desc.className = 'kc-row-desc';`,
      `          desc.textContent = item.summary;`,
      `          body.append(head, desc);`,
      `          main.append(icon, body);`,
      `          const actions = document.createElement('div');`,
      `          actions.className = 'kc-row-actions';`,
      `          const status = document.createElement('span');`,
      `          status.className = 'kc-status kc-status--' + item.tone;`,
      `          status.textContent = item.status;`,
      `          actions.appendChild(status);`,
      `          row.append(main, actions);`,
      `          list.appendChild(row);`,
      `        }`,
      `        page.append(toolbar, list);`,
      `        el.appendChild(page);`,
      `      }`,
      ``,
      `      renders.set('home', render);`,
      `      render();`,
      `    }`,
      `  });`,
      `  registerHomePage();`,
      ``,
    );
  }

  if (input.slots.includes('panel')) {
    lines.push(
      `  ctx.ui.registerPanel({`,
      `    id: 'inspector',`,
      `    title: ${JSON.stringify(`${input.displayName} Panel`)},`,
      `    keepAlive: true,`,
      `    mount(el) {`,
      `      const list = document.createElement('div');`,
      `      list.className = 'kc-row-list';`,
      `      for (const item of SAMPLE_ITEMS) {`,
      `        const row = document.createElement('div');`,
      `        row.className = 'kc-row';`,
      `        const body = document.createElement('div');`,
      `        body.className = 'kc-row-body';`,
      `        const title = document.createElement('div');`,
      `        title.className = 'kc-row-title';`,
      `        title.textContent = item.title;`,
      `        const desc = document.createElement('div');`,
      `        desc.className = 'kc-row-desc';`,
      `        desc.textContent = item.summary;`,
      `        body.append(title, desc);`,
      `        row.appendChild(body);`,
      `        list.appendChild(row);`,
      `      }`,
      `      el.appendChild(list);`,
      `    }`,
      `  });`,
      ``,
    );
  }

  if (input.slots.includes('sessionCard')) {
    lines.push(
      `  ctx.ui.registerSessionCard({`,
      `    id: 'status',`,
      `    mount(el, card) {`,
      `      const render = () => {`,
      `        card.setSummary(String(SAMPLE_ITEMS.length) + tr(' 项进行中', ' active'), 'success');`,
      `      };`,
      `      renders.set('status', render);`,
      `      render();`,
      `      const list = document.createElement('div');`,
      `      list.className = 'kc-row-list';`,
      `      for (const item of SAMPLE_ITEMS) {`,
      `        const row = document.createElement('div');`,
      `        row.className = 'kc-row';`,
      `        const title = document.createElement('span');`,
      `        title.className = 'kc-row-title';`,
      `        title.textContent = item.title;`,
      `        const meta = document.createElement('span');`,
      `        meta.className = 'kc-row-meta';`,
      `        meta.textContent = item.status;`,
      `        row.append(title, meta);`,
      `        list.appendChild(row);`,
      `      }`,
      `      el.appendChild(list);`,
      `    }`,
      `  });`,
      ``,
    );
  }

  lines.push(
    `  ctx.env.onChange((nextEnv) => {`,
    `    const nextZh = String(nextEnv.locale || '').toLowerCase().startsWith('zh');`,
    `    if (nextZh !== isZh) {`,
    `      isZh = nextZh;`,
    ...(input.slots.includes('page')
      ? [`      if (PAGE_TITLE.zh !== PAGE_TITLE.en) registerHomePage();`]
      : []),
    `    }`,
    `    for (const render of renders.values()) render();`,
    `  });`,
    `}`,
    ``,
  );
  return lines.join('\n');
}

function selectReminderVariant(
  injectedAt: number | null,
  history: readonly ContextMessage[],
): 'full' | 'sparse' | null {
  if (injectedAt === null) return 'full';
  let assistantTurnsSince = 0;
  for (let i = injectedAt + 1; i < history.length; i += 1) {
    const message = history[i];
    if (message === undefined) continue;
    if (message.role === 'assistant') {
      assistantTurnsSince += 1;
    }
  }
  if (assistantTurnsSince >= PLUGIN_DEV_FULL_REFRESH_TURNS) return 'full';
  if (assistantTurnsSince >= PLUGIN_DEV_DEDUP_MIN_TURNS) return 'sparse';
  return null;
}
