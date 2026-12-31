import { reactive, ref, shallowReactive, toRaw } from 'vue';
import type {
  AppApprovalRequest,
  AppPluginContributedPage,
  AppPluginContributedSelectionAction,
  AppPluginContributedSessionCard,
  AppPluginDiagnosticLogKind,
  AppPluginSummary,
  AppPluginTrustLevel,
  AppPluginUiManifest,
  AppPluginUiPermissions,
  AppQuestionRequest,
  KimiEventConnection,
  PluginWsHookEventType,
  QuestionAnswer,
} from '../../../core/api';
import type {
  ParsedPluginDeepLink,
  PluginExtraCapabilitiesInput,
  SessionUrlMode,
} from '../../../core/lib';
import type { IconName } from '../../../ui/icons/icons';
import { getClientApi } from '../../client/api';
import type { PluginSelectionActionPayload } from '../../lib/selectionMarkdown';

export type { PluginSelectionActionPayload };

export const PLUGIN_HOOK_INVOKE_TIMEOUT_MS = 4000;
export const MAX_KEEP_ALIVE_PLUGIN_PANELS = 3;
export const MAX_PLUGIN_DIAGNOSTICS = 10;
export const SESSION_CARD_MAX_HEIGHT = 260;
export const SESSION_CARD_MAX_HEADER_ACTIONS = 2;
export const PLUGIN_PICK_FILE_MAX_BYTES = 20 * 1024 * 1024;
export const PLUGIN_PICK_FILE_TEXT_MAX_BYTES = 2 * 1024 * 1024;
export const PLUGIN_SAVE_FILE_MAX_BYTES = 25 * 1024 * 1024;
export const PLUGIN_COMPOSER_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const MAX_PLUGIN_BROWSER_TABS = 3;
export const PLUGIN_OPEN_BROWSER_RATE_WINDOW_MS = 10_000;
export const MAX_PLUGIN_OPEN_BROWSER_CALLS_PER_WINDOW = 5;

export const RESERVED_BUILTIN_SLASH_COMMANDS: ReadonlySet<string> = new Set([
  'agents', 'btw', 'clear', 'compact', 'config', 'diff', 'doctor', 'export', 'fork',
  'goal', 'help', 'init', 'login', 'logout', 'mcp', 'model', 'new', 'plan', 'plugin',
  'plugin-dev', 'plugins', 'reload', 'review', 'skills', 'status', 'swarm', 'terminal',
  'theme', 'tower', 'undo', 'vim',
]);

export interface PluginMessagePortLike {
  postMessage(message: unknown): void;
  addEventListener?(type: 'message', listener: (event: { data: unknown }) => void): void;
  removeEventListener?(type: 'message', listener: (event: { data: unknown }) => void): void;
  on?(event: 'message', listener: (data: unknown) => void): void;
  off?(event: 'message', listener: (data: unknown) => void): void;
  start?(): void;
  close?(): void;
}

export interface SessionCardHeaderAction {
  id: string;
  icon: IconName | `./${string}.svg` | `data:image/svg+xml,${string}` | `data:image/svg+xml;${string}`;
  title: string;
  disabled?: boolean;
  loading?: boolean;
  onClick?: () => void | Promise<void>;
}

export interface PluginSessionCardHeaderActionItem {
  id: string;
  iconName?: IconName;
  iconUrl?: string;
  title: string;
  disabled?: boolean;
  loading?: boolean;
  targetId: string;
}

export type PluginSessionCardTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';
export type PluginLocalizedTitleMap = Readonly<Record<string, string>>;
export type PluginTitleSpec = string | PluginLocalizedTitleMap;

export interface UiPluginFrameViewFields {
  url?: string;
  resolvedUrl?: string;
  isLocalAsset: boolean;
  iframeSandbox: string;
  iframeAllow: string;
  html?: string;
  hasMount: boolean;
  needsPermissionApproval: boolean;
  bootNonce: number;
  frameSrc?: string;
  frameBootKey?: string;
}

export interface UiPluginIconFields {
  rawIcon?: string;
  icon?: string;
  iconName: IconName;
  iconUrl?: string;
}

export interface UiPluginPageEntry
  extends AppPluginContributedPage,
    UiPluginIconFields,
    UiPluginFrameViewFields {
  key: string;
  pluginId: string;
}

export interface UiPluginMarketplacePageEntry extends UiPluginFrameViewFields {
  key: string;
  pluginId: string;
  marketplaceId: string;
  targetViewId: string;
  title: string;
}

export interface UiPluginPanelEntry extends UiPluginPageEntry {
  expandable: boolean;
  keepAlive: boolean;
}

export interface UiPluginSessionCardEntry
  extends Omit<AppPluginContributedSessionCard, 'order'>,
    Partial<UiPluginFrameViewFields> {
  key: string;
  pluginId: string;
  order: number;
  summaryText?: string;
  summaryTone?: PluginSessionCardTone;
  headerActions?: PluginSessionCardHeaderActionItem[];
  frameHeight?: number;
  contentHeight?: number;
}

export interface UiPluginSelectionActionEntry extends AppPluginContributedSelectionAction {
  key: string;
  pluginId: string;
  iconName: IconName;
  iconUrl?: string;
}

export interface UiPluginCommandEntry {
  key: string;
  pluginId: string;
  pluginDisplayName: string;
  name: string;
  slashName: string;
  description: string;
}

export interface UiPluginMentionSourceEntry {
  key: string;
  pluginId: string;
  id: string;
  title: string;
  icon?: string;
}

export interface UiPluginMentionSearchItem {
  id: string;
  label: string;
  meta?: string;
}

export interface UiPluginToolPresentation {
  label: string;
  summary?: string;
}

export interface UiPluginPickedFilePayload {
  name: string;
  size: number;
  type: string;
  text?: string;
  bytesBase64: string;
}

export interface UiPluginSavedFilePayload {
  saved: boolean;
  fileName?: string;
}

export interface UiPluginDiagnosticEntry {
  id: string;
  timestamp: string;
  kind: 'runtime-error' | 'permission-denied' | 'network-denied' | 'handshake-denied' | 'callback-error';
  message: string;
  method?: string;
}

export interface UiPluginHostFrameDescriptor {
  pluginId: string;
  version: string;
  bootKey: string;
  handshakeNonce: string;
  src: string;
  main: string;
  sandbox: string;
  allow: string;
}

export interface PluginInstallConfirmationTarget {
  targetPluginId: string;
  targetDisplayName: string;
  targetVersion?: string;
  targetDescription?: string;
  source?: string;
  previousVersion?: string;
  iconUrl?: string;
  kind: 'plugin-install' | 'plugin-upgrade';
  permissions: AppPluginUiPermissions;
  ui?: AppPluginUiManifest;
  extra?: PluginExtraCapabilitiesInput;
  trustLevel?: AppPluginTrustLevel;
  requireLocalProcessConfirm: boolean;
  overwriteLocalChanges?: boolean;
}

export interface PluginOpenBrowserOptions {
  tabKey?: string;
  title?: string;
  activate?: boolean;
  muted?: boolean;
}

export interface UiPluginOpenBrowserInput {
  url: string;
  pluginId: string;
  tabKey?: string;
  pluginTabKey?: string;
  title?: string;
  activate: boolean;
  muted?: boolean;
}

export interface UiPluginBrowserTabInspection {
  count: number;
  hasTabKey: (pluginTabKey: string) => boolean;
}

export interface UiPluginHostDelegates {
  fillDraft?: (input: { text: string; mode: 'replace' | 'append' }) => void | Promise<void>;
  addComposerAttachments?: (input: {
    files: File[];
    sessionId?: string;
  }) => boolean | void | Promise<boolean | void>;
  sendPrompt?: (input: { text: string; sessionId?: string }) => Promise<{ status: string }>;
  steerPrompt?: (input: { text: string; sessionId?: string }) => Promise<void>;
  selectSession?: (sessionId: string) => Promise<void>;
  openPluginPanel?: (entry: UiPluginPanelEntry) => void;
  closePluginPanels?: (pluginId: string, panelId?: string) => void;
  openPluginDetails?: (pluginId: string) => void | Promise<void>;
  openBrowser?: (
    input: UiPluginOpenBrowserInput,
  ) => Promise<{ fallbackExternal?: boolean } | void> | { fallbackExternal?: boolean } | void;
  countPluginBrowserTabs?: (pluginId: string) => UiPluginBrowserTabInspection;
  openExternal?: (url: string) => Promise<void>;
  pickFile?: (input: { accept?: string }) => Promise<UiPluginPickedFilePayload | null>;
  saveFile?: (input: {
    fileName: string;
    bytes: Uint8Array;
    mimeType: string;
  }) => Promise<UiPluginSavedFilePayload>;
  confirmPluginInstall?: (
    input: PluginInstallConfirmationTarget & { requesterPluginId: string; requesterDisplayName: string },
  ) => Promise<{ approved: boolean; trustLocalProcess?: boolean }>;
}

export interface ResolvedPluginContributionIcon {
  icon?: string;
  iconName: IconName;
  iconUrl?: string;
}

export interface RedactedInstalledPluginEntry {
  id: string;
  displayName: string;
  version: string;
  enabled: boolean;
  sourceKind: string;
  locallyModified?: boolean;
}

export interface OpenPluginPageOptions {
  urlMode?: SessionUrlMode;
  fromRoute?: boolean;
}

export interface ClosePluginPageOptions {
  syncUrl?: boolean;
  urlMode?: 'push' | 'replace';
  fromRoute?: boolean;
}

export interface RegisteredToolInternal {
  pluginId: string;
  name: string;
  overwrite: boolean;
  disclosure?: 'inline' | 'deferred';
  description: string;
  parameters: Record<string, unknown>;
  hasPresent: boolean;
  hasTitle: boolean;
  staticTitle?: string;
  titleTemplate?: string;
  port: PluginMessagePortLike;
}

export interface RegisteredHookInternal {
  pluginId: string;
  hookId: string;
  event: PluginWsHookEventType;
  matcher?: string;
  port: PluginMessagePortLike;
}

export interface RegisteredCommandInternal extends UiPluginCommandEntry {
  port: PluginMessagePortLike | null;
}

export interface RegisteredMentionSourceInternal extends UiPluginMentionSourceEntry {
  port: PluginMessagePortLike | null;
}

export interface PendingCallback {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

export interface PortBinding {
  instance: PluginSandboxInstance;
  port: PluginMessagePortLike;
  detach: () => void;
  pendingCallbacks: Map<string, PendingCallback>;
  inFlightRpcs: Map<string, AbortController>;
  sessionSubscribed: boolean;
  watchedSessionIds: Set<string>;
}

export interface AuxiliaryFrameState {
  id: string;
  bootNonce: number;
  bootKey: string;
  handshakeNonce: string;
  handshakeConsumed: boolean;
  src: string;
  iframeWindow: Window | null;
  portBinding: PortBinding | null;
}

export interface ActivationWaiter {
  resolve: (activated: boolean) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface PluginSandboxInstance {
  pluginId: string;
  installedAt?: string;
  displayName: string;
  pluginIcon?: string;
  version: string;
  source: AppPluginSummary['source'];
  originalSource?: string;
  assetToken?: string;
  bootNonce: number;
  bootKey: string;
  handshakeNonce: string;
  handshakeConsumed: boolean;
  booted: boolean;
  directPortAttached: boolean;
  manifest: AppPluginUiManifest;
  interfaceLocales?: Record<string, Record<string, unknown>>;
  declaredPermissions: AppPluginUiPermissions;
  effectivePermissions: AppPluginUiPermissions;
  needsPermissionApproval: boolean;
  disabledCapabilities: Set<string>;
  src: string;
  sandbox: string;
  allow: string;
  activated: boolean;
  activationWaiters: Set<ActivationWaiter>;
  primaryPort: PortBinding | null;
  auxiliaryPorts: Set<PortBinding>;
  iframeWindow: Window | null;
  pendingPanelParams: Map<string, { params: unknown }>;
  sessionSubscribed: boolean;
  watchedSessionIds: Set<string>;
  pluginsSubscribed: boolean;
  pages: Map<string, UiPluginPageEntry>;
  pageFrames: Map<string, AuxiliaryFrameState>;
  pageTitleSpecs: Map<string, PluginTitleSpec | undefined>;
  marketplacePages: Map<string, UiPluginMarketplacePageEntry>;
  marketplaceFrames: Map<string, AuxiliaryFrameState>;
  marketplaceTitleSpecs: Map<string, PluginTitleSpec | undefined>;
  panels: Map<string, UiPluginPanelEntry>;
  panelFrames: Map<string, AuxiliaryFrameState>;
  panelTitleSpecs: Map<string, PluginTitleSpec | undefined>;
  sessionCards: Map<string, UiPluginSessionCardEntry>;
  sessionCardFrames: Map<string, AuxiliaryFrameState>;
  sessionCardActionPorts: Map<string, PortBinding>;
  sessionCardTitleSpecs: Map<string, PluginTitleSpec | undefined>;
  tools: Map<string, RegisteredToolInternal>;
  hooks: Map<string, RegisteredHookInternal>;
  commands: Map<string, RegisteredCommandInternal>;
  mentionSources: Map<string, RegisteredMentionSourceInternal>;
  providers: Set<string>;
}

export interface PluginRpcContext {
  instance: PluginSandboxInstance;
  binding: PortBinding;
  method: string;
  params: Record<string, unknown>;
  rpcSignal?: AbortSignal;
  rpcId?: string;
}

export type PluginRpcMethodHandler = (ctx: PluginRpcContext) => unknown;

export const hostState = {
  instances: shallowReactive<Record<string, PluginSandboxInstance>>({}),
  registryVersion: ref(0),
  sessionInfoPanelOpen: ref(false),
  currentTheme: ref<'light' | 'dark'>('light'),
  currentLocale: ref<string>('en'),
  currentHostKind: ref<'desktop' | 'web'>('desktop'),
  currentUriScheme: ref<'kimi-code' | 'kimi-code-canary'>('kimi-code'),
  keepAliveHiddenPanelsLru: ref<string[]>([]),
  pluginDiagnostics: reactive<Record<string, UiPluginDiagnosticEntry[]>>({}),
  pluginCrashErrors: reactive<Record<string, string | null>>({}),
  toolPresentations: reactive<Record<string, UiPluginToolPresentation | null>>({}),
  toolPresentationInFlight: new Set<string>(),
  pendingDeepLinksByPlugin: new Map<string, ParsedPluginDeepLink[]>(),
  mentionItemSourceByKey: new Map<string, string>(),
  installedFingerprints: new Map<string, string>(),
  inFlightNetFetches: new Map<string, AbortController>(),
  inFlightBackendCalls: new Map<string, AbortController>(),
  inFlightSaveFilePlugins: new Set<string>(),
  inFlightOpenBrowserPlugins: new Set<string>(),
  openBrowserTimestampsByPlugin: new Map<string, number[]>(),
  pluginToastTimestamps: new Map<string, number[]>(),
  globalWatchedSessionRefs: new Map<string, number>(),
  globalWatchedSessionVersion: ref(0),
  sessionSubscriberCount: ref(0),
  bootCounter: 0,
  callbackSeq: 0,
  diagnosticSeq: 0,
  pluginEventFrameSeq: 0,
  delegates: {} as UiPluginHostDelegates,
  hostStarted: false,
  initialShelfSynced: false,
  windowListenerAttached: false,
  attachedEventConn: null as KimiEventConnection | null,
  stopShelfListeners: [] as Array<() => void>,
  hostEnabledGetter: null as (() => boolean) | null,
};

export const hostLifecycleHooks: {
  ensureSandboxBooted: (pluginId: string, timeoutMs?: number) => Promise<boolean>;
  reloadSandbox: (pluginId: string) => Promise<boolean>;
  registerMetadata: (
    summary: AppPluginSummary,
    options?: { eagerBoot?: boolean; preserveOpenViews?: boolean },
  ) => PluginSandboxInstance | null;
  syncWithShelf: (
    forcePluginId?: string,
    options?: { eagerBootPluginId?: string; preserveOpenViews?: boolean },
  ) => void;
  isHostEnabled: () => boolean;
} = {
  ensureSandboxBooted: () => Promise.resolve(false),
  reloadSandbox: () => Promise.resolve(false),
  registerMetadata: () => null,
  syncWithShelf: () => {},
  isHostEnabled: () => false,
};

export const bumpRegistry = (): void => {
  hostState.registryVersion.value += 1;
};

export const nextBootNonce = (): number => ++hostState.bootCounter;

export const nextCallbackId = (): string =>
  `cb_${Date.now().toString(36)}_${(++hostState.callbackSeq).toString(36)}`;

export const nextPluginEventId = (): string => `pev_${++hostState.pluginEventFrameSeq}`;

export const isAbortLikeError = (e: unknown): boolean =>
  (e instanceof Error || (typeof DOMException !== 'undefined' && e instanceof DOMException)) &&
  e.name === 'AbortError';

export const createHostAbortError = (): Error =>
  typeof DOMException === 'function'
    ? new DOMException('The operation was aborted.', 'AbortError')
    : Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });

export const withHiddenSignal = <T extends object>(obj: T, signal?: AbortSignal): T =>
  signal ? Object.defineProperty(obj, 'signal', { value: signal, enumerable: false, configurable: true }) : obj;

export const assertNotAborted = (signal?: AbortSignal): void => {
  if (signal?.aborted) throw createHostAbortError();
};

export const strParam = (params: Record<string, unknown>, key: string): string =>
  typeof params[key] === 'string' ? params[key] : '';

export const optTrimmed = (params: Record<string, unknown>, key: string): string | undefined => {
  const raw = params[key];
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

export const reqTrimmed = (params: Record<string, unknown>, key: string, errorMessage: string): string => {
  const val = optTrimmed(params, key);
  if (!val) throw new Error(errorMessage);
  return val;
};

export const requireExplicitPluginSessionId = (params: Record<string, unknown>, method: string): string =>
  reqTrimmed(params, 'sessionId', `${method} requires sessionId`);

export const readPluginInteractionId = (params: Record<string, unknown>, alias: string): string =>
  optTrimmed(params, 'interactionId') ?? optTrimmed(params, alias) ?? '';

export const toPluginApprovalInteraction = (approval: AppApprovalRequest): Record<string, unknown> => ({
  kind: 'approval',
  interactionId: approval.approvalId,
  approvalId: approval.approvalId,
  sessionId: approval.sessionId,
  ...(approval.agentId !== undefined ? { agentId: approval.agentId } : {}),
  ...(approval.turnId !== undefined ? { turnId: approval.turnId } : {}),
  toolCallId: approval.toolCallId,
  toolName: approval.toolName,
  action: approval.action,
  display: approval.display ?? null,
  ...(approval.approvalDetail !== undefined ? { approvalDetail: approval.approvalDetail } : {}),
});

export const toPluginQuestionInteraction = (question: AppQuestionRequest): Record<string, unknown> => ({
  kind: 'question',
  interactionId: question.questionId,
  questionId: question.questionId,
  sessionId: question.sessionId,
  ...(question.agentId !== undefined ? { agentId: question.agentId } : {}),
  ...(question.turnId !== undefined ? { turnId: question.turnId } : {}),
  ...(question.toolCallId !== undefined ? { toolCallId: question.toolCallId } : {}),
  questions: question.questions,
});

function normalizePluginQuestionAnswer(raw: unknown): QuestionAnswer | null {
  if (typeof raw === 'string') return raw.length > 0 ? { kind: 'single', optionId: raw } : null;
  if (Array.isArray(raw)) {
    const optionIds = raw.filter((v): v is string => typeof v === 'string' && v.length > 0);
    return optionIds.length > 0 ? { kind: 'multi', optionIds } : null;
  }
  if (typeof raw !== 'object' || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  switch (obj['kind']) {
    case 'single':
      return typeof obj['optionId'] === 'string' ? { kind: 'single', optionId: obj['optionId'] } : null;
    case 'multi':
      return { kind: 'multi', optionIds: strings(obj['optionIds']) };
    case 'other':
      return typeof obj['text'] === 'string' ? { kind: 'other', text: obj['text'] } : null;
    case 'multiWithOther':
      return typeof obj['otherText'] === 'string'
        ? { kind: 'multiWithOther', optionIds: strings(obj['optionIds']), otherText: obj['otherText'] }
        : null;
    case 'skipped':
      return { kind: 'skipped' };
    default:
      return typeof obj['text'] === 'string' ? { kind: 'other', text: obj['text'] } : null;
  }
}

export function normalizePluginQuestionAnswers(raw: unknown): Record<string, QuestionAnswer> {
  const answers: Record<string, QuestionAnswer> = {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return answers;
  for (const [questionId, value] of Object.entries(raw as Record<string, unknown>)) {
    const answer = normalizePluginQuestionAnswer(value);
    if (answer !== null) answers[questionId] = answer;
  }
  return answers;
}

export function unwrapReactiveForClone(value: unknown): unknown {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  const raw = toRaw(value);
  if (Array.isArray(raw)) return raw.map((item) => unwrapReactiveForClone(item));
  const proto: unknown = Object.getPrototypeOf(raw);
  if (proto !== null && proto !== Object.prototype) return raw;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(raw as Record<string, unknown>)) {
    out[key] = unwrapReactiveForClone(item);
  }
  return out;
}

function toDiagnosticLogKind(
  kind: UiPluginDiagnosticEntry['kind'] | 'crash' | 'timeout',
): AppPluginDiagnosticLogKind {
  if (kind === 'crash') return 'crash';
  if (kind === 'timeout') return 'timeout';
  if (kind === 'network-denied') return 'network-blocked';
  if (kind === 'permission-denied' || kind === 'handshake-denied') return 'permission-denied';
  return 'runtime-error';
}

export function recordPluginDiagnostic(
  pluginId: string,
  kind: UiPluginDiagnosticEntry['kind'],
  message: string,
  method?: string,
  logKindOverride?: AppPluginDiagnosticLogKind,
): void {
  const timestamp = new Date().toISOString();
  const entry: UiPluginDiagnosticEntry = {
    id: `diag_${++hostState.diagnosticSeq}`,
    timestamp,
    kind,
    message,
    ...(method !== undefined ? { method } : {}),
  };
  hostState.pluginDiagnostics[pluginId] = [
    entry,
    ...(hostState.pluginDiagnostics[pluginId] ?? []),
  ].slice(0, MAX_PLUGIN_DIAGNOSTICS);
  try {
    const api = getClientApi();
    if (typeof api.reportPluginDiagnostic === 'function') {
      void api
        .reportPluginDiagnostic(pluginId, {
          kind: logKindOverride ?? toDiagnosticLogKind(kind),
          message: method ? `${method}: ${message}` : message,
          timestamp,
        })
        .catch(() => {});
    }
  } catch {}
}

export function clearPluginDiagnostics(pluginId: string): void {
  delete hostState.pluginDiagnostics[pluginId];
}

export function reportPluginSandboxCrash(pluginId: string, message: string): void {
  hostState.pluginCrashErrors[pluginId] = message;
  recordPluginDiagnostic(pluginId, 'runtime-error', message, undefined, 'crash');
}

export function dismissPluginCrashError(pluginId: string): void {
  delete hostState.pluginCrashErrors[pluginId];
}

export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return typeof btoa === 'function' ? btoa(binary) : Buffer.from(bytes).toString('base64');
}

export function base64ToUint8(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '');
  if (!clean) return new Uint8Array(0);
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    const buf = Buffer.from(clean, 'base64');
    const out = new Uint8Array(buf.byteLength);
    out.set(buf);
    return out;
  }
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

export function sanitizeSaveFileName(rawName: string): string {
  const cleaned = (rawName.trim().replaceAll('\\', '/').split('/').pop() ?? '')
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '')
    .trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') throw new Error('ui.saveFile requires a valid fileName');
  return cleaned;
}

const SAFE_COMPOSER_IMAGE_MIME_RE = /^image\/(?:png|jpeg|jpg|webp|gif|avif|bmp|svg\+xml)$/i;
const COMPOSER_DATA_URL_RE = /^data:([^;,]+)?(?:;charset=[^;,]+)?;base64,([\s\S]*)$/i;
const IMAGE_MIME_EXT: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/webp': 'webp',
  'image/gif': 'gif', 'image/avif': 'avif', 'image/bmp': 'bmp', 'image/svg+xml': 'svg',
};

export function parsePluginComposerImageFiles(pluginId: string, params: Record<string, unknown>): File[] {
  const rawList: unknown[] = [
    ...(params['image'] !== undefined && params['image'] !== null ? [params['image']] : []),
    ...(Array.isArray(params['attachments']) ? (params['attachments'] as readonly unknown[]) : []),
  ];
  const files: File[] = [];
  let totalBytes = 0;
  for (let idx = 0; idx < rawList.length; idx += 1) {
    const rawItem = rawList[idx];
    if (!rawItem || typeof rawItem !== 'object') throw new Error('Invalid composer image attachment');
    const obj = rawItem as Record<string, unknown>;
    const rawMime = optTrimmed(obj, 'mimeType') ?? optTrimmed(obj, 'type') ?? '';
    let mimeType = (rawMime || 'image/png').toLowerCase();
    let bytes: Uint8Array;
    if (typeof obj['dataBase64'] === 'string') bytes = base64ToUint8(obj['dataBase64']);
    else if (typeof obj['data'] === 'string') {
      const m = COMPOSER_DATA_URL_RE.exec(obj['data'].trim());
      if (m && !rawMime && m[1]?.trim()) mimeType = m[1].trim().toLowerCase();
      bytes = base64ToUint8(m ? (m[2] ?? '') : obj['data'].trim());
    } else if (obj['data'] instanceof Uint8Array || obj['data'] instanceof ArrayBuffer) {
      bytes = new Uint8Array(obj['data']);
    } else {
      throw new Error('Invalid composer image attachment payload');
    }
    if (mimeType === 'image/jpg') mimeType = 'image/jpeg';
    if (!SAFE_COMPOSER_IMAGE_MIME_RE.test(mimeType)) throw new Error(`Unsupported composer image mimeType "${mimeType}"`);
    if (bytes.byteLength <= 0) throw new Error('Composer image attachment cannot be empty');
    totalBytes += bytes.byteLength;
    if (bytes.byteLength > PLUGIN_COMPOSER_IMAGE_MAX_BYTES || totalBytes > PLUGIN_COMPOSER_IMAGE_MAX_BYTES) {
      throw new Error(
        bytes.byteLength > PLUGIN_COMPOSER_IMAGE_MAX_BYTES
          ? 'Composer image attachment exceeds 10 MB limit'
          : 'Composer image attachments exceed 10 MB total limit',
      );
    }
    const ext = IMAGE_MIME_EXT[mimeType] ?? 'png';
    const safeBase = sanitizeSaveFileName(optTrimmed(obj, 'name') ?? `${pluginId}-image-${idx + 1}.${ext}`);
    const exactBuffer = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(exactBuffer).set(bytes);
    const file = new File([exactBuffer], safeBase.includes('.') ? safeBase : `${safeBase}.${ext}`, { type: mimeType });
    if (typeof file.arrayBuffer !== 'function') {
      Object.defineProperty(file, 'arrayBuffer', { configurable: true, value: async () => exactBuffer.slice(0) });
    }
    files.push(file);
  }
  return files;
}

export function normalizeAcceptOption(rawAccept: unknown): string | undefined {
  if (typeof rawAccept === 'string') return rawAccept.trim() || undefined;
  if (Array.isArray(rawAccept)) {
    return rawAccept.filter((i): i is string => typeof i === 'string').map((i) => i.trim()).filter(Boolean).join(',') || undefined;
  }
  return undefined;
}

export async function pickSingleBrowserFile(accept?: string): Promise<UiPluginPickedFilePayload | null> {
  if (typeof document === 'undefined') return null;
  return new Promise((resolve, reject) => {
    const input = Object.assign(document.createElement('input'), { type: 'file', multiple: false });
    if (accept) input.accept = accept;
    Object.assign(input.style, { position: 'fixed', left: '-9999px', top: '-9999px', opacity: '0', pointerEvents: 'none' });

    let settled = false;
    const finish = (val: UiPluginPickedFilePayload | null, err?: Error): void => {
      if (settled) return;
      settled = true;
      input.removeEventListener('change', onChange);
      input.removeEventListener('cancel', onCancel);
      input.remove();
      if (err) reject(err);
      else resolve(val);
    };
    const onCancel = (): void => finish(null);
    const onChange = (): void => {
      const file = input.files?.[0];
      if (!file) return finish(null);
      if (file.size > PLUGIN_PICK_FILE_MAX_BYTES) {
        return finish(null, new Error(`Selected file exceeds ${Math.round(PLUGIN_PICK_FILE_MAX_BYTES / (1024 * 1024))} MB limit`));
      }
      void file
        .arrayBuffer()
        .then((buf) => {
          const bytes = new Uint8Array(buf);
          const text = bytes.byteLength <= PLUGIN_PICK_FILE_TEXT_MAX_BYTES ? new TextDecoder('utf-8', { fatal: false }).decode(bytes) : undefined;
          finish({
            name: file.name,
            size: file.size,
            type: file.type || 'application/octet-stream',
            ...(text !== undefined ? { text } : {}),
            bytesBase64: uint8ToBase64(bytes),
          });
        })
        .catch((error: unknown) => finish(null, error instanceof Error ? error : new Error(String(error))));
    };

    input.addEventListener('change', onChange);
    input.addEventListener('cancel', onCancel);
    document.body.append(input);
    input.click();
  });
}

export async function performPluginSaveFile(
  instance: PluginSandboxInstance,
  input: { fileName: string; bytes: Uint8Array; mimeType: string },
): Promise<UiPluginSavedFilePayload> {
  if (hostState.inFlightSaveFilePlugins.has(instance.pluginId)) {
    throw new Error('A file save dialog is already open for this plugin');
  }
  if (input.bytes.byteLength > PLUGIN_SAVE_FILE_MAX_BYTES) {
    throw new Error(`File exceeds ${Math.round(PLUGIN_SAVE_FILE_MAX_BYTES / (1024 * 1024))} MB limit`);
  }
  const safeFileName = sanitizeSaveFileName(input.fileName);
  hostState.inFlightSaveFilePlugins.add(instance.pluginId);
  try {
    if (hostState.delegates.saveFile) {
      const r = await hostState.delegates.saveFile({ fileName: safeFileName, bytes: input.bytes, mimeType: input.mimeType });
      return r.saved ? { saved: true, fileName: r.fileName || safeFileName } : { saved: false };
    }
    if (typeof window !== 'undefined') {
      const desktop = (
        window as {
          kimiDesktop?: {
            saveFile?: (req: { defaultName: string; bytes: Uint8Array; mimeType?: string }) => Promise<{ saved: boolean; fileName?: string }>;
          };
        }
      ).kimiDesktop;
      if (typeof desktop?.saveFile === 'function') {
        const r = await desktop.saveFile({ defaultName: safeFileName, bytes: input.bytes, mimeType: input.mimeType });
        return r.saved ? { saved: true, fileName: r.fileName || safeFileName } : { saved: false };
      }
      const maybePicker = (
        window as unknown as {
          showSaveFilePicker?: (opts?: Record<string, unknown>) => Promise<{
            name?: string;
            createWritable: () => Promise<{ write: (d: Uint8Array) => Promise<void>; close: () => Promise<void> }>;
          }>;
        }
      ).showSaveFilePicker;
      if (typeof maybePicker === 'function') {
        try {
          const handle = await maybePicker({ suggestedName: safeFileName });
          const writable = await handle.createWritable();
          await writable.write(new Uint8Array(input.bytes));
          await writable.close();
          return { saved: true, fileName: typeof handle.name === 'string' && handle.name ? handle.name : safeFileName };
        } catch (err) {
          if (isAbortLikeError(err)) return { saved: false };
          const errName = err instanceof Error ? err.name : '';
          if (errName !== 'SecurityError' && errName !== 'NotAllowedError') throw err;
        }
      }
    }
    if (typeof document !== 'undefined' && typeof URL?.createObjectURL === 'function') {
      const exactBuffer = new ArrayBuffer(input.bytes.byteLength);
      new Uint8Array(exactBuffer).set(input.bytes);
      const blobUrl = URL.createObjectURL(new Blob([exactBuffer], { type: input.mimeType || 'application/octet-stream' }));
      const anchor = Object.assign(document.createElement('a'), { href: blobUrl, download: safeFileName, rel: 'noopener' });
      anchor.style.display = 'none';
      document.body.append(anchor);
      try {
        anchor.click();
      } finally {
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      }
      return { saved: true, fileName: safeFileName };
    }
    return { saved: false };
  } finally {
    hostState.inFlightSaveFilePlugins.delete(instance.pluginId);
  }
}
