import {
  createDecorator,
  ref,
  type LiveRef,
  type ServiceIdentifier,
  type ServicesAccessor,
} from '#/_base/di/instantiation';
import { combinedDisposable } from '#/_base/di/lifecycle';
import { Service } from '#/_base/di/service';
import { Emitter, type Event } from '#/_base/event';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IEventService } from '#/app/event/event';
import { IFlagService } from '#/app/flag/flag';
import { hashReminderText, isCompactionSummaryOrigin } from '#/features/reminder/hashStateFold';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { qualifyMcpToolName, sanitizeMcpNamePart } from '#/mcpCore/tool-naming';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { sessionMetadataDataKey } from '#/session/sessionMetadata/sessionMetadataService';
import { ISessionStateService } from '#/session/state/sessionState';
import { isMcpToolName } from '#/tool/toolContract';

import { UI_PLUGINS_FLAG_ID } from '../app/flag';
import { IPluginService } from '../app/plugin';
import { PluginModesChanged } from '../app/pluginEvents';
import {
  disambiguatedPluginToolName,
  normalizePluginId,
  type EnabledPluginMode,
} from '../app/types';
import { IPluginUiGovernanceService } from '../app/uiGovernance';

export { PluginModesChanged, type PluginModesChangedPayload } from '../app/pluginEvents';

export const PLUGIN_MODES_METADATA_KEY = 'plugin_modes';
export const PLUGIN_MODES_REMINDER_VARIANT = 'plugin_modes';

const MODE_KEY_PARTS_RE = /^([A-Za-z0-9_.-]+(?:@[A-Za-z0-9_.-]+)?):([A-Za-z0-9_.:-]+)$/;

export function normalizePluginModeKey(raw: string): string | undefined {
  const match = MODE_KEY_PARTS_RE.exec(raw.trim());
  return match === null ? undefined : `${normalizePluginId(match[1]!)}:${match[2]!.trim()}`;
}

export function normalizePluginModeKeys(modes: readonly unknown[] | undefined): string[] {
  if (!Array.isArray(modes)) return [];
  const seen = new Set<string>();
  for (const item of modes) {
    if (typeof item !== 'string') continue;
    const key = normalizePluginModeKey(item);
    if (key !== undefined) seen.add(key);
  }
  return [...seen];
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

const GLOB_CHARS_RE = /[*?[\]{}]/;

function expandModeToolPatterns(mode: EnabledPluginMode): readonly string[] {
  const patterns = new Set<string>();
  const ownMcpPrefixes = mode.mcpRuntimeServerNames.map(
    (server) => `mcp__${sanitizeMcpNamePart(server)}__`,
  );
  for (const rawTool of mode.tools) {
    const trimmed = rawTool.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('mcp__')) {
      if (ownMcpPrefixes.some((prefix) => trimmed.startsWith(prefix))) {
        patterns.add(trimmed);
      }
      continue;
    }
    const sepMatch = /^([A-Za-z0-9_.-]+)[:/]([A-Za-z0-9_.:*-]+)$/.exec(trimmed);
    if (sepMatch !== null) {
      const mapped = mode.mcpServerMap[sepMatch[1]!];
      if (mapped !== undefined) {
        const subTool = sepMatch[2]!;
        patterns.add(
          GLOB_CHARS_RE.test(subTool)
            ? `mcp__${sanitizeMcpNamePart(mapped)}__${subTool}`
            : qualifyMcpToolName(mapped, subTool),
        );
      }
      continue;
    }
    if (!GLOB_CHARS_RE.test(trimmed)) {
      const disambiguated = disambiguatedPluginToolName(mode.pluginId, trimmed);
      if (!isMcpToolName(disambiguated)) {
        patterns.add(disambiguated);
      }
    }
    for (const server of mode.mcpRuntimeServerNames) {
      patterns.add(
        GLOB_CHARS_RE.test(trimmed)
          ? `mcp__${sanitizeMcpNamePart(server)}__${trimmed}`
          : qualifyMcpToolName(server, trimmed),
      );
    }
  }
  return [...patterns];
}

export type PluginModesReminderDisclosure =
  | {
      readonly kind: 'active';
      readonly modeKeys: readonly string[];
      readonly signature: string;
    }
  | {
      readonly kind: 'exit';
    };

function isPluginModesReminderDisclosure(value: unknown): value is PluginModesReminderDisclosure {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  if (record['kind'] === 'exit') return true;
  return (
    record['kind'] === 'active' &&
    typeof record['signature'] === 'string' &&
    Array.isArray(record['modeKeys']) &&
    record['modeKeys'].every((item) => typeof item === 'string')
  );
}

function formatPluginModesExitReminder(modeKeys: readonly string[]): string {
  const formatted = modeKeys.map((key) => `\`${key}\``).join(', ');
  return modeKeys.length === 1
    ? `Plugin mode ${formatted} is now off. Follow standard instructions.`
    : `Plugin modes ${formatted} are now off. Follow standard instructions.`;
}

export interface ISessionPluginModeService {
  readonly _serviceBrand: undefined;
  readonly activeModes: readonly string[];
  readonly onDidChange: Event<readonly string[]>;
  setActiveModes(modes: readonly string[]): Promise<readonly string[]>;
  ensurePluginsLoaded(): Promise<void>;
  enabledWorkspaceModesSync(): readonly EnabledPluginMode[];
  enabledWorkspaceModes(): Promise<readonly EnabledPluginMode[]>;
  isRuntimeToolAllowed(pluginId: string, toolName: string, exposedName: string): boolean;
  disabledToolPatterns(): readonly string[];
}

export const ISessionPluginModeService: ServiceIdentifier<ISessionPluginModeService> =
  createDecorator<ISessionPluginModeService>('sessionPluginModeService');

export class SessionPluginModeService extends Service implements ISessionPluginModeService {
  declare readonly _serviceBrand: undefined;

  private active: readonly string[] = [];
  private restoredPromise: Promise<void> | null = null;
  private readonly onDidChangeEmitter = this._register(new Emitter<readonly string[]>());
  readonly onDidChange: Event<readonly string[]> = this.onDidChangeEmitter.event;

  constructor(
    @ISessionContext private readonly sessionCtx: ISessionContext,
    @ISessionMetadata private readonly sessionMetadata: ISessionMetadata,
    @ISessionStateService private readonly sessionStates: ISessionStateService,
    @IPluginService private readonly plugins: IPluginService,
    @ref(IPluginUiGovernanceService)
    private readonly governanceRef?: LiveRef<IPluginUiGovernanceService>,
    @ref(IEventService)
    private readonly eventsRef?: LiveRef<IEventService>,
    @ref(IFlagService)
    private readonly flagsRef?: LiveRef<IFlagService>,
  ) {
    super();
    if (this.sessionStates.has(sessionMetadataDataKey)) {
      this.active = normalizePluginModeKeys(
        this.sessionStates.get(sessionMetadataDataKey)?.custom?.[PLUGIN_MODES_METADATA_KEY] as
          | readonly unknown[]
          | undefined,
      );
    }
    this.restoredPromise = this.restoreFromMetadata();
    this._register(
      this.sessionMetadata.onDidChangeMetadata((event) => {
        if (event.changed.includes('custom')) void this.restoreFromMetadata();
      }),
    );
    this._register(this.plugins.onDidReload(() => this.onDidChangeEmitter.fire(this.active)));
    this._register(this.plugins.onDidMutate(() => this.onDidChangeEmitter.fire(this.active)));
    const gov = this.governanceRef?.current;
    if (gov !== undefined) {
      this._register(
        gov.onDidChange((ev) => {
          if (ev.kind === 'governance' || ev.kind === 'remove') this.onDidChangeEmitter.fire(this.active);
        }),
      );
    }
    const flags = this.flagsRef?.current;
    if (flags !== undefined && typeof flags.onDidChangeFlags === 'function') {
      this._register(flags.onDidChangeFlags(() => this.onDidChangeEmitter.fire(this.active)));
    }
  }

  get activeModes(): readonly string[] {
    return this.active;
  }

  private isUiPluginsEnabled(): boolean {
    const flags = this.flagsRef?.current;
    return flags === undefined ? true : flags.enabled(UI_PLUGINS_FLAG_ID);
  }

  async ensurePluginsLoaded(): Promise<void> {
    await this.restoredPromise?.catch(() => undefined);
    await Promise.all([
      this.governanceRef?.current?.warmCache().catch(() => undefined),
      this.plugins.enabledModes?.().catch(() => undefined),
    ]);
  }

  async setActiveModes(modes: readonly string[]): Promise<readonly string[]> {
    await this.restoredPromise?.catch(() => undefined);
    const normalized = normalizePluginModeKeys(modes);
    await this.persistToMetadata(normalized);
    if (!sameStringList(this.active, normalized)) {
      this.active = normalized;
      this.notifyActiveChanged();
    }
    return [...this.active];
  }

  private notifyActiveChanged(): void {
    this.onDidChangeEmitter.fire(this.active);
    this.eventsRef?.current?.publish(
      new PluginModesChanged({
        payload: { sessionId: this.sessionCtx.sessionId, pluginModes: [...this.active] },
      }),
    );
  }

  private filterWorkspaceModes(raw: readonly EnabledPluginMode[]): readonly EnabledPluginMode[] {
    const gov = this.governanceRef?.current;
    if (gov?.isPluginActiveInWorkspaceSync === undefined) return raw;
    return raw.filter(
      (m) => gov.isPluginActiveInWorkspaceSync?.(m.pluginId, this.sessionCtx.workspaceId, 'modes') !== false,
    );
  }

  enabledWorkspaceModesSync(): readonly EnabledPluginMode[] {
    if (!this.isUiPluginsEnabled()) return [];
    return this.filterWorkspaceModes(this.plugins.enabledModesSync?.() ?? []);
  }

  async enabledWorkspaceModes(): Promise<readonly EnabledPluginMode[]> {
    if (!this.isUiPluginsEnabled()) return [];
    await this.governanceRef?.current?.warmCache().catch(() => undefined);
    if (!this.isUiPluginsEnabled()) return [];
    return this.filterWorkspaceModes(
      (await this.plugins.enabledModes?.()) ?? this.plugins.enabledModesSync?.() ?? [],
    );
  }

  isRuntimeToolAllowed(pluginId: string, toolName: string, exposedName: string): boolean {
    if (!this.isUiPluginsEnabled()) return true;
    const targetId = normalizePluginId(pluginId);
    const disambiguated = disambiguatedPluginToolName(targetId, toolName);
    const claiming = this.enabledWorkspaceModesSync().filter(
      (m) =>
        m.pluginId === targetId &&
        (m.tools.includes(toolName) ||
          m.tools.includes(exposedName) ||
          m.tools.includes(disambiguated)),
    );
    if (claiming.length === 0) return true;
    const activeSet = new Set(this.active);
    return claiming.some((m) => activeSet.has(m.key));
  }

  disabledToolPatterns(): readonly string[] {
    if (!this.isUiPluginsEnabled()) return [];
    const modes = this.enabledWorkspaceModesSync();
    if (modes.length === 0) return [];
    const activeSet = new Set(this.active);
    const allowed = new Set<string>();
    const inactiveClaimed = new Set<string>();
    for (const mode of modes) {
      if (mode.tools.length === 0) continue;
      const target = activeSet.has(mode.key) ? allowed : inactiveClaimed;
      for (const pattern of expandModeToolPatterns(mode)) target.add(pattern);
    }
    return [...inactiveClaimed].filter((pattern) => !allowed.has(pattern));
  }

  private async restoreFromMetadata(): Promise<void> {
    try {
      await this.sessionMetadata.ready;
      const meta = await this.sessionMetadata.read();
      const persisted = normalizePluginModeKeys(
        meta.custom?.[PLUGIN_MODES_METADATA_KEY] as readonly unknown[] | undefined,
      );
      if (!sameStringList(this.active, persisted)) {
        this.active = persisted;
        this.notifyActiveChanged();
      }
    } catch {
    } finally {
      this.restoredPromise = null;
    }
  }

  private async persistToMetadata(modes: readonly string[]): Promise<void> {
    await this.sessionMetadata.ready;
    const current = await this.sessionMetadata.read();
    const existing = normalizePluginModeKeys(
      current.custom?.[PLUGIN_MODES_METADATA_KEY] as readonly unknown[] | undefined,
    );
    if (sameStringList(existing, modes)) return;
    const nextCustom: Record<string, unknown> = { ...current.custom };
    if (modes.length > 0) nextCustom[PLUGIN_MODES_METADATA_KEY] = [...modes];
    else delete nextCustom[PLUGIN_MODES_METADATA_KEY];
    await this.sessionMetadata.update({ custom: nextCustom }, { touchUpdatedAt: false });
  }
}

export interface IAgentPluginModeService {
  readonly _serviceBrand: undefined;
  readonly activeModes: readonly string[];
  readonly hasConfiguredModes: boolean;
  setActiveModes(modes: readonly string[]): Promise<readonly string[]>;
}

export const IAgentPluginModeService: ServiceIdentifier<IAgentPluginModeService> =
  createDecorator<IAgentPluginModeService>('agentPluginModeService');

export async function setAgentPluginModes(
  accessor: ServicesAccessor,
  modes: readonly string[],
): Promise<readonly string[]> {
  return accessor.get(IAgentPluginModeService).setActiveModes(modes);
}

export class AgentPluginModeService extends Service implements IAgentPluginModeService {
  declare readonly _serviceBrand: undefined;

  private configured = false;

  constructor(
    @IAgentScopeContext private readonly agentCtx: IAgentScopeContext,
    @ISessionPluginModeService private readonly sessionModes: ISessionPluginModeService,
    @IAgentLoopService loop: IAgentLoopService,
    @IAgentReminderService reminder: IAgentReminderService,
    @IFlagService private readonly flags: IFlagService,
  ) {
    super();
    this._register(loop.beforeStart('plugin.modes', () => this.sessionModes.ensurePluginsLoaded()));
    if (this.agentCtx.agentId !== MAIN_AGENT_ID) return;
    if (this.sessionModes.activeModes.length > 0) this.configured = true;
    this._register(
      this.sessionModes.onDidChange((modes) => {
        if (modes.length > 0) this.configured = true;
      }),
    );
    const reminderSub = reminder.register<PluginModesReminderDisclosure>(
      PLUGIN_MODES_REMINDER_VARIANT,
      async ({ lastInjectedAt, lastDisclosure }) => {
        if (!this.flags.enabled(UI_PLUGINS_FLAG_ID)) {
          return undefined;
        }
        await this.sessionModes.ensurePluginsLoaded();
        const history = typeof loop.messages === 'function' ? loop.messages() : undefined;
        const compactionIndex = history?.findLastIndex(isCompactionSummaryOrigin) ?? -1;
        const survivedCompaction =
          compactionIndex < 0 || (lastInjectedAt !== null && lastInjectedAt > compactionIndex);
        const prevDisclosure =
          survivedCompaction && isPluginModesReminderDisclosure(lastDisclosure)
            ? lastDisclosure
            : undefined;
        const activeKeys = this.sessionModes.activeModes;
        const availableByKey =
          activeKeys.length > 0
            ? new Map(
                (await this.sessionModes.enabledWorkspaceModes()).map((mode) => [mode.key, mode]),
              )
            : new Map<string, EnabledPluginMode>();
        const disclosedModes: EnabledPluginMode[] = [];
        const sections: string[] = [];
        for (const key of activeKeys) {
          const mode = availableByKey.get(key);
          if (mode?.systemReminder) {
            disclosedModes.push(mode);
            sections.push(
              `<plugin_mode id="${mode.key}" title="${mode.title}">\n${mode.systemReminder}\n</plugin_mode>`,
            );
          }
        }
        if (sections.length === 0) {
          if (prevDisclosure?.kind !== 'active') return undefined;
          return {
            content: formatPluginModesExitReminder(prevDisclosure.modeKeys),
            disclosure: { kind: 'exit' },
          };
        }
        const activeBody = ['# Active Plugin Modes', '', ...sections].join('\n\n');
        const signature = hashReminderText(activeBody);
        const modeKeys = disclosedModes.map((mode) => mode.key);
        if (prevDisclosure?.kind === 'active' && prevDisclosure.signature === signature) {
          return undefined;
        }
        const activeSet = new Set(modeKeys);
        const exitedKeys =
          prevDisclosure?.kind === 'active'
            ? prevDisclosure.modeKeys.filter((key) => !activeSet.has(key))
            : [];
        const content =
          exitedKeys.length > 0
            ? `${activeBody}\n\n${formatPluginModesExitReminder(exitedKeys)}`
            : activeBody;
        return {
          content,
          disclosure: {
            kind: 'active',
            modeKeys,
            signature,
          },
        };
      },
    );
    this._register(combinedDisposable(reminderSub));
  }

  get activeModes(): readonly string[] {
    return this.agentCtx.agentId === MAIN_AGENT_ID ? this.sessionModes.activeModes : [];
  }

  get hasConfiguredModes(): boolean {
    return this.agentCtx.agentId === MAIN_AGENT_ID && (this.configured || this.sessionModes.activeModes.length > 0);
  }

  async setActiveModes(modes: readonly string[]): Promise<readonly string[]> {
    if (this.agentCtx.agentId !== MAIN_AGENT_ID) return [];
    this.configured = true;
    return this.sessionModes.setActiveModes(modes);
  }
}
