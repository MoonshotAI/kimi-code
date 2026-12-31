import {
  computed,
  nextTick,
  reactive,
  ref,
  shallowReactive,
  toRaw,
  watch,
  type ComputedRef,
  type Ref,
} from 'vue';
import { serializeMention, serializeQuote } from '../../editor/model';
import { liveComposerEditorFor } from '../../editor/runtime';
import { resolveBuiltinIconName, type IconName } from '../../ui/icons/icons';
import { resolvePluginIcon, type ToastTone } from '../../ui';
import type {
  AppApprovalRequest,
  AppPluginCapabilities,
  AppPluginContributedMode,
  AppPluginDiagnosticLogKind,
  AppPluginPermissionScope,
  AppPluginSandboxPermission,
  AppPluginSummary,
  AppPluginTrustLevel,
  AppPluginUiGovernance,
  AppPluginUiManifest,
  AppPluginUiPermissions,
  AppQuestionRequest,
  AppRegisterPluginProviderInput,
  AppSessionInteractions,
  ApprovalDecision,
  GitStatusEntry,
  KimiEventConnection,
  KimiWebApi,
  PluginWsHookEventType,
  PluginWsHookInvokeFrame,
  PluginWsToolCallFrame,
  QuestionAnswer,
} from '../../core/api';
import type {
  ConversationFrame,
  ConversationItem,
  ConversationTurn,
  ConversationTurnHeader,
} from '../../core/conversation';
import {
  composerSessionScope,
  doesPluginHavePendingApproval,
  doesPluginNeedInitialApproval,
  encodePluginItemUrl,
  hasDeclaredPluginUiPermissions,
  isPluginLocalProcessUntrusted,
  isPluginVersionAhead,
  isSafePluginDataImageUri,
  isSafePluginSvgDataImageUri,
  isOriginAllowedByPluginNetwork,
  isUrlAllowedByPluginNetwork,
  normalizePluginOriginPattern,
  parsePluginDeepLink,
  parseWebPluginCallbackLocation,
  resolveWebPluginCallbackReplaceUrl,
  safeGetString,
  safeSetJson,
  STORAGE_KEYS,
  type ParsedPluginDeepLink,
  type SessionUrlMode,
  type SlashCommand,
} from '../../core/lib';
import {
  activePluginPageKey,
  isCurrentlyOnPluginPageRoute,
  notifyPluginPageUrlWrite,
  registerPluginPageHostCallbacks,
  restoreSessionFromPluginPageRoute,
  type PluginPageAvailability,
} from './pluginPageRouteBridge';
import { getClientApi } from '../client/api';
import { newPromptId } from '../client/promptId';
import { toast as showHostToast } from '../client/toast';
import type { PluginSelectionActionPayload } from '../lib/selectionMarkdown';
import { requestPluginDetailsFocus } from '../composables/plugins/pluginDetailsFocus';
import {
  beginForegroundPluginInstallFlow,
  isForegroundPluginInstallFlowActive,
  onPluginGovernanceUpdated,
  onPluginsShelfMutated,
  usePlugins,
} from '../composables/plugins/usePlugins';
import { useMainConversation } from '../composables/useMainConversation';
import { useSessionModes } from '../composables/useSessionModes';
import { useWorkspaceViews } from '../composables/useWorkspaceViews';
import { agentStatesStore } from '../stores/agentStates';
import { approvalsStore } from '../stores/approvals';
import { configStore } from '../stores/config';
import { connectionStore, getEventConn } from '../stores/connection';
import { filesStore } from '../stores/files';
import { goalStore } from '../stores/goal';
import { foldDaemonPluginModes, modeStore } from '../stores/mode';
import { modelsStore } from '../stores/models';
import { permissionsStore } from '../stores/permissions';
import { promptStore } from '../stores/prompt';
import { sessionInfoStore } from '../stores/sessionInfo';
import { sessionShellStore } from '../stores/sessionShell';
import { sessionsStore } from '../stores/sessions';
import { workspacesStore } from '../stores/workspaces';
import { onPluginConversationFrame } from './pluginConversationTap';
import {
  PLUGIN_RESOLVE_CONTEXT_TIMEOUT_MS,
  registerPluginMentionContextResolver,
} from './pluginReferences';

export const PLUGIN_HOOK_INVOKE_TIMEOUT_MS = 4000;
export const MAX_KEEP_ALIVE_PLUGIN_PANELS = 3;
export const MAX_PLUGIN_DIAGNOSTICS = 10;
export const SESSION_CARD_MAX_HEIGHT = 260;
export const SESSION_CARD_MAX_HEADER_ACTIONS = 2;
const PLUGIN_PICK_FILE_MAX_BYTES = 20 * 1024 * 1024;
const PLUGIN_PICK_FILE_TEXT_MAX_BYTES = 2 * 1024 * 1024;
const PLUGIN_SAVE_FILE_MAX_BYTES = 25 * 1024 * 1024;
const PLUGIN_COMPOSER_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const MAX_PLUGIN_BROWSER_TABS = 3;
export const PLUGIN_OPEN_BROWSER_RATE_WINDOW_MS = 10_000;
export const MAX_PLUGIN_OPEN_BROWSER_CALLS_PER_WINDOW = 5;
export const PLUGIN_BROWSER_AUDIO_PROMPT_COOLDOWN_MS = 30_000;

export type PluginBrowserAudioConsentState = 'granted' | 'denied' | 'revoked';

export const RESERVED_BUILTIN_SLASH_COMMANDS: ReadonlySet<string> = new Set([
  'agents',
  'btw',
  'clear',
  'compact',
  'config',
  'diff',
  'doctor',
  'export',
  'fork',
  'goal',
  'help',
  'init',
  'login',
  'logout',
  'mcp',
  'model',
  'new',
  'plan',
  'plugin',
  'plugin-dev',
  'plugins',
  'reload',
  'review',
  'skills',
  'status',
  'swarm',
  'terminal',
  'theme',
  'tower',
  'undo',
  'vim',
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

export interface PluginSessionCardActionItem {
  id: string;
  label: string;
  targetId: string;
}

export interface PluginSessionCardToggleItem {
  id: string;
  label: string;
  checked: boolean;
  targetId: string;
}

export type PluginSessionCardTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export interface PluginSessionCardData {
  badge?: string;
  tone?: PluginSessionCardTone;
  defaultExpanded?: boolean;
  progress?: { ratio: number; tone?: 'normal' | 'warning' | 'danger' };
  rows?: Array<{
    label: string;
    value: string;
    tone?: 'neutral' | 'warning' | 'danger' | 'success';
  }>;
  summary?: string;
  toggles?: PluginSessionCardToggleItem[];
  actions?: PluginSessionCardActionItem[];
}

export type UiPluginHostViewKind = 'page' | 'panel' | 'marketplacePage';

export type PluginLocalizedTitleMap = Readonly<Record<string, string>>;
export type PluginTitleSpec = string | PluginLocalizedTitleMap;

export interface UiPluginPageEntry {
  key: string;
  pluginId: string;
  id: string;
  title: string;
  rawIcon?: string;
  icon?: string;
  iconName: IconName;
  iconUrl?: string;
  url?: string;
  resolvedUrl?: string;
  isLocalAsset: boolean;
  iframeSandbox: string;
  iframeAllow: string;
  html?: string;
  hasMount: boolean;
  usesHostFrame: boolean;
  needsPermissionApproval: boolean;
  bootNonce: number;
  frameSrc?: string;
  frameBootKey?: string;
}

export interface UiPluginMarketplacePageEntry {
  key: string;
  pluginId: string;
  marketplaceId: string;
  targetViewId: string;
  title: string;
  url?: string;
  resolvedUrl?: string;
  isLocalAsset: boolean;
  iframeSandbox: string;
  iframeAllow: string;
  html?: string;
  hasMount: boolean;
  usesHostFrame: boolean;
  needsPermissionApproval: boolean;
  bootNonce: number;
}

export interface UiPluginPanelEntry {
  key: string;
  pluginId: string;
  id: string;
  title: string;
  rawIcon?: string;
  icon?: string;
  iconName: IconName;
  iconUrl?: string;
  expandable: boolean;
  keepAlive: boolean;
  url?: string;
  resolvedUrl?: string;
  isLocalAsset: boolean;
  iframeSandbox: string;
  iframeAllow: string;
  html?: string;
  hasMount: boolean;
  usesHostFrame: boolean;
  needsPermissionApproval: boolean;
  bootNonce: number;
}

export interface UiPluginSessionCardEntry {
  key: string;
  pluginId: string;
  id: string;
  title: string;
  order: number;
  collapsed?: boolean;
  summaryText?: string;
  summaryTone?: PluginSessionCardTone;
  headerActions?: PluginSessionCardHeaderActionItem[];
  url?: string;
  resolvedUrl?: string;
  isLocalAsset?: boolean;
  iframeSandbox?: string;
  iframeAllow?: string;
  usesHostFrame?: boolean;
  needsPermissionApproval?: boolean;
  bootNonce?: number;
  hasMount?: boolean;
  html?: string;
  frameSrc?: string;
  frameBootKey?: string;
  frameHeight?: number;
  contentHeight?: number;
  data: PluginSessionCardData | null;
}

export type { PluginSelectionActionPayload };

export interface UiPluginSelectionActionEntry { key: string; pluginId: string; id: string; title: string; icon?: string; iconName: IconName; iconUrl?: string }

export interface UiPluginModeEntry {
  key: string;
  pluginId: string;
  pluginDisplayName: string;
  id: string;
  title: string;
  description?: string;
  icon: IconName;
  iconDataUri?: string;
  pluginIcon: IconName;
  pluginIconDataUri?: string;
  slashCommand?: string;
  tools?: readonly string[];
}

export interface UiPluginCommandEntry {
  key: string;
  pluginId: string;
  pluginDisplayName: string;
  name: string;
  slashName: string;
  description: string;
  modeKey?: string;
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

export interface UiPluginRuntimePermissionSummaryItem {
  key: string;
  label: string;
  icon?: IconName;
  code?: string;
}

export interface UiPluginRuntimePermissionRequest {
  id: string;
  pluginId: string;
  pluginDisplayName: string;
  permissions: AppPluginUiPermissions;
  ui?: AppPluginUiManifest;
  trustLevel?: AppPluginTrustLevel;
  requireLocalProcessConfirm?: boolean;
  overwriteLocalChanges?: boolean;
  iconUrl?: string;
  kind?: 'plugin-install' | 'plugin-upgrade' | 'plugin-activate';
  requesterPluginId?: string;
  requesterDisplayName?: string;
  targetVersion?: string;
  previousVersion?: string;
  extraSummaryItems?: UiPluginRuntimePermissionSummaryItem[];
  resolve: (granted: boolean, options?: { trustLocalProcess?: boolean }) => void;
}

interface PluginInstallConfirmationTarget {
  targetPluginId: string;
  targetDisplayName: string;
  targetVersion?: string;
  previousVersion?: string;
  iconUrl?: string;
  kind: 'plugin-install' | 'plugin-upgrade';
  permissions: AppPluginUiPermissions;
  ui?: AppPluginUiManifest;
  trustLevel?: AppPluginTrustLevel;
  requireLocalProcessConfirm: boolean;
  overwriteLocalChanges?: boolean;
  extraSummaryItems?: UiPluginRuntimePermissionSummaryItem[];
}

export interface PluginOpenBrowserOptions {
  tabKey?: string;
  title?: string;
  activate?: boolean;
  muted?: boolean;
  requestAudio?: boolean;
}

export interface UiPluginOpenBrowserInput {
  url: string;
  pluginId: string;
  tabKey?: string;
  pluginTabKey?: string;
  title?: string;
  activate: boolean;
  muted?: boolean;
  clearUserMuteOverride?: boolean;
}

export interface UiPluginBrowserTabInspection {
  count: number;
  hasTabKey: (pluginTabKey: string) => boolean;
  isTabUserMuted: (pluginTabKey: string) => boolean;
}

export interface UiPluginBrowserAudioConfirmInput {
  pluginId: string;
  pluginDisplayName: string;
  origin: string;
  url: string;
  remuteOverride: boolean;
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
  confirmPluginBrowserAudio?: (input: UiPluginBrowserAudioConfirmInput) => Promise<boolean>;
  mutePluginBrowserTabs?: (pluginId: string) => void | Promise<void>;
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

interface RegisteredToolInternal {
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

interface RegisteredHookInternal {
  pluginId: string;
  hookId: string;
  event: PluginWsHookEventType;
  matcher?: string;
  port: PluginMessagePortLike;
}

interface RegisteredCommandInternal extends UiPluginCommandEntry {
  port: PluginMessagePortLike | null;
}

interface RegisteredMentionSourceInternal extends UiPluginMentionSourceEntry {
  port: PluginMessagePortLike | null;
}

interface PendingCallback {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

interface PortBinding {
  instance: PluginSandboxInstance;
  port: PluginMessagePortLike;
  detach: () => void;
  pendingCallbacks: Map<string, PendingCallback>;
  inFlightRpcs: Map<string, AbortController>;
  sessionSubscribed: boolean;
  watchedSessionIds: Set<string>;
}

interface SessionCardFrameState {
  cardId: string;
  bootNonce: number;
  bootKey: string;
  handshakeNonce: string;
  handshakeConsumed: boolean;
  src: string;
  iframeWindow: Window | null;
  portBinding: PortBinding | null;
}

interface PageFrameState { pageId: string; bootNonce: number; bootKey: string; handshakeNonce: string; handshakeConsumed: boolean; src: string; iframeWindow: Window | null; portBinding: PortBinding | null }

interface ActivationWaiter {
  resolve: (activated: boolean) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PluginSandboxInstance {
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
  mountedViewKey: string | null;
  mountedCallbackTargetId: string | null;
  mountingViewKey: string | null;
  mountingToken: number;
  keptAlivePanelIds: Set<string>;
  abortedKeepAliveMounts: Set<string>;
  pendingPanelParams: Map<string, { params: unknown }>;
  sessionSubscribed: boolean;
  watchedSessionIds: Set<string>;
  pluginsSubscribed: boolean;
  pages: Map<string, UiPluginPageEntry>;
  pageFrames: Map<string, PageFrameState>;
  pageTitleSpecs: Map<string, PluginTitleSpec | undefined>;
  marketplacePages: Map<string, UiPluginMarketplacePageEntry>;
  marketplaceTitleSpecs: Map<string, PluginTitleSpec | undefined>;
  panels: Map<string, UiPluginPanelEntry>;
  panelTitleSpecs: Map<string, PluginTitleSpec | undefined>;
  sessionCards: Map<string, UiPluginSessionCardEntry>;
  sessionCardFrames: Map<string, SessionCardFrameState>;
  sessionCardActionPorts: Map<string, PortBinding>;
  sessionCardTitleSpecs: Map<string, PluginTitleSpec | undefined>;
  tools: Map<string, RegisteredToolInternal>;
  hooks: Map<string, RegisteredHookInternal>;
  commands: Map<string, RegisteredCommandInternal>;
  mentionSources: Map<string, RegisteredMentionSourceInternal>;
  providers: Set<string>;
}

function hasSandboxPermission(
  perms: AppPluginUiPermissions | undefined,
  required: AppPluginSandboxPermission,
): boolean {
  return perms?.sandbox?.includes(required) === true;
}

function hasScopePermission(
  perms: AppPluginUiPermissions | undefined,
  required: AppPluginPermissionScope,
): boolean {
  return perms?.scopes?.includes(required) === true;
}

export function buildPluginIframeSandbox(
  perms: AppPluginUiPermissions | undefined,
  mode: 'host' | 'remoteUrl' = 'host',
): string {
  const tokens =
    mode === 'remoteUrl'
      ? ['allow-scripts', 'allow-same-origin', 'allow-forms']
      : ['allow-scripts'];
  if (hasSandboxPermission(perms, 'downloads')) {
    tokens.push('allow-downloads');
  }
  return tokens.join(' ');
}

export function buildPluginIframeAllow(perms: AppPluginUiPermissions | undefined): string {
  const directives: string[] = [];
  if (hasSandboxPermission(perms, 'clipboardRead')) directives.push('clipboard-read');
  if (hasSandboxPermission(perms, 'clipboardWrite')) directives.push('clipboard-write');
  if (hasSandboxPermission(perms, 'media')) directives.push('microphone; camera');
  return directives.join('; ');
}

function generateHandshakeNonce(): string {
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}_${Math.random().toString(36).slice(2)}`;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return typeof btoa === 'function' ? btoa(binary) : Buffer.from(bytes).toString('base64');
}

function base64ToUint8(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '');
  if (!clean) return new Uint8Array(0);
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    const buf = Buffer.from(clean, 'base64'), out = new Uint8Array(buf.byteLength);
    out.set(buf);
    return out;
  }
  const binary = atob(clean), out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

const isAbortLikeError = (e: unknown): boolean => (e instanceof Error || (typeof DOMException !== 'undefined' && e instanceof DOMException)) && e.name === 'AbortError';
const createHostAbortError = (): Error => typeof DOMException === 'function' ? new DOMException('The operation was aborted.', 'AbortError') : Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
const sanitizeSaveFileName = (rawName: string): string => {
  const cleaned = (rawName.trim().replaceAll('\\', '/').split('/').pop() ?? '').replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') throw new Error('ui.saveFile requires a valid fileName');
  return cleaned;
};
const SAFE_COMPOSER_IMAGE_MIME_RE = /^image\/(?:png|jpeg|jpg|webp|gif|avif|bmp|svg\+xml)$/i;
const COMPOSER_DATA_URL_RE = /^data:([^;,]+)?(?:;charset=[^;,]+)?;base64,([\s\S]*)$/i;
const IMAGE_MIME_EXT: Readonly<Record<string, string>> = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif', 'image/bmp': 'bmp', 'image/svg+xml': 'svg' };

function parsePluginComposerImageFiles(pluginId: string, params: Record<string, unknown>): File[] {
  const rawList: unknown[] = [...(params['image'] !== undefined && params['image'] !== null ? [params['image']] : []), ...(Array.isArray(params['attachments']) ? (params['attachments'] as readonly unknown[]) : [])];
  const files: File[] = [];
  let totalBytes = 0;
  for (let idx = 0; idx < rawList.length; idx += 1) {
    const rawItem = rawList[idx];
    if (!rawItem || typeof rawItem !== 'object') throw new Error('Invalid composer image attachment');
    const obj = rawItem as Record<string, unknown>;
    const rawMime = typeof obj['mimeType'] === 'string' && obj['mimeType'].trim() ? obj['mimeType'] : typeof obj['type'] === 'string' && obj['type'].trim() ? obj['type'] : '';
    let mimeType = (rawMime.trim() || 'image/png').toLowerCase(), bytes: Uint8Array;
    if (typeof obj['dataBase64'] === 'string') bytes = base64ToUint8(obj['dataBase64']);
    else if (typeof obj['data'] === 'string') {
      const m = COMPOSER_DATA_URL_RE.exec(obj['data'].trim());
      if (m && !rawMime && m[1]?.trim()) mimeType = m[1].trim().toLowerCase();
      bytes = base64ToUint8(m ? (m[2] ?? '') : obj['data'].trim());
    } else if (obj['data'] instanceof Uint8Array || obj['data'] instanceof ArrayBuffer) bytes = new Uint8Array(obj['data']);
    else throw new Error('Invalid composer image attachment payload');
    if (mimeType === 'image/jpg') mimeType = 'image/jpeg';
    if (!SAFE_COMPOSER_IMAGE_MIME_RE.test(mimeType)) throw new Error(`Unsupported composer image mimeType "${mimeType}"`);
    if (bytes.byteLength <= 0) throw new Error('Composer image attachment cannot be empty');
    totalBytes += bytes.byteLength;
    if (bytes.byteLength > PLUGIN_COMPOSER_IMAGE_MAX_BYTES || totalBytes > PLUGIN_COMPOSER_IMAGE_MAX_BYTES) {
      throw new Error(bytes.byteLength > PLUGIN_COMPOSER_IMAGE_MAX_BYTES ? 'Composer image attachment exceeds 10 MB limit' : 'Composer image attachments exceed 10 MB total limit');
    }
    const ext = IMAGE_MIME_EXT[mimeType] ?? 'png', safeBase = sanitizeSaveFileName(typeof obj['name'] === 'string' && obj['name'].trim() ? obj['name'] : `${pluginId}-image-${idx + 1}.${ext}`);
    const exactBuffer = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(exactBuffer).set(bytes);
    const file = new File([exactBuffer], safeBase.includes('.') ? safeBase : `${safeBase}.${ext}`, { type: mimeType });
    if (typeof file.arrayBuffer !== 'function') Object.defineProperty(file, 'arrayBuffer', { configurable: true, value: async () => exactBuffer.slice(0) });
    files.push(file);
  }
  return files;
}

function normalizeAcceptOption(rawAccept: unknown): string | undefined {
  if (typeof rawAccept === 'string') {
    const trimmed = rawAccept.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (Array.isArray(rawAccept)) {
    const joined = rawAccept
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter(Boolean)
      .join(',');
    return joined.length > 0 ? joined : undefined;
  }
  return undefined;
}

async function pickSingleBrowserFile(accept?: string): Promise<UiPluginPickedFilePayload | null> {
  if (typeof document === 'undefined') return null;
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = false;
    if (accept) {
      input.accept = accept;
    }
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    input.style.top = '-9999px';
    input.style.opacity = '0';
    input.style.pointerEvents = 'none';

    let settled = false;
    const cleanup = (): void => {
      input.removeEventListener('change', onChange);
      input.removeEventListener('cancel', onCancel);
      input.remove();
    };

    const finish = (val: UiPluginPickedFilePayload | null, err?: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) reject(err);
      else resolve(val);
    };

    const onCancel = (): void => {
      finish(null);
    };

    const onChange = (): void => {
      const file = input.files?.[0];
      if (!file) {
        finish(null);
        return;
      }
      if (file.size > PLUGIN_PICK_FILE_MAX_BYTES) {
        finish(
          null,
          new Error(`Selected file exceeds ${Math.round(PLUGIN_PICK_FILE_MAX_BYTES / (1024 * 1024))} MB limit`),
        );
        return;
      }
      void file
        .arrayBuffer()
        .then((buf) => {
          const bytes = new Uint8Array(buf);
          const bytesBase64 = uint8ToBase64(bytes);
          const text =
            bytes.byteLength <= PLUGIN_PICK_FILE_TEXT_MAX_BYTES
              ? new TextDecoder('utf-8', { fatal: false }).decode(bytes)
              : undefined;
          finish({
            name: file.name,
            size: file.size,
            type: file.type || 'application/octet-stream',
            ...(text !== undefined ? { text } : {}),
            bytesBase64,
          });
        })
        .catch((error: unknown) => {
          finish(null, error instanceof Error ? error : new Error(String(error)));
        });
    };

    input.addEventListener('change', onChange);
    input.addEventListener('cancel', onCancel);
    document.body.append(input);
    input.click();
  });
}

let callbackSeq = 0;
function nextCallbackId(): string {
  callbackSeq += 1;
  return `cb_${Date.now().toString(36)}_${callbackSeq.toString(36)}`;
}

let diagnosticSeq = 0;
const instances = shallowReactive<Record<string, PluginSandboxInstance>>({});
const registryVersion = ref(0);
const activeHostTarget = ref<{ pluginId: string; viewKind: UiPluginHostViewKind; viewId: string } | null>(null);
const sessionInfoPanelOpen = ref(false);
const currentTheme = ref<'light' | 'dark'>('light');
const currentLocale = ref<string>('en');
const currentHostKind = ref<'desktop' | 'web'>('desktop');
const currentUriScheme = ref<'kimi-code' | 'kimi-code-canary'>('kimi-code');
const pendingRuntimePermissionRequest = ref<UiPluginRuntimePermissionRequest | null>(null);
const keepAliveHiddenPanelsLru = ref<string[]>([]);
const pluginDiagnostics = reactive<Record<string, UiPluginDiagnosticEntry[]>>({});
const pluginCrashErrors = reactive<Record<string, string | null>>({});
const toolPresentations = reactive<Record<string, UiPluginToolPresentation | null>>({});
const toolPresentationInFlight = new Set<string>();
const pendingDeepLinksByPlugin = new Map<string, ParsedPluginDeepLink[]>();
const mentionItemSourceByKey = new Map<string, string>();
const installedFingerprints = new Map<string, string>();
const seenPendingApprovalFingerprints = new Map<string, string>();
const inFlightAutoApprovalIds = new Set<string>();
const inFlightNetFetches = new Map<string, AbortController>();
const inFlightBackendCalls = new Map<string, AbortController>();
const inFlightSaveFilePlugins = new Set<string>();
const inFlightOpenBrowserPlugins = new Set<string>();
const openBrowserTimestampsByPlugin = new Map<string, number[]>();
const lastBrowserAudioPromptDismissedAt = new Map<string, number>();
const pluginBrowserAudioStates = reactive<Record<string, PluginBrowserAudioConsentState>>({});
let browserAudioStatesHydrated = false;
const globalWatchedSessionRefs = new Map<string, number>();
const globalWatchedSessionVersion = ref(0);
const syncedPluginModesSessions = new Set<string>();

function ensureBrowserAudioStatesHydrated(): void {
  if (browserAudioStatesHydrated) return;
  browserAudioStatesHydrated = true;
  const raw = safeGetString(STORAGE_KEYS.pluginBrowserAudioConsent);
  if (!raw) return;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    for (const [id, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (val === 'granted' || val === 'denied' || val === 'revoked') {
        pluginBrowserAudioStates[id] = val;
      }
    }
  } catch {}
}

function persistBrowserAudioStates(): void {
  const snapshot: Record<string, PluginBrowserAudioConsentState> = {};
  for (const [id, val] of Object.entries(pluginBrowserAudioStates)) {
    if (val === 'granted' || val === 'denied' || val === 'revoked') {
      snapshot[id] = val;
    }
  }
  safeSetJson(STORAGE_KEYS.pluginBrowserAudioConsent, snapshot);
}

export function getPluginBrowserAudioConsent(
  pluginId: string,
): PluginBrowserAudioConsentState | undefined {
  ensureBrowserAudioStatesHydrated();
  return pluginBrowserAudioStates[pluginId];
}

export function isPluginBrowserAudioAllowed(pluginId: string): boolean {
  ensureBrowserAudioStatesHydrated();
  if (pluginBrowserAudioStates[pluginId] !== 'granted') return false;
  return !(instances[pluginId]?.disabledCapabilities.has('browserAudio') ?? false);
}

export function setPluginBrowserAudioConsent(
  pluginId: string,
  state: PluginBrowserAudioConsentState | undefined,
): void {
  ensureBrowserAudioStatesHydrated();
  const prev = pluginBrowserAudioStates[pluginId];
  if (state === undefined) {
    delete pluginBrowserAudioStates[pluginId];
  } else {
    pluginBrowserAudioStates[pluginId] = state;
  }
  persistBrowserAudioStates();
  if (prev === 'granted' && state !== 'granted') {
    void delegates.mutePluginBrowserTabs?.(pluginId);
  }
}

let bootCounter = 0;
let delegates: UiPluginHostDelegates = {};
let hostStarted = false;
let initialShelfSynced = false;
let pendingApprovalBaselineCaptured = false;
let windowListenerAttached = false;
let attachedEventConn: KimiEventConnection | null = null;
let stopShelfListeners: Array<() => void> = [];

function bumpRegistry(): void {
  registryVersion.value += 1;
}

async function openExternalHttpUrl(url: string): Promise<void> {
  if (delegates.openExternal) return delegates.openExternal(url);
  if (typeof window === 'undefined') return;
  const desktop = (window as { kimiDesktop?: { openExternal?: (t: string) => Promise<void> } }).kimiDesktop;
  if (typeof desktop?.openExternal === 'function') await desktop.openExternal(url);
  else window.open(url, '_blank', 'noopener,noreferrer');
}

async function performPluginSaveFile(instance: PluginSandboxInstance, input: { fileName: string; bytes: Uint8Array; mimeType: string }): Promise<UiPluginSavedFilePayload> {
  if (inFlightSaveFilePlugins.has(instance.pluginId)) throw new Error('A file save dialog is already open for this plugin');
  if (input.bytes.byteLength > PLUGIN_SAVE_FILE_MAX_BYTES) throw new Error(`File exceeds ${Math.round(PLUGIN_SAVE_FILE_MAX_BYTES / (1024 * 1024))} MB limit`);
  const safeFileName = sanitizeSaveFileName(input.fileName);
  inFlightSaveFilePlugins.add(instance.pluginId);
  try {
    if (delegates.saveFile) {
      const r = await delegates.saveFile({ fileName: safeFileName, bytes: input.bytes, mimeType: input.mimeType });
      return r.saved ? { saved: true, fileName: r.fileName || safeFileName } : { saved: false };
    }
    if (typeof window !== 'undefined') {
      const desktop = (window as { kimiDesktop?: { saveFile?: (req: { defaultName: string; bytes: Uint8Array; mimeType?: string }) => Promise<{ saved: boolean; fileName?: string }> } }).kimiDesktop;
      if (typeof desktop?.saveFile === 'function') {
        const r = await desktop.saveFile({ defaultName: safeFileName, bytes: input.bytes, mimeType: input.mimeType });
        return r.saved ? { saved: true, fileName: r.fileName || safeFileName } : { saved: false };
      }
      const maybePicker = (window as unknown as { showSaveFilePicker?: (opts?: Record<string, unknown>) => Promise<{ name?: string; createWritable: () => Promise<{ write: (d: Uint8Array) => Promise<void>; close: () => Promise<void> }> }> }).showSaveFilePicker;
      if (typeof maybePicker === 'function') {
        try {
          const handle = await maybePicker({ suggestedName: safeFileName }), writable = await handle.createWritable();
          await writable.write(new Uint8Array(input.bytes));
          await writable.close();
          return { saved: true, fileName: typeof handle.name === 'string' && handle.name ? handle.name : safeFileName };
        } catch (err) {
          if (isAbortLikeError(err)) return { saved: false };
          if ((err instanceof Error ? err.name : '') !== 'SecurityError' && (err instanceof Error ? err.name : '') !== 'NotAllowedError') throw err;
        }
      }
    }
    if (typeof document !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const exactBuffer = new ArrayBuffer(input.bytes.byteLength);
      new Uint8Array(exactBuffer).set(input.bytes);
      const blobUrl = URL.createObjectURL(new Blob([exactBuffer], { type: input.mimeType || 'application/octet-stream' }));
      const anchor = Object.assign(document.createElement('a'), { href: blobUrl, download: safeFileName, rel: 'noopener' });
      anchor.style.display = 'none';
      document.body.append(anchor);
      try { anchor.click(); } finally { anchor.remove(); setTimeout(() => URL.revokeObjectURL(blobUrl), 1000); }
      return { saved: true, fileName: safeFileName };
    }
    return { saved: false };
  } finally { inFlightSaveFilePlugins.delete(instance.pluginId); }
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

function persistDiagnosticToServer(
  pluginId: string,
  kind: AppPluginDiagnosticLogKind,
  message: string,
  timestamp: string,
): void {
  try {
    const api = getClientApi();
    if (typeof api.reportPluginDiagnostic === 'function') {
      void api.reportPluginDiagnostic(pluginId, { kind, message, timestamp }).catch(() => {});
    }
  } catch {}
}

export function recordPluginDiagnostic(
  pluginId: string,
  kind: UiPluginDiagnosticEntry['kind'],
  message: string,
  method?: string,
  logKindOverride?: AppPluginDiagnosticLogKind,
): void {
  diagnosticSeq += 1;
  const timestamp = new Date().toISOString();
  const entry: UiPluginDiagnosticEntry = {
    id: `diag_${diagnosticSeq}`,
    timestamp,
    kind,
    message,
    ...(method !== undefined ? { method } : {}),
  };
  const existing = pluginDiagnostics[pluginId] ?? [];
  pluginDiagnostics[pluginId] = [entry, ...existing].slice(0, MAX_PLUGIN_DIAGNOSTICS);
  persistDiagnosticToServer(
    pluginId,
    logKindOverride ?? toDiagnosticLogKind(kind),
    method ? `${method}: ${message}` : message,
    timestamp,
  );
}

export function clearPluginDiagnostics(pluginId: string): void {
  delete pluginDiagnostics[pluginId];
}

export function reportPluginSandboxCrash(pluginId: string, message: string): void {
  pluginCrashErrors[pluginId] = message;
  recordPluginDiagnostic(pluginId, 'runtime-error', message, undefined, 'crash');
}

export function dismissPluginCrashError(pluginId: string): void {
  delete pluginCrashErrors[pluginId];
}

function isScopeDeclaredInManifest(
  declared: AppPluginUiPermissions | undefined,
  required: AppPluginPermissionScope,
): boolean {
  if (hasScopePermission(declared, required)) return true;
  if (
    (required === 'workspace:read' || required === 'workspace:sessions') &&
    hasScopePermission(declared, 'workspace:all')
  ) {
    return true;
  }
  return false;
}

function assertScopePermission(
  instance: PluginSandboxInstance,
  required: AppPluginPermissionScope,
  method?: string,
): void {
  if (!hasScopePermission(instance.effectivePermissions, required)) {
    const declared = isScopeDeclaredInManifest(instance.declaredPermissions, required);
    const logKind: AppPluginDiagnosticLogKind = declared
      ? 'permission-unapproved'
      : 'permission-undeclared';
    const diagMessage = declared
      ? `Scope "${required}" is declared in kimi.plugin.json but not yet approved by the user in plugin settings`
      : `Scope "${required}" is missing from kimi.plugin.json permissions.scopes`;
    recordPluginDiagnostic(instance.pluginId, 'permission-denied', diagMessage, method, logKind);
    const message = `Plugin "${instance.pluginId}" lacks permission scope "${required}"`;
    const err = new Error(message);
    (err as Error & { code?: string }).code = 'PERMISSION_DENIED';
    throw err;
  }
}

function assertAnyScopePermission(
  instance: PluginSandboxInstance,
  candidates: readonly AppPluginPermissionScope[],
  method?: string,
): void {
  for (const scope of candidates) {
    if (hasScopePermission(instance.effectivePermissions, scope)) return;
  }
  const declaredMatch = candidates.find((scope) =>
    isScopeDeclaredInManifest(instance.declaredPermissions, scope),
  );
  const label = declaredMatch ?? candidates[0] ?? 'workspace:read';
  const declared = declaredMatch !== undefined;
  const logKind: AppPluginDiagnosticLogKind = declared
    ? 'permission-unapproved'
    : 'permission-undeclared';
  const diagMessage = declared
    ? `Scope "${label}" is declared in kimi.plugin.json but not yet approved by the user in plugin settings`
    : `Scope "${label}" is missing from kimi.plugin.json permissions.scopes`;
  recordPluginDiagnostic(instance.pluginId, 'permission-denied', diagMessage, method, logKind);
  const message = `Plugin "${instance.pluginId}" lacks permission scope "${label}"`;
  const err = new Error(message);
  (err as Error & { code?: string }).code = 'PERMISSION_DENIED';
  throw err;
}

function assertSandboxPermission(
  instance: PluginSandboxInstance,
  required: AppPluginSandboxPermission,
  method?: string,
): void {
  if (!hasSandboxPermission(instance.effectivePermissions, required)) {
    const declared = hasSandboxPermission(instance.declaredPermissions, required);
    const logKind: AppPluginDiagnosticLogKind = declared
      ? 'permission-unapproved'
      : 'permission-undeclared';
    const diagMessage = declared
      ? `Sandbox permission "${required}" is declared in kimi.plugin.json but not yet approved by the user in plugin settings`
      : `Sandbox permission "${required}" is missing from kimi.plugin.json permissions.sandbox`;
    recordPluginDiagnostic(instance.pluginId, 'permission-denied', diagMessage, method, logKind);
    const message = `Plugin "${instance.pluginId}" lacks sandbox permission "${required}"`;
    const err = new Error(message);
    (err as Error & { code?: string }).code = 'PERMISSION_DENIED';
    throw err;
  }
}

function currentHostOrigin(): string | null {
  if (typeof window === 'undefined' || !window.location?.origin) return null;
  return window.location.origin.toLowerCase();
}

function isLoopbackHostname(rawHostname: string): boolean {
  const host = rawHostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host === '0.0.0.0' || host === '::1' || host === '::' || host === '0:0:0:0:0:0:0:1') {
    return true;
  }
  if (/^127(?:\.\d{1,3}){3}$/.test(host)) return true;
  if (host.startsWith('::ffff:127.') || host.startsWith('::ffff:7f')) return true;
  return false;
}

function effectiveHttpPort(url: URL): string {
  if (url.port !== '') return url.port;
  return url.protocol === 'https:' ? '443' : '80';
}

function collectProtectedHostUrls(): URL[] {
  const out: URL[] = [];
  if (typeof window !== 'undefined' && window.location?.href) {
    try {
      const winUrl = new URL(window.location.href);
      if (winUrl.protocol === 'http:' || winUrl.protocol === 'https:' || winUrl.port !== '') {
        out.push(winUrl);
      }
    } catch {}
  }
  try {
    const probe = getClientApi().getPluginAssetUrl('probe', 'probe');
    if (typeof probe === 'string' && probe.length > 0) {
      const base =
        typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
          ? window.location.origin
          : undefined;
      const apiUrl = probe.includes('://')
        ? new URL(probe)
        : base !== undefined
          ? new URL(probe, base)
          : null;
      if (apiUrl !== null && (apiUrl.protocol === 'http:' || apiUrl.protocol === 'https:')) {
        out.push(apiUrl);
      }
    }
  } catch {}
  return out;
}

const PROTECTED_HOST_LOOPBACK_PORTS: ReadonlySet<string> = new Set(['10086']);

function targetsProtectedHostOrLoopbackAlias(parsed: URL): boolean {
  const hostOrigin = currentHostOrigin();
  if (hostOrigin !== null && parsed.origin.toLowerCase() === hostOrigin) {
    return true;
  }
  const candidateIsLoopback = isLoopbackHostname(parsed.hostname);
  const candidatePort = effectiveHttpPort(parsed);
  if (candidateIsLoopback && PROTECTED_HOST_LOOPBACK_PORTS.has(candidatePort)) {
    return true;
  }
  for (const protectedUrl of collectProtectedHostUrls()) {
    if (parsed.origin.toLowerCase() === protectedUrl.origin.toLowerCase()) {
      return true;
    }
    if (candidateIsLoopback && candidatePort === effectiveHttpPort(protectedUrl)) {
      return true;
    }
  }
  return false;
}

function throwNetworkDenied(pluginId: string, message: string, method: string): never {
  recordPluginDiagnostic(pluginId, 'network-denied', message, method);
  const err = new Error(message);
  (err as Error & { code?: string }).code = 'NETWORK_ORIGIN_DENIED';
  throw err;
}

function assertPluginRuntimeUrlAllowed(
  instance: PluginSandboxInstance,
  url: string,
  parsed: URL,
  method: string,
  protectedLabel: string,
): void {
  if (targetsProtectedHostOrLoopbackAlias(parsed)) {
    throwNetworkDenied(
      instance.pluginId,
      `URL "${url}" ${protectedLabel} "${instance.pluginId}"`,
      method,
    );
  }
  if (!isUrlAllowedByPluginNetwork(url, instance.effectivePermissions.network)) {
    throwNetworkDenied(
      instance.pluginId,
      `URL "${url}" is not permitted by plugin "${instance.pluginId}" network permissions`,
      method,
    );
  }
}
const FORBIDDEN_RELATIVE_URL_CHARS = /[\u0000-\u001F\u007F\\?#]/;
const FORBIDDEN_ASSET_TOP_DIRS = new Set(['mcp', 'server', 'hooks']);

export function resolvePluginViewUrl(input: {
  pluginId: string;
  effectivePermissions: AppPluginUiPermissions;
  rawUrl: string | undefined;
  assetToken: string | undefined;
  bootNonce?: number;
}): { resolvedUrl?: string; isLocalAsset: boolean } {
  const { pluginId, effectivePermissions, rawUrl, assetToken, bootNonce } = input;
  if (rawUrl === undefined || rawUrl === '') {
    return { resolvedUrl: undefined, isLocalAsset: false };
  }
  if (/[\u0000-\u001F\u007F]/.test(rawUrl) || rawUrl !== rawUrl.trim()) {
    throw new Error(`Invalid view URL "${rawUrl}"`);
  }

  if (!rawUrl.includes('://')) {
    if (rawUrl.startsWith('/') || FORBIDDEN_RELATIVE_URL_CHARS.test(rawUrl)) {
      throw new Error(`Invalid relative plugin view URL "${rawUrl}"`);
    }
    const stripped = rawUrl.startsWith('./') ? rawUrl.slice(2) : rawUrl;
    if (stripped.length === 0 || stripped.includes('//')) {
      throw new Error(`Invalid relative plugin view URL "${rawUrl}"`);
    }
    const segments = stripped.split('/');
    for (const seg of segments) {
      if (seg.length === 0 || seg === '.' || seg === '..' || seg.startsWith('.')) {
        throw new Error(`Invalid relative plugin view URL "${rawUrl}"`);
      }
    }
    if (
      segments[0]!.toLowerCase() === 'kimi.plugin.json' ||
      FORBIDDEN_ASSET_TOP_DIRS.has(segments[0]!.toLowerCase())
    ) {
      throw new Error(`Restricted plugin view URL "${rawUrl}"`);
    }
    if (!assetToken) {
      return { resolvedUrl: undefined, isLocalAsset: true };
    }
    const baseAssetUrl = getClientApi().getPluginAssetUrl(
      assetToken,
      `${encodeURIComponent(pluginId)}/${segments.join('/')}`,
    );
    const resolvedLocalUrl =
      bootNonce !== undefined
        ? `${baseAssetUrl}${baseAssetUrl.includes('?') ? '&' : '?'}v=${bootNonce}`
        : baseAssetUrl;
    return {
      resolvedUrl: resolvedLocalUrl,
      isLocalAsset: true,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid external view URL "${rawUrl}"`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`External plugin view URL must use http(s): "${rawUrl}"`);
  }
  if (targetsProtectedHostOrLoopbackAlias(parsed)) {
    throw new Error('Plugin remote view URL cannot target the host origin');
  }
  if (!isUrlAllowedByPluginNetwork(rawUrl, effectivePermissions.network ?? [])) {
    const message = `URL "${rawUrl}" is not permitted by plugin "${pluginId}" network permissions`;
    recordPluginDiagnostic(pluginId, 'network-denied', message, 'ui.resolveViewUrl');
    const err = new Error(message);
    (err as Error & { code?: string }).code = 'NETWORK_ORIGIN_DENIED';
    throw err;
  }
  return { resolvedUrl: rawUrl, isLocalAsset: false };
}

const SUPPORTED_PLUGIN_LOCAL_ICON_EXT_RE = /\.(?:svg|png|jpe?g|webp|gif|ico|avif)$/i;

export interface ResolvedPluginContributionIcon {
  icon?: string;
  iconName: IconName;
  iconUrl?: string;
}

export function resolvePluginContributionIcon(input: {
  pluginId: string;
  rawIcon?: string;
  fallbackPluginIcon?: string;
  assetToken?: string;
  bootNonce?: number;
  effectivePermissions?: AppPluginUiPermissions;
}): ResolvedPluginContributionIcon {
  const explicit = typeof input.rawIcon === 'string' ? input.rawIcon.trim() : '';
  const fallback =
    typeof input.fallbackPluginIcon === 'string' ? input.fallbackPluginIcon.trim() : '';
  const candidate = explicit.length > 0 ? explicit : fallback;
  if (!candidate) {
    return { icon: undefined, iconName: 'plugin' };
  }
  const resolvedBuiltin = resolveBuiltinIconName(candidate);
  if (resolvedBuiltin !== null) {
    return {
      icon: candidate,
      iconName: resolvedBuiltin,
    };
  }
  if (candidate.startsWith('data:')) {
    if (isSafePluginDataImageUri(candidate)) {
      return {
        icon: candidate,
        iconName: 'plugin',
        iconUrl: candidate,
      };
    }
    return { icon: undefined, iconName: 'plugin' };
  }
  if (candidate.startsWith('./')) {
    if (!SUPPORTED_PLUGIN_LOCAL_ICON_EXT_RE.test(candidate)) {
      return { icon: undefined, iconName: 'plugin' };
    }
    try {
      const resolved = resolvePluginViewUrl({
        pluginId: input.pluginId,
        effectivePermissions: input.effectivePermissions ?? {},
        rawUrl: candidate,
        assetToken: input.assetToken,
        bootNonce: input.bootNonce,
      });
      if (resolved.isLocalAsset && resolved.resolvedUrl) {
        return {
          icon: resolved.resolvedUrl,
          iconName: 'plugin',
          iconUrl: resolved.resolvedUrl,
        };
      }
    } catch {
    }
    return { icon: undefined, iconName: 'plugin' };
  }
  if (candidate.startsWith('https://')) {
    try {
      const parsed = new URL(candidate);
      if (
        parsed.protocol === 'https:' &&
        !targetsProtectedHostOrLoopbackAlias(parsed) &&
        isUrlAllowedByPluginNetwork(candidate, input.effectivePermissions?.network ?? [])
      ) {
        return {
          icon: candidate,
          iconName: 'plugin',
          iconUrl: candidate,
        };
      }
    } catch {
    }
    return { icon: undefined, iconName: 'plugin' };
  }
  if (/^[A-Za-z0-9_-]{1,64}$/.test(candidate)) {
    return {
      icon: candidate,
      iconName: 'plugin',
    };
  }
  return { icon: undefined, iconName: 'plugin' };
}

function parseSessionCardHeaderActions(
  instance: PluginSandboxInstance,
  rawActions: unknown,
): PluginSessionCardHeaderActionItem[] {
  if (!Array.isArray(rawActions)) return [];
  const items: PluginSessionCardHeaderActionItem[] = [];
  const seenIds = new Set<string>();
  for (let index = 0; index < rawActions.length; index += 1) {
    const raw: unknown = rawActions[index];
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    const id = typeof obj['id'] === 'string' && obj['id'].trim() ? obj['id'].trim() : `header_action_${index}`;
    const title = typeof obj['title'] === 'string' ? obj['title'].trim() : '';
    const rawIcon = typeof obj['icon'] === 'string' ? obj['icon'].trim() : '';
    const targetId = typeof obj['targetId'] === 'string' ? obj['targetId'].trim() : '';
    if (!title || !rawIcon || !targetId || seenIds.has(id)) continue;
    const iconName = resolveBuiltinIconName(rawIcon) ?? undefined;
    const iconUrl =
      iconName === undefined && ((rawIcon.startsWith('./') && /\.svg$/i.test(rawIcon)) || isSafePluginSvgDataImageUri(rawIcon))
        ? resolvePluginContributionIcon({
            pluginId: instance.pluginId,
            rawIcon,
            assetToken: instance.assetToken,
            bootNonce: instance.bootNonce,
            effectivePermissions: instance.effectivePermissions,
          }).iconUrl
        : undefined;
    if (!iconName && !iconUrl) continue;
    seenIds.add(id);
    items.push({
      id,
      title,
      targetId,
      ...(iconName !== undefined ? { iconName } : {}),
      ...(iconUrl !== undefined ? { iconUrl } : {}),
      ...(obj['disabled'] === true ? { disabled: true } : {}),
      ...(obj['loading'] === true ? { loading: true } : {}),
    });
    if (items.length >= SESSION_CARD_MAX_HEADER_ACTIONS) break;
  }
  return items;
}

function effectivePermissionsFor(summary: AppPluginSummary): AppPluginUiPermissions {
  if (summary.uiGovernance !== undefined) {
    return summary.uiGovernance.effectivePermissions;
  }
  return {};
}

function declaredPermissionsFor(summary: AppPluginSummary): AppPluginUiPermissions {
  return summary.uiGovernance?.declaredPermissions ?? summary.ui?.permissions ?? {};
}

function isPluginEnabledInActiveWorkspace(summary: AppPluginSummary): boolean {
  const gov = summary.uiGovernance;
  if (!gov || gov.scopeMode !== 'workspace') return true;
  const activeWsId =
    useWorkspaceViews().activeWorkspaceId.value ??
    workspacesStore().storedActiveWorkspaceId ??
    '';
  if (!activeWsId) return false;
  return gov.enabledWorkspaceIds.includes(activeWsId);
}

export function doesPluginNeedPermissionApproval(summary: AppPluginSummary): boolean {
  return doesPluginHavePendingApproval(summary);
}

function isPluginEligibleForActivation(summary: AppPluginSummary): boolean {
  if (!summary.enabled || summary.state !== 'ok' || summary.ui === undefined) return false;
  if (summary.engineCompatible === false) return false;
  if (!isPluginEnabledInActiveWorkspace(summary)) return false;
  return true;
}

function hasEagerBackgroundScopes(perms: AppPluginUiPermissions | undefined): boolean {
  return (
    hasScopePermission(perms, 'commands:register') ||
    hasScopePermission(perms, 'mentions:register') ||
    hasScopePermission(perms, 'tools:register') ||
    hasScopePermission(perms, 'hooks:register') ||
    hasScopePermission(perms, 'providers:register')
  );
}

function hasEagerMarketplaceContribution(
  manifest: AppPluginUiManifest,
  perms: AppPluginUiPermissions | undefined,
  disabledCapabilities: ReadonlySet<string>,
): boolean {
  return (
    Boolean(manifest.main) &&
    (manifest.marketplaces?.length ?? 0) > 0 &&
    !disabledCapabilities.has('marketplaces') &&
    hasScopePermission(perms, 'plugins:manage')
  );
}

const hasDeclaredActivationEvent = (manifest: AppPluginUiManifest, pred: (ev: string) => boolean): boolean =>
  Boolean(manifest.main && Array.isArray(manifest.activationEvents) && manifest.activationEvents.some((r) => typeof r === 'string' && pred(r.trim())));

export function matchesToolCallActivationEvent(event: string, toolName?: string): boolean {
  if (event === 'onToolCall' || event === 'onToolCall:*') return true;
  if (!event.startsWith('onToolCall:')) return false;
  const target = event.slice('onToolCall:'.length).trim();
  return Boolean(target && typeof toolName === 'string' && toolName.trim() === target);
}

function hasPendingMatchingToolApproval(manifest: AppPluginUiManifest): boolean {
  if (!hasDeclaredActivationEvent(manifest, (ev) => ev === 'onToolCall' || ev.startsWith('onToolCall:'))) return false;
  for (const list of Object.values(approvalsStore().approvalsBySession)) {
    for (const a of list ?? []) if (hasDeclaredActivationEvent(manifest, (ev) => matchesToolCallActivationEvent(ev, a.toolName))) return true;
  }
  return false;
}

function shouldEagerBootInstance(instance: PluginSandboxInstance): boolean {
  return (
    hasEagerBackgroundScopes(instance.effectivePermissions) ||
    hasEagerMarketplaceContribution(instance.manifest, instance.effectivePermissions, instance.disabledCapabilities) ||
    hasDeclaredActivationEvent(instance.manifest, (ev) => ev === 'onStartup') ||
    (Boolean(sessionsStore().activeSessionId) && hasDeclaredActivationEvent(instance.manifest, (ev) => ev === 'onSessionOpen')) ||
    hasPendingMatchingToolApproval(instance.manifest)
  );
}

function activatePluginsForSessionOpen(): void {
  for (const inst of Object.values(instances)) {
    if (inst && !inst.needsPermissionApproval && !inst.booted && hasDeclaredActivationEvent(inst.manifest, (ev) => ev === 'onSessionOpen')) void ensurePluginSandboxBooted(inst.pluginId);
  }
}

export function activatePluginsForToolCall(toolName?: string): void {
  for (const inst of Object.values(instances)) {
    if (inst && !inst.needsPermissionApproval && !inst.booted && hasDeclaredActivationEvent(inst.manifest, (ev) => matchesToolCallActivationEvent(ev, toolName))) void ensurePluginSandboxBooted(inst.pluginId);
  }
}

function fingerprintFor(summary: AppPluginSummary): string {
  const eff = effectivePermissionsFor(summary);
  const gov = summary.uiGovernance;
  const ui = summary.ui;
  return JSON.stringify([
    summary.id,
    summary.icon ?? '',
    ui?.icon ?? '',
    summary.version ?? '',
    summary.installedAt,
    summary.updatedAt ?? '',
    summary.locallyModified === true,
    summary.enabled,
    summary.state,
    summary.engineCompatible !== false,
    summary.assetToken ?? '',
    doesPluginNeedPermissionApproval(summary),
    gov?.localProcessTrusted === true,
    gov?.scopeMode ?? 'all',
    gov?.enabledWorkspaceIds ?? [],
    gov?.disabledCapabilities ?? [],
    eff.network ?? [],
    eff.sandbox ?? [],
    eff.scopes ?? [],
    ui?.activationEvents ?? [],
    (ui?.pages ?? []).map((p) => [p.id, p.icon ?? '', p.url ?? '']),
    (ui?.panels ?? []).map((p) => [
      p.id,
      p.icon ?? '',
      p.url ?? '',
      p.expandable !== false,
      p.keepAlive === true,
    ]),
    (ui?.sessionCards ?? []).map((c) => [
      c.id,
      c.url ?? '',
      c.order ?? 0,
      c.collapsed ?? null,
    ]),
    (ui?.selectionActions ?? []).map((a) => [a.id, a.icon ?? '']),
    (ui?.marketplaces ?? []).map((m) => [m.id, m.title, m.url, m.page ?? '']),
    (ui?.modes ?? []).map((m) => [m.id, m.icon ?? '', m.slashCommand ?? '', m.tools ?? []]),
  ]);
}

function detectDefaultHostEnvironment(): {
  hostKind: 'desktop' | 'web';
  uriScheme: 'kimi-code' | 'kimi-code-canary';
} {
  if (typeof window === 'undefined') {
    return { hostKind: 'desktop', uriScheme: 'kimi-code' };
  }
  const desktop = (
    window as {
      kimiDesktop?: {
        isCanary?: boolean;
        channel?: string;
        uriScheme?: string;
      };
    }
  ).kimiDesktop;
  const hostKind: 'desktop' | 'web' = desktop !== undefined ? 'desktop' : 'web';
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const isCanary =
    desktop?.uriScheme === 'kimi-code-canary' ||
    desktop?.isCanary === true ||
    desktop?.channel === 'canary' ||
    /KimiCodeCanary|kimi-code-canary/i.test(ua);
  return {
    hostKind,
    uriScheme: isCanary ? 'kimi-code-canary' : 'kimi-code',
  };
}

const normLocale = (s: string): string => s.trim().replaceAll('_', '-').toLowerCase();
function parsePluginTitleSpec(raw: unknown): PluginTitleSpec | undefined {
  if (typeof raw === 'string') return raw.trim() ? raw : undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (typeof v === 'string' && v.trim()) out[k] = v;
  return Object.keys(out).length > 0 ? out : undefined;
}
function rankByLocale<T>(items: ReadonlyArray<readonly [string, T]>, locale: string): T[] {
  const norm = normLocale(locale), prefix = norm.split('-')[0] ?? '', out: T[] = [], seen = new Set<T>();
  const push = (v: T | undefined) => { if (v !== undefined && !seen.has(v)) { seen.add(v); out.push(v); } };
  for (const [k, v] of items) if (k === norm) push(v);
  if (prefix) { for (const [k, v] of items) if (k === prefix) push(v); for (const [, v] of items.filter(([k]) => k.split('-')[0] === prefix).toSorted(([a], [b]) => a.localeCompare(b))) push(v); }
  return out;
}
function extractTitleOverride(section: unknown, id: string): string | undefined {
  if (!section || typeof section !== 'object' || Array.isArray(section) || !Object.hasOwn(section, id)) return undefined;
  const val = (section as Record<string, unknown>)[id];
  if (typeof val === 'string' && val.trim()) return val.trim();
  const nested = val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>)['title'] : undefined;
  return typeof nested === 'string' && nested.trim() ? nested.trim() : undefined;
}
function resolveEffectiveContributionTitle(instance: PluginSandboxInstance, kind: 'pages' | 'panels' | 'sessionCards' | 'selectionActions' | 'marketplaces', id: string, titleSpec: PluginTitleSpec | undefined, fallback?: string): string {
  if (typeof titleSpec === 'string') return titleSpec;
  if (titleSpec !== undefined) {
    const entries = Object.entries(titleSpec).map(([k, v]) => [normLocale(k), v] as const);
    const mapped = rankByLocale(entries, currentLocale.value)[0] ?? entries.find(([k]) => k === 'en' || k === 'en-us')?.[1] ?? entries.find(([k]) => k.split('-')[0] === 'en')?.[1] ?? entries[0]?.[1];
    if (mapped !== undefined) return mapped;
  }
  if (instance.interfaceLocales) {
    const entries = Object.entries(instance.interfaceLocales).filter(([, d]) => typeof d === 'object' && d !== null && !Array.isArray(d)).map(([k, d]) => [normLocale(k), d] as const);
    for (const dict of rankByLocale(entries, currentLocale.value)) {
      const uiObj = dict['ui'], hit = extractTitleOverride(dict[kind], id) ?? (uiObj && typeof uiObj === 'object' && !Array.isArray(uiObj) ? extractTitleOverride((uiObj as Record<string, unknown>)[kind], id) : undefined);
      if (hit !== undefined) return hit;
    }
  }
  const matched = (instance.manifest[kind] as ReadonlyArray<{ id: string; title: string }> | undefined)?.find((it) => it.id === id);
  return matched && matched.title.trim() ? matched.title : (fallback ?? id);
}

function extractModeLocaleField(
  dict: Record<string, unknown>,
  modeId: string,
  field: 'title' | 'description',
): string | undefined {
  const flat = dict[`modes.${modeId}.${field}`] ?? dict[`ui.modes.${modeId}.${field}`];
  if (typeof flat === 'string' && flat.trim()) return flat.trim();
  for (const container of [dict['modes'], (dict['ui'] as Record<string, unknown> | undefined)?.['modes']]) {
    if (!container || typeof container !== 'object' || Array.isArray(container)) continue;
    const entry = (container as Record<string, unknown>)[modeId];
    if (typeof entry === 'string') {
      if (field === 'title' && entry.trim()) return entry.trim();
      continue;
    }
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const val = (entry as Record<string, unknown>)[field];
      if (typeof val === 'string' && val.trim()) return val.trim();
    }
  }
  return undefined;
}

function resolveEffectiveModeCopy(
  instance: PluginSandboxInstance,
  mode: AppPluginContributedMode,
): { title: string; description?: string } {
  let localizedTitle: string | undefined;
  let localizedDescription: string | undefined;
  if (instance.interfaceLocales) {
    const entries = Object.entries(instance.interfaceLocales)
      .filter(([, d]) => typeof d === 'object' && d !== null && !Array.isArray(d))
      .map(([k, d]) => [normLocale(k), d] as const);
    for (const dict of rankByLocale(entries, currentLocale.value)) {
      if (localizedTitle === undefined) {
        localizedTitle = extractModeLocaleField(dict, mode.id, 'title');
      }
      if (localizedDescription === undefined) {
        localizedDescription = extractModeLocaleField(dict, mode.id, 'description');
      }
      if (localizedTitle !== undefined && localizedDescription !== undefined) break;
    }
  }
  const title = localizedTitle ?? (mode.title.trim() || mode.id);
  const description = localizedDescription ?? (mode.description?.trim() || undefined);
  return { title, ...(description !== undefined ? { description } : {}) };
}
const UNSAFE_TOOL_TEMPLATE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
function renderHostToolTitleTemplate(template: string, args: Readonly<Record<string, unknown>>): string {
  return template.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_m, rawPath: string) => {
    if (UNSAFE_TOOL_TEMPLATE_KEYS.has(rawPath)) return '';
    let val: unknown = Object.hasOwn(args, rawPath) ? args[rawPath] : args;
    if (!Object.hasOwn(args, rawPath)) for (const part of rawPath.split('.')) {
      if (!part || UNSAFE_TOOL_TEMPLATE_KEYS.has(part) || typeof val !== 'object' || val === null || Array.isArray(val) || !Object.hasOwn(val, part)) { val = undefined; break; }
      val = (val as Record<string, unknown>)[part];
    }
    if (val === undefined || val === null) return '';
    return (typeof val === 'string' ? val : typeof val === 'number' || typeof val === 'boolean' ? String(val) : (JSON.stringify(val) ?? '')).replace(/[\u0000-\u001F\u007F]+/g, ' ').trim();
  }).replace(/\s+/g, ' ').trim();
}

function buildEnvPayload(instance: PluginSandboxInstance): Record<string, unknown> {
  const { state: shelfState } = usePlugins();
  return unwrapReactiveForClone({
    pluginId: instance.pluginId,
    version: instance.version,
    hostVersion: shelfState.hostVersion ?? '0.0.0',
    sdkVersion: '1.0',
    theme: currentTheme.value,
    locale: currentLocale.value,
    hostKind: currentHostKind.value,
    uriScheme: currentUriScheme.value,
    effectiveScopes: [...(instance.effectivePermissions.scopes ?? [])],
    declaredMarketplaceIds: (instance.manifest.marketplaces ?? []).map((m) => m.id),
    ...(instance.interfaceLocales !== undefined
      ? { interfaceLocales: instance.interfaceLocales }
      : {}),
  }) as Record<string, unknown>;
}

function settleActivationWaiters(instance: PluginSandboxInstance, activated: boolean): void {
  for (const waiter of instance.activationWaiters) {
    clearTimeout(waiter.timer);
    waiter.resolve(activated);
  }
  instance.activationWaiters.clear();
}

function attachPortListener(
  port: PluginMessagePortLike,
  onMessage: (data: unknown) => void,
): () => void {
  if (typeof port.addEventListener === 'function') {
    const handler = (event: { data: unknown }) => {
      onMessage(event && typeof event === 'object' && 'data' in event ? event.data : event);
    };
    port.addEventListener('message', handler);
    port.start?.();
    return () => {
      port.removeEventListener?.('message', handler);
    };
  }
  if (typeof port.on === 'function') {
    const handler = (data: unknown) => {
      onMessage(data && typeof data === 'object' && 'data' in data ? (data as { data: unknown }).data : data);
    };
    port.on('message', handler);
    port.start?.();
    return () => {
      port.off?.('message', handler);
    };
  }
  return () => {};
}

function unwrapReactiveForClone(value: unknown): unknown {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  const raw = toRaw(value);
  if (Array.isArray(raw)) {
    return raw.map((item) => unwrapReactiveForClone(item));
  }
  const proto: unknown = Object.getPrototypeOf(raw);
  if (proto !== null && proto !== Object.prototype) {
    return raw;
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(raw as Record<string, unknown>)) {
    out[key] = unwrapReactiveForClone(item);
  }
  return out;
}

let pluginEventFrameSeq = 0;

function sendEventToInstance(
  instance: PluginSandboxInstance,
  channel: string,
  payload: unknown,
): void {
  const eventId = `pev_${++pluginEventFrameSeq}`;
  const frame = { type: 'event', channel, eventId, payload: unwrapReactiveForClone(payload) };
  instance.primaryPort?.port.postMessage(frame);
  for (const aux of instance.auxiliaryPorts) {
    aux.port.postMessage(frame);
  }
}

function invokePortCallback(
  binding: PortBinding,
  kind: string,
  targetId: string,
  args?: Record<string, unknown>,
  context?: Record<string, unknown>,
  timeoutMs?: number,
): Promise<unknown> {
  const id = nextCallbackId();
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (timeoutMs !== undefined && timeoutMs > 0) {
      timer = setTimeout(() => {
        if (!binding.pendingCallbacks.delete(id)) return;
        reject(new Error(`Plugin callback "${kind}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    }
    binding.pendingCallbacks.set(id, { resolve, reject, timer });
    binding.port.postMessage({
      type: 'callback.invoke',
      id,
      kind,
      targetId,
      args,
      context,
    });
  });
}

function syncInstanceSessionWatchState(instance: PluginSandboxInstance): void {
  const ports = [instance.primaryPort, ...instance.auxiliaryPorts].filter((b): b is PortBinding => b !== null);
  instance.sessionSubscribed = ports.some((b) => b.sessionSubscribed);
  instance.watchedSessionIds.clear();
  for (const b of ports) for (const sid of b.watchedSessionIds) instance.watchedSessionIds.add(sid);
}

function retainWatchedSession(instance: PluginSandboxInstance, binding: PortBinding, sessionId: string): void {
  if (binding.watchedSessionIds.has(sessionId)) return;
  binding.watchedSessionIds.add(sessionId);
  instance.watchedSessionIds.add(sessionId);
  const prev = globalWatchedSessionRefs.get(sessionId) ?? 0;
  globalWatchedSessionRefs.set(sessionId, prev + 1);
  globalWatchedSessionVersion.value += 1;
  if (prev === 0) getEventConn()?.subscribeConversation(sessionId, 'main');
}

function releaseWatchedSession(instance: PluginSandboxInstance, binding: PortBinding, sessionId: string): void {
  if (!binding.watchedSessionIds.delete(sessionId)) return;
  syncInstanceSessionWatchState(instance);
  const next = (globalWatchedSessionRefs.get(sessionId) ?? 1) - 1;
  if (next <= 0) {
    globalWatchedSessionRefs.delete(sessionId);
    globalWatchedSessionVersion.value += 1;
    forgetPluginStreamSession(sessionId);
    if (useMainConversation().mainConversationOf(sessionId) === undefined) {
      getEventConn()?.unsubscribeConversation(sessionId, ['main']);
    }
  } else {
    globalWatchedSessionRefs.set(sessionId, next);
  }
}

function closePortBinding(binding: PortBinding): void {
  binding.detach();
  for (const [, pending] of binding.pendingCallbacks) {
    if (pending.timer !== undefined) clearTimeout(pending.timer);
    pending.reject(new Error('Plugin sandbox port closed'));
  }
  binding.pendingCallbacks.clear();
  for (const ctrl of binding.inFlightRpcs.values()) ctrl.abort(createHostAbortError());
  binding.inFlightRpcs.clear();
  for (const sid of Array.from(binding.watchedSessionIds)) releaseWatchedSession(binding.instance, binding, sid);
  if (binding.sessionSubscribed) {
    binding.sessionSubscribed = false;
    syncInstanceSessionWatchState(binding.instance);
  }
  try {
    binding.port.close?.();
  } catch {}
}

function releaseAllWatchedSessions(instance: PluginSandboxInstance): void {
  for (const b of [instance.primaryPort, ...instance.auxiliaryPorts]) {
    if (!b) continue;
    b.sessionSubscribed = false;
    for (const sid of Array.from(b.watchedSessionIds)) releaseWatchedSession(instance, b, sid);
  }
  syncInstanceSessionWatchState(instance);
}

function flushPendingDeepLinks(instance: PluginSandboxInstance): void {
  const queued = pendingDeepLinksByPlugin.get(instance.pluginId);
  if (!queued || queued.length === 0) return;
  pendingDeepLinksByPlugin.delete(instance.pluginId);
  for (const link of queued) {
    sendEventToInstance(instance, 'runtime.deepLink', {
      path: link.path,
      query: link.query,
      rawUrl: link.rawUrl,
    });
  }
}

function resolvePluginTargetSessionId(params: Record<string, unknown>): string {
  const explicit = typeof params['sessionId'] === 'string' ? params['sessionId'].trim() : '';
  return explicit || sessionsStore().activeSessionId || '';
}

function requirePluginTargetSessionId(params: Record<string, unknown>, method: string): string {
  const sessionId = resolvePluginTargetSessionId(params);
  if (!sessionId) throw new Error(`${method} requires sessionId (no active session)`);
  return sessionId;
}

function requireExplicitPluginSessionId(params: Record<string, unknown>, method: string): string {
  const sessionId = typeof params['sessionId'] === 'string' ? params['sessionId'].trim() : '';
  if (!sessionId) throw new Error(`${method} requires sessionId`);
  return sessionId;
}

function readPluginInteractionId(params: Record<string, unknown>, alias: string): string {
  const primary = params['interactionId'];
  if (typeof primary === 'string' && primary.trim().length > 0) return primary.trim();
  const fallback = params[alias];
  return typeof fallback === 'string' ? fallback.trim() : '';
}

function toPluginApprovalInteraction(approval: AppApprovalRequest): Record<string, unknown> {
  return {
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
  };
}

function toPluginQuestionInteraction(question: AppQuestionRequest): Record<string, unknown> {
  return {
    kind: 'question',
    interactionId: question.questionId,
    questionId: question.questionId,
    sessionId: question.sessionId,
    ...(question.agentId !== undefined ? { agentId: question.agentId } : {}),
    ...(question.turnId !== undefined ? { turnId: question.turnId } : {}),
    ...(question.toolCallId !== undefined ? { toolCallId: question.toolCallId } : {}),
    questions: question.questions,
  };
}

function normalizePluginQuestionAnswer(raw: unknown): QuestionAnswer | null {
  if (typeof raw === 'string') {
    return raw.length > 0 ? { kind: 'single', optionId: raw } : null;
  }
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

function normalizePluginQuestionAnswers(raw: unknown): Record<string, QuestionAnswer> {
  const answers: Record<string, QuestionAnswer> = {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return answers;
  for (const [questionId, value] of Object.entries(raw as Record<string, unknown>)) {
    const answer = normalizePluginQuestionAnswer(value);
    if (answer !== null) answers[questionId] = answer;
  }
  return answers;
}

type PluginStreamItemKind = 'message' | 'thinking' | 'tool';

interface PluginStreamItemState {
  kind: PluginStreamItemKind;
  text: string;
  toolName?: string;
  status?: string;
}

interface PluginStreamState {
  turnId: string | null;
  order: string[];
  items: Map<string, PluginStreamItemState>;
}

const pluginStreamStates = new Map<string, PluginStreamState>();
let seenConversationFrames = new WeakMap<object, Set<string>>();
const pluginLiveTurnsBySession = new Map<string, ConversationTurn>();
const pluginActiveTurnMetaBySession = new Map<
  string,
  { turnId: string; userText?: string; promptId?: string; startedAt: string }
>();
const lastSubmittedPromptBySession = new Map<
  string,
  { text: string; promptId?: string; submittedAt: number }
>();
let provisionalPluginTurnSeq = 0;

function pluginStreamKey(sessionId: string, agentId: string): string {
  return `${sessionId}\0${agentId}`;
}

function forgetPluginStreamSession(sessionId: string): void {
  const prefix = `${sessionId}\0`;
  for (const key of Array.from(pluginStreamStates.keys())) {
    if (key.startsWith(prefix)) pluginStreamStates.delete(key);
  }
}

const cloneLiveTurn = (t: ConversationTurnHeader & { readonly items?: readonly ConversationItem[] }): ConversationTurn => ({ ...t, steps: [...t.steps], items: t.items !== undefined ? t.items.map((it) => ({ ...it })) : [] });
function trackPluginLiveConversationTurn(sessionId: string, agentId: string, frame: ConversationFrame): void {
  if (agentId !== 'main') return;
  if (frame.type === 'turns') {
    const last = frame.turns[frame.turns.length - 1];
    if (last?.status === 'running') pluginLiveTurnsBySession.set(sessionId, cloneLiveTurn(last)); else pluginLiveTurnsBySession.delete(sessionId);
  } else if (frame.type === 'turn.started') {
    pluginLiveTurnsBySession.set(sessionId, cloneLiveTurn(frame.turn));
    const m = pluginActiveTurnMetaBySession.get(sessionId);
    if (m?.turnId.startsWith('turn_pending_')) pluginActiveTurnMetaBySession.set(sessionId, { ...m, turnId: frame.turn.turn_id });
  } else if (frame.type === 'turn.ended') pluginLiveTurnsBySession.delete(sessionId);
  else if (frame.type === 'item.started' || frame.type === 'item.ended') {
    const live = pluginLiveTurnsBySession.get(sessionId);
    if (!live || live.turn_id !== frame.turn_id) return;
    const next = [...live.items], idx = next.findIndex((it) => it.item_id === frame.item.item_id);
    if (idx >= 0) next[idx] = { ...frame.item }; else next.push({ ...frame.item });
    pluginLiveTurnsBySession.set(sessionId, { ...live, items: next });
  } else if (frame.type === 'item.delta' && frame.field === 'text' && frame.delta) {
    const live = pluginLiveTurnsBySession.get(sessionId), idx = live?.turn_id === frame.turn_id ? live.items.findIndex((it) => it.item_id === frame.item_id) : -1;
    const target = idx >= 0 ? live?.items[idx] : undefined;
    if (live && target && (target.type === 'assistant_message' || target.type === 'reasoning')) {
      const next = [...live.items];
      next[idx] = { ...target, text: `${target.text ?? ''}${frame.delta}` };
      pluginLiveTurnsBySession.set(sessionId, { ...live, items: next });
    }
  }
}
function resolveTurnStartPayload(sessionId: string): { turnId: string; userText?: string } {
  const liveTurn = pluginLiveTurnsBySession.get(sessionId) ?? useMainConversation().mainTurnsOf(sessionId).findLast((t) => t.status === 'running');
  let turnUserText: string | undefined, turnPromptId: string | undefined, optText: string | undefined, optPromptId: string | undefined;
  for (const item of liveTurn?.items ?? []) if (item.type === 'user_message') {
    if (typeof item.text === 'string' && item.text.trim()) turnUserText = item.text;
    if (Array.isArray(item.prompt_ids) && typeof item.prompt_ids[0] === 'string') turnPromptId = item.prompt_ids[0];
    if (turnUserText !== undefined) break;
  }
  const optList = promptStore().optimisticMessagesBySession[sessionId] ?? [];
  for (let i = optList.length - 1; i >= 0; i -= 1) {
    const msg = optList[i];
    if (!msg) continue;
    const parts = (msg.content ?? []).filter((p): p is { type: 'text'; text: string } => Boolean(p && p.type === 'text' && typeof p.text === 'string' && p.text.trim())).map((p) => p.text);
    const pid = typeof msg.metadata?.['kimiWeb.promptId'] === 'string' ? (msg.metadata['kimiWeb.promptId'] as string) : undefined;
    if (parts.length > 0 || pid !== undefined) { optText = parts.length > 0 ? parts.join('\n') : undefined; optPromptId = pid; break; }
  }
  const submitted = lastSubmittedPromptBySession.get(sessionId);
  lastSubmittedPromptBySession.delete(sessionId);
  const rowPrompt = sessionsStore().sessions.find((s) => s.id === sessionId)?.lastPrompt;
  const userText = turnUserText ?? optText ?? submitted?.text ?? (typeof rowPrompt === 'string' && rowPrompt.trim() ? rowPrompt : undefined);
  const promptId = turnPromptId ?? optPromptId ?? submitted?.promptId, turnId = liveTurn?.turn_id ?? `turn_pending_${++provisionalPluginTurnSeq}`;
  pluginActiveTurnMetaBySession.set(sessionId, { turnId, ...(userText !== undefined ? { userText } : {}), ...(promptId !== undefined ? { promptId } : {}), startedAt: liveTurn?.started_at || new Date().toISOString() });
  return { turnId, ...(userText !== undefined ? { userText } : {}) };
}

function hasPluginSessionListener(sessionId: string): boolean {
  for (const instance of Object.values(instances)) {
    if (
      instance &&
      (instance.sessionSubscribed || instance.watchedSessionIds.has(sessionId)) &&
      hasScopePermission(instance.effectivePermissions, 'session:read')
    ) {
      return true;
    }
  }
  return false;
}

function resetPluginStreamState(sessionId: string, agentId: string, turnId: string | null): PluginStreamState {
  const state: PluginStreamState = { turnId, order: [], items: new Map() };
  pluginStreamStates.set(pluginStreamKey(sessionId, agentId), state);
  return state;
}

function pluginStreamStateFor(sessionId: string, agentId: string, turnId: string): PluginStreamState {
  const existing = pluginStreamStates.get(pluginStreamKey(sessionId, agentId));
  if (existing && (existing.turnId === turnId || existing.turnId === null)) {
    existing.turnId = turnId;
    return existing;
  }
  return resetPluginStreamState(sessionId, agentId, turnId);
}

function pluginStreamItemKind(item: ConversationItem): PluginStreamItemKind | null {
  if (item.type === 'assistant_message') return 'message';
  if (item.type === 'reasoning') return 'thinking';
  if (item.type === 'tool_call') return 'tool';
  return null;
}

function pluginStreamFullText(state: PluginStreamState, kind: 'message' | 'thinking'): string {
  const parts: string[] = [];
  for (const itemId of state.order) {
    const entry = state.items.get(itemId);
    if (entry && entry.kind === kind && entry.text.length > 0) parts.push(entry.text);
  }
  return parts.join('\n\n');
}

function emitPluginTextDelta(
  sessionId: string,
  agentId: string,
  state: PluginStreamState,
  kind: 'message' | 'thinking',
  delta: string,
): void {
  if (!delta) return;
  const fullText = pluginStreamFullText(state, kind);
  emitPluginSessionEvent({
    type: kind === 'message' ? 'message.delta' : 'thinking.delta',
    sessionId,
    agentId,
    delta,
    fullText,
    data: { delta, fullText },
  });
}

function emitPluginToolCall(
  sessionId: string,
  agentId: string,
  toolCallId: string,
  entry: PluginStreamItemState,
  status: string,
): void {
  if (entry.status === status) return;
  entry.status = status;
  const toolName = entry.toolName ?? '';
  emitPluginSessionEvent({
    type: 'tool.call',
    sessionId,
    agentId,
    toolCallId,
    toolName,
    status,
    data: { toolCallId, toolName, status },
  });
}

function applyPluginStreamItem(
  sessionId: string,
  agentId: string,
  state: PluginStreamState,
  item: ConversationItem,
  phase: 'seed' | 'started' | 'ended',
): void {
  const kind = pluginStreamItemKind(item);
  if (kind === null) return;
  let entry = state.items.get(item.item_id);
  if (!entry) {
    entry = { kind, text: '' };
    state.items.set(item.item_id, entry);
    state.order.push(item.item_id);
  }
  if (item.type === 'tool_call') {
    entry.toolName = item.name;
    const status =
      phase === 'ended'
        ? (item.outcome ?? (item.error !== undefined ? 'failed' : 'completed'))
        : (item.stage ?? 'started');
    if (phase === 'seed') {
      entry.status = status;
      return;
    }
    emitPluginToolCall(sessionId, agentId, item.item_id, entry, status);
    return;
  }
  if (item.type !== 'assistant_message' && item.type !== 'reasoning') return;
  const text = item.text ?? '';
  if (phase === 'seed') {
    if (text.length > entry.text.length) {
      entry.text = text;
    }
    return;
  }
  if (text.length > entry.text.length && text.startsWith(entry.text)) {
    const delta = text.slice(entry.text.length);
    entry.text = text;
    emitPluginTextDelta(sessionId, agentId, state, kind === 'message' ? 'message' : 'thinking', delta);
  } else if (text.length > 0 && !text.startsWith(entry.text)) {
    entry.text = text;
  }
}

export function handlePluginConversationFrame(
  sessionId: string,
  agentId: string,
  frame: ConversationFrame,
): void {
  if (typeof frame === 'object' && frame !== null) {
    const streamId = pluginStreamKey(sessionId, agentId), seen = seenConversationFrames.get(frame);
    if (seen?.has(streamId)) return;
    if (seen) seen.add(streamId); else seenConversationFrames.set(frame, new Set([streamId]));
  }
  if ((frame.type === 'item.started' || frame.type === 'item.ended') && frame.item.type === 'tool_call') activatePluginsForToolCall(frame.item.name);
  else if (frame.type === 'turns') {
    const last = frame.turns[frame.turns.length - 1];
    if (last?.status === 'running') for (const it of last.items) if (it.type === 'tool_call') activatePluginsForToolCall(it.name);
  }
  trackPluginLiveConversationTurn(sessionId, agentId, frame);
  if (!hasPluginSessionListener(sessionId)) {
    forgetPluginStreamSession(sessionId);
    return;
  }
  switch (frame.type) {
    case 'turns': {
      const last = frame.turns[frame.turns.length - 1];
      if (!last || last.status !== 'running') {
        pluginStreamStates.delete(pluginStreamKey(sessionId, agentId));
        return;
      }
      const existing = pluginStreamStates.get(pluginStreamKey(sessionId, agentId));
      const state =
        existing && existing.turnId === last.turn_id
          ? existing
          : resetPluginStreamState(sessionId, agentId, last.turn_id);
      for (const item of last.items) {
        applyPluginStreamItem(sessionId, agentId, state, item, 'seed');
      }
      return;
    }
    case 'turn.started':
      resetPluginStreamState(sessionId, agentId, frame.turn.turn_id);
      return;
    case 'turn.ended':
      pluginStreamStates.delete(pluginStreamKey(sessionId, agentId));
      return;
    case 'item.started':
    case 'item.ended': {
      const state = pluginStreamStateFor(sessionId, agentId, frame.turn_id);
      applyPluginStreamItem(
        sessionId,
        agentId,
        state,
        frame.item,
        frame.type === 'item.started' ? 'started' : 'ended',
      );
      return;
    }
    case 'item.updated': {
      const state = pluginStreamStateFor(sessionId, agentId, frame.turn_id);
      const entry = state.items.get(frame.item_id);
      if (entry?.kind === 'tool' && typeof frame.set.stage === 'string') {
        emitPluginToolCall(sessionId, agentId, frame.item_id, entry, frame.set.stage);
      }
      return;
    }
    case 'item.delta': {
      if (frame.field !== 'text' || !frame.delta) return;
      const state = pluginStreamStateFor(sessionId, agentId, frame.turn_id);
      const entry = state.items.get(frame.item_id);
      if (!entry || entry.kind === 'tool') return;
      entry.text += frame.delta;
      emitPluginTextDelta(sessionId, agentId, state, entry.kind, frame.delta);
      return;
    }
    case 'turn.updated':
    case 'item.removed':
    case 'turns.removed':
    case 'turns.failed':
    case 'model_context.snapshot':
    case 'notice':
      return;
  }
}

function buildSessionModes(sessionId: string) {
  const agentState = agentStatesStore().stateOf(sessionId, 'main'), modes = modeStore();
  const activePluginModes = modes.pluginModesBySession[sessionId] ?? [];
  return {
    planMode: modes.planModeBySession[sessionId] ?? modes.planArmedBySession[sessionId] ?? agentState?.planMode ?? false,
    permissionMode: permissionsStore().forSession(sessionId) ?? agentState?.permissionMode ?? permissionsStore().resolvedDefault ?? 'manual',
    thinking: (modes.thinkingBySession[sessionId] ?? agentState?.thinking ?? 'off') as string | boolean,
    swarmMode: modes.swarmModeBySession[sessionId] ?? agentState?.swarmMode ?? false,
    towerMode: modes.towerModeBySession[sessionId] ?? agentState?.towerMode ?? false,
    ...(activePluginModes.length > 0 ? { pluginModes: [...activePluginModes] } : {}),
  };
}

function buildSessionWorktree(s: { id: string; cwd: string; workspaceId?: string; worktree?: { path?: string; branch?: string } }) {
  const { mergedWorkspaces } = useWorkspaceViews();
  const workspaceRoot = (s.workspaceId ? (mergedWorkspaces.value.find((w) => w.id === s.workspaceId) ?? workspacesStore().workspaces.find((w) => w.id === s.workspaceId)) : undefined)?.root;
  const trimSlash = (d: string) => d.replace(/[\\/]+$/, '');
  if (s.worktree?.path) {
    const wtCwd = s.worktree.path || s.cwd, branch = s.worktree.branch || filesStore().gitStatusForRoot(s.id, wtCwd)?.branch || undefined;
    return { cwd: wtCwd, ...(workspaceRoot !== undefined ? { workspaceRoot } : {}), isWorktree: true, ...(branch ? { branch } : {}) };
  }
  if (workspaceRoot !== undefined && s.cwd && trimSlash(s.cwd) !== trimSlash(workspaceRoot)) {
    const branch = filesStore().gitStatusForRoot(s.id, s.cwd)?.branch || undefined;
    return { cwd: s.cwd, workspaceRoot, isWorktree: false, ...(branch ? { branch } : {}) };
  }
  return null;
}
const buildSessionTodos = (sessionId: string) => agentStatesStore().todosOf(sessionId, 'main').map((it) => ({ title: it.title, status: it.status }));
function buildSessionPendingInteractions(sessionId: string, source?: AppSessionInteractions) {
  const approvals = source?.approvals ?? approvalsStore().approvalsBySession[sessionId] ?? [], questions = source?.questions ?? approvalsStore().questionsBySession[sessionId] ?? [];
  const out: Array<{ interactionId: string; agentId: string; kind: string; toolName?: string; title?: string; createdAt?: number }> = [];
  for (const a of approvals) {
    if (approvalsStore().isApprovalAnswered(sessionId, a.approvalId)) continue;
    const ts = (a as { createdAt?: unknown }).createdAt;
    out.push({ interactionId: a.approvalId, agentId: a.agentId ?? 'main', kind: 'approval', ...(a.toolName ? { toolName: a.toolName } : {}), ...(a.action ? { title: a.action } : {}), ...(typeof ts === 'number' && Number.isFinite(ts) ? { createdAt: ts } : {}) });
  }
  for (const q of questions) {
    const first = q.questions[0], title = first?.header?.trim() || first?.question?.trim() || undefined, ts = (q as { createdAt?: unknown }).createdAt;
    out.push({ interactionId: q.questionId, agentId: q.agentId ?? 'main', kind: 'question', toolName: 'AskUserQuestion', ...(title ? { title } : {}), ...(typeof ts === 'number' && Number.isFinite(ts) ? { createdAt: ts } : {}) });
  }
  return out;
}
function formatPluginSessionRecord(
  s: { id: string; title: string; workspaceId?: string; cwd: string; mainTurnActive?: boolean; busy: boolean; pendingInteraction?: string; worktree?: { path?: string; branch?: string } },
  model: { id: string; displayName: string; maxContextSize: number; capabilities: readonly string[] },
  tokens: { used: number; max: number },
  pendingInteractions: ReturnType<typeof buildSessionPendingInteractions>,
): Record<string, unknown> {
  const fk = pendingInteractions[0]?.kind, pendingInteraction = s.pendingInteraction && s.pendingInteraction !== 'none' ? s.pendingInteraction : fk === 'approval' || fk === 'question' ? fk : 'none';
  return { id: s.id, title: s.title, workspaceId: s.workspaceId ?? '', cwd: s.cwd, activity: s.mainTurnActive ? 'turn' : s.busy ? 'background' : 'idle', pendingInteraction, pendingInteractions, modes: buildSessionModes(s.id), worktree: buildSessionWorktree(s), todos: buildSessionTodos(s.id), model, goal: goalStore().goalBySession[s.id] ?? null, tokens };
}
function buildSessionInfo(sessionId: string): Record<string, unknown> | null {
  const session = sessionsStore().sessions.find((s) => s.id === sessionId);
  if (!session) return null;
  const agentState = agentStatesStore().stateOf(session.id, 'main'), agentUsage = agentStatesStore().usageOf(session.id, 'main');
  const modelId = agentState?.model || session.model || '', catalogModel = modelsStore().models.find((m) => m.id === modelId);
  return formatPluginSessionRecord(session, { id: modelId, displayName: catalogModel?.displayName ?? modelId, maxContextSize: catalogModel?.maxContextSize ?? session.usage?.contextLimit ?? 0, capabilities: catalogModel?.capabilities ?? [] }, { used: agentUsage?.contextTokens ?? session.usage?.contextTokens ?? 0, max: agentUsage?.contextLimit ?? catalogModel?.maxContextSize ?? session.usage?.contextLimit ?? 0 }, buildSessionPendingInteractions(session.id));
}
function resolveRequestedPluginWorkspace(instance: PluginSandboxInstance, params: Record<string, unknown>, method: string) {
  const { activeWorkspaceId, mergedWorkspaces } = useWorkspaceViews();
  const currentWsId = activeWorkspaceId.value ?? workspacesStore().storedActiveWorkspaceId ?? undefined;
  const rawWsId = params['workspaceId'], requestedWsId = typeof rawWsId === 'string' && rawWsId ? rawWsId : currentWsId;
  if (requestedWsId !== undefined && requestedWsId !== currentWsId) assertScopePermission(instance, 'workspace:all', method);
  return { requestedWsId, ws: mergedWorkspaces.value.find((w) => w.id === requestedWsId) };
}
function resolveCurrentPluginWorkspaceAndSession(): { workspaceId?: string; sessionId?: string } {
  const { activeWorkspaceId, visibleWorkspace } = useWorkspaceViews();
  const workspaceId = visibleWorkspace.value?.id ?? activeWorkspaceId.value ?? workspacesStore().storedActiveWorkspaceId ?? undefined, sessionId = sessionsStore().activeSessionId || undefined;
  return { ...(workspaceId ? { workspaceId } : {}), ...(sessionId ? { sessionId } : {}) };
}
const isDisallowedRelativeWorkspaceInput = (rawPath: string, allowDot: boolean): boolean =>
  rawPath.includes('\0') || rawPath.startsWith('/') || rawPath.startsWith('\\') || /^[A-Za-z]:/.test(rawPath) || (!allowDot && rawPath === '.') || rawPath.split(/[/\\]+/).some((seg) => seg === '..' || ['.git', '.hg', '.svn', '.ssh', '.gnupg'].includes(seg.toLowerCase()));
function normalizePluginWorkspaceRpcError(instance: PluginSandboxInstance, method: string, error: unknown): Error {
  const rawCode = (error as { code?: unknown })?.code, rawStatus = (error as { status?: unknown })?.status, msg = error instanceof Error ? error.message : String(error);
  if (rawCode === 'PERMISSION_DENIED' || rawCode === 40301 || rawCode === 40305 || rawCode === 41304 || rawStatus === 403) {
    recordPluginDiagnostic(instance.pluginId, 'permission-denied', msg, method);
    return Object.assign(new Error(msg), { code: 'PERMISSION_DENIED' });
  }
  if (rawCode === 'FILE_TOO_LARGE' || rawCode === 41302 || rawStatus === 413) return Object.assign(new Error(msg), { code: 'FILE_TOO_LARGE' });
  return error instanceof Error ? error : new Error(msg);
}

function resolveCurrentWorkspaceIdOrThrow(): string {
  const { activeWorkspaceId, visibleWorkspace } = useWorkspaceViews();
  const wsId =
    visibleWorkspace.value?.id ??
    activeWorkspaceId.value ??
    workspacesStore().storedActiveWorkspaceId ??
    '';
  if (!wsId) {
    throw new Error('No active workspace');
  }
  return wsId;
}

async function resolveOrCreateActiveWorkspaceSession(api: KimiWebApi): Promise<string | undefined> {
  const { activeWorkspaceId, visibleWorkspace, mergedWorkspaces } = useWorkspaceViews();
  const ws =
    visibleWorkspace.value ??
    mergedWorkspaces.value.find((item) => item.id === activeWorkspaceId.value) ??
    mergedWorkspaces.value[0];
  const wsId =
    ws?.id ?? activeWorkspaceId.value ?? workspacesStore().storedActiveWorkspaceId ?? undefined;

  const matchingLocal = sessionsStore()
    .sessions.filter(
      (s) =>
        !s.archived &&
        (wsId === undefined || workspacesStore().sessionBelongsToWorkspace(s, wsId)),
    )
    .toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  if (matchingLocal[0]) {
    return matchingLocal[0].id;
  }

  try {
    const listed = await api.listSessions({
      workspaceId: wsId,
      pageSize: 10,
      archived: false,
    });
    const recent = listed.items.find((s) => !s.archived);
    if (recent) {
      if (!sessionsStore().sessions.some((s) => s.id === recent.id)) {
        sessionsStore().upsertSessionSorted(recent);
      }
      return recent.id;
    }
  } catch {}

  try {
    const created = await api.createSession({
      workspaceId: wsId,
      cwd: ws?.root,
    });
    if (!sessionsStore().sessions.some((s) => s.id === created.id)) {
      sessionsStore().upsertSessionSorted(created);
    }
    return created.id;
  } catch {
    return undefined;
  }
}

function lookupCachedGitForRoots(
  sessionId: string,
  roots: readonly string[],
): GitStatusEntry | undefined {
  const files = filesStore();
  const info = sessionInfoStore();
  for (const root of roots) {
    const fromFiles = files.gitStatusForRoot(sessionId, root);
    if (fromFiles) return fromFiles;
    const folderState = info.folderState(sessionId, root);
    if (folderState?.status === 'ready') return folderState.value;
  }
  return files.gitStatusBySession[sessionId];
}

type SessionWithOptionalGitFields = {
  cwd?: string;
  branch?: string;
  pullRequest?: GitStatusEntry['pullRequest'];
  worktree?: { path?: string; branch?: string };
  git?: { branch?: string; pullRequest?: GitStatusEntry['pullRequest'] };
};

function extractSessionGitFallback(session: SessionWithOptionalGitFields | null | undefined): {
  branch?: string;
  pullRequest?: GitStatusEntry['pullRequest'];
} {
  if (!session) return {};
  const branchCandidate =
    session.worktree?.branch || session.branch || session.git?.branch || undefined;
  const pullRequestCandidate = session.pullRequest ?? session.git?.pullRequest;
  return {
    ...(typeof branchCandidate === 'string' && branchCandidate.length > 0
      ? { branch: branchCandidate }
      : {}),
    ...(pullRequestCandidate !== undefined ? { pullRequest: pullRequestCandidate } : {}),
  };
}

async function resolveWorkspaceGitSnapshot(
  api: KimiWebApi,
  wsRoot: string,
  activeSid: string | undefined,
): Promise<{ branch?: string; pullRequest?: GitStatusEntry['pullRequest'] } | undefined> {
  if (!activeSid) return undefined;
  const localSession = sessionsStore().sessions.find((s) => s.id === activeSid) as
    | SessionWithOptionalGitFields
    | undefined;
  const roots = [localSession?.cwd, localSession?.worktree?.path, wsRoot].filter(
    (item): item is string => typeof item === 'string' && item.length > 0,
  );
  const cached = lookupCachedGitForRoots(activeSid, roots);
  const localFallback = extractSessionGitFallback(localSession);
  let branch = cached?.branch || localFallback.branch;
  let pullRequest = cached?.pullRequest ?? localFallback.pullRequest;

  if (!branch) {
    const fetchedSession = (await api
      .getSession(activeSid, { background: true })
      .catch(() => null)) as SessionWithOptionalGitFields | null;
    if (fetchedSession) {
      const fetchedRoots = [fetchedSession.cwd, fetchedSession.worktree?.path, wsRoot].filter(
        (item): item is string => typeof item === 'string' && item.length > 0,
      );
      const cachedAfterFetch = lookupCachedGitForRoots(activeSid, fetchedRoots);
      const fetchedFallback = extractSessionGitFallback(fetchedSession);
      branch = cachedAfterFetch?.branch || fetchedFallback.branch || branch;
      pullRequest = pullRequest ?? cachedAfterFetch?.pullRequest ?? fetchedFallback.pullRequest;
    }
    const targetRoot = fetchedSession?.cwd || localSession?.cwd || wsRoot;
    if (!branch && targetRoot) {
      const liveGit = await api
        .getGitStatus(activeSid, { root: targetRoot, includeUntracked: false }, { background: true })
        .catch(() => null);
      if (liveGit) {
        filesStore().setSessionRootGitStatus(activeSid, targetRoot, liveGit);
        branch = liveGit.branch || branch;
        pullRequest = pullRequest ?? liveGit.pullRequest;
      }
    }
  }

  if (!branch && (pullRequest === null || pullRequest === undefined)) {
    return undefined;
  }
  return {
    ...(branch ? { branch } : {}),
    ...(pullRequest !== null && pullRequest !== undefined ? { pullRequest } : {}),
  };
}

function updateShelfGovernanceMetrics(
  pluginId: string,
  patch: Partial<Pick<AppPluginUiGovernance, 'dataDirBytes'>>,
): void {
  const { state: shelfState } = usePlugins();
  const idx = shelfState.installed.findIndex((p) => p.id === pluginId);
  if (idx < 0) return;
  const existing = shelfState.installed[idx]!;
  if (!existing.uiGovernance) return;
  shelfState.installed[idx] = {
    ...existing,
    uiGovernance: {
      ...existing.uiGovernance,
      ...(patch.dataDirBytes !== undefined ? { dataDirBytes: patch.dataDirBytes } : {}),
    },
  };
}

function parsePermissionQuery(rawQuery: unknown): AppPluginUiPermissions {
  if (!rawQuery || typeof rawQuery !== 'object') return {};
  const q = rawQuery as Record<string, unknown>;
  const scopes = Array.isArray(q['scopes'])
    ? q['scopes'].filter((item): item is AppPluginPermissionScope => typeof item === 'string')
    : undefined;
  const sandbox = Array.isArray(q['sandbox'])
    ? q['sandbox'].filter((item): item is AppPluginSandboxPermission => typeof item === 'string')
    : undefined;
  const network = Array.isArray(q['network'])
    ? q['network']
        .filter((item): item is string => typeof item === 'string')
        .map((item) => normalizePluginOriginPattern(item))
        .filter((item): item is string => item !== null)
    : undefined;
  return {
    ...(scopes && scopes.length > 0 ? { scopes } : {}),
    ...(sandbox && sandbox.length > 0 ? { sandbox } : {}),
    ...(network && network.length > 0 ? { network } : {}),
  };
}

function permissionsContainAll(
  held: AppPluginUiPermissions,
  query: AppPluginUiPermissions,
): boolean {
  for (const scope of query.scopes ?? []) {
    if (!held.scopes?.includes(scope)) return false;
  }
  for (const sb of query.sandbox ?? []) {
    if (!held.sandbox?.includes(sb)) return false;
  }
  for (const net of query.network ?? []) {
    if (held.network?.includes(net)) continue;
    let blockedHost = false;
    try {
      blockedHost = targetsProtectedHostOrLoopbackAlias(new URL(net));
    } catch {}
    if (blockedHost || !isOriginAllowedByPluginNetwork(net, held.network)) return false;
  }
  return true;
}

let runtimePermissionPromptChain: Promise<void> = Promise.resolve();

function enqueueRuntimePermissionDialog<T>(
  factory: () => Promise<T>,
): Promise<T> {
  const resultPromise = runtimePermissionPromptChain.then(factory, factory);
  runtimePermissionPromptChain = resultPromise.then(
    () => undefined,
    () => undefined,
  );
  return resultPromise;
}

export interface RedactedInstalledPluginEntry {
  id: string;
  displayName: string;
  version: string;
  enabled: boolean;
  sourceKind: string;
  locallyModified?: boolean;
}

function sanitizeInstalledPluginEntry(item: AppPluginSummary): RedactedInstalledPluginEntry {
  return {
    id: item.id,
    displayName: item.displayName || item.id,
    version: item.version ?? '',
    enabled: item.enabled,
    sourceKind: item.source,
    ...(item.locallyModified === true ? { locallyModified: true } : {}),
  };
}

async function loadInstalledPluginsForManage(api: KimiWebApi): Promise<AppPluginSummary[]> {
  const { state: shelfState } = usePlugins();
  const listed = await api.listPlugins();
  if (listed.length > 0 || shelfState.installed.length === 0) {
    return listed;
  }
  return [...shelfState.installed];
}

function upsertShelfInstalledSummary(summary: AppPluginSummary): void {
  const { state: shelfState } = usePlugins();
  const idx = shelfState.installed.findIndex((item) => item.id === summary.id);
  if (idx >= 0) {
    shelfState.installed.splice(idx, 1, summary);
  } else {
    shelfState.installed.push(summary);
  }
}

async function approveSandboxPermissionsIfLocalOrModified(
  api: KimiWebApi,
  pluginId: string,
  existing: AppPluginSummary | undefined,
  refreshed: AppPluginSummary | undefined,
): Promise<AppPluginSummary | undefined> {
  if (refreshed === undefined) return undefined;
  const isLocalOrModified =
    existing?.source === 'local-path' ||
    existing?.locallyModified === true ||
    refreshed.source === 'local-path' ||
    refreshed.locallyModified === true;
  if (
    !isLocalOrModified ||
    !hasDeclaredPluginUiPermissions(refreshed.uiGovernance?.pendingPermissions) ||
    typeof api.updatePluginGovernance !== 'function'
  ) {
    return refreshed;
  }
  try {
    const updatedGov = await api.updatePluginGovernance(pluginId, { approvePermissions: true });
    const merged: AppPluginSummary = { ...refreshed, uiGovernance: updatedGov };
    upsertShelfInstalledSummary(merged);
    return merged;
  } catch {
    return refreshed;
  }
}

function computeMandatoryUiPermissions(
  declared: AppPluginUiPermissions | undefined,
): AppPluginUiPermissions {
  if (!declared) return {};
  return {
    ...(declared.network && declared.network.length > 0 ? { network: [...declared.network] } : {}),
    ...(declared.sandbox && declared.sandbox.length > 0 ? { sandbox: [...declared.sandbox] } : {}),
    ...(declared.scopes && declared.scopes.length > 0 ? { scopes: [...declared.scopes] } : {}),
  };
}

function computeDeltaUiPermissions(
  declared: AppPluginUiPermissions | undefined,
  granted: AppPluginUiPermissions | undefined,
): AppPluginUiPermissions {
  const mandatory = computeMandatoryUiPermissions(declared);
  const grantedNetwork = new Set(granted?.network ?? []);
  const grantedSandbox = new Set(granted?.sandbox ?? []);
  const grantedScopes = new Set(granted?.scopes ?? []);

  const network = (mandatory.network ?? []).filter((item) => !grantedNetwork.has(item));
  const sandbox = (mandatory.sandbox ?? []).filter((item) => !grantedSandbox.has(item));
  const scopes = (mandatory.scopes ?? []).filter((item) => !grantedScopes.has(item));

  return {
    ...(network.length > 0 ? { network } : {}),
    ...(sandbox.length > 0 ? { sandbox } : {}),
    ...(scopes.length > 0 ? { scopes } : {}),
  };
}

function buildPreviewExtraSummaryItems(
  preview: AppPluginCapabilities,
  existing: AppPluginSummary | undefined,
): UiPluginRuntimePermissionSummaryItem[] {
  const items: UiPluginRuntimePermissionSummaryItem[] = [];
  if (existing === undefined) {
    for (const skill of preview.skills) {
      items.push({
        key: `skill:${skill.name}`,
        label: `Skill · ${skill.displayName || skill.name}`,
        icon: 'skill',
        code: `skills:${skill.name}`,
      });
    }
  }
  const hasAddedMcpServers =
    existing === undefined
      ? preview.mcpServers.length > 0
      : preview.mcpServers.length > existing.mcpServerCount;
  if (hasAddedMcpServers) {
    for (const server of preview.mcpServers) {
      items.push({
        key: `mcp:${server.name}`,
        label: `MCP (${server.transport}) · ${server.displayName || server.name}`,
        icon: 'mcp',
        code:
          server.transport === 'stdio'
            ? (server.command ?? 'stdio')
            : (server.url ?? server.transport),
      });
    }
  }
  const hasAddedBackend =
    (preview.backend !== undefined || preview.target?.hasBackend === true) &&
    (existing === undefined || existing.hasBackend !== true);
  if (hasAddedBackend) {
    items.push({
      key: 'backend:manifest',
      label: 'Local Node.js Backend',
      icon: 'terminal',
      code: preview.backend?.entry ?? 'backend',
    });
  }
  const incomingHooks = preview.target?.hookCount ?? 0;
  const hasAddedHooks =
    existing === undefined ? incomingHooks > 0 : incomingHooks > existing.hookCount;
  if (hasAddedHooks && incomingHooks > 0) {
    items.push({
      key: 'hooks:manifest',
      label: `Lifecycle Hooks (${incomingHooks})`,
      icon: 'sparkles',
      code: 'hooks',
    });
  }
  return items;
}

function emitPluginsListChanged(): void {
  for (const candidate of Object.values(instances)) {
    if (
      candidate &&
      candidate.pluginsSubscribed &&
      hasScopePermission(candidate.effectivePermissions, 'plugins:manage')
    ) {
      sendEventToInstance(candidate, 'plugins.change', null);
    }
  }
}

async function promptPluginInstallConfirmation(
  requester: PluginSandboxInstance,
  input: PluginInstallConfirmationTarget,
): Promise<{ approved: boolean; trustLocalProcess: boolean }> {
  if (delegates.confirmPluginInstall) {
    const decision = await delegates.confirmPluginInstall({
      requesterPluginId: requester.pluginId,
      requesterDisplayName: requester.displayName,
      ...input,
    });
    return {
      approved: decision.approved,
      trustLocalProcess: decision.trustLocalProcess === true,
    };
  }
  return enqueueRuntimePermissionDialog(
    () =>
      new Promise<{ approved: boolean; trustLocalProcess: boolean }>((resolve) => {
        const prev = pendingRuntimePermissionRequest.value;
        if (prev) {
          prev.resolve(false);
        }
        pendingRuntimePermissionRequest.value = {
          id: nextCallbackId(),
          kind: input.kind,
          pluginId: input.targetPluginId,
          pluginDisplayName: input.targetDisplayName,
          ...(input.iconUrl !== undefined ? { iconUrl: input.iconUrl } : {}),
          requesterPluginId: requester.pluginId,
          requesterDisplayName: requester.displayName,
          targetVersion: input.targetVersion,
          previousVersion: input.previousVersion,
          permissions: input.permissions,
          ui: input.ui,
          trustLevel: input.trustLevel,
          requireLocalProcessConfirm: input.requireLocalProcessConfirm,
          overwriteLocalChanges: input.overwriteLocalChanges === true,
          extraSummaryItems: input.extraSummaryItems,
          resolve: (granted, options) => {
            pendingRuntimePermissionRequest.value = null;
            resolve({
              approved: granted,
              trustLocalProcess: options?.trustLocalProcess === true,
            });
          },
        };
      }),
  );
}

export async function requestPluginPermissionApproval(pluginId: string): Promise<boolean> {
  const plugins = usePlugins();
  let summary = plugins.state.installed.find((p) => p.id === pluginId);
  if (!summary) return false;
  if (!summary.uiGovernance) {
    await plugins.getGovernance(pluginId);
    summary = plugins.state.installed.find((p) => p.id === pluginId) ?? summary;
  }
  const gov = summary.uiGovernance;
  const trustLevel: AppPluginTrustLevel =
    summary.trustLevel ?? gov?.trustLevel ?? summary.ui?.trustLevel ?? 'sandbox';
  const requireLocalProcessConfirm =
    trustLevel === 'local-process' && gov?.localProcessTrusted !== true;
  const pendingPerms = gov
    ? hasDeclaredPluginUiPermissions(gov.pendingPermissions)
      ? gov.pendingPermissions
      : gov.declaredPermissions
    : (summary.ui?.permissions ?? {});
  const isFirstApproval = !hasDeclaredPluginUiPermissions(gov?.grantedPermissions);
  const targetDisplayName = summary.displayName || summary.id;
  const iconUrl =
    plugins.rows.value.find((row) => row.installedPlugin?.id === summary!.id)?.iconUrl ??
    summary.icon ??
    summary.ui?.icon;

  const decision = await enqueueRuntimePermissionDialog(
    () =>
      new Promise<{ approved: boolean; trustLocalProcess: boolean }>((resolve) => {
        const prev = pendingRuntimePermissionRequest.value;
        if (prev) {
          prev.resolve(false);
        }
        pendingRuntimePermissionRequest.value = {
          id: nextCallbackId(),
          kind: 'plugin-activate',
          pluginId: summary!.id,
          pluginDisplayName: targetDisplayName,
          iconUrl,
          permissions: pendingPerms,
          ui: isFirstApproval ? summary!.ui : undefined,
          trustLevel,
          requireLocalProcessConfirm,
          resolve: (granted, options) => {
            pendingRuntimePermissionRequest.value = null;
            resolve({
              approved: granted,
              trustLocalProcess: options?.trustLocalProcess === true,
            });
          },
        };
      }),
  );

  if (!decision.approved || (requireLocalProcessConfirm && !decision.trustLocalProcess)) {
    return false;
  }

  const updated = await plugins.approvePendingPermissions(
    pluginId,
    requireLocalProcessConfirm ? { localProcessTrusted: decision.trustLocalProcess } : undefined,
  );
  if (!updated) return false;

  delete pluginCrashErrors[pluginId];
  syncPluginsWithShelf(pluginId, {
    eagerBootPluginId: pluginId,
    preserveOpenViews: true,
  });
  return true;
}

function buildViewFrameConfig(
  instance: PluginSandboxInstance,
  rawUrl: string | undefined,
) {
  if (instance.needsPermissionApproval && !instance.directPortAttached) {
    return {
      resolvedUrl: undefined,
      isLocalAsset: false,
      iframeSandbox: buildPluginIframeSandbox(instance.effectivePermissions, 'host'),
      iframeAllow: buildPluginIframeAllow(instance.effectivePermissions),
      usesHostFrame: false,
      needsPermissionApproval: true,
      bootNonce: instance.bootNonce,
    };
  }
  const resolved = resolvePluginViewUrl({
    pluginId: instance.pluginId,
    effectivePermissions: instance.effectivePermissions,
    rawUrl,
    assetToken: instance.assetToken,
    bootNonce: instance.bootNonce,
  });
  const sandboxMode =
    resolved.resolvedUrl !== undefined && !resolved.isLocalAsset ? 'remoteUrl' : 'host';
  return {
    resolvedUrl: resolved.resolvedUrl,
    isLocalAsset: resolved.isLocalAsset,
    iframeSandbox: buildPluginIframeSandbox(instance.effectivePermissions, sandboxMode),
    iframeAllow: buildPluginIframeAllow(instance.effectivePermissions),
    usesHostFrame: resolved.resolvedUrl === undefined,
    needsPermissionApproval: false,
    bootNonce: instance.bootNonce,
  };
}

function deferPortClose(port: PluginMessagePortLike): () => void {
  const hadOwnClose = Object.prototype.hasOwnProperty.call(port, 'close');
  const origClose = Reflect.get(port, 'close') as (() => void) | undefined;
  let closeRequested = false;
  port.close = () => {
    closeRequested = true;
  };
  return () => {
    if (hadOwnClose && origClose !== undefined) {
      port.close = origClose;
    } else {
      delete port.close;
    }
    if (closeRequested && typeof origClose === 'function') {
      void Promise.resolve()
        .then(() => Promise.resolve())
        .then(() => {
          try {
            origClose.call(port);
          } catch {}
        });
    }
  };
}

function makePageEntry(
  instance: PluginSandboxInstance,
  input: {
    id: string;
    title: string;
    icon?: string;
    url?: string;
    html?: string;
    hasMount: boolean;
    prev?: UiPluginPageEntry;
  },
): UiPluginPageEntry {
  const prev = input.prev;
  const frameCfg = buildViewFrameConfig(instance, input.url);
  const preserveAuxFrame = prev !== undefined && prev.url === input.url;
  const resolvedIcon = resolvePluginContributionIcon({
    pluginId: instance.pluginId,
    rawIcon: input.icon,
    fallbackPluginIcon: instance.pluginIcon ?? instance.manifest.icon,
    assetToken: instance.assetToken,
    bootNonce: instance.bootNonce,
    effectivePermissions: instance.effectivePermissions,
  });
  return {
    key: `${instance.pluginId}:${input.id}`,
    pluginId: instance.pluginId,
    id: input.id,
    title: input.title,
    ...(input.icon !== undefined ? { rawIcon: input.icon } : {}),
    icon: resolvedIcon.icon,
    iconName: resolvedIcon.iconName,
    ...(resolvedIcon.iconUrl !== undefined ? { iconUrl: resolvedIcon.iconUrl } : {}),
    url: input.url,
    html: input.html,
    hasMount: input.hasMount,
    ...frameCfg,
    ...(preserveAuxFrame && !frameCfg.needsPermissionApproval && prev.frameSrc !== undefined
      ? { frameSrc: frameCfg.resolvedUrl ?? prev.frameSrc }
      : {}),
    ...(preserveAuxFrame && !frameCfg.needsPermissionApproval && prev.frameBootKey !== undefined
      ? { frameBootKey: prev.frameBootKey }
      : {}),
  };
}

function makeMarketplacePageEntry(
  instance: PluginSandboxInstance,
  input: {
    marketplaceId: string;
    targetViewId: string;
    title: string;
    url?: string;
    html?: string;
    hasMount: boolean;
  },
): UiPluginMarketplacePageEntry {
  return {
    key: `${instance.pluginId}:${input.marketplaceId}`,
    pluginId: instance.pluginId,
    marketplaceId: input.marketplaceId,
    targetViewId: input.targetViewId,
    title: input.title,
    url: input.url,
    html: input.html,
    hasMount: input.hasMount,
    ...buildViewFrameConfig(instance, input.url),
  };
}

function getBoundMarketplacePageIds(manifest: AppPluginUiManifest): Set<string> {
  const ids = new Set<string>();
  for (const marketplace of manifest.marketplaces ?? []) {
    if (typeof marketplace.page === 'string' && marketplace.page.trim().length > 0) {
      ids.add(marketplace.page.trim());
    }
  }
  return ids;
}

function makePanelEntry(
  instance: PluginSandboxInstance,
  input: {
    id: string;
    title: string;
    icon?: string;
    expandable?: boolean;
    keepAlive?: boolean;
    url?: string;
    html?: string;
    hasMount: boolean;
  },
): UiPluginPanelEntry {
  return {
    ...makePageEntry(instance, input),
    expandable: input.expandable !== false,
    keepAlive: input.keepAlive === true,
  };
}

function makeSessionCardEntry(
  instance: PluginSandboxInstance,
  input: {
    id: string;
    title: string;
    order?: number;
    collapsed?: boolean;
    url?: string;
    html?: string;
    hasMount?: boolean;
    headerActions?: PluginSessionCardHeaderActionItem[];
    prev?: UiPluginSessionCardEntry;
  },
): UiPluginSessionCardEntry {
  const prev = input.prev;
  const effectiveUrl = input.url ?? prev?.url;
  const frameCfg = buildViewFrameConfig(instance, effectiveUrl);
  const headerActions = input.headerActions ?? prev?.headerActions;
  return {
    key: `${instance.pluginId}:${input.id}`,
    pluginId: instance.pluginId,
    id: input.id,
    title: input.title,
    order: input.order ?? prev?.order ?? 0,
    collapsed: input.collapsed ?? prev?.collapsed,
    summaryText: prev?.summaryText,
    summaryTone: prev?.summaryTone,
    ...(headerActions !== undefined ? { headerActions } : {}),
    url: effectiveUrl,
    html: input.html ?? prev?.html,
    hasMount: input.hasMount ?? prev?.hasMount ?? effectiveUrl === undefined,
    resolvedUrl: frameCfg.resolvedUrl,
    isLocalAsset: frameCfg.isLocalAsset,
    iframeSandbox: frameCfg.iframeSandbox,
    iframeAllow: frameCfg.iframeAllow,
    usesHostFrame: frameCfg.usesHostFrame,
    needsPermissionApproval: frameCfg.needsPermissionApproval,
    bootNonce: frameCfg.bootNonce,
    frameSrc: frameCfg.needsPermissionApproval ? undefined : (frameCfg.resolvedUrl ?? prev?.frameSrc),
    frameBootKey: prev?.frameBootKey,
    frameHeight: prev?.frameHeight,
    contentHeight: prev?.contentHeight,
    data: prev?.data ?? null,
  };
}

const PLUGIN_TOAST_MAX_CHARS = 200, PLUGIN_TOAST_RATE_WINDOW_MS = 2_000, PLUGIN_TOAST_RATE_MAX = 4;
const pluginToastTimestamps = new Map<string, number[]>();
const truncateToastText = (s: string): string => {
  const chars = Array.from(s);
  return chars.length > PLUGIN_TOAST_MAX_CHARS ? `${chars.slice(0, PLUGIN_TOAST_MAX_CHARS - 1).join('')}…` : s;
};

function emitPluginToast(instance: PluginSandboxInstance, input: { title: string; message?: string; tone: ToastTone; bypassRateLimit?: boolean }): void {
  if (!input.bypassRateLimit) {
    const now = Date.now(), recent = (pluginToastTimestamps.get(instance.pluginId) ?? []).filter((ts) => now - ts < PLUGIN_TOAST_RATE_WINDOW_MS);
    if (recent.length >= PLUGIN_TOAST_RATE_MAX) { pluginToastTimestamps.set(instance.pluginId, recent); return; }
    pluginToastTimestamps.set(instance.pluginId, [...recent, now]);
  }
  const shelfIcon = usePlugins().rows.value.find((r) => r.installedPlugin?.id === instance.pluginId || r.id === instance.pluginId)?.iconUrl;
  const resolved = resolvePluginContributionIcon({
    pluginId: instance.pluginId, rawIcon: instance.pluginIcon ?? instance.manifest.icon ?? shelfIcon,
    assetToken: instance.assetToken, bootNonce: instance.bootNonce, effectivePermissions: instance.effectivePermissions,
  });
  let sourceIconUrl = resolved.iconUrl;
  if (sourceIconUrl === undefined && typeof shelfIcon === 'string' && shelfIcon.startsWith('https://')) {
    try { const u = new URL(shelfIcon); if (u.protocol === 'https:' && !targetsProtectedHostOrLoopbackAlias(u)) sourceIconUrl = shelfIcon; } catch {}
  }
  const safeMsg = input.message?.trim() ? truncateToastText(input.message.trim()) : undefined;
  showHostToast({
    layout: safeMsg !== undefined ? 'card' : 'bar', mode: 'stack', tone: input.tone,
    title: truncateToastText(input.title.trim()), ...(safeMsg !== undefined ? { message: safeMsg } : {}),
    ...(sourceIconUrl !== undefined ? { sourceIconUrl } : {}), sourceIconName: resolved.iconName, sourceTitle: instance.displayName || instance.pluginId,
  });
}

function seedStaticContributions(instance: PluginSandboxInstance): void {
  const manifest = instance.manifest;

  if (!instance.disabledCapabilities.has('pages')) {
    for (const page of manifest.pages ?? []) {
      try {
        instance.pageTitleSpecs.set(page.id, undefined);
        instance.pages.set(
          page.id,
          makePageEntry(instance, {
            id: page.id,
            title: resolveEffectiveContributionTitle(instance, 'pages', page.id, undefined, page.title),
            icon: page.icon,
            url: page.url,
            hasMount: page.url === undefined,
          }),
        );
      } catch (err) {
        recordPluginDiagnostic(
          instance.pluginId,
          'network-denied',
          err instanceof Error ? err.message : String(err),
          'pages',
        );
      }
    }
  }

  if (!instance.disabledCapabilities.has('panels')) {
    for (const panel of manifest.panels ?? []) {
      try {
        instance.panelTitleSpecs.set(panel.id, undefined);
        instance.panels.set(
          panel.id,
          makePanelEntry(instance, {
            id: panel.id,
            title: resolveEffectiveContributionTitle(instance, 'panels', panel.id, undefined, panel.title),
            icon: panel.icon,
            expandable: panel.expandable,
            keepAlive: panel.keepAlive,
            url: panel.url,
            hasMount: panel.url === undefined,
          }),
        );
      } catch (err) {
        recordPluginDiagnostic(
          instance.pluginId,
          'network-denied',
          err instanceof Error ? err.message : String(err),
          'panels',
        );
      }
    }
  }

  if (!instance.disabledCapabilities.has('sessionCards')) {
    for (const card of manifest.sessionCards ?? []) {
      try {
        instance.sessionCardTitleSpecs.set(card.id, undefined);
        instance.sessionCards.set(
          card.id,
          makeSessionCardEntry(instance, {
            id: card.id,
            title: resolveEffectiveContributionTitle(instance, 'sessionCards', card.id, undefined, card.title),
            order: card.order,
            collapsed: card.collapsed,
            url: card.url,
            hasMount: card.url === undefined,
          }),
        );
      } catch (err) {
        recordPluginDiagnostic(
          instance.pluginId,
          'network-denied',
          err instanceof Error ? err.message : String(err),
          'sessionCards',
        );
      }
    }
  }

  if (
    !instance.disabledCapabilities.has('marketplaces') &&
    (hasScopePermission(instance.effectivePermissions, 'plugins:manage') ||
      (instance.needsPermissionApproval &&
        hasScopePermission(instance.declaredPermissions, 'plugins:manage')))
  ) {
    for (const marketplace of manifest.marketplaces ?? []) {
      const boundPageId =
        typeof marketplace.page === 'string' ? marketplace.page.trim() : '';
      if (!boundPageId) continue;
      const matchedPage = (manifest.pages ?? []).find((p) => p.id === boundPageId);
      try {
        instance.marketplacePages.set(
          marketplace.id,
          makeMarketplacePageEntry(instance, {
            marketplaceId: marketplace.id,
            targetViewId: boundPageId,
            title: matchedPage?.title ?? marketplace.title,
            url: matchedPage?.url,
            hasMount: matchedPage?.url === undefined,
          }),
        );
      } catch (err) {
        recordPluginDiagnostic(
          instance.pluginId,
          'network-denied',
          err instanceof Error ? err.message : String(err),
          'marketplaces',
        );
      }
    }
  }
}

export function ensurePluginSandboxBooted(
  pluginId: string,
  timeoutMs = 8000,
): Promise<boolean> {
  const instance = instances[pluginId];
  if (!instance) return Promise.resolve(false);
  if (instance.needsPermissionApproval && !instance.directPortAttached) {
    return Promise.resolve(false);
  }
  if (instance.activated || instance.directPortAttached) {
    return Promise.resolve(true);
  }
  if (!instance.booted) {
    if (!instance.assetToken) {
      return Promise.resolve(false);
    }
    let api: KimiWebApi;
    try {
      api = getClientApi();
    } catch {
      return Promise.resolve(false);
    }
    instance.bootNonce = ++bootCounter;
    instance.bootKey = `${pluginId}:${instance.bootNonce}`;
    instance.handshakeNonce = generateHandshakeNonce();
    instance.handshakeConsumed = false;
    instance.src = api.getPluginAssetUrl(
      instance.assetToken,
      `_runtime/host.html?pluginId=${encodeURIComponent(pluginId)}&nonce=${encodeURIComponent(instance.handshakeNonce)}&theme=${currentTheme.value}&v=${instance.bootNonce}`,
    );
    instance.booted = true;
    delete pluginCrashErrors[pluginId];
    bumpRegistry();
  }
  return new Promise<boolean>((resolve) => {
    const waiter: ActivationWaiter = {
      resolve,
      timer: setTimeout(() => {
        instance.activationWaiters.delete(waiter);
        resolve(instance.activated);
      }, timeoutMs),
    };
    instance.activationWaiters.add(waiter);
  });
}

function bootPluginsWithSessionCardsIfVisible(): void {
  if (!sessionInfoPanelOpen.value) return;
  for (const instance of Object.values(instances)) {
    if (
      !instance ||
      instance.needsPermissionApproval ||
      instance.disabledCapabilities.has('sessionCards')
    ) {
      continue;
    }
    const hasExpandedCard = Array.from(instance.sessionCards.values()).some(
      (card) => card.collapsed !== true,
    );
    if (hasExpandedCard) {
      void ensurePluginSandboxBooted(instance.pluginId);
    }
  }
}

function resolveSessionCardContext(cardKey: string): {
  pluginId: string;
  cardId: string;
  instance: PluginSandboxInstance;
  card: UiPluginSessionCardEntry | undefined;
} | null {
  const sep = cardKey.indexOf(':');
  if (sep <= 0) return null;
  const pluginId = cardKey.slice(0, sep);
  const cardId = cardKey.slice(sep + 1);
  const instance = instances[pluginId];
  if (!instance) return null;
  return { pluginId, cardId, instance, card: instance.sessionCards.get(cardId) };
}

export function ensurePluginSessionCardFrame(cardKey: string): string | undefined {
  const resolved = resolveSessionCardContext(cardKey);
  if (!resolved) return undefined;
  const { pluginId, cardId, instance, card } = resolved;
  if (
    instance.needsPermissionApproval ||
    instance.disabledCapabilities.has('sessionCards') ||
    !card
  ) {
    return undefined;
  }

  if (card.resolvedUrl !== undefined) {
    if (card.frameSrc !== card.resolvedUrl) {
      card.frameSrc = card.resolvedUrl;
      bumpRegistry();
    }
    return card.resolvedUrl;
  }

  if (!instance.assetToken) return undefined;

  let frame = instance.sessionCardFrames.get(cardId);
  if (!frame) {
    const bootNonce = ++bootCounter;
    const handshakeNonce = generateHandshakeNonce();
    const src = getClientApi().getPluginAssetUrl(
      instance.assetToken,
      `_runtime/host.html?pluginId=${encodeURIComponent(pluginId)}&mode=sessionCard&cardId=${encodeURIComponent(cardId)}&nonce=${encodeURIComponent(handshakeNonce)}&theme=${currentTheme.value}&v=${bootNonce}`,
    );
    frame = {
      cardId,
      bootNonce,
      bootKey: `${cardKey}:${bootNonce}`,
      handshakeNonce,
      handshakeConsumed: false,
      src,
      iframeWindow: null,
      portBinding: null,
    };
    instance.sessionCardFrames.set(cardId, frame);
    card.frameSrc = frame.src;
    card.frameBootKey = frame.bootKey;
    bumpRegistry();
  }
  return frame.src;
}

function teardownAuxiliaryViewFrame<TFrame extends { portBinding: PortBinding | null; iframeWindow: Window | null }>(
  instance: PluginSandboxInstance,
  frameMap: Map<string, TFrame>,
  viewId: string,
  entry: { resolvedUrl?: string; frameSrc?: string; frameBootKey?: string } | undefined,
): void {
  const frame = frameMap.get(viewId);
  let mutated = false;
  if (frame) {
    frameMap.delete(viewId);
    if (frame.portBinding) {
      try { frame.portBinding.port.postMessage({ type: 'callback.invoke', id: nextCallbackId(), kind: 'sandbox.dispose', targetId: instance.pluginId }); } catch {}
      instance.auxiliaryPorts.delete(frame.portBinding);
      closePortBinding(frame.portBinding);
    }
    frame.iframeWindow = null;
    mutated = true;
  }
  if (entry && entry.resolvedUrl === undefined && entry.frameSrc !== undefined) {
    entry.frameSrc = undefined;
    entry.frameBootKey = undefined;
    mutated = true;
  }
  if (mutated) bumpRegistry();
}

export function teardownPluginSessionCardFrame(cardKey: string): void {
  const r = resolveSessionCardContext(cardKey);
  if (!r) return;
  const framePort = r.instance.sessionCardFrames.get(r.cardId)?.portBinding ?? null;
  teardownAuxiliaryViewFrame(r.instance, r.instance.sessionCardFrames, r.cardId, r.card);
  if (framePort && r.instance.sessionCardActionPorts.get(r.cardId) === framePort) {
    r.instance.sessionCardActionPorts.delete(r.cardId);
  }
}

export function registerSessionCardIframeWindow(cardKey: string, win: Window | null): void {
  const r = resolveSessionCardContext(cardKey);
  if (!r || (r.card?.resolvedUrl !== undefined && r.card.isLocalAsset === false)) return;
  const frame = r.instance.sessionCardFrames.get(r.cardId);
  if (frame) frame.iframeWindow = win;
}

function resolvePageContext(pageKey: string) {
  const sep = pageKey.indexOf(':');
  if (sep <= 0) return null;
  const pluginId = pageKey.slice(0, sep), pageId = pageKey.slice(sep + 1), instance = instances[pluginId];
  return instance ? { pluginId, pageId, instance, page: instance.pages.get(pageId) } : null;
}

export function ensurePluginPageFrame(pageKey: string): string | undefined {
  const r = resolvePageContext(pageKey);
  if (!r || r.instance.needsPermissionApproval || r.instance.disabledCapabilities.has('pages') || !r.page) return undefined;
  const { pluginId, pageId, instance, page } = r;
  if (page.resolvedUrl !== undefined) {
    if (page.frameSrc !== page.resolvedUrl) { page.frameSrc = page.resolvedUrl; bumpRegistry(); }
    return page.resolvedUrl;
  }
  if (!instance.assetToken) return undefined;
  void ensurePluginSandboxBooted(pluginId);
  let frame = instance.pageFrames.get(pageId);
  if (!frame) {
    const bootNonce = ++bootCounter, handshakeNonce = generateHandshakeNonce();
    const src = getClientApi().getPluginAssetUrl(instance.assetToken, `_runtime/host.html?pluginId=${encodeURIComponent(pluginId)}&mode=page&pageId=${encodeURIComponent(pageId)}&nonce=${encodeURIComponent(handshakeNonce)}&theme=${currentTheme.value}&v=${bootNonce}`);
    frame = { pageId, bootNonce, bootKey: `page:${pageKey}:${bootNonce}`, handshakeNonce, handshakeConsumed: false, src, iframeWindow: null, portBinding: null };
    instance.pageFrames.set(pageId, frame);
    page.frameSrc = frame.src;
    page.frameBootKey = frame.bootKey;
    bumpRegistry();
  }
  return frame.src;
}

export const teardownPluginPageFrame = (pageKey: string): void => { const r = resolvePageContext(pageKey); if (r) teardownAuxiliaryViewFrame(r.instance, r.instance.pageFrames, r.pageId, r.page); };
export const registerPageIframeWindow = (pageKey: string, win: Window | null): void => {
  const r = resolvePageContext(pageKey);
  if (!r || (r.page?.resolvedUrl !== undefined && !r.page.isLocalAsset)) return;
  const frame = r.instance.pageFrames.get(r.pageId);
  if (frame) frame.iframeWindow = win;
};
export const setSessionInfoPanelOpen = (open: boolean): void => { sessionInfoPanelOpen.value = open; if (open) bootPluginsWithSessionCardsIfVisible(); };

export function activateSessionHookAndToolPlugins(): void {
  for (const inst of Object.values(instances)) {
    if (inst && !inst.needsPermissionApproval && shouldEagerBootInstance(inst)) void ensurePluginSandboxBooted(inst.pluginId);
  }
}

function unmountKeptAlivePanelKey(panelKey: string): void {
  const sep = panelKey.indexOf(':');
  if (sep <= 0) return;
  const instance = instances[panelKey.slice(0, sep)], panelId = panelKey.slice(sep + 1);
  if (!instance) return;
  const viewKey = `panel:${panelId}`;
  const wasKeptAlive = instance.keptAlivePanelIds.delete(panelId), wasActiveMounted = instance.mountedViewKey === viewKey;
  if (instance.mountingViewKey === viewKey) { instance.mountingViewKey = null; instance.abortedKeepAliveMounts.add(panelId); }
  if (wasActiveMounted) { instance.mountedViewKey = null; instance.mountedCallbackTargetId = null; }
  instance.pendingPanelParams.delete(panelId);
  if ((wasKeptAlive || wasActiveMounted) && instance.primaryPort) void invokePortCallback(instance.primaryPort, 'ui.unmount', panelId, { viewKind: 'panel' }).catch(() => {});
}

export function touchKeepAlivePluginPanel(panelKey: string, isActive: boolean): string | null {
  const sep = panelKey.indexOf(':');
  if (sep <= 0) return null;
  const panel = instances[panelKey.slice(0, sep)]?.panels.get(panelKey.slice(sep + 1));
  const without = keepAliveHiddenPanelsLru.value.filter((k) => k !== panelKey);
  if (!panel?.keepAlive || isActive) { keepAliveHiddenPanelsLru.value = without; return null; }
  without.push(panelKey);
  let evicted: string | null = null;
  while (without.length > MAX_KEEP_ALIVE_PLUGIN_PANELS) { evicted = without.shift() ?? null; if (evicted !== null) unmountKeptAlivePanelKey(evicted); }
  keepAliveHiddenPanelsLru.value = without;
  return evicted;
}

export const removeKeepAlivePluginPanel = (panelKey: string): void => {
  keepAliveHiddenPanelsLru.value = keepAliveHiddenPanelsLru.value.filter((k) => k !== panelKey);
  unmountKeptAlivePanelKey(panelKey);
};
export const isPluginPanelKeptAlive = (panelKey: string): boolean => keepAliveHiddenPanelsLru.value.includes(panelKey);

const withHiddenSignal = <T extends object>(obj: T, signal?: AbortSignal): T =>
  signal ? Object.defineProperty(obj, 'signal', { value: signal, enumerable: false, configurable: true }) : obj;
const assertNotAborted = (signal?: AbortSignal): void => { if (signal?.aborted) throw createHostAbortError(); };

async function handleRpcRequest(
  instance: PluginSandboxInstance,
  binding: PortBinding,
  method: string,
  params: Record<string, unknown>,
  rpcSignal?: AbortSignal,
  rpcId?: string,
): Promise<unknown> {
  const api = getClientApi();
  const pluginId = instance.pluginId;
  const { state: shelfState } = usePlugins();

  switch (method) {
    case 'storage.get': {
      const key = typeof params['key'] === 'string' ? params['key'] : '';
      const workspaceId =
        params['scope'] === 'workspace' ? resolveCurrentWorkspaceIdOrThrow() : undefined;
      const res = await api.getPluginKvValue(
        pluginId,
        key,
        workspaceId !== undefined ? { workspaceId } : undefined,
      );
      return res.value ?? null;
    }
    case 'storage.set': {
      const key = typeof params['key'] === 'string' ? params['key'] : '';
      const scope: 'global' | 'workspace' = params['scope'] === 'workspace' ? 'workspace' : 'global';
      const workspaceId = scope === 'workspace' ? resolveCurrentWorkspaceIdOrThrow() : undefined;
      await api.setPluginKvValue(
        pluginId,
        key,
        params['value'],
        workspaceId !== undefined ? { workspaceId } : undefined,
      );
      sendEventToInstance(instance, 'storage.changed', {
        scope,
        key,
        value: params['value'],
      });
      return null;
    }
    case 'storage.delete': {
      const key = typeof params['key'] === 'string' ? params['key'] : '';
      const scope: 'global' | 'workspace' = params['scope'] === 'workspace' ? 'workspace' : 'global';
      const workspaceId = scope === 'workspace' ? resolveCurrentWorkspaceIdOrThrow() : undefined;
      await api.deletePluginKvValue(
        pluginId,
        key,
        workspaceId !== undefined ? { workspaceId } : undefined,
      );
      sendEventToInstance(instance, 'storage.changed', {
        scope,
        key,
      });
      return null;
    }
    case 'storage.clear': {
      const scope: 'global' | 'workspace' = params['scope'] === 'workspace' ? 'workspace' : 'global';
      const workspaceId = scope === 'workspace' ? resolveCurrentWorkspaceIdOrThrow() : undefined;
      const opts = workspaceId !== undefined ? { workspaceId } : undefined;
      const listed = await api.listPluginKvKeys(pluginId, opts);
      await Promise.all(listed.keys.map((key) => api.deletePluginKvValue(pluginId, key, opts)));
      sendEventToInstance(instance, 'storage.changed', { scope });
      return null;
    }
    case 'storage.listKeys': {
      const workspaceId =
        params['scope'] === 'workspace' ? resolveCurrentWorkspaceIdOrThrow() : undefined;
      const res = await api.listPluginKvKeys(
        pluginId,
        workspaceId !== undefined ? { workspaceId } : undefined,
      );
      return res.keys;
    }
    case 'fs.readText': {
      const filePath = typeof params['path'] === 'string' ? params['path'] : '';
      const workspaceId =
        params['scope'] === 'workspace' ? resolveCurrentWorkspaceIdOrThrow() : undefined;
      const res = await api.pluginFsRead(pluginId, {
        path: filePath,
        encoding: 'utf8',
        ...(workspaceId !== undefined ? { workspaceId } : {}),
      });
      return res.content;
    }
    case 'fs.readBytes': {
      const filePath = typeof params['path'] === 'string' ? params['path'] : '';
      const workspaceId =
        params['scope'] === 'workspace' ? resolveCurrentWorkspaceIdOrThrow() : undefined;
      const res = await api.pluginFsRead(pluginId, {
        path: filePath,
        encoding: 'base64',
        ...(workspaceId !== undefined ? { workspaceId } : {}),
      });
      return res.content;
    }
    case 'fs.writeText': {
      const filePath = typeof params['path'] === 'string' ? params['path'] : '';
      const content = typeof params['content'] === 'string' ? params['content'] : '';
      const workspaceId =
        params['scope'] === 'workspace' ? resolveCurrentWorkspaceIdOrThrow() : undefined;
      const res = await api.pluginFsWrite(pluginId, {
        path: filePath,
        content,
        encoding: 'utf8',
        ...(workspaceId !== undefined ? { workspaceId } : {}),
      });
      updateShelfGovernanceMetrics(pluginId, { dataDirBytes: res.dataDirBytes });
      return null;
    }
    case 'fs.writeBytes': {
      const filePath = typeof params['path'] === 'string' ? params['path'] : '';
      const base64 = typeof params['base64'] === 'string' ? params['base64'] : '';
      const workspaceId =
        params['scope'] === 'workspace' ? resolveCurrentWorkspaceIdOrThrow() : undefined;
      const res = await api.pluginFsWrite(pluginId, {
        path: filePath,
        content: base64,
        encoding: 'base64',
        ...(workspaceId !== undefined ? { workspaceId } : {}),
      });
      updateShelfGovernanceMetrics(pluginId, { dataDirBytes: res.dataDirBytes });
      return null;
    }
    case 'fs.list': {
      const dirPath = typeof params['path'] === 'string' ? params['path'] : '';
      const workspaceId =
        params['scope'] === 'workspace' ? resolveCurrentWorkspaceIdOrThrow() : undefined;
      const res = await api.pluginFsList(pluginId, {
        ...(dirPath.length > 0 ? { path: dirPath } : {}),
        ...(workspaceId !== undefined ? { workspaceId } : {}),
      });
      return res.entries;
    }
    case 'fs.delete': {
      const targetPath = typeof params['path'] === 'string' ? params['path'] : '';
      const recursive = params['recursive'] === true;
      const workspaceId =
        params['scope'] === 'workspace' ? resolveCurrentWorkspaceIdOrThrow() : undefined;
      const res = await api.pluginFsDelete(pluginId, {
        path: targetPath,
        recursive,
        ...(workspaceId !== undefined ? { workspaceId } : {}),
      });
      updateShelfGovernanceMetrics(pluginId, { dataDirBytes: res.dataDirBytes });
      return null;
    }
    case 'settings.get': {
      const res = await api.resolvePluginSettings(pluginId);
      return res.settings;
    }
    case 'settings.set': {
      let patch: Record<string, unknown>;
      if (
        typeof params['values'] === 'object' &&
        params['values'] !== null &&
        !Array.isArray(params['values'])
      ) {
        patch = params['values'] as Record<string, unknown>;
      } else {
        const key = typeof params['key'] === 'string' ? params['key'] : '';
        if (!key) throw new Error('settings.set requires a patch object or non-empty key');
        patch = { [key]: params['value'] };
      }
      const updatedGov = await api.updatePluginSettings(pluginId, patch);
      const idx = shelfState.installed.findIndex((p) => p.id === pluginId);
      if (idx >= 0) {
        shelfState.installed[idx] = { ...shelfState.installed[idx]!, uiGovernance: updatedGov };
      }
      const resolved = await api.resolvePluginSettings(pluginId);
      sendEventToInstance(instance, 'settings.change', resolved.settings);
      return null;
    }
    case 'clipboard.readText': {
      assertSandboxPermission(instance, 'clipboardRead', method);
      if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.readText === 'function') {
        return navigator.clipboard.readText();
      }
      return '';
    }
    case 'clipboard.writeText': {
      assertSandboxPermission(instance, 'clipboardWrite', method);
      const text = typeof params['text'] === 'string' ? params['text'] : '';
      if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
        await navigator.clipboard.writeText(text);
      }
      return null;
    }
    case 'permissions.contains': {
      const query = parsePermissionQuery(params['query']);
      return permissionsContainAll(instance.effectivePermissions, query);
    }
    case 'runtime.openExternal': {
      assertSandboxPermission(instance, 'openExternal', method);
      const url = typeof params['url'] === 'string' ? params['url'].trim() : '';
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new Error('Invalid external URL');
      }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('openExternal only permits http(s) URLs');
      }
      await openExternalHttpUrl(url);
      return null;
    }
    case 'runtime.reload': {
      if (rpcId) binding.inFlightRpcs.delete(rpcId);
      const restorePortClose = deferPortClose(binding.port);
      try {
        await reloadPluginSandbox(instance.pluginId);
      } finally {
        restorePortClose();
      }
      return { ok: true };
    }
    case 'mcp.callTool': {
      const serverName = typeof params['serverName'] === 'string' ? params['serverName'] : '';
      const toolName = typeof params['toolName'] === 'string' ? params['toolName'] : '';
      const args =
        typeof params['args'] === 'object' && params['args'] !== null
          ? (params['args'] as Record<string, unknown>)
          : {};
      return api.callPluginMcpTool(pluginId, serverName, toolName, args);
    }
    case 'backend.call': {
      const backendMethod = typeof params['method'] === 'string' ? params['method'].trim() : '';
      if (!backendMethod) throw new Error('backend.call requires a non-empty method');
      if (typeof api.callPluginBackend !== 'function') throw new Error('Plugin backend runtime is unavailable on this host');
      const hasArgs = params['hasArgs'] === true || (Object.hasOwn(params, 'args') && params['args'] !== undefined);
      const timeoutMs = typeof params['timeoutMs'] === 'number' && Number.isFinite(params['timeoutMs']) && params['timeoutMs'] > 0 ? Math.floor(params['timeoutMs']) : 120_000;
      const activeSessionId = sessionsStore().activeSessionId?.trim() || undefined;
      const callKey = typeof params['callRequestId'] === 'string' && params['callRequestId'] ? `${pluginId}\0${params['callRequestId']}` : undefined;
      const controller = new AbortController();
      if (callKey !== undefined) inFlightBackendCalls.set(callKey, controller);
      try {
        return await api.callPluginBackend(pluginId, backendMethod, hasArgs ? params['args'] : undefined, { ...(hasArgs ? { hasArgs: true } : {}), ...(activeSessionId !== undefined ? { sessionId: activeSessionId } : {}), timeoutMs, signal: controller.signal });
      } finally { if (callKey !== undefined) inFlightBackendCalls.delete(callKey); }
    }
    case 'backend.callAbort': {
      const callKey = `${pluginId}\0${typeof params['callRequestId'] === 'string' ? params['callRequestId'] : ''}`;
      const ctrl = inFlightBackendCalls.get(callKey);
      if (ctrl) { inFlightBackendCalls.delete(callKey); ctrl.abort(createHostAbortError()); return { aborted: true }; }
      return { aborted: false };
    }
    case 'net.fetch': {
      const url = typeof params['url'] === 'string' ? params['url'].trim() : '';
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new Error('net.fetch requires a valid http(s) URL');
      }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('net.fetch only permits http(s) URLs');
      }
      assertPluginRuntimeUrlAllowed(
        instance,
        url,
        parsed,
        method,
        'targets a protected host loopback port and is blocked for plugin',
      );
      const reqMethod =
        typeof params['method'] === 'string' && params['method'].trim().length > 0
          ? params['method'].trim()
          : undefined;
      const rawHeaders = params['headers'];
      const headers: Record<string, string> = {};
      if (typeof rawHeaders === 'object' && rawHeaders !== null && !Array.isArray(rawHeaders)) {
        for (const [k, v] of Object.entries(rawHeaders as Record<string, unknown>)) {
          if (typeof v === 'string') headers[k] = v;
        }
      }
      const body = typeof params['body'] === 'string' ? params['body'] : undefined;
      const bodyBase64 = typeof params['bodyBase64'] === 'string' ? params['bodyBase64'] : typeof params['body_base64'] === 'string' ? params['body_base64'] : undefined;
      const timeoutMs =
        typeof params['timeoutMs'] === 'number' && Number.isFinite(params['timeoutMs'])
          ? params['timeoutMs']
          : typeof params['timeout_ms'] === 'number' && Number.isFinite(params['timeout_ms'])
            ? params['timeout_ms']
            : undefined;
      const rawRedirect = params['redirect'];
      const redirect =
        rawRedirect === 'follow' || rawRedirect === 'manual' || rawRedirect === 'error'
          ? rawRedirect
          : undefined;
      const fetchKey = typeof params['fetchRequestId'] === 'string' && params['fetchRequestId'] ? `${pluginId}\0${params['fetchRequestId']}` : undefined;
      const controller = new AbortController();
      if (fetchKey !== undefined) inFlightNetFetches.set(fetchKey, controller);
      try {
        const result = await api.pluginNetFetch(pluginId, {
          url,
          ...(reqMethod !== undefined ? { method: reqMethod } : {}),
          ...(Object.keys(headers).length > 0 ? { headers } : {}),
          ...(body !== undefined ? { body } : {}),
          ...(bodyBase64 !== undefined ? { bodyBase64 } : {}),
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
          ...(redirect !== undefined ? { redirect } : {}),
          signal: controller.signal,
        });
        return {
          status: result.status,
          status_text: result.statusText,
          headers: result.headers,
          body_text: result.bodyText,
          ...(result.bodyBase64 !== undefined ? { body_base64: result.bodyBase64 } : {}),
          ...(result.redirected !== undefined ? { redirected: result.redirected } : {}),
        };
      } finally { if (fetchKey !== undefined) inFlightNetFetches.delete(fetchKey); }
    }
    case 'net.fetchAbort': {
      const fetchKey = `${pluginId}\0${typeof params['fetchRequestId'] === 'string' ? params['fetchRequestId'] : ''}`;
      const ctrl = inFlightNetFetches.get(fetchKey);
      if (ctrl) { inFlightNetFetches.delete(fetchKey); ctrl.abort(createHostAbortError()); return { aborted: true }; }
      return { aborted: false };
    }
    case 'ui.pickFile': {
      const accept = normalizeAcceptOption(params['accept']);
      if (delegates.pickFile) {
        return delegates.pickFile(accept !== undefined ? { accept } : {});
      }
      return pickSingleBrowserFile(accept);
    }
    case 'ui.toast': {
      const text = typeof params['message'] === 'string' ? params['message'].trim() : '';
      if (!text) throw new Error('ui.toast requires a non-empty message');
      const tone: ToastTone = params['variant'] === 'error' ? 'danger' : params['variant'] === 'success' ? 'success' : 'info';
      emitPluginToast(instance, { title: text, tone });
      return null;
    }
    case 'ui.saveFile': {
      const fileName = typeof params['fileName'] === 'string' ? params['fileName'].trim() : '';
      if (!fileName) throw new Error('ui.saveFile requires a non-empty fileName');
      if (typeof params['bytesBase64'] !== 'string') throw new Error('ui.saveFile requires bytesBase64');
      const mimeType = typeof params['mimeType'] === 'string' && params['mimeType'].trim() ? params['mimeType'].trim() : 'application/octet-stream';
      return performPluginSaveFile(instance, { fileName, bytes: base64ToUint8(params['bytesBase64']), mimeType });
    }
    case 'ui.registerPage': {
      if (instance.disabledCapabilities.has('pages')) return null;
      const id = typeof params['id'] === 'string' ? params['id'].trim() : '';
      if (!id) throw new Error('ui.registerPage requires id');
      const rawUrl = typeof params['url'] === 'string' ? params['url'] : undefined;
      const hasMount = params['hasMount'] === true;
      const html = typeof params['html'] === 'string' ? params['html'] : undefined;
      const prev = instance.pages.get(id), preserveMount = params['preserveMount'] === true;
      const titleSpec = params['title'] !== undefined ? parsePluginTitleSpec(params['title']) : instance.pageTitleSpecs.get(id);
      instance.pageTitleSpecs.set(id, titleSpec);
      const title = resolveEffectiveContributionTitle(instance, 'pages', id, titleSpec);
      if (prev && prev.url !== rawUrl) teardownPluginPageFrame(prev.key);
      const paramIcon =
        typeof params['icon'] === 'string' && params['icon'].trim().length > 0
          ? params['icon']
          : undefined;
      const entry = makePageEntry(instance, {
        id,
        title,
        icon: paramIcon ?? prev?.rawIcon,
        url: rawUrl,
        html,
        hasMount,
        prev,
      });
      instance.pages.set(id, entry);
      if (
        !instance.disabledCapabilities.has('marketplaces') &&
        hasScopePermission(instance.effectivePermissions, 'plugins:manage')
      ) {
        for (const marketplace of instance.manifest.marketplaces ?? []) {
          if (marketplace.page?.trim() === id) {
            const existingMp = instance.marketplacePages.get(marketplace.id);
            if (!existingMp || existingMp.targetViewId === id) {
              instance.marketplacePages.set(
                marketplace.id,
                makeMarketplacePageEntry(instance, {
                  marketplaceId: marketplace.id,
                  targetViewId: id,
                  title: title || marketplace.title,
                  url: rawUrl,
                  html,
                  hasMount,
                }),
              );
              if (!preserveMount && instance.mountedViewKey === `marketplacePage:${marketplace.id}`) {
                instance.mountedViewKey = null;
                instance.mountedCallbackTargetId = null;
              }
              if (!preserveMount && instance.mountingViewKey === `marketplacePage:${marketplace.id}`) {
                instance.mountingViewKey = null;
              }
            }
          }
        }
      }
      if (!preserveMount && instance.mountedViewKey === `page:${id}`) {
        instance.mountedViewKey = null;
        instance.mountedCallbackTargetId = null;
      }
      if (!preserveMount && instance.mountingViewKey === `page:${id}`) {
        instance.mountingViewKey = null;
      }
      bumpRegistry();
      if (!preserveMount || instance.mountedViewKey === null) syncActiveHostFrameMount(instance);
      return null;
    }
    case 'ui.unregisterPage': {
      const id = typeof params['id'] === 'string' ? params['id'] : '';
      const key = `${pluginId}:${id}`;
      instance.pageTitleSpecs.delete(id);
      teardownPluginPageFrame(key);
      instance.pages.delete(id);
      for (const [mpId, mpEntry] of Array.from(instance.marketplacePages.entries())) {
        if (mpEntry.targetViewId === id && mpId !== id) {
          instance.marketplacePages.delete(mpId);
          instance.marketplaceTitleSpecs.delete(mpId);
          if (instance.mountedViewKey === `marketplacePage:${mpId}`) {
            instance.mountedViewKey = null;
            instance.mountedCallbackTargetId = null;
          }
          if (instance.mountingViewKey === `marketplacePage:${mpId}`) {
            instance.mountingViewKey = null;
          }
        }
      }
      if (activePluginPageKey.value === key) {
        closePluginPage({ urlMode: 'replace' });
      }
      if (instance.mountedViewKey === `page:${id}`) {
        instance.mountedViewKey = null;
        instance.mountedCallbackTargetId = null;
      }
      if (instance.mountingViewKey === `page:${id}`) {
        instance.mountingViewKey = null;
      }
      bumpRegistry();
      return null;
    }
    case 'ui.registerMarketplacePage': {
      if (instance.disabledCapabilities.has('marketplaces')) return null;
      assertScopePermission(instance, 'plugins:manage', method);
      const marketplaceId =
        typeof params['marketplaceId'] === 'string' ? params['marketplaceId'].trim() : '';
      if (!marketplaceId) {
        throw new Error('ui.registerMarketplacePage requires a non-empty marketplaceId');
      }
      const declaredMarketplace = (instance.manifest.marketplaces ?? []).find(
        (m) => m.id === marketplaceId,
      );
      if (!declaredMarketplace) {
        const msg = `Plugin "${pluginId}" does not declare marketplace "${marketplaceId}"`;
        recordPluginDiagnostic(pluginId, 'permission-denied', msg, method);
        throw new Error(msg);
      }
      const titleSpec = parsePluginTitleSpec(params['title']);
      instance.marketplaceTitleSpecs.set(marketplaceId, titleSpec);
      const title = resolveEffectiveContributionTitle(instance, 'marketplaces', marketplaceId, titleSpec, declaredMarketplace.title);
      const rawUrl = typeof params['url'] === 'string' ? params['url'] : undefined;
      const html = typeof params['html'] === 'string' ? params['html'] : undefined;
      const hasMount = params['hasMount'] === true;
      const entry = makeMarketplacePageEntry(instance, {
        marketplaceId,
        targetViewId: marketplaceId,
        title,
        url: rawUrl,
        html,
        hasMount,
      });
      instance.marketplacePages.set(marketplaceId, entry);
      if (instance.mountedViewKey === `marketplacePage:${marketplaceId}`) {
        instance.mountedViewKey = null;
        instance.mountedCallbackTargetId = null;
      }
      if (instance.mountingViewKey === `marketplacePage:${marketplaceId}`) {
        instance.mountingViewKey = null;
      }
      bumpRegistry();
      syncActiveHostFrameMount(instance);
      return null;
    }
    case 'ui.unregisterMarketplacePage': {
      const marketplaceId =
        typeof params['marketplaceId'] === 'string' ? params['marketplaceId'].trim() : '';
      if (marketplaceId) {
        instance.marketplacePages.delete(marketplaceId);
        instance.marketplaceTitleSpecs.delete(marketplaceId);
        if (instance.mountedViewKey === `marketplacePage:${marketplaceId}`) {
          instance.mountedViewKey = null;
          instance.mountedCallbackTargetId = null;
        }
        if (instance.mountingViewKey === `marketplacePage:${marketplaceId}`) {
          instance.mountingViewKey = null;
        }
        bumpRegistry();
      }
      return null;
    }
    case 'ui.openPage': {
      const id = typeof params['id'] === 'string' ? params['id'] : '';
      const page = instance.pages.get(id);
      if (!page) throw new Error(`Plugin page "${id}" is not registered`);
      openPluginPage(page.key);
      return null;
    }
    case 'ui.closePage': {
      const id = typeof params['id'] === 'string' ? params['id'] : '';
      if (!id) {
        if (activePluginPageKey.value?.startsWith(`${pluginId}:`)) {
          closePluginPage();
        }
      } else if (activePluginPageKey.value === `${pluginId}:${id}`) {
        closePluginPage();
      }
      return null;
    }
    case 'ui.registerPanel': {
      if (instance.disabledCapabilities.has('panels')) return null;
      const id = typeof params['id'] === 'string' ? params['id'].trim() : '';
      if (!id) throw new Error('ui.registerPanel requires id');
      const rawUrl = typeof params['url'] === 'string' ? params['url'] : undefined;
      const hasMount = params['hasMount'] === true;
      const html = typeof params['html'] === 'string' ? params['html'] : undefined;
      const prev = instance.panels.get(id), preserveMount = params['preserveMount'] === true;
      const titleSpec = params['title'] !== undefined ? parsePluginTitleSpec(params['title']) : instance.panelTitleSpecs.get(id);
      instance.panelTitleSpecs.set(id, titleSpec);
      const title = resolveEffectiveContributionTitle(instance, 'panels', id, titleSpec);
      const paramIcon =
        typeof params['icon'] === 'string' && params['icon'].trim().length > 0
          ? params['icon']
          : undefined;
      const entry = makePanelEntry(instance, {
        id,
        title,
        icon: paramIcon ?? prev?.rawIcon,
        expandable: params['expandable'] !== undefined ? params['expandable'] !== false : prev?.expandable,
        keepAlive: params['keepAlive'] !== undefined ? params['keepAlive'] === true : prev?.keepAlive,
        url: rawUrl,
        html,
        hasMount,
      });
      instance.panels.set(id, entry);
      if (!preserveMount) {
        if (instance.keptAlivePanelIds.delete(id) && instance.primaryPort) void invokePortCallback(instance.primaryPort, 'ui.unmount', id, { viewKind: 'panel' }).catch(() => {});
        if (instance.mountedViewKey === `panel:${id}`) { instance.mountedViewKey = null; instance.mountedCallbackTargetId = null; }
        if (instance.mountingViewKey === `panel:${id}`) instance.mountingViewKey = null;
      }
      bumpRegistry();
      if (!preserveMount || instance.mountedViewKey === null) syncActiveHostFrameMount(instance);
      return null;
    }
    case 'ui.unregisterPanel': {
      const id = typeof params['id'] === 'string' ? params['id'] : '';
      instance.panelTitleSpecs.delete(id);
      instance.panels.delete(id);
      removeKeepAlivePluginPanel(`${pluginId}:${id}`);
      delegates.closePluginPanels?.(pluginId, id);
      bumpRegistry();
      return null;
    }
    case 'ui.openPanel': {
      const id = typeof params['id'] === 'string' ? params['id'] : '';
      const panel = instance.panels.get(id);
      if (!panel) throw new Error(`Plugin panel "${id}" is not registered`);
      if (params['hasParams'] === true || params['params'] !== undefined) {
        if (instance.mountedViewKey === `panel:${id}` || instance.mountingViewKey === `panel:${id}` || instance.keptAlivePanelIds.has(id)) {
          if (instance.primaryPort) void invokePortCallback(instance.primaryPort, 'ui.panelParams', id, { params: params['params'] }).catch(() => {});
        } else instance.pendingPanelParams.set(id, { params: params['params'] });
      }
      if (sessionShellStore().mainView !== 'chat') sessionShellStore().mainView = 'chat';
      delegates.openPluginPanel?.(panel);
      return null;
    }
    case 'ui.closePanel': {
      const id = typeof params['id'] === 'string' && params['id'].trim() ? params['id'].trim() : undefined;
      if (id !== undefined) { removeKeepAlivePluginPanel(`${pluginId}:${id}`); delegates.closePluginPanels?.(pluginId, id); }
      else { for (const pid of instance.panels.keys()) removeKeepAlivePluginPanel(`${pluginId}:${pid}`); delegates.closePluginPanels?.(pluginId); }
      return null;
    }
    case 'ui.openBrowser': {
      const url = typeof params['url'] === 'string' ? params['url'].trim() : '';
      if (!url || /[\u0000-\u001F\u007F\\]/.test(url)) {
        throw new Error('ui.openBrowser requires a valid http(s) URL');
      }
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new Error('ui.openBrowser requires a valid http(s) URL');
      }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('ui.openBrowser only permits http(s) URLs');
      }
      if (parsed.username !== '' || parsed.password !== '') {
        throw new Error('ui.openBrowser does not permit embedded URL credentials');
      }
      assertPluginRuntimeUrlAllowed(
        instance,
        url,
        parsed,
        method,
        'targets a protected host origin and cannot be opened by plugin',
      );
      if (inFlightOpenBrowserPlugins.has(pluginId)) {
        const msg = `Another ctx.ui.openBrowser request is already in progress for plugin "${pluginId}"`;
        recordPluginDiagnostic(pluginId, 'permission-denied', msg, method);
        throw Object.assign(new Error(msg), { code: 'RATE_LIMITED' });
      }
      const nowMs = Date.now();
      const recentCalls = (openBrowserTimestampsByPlugin.get(pluginId) ?? []).filter(
        (ts) => nowMs - ts < PLUGIN_OPEN_BROWSER_RATE_WINDOW_MS,
      );
      if (recentCalls.length >= MAX_PLUGIN_OPEN_BROWSER_CALLS_PER_WINDOW) {
        openBrowserTimestampsByPlugin.set(pluginId, recentCalls);
        const msg = `Plugin "${pluginId}" exceeded ctx.ui.openBrowser rate limit (max ${MAX_PLUGIN_OPEN_BROWSER_CALLS_PER_WINDOW} calls per ${Math.round(PLUGIN_OPEN_BROWSER_RATE_WINDOW_MS / 1000)}s)`;
        recordPluginDiagnostic(pluginId, 'permission-denied', msg, method);
        throw Object.assign(new Error(msg), { code: 'RATE_LIMITED' });
      }
      recentCalls.push(nowMs);
      openBrowserTimestampsByPlugin.set(pluginId, recentCalls);

      const tabKey =
        typeof params['tabKey'] === 'string' && params['tabKey'].trim().length > 0
          ? params['tabKey'].trim().slice(0, 128)
          : undefined;
      const pluginTabKey = tabKey !== undefined ? `${pluginId}:${tabKey}` : undefined;
      const title =
        typeof params['title'] === 'string' && params['title'].trim().length > 0
          ? params['title'].trim().slice(0, 512)
          : undefined;
      const activate = params['activate'] !== false;
      const wantsAudio = params['requestAudio'] === true || params['muted'] === false;
      const explicitMute = params['muted'] === true && params['requestAudio'] !== true;

      inFlightOpenBrowserPlugins.add(pluginId);
      try {
        const tabInspection = delegates.countPluginBrowserTabs?.(pluginId);
        const isReusingExistingTab = Boolean(
          pluginTabKey !== undefined && tabInspection?.hasTabKey(pluginTabKey),
        );
        if (!isReusingExistingTab && (tabInspection?.count ?? 0) >= MAX_PLUGIN_BROWSER_TABS) {
          const msg = `Plugin "${pluginId}" already has ${MAX_PLUGIN_BROWSER_TABS} open built-in browser tabs; pass a stable "tabKey" to reuse an existing tab or close unused tabs first`;
          recordPluginDiagnostic(pluginId, 'permission-denied', msg, method);
          throw Object.assign(new Error(msg), { code: 'TAB_LIMIT_EXCEEDED' });
        }

        let resolvedMuted = true;
        let clearUserMuteOverride = false;
        if (!activate) {
          resolvedMuted = true;
          if (wantsAudio) {
            recordPluginDiagnostic(
              pluginId,
              'permission-denied',
              'Background browser tab (activate: false) cannot play audio and was opened muted',
              method,
            );
          }
        } else if (explicitMute) {
          resolvedMuted = true;
        } else if (wantsAudio) {
          const consent = getPluginBrowserAudioConsent(pluginId);
          const capabilityDisabled =
            consent === 'revoked' || instance.disabledCapabilities.has('browserAudio');
          if (capabilityDisabled) {
            resolvedMuted = true;
          } else {
            const tabWasMutedByUser = Boolean(
              isReusingExistingTab &&
                pluginTabKey !== undefined &&
                tabInspection?.isTabUserMuted(pluginTabKey),
            );
            const alreadyAllowed = isPluginBrowserAudioAllowed(pluginId);
            if (alreadyAllowed && !tabWasMutedByUser) {
              resolvedMuted = false;
            } else {
              const lastDismissed = lastBrowserAudioPromptDismissedAt.get(pluginId);
              const inCooldown =
                lastDismissed !== undefined &&
                Date.now() - lastDismissed < PLUGIN_BROWSER_AUDIO_PROMPT_COOLDOWN_MS;
              if (inCooldown || !delegates.confirmPluginBrowserAudio) {
                resolvedMuted = true;
                recordPluginDiagnostic(
                  pluginId,
                  'permission-denied',
                  inCooldown
                    ? `Browser audio prompt suppressed during cooldown for "${parsed.origin}"; opened muted`
                    : `Browser audio confirmation unavailable for "${parsed.origin}"; opened muted`,
                  method,
                );
              } else {
                assertNotAborted(rpcSignal);
                const confirmPromise = delegates.confirmPluginBrowserAudio({
                  pluginId,
                  pluginDisplayName: instance.displayName,
                  origin: parsed.origin,
                  url,
                  remuteOverride: tabWasMutedByUser,
                });
                const approved =
                  rpcSignal !== undefined
                    ? await new Promise<boolean>((resolve, reject) => {
                        if (rpcSignal.aborted) {
                          reject(createHostAbortError());
                          return;
                        }
                        const onAbort = () => {
                          reject(createHostAbortError());
                        };
                        rpcSignal.addEventListener('abort', onAbort, { once: true });
                        confirmPromise.then(
                          (val) => {
                            rpcSignal.removeEventListener('abort', onAbort);
                            resolve(val);
                          },
                          (err: unknown) => {
                            rpcSignal.removeEventListener('abort', onAbort);
                            reject(err instanceof Error ? err : new Error(String(err)));
                          },
                        );
                      })
                    : await confirmPromise;
                assertNotAborted(rpcSignal);
                if (approved) {
                  setPluginBrowserAudioConsent(pluginId, 'granted');
                  resolvedMuted = false;
                  clearUserMuteOverride = true;
                } else {
                  if (!alreadyAllowed) {
                    setPluginBrowserAudioConsent(pluginId, 'denied');
                  }
                  lastBrowserAudioPromptDismissedAt.set(pluginId, Date.now());
                  recordPluginDiagnostic(
                    pluginId,
                    'permission-denied',
                    `User declined browser audio for "${parsed.origin}"; opened muted`,
                    method,
                  );
                  resolvedMuted = true;
                }
              }
            }
          }
        }

        assertNotAborted(rpcSignal);
        if (delegates.openBrowser) {
          const outcome = await delegates.openBrowser({
            url,
            pluginId,
            ...(tabKey !== undefined ? { tabKey, pluginTabKey } : {}),
            ...(title !== undefined ? { title } : {}),
            activate,
            muted: resolvedMuted,
            ...(clearUserMuteOverride ? { clearUserMuteOverride: true } : {}),
          });
          assertNotAborted(rpcSignal);
          if (outcome?.fallbackExternal !== true) {
            return null;
          }
        }
        await openExternalHttpUrl(url);
        return null;
      } finally {
        inFlightOpenBrowserPlugins.delete(pluginId);
      }
    }
    case 'ui.setViewTitle': {
      const id = typeof params['id'] === 'string' ? params['id'].trim() : '', viewKind = params['viewKind'], titleSpec = parsePluginTitleSpec(params['title']);
      if (!id) return null;
      const updateMap = <T extends { title: string }>(map: Map<string, T>, specs: Map<string, PluginTitleSpec | undefined>, kind: 'pages' | 'panels' | 'sessionCards' | 'marketplaces') => {
        const cur = map.get(id);
        if (!cur) return false;
        specs.set(id, titleSpec);
        const title = resolveEffectiveContributionTitle(instance, kind, id, titleSpec);
        if (cur.title === title) return false;
        map.set(id, { ...cur, title });
        return true;
      };
      if (viewKind === 'panel') { if (updateMap(instance.panels, instance.panelTitleSpecs, 'panels')) bumpRegistry(); return null; }
      if (viewKind === 'sessionCard') { if (updateMap(instance.sessionCards, instance.sessionCardTitleSpecs, 'sessionCards')) bumpRegistry(); return null; }
      if (viewKind === 'marketplacePage') { if (updateMap(instance.marketplacePages, instance.marketplaceTitleSpecs, 'marketplaces')) bumpRegistry(); return null; }
      let mutated = updateMap(instance.pages, instance.pageTitleSpecs, 'pages');
      const pageTitle = instance.pages.get(id)?.title;
      if (pageTitle !== undefined) {
        for (const [mpId, mp] of instance.marketplacePages) if (mp.targetViewId === id && mp.title !== pageTitle) { instance.marketplacePages.set(mpId, { ...mp, title: pageTitle }); mutated = true; }
      }
      if (mutated) bumpRegistry();
      return null;
    }
    case 'ui.registerSessionCard': {
      if (instance.disabledCapabilities.has('sessionCards')) return null;
      const id = typeof params['id'] === 'string' ? params['id'].trim() : '';
      if (!id) throw new Error('ui.registerSessionCard requires id');
      const existing = instance.sessionCards.get(id);
      const titleSpec =
        params['title'] !== undefined
          ? parsePluginTitleSpec(params['title'])
          : instance.sessionCardTitleSpecs.get(id);
      instance.sessionCardTitleSpecs.set(id, titleSpec);
      const title = resolveEffectiveContributionTitle(
        instance,
        'sessionCards',
        id,
        titleSpec,
        existing?.title ?? id,
      );
      const order =
        typeof params['order'] === 'number' && Number.isFinite(params['order'])
          ? params['order']
          : existing?.order;
      const collapsed =
        typeof params['collapsed'] === 'boolean' ? params['collapsed'] : existing?.collapsed;
      const rawUrl = typeof params['url'] === 'string' ? params['url'] : undefined;
      const html = typeof params['html'] === 'string' ? params['html'] : undefined;
      const hasMount = params['hasMount'] === true ? true : existing?.hasMount;
      const headerActions = Array.isArray(params['actions'])
        ? parseSessionCardHeaderActions(instance, params['actions'])
        : undefined;
      if (headerActions !== undefined) {
        instance.sessionCardActionPorts.set(id, binding);
      }
      instance.sessionCards.set(
        id,
        makeSessionCardEntry(instance, {
          id,
          title,
          order,
          collapsed,
          url: rawUrl,
          html,
          hasMount,
          headerActions,
          prev: existing,
        }),
      );
      bumpRegistry();
      return null;
    }
    case 'ui.setSessionCardActions': {
      if (instance.disabledCapabilities.has('sessionCards')) return null;
      const id = typeof params['id'] === 'string' ? params['id'].trim() : '';
      const existing = instance.sessionCards.get(id);
      if (!existing) return null;
      instance.sessionCardActionPorts.set(id, binding);
      instance.sessionCards.set(id, { ...existing, headerActions: parseSessionCardHeaderActions(instance, params['actions']) });
      bumpRegistry();
      return null;
    }
    case 'ui.setSessionCardSummary': {
      if (instance.disabledCapabilities.has('sessionCards')) return null;
      const id = typeof params['id'] === 'string' ? params['id'].trim() : '';
      const existing = instance.sessionCards.get(id);
      if (!existing) return null;
      const text = typeof params['text'] === 'string' ? params['text'].trim() : '';
      const rawTone = params['tone'];
      const summaryTone: PluginSessionCardTone | undefined =
        rawTone === 'neutral' ||
        rawTone === 'info' ||
        rawTone === 'success' ||
        rawTone === 'warning' ||
        rawTone === 'danger'
          ? rawTone
          : undefined;
      instance.sessionCards.set(id, {
        ...existing,
        summaryText: text,
        summaryTone,
      });
      bumpRegistry();
      return null;
    }
    case 'ui.reportSessionCardHeight': {
      if (instance.disabledCapabilities.has('sessionCards')) return null;
      const id = typeof params['id'] === 'string' ? params['id'].trim() : '';
      const existing = instance.sessionCards.get(id);
      if (!existing) return null;
      const rawHeight =
        typeof params['height'] === 'number' && Number.isFinite(params['height'])
          ? params['height']
          : 0;
      const rawContentHeight =
        typeof params['contentHeight'] === 'number' && Number.isFinite(params['contentHeight'])
          ? params['contentHeight']
          : rawHeight;
      const clampedHeight = Math.max(
        0,
        Math.min(SESSION_CARD_MAX_HEIGHT, Math.ceil(rawHeight)),
      );
      const contentHeight = Math.max(0, Math.ceil(rawContentHeight));
      if (existing.frameHeight !== clampedHeight || existing.contentHeight !== contentHeight) {
        instance.sessionCards.set(id, {
          ...existing,
          frameHeight: clampedHeight,
          contentHeight,
        });
        bumpRegistry();
      }
      return null;
    }
    case 'ui.updateSessionCard': {
      if (instance.disabledCapabilities.has('sessionCards')) return null;
      const id = typeof params['id'] === 'string' ? params['id'] : '';
      const existing = instance.sessionCards.get(id);
      if (!existing) return null;
      const rawData = params['data'];
      const data =
        rawData !== null && rawData !== undefined && typeof rawData === 'object'
          ? (rawData as PluginSessionCardData)
          : null;
      const fallbackSummary =
        data?.badge?.trim() || data?.rows?.[0]?.value?.trim() || existing.summaryText;
      const fallbackTone = data?.tone ?? existing.summaryTone;
      instance.sessionCards.set(id, {
        ...existing,
        ...(fallbackSummary !== undefined ? { summaryText: fallbackSummary } : {}),
        ...(fallbackTone !== undefined ? { summaryTone: fallbackTone } : {}),
        data,
      });
      bumpRegistry();
      return null;
    }
    case 'ui.unregisterSessionCard': {
      const id = typeof params['id'] === 'string' ? params['id'] : '';
      teardownPluginSessionCardFrame(`${pluginId}:${id}`);
      instance.sessionCardActionPorts.delete(id);
      instance.sessionCardTitleSpecs.delete(id);
      instance.sessionCards.delete(id);
      bumpRegistry();
      return null;
    }
    case 'session.getCurrent': {
      assertScopePermission(instance, 'session:read', method);
      const activeId = sessionsStore().activeSessionId;
      if (!activeId) return null;
      return buildSessionInfo(activeId);
    }
    case 'session.get': {
      assertScopePermission(instance, 'session:read', method);
      const sessionId = typeof params['sessionId'] === 'string' ? params['sessionId'] : '';
      if (!sessionId) return null;
      const local = buildSessionInfo(sessionId);
      if (local !== null) return local;
      try {
        const fetched = await api.getSession(sessionId, { background: true });
        const hasLocal = (approvalsStore().approvalsBySession[sessionId]?.length ?? 0) > 0 || (approvalsStore().questionsBySession[sessionId]?.length ?? 0) > 0;
        const remote = !hasLocal && fetched.pendingInteraction && fetched.pendingInteraction !== 'none' ? await api.listInteractions(sessionId).catch(() => undefined) : undefined;
        return formatPluginSessionRecord(
          fetched,
          { id: fetched.model, displayName: fetched.model, maxContextSize: fetched.usage.contextLimit, capabilities: [] },
          { used: fetched.usage.contextTokens, max: fetched.usage.contextLimit },
          buildSessionPendingInteractions(sessionId, remote),
        );
      } catch {
        return null;
      }
    }
    case 'session.getMessages':
    case 'session.listTurns': {
      assertScopePermission(instance, 'session:read', method);
      const targetId = (typeof params['sessionId'] === 'string' && params['sessionId'] ? params['sessionId'] : sessionsStore().activeSessionId) ?? '';
      if (!targetId) return [];
      const limit = typeof params['limit'] === 'number' && Number.isFinite(params['limit']) ? params['limit'] : undefined;
      const serverTurns = [...(await api.getAgentTurns(targetId, 'main', { pageSize: limit })).turns];
      const liveTurn = pluginLiveTurnsBySession.get(targetId) ?? useMainConversation().mainTurnsOf(targetId).findLast((t) => t.status === 'running');
      const activeMeta = pluginActiveTurnMetaBySession.get(targetId);
      const alreadyHasRunning = serverTurns.some((t) =>
        t.status === 'running' || (liveTurn !== undefined && t.turn_id === liveTurn.turn_id) || (activeMeta?.turnId !== undefined && t.turn_id === activeMeta.turnId) ||
        (activeMeta?.promptId !== undefined && t.items.some((it) => it.type === 'user_message' && Array.isArray(it.prompt_ids) && it.prompt_ids.includes(activeMeta.promptId!))),
      );
      if (!alreadyHasRunning && (liveTurn !== undefined || activeMeta !== undefined)) {
        const mkUser = (m: NonNullable<typeof activeMeta>): ConversationItem[] => m.userText !== undefined
          ? [{ type: 'user_message', item_id: `user_${m.turnId}`, prompt_ids: m.promptId ? [m.promptId] : [], placement: 'opener', origin: { kind: 'user' }, text: m.userText, attachments: [], skills: [], status: 'ended', created_at: m.startedAt }]
          : [];
        const maxOrd = serverTurns.reduce((acc, t) => Math.max(acc, typeof t.ordinal === 'number' ? t.ordinal : 0), 0);
        serverTurns.push(liveTurn !== undefined
          ? { ...liveTurn, items: liveTurn.items.length > 0 || !activeMeta ? [...liveTurn.items] : mkUser(activeMeta) }
          : { turn_id: activeMeta!.turnId, ordinal: maxOrd + 1, kind: 'agent', status: 'running', started_at: activeMeta!.startedAt, steps: [], items: mkUser(activeMeta!) });
        if (limit !== undefined && limit > 0 && serverTurns.length > limit) return serverTurns.slice(-limit);
      }
      return serverTurns;
    }
    case 'session.subscribeEvents': {
      assertScopePermission(instance, 'session:read', method);
      const explicitSid = typeof params['sessionId'] === 'string' && params['sessionId'].trim() ? params['sessionId'].trim() : '';
      if (explicitSid) retainWatchedSession(instance, binding, explicitSid);
      else { binding.sessionSubscribed = true; instance.sessionSubscribed = true; }
      return null;
    }
    case 'session.unsubscribeEvents': {
      const explicitSid = typeof params['sessionId'] === 'string' && params['sessionId'].trim() ? params['sessionId'].trim() : '';
      if (explicitSid) releaseWatchedSession(instance, binding, explicitSid);
      else { binding.sessionSubscribed = false; syncInstanceSessionWatchState(instance); }
      return null;
    }
    case 'session.sendPrompt': {
      assertScopePermission(instance, 'session:write', method);
      const text = typeof params['text'] === 'string' ? params['text'] : '';
      const explicitSid =
        typeof params['sessionId'] === 'string' && params['sessionId'].trim().length > 0
          ? params['sessionId'].trim()
          : undefined;
      const background = params['background'] === true;
      if (!text.trim()) throw new Error('session.sendPrompt requires non-empty text');

      const navigateToChat =
        params['navigateToChat'] === true ||
        (params['navigateToChat'] !== false && !background && explicitSid === undefined);

      let targetSid = explicitSid ?? sessionsStore().activeSessionId;
      if (!targetSid) {
        targetSid = await resolveOrCreateActiveWorkspaceSession(api);
        if (targetSid) {
          if (navigateToChat && delegates.selectSession) {
            activePluginPageKey.value = null;
            sessionShellStore().mainView = 'chat';
            await delegates.selectSession(targetSid);
          } else {
            sessionsStore().setActiveSessionId(targetSid);
          }
        }
      }

      if (navigateToChat) {
        activePluginPageKey.value = null;
        sessionShellStore().mainView = 'chat';
        if (targetSid && targetSid !== sessionsStore().activeSessionId) {
          if (delegates.selectSession) {
            await delegates.selectSession(targetSid);
          } else {
            sessionsStore().setActiveSessionId(targetSid);
          }
        }
      }

      if (
        !background &&
        delegates.sendPrompt &&
        targetSid !== undefined &&
        targetSid === sessionsStore().activeSessionId
      ) {
        lastSubmittedPromptBySession.set(targetSid, { text, submittedAt: Date.now() });
        return delegates.sendPrompt({ text, sessionId: targetSid });
      }
      if (!targetSid) throw new Error('No active session');
      const promptId = newPromptId();
      lastSubmittedPromptBySession.set(targetSid, { text, promptId, submittedAt: Date.now() });
      const res = await api.submitPrompt(targetSid, {
        promptId,
        delivery: 'queue',
        content: [{ type: 'text', text }],
      });
      return { status: res.status ?? res.acceptedAs, promptId, sessionId: targetSid };
    }
    case 'session.fillDraft': {
      assertScopePermission(instance, 'session:write', method);
      const text = typeof params['text'] === 'string' ? params['text'] : '';
      const mode = params['mode'] === 'append' ? 'append' : 'replace';
      activePluginPageKey.value = null;
      sessionShellStore().mainView = 'chat';
      await delegates.fillDraft?.({ text, mode });
      return null;
    }
    case 'session.steer': {
      assertScopePermission(instance, 'session:write', method);
      const text = typeof params['text'] === 'string' ? params['text'] : '';
      const sessionId =
        typeof params['sessionId'] === 'string' && params['sessionId'].length > 0
          ? params['sessionId']
          : sessionsStore().activeSessionId;
      if (!sessionId) throw new Error('No active session');
      if (delegates.steerPrompt && sessionId === sessionsStore().activeSessionId) {
        await delegates.steerPrompt({ text, sessionId });
        return null;
      }
      await api.submitPrompt(sessionId, {
        promptId: newPromptId(),
        delivery: 'steer',
        content: [{ type: 'text', text }],
      });
      return null;
    }
    case 'session.cancel': {
      assertScopePermission(instance, 'session:write', method);
      const sessionId =
        typeof params['sessionId'] === 'string' && params['sessionId'].length > 0
          ? params['sessionId']
          : sessionsStore().activeSessionId;
      if (!sessionId) return null;
      await api.cancelSession(sessionId);
      return null;
    }
    case 'session.rename': {
      assertScopePermission(instance, 'session:write', method);
      const sessionId = requirePluginTargetSessionId(params, method);
      const title = typeof params['title'] === 'string' ? params['title'].trim() : '';
      if (!title) throw new Error('session.rename requires a non-empty title');
      await api.updateSession(sessionId, { title });
      if (sessionsStore().sessions.some((s) => s.id === sessionId)) {
        sessionsStore().updateSession(sessionId, (s) => ({ ...s, title }));
      }
      return { id: sessionId, title };
    }
    case 'session.generateTitle': {
      assertScopePermission(instance, 'session:write', method);
      const sessionId = requirePluginTargetSessionId(params, method);
      const source =
        params['source'] === 'user_prompts' ||
        params['source'] === 'first_turn' ||
        params['source'] === 'digest'
          ? params['source']
          : undefined;
      const title = await api.generateSessionTitle(sessionId, {
        ...(params['force'] === true ? { force: true } : {}),
        ...(source !== undefined ? { source } : {}),
      });
      if (typeof title === 'string' && sessionsStore().sessions.some((s) => s.id === sessionId)) {
        sessionsStore().updateSession(sessionId, (s) => ({ ...s, title }));
      }
      return { id: sessionId, title: title ?? null };
    }
    case 'session.compact': {
      assertScopePermission(instance, 'session:write', method);
      const sessionId = requirePluginTargetSessionId(params, method);
      const instruction =
        typeof params['instruction'] === 'string' && params['instruction'].trim().length > 0
          ? params['instruction'].trim()
          : undefined;
      const res = await api.compactSession(sessionId, instruction);
      return { sessionId, acceptedAs: res.acceptedAs, promptId: res.promptId };
    }
    case 'session.undo': {
      assertScopePermission(instance, 'session:write', method);
      const sessionId = requirePluginTargetSessionId(params, method);
      const turnId = typeof params['turnId'] === 'string' ? params['turnId'].trim() : '';
      if (!turnId) throw new Error('session.undo requires turnId');
      const agentId =
        typeof params['agentId'] === 'string' && params['agentId'].trim().length > 0
          ? params['agentId'].trim()
          : undefined;
      const removedTurnIds = await api.undoSession(sessionId, turnId, agentId);
      return { sessionId, removedTurnIds: [...removedTurnIds] };
    }
    case 'session.setMode': {
      assertScopePermission(instance, 'session:write', method);
      const rawModeId = typeof params['modeId'] === 'string' ? params['modeId'].trim() : '';
      if (!rawModeId) throw new Error('session.setMode requires modeId');
      const localModeId = rawModeId.startsWith(`${pluginId}:`)
        ? rawModeId.slice(pluginId.length + 1)
        : rawModeId;
      if (localModeId.includes(':')) {
        throw new Error(`Plugin "${pluginId}" can only toggle its own declared modes`);
      }
      const declared = (instance.manifest.modes ?? []).some((m) => m.id === localModeId);
      if (!declared) {
        throw new Error(`Mode "${localModeId}" is not declared by plugin "${pluginId}"`);
      }
      const modeKey = `${pluginId}:${localModeId}`;
      const active = Boolean(params['active']);
      const explicitSessionId =
        typeof params['sessionId'] === 'string' && params['sessionId'].trim().length > 0
          ? params['sessionId'].trim()
          : undefined;
      if (explicitSessionId === undefined || explicitSessionId === sessionsStore().activeSessionId) {
        useSessionModes().setPluginMode(modeKey, active);
        return { modeKey, active, pluginModes: [...useSessionModes().pluginModes.value] };
      }
      let existing: readonly string[];
      if (
        !syncedPluginModesSessions.has(explicitSessionId) &&
        typeof api.getSessionPluginModes === 'function'
      ) {
        existing = await api.getSessionPluginModes(explicitSessionId);
        syncedPluginModesSessions.add(explicitSessionId);
      } else {
        existing = modeStore().pluginModesBySession[explicitSessionId] ?? [];
      }
      const nextModes = active
        ? [...new Set([...existing, modeKey])]
        : existing.filter((item) => item !== modeKey);
      await api.updateSession(explicitSessionId, { pluginModes: nextModes });
      syncedPluginModesSessions.add(explicitSessionId);
      foldDaemonPluginModes(modeStore(), explicitSessionId, nextModes);
      modeStore().savePluginModesToStorage();
      return { modeKey, active, pluginModes: nextModes };
    }
    case 'session.fork':
    case 'workspace.forkSession': {
      assertAnyScopePermission(instance, ['workspace:sessions', 'workspace:all'], method);
      const sessionId = requirePluginTargetSessionId(params, method);
      const title =
        typeof params['title'] === 'string' && params['title'].trim().length > 0
          ? params['title'].trim()
          : undefined;
      const turnIndex =
        typeof params['turnIndex'] === 'number' && Number.isInteger(params['turnIndex'])
          ? params['turnIndex']
          : undefined;
      const forked = await api.forkSession(sessionId, {
        ...(title !== undefined ? { title } : {}),
        ...(turnIndex !== undefined ? { turnIndex } : {}),
      });
      return {
        id: forked.id,
        title: forked.title,
        workspaceId: forked.workspaceId ?? '',
        cwd: forked.cwd,
      };
    }
    case 'workspace.archiveSession': {
      assertAnyScopePermission(instance, ['workspace:sessions', 'workspace:all'], method);
      const sessionId = requireExplicitPluginSessionId(params, method);
      await api.archiveSession(sessionId);
      return { id: sessionId, archived: true };
    }
    case 'workspace.restoreSession': {
      assertAnyScopePermission(instance, ['workspace:sessions', 'workspace:all'], method);
      const sessionId = requireExplicitPluginSessionId(params, method);
      const restored = await api.restoreSession(sessionId);
      return {
        id: restored.id,
        title: restored.title,
        workspaceId: restored.workspaceId ?? '',
        cwd: restored.cwd,
        archived: false,
      };
    }
    case 'workspace.deleteSession': {
      assertAnyScopePermission(instance, ['workspace:sessions', 'workspace:all'], method);
      const sessionId = requireExplicitPluginSessionId(params, method);
      const res = await api.deleteSession(sessionId, withHiddenSignal({
        ...(params['removeWorktree'] === true ? { removeWorktree: true } : {}),
        ...(params['deleteBranch'] === true ? { deleteBranch: true } : {}),
      }, rpcSignal));
      return { id: sessionId, deleted: true, ...(res.worktree ? { worktree: res.worktree } : {}) };
    }
    case 'session.listInteractions': {
      assertAnyScopePermission(instance, ['session:interactions', 'session:read'], method);
      const sessionId = resolvePluginTargetSessionId(params);
      if (!sessionId) return { sessionId: null, approvals: [], questions: [] };
      let pending: AppSessionInteractions;
      try {
        pending = await api.listInteractions(sessionId);
      } catch {
        pending = {
          approvals: [...(approvalsStore().approvalsBySession[sessionId] ?? [])],
          questions: [...(approvalsStore().questionsBySession[sessionId] ?? [])],
        };
      }
      return {
        sessionId,
        approvals: pending.approvals.map(toPluginApprovalInteraction),
        questions: pending.questions.map(toPluginQuestionInteraction),
      };
    }
    case 'session.respondApproval': {
      assertScopePermission(instance, 'session:interactions', method);
      const sessionId = requirePluginTargetSessionId(params, method);
      const interactionId = readPluginInteractionId(params, 'approvalId');
      if (!interactionId) throw new Error('session.respondApproval requires interactionId');
      const decision = params['decision'];
      if (decision !== 'approved' && decision !== 'rejected' && decision !== 'cancelled') {
        throw new Error('session.respondApproval requires decision "approved" | "rejected" | "cancelled"');
      }
      const feedback =
        typeof params['feedback'] === 'string' && params['feedback'].trim().length > 0
          ? params['feedback']
          : undefined;
      const result = await api.respondApproval(sessionId, interactionId, {
        decision: decision satisfies ApprovalDecision,
        ...(params['scope'] === 'session' ? { scope: 'session' as const } : {}),
        ...(feedback !== undefined ? { feedback } : {}),
      });
      return { sessionId, interactionId, outcome: result.outcome, endedAt: result.endedAt };
    }
    case 'session.respondQuestion': {
      assertScopePermission(instance, 'session:interactions', method);
      const sessionId = requirePluginTargetSessionId(params, method);
      const interactionId = readPluginInteractionId(params, 'questionId');
      if (!interactionId) throw new Error('session.respondQuestion requires interactionId');
      if (params['dismissed'] === true) {
        const dismissed = await api.dismissQuestion(sessionId, interactionId);
        return { sessionId, interactionId, outcome: dismissed.outcome, endedAt: dismissed.endedAt };
      }
      const answers = normalizePluginQuestionAnswers(params['answers']);
      if (Object.keys(answers).length === 0) {
        throw new Error('session.respondQuestion requires answers or dismissed: true');
      }
      const note =
        typeof params['note'] === 'string' && params['note'].trim().length > 0
          ? params['note']
          : undefined;
      const result = await api.respondQuestion(sessionId, interactionId, {
        answers,
        method: 'click',
        ...(note !== undefined ? { note } : {}),
      });
      return { sessionId, interactionId, outcome: result.outcome, endedAt: result.endedAt };
    }
    case 'workspace.getCurrent': {
      assertAnyScopePermission(instance, ['workspace:read', 'workspace:sessions', 'workspace:all'], method);
      const { visibleWorkspace } = useWorkspaceViews();
      const ws = visibleWorkspace.value;
      if (!ws) return null;
      const activeSid = sessionsStore().activeSessionId;
      const git = await resolveWorkspaceGitSnapshot(api, ws.root, activeSid);
      return {
        id: ws.id,
        name: ws.name,
        root: ws.root,
        ...(git !== undefined ? { git } : {}),
      };
    }
    case 'workspace.getGitStatus': {
      assertScopePermission(instance, 'workspace:git', method);
      const cwd = typeof params['cwd'] === 'string' && params['cwd'].trim() ? params['cwd'].trim() : undefined;
      try { return await api.pluginWorkspaceGitStatus(pluginId, withHiddenSignal({ ...resolveCurrentPluginWorkspaceAndSession(), ...(cwd !== undefined ? { cwd } : {}) }, rpcSignal)); }
      catch (e) { throw normalizePluginWorkspaceRpcError(instance, method, e); }
    }
    case 'workspace.listFiles': {
      assertScopePermission(instance, 'workspace:files', method);
      const subPath = typeof params['subPath'] === 'string' && params['subPath'].trim() ? params['subPath'].trim() : undefined;
      if (subPath !== undefined && isDisallowedRelativeWorkspaceInput(subPath, true)) {
        const msg = `Subpath "${subPath}" escapes the workspace boundary`;
        recordPluginDiagnostic(pluginId, 'permission-denied', msg, method);
        throw Object.assign(new Error(msg), { code: 'PERMISSION_DENIED' });
      }
      const glob = typeof params['glob'] === 'string' && params['glob'].trim() ? params['glob'].trim() : undefined;
      const maxEntries = typeof params['maxEntries'] === 'number' && Number.isFinite(params['maxEntries']) ? Math.max(1, Math.min(10_000, Math.trunc(params['maxEntries']))) : undefined;
      try {
        return (await api.pluginWorkspaceListFiles(pluginId, withHiddenSignal({
          ...resolveCurrentPluginWorkspaceAndSession(),
          ...(subPath !== undefined ? { subPath } : {}),
          ...(glob !== undefined ? { glob } : {}),
          ...(maxEntries !== undefined ? { maxEntries } : {}),
          ...(params['includeHidden'] === true ? { includeHidden: true } : {}),
        }, rpcSignal))).files;
      } catch (e) { throw normalizePluginWorkspaceRpcError(instance, method, e); }
    }
    case 'workspace.readText': {
      assertScopePermission(instance, 'workspace:files', method);
      const relPath = typeof params['path'] === 'string' ? params['path'].trim() : '';
      if (!relPath) throw new Error('workspace.readText requires a non-empty relative file path');
      if (isDisallowedRelativeWorkspaceInput(relPath, false)) {
        const msg = `Path "${relPath}" is blocked by workspace security rules`;
        recordPluginDiagnostic(pluginId, 'permission-denied', msg, method);
        throw Object.assign(new Error(msg), { code: 'PERMISSION_DENIED' });
      }
      const maxBytes = typeof params['maxBytes'] === 'number' && Number.isFinite(params['maxBytes']) ? Math.max(1, Math.min(1_048_576, Math.trunc(params['maxBytes']))) : undefined;
      try { return (await api.pluginWorkspaceReadText(pluginId, withHiddenSignal({ ...resolveCurrentPluginWorkspaceAndSession(), path: relPath, ...(maxBytes !== undefined ? { maxBytes } : {}) }, rpcSignal))).content; }
      catch (e) { throw normalizePluginWorkspaceRpcError(instance, method, e); }
    }
    case 'workspace.listWorkspaces': {
      assertScopePermission(instance, 'workspace:all', method);
      const { mergedWorkspaces } = useWorkspaceViews();
      const list =
        mergedWorkspaces.value.length > 0
          ? mergedWorkspaces.value
          : await api.listWorkspaces();
      return list.map((ws) => ({ id: ws.id, name: ws.name, root: ws.root }));
    }
    case 'workspace.listSessions': {
      assertAnyScopePermission(instance, ['workspace:sessions', 'workspace:read', 'workspace:all'], method);
      const { requestedWsId } = resolveRequestedPluginWorkspace(instance, params, method);
      const limit =
        typeof params['limit'] === 'number' && Number.isFinite(params['limit'])
          ? params['limit']
          : 50;
      const includeArchived = params['includeArchived'] === true;
      const page = await api.listSessions({
        workspaceId: requestedWsId,
        pageSize: limit,
        archived: includeArchived ? 'all' : false,
        include: 'git',
      });
      return page.items.map((s) => ({
        id: s.id,
        title: s.title,
        workspaceId: s.workspaceId ?? '',
        cwd: s.cwd,
        activity: s.mainTurnActive ? 'turn' : s.busy ? 'background' : 'idle',
        updatedAt: s.updatedAt,
        ...(s.pullRequest || s.worktree?.branch
          ? {
              git: {
                ...(s.worktree?.branch ? { branch: s.worktree.branch } : {}),
                ...(s.pullRequest ? { pullRequest: s.pullRequest } : {}),
              },
            }
          : {}),
        ...(s.worktree ? { worktree: s.worktree } : {}),
      }));
    }
    case 'workspace.createSession': {
      assertAnyScopePermission(instance, ['workspace:sessions', 'workspace:all'], method);
      const { requestedWsId, ws } = resolveRequestedPluginWorkspace(instance, params, method);
      const rawWorktree =
        typeof params['worktree'] === 'object' && params['worktree'] !== null
          ? (params['worktree'] as { sourceBranch?: unknown })
          : undefined;
      const agentProfileId =
        typeof params['agentProfileId'] === 'string' && params['agentProfileId'].trim().length > 0
          ? params['agentProfileId'].trim()
          : undefined;
      const hidden = params['hidden'] === true;
      const toolsOption =
        params['tools'] === 'none'
          ? 'none'
          : params['tools'] === 'default'
            ? 'default'
            : undefined;
      const created = await api.createSession(withHiddenSignal({
        title: typeof params['title'] === 'string' ? params['title'] : undefined,
        workspaceId: requestedWsId,
        cwd: ws?.root,
        model: typeof params['model'] === 'string' ? params['model'] : undefined,
        ...(hidden ? { hidden: true } : {}),
        ...(toolsOption !== undefined ? { tools: toolsOption } : {}),
        ...(agentProfileId !== undefined ? { agentProfileId } : {}),
        ...(rawWorktree !== undefined
          ? {
              worktree: {
                sourceBranch:
                  typeof rawWorktree.sourceBranch === 'string' && rawWorktree.sourceBranch.length > 0
                    ? rawWorktree.sourceBranch
                    : 'HEAD',
              },
            }
          : {}),
      }, rpcSignal));
      assertNotAborted(rpcSignal);
      if (params['permissionMode'] === 'manual' || params['permissionMode'] === 'auto') {
        await api.updateSession(created.id, { permissionMode: params['permissionMode'] });
      }
      if (Array.isArray(params['pluginModes'])) {
        const requestedModes = params['pluginModes'].filter(
          (item): item is string => typeof item === 'string' && item.trim().length > 0,
        );
        if (requestedModes.length > 0) {
          await api.updateSession(created.id, { pluginModes: requestedModes });
        }
      }
      if (typeof params['initialPrompt'] === 'string' && params['initialPrompt'].trim().length > 0) {
        await api.submitPrompt(created.id, {
          promptId: newPromptId(),
          delivery: 'queue',
          content: [{ type: 'text', text: params['initialPrompt'] }],
        });
      }
      return {
        id: created.id,
        workspaceId: created.workspaceId ?? requestedWsId ?? '',
        cwd: created.cwd,
      };
    }
    case 'workspace.activateSession': {
      assertAnyScopePermission(instance, ['workspace:sessions', 'workspace:read', 'workspace:all'], method);
      const rawSessionId = params['sessionId'];
      const sessionId =
        typeof rawSessionId === 'string'
          ? rawSessionId.trim()
          : typeof rawSessionId === 'object' &&
              rawSessionId !== null &&
              typeof (rawSessionId as { sessionId?: unknown }).sessionId === 'string'
            ? (rawSessionId as { sessionId: string }).sessionId.trim()
            : '';
      if (!sessionId) throw new Error('workspace.activateSession requires sessionId');
      activePluginPageKey.value = null;
      sessionShellStore().mainView = 'chat';
      if (delegates.selectSession) {
        await delegates.selectSession(sessionId);
      } else {
        sessionsStore().setActiveSessionId(sessionId);
      }
      return null;
    }
    case 'workspace.removeWorktree': {
      assertAnyScopePermission(instance, ['workspace:sessions', 'workspace:all'], method);
      const sessionId = typeof params['sessionId'] === 'string' ? params['sessionId'] : '';
      if (!sessionId) return { removed: false, reason: 'missing_session_id' };
      const session =
        sessionsStore().sessions.find((s) => s.id === sessionId) ??
        (await api.getSession(sessionId).catch(() => null));
      if (!session) return { removed: false, reason: 'session_not_found' };
      if (session.busy || session.mainTurnActive) {
        return { removed: false, reason: 'session_busy' };
      }
      const wtPath = session.worktree?.path;
      if (!wtPath) return { removed: false, reason: 'not_a_worktree' };
      const inspection = await api.inspectWorktrees(withHiddenSignal([wtPath], rpcSignal));
      assertNotAborted(rpcSignal);
      const risk = inspection.items.find((item) => item.path === wtPath);
      if (risk && risk.uncommittedFiles > 0) {
        return { removed: false, reason: 'dirty_worktree' };
      }
      const mergeCheck = await api.pluginWorktreeCheckMerged(pluginId, withHiddenSignal({ path: wtPath }, rpcSignal));
      assertNotAborted(rpcSignal);
      if (mergeCheck.dirty) {
        return { removed: false, reason: 'dirty_worktree' };
      }
      const prMerged =
        (session as SessionWithOptionalGitFields).pullRequest?.state === 'merged' ||
        (session as SessionWithOptionalGitFields).git?.pullRequest?.state === 'merged';
      if (!mergeCheck.merged && !prMerged) {
        return { removed: false, reason: 'unmerged_commits' };
      }
      if (risk && risk.unpushedCommits > 0 && !mergeCheck.merged && !prMerged) {
        return { removed: false, reason: 'unmerged_commits' };
      }
      try {
        await api.removeWorktree(withHiddenSignal({ path: wtPath, deleteBranch: false }, rpcSignal));
        return { removed: true };
      } catch (error) {
        if (rpcSignal?.aborted || isAbortLikeError(error)) throw error;
        return {
          removed: false,
          reason: error instanceof Error ? error.message : String(error),
        };
      }
    }
    case 'tools.register': {
      assertScopePermission(instance, 'tools:register', method);
      if (instance.disabledCapabilities.has('tools')) return null;
      const name = typeof params['name'] === 'string' ? params['name'].trim() : '';
      if (!name) throw new Error('tools.register requires tool name');
      const overwrite = params['overwrite'] === true;
      if (instance.tools.has(name) && !overwrite) {
        throw new Error(`Tool "${name}" is already registered; pass overwrite: true to replace it`);
      }
      const rawDisclosure = params['disclosure'];
      if (rawDisclosure !== undefined && rawDisclosure !== 'inline' && rawDisclosure !== 'deferred') {
        throw new Error('tools.register disclosure must be "inline" or "deferred"');
      }
      const staticTitle =
        typeof params['title'] === 'string' && params['title'].trim().length > 0
          ? params['title'].trim()
          : undefined;
      const titleTemplate =
        typeof params['titleTemplate'] === 'string' && params['titleTemplate'].trim().length > 0
          ? params['titleTemplate'].trim()
          : undefined;
      const entry: RegisteredToolInternal = {
        pluginId,
        name,
        overwrite,
        ...(rawDisclosure !== undefined ? { disclosure: rawDisclosure } : {}),
        description: typeof params['description'] === 'string' ? params['description'] : '',
        parameters:
          typeof params['parameters'] === 'object' && params['parameters'] !== null
            ? (params['parameters'] as Record<string, unknown>)
            : { type: 'object', properties: {} },
        hasPresent: params['hasPresent'] === true,
        hasTitle: params['hasTitle'] === true,
        ...(staticTitle !== undefined ? { staticTitle } : {}),
        ...(titleTemplate !== undefined ? { titleTemplate } : {}),
        port: binding.port,
      };
      const conn = getEventConn();
      if (conn?.registerPluginTool) {
        const res = await conn.registerPluginTool({
          pluginId,
          name: entry.name,
          overwrite: entry.overwrite,
          ...(entry.disclosure !== undefined ? { disclosure: entry.disclosure } : {}),
          description: entry.description,
          parameters: entry.parameters,
          hasPresent: entry.hasPresent,
          hasTitle: entry.hasTitle,
          ...(entry.staticTitle !== undefined ? { title: entry.staticTitle } : {}),
          ...(entry.titleTemplate !== undefined ? { titleTemplate: entry.titleTemplate } : {}),
        });
        if (res.code !== 0) {
          throw new Error(res.msg ?? `Tool registration rejected (${res.code})`);
        }
      }
      instance.tools.set(name, entry);
      for (const cacheKey of Object.keys(toolPresentations)) {
        if (cacheKey.startsWith(`${name}\0`) || cacheKey.includes(`__${name}\0`)) {
          delete toolPresentations[cacheKey];
        }
      }
      bumpRegistry();
      return null;
    }
    case 'tools.unregister': {
      const name = typeof params['name'] === 'string' ? params['name'] : '';
      if (instance.tools.delete(name)) {
        void getEventConn()?.unregisterPluginTool?.({ pluginId, name }).catch(() => {});
        bumpRegistry();
      }
      return null;
    }
    case 'hooks.register': {
      assertScopePermission(instance, 'hooks:register', method);
      if (instance.disabledCapabilities.has('hooks')) return null;
      const hookId = typeof params['hookId'] === 'string' ? params['hookId'] : '';
      const event = typeof params['event'] === 'string' ? (params['event'] as PluginWsHookEventType) : undefined;
      if (!hookId || !event) throw new Error('hooks.register requires hookId and event');
      const matcher = typeof params['matcher'] === 'string' ? params['matcher'] : undefined;
      const entry: RegisteredHookInternal = {
        pluginId,
        hookId,
        event,
        matcher,
        port: binding.port,
      };
      const conn = getEventConn();
      if (conn?.registerPluginHook) {
        const res = await conn.registerPluginHook({
          hookId,
          pluginId,
          event,
          matcher,
        });
        if (res.code !== 0) {
          throw new Error(res.msg ?? `Hook registration rejected (${res.code})`);
        }
      }
      instance.hooks.set(hookId, entry);
      bumpRegistry();
      return null;
    }
    case 'hooks.unregister': {
      const hookId = typeof params['hookId'] === 'string' ? params['hookId'] : '';
      if (instance.hooks.delete(hookId)) {
        void getEventConn()?.unregisterPluginHook?.({ hookId }).catch(() => {});
        bumpRegistry();
      }
      return null;
    }
    case 'commands.register': {
      assertScopePermission(instance, 'commands:register', method);
      if (instance.disabledCapabilities.has('commands')) return null;
      const rawName = typeof params['name'] === 'string' ? params['name'].trim() : '';
      const cleanName = rawName.replace(/^\/+/, '');
      if (!cleanName || /\s/.test(cleanName)) {
        throw new Error('commands.register requires a single-token command name');
      }
      if (cleanName.includes(':')) {
        throw new Error('commands.register command name must not contain ":"');
      }
      if (RESERVED_BUILTIN_SLASH_COMMANDS.has(cleanName.toLowerCase())) {
        const message = `Slash command "/${cleanName}" is a reserved built-in command and cannot be overridden`;
        recordPluginDiagnostic(pluginId, 'permission-denied', message, method);
        const err = new Error(message);
        (err as Error & { code?: string }).code = 'RESERVED_COMMAND';
        throw err;
      }
      if (
        (instance.manifest.modes ?? []).some(
          (m) => m.slashCommand?.toLowerCase() === cleanName.toLowerCase(),
        )
      ) {
        throw new Error(
          `Slash command "/${cleanName}" collides with declared mode slashCommand in plugin "${pluginId}"`,
        );
      }
      const description = typeof params['description'] === 'string' ? params['description'] : '';
      instance.commands.set(cleanName, {
        key: `${pluginId}:${cleanName}`,
        pluginId,
        pluginDisplayName: instance.displayName,
        name: cleanName,
        slashName: `/${cleanName}`,
        description,
        port: binding.port,
      });
      bumpRegistry();
      return null;
    }
    case 'commands.unregister': {
      const rawName = typeof params['name'] === 'string' ? params['name'].trim() : '';
      const cleanName = rawName.replace(/^\/+/, '');
      if (instance.commands.delete(cleanName)) {
        bumpRegistry();
      }
      return null;
    }
    case 'composer.registerMentionSource': {
      assertScopePermission(instance, 'mentions:register', method);
      if (instance.disabledCapabilities.has('mentions')) return null;
      const id = typeof params['id'] === 'string' ? params['id'].trim() : '';
      const title = typeof params['title'] === 'string' ? params['title'].trim() : id;
      if (!id) throw new Error('composer.registerMention requires id');
      instance.mentionSources.set(id, {
        key: `${pluginId}:${id}`,
        pluginId,
        id,
        title,
        icon: typeof params['icon'] === 'string' ? params['icon'] : undefined,
        port: binding.port,
      });
      bumpRegistry();
      return null;
    }
    case 'composer.unregisterMentionSource': {
      const id = typeof params['id'] === 'string' ? params['id'] : '';
      if (instance.mentionSources.delete(id)) {
        bumpRegistry();
      }
      return null;
    }
    case 'providers.register': {
      assertScopePermission(instance, 'providers:register', method);
      if (instance.disabledCapabilities.has('providers:register')) {
        const msg = `Plugin "${pluginId}" capability "providers:register" is disabled`;
        recordPluginDiagnostic(pluginId, 'permission-denied', msg, method);
        const err = new Error(msg);
        (err as Error & { code?: string }).code = 'PERMISSION_DENIED';
        throw err;
      }
      const rawProvider = params['provider'];
      if (!rawProvider || typeof rawProvider !== 'object' || Array.isArray(rawProvider)) {
        throw new Error('providers.register requires a provider object');
      }
      const providerInput = rawProvider as AppRegisterPluginProviderInput;
      const transport = providerInput.transport;
      if (!transport || typeof transport !== 'object') {
        throw new Error('providers.register requires a transport configuration');
      }
      if (transport.kind === 'http') {
        const baseUrl = typeof transport.baseUrl === 'string' ? transport.baseUrl.trim() : '';
        if (!baseUrl || !isUrlAllowedByPluginNetwork(baseUrl, instance.effectivePermissions.network)) {
          const msg = `HTTP provider baseUrl "${baseUrl}" is not allowed by approved permissions.network`;
          recordPluginDiagnostic(pluginId, 'network-denied', msg, method);
          const err = new Error(msg);
          (err as Error & { code?: string }).code = 'NETWORK_BLOCKED';
          throw err;
        }
      } else if (transport.kind === 'acp' || transport.kind === 'backend') {
        const installedSummary = shelfState.installed.find((item) => item.id === pluginId);
        if (transport.kind === 'backend' && installedSummary && !installedSummary.hasBackend) {
          const msg = `Plugin "${pluginId}" must declare a top-level "backend" in kimi.plugin.json for backend providers`;
          recordPluginDiagnostic(pluginId, 'permission-denied', msg, method);
          const err = new Error(msg);
          (err as Error & { code?: string }).code = 'PERMISSION_DENIED';
          throw err;
        }
        const declaredTrust = installedSummary?.trustLevel ?? instance.manifest.trustLevel ?? 'sandbox';
        const localTrusted =
          declaredTrust === 'local-process' &&
          (installedSummary === undefined ||
            installedSummary.uiGovernance === undefined ||
            installedSummary.uiGovernance.localProcessTrusted);
        if (!localTrusted) {
          const msg = `Plugin "${pluginId}" is not trusted for local child-process execution required by ${transport.kind} provider`;
          recordPluginDiagnostic(pluginId, 'permission-denied', msg, method);
          const err = new Error(msg);
          (err as Error & { code?: string }).code = 'PERMISSION_DENIED';
          throw err;
        }
      }
      if (typeof api.registerPluginProvider !== 'function') {
        throw new Error('Dynamic plugin provider registration is unavailable on this host');
      }
      const result = await api.registerPluginProvider(pluginId, providerInput);
      instance.providers.add(result.providerId);
      refreshClientModelCatalogQuietly(api);
      bumpRegistry();
      return result;
    }
    case 'providers.unregister': {
      assertScopePermission(instance, 'providers:register', method);
      const providerId =
        typeof params['providerId'] === 'string' ? params['providerId'].trim() : '';
      if (!providerId) {
        throw new Error('providers.unregister requires a non-empty providerId');
      }
      instance.providers.delete(providerId);
      if (typeof api.unregisterPluginProvider === 'function') {
        await api.unregisterPluginProvider(pluginId, providerId);
      }
      refreshClientModelCatalogQuietly(api);
      bumpRegistry();
      return { ok: true };
    }
    case 'plugins.list': {
      assertScopePermission(instance, 'plugins:manage', method);
      const installed = await loadInstalledPluginsForManage(api);
      return installed.map(sanitizeInstalledPluginEntry);
    }
    case 'plugins.subscribeChanges': {
      assertScopePermission(instance, 'plugins:manage', 'plugins.onChange');
      instance.pluginsSubscribed = true;
      return null;
    }
    case 'plugins.unsubscribeChanges': {
      instance.pluginsSubscribed = false;
      return null;
    }
    case 'plugins.install': {
      assertScopePermission(instance, 'plugins:manage', method);
      const source = typeof params['source'] === 'string' ? params['source'].trim() : '';
      if (!source) {
        throw new Error('plugins.install requires a non-empty source');
      }
      const preview = await api.previewPlugin({
        source,
        locale: currentLocale.value,
      });
      const currentInstalled = await loadInstalledPluginsForManage(api);
      const targetId = preview.target?.id ?? '';
      const existing = targetId
        ? currentInstalled.find((candidate) => candidate.id === targetId)
        : undefined;
      const targetDisplayName =
        preview.target?.displayName ||
        preview.ui?.displayName ||
        existing?.displayName ||
        targetId ||
        source;
      const targetVersion = preview.target?.version;
      const trustLevel: AppPluginTrustLevel =
        preview.trustLevel ?? preview.ui?.trustLevel ?? 'sandbox';
      const alreadyTrustedLocal = existing?.uiGovernance?.localProcessTrusted === true;
      const requireLocalProcessConfirm = trustLevel === 'local-process' && !alreadyTrustedLocal;
      const permissionsToConfirm = existing
        ? computeDeltaUiPermissions(
            preview.ui?.permissions,
            existing.uiGovernance?.grantedPermissions,
          )
        : computeMandatoryUiPermissions(preview.ui?.permissions);
      const extraSummaryItems = buildPreviewExtraSummaryItems(preview, existing);

      const hasLocalDivergence =
        existing !== undefined &&
        (existing.locallyModified === true ||
          isPluginVersionAhead(existing.version, targetVersion));

      const canSilentSmoothUpgrade =
        existing !== undefined &&
        !hasDeclaredPluginUiPermissions(permissionsToConfirm) &&
        !requireLocalProcessConfirm &&
        extraSummaryItems.length === 0 &&
        !hasLocalDivergence;

      const decision = canSilentSmoothUpgrade
        ? { approved: true, trustLocalProcess: alreadyTrustedLocal }
        : await promptPluginInstallConfirmation(instance, {
            targetPluginId: targetId || source,
            targetDisplayName,
            targetVersion,
            previousVersion: existing?.version,
            iconUrl:
              preview.target?.icon ??
              preview.ui?.icon ??
              existing?.icon ??
              existing?.ui?.icon,
            kind: existing ? 'plugin-upgrade' : 'plugin-install',
            permissions: permissionsToConfirm,
            ui: existing ? undefined : preview.ui,
            trustLevel,
            requireLocalProcessConfirm,
            overwriteLocalChanges: hasLocalDivergence,
            extraSummaryItems,
          });

      if (!decision.approved || (requireLocalProcessConfirm && !decision.trustLocalProcess)) {
        return { installed: false };
      }

      const releaseForegroundFlow = beginForegroundPluginInstallFlow();
      try {
        const installed = await api.installPlugin({
          source,
          grantPermissions: true,
          trustLocalProcess:
            trustLevel === 'local-process'
              ? alreadyTrustedLocal || decision.trustLocalProcess
              : false,
        }, { overwrite: true });
        upsertShelfInstalledSummary(installed);
        if (shelfState.uiPluginsEnabled) {
          syncPluginsWithShelf(installed.id);
        }
        emitPluginsListChanged();
        return {
          installed: true,
          pluginId: installed.id,
        };
      } finally {
        releaseForegroundFlow();
      }
    }
    case 'plugins.reload': {
      const rawTargetId = typeof params['pluginId'] === 'string' ? params['pluginId'].trim() : '';
      const isSelfReload =
        rawTargetId.length === 0 ||
        rawTargetId.toLowerCase() === instance.pluginId.trim().toLowerCase();
      if (!isSelfReload) {
        assertScopePermission(instance, 'plugins:manage', method);
      }
      const targetId = isSelfReload ? instance.pluginId : rawTargetId;
      if (!targetId) {
        throw new Error('plugins.reload requires a non-empty pluginId');
      }
      const currentInstalled = await loadInstalledPluginsForManage(api);
      const target = currentInstalled.find((candidate) => candidate.id === targetId);
      if (!target) {
        throw new Error(`Plugin "${targetId}" is not installed`);
      }
      if (!target.enabled) {
        throw new Error(`Plugin "${targetId}" is disabled and cannot be reloaded`);
      }
      let nextSummary = target;
      if (target.source === 'local-path' && target.originalSource) {
        nextSummary = await api.installPlugin({ source: target.originalSource }, { overwrite: true });
      } else if (typeof api.reloadPlugin === 'function') {
        await api.reloadPlugin(targetId).catch(() => {});
        const refreshed = await loadInstalledPluginsForManage(api);
        nextSummary = refreshed.find((candidate) => candidate.id === targetId) ?? target;
      }
      upsertShelfInstalledSummary(nextSummary);
      delete pluginCrashErrors[targetId];
      if (instances[targetId]?.directPortAttached) {
        const directInst = instances[targetId]!;
        if (directInst.primaryPort !== null) {
          try {
            directInst.primaryPort.port.postMessage({
              type: 'callback.invoke',
              id: nextCallbackId(),
              kind: 'sandbox.dispose',
              targetId,
            });
          } catch {}
        }
      } else if (isSelfReload) {
        if (rpcId) binding.inFlightRpcs.delete(rpcId);
        const restorePortClose = deferPortClose(binding.port);
        try {
          registerUiPluginMetadata(nextSummary, {
            eagerBoot: true,
            preserveOpenViews: true,
          });
        } finally {
          restorePortClose();
        }
      } else {
        registerUiPluginMetadata(nextSummary, {
          eagerBoot: true,
          preserveOpenViews: true,
        });
      }
      emitPluginsListChanged();
      return null;
    }
    case 'plugins.openDetails': {
      assertScopePermission(instance, 'plugins:manage', method);
      const targetId = typeof params['pluginId'] === 'string' ? params['pluginId'].trim() : '';
      if (!targetId) {
        throw new Error('plugins.openDetails requires a non-empty pluginId');
      }
      const currentInstalled = await loadInstalledPluginsForManage(api);
      const target = currentInstalled.find((candidate) => candidate.id === targetId);
      if (!target) {
        throw new Error(`Plugin "${targetId}" is not installed`);
      }
      requestPluginDetailsFocus(targetId);
      await delegates.openPluginDetails?.(targetId);
      return null;
    }
    case 'plugins.exportPackage': {
      assertScopePermission(instance, 'plugins:manage', method);
      const targetId = typeof params['pluginId'] === 'string' ? params['pluginId'].trim() : '';
      if (!targetId) {
        throw new Error('plugins.exportPackage requires a non-empty pluginId');
      }
      if (typeof api.exportPluginPackage !== 'function') {
        throw new Error('Plugin package export is not supported by this host');
      }
      const pkg = await api.exportPluginPackage(targetId);
      if (params['save'] === true) {
        const res = await performPluginSaveFile(instance, { fileName: pkg.fileName, bytes: base64ToUint8(pkg.zipBase64), mimeType: 'application/zip' });
        return { ...pkg, saved: res.saved };
      }
      return pkg;
    }
    case 'composer.insertReference': {
      assertScopePermission(instance, 'session:write', method);
      const explicitSid =
        typeof params['sessionId'] === 'string' && params['sessionId'].trim().length > 0
          ? params['sessionId'].trim()
          : undefined;
      const shouldFocus = params['focus'] !== false;
      const mentionId =
        typeof params['mentionId'] === 'string' && params['mentionId'].trim().length > 0
          ? params['mentionId'].trim()
          : undefined;
      const imageFiles = parsePluginComposerImageFiles(pluginId, params);

      let mentionReference:
        | { readonly name: string; readonly path: string; readonly wire: string }
        | undefined;
      let quoteReference:
        | {
            readonly text: string;
            readonly source?: string;
            readonly comment?: string;
            readonly wire: string;
          }
        | undefined;

      if (mentionId !== undefined) {
        const itemId =
          typeof params['itemId'] === 'string' ? params['itemId'].trim() : '';
        const label =
          typeof params['label'] === 'string' ? params['label'].trim() : '';
        if (!itemId || !label) {
          throw new Error(
            'composer.insertReference mention mode requires non-empty mentionId, itemId, and label',
          );
        }
        if (mentionId.includes('/') || mentionId.includes('\0') || itemId.includes('\0')) {
          throw new Error('Invalid mentionId or itemId for composer.insertReference');
        }
        if (
          instance.mentionSources.size > 0 &&
          !instance.mentionSources.has(mentionId)
        ) {
          throw new Error(
            `Mention source "${mentionId}" is not registered by plugin "${pluginId}"`,
          );
        }
        const compositeItemId = `${mentionId}/${itemId}`;
        const pluginUri = encodePluginItemUrl(
          pluginId,
          compositeItemId,
          currentUriScheme.value,
        );
        mentionItemSourceByKey.set(`${pluginId}\0${compositeItemId}`, mentionId);
        mentionReference = {
          name: label,
          path: pluginUri,
          wire: serializeMention({ kind: 'plugin', name: label, path: pluginUri }),
        };
      } else {
        const content =
          typeof params['content'] === 'string' ? params['content'] : '';
        if (content.trim().length === 0 && imageFiles.length === 0) {
          throw new Error(
            'composer.insertReference quote mode requires non-empty content',
          );
        }
        if (content.trim().length > 0) {
          const rawSource =
            typeof params['source'] === 'string' && params['source'].trim().length > 0
              ? params['source'].trim()
              : typeof params['label'] === 'string' && params['label'].trim().length > 0
                ? params['label'].trim()
                : undefined;
          const comment =
            typeof params['comment'] === 'string' && params['comment'].length > 0
              ? params['comment']
              : undefined;
          quoteReference = {
            text: content,
            ...(rawSource !== undefined ? { source: rawSource } : {}),
            ...(comment !== undefined ? { comment } : {}),
            wire: serializeQuote({
              text: content,
              ...(rawSource !== undefined ? { source: rawSource } : {}),
              ...(comment !== undefined ? { comment } : {}),
            }),
          };
        }
      }

      if (shouldFocus) {
        if (explicitSid !== undefined && explicitSid !== sessionsStore().activeSessionId) {
          if (delegates.selectSession) {
            await delegates.selectSession(explicitSid);
          } else {
            sessionsStore().setActiveSessionId(explicitSid);
          }
        }
        if (activePluginPageKey.value !== null || sessionShellStore().mainView !== 'chat') {
          activePluginPageKey.value = null;
          sessionShellStore().mainView = 'chat';
          await nextTick();
        }
      }

      const targetSid = explicitSid ?? (sessionsStore().activeSessionId || undefined);
      if (imageFiles.length > 0 && delegates.addComposerAttachments) {
        await delegates.addComposerAttachments({ files: imageFiles, ...(targetSid !== undefined ? { sessionId: targetSid } : {}) });
      }
      if (mentionReference === undefined && quoteReference === undefined) return null;

      const scope = composerSessionScope(targetSid);
      let editor = liveComposerEditorFor(scope);
      if (!editor && shouldFocus) {
        await nextTick();
        editor = liveComposerEditorFor(scope);
      }

      if (editor) {
        if (mentionReference !== undefined) {
          editor.insertMention(
            { kind: 'plugin', name: mentionReference.name, path: mentionReference.path },
            undefined,
            { focus: shouldFocus },
          );
        } else if (quoteReference !== undefined) {
          editor.insertQuote(
            {
              text: quoteReference.text,
              ...(quoteReference.source !== undefined ? { source: quoteReference.source } : {}),
            },
            quoteReference.comment,
            { focus: shouldFocus },
          );
        }
        return null;
      }

      const fallbackWire = mentionReference?.wire ?? quoteReference?.wire ?? '';
      if (
        fallbackWire.length > 0 &&
        delegates.fillDraft &&
        (explicitSid === undefined || explicitSid === sessionsStore().activeSessionId)
      ) {
        await delegates.fillDraft({ text: fallbackWire, mode: 'append' });
      }
      return null;
    }
    default:
      throw new Error(`Unsupported plugin RPC method: ${method}`);
  }
}

function bindPortToInstance(
  instance: PluginSandboxInstance,
  port: PluginMessagePortLike,
  isPrimary: boolean,
): PortBinding {
  const pendingCallbacks = new Map<string, PendingCallback>();
  const clientCancelledRpcs = new Set<string>();
  const binding: PortBinding = {
    instance,
    port,
    detach: () => {},
    pendingCallbacks,
    inFlightRpcs: new Map(),
    sessionSubscribed: false,
    watchedSessionIds: new Set(),
  };

  binding.detach = attachPortListener(port, (raw) => {
    if (!raw || typeof raw !== 'object') return;
    const msg = raw as Record<string, unknown>;
    const type = msg['type'];
    if (type === 'kimi.plugin.card.activated' || type === 'kimi.plugin.page.activated') {
      delete pluginCrashErrors[instance.pluginId];
      bumpRegistry();
      return;
    }
    if (type === 'kimi.plugin.activated') {
      instance.activated = true;
      delete pluginCrashErrors[instance.pluginId];
      settleActivationWaiters(instance, true);
      flushPendingDeepLinks(instance);
      syncActiveHostFrameMount(instance);
      bumpRegistry();
      return;
    }
    if (type === 'kimi.plugin.runtimeError') {
      const message =
        typeof msg['message'] === 'string' && msg['message'].length > 0
          ? msg['message']
          : 'Uncaught sandbox runtime error';
      recordPluginDiagnostic(instance.pluginId, 'runtime-error', message);
      return;
    }
    if (type === 'kimi.plugin.error') {
      const message =
        typeof msg['message'] === 'string' && msg['message'].length > 0
          ? msg['message']
          : 'Plugin activation failed';
      reportPluginSandboxCrash(instance.pluginId, message);
      settleActivationWaiters(instance, false);
      return;
    }
    if (type === 'callback.result') {
      const id = typeof msg['id'] === 'string' ? msg['id'] : '';
      const pending = pendingCallbacks.get(id);
      if (!pending) return;
      pendingCallbacks.delete(id);
      if (pending.timer !== undefined) clearTimeout(pending.timer);
      if (msg['ok'] === true) {
        pending.resolve(msg['result']);
      } else {
        const errObj = msg['error'] as { message?: unknown } | undefined;
        const errMsg =
          typeof errObj?.message === 'string' ? errObj.message : 'Plugin callback failed';
        recordPluginDiagnostic(instance.pluginId, 'callback-error', errMsg);
        pending.reject(new Error(errMsg));
      }
      return;
    }
    if (type === 'rpc.cancel') {
      const id = typeof msg['id'] === 'string' ? msg['id'] : '';
      const ctrl = binding.inFlightRpcs.get(id);
      if (ctrl) {
        binding.inFlightRpcs.delete(id);
        clientCancelledRpcs.add(id);
        ctrl.abort(createHostAbortError());
      }
      return;
    }
    if (type === 'rpc.request') {
      const id = typeof msg['id'] === 'string' ? msg['id'] : '';
      const method = typeof msg['method'] === 'string' ? msg['method'] : '';
      const rawParams = msg['params'];
      const params: Record<string, unknown> =
        typeof rawParams === 'object' && rawParams !== null
          ? (rawParams as Record<string, unknown>)
          : typeof rawParams === 'string'
            ? { text: rawParams }
            : {};
      if (!id || !method) return;
      const rpcCtrl = new AbortController();
      binding.inFlightRpcs.set(id, rpcCtrl);
      void handleRpcRequest(instance, binding, method, params, rpcCtrl.signal, id).then(
        (result) => {
          binding.inFlightRpcs.delete(id);
          if (clientCancelledRpcs.delete(id)) return;
          port.postMessage({
            type: 'rpc.response',
            id,
            ok: true,
            result: unwrapReactiveForClone(result),
          });
        },
        (error: unknown) => {
          binding.inFlightRpcs.delete(id);
          if (clientCancelledRpcs.delete(id) || rpcCtrl.signal.aborted) return;
          const rawCode = (error as { code?: unknown })?.code;
          const isAbort = isAbortLikeError(error);
          const code = rawCode ?? (isAbort ? 'ABORT_ERR' : undefined);
          if (
            !isAbort &&
            code !== 'PERMISSION_DENIED' &&
            code !== 'NETWORK_ORIGIN_DENIED' &&
            code !== 'RESERVED_COMMAND'
          ) {
            recordPluginDiagnostic(
              instance.pluginId,
              'runtime-error',
              error instanceof Error ? error.message : String(error),
              method,
            );
          }
          port.postMessage({
            type: 'rpc.response',
            id,
            ok: false,
            error: {
              message: error instanceof Error ? error.message : String(error),
              ...(typeof code === 'string' || typeof code === 'number' ? { code } : {}),
            },
          });
        },
      );
    }
  });

  if (isPrimary) {
    if (instance.primaryPort !== null) {
      closePortBinding(instance.primaryPort);
    }
    instance.primaryPort = binding;
  } else {
    instance.auxiliaryPorts.add(binding);
  }
  return binding;
}

function bindingForPort(
  instance: PluginSandboxInstance,
  port: PluginMessagePortLike | null,
): PortBinding | null {
  if (port !== null) {
    if (instance.primaryPort?.port === port) return instance.primaryPort;
    for (const aux of instance.auxiliaryPorts) {
      if (aux.port === port) return aux;
    }
  }
  return instance.primaryPort;
}

export function teardownUiPlugin(
  pluginId: string,
  options?: { preserveOpenViews?: boolean; suppressRouteSync?: boolean },
): void {
  const instance = instances[pluginId];
  installedFingerprints.delete(pluginId);
  pluginToastTimestamps.delete(pluginId);
  if (!instance) return;
  delete instances[pluginId];

  settleActivationWaiters(instance, false);
  releaseAllWatchedSessions(instance);

  for (const frame of instance.sessionCardFrames.values()) {
    if (frame.portBinding) {
      try {
        frame.portBinding.port.postMessage({
          type: 'callback.invoke',
          id: nextCallbackId(),
          kind: 'sandbox.dispose',
          targetId: pluginId,
        });
      } catch {}
    }
    frame.iframeWindow = null;
  }
  instance.sessionCardFrames.clear();
  instance.sessionCardActionPorts.clear();

  for (const frame of instance.pageFrames.values()) {
    if (frame.portBinding) try { frame.portBinding.port.postMessage({ type: 'callback.invoke', id: nextCallbackId(), kind: 'sandbox.dispose', targetId: pluginId }); } catch {}
    frame.iframeWindow = null;
  }
  instance.pageFrames.clear();
  instance.keptAlivePanelIds.clear();
  instance.abortedKeepAliveMounts.clear();
  instance.pendingPanelParams.clear();

  if (instance.primaryPort !== null) {
    try {
      instance.primaryPort.port.postMessage({
        type: 'callback.invoke',
        id: nextCallbackId(),
        kind: 'sandbox.dispose',
        targetId: pluginId,
      });
    } catch {}
  }

  const conn = getEventConn();
  for (const tool of instance.tools.values()) {
    void conn?.unregisterPluginTool?.({ pluginId, name: tool.name }).catch(() => {});
    for (const cacheKey of Object.keys(toolPresentations)) {
      if (cacheKey.startsWith(`${tool.name}\0`) || cacheKey.includes(`__${tool.name}\0`)) {
        delete toolPresentations[cacheKey];
      }
    }
  }
  for (const hook of instance.hooks.values()) {
    void conn?.unregisterPluginHook?.({ hookId: hook.hookId }).catch(() => {});
  }

  if (instance.providers.size > 0 && !options?.suppressRouteSync) {
    try {
      const api = getClientApi();
      const ids = Array.from(instance.providers);
      instance.providers.clear();
      if (typeof api.unregisterPluginProvider === 'function') {
        void Promise.allSettled(
          ids.map((providerId) => api.unregisterPluginProvider!(pluginId, providerId)),
        ).then(() => {
          refreshClientModelCatalogQuietly(api);
        });
      }
    } catch {}
  } else {
    instance.providers.clear();
  }

  for (const key of Array.from(mentionItemSourceByKey.keys())) {
    if (key.startsWith(`${pluginId}\0`)) {
      mentionItemSourceByKey.delete(key);
    }
  }

  keepAliveHiddenPanelsLru.value = keepAliveHiddenPanelsLru.value.filter(
    (k) => !k.startsWith(`${pluginId}:`),
  );

  for (const map of [inFlightNetFetches, inFlightBackendCalls]) {
    for (const [k, ctrl] of Array.from(map.entries())) if (k.startsWith(`${pluginId}\0`)) { map.delete(k); ctrl.abort(createHostAbortError()); }
  }
  inFlightSaveFilePlugins.delete(pluginId);

  if (!options?.preserveOpenViews) {
    if (activePluginPageKey.value?.startsWith(`${pluginId}:`)) {
      if (options?.suppressRouteSync) {
        activePluginPageKey.value = null;
      } else {
        closePluginPage({ urlMode: 'replace' });
      }
    }
    if (activeHostTarget.value?.pluginId === pluginId) {
      activeHostTarget.value = null;
    }
    delegates.closePluginPanels?.(pluginId);
  }

  if (instance.primaryPort !== null) {
    closePortBinding(instance.primaryPort);
    instance.primaryPort = null;
  }
  for (const aux of instance.auxiliaryPorts) {
    closePortBinding(aux);
  }
  instance.auxiliaryPorts.clear();
  instance.iframeWindow = null;

  bumpRegistry();
}

function createSandboxInstanceRecord(init: {
  pluginId: string;
  displayName: string;
  pluginIcon?: string;
  version: string;
  source: AppPluginSummary['source'];
  originalSource?: string;
  assetToken?: string;
  bootNonce: number;
  handshakeNonce: string;
  booted: boolean;
  directPortAttached: boolean;
  manifest: AppPluginUiManifest;
  interfaceLocales?: Record<string, Record<string, unknown>>;
  declaredPermissions: AppPluginUiPermissions;
  effectivePermissions: AppPluginUiPermissions;
  needsPermissionApproval: boolean;
  disabledCapabilities: readonly string[];
  src: string;
  activated: boolean;
}): PluginSandboxInstance {
  const instance: PluginSandboxInstance = {
    pluginId: init.pluginId,
    displayName: init.displayName,
    pluginIcon: init.pluginIcon,
    version: init.version,
    source: init.source,
    originalSource: init.originalSource,
    assetToken: init.assetToken,
    bootNonce: init.bootNonce,
    bootKey: `${init.pluginId}:${init.bootNonce}`,
    handshakeNonce: init.handshakeNonce,
    handshakeConsumed: false,
    booted: init.booted,
    directPortAttached: init.directPortAttached,
    manifest: init.manifest,
    ...(init.interfaceLocales !== undefined ? { interfaceLocales: init.interfaceLocales } : {}),
    declaredPermissions: init.declaredPermissions,
    effectivePermissions: init.effectivePermissions,
    needsPermissionApproval: init.needsPermissionApproval,
    disabledCapabilities: new Set(init.disabledCapabilities),
    src: init.src,
    sandbox: buildPluginIframeSandbox(init.effectivePermissions, 'host'),
    allow: buildPluginIframeAllow(init.effectivePermissions),
    activated: init.activated,
    activationWaiters: new Set(),
    primaryPort: null,
    auxiliaryPorts: new Set(),
    iframeWindow: null,
    mountedViewKey: null,
    mountedCallbackTargetId: null,
    mountingViewKey: null,
    mountingToken: 0,
    keptAlivePanelIds: new Set(),
    abortedKeepAliveMounts: new Set(),
    pendingPanelParams: new Map(),
    sessionSubscribed: false,
    watchedSessionIds: new Set(),
    pluginsSubscribed: false,
    pages: new Map(),
    pageFrames: new Map(),
    pageTitleSpecs: new Map(),
    marketplacePages: new Map(),
    marketplaceTitleSpecs: new Map(),
    panels: new Map(),
    panelTitleSpecs: new Map(),
    sessionCards: new Map(),
    sessionCardFrames: new Map(),
    sessionCardActionPorts: new Map(),
    sessionCardTitleSpecs: new Map(),
    tools: new Map(),
    hooks: new Map(),
    commands: new Map(),
    mentionSources: new Map(),
    providers: new Set(),
  };
  seedStaticContributions(instance);
  return instance;
}

function refreshClientModelCatalogQuietly(api: KimiWebApi): void {
  try {
    void api
      .listModels()
      .then((list) => {
        modelsStore().setModels(list);
      })
      .catch(() => {});
  } catch {}
  try {
    if (typeof api.listProviders === 'function') {
      void api
        .listProviders()
        .then((list) => {
          modelsStore().setProviders(list);
        })
        .catch(() => {});
    }
  } catch {}
}

export function registerUiPluginMetadata(
  summary: AppPluginSummary,
  options?: { eagerBoot?: boolean; preserveOpenViews?: boolean },
): PluginSandboxInstance | null {
  if (!isPluginEligibleForActivation(summary) || !summary.ui) {
    teardownUiPlugin(summary.id);
    return null;
  }
  const wasBooted = instances[summary.id]?.booted === true;
  teardownUiPlugin(summary.id, { preserveOpenViews: options?.preserveOpenViews });

  const bootNonce = ++bootCounter;
  const handshakeNonce = generateHandshakeNonce();
  const effectivePermissions = effectivePermissionsFor(summary);
  const declaredPermissions = declaredPermissionsFor(summary);
  const needsPermissionApproval = doesPluginNeedPermissionApproval(summary);
  const assetToken = summary.assetToken;

  const instance = createSandboxInstanceRecord({
    pluginId: summary.id,
    displayName: summary.displayName || summary.id,
    pluginIcon: summary.icon ?? summary.ui?.icon,
    version: summary.version ?? '0.0.0',
    source: summary.source,
    originalSource: summary.originalSource,
    assetToken,
    bootNonce,
    handshakeNonce,
    booted: false,
    directPortAttached: false,
    manifest: summary.ui,
    interfaceLocales: summary.interfaceLocales,
    declaredPermissions,
    effectivePermissions,
    needsPermissionApproval,
    disabledCapabilities: summary.uiGovernance?.disabledCapabilities ?? [],
    src: '',
    activated: false,
  });

  instance.installedAt = summary.installedAt;
  instances[summary.id] = instance;
  installedFingerprints.set(summary.id, fingerprintFor(summary));
  delete pluginCrashErrors[summary.id];
  bumpRegistry();

  if (needsPermissionApproval) {
    return instance;
  }

  const isCurrentlyTargeted =
    activeHostTarget.value?.pluginId === summary.id ||
    activePluginPageKey.value?.startsWith(`${summary.id}:`) === true;

  if (
    options?.eagerBoot === true ||
    isCurrentlyTargeted ||
    wasBooted ||
    shouldEagerBootInstance(instance)
  ) {
    void ensurePluginSandboxBooted(summary.id);
  } else {
    bootPluginsWithSessionCardsIfVisible();
  }

  return instance;
}

export function bootstrapUiPlugin(
  summary: AppPluginSummary,
  explicitAssetToken?: string,
): PluginSandboxInstance | null {
  const withToken: AppPluginSummary =
    explicitAssetToken !== undefined && summary.assetToken === undefined
      ? { ...summary, assetToken: explicitAssetToken }
      : summary;
  return registerUiPluginMetadata(withToken, { eagerBoot: true });
}

export function reloadUiPlugin(pluginId: string): boolean {
  const { state: shelfState } = usePlugins();
  const summary = shelfState.installed.find((p) => p.id === pluginId);
  if (!summary || !isPluginEligibleForActivation(summary) || !summary.ui) {
    return false;
  }
  delete pluginCrashErrors[pluginId];
  registerUiPluginMetadata(summary, {
    eagerBoot: !doesPluginNeedPermissionApproval(summary),
    preserveOpenViews: true,
  });
  return true;
}

export async function reloadPluginSandbox(pluginId: string): Promise<boolean> {
  const plugins = usePlugins();
  const existing = plugins.state.installed.find((p) => p.id === pluginId);
  if (!existing) return false;
  delete pluginCrashErrors[pluginId];
  if (existing.source === 'local-path' && existing.originalSource) {
    const updated = await plugins.reloadLocalPlugin(pluginId);
    if (!updated) return false;
    registerUiPluginMetadata(updated, {
      eagerBoot: !doesPluginNeedPermissionApproval(updated),
      preserveOpenViews: true,
    });
    return true;
  }
  const key = plugins.busyKey(pluginId, 'reload');
  plugins.state.busy[key] = true;
  try {
    const api = getClientApi();
    if (typeof api.reloadPlugin === 'function') {
      await api.reloadPlugin(pluginId).catch(() => {});
      await plugins.refreshInstalledOnly();
      const refreshed = plugins.state.installed.find((p) => p.id === pluginId);
      await approveSandboxPermissionsIfLocalOrModified(api, pluginId, existing, refreshed);
    }
    return reloadUiPlugin(pluginId);
  } finally {
    delete plugins.state.busy[key];
  }
}

export async function syncUiPluginFromDevToolOutput(outputText?: string): Promise<void> {
  let targetPluginId: string | undefined;
  if (typeof outputText === 'string' && outputText.trim()) {
    try {
      const parsed = JSON.parse(outputText) as { pluginId?: unknown };
      if (typeof parsed.pluginId === 'string' && parsed.pluginId.trim()) {
        targetPluginId = parsed.pluginId.trim();
      }
    } catch {
    }
  }
  await usePlugins().refreshInstalledOnly();
  if (targetPluginId) {
    delete pluginCrashErrors[targetPluginId];
    syncPluginsWithShelf(targetPluginId, {
      eagerBootPluginId: targetPluginId,
      preserveOpenViews: true,
      allowAutoPermissionPrompt: true,
    });
  } else {
    syncPluginsWithShelf(undefined, {
      allowAutoPermissionPrompt: true,
    });
  }
  emitPluginsListChanged();
}

export function attachUiPluginPort(
  input: {
    pluginId: string;
    displayName?: string;
    icon?: string;
    assetToken?: string;
    version?: string;
    manifest?: AppPluginUiManifest;
    interfaceLocales?: Record<string, Record<string, unknown>>;
    declaredPermissions?: AppPluginUiPermissions;
    effectivePermissions?: AppPluginUiPermissions;
  },
  port: PluginMessagePortLike,
): PluginSandboxInstance {
  const shelfSummary = usePlugins().state.installed.find((p) => p.id === input.pluginId);
  const resolvedAssetToken = input.assetToken ?? shelfSummary?.assetToken;
  const resolvedInterfaceLocales = input.interfaceLocales ?? shelfSummary?.interfaceLocales;
  const resolvedPluginIcon =
    input.icon ?? input.manifest?.icon ?? shelfSummary?.icon ?? shelfSummary?.ui?.icon;
  let instance = instances[input.pluginId];
  if (!instance) {
    instance = createSandboxInstanceRecord({
      pluginId: input.pluginId,
      displayName: input.displayName ?? input.pluginId,
      pluginIcon: resolvedPluginIcon,
      version: input.version ?? '0.0.0',
      source: 'local-path',
      assetToken: resolvedAssetToken,
      bootNonce: ++bootCounter,
      handshakeNonce: generateHandshakeNonce(),
      booted: false,
      directPortAttached: true,
      manifest: input.manifest ?? { main: './dist/index.js', entryPath: 'dist/index.js' },
      interfaceLocales: resolvedInterfaceLocales,
      declaredPermissions: input.declaredPermissions ?? input.effectivePermissions ?? {},
      effectivePermissions: input.effectivePermissions ?? {},
      needsPermissionApproval: false,
      disabledCapabilities: [],
      src: '',
      activated: true,
    });
    instance.installedAt = shelfSummary?.installedAt;
    instances[input.pluginId] = instance;
  } else {
    instance.directPortAttached = true;
    instance.needsPermissionApproval = false;
    if (resolvedAssetToken !== undefined && instance.assetToken === undefined) {
      instance.assetToken = resolvedAssetToken;
    }
    if (resolvedInterfaceLocales !== undefined) {
      instance.interfaceLocales = resolvedInterfaceLocales;
    }
    if (input.icon !== undefined || input.manifest?.icon !== undefined) {
      instance.pluginIcon = input.icon ?? input.manifest?.icon;
    } else if (instance.pluginIcon === undefined && resolvedPluginIcon !== undefined) {
      instance.pluginIcon = resolvedPluginIcon;
    }
    if (input.manifest !== undefined) {
      instance.manifest = input.manifest;
    }
    if (input.effectivePermissions !== undefined) {
      instance.effectivePermissions = input.effectivePermissions;
    }
    if (input.declaredPermissions !== undefined) {
      instance.declaredPermissions = input.declaredPermissions;
    }
    instance.pages.clear();
    instance.pageTitleSpecs.clear();
    instance.marketplacePages.clear();
    instance.marketplaceTitleSpecs.clear();
    instance.panels.clear();
    instance.panelTitleSpecs.clear();
    instance.sessionCards.clear();
    instance.sessionCardTitleSpecs.clear();
    instance.keptAlivePanelIds.clear();
    instance.pendingPanelParams.clear();
    seedStaticContributions(instance);
  }
  bindPortToInstance(instance, port, true);
  sendEventToInstance(instance, 'permissions.change', {
    effectiveScopes: [...(instance.effectivePermissions.scopes ?? [])],
    declaredMarketplaceIds: (instance.manifest.marketplaces ?? []).map((m) => m.id),
  });
  instance.activated = true;
  instance.mountedViewKey = null;
  instance.mountedCallbackTargetId = null;
  instance.mountingViewKey = null;
  settleActivationWaiters(instance, true);
  flushPendingDeepLinks(instance);
  syncActiveHostFrameMount(instance);
  bumpRegistry();
  return instance;
}

export function registerHostIframeWindow(pluginId: string, win: Window | null): void {
  const instance = instances[pluginId];
  if (!instance) return;
  instance.iframeWindow = win;
}

function acceptHandshakeFrame(
  pluginId: string,
  readyLabel: string,
  sourceWindow: Window,
  msgNonce: string,
  isRetry: boolean,
  target: { handshakeNonce: string; handshakeConsumed: boolean; iframeWindow: Window | null },
): boolean {
  if (target.handshakeConsumed && isRetry && target.iframeWindow === sourceWindow && msgNonce && msgNonce === target.handshakeNonce) return false;
  if (target.handshakeConsumed || !msgNonce || msgNonce !== target.handshakeNonce) {
    recordPluginDiagnostic(pluginId, 'handshake-denied', `Rejected ${readyLabel} with invalid or replayed handshake nonce`);
    return false;
  }
  if (target.iframeWindow === null) target.iframeWindow = sourceWindow;
  target.handshakeConsumed = true;
  return true;
}

function handleAuxiliaryViewReadyMessage<TFrame extends { handshakeNonce: string; handshakeConsumed: boolean; iframeWindow: Window | null; portBinding: PortBinding | null }>(
  sourceWindow: Window | null, msg: Record<string, unknown>, isRetry: boolean,
  readyType: 'kimi.plugin.page.ready' | 'kimi.plugin.card.ready', idField: 'pageId' | 'cardId',
  viewMode: 'page' | 'sessionCard', targetField: 'targetPageId' | 'targetCardId',
  framesOf: (inst: PluginSandboxInstance) => Iterable<TFrame>, frameIdOf: (frame: TFrame) => string,
): void {
  if (!sourceWindow || typeof MessageChannel === 'undefined') return;
  const msgNonce = typeof msg['nonce'] === 'string' ? msg['nonce'] : '';
  let inst: PluginSandboxInstance | undefined, frame: TFrame | undefined;
  for (const matchByWin of [true, false]) {
    if (frame || (!matchByWin && !msgNonce)) break;
    for (const c of Object.values(instances)) {
      if (!c) continue;
      for (const f of framesOf(c)) {
        if (matchByWin ? f.iframeWindow === sourceWindow : (f.iframeWindow === null && !f.handshakeConsumed && f.handshakeNonce === msgNonce)) { inst = c; frame = f; break; }
      }
      if (frame) break;
    }
  }
  if (!inst || !frame) return;
  const expectedId = frameIdOf(frame);
  if ((msg['pluginId'] !== undefined && msg['pluginId'] !== inst.pluginId) || msg[idField] !== expectedId) {
    recordPluginDiagnostic(inst.pluginId, 'handshake-denied', `Rejected ${readyType} with mismatched pluginId or ${idField}`);
    return;
  }
  if (!acceptHandshakeFrame(inst.pluginId, readyType, sourceWindow, msgNonce, isRetry, frame)) return;
  if (frame.portBinding) { inst.auxiliaryPorts.delete(frame.portBinding); closePortBinding(frame.portBinding); }
  const channel = new MessageChannel();
  frame.portBinding = bindPortToInstance(inst, channel.port1, false);
  sourceWindow.postMessage({ type: 'kimi.plugin.init', viewMode, [targetField]: expectedId, ...buildEnvPayload(inst) }, '*', [channel.port2]);
}

function handleWindowMessage(event: MessageEvent<unknown>): void {
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  const msg = data as Record<string, unknown>, type = msg['type'], isRetry = msg['retry'] === true, sourceWindow = event.source as Window | null;
  if (type === 'kimi.plugin.page.ready') { handleAuxiliaryViewReadyMessage(sourceWindow, msg, isRetry, 'kimi.plugin.page.ready', 'pageId', 'page', 'targetPageId', (c) => c.pageFrames.values(), (f) => f.pageId); return; }
  if (type === 'kimi.plugin.card.ready') { handleAuxiliaryViewReadyMessage(sourceWindow, msg, isRetry, 'kimi.plugin.card.ready', 'cardId', 'sessionCard', 'targetCardId', (c) => c.sessionCardFrames.values(), (f) => f.cardId); return; }
  if (type === 'kimi.plugin.ready') {
    if (!sourceWindow || typeof MessageChannel === 'undefined') return;
    const msgNonce = typeof msg['nonce'] === 'string' ? msg['nonce'] : '';
    const instance = Object.values(instances).find((c) => c?.booted && c.iframeWindow === sourceWindow) ??
      (msgNonce ? Object.values(instances).find((c) => c?.booted && c.iframeWindow === null && !c.handshakeConsumed && c.handshakeNonce === msgNonce) : undefined);
    if (!instance) return;
    if (msg['pluginId'] !== undefined && msg['pluginId'] !== instance.pluginId) {
      recordPluginDiagnostic(instance.pluginId, 'handshake-denied', 'Rejected kimi.plugin.ready with mismatched pluginId');
      return;
    }
    if (!acceptHandshakeFrame(instance.pluginId, 'kimi.plugin.ready', sourceWindow, msgNonce, isRetry, instance)) return;
    instance.activated = false;
    instance.mountedViewKey = null;
    instance.mountedCallbackTargetId = null;
    instance.mountingViewKey = null;
    instance.keptAlivePanelIds.clear();
    const channel = new MessageChannel();
    bindPortToInstance(instance, channel.port1, true);
    sourceWindow.postMessage({ type: 'kimi.plugin.init', ...buildEnvPayload(instance) }, '*', [channel.port2]);
  }
}

function pendingApprovalFingerprintFor(summary: AppPluginSummary): string | null {
  if (!doesPluginNeedPermissionApproval(summary)) return null;
  const localUntrusted = isPluginLocalProcessUntrusted(summary);
  const rawPending = summary.uiGovernance
    ? summary.uiGovernance.pendingPermissions
    : (summary.ui?.permissions ?? {});
  const scopes = [...(rawPending.scopes ?? [])].toSorted();
  const sandbox = [...(rawPending.sandbox ?? [])].toSorted();
  const network = [...(rawPending.network ?? [])].toSorted();
  return JSON.stringify([summary.id, localUntrusted, scopes, sandbox, network]);
}

function triggerAutoPluginPermissionPrompt(pluginId: string): void {
  if (inFlightAutoApprovalIds.has(pluginId)) return;
  inFlightAutoApprovalIds.add(pluginId);
  void requestPluginPermissionApproval(pluginId)
    .then(async (approved) => {
      if (approved) return;
      const plugins = usePlugins();
      const latest = plugins.state.installed.find((item) => item.id === pluginId);
      if (latest?.enabled && doesPluginNeedInitialApproval(latest)) {
        await plugins.setEnabled(pluginId, false);
      }
    })
    .finally(() => {
      inFlightAutoApprovalIds.delete(pluginId);
    });
}

function reconcilePendingApprovalPrompts(options?: { forceRuntimePrompt?: boolean }): void {
  const { state: shelfState } = usePlugins();
  if (!shelfState.uiPluginsEnabled) return;
  const forceRuntimePrompt = options?.forceRuntimePrompt === true;
  if (!shelfState.loaded && !forceRuntimePrompt) {
    for (const summary of shelfState.installed) {
      const fp = pendingApprovalFingerprintFor(summary);
      if (fp !== null) {
        seenPendingApprovalFingerprints.set(summary.id, fp);
      }
    }
    return;
  }

  const currentIds = new Set(shelfState.installed.map((item) => item.id));
  for (const seenId of Array.from(seenPendingApprovalFingerprints.keys())) {
    if (!currentIds.has(seenId)) {
      seenPendingApprovalFingerprints.delete(seenId);
    }
  }

  if (!pendingApprovalBaselineCaptured && !forceRuntimePrompt) {
    for (const summary of shelfState.installed) {
      const fp = pendingApprovalFingerprintFor(summary);
      if (fp !== null) {
        seenPendingApprovalFingerprints.set(summary.id, fp);
      } else {
        seenPendingApprovalFingerprints.delete(summary.id);
      }
    }
    pendingApprovalBaselineCaptured = true;
    return;
  }

  pendingApprovalBaselineCaptured = true;
  const suppressAutoPrompt = isForegroundPluginInstallFlowActive();
  for (const summary of shelfState.installed) {
    const fp = pendingApprovalFingerprintFor(summary);
    if (fp === null) {
      seenPendingApprovalFingerprints.delete(summary.id);
      continue;
    }
    const prevFp = seenPendingApprovalFingerprints.get(summary.id);
    if (prevFp === fp) {
      continue;
    }
    seenPendingApprovalFingerprints.set(summary.id, fp);
    if (suppressAutoPrompt) {
      continue;
    }
    if (!summary.enabled || summary.managed === true || summary.state === 'error') {
      continue;
    }
    triggerAutoPluginPermissionPrompt(summary.id);
  }
}

function syncPluginsWithShelf(
  forcePluginId?: string,
  options?: {
    eagerBootPluginId?: string;
    preserveOpenViews?: boolean;
    allowAutoPermissionPrompt?: boolean;
  },
): void {
  const { state: shelfState } = usePlugins();
  if (!shelfState.uiPluginsEnabled) {
    for (const id of Object.keys(instances)) {
      teardownUiPlugin(id);
    }
    if (shelfState.loaded) {
      initialShelfSynced = true;
      if (
        activePluginPageKey.value !== null &&
        checkLocalPluginPageAvailability(activePluginPageKey.value) === 'unavailable'
      ) {
        closePluginPage({ urlMode: 'replace' });
      }
    }
    return;
  }
  const desired = new Map<string, AppPluginSummary>();
  for (const summary of shelfState.installed) {
    if (isPluginEligibleForActivation(summary)) {
      desired.set(summary.id, summary);
    }
  }
  for (const existingId of Object.keys(instances)) {
    if (!desired.has(existingId) && !instances[existingId]?.directPortAttached) {
      teardownUiPlugin(existingId);
    }
  }
  for (const [id, summary] of desired) {
    if (instances[id]?.directPortAttached) {
      continue;
    }
    const nextFp = fingerprintFor(summary);
    const prevFp = installedFingerprints.get(id);
    if (forcePluginId === id || instances[id] === undefined || prevFp !== nextFp) {
      const hadExistingInstance = instances[id] !== undefined;
      registerUiPluginMetadata(summary, {
        eagerBoot: options?.eagerBootPluginId === id,
        preserveOpenViews: options?.preserveOpenViews ?? hadExistingInstance,
      });
    } else if (instances[id] !== undefined) {
      const instance = instances[id]!;
      if (summary.uiGovernance !== undefined) {
        instance.effectivePermissions = summary.uiGovernance.effectivePermissions;
        instance.declaredPermissions = summary.uiGovernance.declaredPermissions;
      }
      applySummaryPresentation(instance, summary);
    }
  }
  initialShelfSynced = true;
  if (hostStarted || options?.allowAutoPermissionPrompt === true) {
    reconcilePendingApprovalPrompts({
      forceRuntimePrompt: options?.allowAutoPermissionPrompt === true,
    });
  }
  if (
    activePluginPageKey.value !== null &&
    checkLocalPluginPageAvailability(activePluginPageKey.value) === 'unavailable'
  ) {
    closePluginPage({ urlMode: 'replace' });
  }
}

function refreshReactiveContributionTitles(instance: PluginSandboxInstance): boolean {
  let changed = false;
  const syncMap = <T extends { title: string }>(map: Map<string, T>, specs: Map<string, PluginTitleSpec | undefined>, kind: 'pages' | 'panels' | 'sessionCards' | 'marketplaces') => {
    for (const [id, entry] of map) {
      const spec = specs.get(id);
      if (typeof spec === 'string') continue;
      const nextTitle = resolveEffectiveContributionTitle(instance, kind, id, spec);
      if (entry.title !== nextTitle) { map.set(id, { ...entry, title: nextTitle }); changed = true; }
    }
  };
  syncMap(instance.pages, instance.pageTitleSpecs, 'pages');
  syncMap(instance.panels, instance.panelTitleSpecs, 'panels');
  syncMap(instance.sessionCards, instance.sessionCardTitleSpecs, 'sessionCards');
  syncMap(instance.marketplacePages, instance.marketplaceTitleSpecs, 'marketplaces');
  return changed;
}

function applySummaryPresentation(
  instance: PluginSandboxInstance,
  summary: AppPluginSummary,
): void {
  const nextUi = summary.ui;
  if (!nextUi) return;
  let changed = false;
  const displayName = summary.displayName || summary.id;
  if (instance.displayName !== displayName) {
    const previousDisplayName = instance.displayName;
    instance.displayName = displayName;
    for (const [name, command] of instance.commands) {
      if (command.pluginDisplayName === previousDisplayName) {
        instance.commands.set(name, { ...command, pluginDisplayName: displayName });
      }
    }
    changed = true;
  }
  if ((instance.manifest.selectionActions ?? []).some((a, i) => a.title !== nextUi.selectionActions?.[i]?.title)) {
    changed = true;
  }
  if (
    (instance.manifest.modes ?? []).length !== (nextUi.modes ?? []).length ||
    (instance.manifest.modes ?? []).some(
      (m, i) =>
        m.title !== nextUi.modes?.[i]?.title ||
        m.description !== nextUi.modes?.[i]?.description,
    )
  ) {
    changed = true;
  }
  instance.manifest = nextUi;
  if (summary.interfaceLocales !== undefined) {
    instance.interfaceLocales = summary.interfaceLocales;
  }
  if (refreshReactiveContributionTitles(instance)) {
    changed = true;
  }
  if (changed) bumpRegistry();
}

async function reRegisterAllWsExtensions(): Promise<void> {
  const conn = getEventConn();
  if (!conn) return;
  for (const instance of Object.values(instances)) {
    if (!instance) continue;
    if (hasScopePermission(instance.effectivePermissions, 'tools:register')) {
      for (const tool of instance.tools.values()) {
        await conn
          .registerPluginTool?.({
            pluginId: instance.pluginId,
            name: tool.name,
            overwrite: true,
            ...(tool.disclosure !== undefined ? { disclosure: tool.disclosure } : {}),
            description: tool.description,
            parameters: tool.parameters,
            hasPresent: tool.hasPresent,
            hasTitle: tool.hasTitle,
            ...(tool.staticTitle !== undefined ? { title: tool.staticTitle } : {}),
            ...(tool.titleTemplate !== undefined ? { titleTemplate: tool.titleTemplate } : {}),
          })
          .catch(() => {});
      }
    }
    if (hasScopePermission(instance.effectivePermissions, 'hooks:register')) {
      for (const hook of instance.hooks.values()) {
        await conn
          .registerPluginHook?.({
            hookId: hook.hookId,
            pluginId: instance.pluginId,
            event: hook.event,
            matcher: hook.matcher,
          })
          .catch(() => {});
      }
    }
  }
  for (const [sid, refs] of globalWatchedSessionRefs) {
    if (refs > 0) {
      conn.subscribeConversation(sid, 'main');
    }
  }
}

async function handleWsToolCall(frame: PluginWsToolCallFrame): Promise<void> {
  const conn = getEventConn();
  await ensurePluginSandboxBooted(frame.pluginId);
  const instance = instances[frame.pluginId];
  const tool = instance?.tools.get(frame.toolName);
  if (
    !instance ||
    !tool ||
    !hasScopePermission(instance.effectivePermissions, 'tools:register')
  ) {
    conn?.sendPluginToolResult?.({
      callId: frame.callId,
      error: `Plugin tool "${frame.toolName}" is not active`,
      isError: true,
    });
    return;
  }
  const binding = bindingForPort(instance, tool.port);
  if (!binding) {
    conn?.sendPluginToolResult?.({
      callId: frame.callId,
      error: `Plugin "${frame.pluginId}" sandbox port is closed`,
      isError: true,
    });
    return;
  }
  try {
    const rawResult = await invokePortCallback(
      binding,
      'tool.execute',
      frame.toolName,
      frame.args,
      { sessionId: frame.sessionId, agentId: frame.agentId },
    );
    if (
      rawResult !== null &&
      typeof rawResult === 'object' &&
      !Array.isArray(rawResult) &&
      ('output' in (rawResult as Record<string, unknown>) ||
        'isError' in (rawResult as Record<string, unknown>))
    ) {
      const structured = rawResult as {
        output?: string | Array<Record<string, unknown>>;
        result?: unknown;
        isError?: boolean;
      };
      conn?.sendPluginToolResult?.({
        callId: frame.callId,
        output: structured.output,
        result: structured.result,
        isError: structured.isError === true,
      });
    } else {
      conn?.sendPluginToolResult?.({
        callId: frame.callId,
        result: rawResult,
      });
    }
  } catch (error) {
    conn?.sendPluginToolResult?.({
      callId: frame.callId,
      error: error instanceof Error ? error.message : String(error),
      isError: true,
    });
  }
}

async function handleWsHookInvoke(frame: PluginWsHookInvokeFrame): Promise<void> {
  const conn = getEventConn();
  const instance = instances[frame.pluginId];
  const hook = instance?.hooks.get(frame.hookId);
  if (
    !instance ||
    !hook ||
    !hasScopePermission(instance.effectivePermissions, 'hooks:register')
  ) {
    conn?.sendPluginHookResult?.({ callId: frame.callId, result: null });
    return;
  }
  const binding = bindingForPort(instance, hook.port);
  if (!binding) {
    conn?.sendPluginHookResult?.({ callId: frame.callId, result: null });
    return;
  }
  try {
    const rawResult = await invokePortCallback(
      binding,
      'hook.invoke',
      frame.hookId,
      frame.payload,
      undefined,
      PLUGIN_HOOK_INVOKE_TIMEOUT_MS,
    );
    const result =
      rawResult !== null && typeof rawResult === 'object' && !Array.isArray(rawResult)
        ? (rawResult as Record<string, unknown>)
        : null;
    conn?.sendPluginHookResult?.({ callId: frame.callId, result });
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    const isTimeout = errMsg.includes('timed out after');
    recordPluginDiagnostic(
      instance.pluginId,
      'callback-error',
      errMsg,
      `hooks.${frame.event}`,
      isTimeout ? 'timeout' : undefined,
    );
    conn?.sendPluginHookResult?.({ callId: frame.callId, result: null });
  }
}

function ensureWsBridgeAttached(): void {
  const conn = getEventConn();
  if (conn === attachedEventConn) return;
  attachedEventConn?.setPluginBridgeHandlers?.(null);
  attachedEventConn = conn;
  conn?.setPluginBridgeHandlers?.({
    onToolCall: (frame) => {
      void handleWsToolCall(frame);
    },
    onHookInvoke: (frame) => {
      void handleWsHookInvoke(frame);
    },
    onPluginModesChanged: (frame) => {
      if (!isUiPluginHostEnabled()) return;
      syncedPluginModesSessions.add(frame.sessionId);
      foldDaemonPluginModes(modeStore(), frame.sessionId, frame.pluginModes);
      modeStore().savePluginModesToStorage();
    },
    onReconnected: () => {
      void reRegisterAllWsExtensions();
      const activeSid = sessionsStore().activeSessionId;
      if (activeSid && isUiPluginHostEnabled()) {
        void getClientApi()
          .getSessionPluginModes?.(activeSid)
          ?.then((modes) => {
            syncedPluginModesSessions.add(activeSid);
            foldDaemonPluginModes(modeStore(), activeSid, modes);
            modeStore().savePluginModesToStorage();
          })
          .catch(() => {});
      }
    },
    onPluginsChanged: () => {
      if (!isUiPluginHostEnabled()) return;
      void usePlugins()
        .refreshInstalledOnly()
        .then(() => {
          syncPluginsWithShelf();
        });
    },
  });
}

function deactivatePreviousMountedHostView(instance: PluginSandboxInstance): void {
  if (instance.mountedViewKey === null) return;
  const colon = instance.mountedViewKey.indexOf(':'), prevKind = instance.mountedViewKey.slice(0, colon);
  const prevId = instance.mountedCallbackTargetId ?? instance.mountedViewKey.slice(colon + 1);
  instance.mountedViewKey = null;
  instance.mountedCallbackTargetId = null;
  if (!instance.primaryPort) return;
  if (prevKind === 'panel' && instance.panels.get(prevId)?.keepAlive === true) {
    instance.keptAlivePanelIds.add(prevId);
    void invokePortCallback(instance.primaryPort, 'ui.hide', prevId, { viewKind: 'panel' }).catch(() => {});
  } else void invokePortCallback(instance.primaryPort, 'ui.unmount', prevId, { viewKind: prevKind }).catch(() => {});
}

function syncActiveHostFrameMount(targetInstance?: PluginSandboxInstance): void {
  const target = activeHostTarget.value;
  if (!target) return;
  const instance = targetInstance ?? instances[target.pluginId];
  if (!instance || instance.pluginId !== target.pluginId) {
    return;
  }
  if (instance.needsPermissionApproval && !instance.directPortAttached) {
    return;
  }
  const registered =
    target.viewKind === 'panel'
      ? instance.panels.get(target.viewId)
      : target.viewKind === 'marketplacePage'
        ? instance.marketplacePages.get(target.viewId)
        : instance.pages.get(target.viewId);
  if (registered && !registered.usesHostFrame) {
    return;
  }
  if (!instance.booted && !instance.directPortAttached) {
    void ensurePluginSandboxBooted(instance.pluginId);
    return;
  }
  if (!instance.activated || !instance.primaryPort || !registered) {
    return;
  }
  const viewKey = `${target.viewKind}:${target.viewId}`;
  if (instance.mountedViewKey === viewKey || instance.mountingViewKey === viewKey) return;
  if (instance.mountedViewKey !== null) {
    deactivatePreviousMountedHostView(instance);
  }
  const callbackTargetId =
    target.viewKind === 'marketplacePage' && 'targetViewId' in registered
      ? registered.targetViewId
      : target.viewId;
  const pendingParams = target.viewKind === 'panel' ? instance.pendingPanelParams.get(target.viewId) : undefined;
  if (pendingParams !== undefined) instance.pendingPanelParams.delete(target.viewId);
  if (target.viewKind === 'panel') instance.abortedKeepAliveMounts.delete(callbackTargetId);
  const portAtMount = instance.primaryPort, mountToken = ++instance.mountingToken;
  instance.mountingViewKey = viewKey;
  void invokePortCallback(portAtMount, 'ui.mount', callbackTargetId, {
    viewKind: target.viewKind,
    ...(pendingParams !== undefined ? { hasParams: true, params: pendingParams.params } : {}),
  })
    .then((mounted) => {
      if (instance.primaryPort !== portAtMount) return;
      if (instance.mountingToken !== mountToken || instance.mountingViewKey !== viewKey) {
        const aborted = target.viewKind === 'panel' && instance.abortedKeepAliveMounts.delete(callbackTargetId);
        const lt = activeHostTarget.value, stillTargeted = lt?.pluginId === instance.pluginId && `${lt.viewKind}:${lt.viewId}` === viewKey;
        if (mounted === true && !stillTargeted && instance.mountedViewKey !== viewKey) {
          if (!aborted && target.viewKind === 'panel' && instance.panels.get(callbackTargetId)?.keepAlive === true) {
            instance.keptAlivePanelIds.add(callbackTargetId);
            void invokePortCallback(portAtMount, 'ui.hide', callbackTargetId, { viewKind: 'panel' }).catch(() => {});
          } else void invokePortCallback(portAtMount, 'ui.unmount', callbackTargetId, { viewKind: target.viewKind }).catch(() => {});
        }
        return;
      }
      instance.mountingViewKey = null;
      if (mounted === true) {
        if (target.viewKind === 'panel') instance.keptAlivePanelIds.delete(target.viewId);
        instance.mountedViewKey = viewKey;
        instance.mountedCallbackTargetId = callbackTargetId;
      }
      const latestTarget = activeHostTarget.value;
      if (
        latestTarget &&
        latestTarget.pluginId === instance.pluginId &&
        `${latestTarget.viewKind}:${latestTarget.viewId}` !== viewKey
      ) {
        syncActiveHostFrameMount(instance);
      }
    })
    .catch((err: unknown) => {
      if (instance.primaryPort === portAtMount && instance.mountingToken === mountToken && instance.mountingViewKey === viewKey) {
        instance.mountingViewKey = null;
      }
      reportPluginSandboxCrash(
        instance.pluginId,
        err instanceof Error ? err.message : String(err),
      );
    });
}

export function setActivePluginHostTarget(
  target: { pluginId: string; viewKind: UiPluginHostViewKind; viewId: string } | null,
): void {
  const previous = activeHostTarget.value;
  activeHostTarget.value = target;
  if (
    previous !== null &&
    (target === null ||
      target.pluginId !== previous.pluginId ||
      target.viewKind !== previous.viewKind ||
      target.viewId !== previous.viewId)
  ) {
    const prevInstance = instances[previous.pluginId];
    const prevKey = `${previous.viewKind}:${previous.viewId}`;
    if (prevInstance) {
      if (prevInstance.mountingViewKey === prevKey) {
        prevInstance.mountingViewKey = null;
      }
      if (prevInstance.mountedViewKey === prevKey) deactivatePreviousMountedHostView(prevInstance);
    }
  }
  if (target) {
    syncActiveHostFrameMount();
  }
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

function checkLocalPluginPageAvailability(pageKey: string): PluginPageAvailability {
  const sep = pageKey.indexOf(':');
  if (sep <= 0 || sep === pageKey.length - 1) return 'unavailable';
  const pluginId = pageKey.slice(0, sep);
  const pageId = pageKey.slice(sep + 1);
  const inst = instances[pluginId];
  if (inst !== undefined) {
    if (inst.disabledCapabilities.has('pages')) return 'unavailable';
    if (inst.pages.has(pageId)) return 'available';
    if (!inst.activated && !inst.needsPermissionApproval && Boolean(inst.assetToken)) {
      return 'pending';
    }
    return 'unavailable';
  }
  if (hostStarted && !initialShelfSynced) {
    return 'pending';
  }
  return 'unavailable';
}

export function openPluginPage(pageKey: string, options?: OpenPluginPageOptions): void {
  const prevKey = activePluginPageKey.value;
  if (prevKey !== null && prevKey !== pageKey) {
    teardownPluginPageFrame(prevKey);
  }
  const urlMode: SessionUrlMode =
    options?.fromRoute === true ? 'none' : (options?.urlMode ?? 'push');
  if (urlMode !== 'none' && sessionShellStore().mainView !== 'chat') {
    sessionShellStore().mainView = 'chat';
  }
  activePluginPageKey.value = pageKey;
  const sep = pageKey.indexOf(':');
  if (sep > 0) {
    const pluginId = pageKey.slice(0, sep);
    const pageId = pageKey.slice(sep + 1);
    const inst = instances[pluginId];
    if (!(inst?.needsPermissionApproval && !inst.directPortAttached)) {
      const page = inst?.pages.get(pageId);
      if (!page || page.usesHostFrame) {
        void ensurePluginSandboxBooted(pluginId).then(() => {
          if (
            activePluginPageKey.value === pageKey &&
            checkLocalPluginPageAvailability(pageKey) === 'unavailable'
          ) {
            closePluginPage({ urlMode: 'replace' });
          }
        });
      }
    }
  }
  if (urlMode !== 'none') {
    notifyPluginPageUrlWrite(pageKey, urlMode);
  }
}

export function closePluginPage(options?: ClosePluginPageOptions): void {
  const prevKey = activePluginPageKey.value;
  const wasActive = prevKey !== null;
  const onPluginRoute = isCurrentlyOnPluginPageRoute();
  activePluginPageKey.value = null;
  if (prevKey !== null) {
    teardownPluginPageFrame(prevKey);
  }
  if (options?.fromRoute === true || options?.syncUrl === false) {
    return;
  }
  if (!wasActive && !onPluginRoute) {
    return;
  }
  restoreSessionFromPluginPageRoute(options?.urlMode ?? 'push');
}

registerPluginPageHostCallbacks({
  checkAvailability: checkLocalPluginPageAvailability,
  openFromRoute: (pageKey) => {
    openPluginPage(pageKey, { fromRoute: true });
  },
});

export function emitPluginSessionEvent(ev: {
  type: string;
  sessionId: string;
  agentId?: string;
  turnId?: string;
  userText?: string;
  turn?: unknown;
  todos?: unknown;
  modes?: unknown;
  data?: unknown;
  delta?: string;
  fullText?: string;
  toolCallId?: string;
  toolName?: string;
  status?: string;
}): void {
  if (ev.type === 'turn.start') {
    activateSessionHookAndToolPlugins();
  } else if (ev.type === 'session.activated') {
    activatePluginsForSessionOpen();
  } else if (ev.type === 'tool.call') {
    activatePluginsForToolCall(ev.toolName);
  }
  for (const instance of Object.values(instances)) {
    if (!instance || !hasScopePermission(instance.effectivePermissions, 'session:read')) continue;
    let frame: { type: 'event'; channel: string; eventId: string; payload: unknown } | undefined;
    for (const b of [instance.primaryPort, ...instance.auxiliaryPorts]) {
      if (b && (b.sessionSubscribed || b.watchedSessionIds.has(ev.sessionId))) {
        frame ??= { type: 'event', channel: 'session.event', eventId: `pev_${++pluginEventFrameSeq}`, payload: unwrapReactiveForClone(ev) };
        b.port.postMessage(frame);
      }
    }
  }
}

export function dispatchPluginDeepLink(input: string | ParsedPluginDeepLink): boolean {
  const parsed = typeof input === 'string' ? parsePluginDeepLink(input) : input;
  if (!parsed) return false;
  const instance = instances[parsed.pluginId];
  if (instance && instance.activated && (instance.primaryPort || instance.auxiliaryPorts.size > 0)) {
    sendEventToInstance(instance, 'runtime.deepLink', {
      path: parsed.path,
      query: parsed.query,
      rawUrl: parsed.rawUrl,
    });
  } else {
    const queue = pendingDeepLinksByPlugin.get(parsed.pluginId) ?? [];
    queue.push(parsed);
    pendingDeepLinksByPlugin.set(parsed.pluginId, queue);
    if (instance) {
      void ensurePluginSandboxBooted(parsed.pluginId);
    }
  }
  return true;
}

export function consumeWebPluginCallbackLocation(): ParsedPluginDeepLink | null {
  if (typeof window === 'undefined') return null;
  const parsed = parseWebPluginCallbackLocation(window.location);
  if (!parsed) return null;
  const replaceUrl = resolveWebPluginCallbackReplaceUrl(window.location);
  try {
    window.history.replaceState(window.history.state, '', replaceUrl);
  } catch {}
  dispatchPluginDeepLink(parsed);
  return parsed;
}

export async function triggerPluginSessionCardAction(
  pluginId: string,
  targetId: string,
): Promise<void> {
  const current = instances[pluginId];
  if (current?.disabledCapabilities.has('sessionCards')) return;
  for (const [cardId, card] of current?.sessionCards ?? []) {
    const matched = card.headerActions?.find((item) => item.targetId === targetId);
    if (!matched) continue;
    if (matched.disabled || matched.loading) return;
    const boundPort =
      current?.sessionCardActionPorts.get(cardId) ??
      current?.sessionCardFrames.get(cardId)?.portBinding ??
      current?.primaryPort;
    if (boundPort) {
      await invokePortCallback(boundPort, 'sessionCard.action', targetId, {}).catch(() => {});
      return;
    }
  }
  await ensurePluginSandboxBooted(pluginId);
  const instance = instances[pluginId];
  if (!instance || !instance.primaryPort || instance.disabledCapabilities.has('sessionCards')) return;
  await invokePortCallback(instance.primaryPort, 'sessionCard.action', targetId, {}).catch(() => {});
}

export async function triggerPluginSessionCardToggle(
  pluginId: string,
  targetId: string,
  checked: boolean,
): Promise<void> {
  await ensurePluginSandboxBooted(pluginId);
  const instance = instances[pluginId];
  if (!instance || !instance.primaryPort || instance.disabledCapabilities.has('sessionCards')) return;
  await invokePortCallback(instance.primaryPort, 'sessionCard.toggle', targetId, { checked }).catch(
    () => {},
  );
}

export async function triggerPluginSelectionAction(pluginId: string, actionId: string, payload: PluginSelectionActionPayload): Promise<boolean> {
  let instance = instances[pluginId];
  if (!instance) return false;
  if (instance.needsPermissionApproval && !instance.directPortAttached && !(await requestPluginPermissionApproval(pluginId))) return false;
  const booted = await ensurePluginSandboxBooted(pluginId);
  instance = instances[pluginId];
  if (!instance) return false;
  const fallbackTitle = instance.manifest.selectionActions?.find((a) => a.id === actionId)?.title ?? actionId;
  const actionTitle = resolveEffectiveContributionTitle(instance, 'selectionActions', actionId, undefined, fallbackTitle);
  if (!booted || !instance.primaryPort) {
    emitPluginToast(instance, { title: actionTitle, message: pluginCrashErrors[pluginId] || `Failed to activate plugin "${instance.displayName}"`, tone: 'danger', bypassRateLimit: true });
    return false;
  }
  const ctxIds = resolveCurrentPluginWorkspaceAndSession();
  const sid = payload.sessionId?.trim() || ctxIds.sessionId, wsId = payload.workspaceId?.trim() || ctxIds.workspaceId, src = payload.source?.trim();
  const wirePayload: PluginSelectionActionPayload = {
    actionId, text: payload.text, markdown: payload.markdown, surface: payload.surface || 'chat',
    ...(src ? { source: src } : {}), ...(sid ? { sessionId: sid } : {}), ...(wsId ? { workspaceId: wsId } : {}),
  };
  try {
    await invokePortCallback(instance.primaryPort, 'selectionAction.run', actionId, { payload: wirePayload });
    return true;
  } catch (error) {
    emitPluginToast(instance, { title: actionTitle, message: error instanceof Error ? error.message : String(error), tone: 'danger', bypassRateLimit: true });
    return false;
  }
}

function parseCommandToken(rawCmd: string): {
  explicitPluginId?: string;
  name: string;
  argsText: string;
} | null {
  const trimmed = rawCmd.trim();
  if (!trimmed.startsWith('/')) return null;
  const space = trimmed.indexOf(' ');
  const token = (space === -1 ? trimmed.slice(1) : trimmed.slice(1, space)).trim();
  const argsText = space === -1 ? '' : trimmed.slice(space + 1).trim();
  if (!token) return null;
  const colon = token.indexOf(':');
  if (colon > 0) {
    return {
      explicitPluginId: token.slice(0, colon),
      name: token.slice(colon + 1),
      argsText,
    };
  }
  return { name: token, argsText };
}

export function findPluginSlashCommand(rawCmd: string): UiPluginCommandEntry | undefined {
  const parsed = parseCommandToken(rawCmd);
  if (!parsed || RESERVED_BUILTIN_SLASH_COMMANDS.has(parsed.name.toLowerCase())) return undefined;
  const targetName = parsed.name.toLowerCase();
  if (parsed.explicitPluginId !== undefined) {
    const inst = instances[parsed.explicitPluginId];
    if (!inst) return undefined;
    if (!inst.disabledCapabilities.has('modes')) {
      const matchedMode = (inst.manifest.modes ?? []).find(
        (m) => m.slashCommand?.toLowerCase() === targetName,
      );
      if (matchedMode !== undefined && matchedMode.slashCommand !== undefined) {
        const copy = resolveEffectiveModeCopy(inst, matchedMode);
        return {
          key: `${inst.pluginId}:mode:${matchedMode.id}`,
          pluginId: inst.pluginId,
          pluginDisplayName: inst.displayName,
          name: matchedMode.slashCommand,
          slashName: `/${matchedMode.slashCommand}`,
          description: copy.description ?? copy.title,
          modeKey: `${inst.pluginId}:${matchedMode.id}`,
        };
      }
    }
    if (!hasScopePermission(inst.effectivePermissions, 'commands:register')) {
      return undefined;
    }
    return inst.commands.get(parsed.name);
  }
  for (const instance of orderedInstances()) {
    if (!instance.disabledCapabilities.has('modes')) {
      const matchedMode = (instance.manifest.modes ?? []).find(
        (m) => m.slashCommand?.toLowerCase() === targetName,
      );
      if (matchedMode !== undefined && matchedMode.slashCommand !== undefined) {
        const copy = resolveEffectiveModeCopy(instance, matchedMode);
        return {
          key: `${instance.pluginId}:mode:${matchedMode.id}`,
          pluginId: instance.pluginId,
          pluginDisplayName: instance.displayName,
          name: matchedMode.slashCommand,
          slashName: `/${matchedMode.slashCommand}`,
          description: copy.description ?? copy.title,
          modeKey: `${instance.pluginId}:${matchedMode.id}`,
        };
      }
    }
  }
  for (const instance of Object.values(instances)) {
    if (!instance || !hasScopePermission(instance.effectivePermissions, 'commands:register')) {
      continue;
    }
    const found = instance.commands.get(parsed.name);
    if (found) return found;
  }
  return undefined;
}

export async function runPluginSlashCommand(rawCmd: string): Promise<boolean> {
  const parsed = parseCommandToken(rawCmd);
  if (!parsed || RESERVED_BUILTIN_SLASH_COMMANDS.has(parsed.name.toLowerCase())) return false;
  const entry = findPluginSlashCommand(rawCmd);
  if (!entry) return false;
  if (entry.modeKey !== undefined) {
    useSessionModes().togglePluginMode(entry.modeKey);
    return true;
  }
  const booted = await ensurePluginSandboxBooted(entry.pluginId);
  if (!booted) return false;
  const instance = instances[entry.pluginId];
  const cmd = instance?.commands.get(entry.name);
  if (!instance || !cmd) return false;
  const binding = bindingForPort(instance, cmd.port);
  if (!binding) return false;
  await invokePortCallback(binding, 'command.run', entry.name, { argsText: parsed.argsText });
  return true;
}

export async function searchPluginMentionSource(
  sourceKey: string,
  query: string,
): Promise<UiPluginMentionSearchItem[]> {
  const sep = sourceKey.indexOf(':');
  if (sep <= 0) return [];
  const pluginId = sourceKey.slice(0, sep);
  const sourceId = sourceKey.slice(sep + 1);
  if (!instances[pluginId]) return [];
  await ensurePluginSandboxBooted(pluginId);
  const instance = instances[pluginId];
  const src = instance?.mentionSources.get(sourceId);
  if (
    !instance ||
    !src ||
    !hasScopePermission(instance.effectivePermissions, 'mentions:register')
  ) {
    return [];
  }
  const binding = bindingForPort(instance, src.port);
  if (!binding) return [];
  try {
    const raw = await invokePortCallback(binding, 'mention.search', sourceId, { query }, undefined, 5000);
    if (!Array.isArray(raw)) return [];
    const results: UiPluginMentionSearchItem[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const id = typeof obj['id'] === 'string' ? obj['id'] : '';
      const label = typeof obj['label'] === 'string' ? obj['label'] : id;
      if (!id) continue;
      mentionItemSourceByKey.set(`${pluginId}\0${id}`, sourceId);
      results.push({
        id,
        label,
        ...(typeof obj['meta'] === 'string' ? { meta: obj['meta'] } : {}),
      });
    }
    return results;
  } catch {
    return [];
  }
}

export async function resolvePluginMentionItemContext(
  pluginId: string,
  itemId: string,
  timeoutMs = PLUGIN_RESOLVE_CONTEXT_TIMEOUT_MS,
): Promise<string> {
  if (!instances[pluginId]) return '';
  let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      (async () => {
        await ensurePluginSandboxBooted(pluginId, timeoutMs);
        const instance = instances[pluginId];
        if (!instance || !hasScopePermission(instance.effectivePermissions, 'mentions:register')) {
          return '';
        }
        const slashIdx = itemId.indexOf('/');
        const prefixMentionId = slashIdx > 0 ? itemId.slice(0, slashIdx) : undefined;
        const strippedItemId = slashIdx > 0 ? itemId.slice(slashIdx + 1) : undefined;
        const knownSourceId =
          mentionItemSourceByKey.get(`${pluginId}\0${itemId}`) ??
          (prefixMentionId !== undefined && instance.mentionSources.has(prefixMentionId)
            ? prefixMentionId
            : undefined);
        const candidateSources =
          knownSourceId !== undefined && instance.mentionSources.has(knownSourceId)
            ? [instance.mentionSources.get(knownSourceId)!]
            : [...instance.mentionSources.values()];
        if (candidateSources.length === 0) return '';
        for (const src of candidateSources) {
          const binding = bindingForPort(instance, src.port);
          if (!binding) continue;
          const candidateIds =
            prefixMentionId === src.id && strippedItemId !== undefined && strippedItemId.length > 0
              ? [strippedItemId, itemId]
              : [itemId];
          for (const candidateId of candidateIds) {
            try {
              const value = await invokePortCallback(
                binding,
                'mention.resolveContext',
                src.id,
                { id: candidateId },
                undefined,
                timeoutMs,
              );
              const text = typeof value === 'string' ? value.trim() : '';
              if (text.length > 0) return text;
            } catch {}
          }
        }
        return '';
      })(),
      new Promise<string>((resolve) => {
        fallbackTimer = setTimeout(() => resolve(''), timeoutMs);
      }),
    ]);
  } finally {
    if (fallbackTimer !== undefined) clearTimeout(fallbackTimer);
  }
}

registerPluginMentionContextResolver(resolvePluginMentionItemContext);

const toolHasPresentationMeta = (t: RegisteredToolInternal): boolean =>
  t.hasPresent || t.hasTitle || t.staticTitle !== undefined || t.titleTemplate !== undefined;

function resolveStaticOrTemplatedToolLabel(tool: RegisteredToolInternal, parsedArgs: Readonly<Record<string, unknown>>): string | undefined {
  if (tool.titleTemplate !== undefined) {
    const r = renderHostToolTitleTemplate(tool.titleTemplate, parsedArgs);
    if (r) return r;
  }
  if (tool.staticTitle !== undefined) {
    if (tool.staticTitle.includes('{{') && tool.staticTitle.includes('}}')) {
      const r = renderHostToolTitleTemplate(tool.staticTitle, parsedArgs);
      if (r) return r;
    }
    return tool.staticTitle;
  }
  return undefined;
}

function findMatchedDynamicTool(toolName: string): {
  instance: PluginSandboxInstance;
  tool: RegisteredToolInternal;
} | null {
  for (const instance of Object.values(instances)) {
    if (!instance) continue;
    const direct = instance.tools.get(toolName);
    if (direct && toolHasPresentationMeta(direct)) {
      return { instance, tool: direct };
    }
    const sanitizedPrefix = `${instance.pluginId.replace(/[^A-Za-z0-9_-]/g, '_')}__`;
    if (toolName.startsWith(sanitizedPrefix)) {
      const stripped = toolName.slice(sanitizedPrefix.length);
      const prefixed = instance.tools.get(stripped);
      if (prefixed && toolHasPresentationMeta(prefixed)) {
        return { instance, tool: prefixed };
      }
    }
  }
  return null;
}

export function resolvePluginToolPresentation(
  toolName: string,
  rawArg: string,
  toolCallId?: string,
): UiPluginToolPresentation | null {
  const matched = findMatchedDynamicTool(toolName);
  if (!matched) return null;
  const { instance: matchedInstance, tool: matchedTool } = matched;

  const cacheKey = `${toolName}\0${toolCallId ?? ''}\0${rawArg}`;
  if (cacheKey in toolPresentations) {
    return toolPresentations[cacheKey] ?? null;
  }
  if (toolPresentationInFlight.has(cacheKey)) return null;

  let parsedArgs: Record<string, unknown> = {};
  if (rawArg.trim().length > 0) {
    try {
      const parsed = JSON.parse(rawArg) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        parsedArgs = parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  const staticOrTemplated = resolveStaticOrTemplatedToolLabel(matchedTool, parsedArgs);
  if (!matchedTool.hasPresent && !matchedTool.hasTitle) {
    const p = staticOrTemplated !== undefined ? { label: staticOrTemplated } : null;
    toolPresentations[cacheKey] = p;
    return p;
  }

  const binding = bindingForPort(matchedInstance, matchedTool.port);
  if (!binding) return null;
  toolPresentationInFlight.add(cacheKey);
  void invokePortCallback(binding, 'tool.present', matchedTool.name, parsedArgs, undefined, 1500)
    .then((raw) => {
      if (raw && typeof raw === 'object') {
        const obj = raw as Record<string, unknown>;
        const rawLabel = typeof obj['label'] === 'string' && obj['label'].trim() ? obj['label'].trim() : undefined;
        const rawSummary = typeof obj['summary'] === 'string' && obj['summary'].trim() ? obj['summary'].trim() : undefined;
        if (rawLabel !== undefined || rawSummary !== undefined) {
          toolPresentations[cacheKey] = {
            label: rawLabel ?? staticOrTemplated ?? matchedTool.name,
            ...(rawSummary !== undefined ? { summary: rawSummary } : {}),
          };
          return;
        }
      }
      toolPresentations[cacheKey] = staticOrTemplated !== undefined ? { label: staticOrTemplated } : null;
    })
    .catch(() => {
      toolPresentations[cacheKey] = staticOrTemplated !== undefined ? { label: staticOrTemplated } : null;
    })
    .finally(() => {
      toolPresentationInFlight.delete(cacheKey);
    });

  return null;
}

export function updateUiPluginEnvironment(env: {
  theme?: 'light' | 'dark';
  locale?: string;
  hostKind?: 'desktop' | 'web';
  uriScheme?: 'kimi-code' | 'kimi-code-canary';
}): void {
  let changed = false;
  if (env.theme !== undefined && env.theme !== currentTheme.value) {
    currentTheme.value = env.theme;
    changed = true;
  }
  let localeChanged = false;
  if (env.locale !== undefined) {
    usePlugins().setPluginListLocale(env.locale);
    if (env.locale !== currentLocale.value) {
      currentLocale.value = env.locale;
      changed = true;
      localeChanged = true;
    }
  }
  if (env.hostKind !== undefined && env.hostKind !== currentHostKind.value) {
    currentHostKind.value = env.hostKind;
    changed = true;
  }
  if (env.uriScheme !== undefined && env.uriScheme !== currentUriScheme.value) {
    currentUriScheme.value = env.uriScheme;
    changed = true;
  }
  if (!changed) return;
  let titlesMutated = false;
  for (const instance of Object.values(instances)) {
    if (!instance) continue;
    if (localeChanged && refreshReactiveContributionTitles(instance)) {
      titlesMutated = true;
    }
    if (
      instance.booted ||
      instance.directPortAttached ||
      instance.auxiliaryPorts.size > 0
    ) {
      sendEventToInstance(instance, 'env.change', buildEnvPayload(instance));
    }
  }
  if (titlesMutated) {
    bumpRegistry();
  }
  if (localeChanged && env.locale !== undefined) {
    refreshLocalizedPluginMetadata(env.locale);
  }
}

function refreshLocalizedPluginMetadata(locale: string): void {
  const plugins = usePlugins();
  if (!hostStarted || !isUiPluginHostEnabled() || plugins.state.installed.length === 0) return;
  void plugins.refreshInstalledOnly(locale).then(() => {
    if (currentLocale.value === locale) syncPluginsWithShelf();
  });
}

export function configureUiPluginHostDelegates(next: UiPluginHostDelegates): void {
  delegates = { ...delegates, ...next };
}

let hostEnabledGetter: (() => boolean) | null = null;

function isUiPluginHostEnabled(): boolean {
  if (hostEnabledGetter !== null) {
    return hostEnabledGetter();
  }
  return configStore().experimentalFlags['ui_plugins'] === true;
}

export function startUiPluginHost(options?: {
  enabled?: () => boolean;
  theme?: () => 'light' | 'dark';
  locale?: () => string;
  hostKind?: 'desktop' | 'web';
  uriScheme?: 'kimi-code' | 'kimi-code-canary';
  delegates?: UiPluginHostDelegates;
}): () => void {
  const detected = detectDefaultHostEnvironment();
  currentHostKind.value = options?.hostKind ?? detected.hostKind;
  currentUriScheme.value = options?.uriScheme ?? detected.uriScheme;
  if (options?.enabled !== undefined) {
    hostEnabledGetter = options.enabled;
  }

  if (options?.delegates) {
    configureUiPluginHostDelegates(options.delegates);
  }
  if (typeof window !== 'undefined' && !windowListenerAttached) {
    window.addEventListener('message', handleWindowMessage);
    windowListenerAttached = true;
  }
  if (hostStarted) {
    if (isUiPluginHostEnabled()) {
      ensureWsBridgeAttached();
      void usePlugins().refreshInstalledOnly();
      syncPluginsWithShelf();
    }
    return () => {};
  }
  hostStarted = true;

  consumeWebPluginCallbackLocation();

  const stops: Array<() => void> = [];

  if (options?.theme) {
    stops.push(
      watch(
        options.theme,
        (theme) => {
          updateUiPluginEnvironment({ theme });
        },
        { immediate: true },
      ),
    );
  }
  if (options?.locale) {
    stops.push(
      watch(
        options.locale,
        (locale) => {
          updateUiPluginEnvironment({ locale });
        },
        { immediate: true },
      ),
    );
  }

  stops.push(
    watch(
      () => connectionStore().connectionGeneration,
      () => {
        ensureWsBridgeAttached();
      },
      { immediate: true },
    ),
  );

  stops.push(
    watch(
      () => useWorkspaceViews().activeWorkspaceId.value,
      () => {
        syncPluginsWithShelf();
      },
    ),
  );

  let lastPluginsListDigest: string | null = null;
  stops.push(
    watch(
      () =>
        usePlugins().state.installed
          .map((p) => `${p.id}\0${p.version ?? ''}\0${p.enabled ? '1' : '0'}\0${p.source}`)
          .join('\n'),
      (digest) => {
        if (lastPluginsListDigest !== null && lastPluginsListDigest !== digest) {
          emitPluginsListChanged();
        }
        lastPluginsListDigest = digest;
      },
      { immediate: true },
    ),
  );

  stops.push(
    onPluginsShelfMutated((event) => {
      ensureWsBridgeAttached();
      if (event.kind === 'settings' && event.pluginId !== undefined) {
        const targetPluginId = event.pluginId;
        const instance = instances[targetPluginId];
        if (instance && (instance.booted || instance.directPortAttached)) {
          void getClientApi()
            .resolvePluginSettings(targetPluginId)
            .then((resolved) => {
              if (instances[targetPluginId] === instance) {
                sendEventToInstance(instance, 'settings.change', resolved.settings);
              }
            })
            .catch(() => {});
        }
        return;
      }
      if (event.kind === 'reload' && event.pluginId !== undefined) {
        syncPluginsWithShelf(event.pluginId, {
          eagerBootPluginId: event.pluginId,
          preserveOpenViews: true,
        });
        emitPluginsListChanged();
        return;
      }
      if (event.kind === 'remove' && event.pluginId !== undefined) {
        setPluginBrowserAudioConsent(event.pluginId, undefined);
        openBrowserTimestampsByPlugin.delete(event.pluginId);
        lastBrowserAudioPromptDismissedAt.delete(event.pluginId);
      }
      syncPluginsWithShelf(
        event.kind === 'install' || event.kind === 'reload' || event.kind === 'governance'
          ? event.pluginId
          : undefined,
        { preserveOpenViews: true },
      );
      if (
        event.kind === 'install' ||
        event.kind === 'remove' ||
        event.kind === 'toggle'
      ) {
        emitPluginsListChanged();
      }
    }),
  );

  stops.push(
    onPluginGovernanceUpdated((pluginId, governance: AppPluginUiGovernance) => {
      const instance = instances[pluginId];
      if (!instance) {
        syncPluginsWithShelf(pluginId);
        return;
      }
      instance.effectivePermissions = governance.effectivePermissions;
      instance.declaredPermissions = governance.declaredPermissions;
      sendEventToInstance(instance, 'permissions.change', {
        effectiveScopes: [...(instance.effectivePermissions.scopes ?? [])],
      });
      syncPluginsWithShelf(pluginId);
    }),
  );

  stops.push(onPluginConversationFrame(handlePluginConversationFrame));

  let previousBusyBySession = new Map<string, boolean>();
  const activeEmittedTurnSessions = new Set<string>();
  stops.push(
    watch(
      () => sessionsStore().activeSessionId,
      (sessionId) => {
        if (sessionId) {
          activatePluginsForSessionOpen();
          emitPluginSessionEvent({ type: 'session.activated', sessionId });
        }
      },
      { immediate: true },
    ),
  );

  stops.push(watch(
    () => {
      const names = new Set<string>();
      for (const list of Object.values(approvalsStore().approvalsBySession)) for (const a of list ?? []) if (a.toolName) names.add(a.toolName);
      return [...names].toSorted().join('\0');
    },
    (digest) => { if (digest) for (const name of digest.split('\0')) if (name) activatePluginsForToolCall(name); },
    { immediate: true },
  ));

  const emitTurnStartedIfNeeded = (sid: string): void => {
    if (activeEmittedTurnSessions.has(sid)) return;
    activeEmittedTurnSessions.add(sid);
    const meta = resolveTurnStartPayload(sid);
    const payload = { turnId: meta.turnId, ...(meta.userText !== undefined ? { userText: meta.userText } : {}) };
    emitPluginSessionEvent({ type: 'turn.start', sessionId: sid, ...payload, data: payload });
  };

  const emitTurnEndedIfNeeded = (sid: string): void => {
    activeEmittedTurnSessions.delete(sid);
    pluginActiveTurnMetaBySession.delete(sid);
    pluginLiveTurnsBySession.delete(sid);
    emitPluginSessionEvent({ type: 'turn.end', sessionId: sid });
  };

  stops.push(
    watch(
      () =>
        sessionsStore().sessions.map(
          (s) => [s.id, s.busy, s.title, s.pendingInteraction ?? 'none'] as const,
        ),
      (entries) => {
        const nextBusy = new Map<string, boolean>();
        for (const [id, busy, , pending] of entries) {
          const wasBusy = previousBusyBySession.get(id);
          nextBusy.set(id, busy);
          if ((wasBusy === false || wasBusy === undefined) && busy) {
            emitTurnStartedIfNeeded(id);
          } else if (wasBusy === true && !busy) {
            emitTurnEndedIfNeeded(id);
            if (modeStore().pluginDevModeBySession[id]) {
              void syncUiPluginFromDevToolOutput();
            }
          }
          if (pending !== 'none') {
            emitPluginSessionEvent({
              type: 'interaction.pending',
              sessionId: id,
              data: { kind: pending },
            });
          }
        }
        previousBusyBySession = nextBusy;
      },
    ),
  );

  let previousWatchedRunning = new Map<string, boolean>();
  stops.push(
    watch(
      () => {
        const snap: Array<readonly [string, boolean]> = [];
        for (const sid of globalWatchedSessionRefs.keys()) {
          if (sessionsStore().sessions.some((s) => s.id === sid)) continue;
          snap.push([sid, agentStatesStore().running(sid, 'main')] as const);
        }
        return { version: globalWatchedSessionVersion.value, snap };
      },
      ({ snap: entries }) => {
        const nextMap = new Map<string, boolean>();
        for (const [sid, running] of entries) {
          const wasRunning = previousWatchedRunning.get(sid);
          nextMap.set(sid, running);
          if ((wasRunning === false || wasRunning === undefined) && running) {
            emitTurnStartedIfNeeded(sid);
          } else if (wasRunning === true && !running) {
            emitTurnEndedIfNeeded(sid);
          }
        }
        previousWatchedRunning = nextMap;
      },
    ),
  );

  const watchSessionDigest = <T>(collectIds: () => Iterable<string>, buildVal: (sid: string) => T, emitChanged: (sid: string, val: T, isNew: boolean) => void) => {
    const prevMap = new Map<string, string>();
    let captured = false;
    stops.push(watch(
      () => {
        const snap: Array<readonly [string, T, string]> = [];
        for (const sid of new Set(collectIds())) if (sid) { const v = buildVal(sid); snap.push([sid, v, JSON.stringify(v)] as const); }
        return snap;
      },
      (entries) => {
        if (!captured) { for (const [sid, , d] of entries) prevMap.set(sid, d); captured = true; return; }
        const seen = new Set<string>();
        for (const [sid, val, d] of entries) { seen.add(sid); const prev = prevMap.get(sid); prevMap.set(sid, d); if (prev === undefined || prev !== d) emitChanged(sid, val, prev === undefined); }
        for (const sid of Array.from(prevMap.keys())) if (!seen.has(sid)) prevMap.delete(sid);
      },
      { immediate: true },
    ));
  };
  watchSessionDigest(() => [...sessionsStore().sessions.map((s) => s.id), ...Object.keys(agentStatesStore().bySession), ...globalWatchedSessionRefs.keys()], buildSessionTodos, (sid, todos, isNew) => { if (!isNew || todos.length > 0) emitPluginSessionEvent({ type: 'todos.updated', sessionId: sid, todos, data: { todos } }); });
  watchSessionDigest(() => [...sessionsStore().sessions.map((s) => s.id), ...Object.keys(agentStatesStore().bySession), ...Object.keys(modeStore().planModeBySession), ...Object.keys(modeStore().planArmedBySession), ...Object.keys(modeStore().swarmModeBySession), ...Object.keys(modeStore().towerModeBySession), ...Object.keys(modeStore().pluginModesBySession), ...Object.keys(modeStore().thinkingBySession), ...Object.keys(permissionsStore().explicit), ...Object.keys(permissionsStore().modes), ...globalWatchedSessionRefs.keys()], buildSessionModes, (sid, modes, isNew) => { if (!isNew) emitPluginSessionEvent({ type: 'modes.updated', sessionId: sid, modes, data: { modes } }); });
  stops.push(
    watch(
      () => sessionsStore().activeSessionId,
      (sid) => {
        if (!sid || !isUiPluginHostEnabled()) return;
        void getClientApi()
          .getSessionPluginModes?.(sid)
          ?.then((modes) => {
            syncedPluginModesSessions.add(sid);
            foldDaemonPluginModes(modeStore(), sid, modes);
            modeStore().savePluginModesToStorage();
          })
          .catch(() => {});
      },
      { immediate: true },
    ),
  );

  stops.push(
    watch(
      () => ({ ...goalStore().goalBySession }),
      (goals, prevGoals) => {
        for (const [sid, goal] of Object.entries(goals)) {
          if (goal !== prevGoals?.[sid]) {
            emitPluginSessionEvent({ type: 'goal.updated', sessionId: sid, data: goal });
          }
        }
      },
    ),
  );

  stops.push(
    watch(
      () => {
        const sid = sessionsStore().activeSessionId ?? '';
        const approvalsCount = approvalsStore().approvalsBySession[sid]?.length ?? 0;
        const questionsCount = approvalsStore().questionsBySession[sid]?.length ?? 0;
        return [sid, approvalsCount, questionsCount] as const;
      },
      ([sid, approvalsCount, questionsCount], prev) => {
        if (!sid) return;
        const prevApprovals = prev && prev[0] === sid ? prev[1] : 0;
        const prevQuestions = prev && prev[0] === sid ? prev[2] : 0;
        if (approvalsCount > prevApprovals || questionsCount > prevQuestions) {
          emitPluginSessionEvent({
            type: 'interaction.pending',
            sessionId: sid,
            data: { approvals: approvalsCount, questions: questionsCount },
          });
        }
      },
    ),
  );

  stops.push(
    watch(
      () => {
        const snap: Array<readonly [string, number, number]> = [];
        const activeSid = sessionsStore().activeSessionId;
        for (const sid of globalWatchedSessionRefs.keys()) {
          if (sid === activeSid || sessionsStore().sessions.some((s) => s.id === sid)) continue;
          snap.push([
            sid,
            approvalsStore().approvalsBySession[sid]?.length ?? 0,
            approvalsStore().questionsBySession[sid]?.length ?? 0,
          ] as const);
        }
        return { version: globalWatchedSessionVersion.value, snap };
      },
      ({ snap }, prev) => {
        const prevCounts = new Map<string, readonly [number, number]>();
        for (const [sid, approvals, questions] of prev?.snap ?? []) {
          prevCounts.set(sid, [approvals, questions] as const);
        }
        for (const [sid, approvals, questions] of snap) {
          const [prevApprovals, prevQuestions] = prevCounts.get(sid) ?? [0, 0];
          if (approvals > prevApprovals || questions > prevQuestions) {
            emitPluginSessionEvent({
              type: 'interaction.pending',
              sessionId: sid,
              data: { approvals, questions },
            });
          }
        }
      },
    ),
  );

  stops.push(
    watch(
      isUiPluginHostEnabled,
      (enabled) => {
        if (!enabled) {
          for (const existingId of Object.keys(instances)) {
            if (!instances[existingId]?.directPortAttached) {
              teardownUiPlugin(existingId);
            }
          }
          return;
        }
        ensureWsBridgeAttached();
        for (const summary of usePlugins().state.installed) {
          const fp = pendingApprovalFingerprintFor(summary);
          if (fp !== null) {
            seenPendingApprovalFingerprints.set(summary.id, fp);
          }
        }
        void usePlugins()
          .refreshInstalledOnly()
          .then(() => {
            syncPluginsWithShelf();
          });
      },
      { immediate: true },
    ),
  );

  stopShelfListeners = stops;

  return () => {
    stopUiPluginHost();
  };
}

export function stopUiPluginHost(): void {
  for (const stop of stopShelfListeners) stop();
  stopShelfListeners = [];
  hostStarted = false;
  initialShelfSynced = false;
  pendingApprovalBaselineCaptured = false;
  seenPendingApprovalFingerprints.clear();
  inFlightAutoApprovalIds.clear();
  hostEnabledGetter = null;
  usePlugins().setPluginListLocale(undefined);
  if (typeof window !== 'undefined' && windowListenerAttached) {
    window.removeEventListener('message', handleWindowMessage);
    windowListenerAttached = false;
  }
  attachedEventConn?.setPluginBridgeHandlers?.(null);
  attachedEventConn = null;
  if (pendingRuntimePermissionRequest.value) {
    pendingRuntimePermissionRequest.value.resolve(false);
    pendingRuntimePermissionRequest.value = null;
  }
  for (const id of Object.keys(instances)) {
    teardownUiPlugin(id, { suppressRouteSync: true });
  }
  globalWatchedSessionRefs.clear();
  globalWatchedSessionVersion.value += 1;
  syncedPluginModesSessions.clear();
  pluginStreamStates.clear();
  seenConversationFrames = new WeakMap<object, Set<string>>();
  pluginLiveTurnsBySession.clear();
  pluginActiveTurnMetaBySession.clear();
  lastSubmittedPromptBySession.clear();
}

export function __resetUiPluginHostForTests(): void {
  stopUiPluginHost();
  runtimePermissionPromptChain = Promise.resolve();
  for (const key of Object.keys(toolPresentations)) {
    delete toolPresentations[key];
  }
  for (const key of Object.keys(pluginDiagnostics)) {
    delete pluginDiagnostics[key];
  }
  for (const key of Object.keys(pluginCrashErrors)) {
    delete pluginCrashErrors[key];
  }
  toolPresentationInFlight.clear();
  pendingDeepLinksByPlugin.clear();
  mentionItemSourceByKey.clear();
  installedFingerprints.clear();
  seenPendingApprovalFingerprints.clear();
  inFlightAutoApprovalIds.clear();
  for (const controller of inFlightNetFetches.values()) {
    controller.abort();
  }
  inFlightNetFetches.clear();
  for (const controller of inFlightBackendCalls.values()) {
    controller.abort();
  }
  inFlightBackendCalls.clear();
  inFlightSaveFilePlugins.clear();
  pluginToastTimestamps.clear();
  inFlightOpenBrowserPlugins.clear();
  openBrowserTimestampsByPlugin.clear();
  lastBrowserAudioPromptDismissedAt.clear();
  for (const key of Object.keys(pluginBrowserAudioStates)) {
    delete pluginBrowserAudioStates[key];
  }
  browserAudioStatesHydrated = false;
  pendingApprovalBaselineCaptured = false;
  globalWatchedSessionRefs.clear();
  globalWatchedSessionVersion.value = 0;
  pluginStreamStates.clear();
  seenConversationFrames = new WeakMap<object, Set<string>>();
  pluginLiveTurnsBySession.clear();
  pluginActiveTurnMetaBySession.clear();
  lastSubmittedPromptBySession.clear();
  keepAliveHiddenPanelsLru.value = [];
  sessionInfoPanelOpen.value = false;
  activePluginPageKey.value = null;
  activeHostTarget.value = null;
  delegates = {};
  currentTheme.value = 'light';
  currentLocale.value = 'en';
  currentHostKind.value = 'desktop';
  currentUriScheme.value = 'kimi-code';
  pluginPageOrder.value = readPluginPageOrder();
  bumpRegistry();
}

function readPluginPageOrder(): string[] {
  const raw = safeGetString(STORAGE_KEYS.uiPluginPageOrder);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((key): key is string => typeof key === 'string')
      : [];
  } catch {
    return [];
  }
}

const pluginPageOrder = ref<string[]>(readPluginPageOrder());

function installedAtRank(installedAt: string | undefined): number {
  const ms = installedAt === undefined ? Number.NaN : Date.parse(installedAt);
  return Number.isFinite(ms) ? ms : Number.POSITIVE_INFINITY;
}

function compareInstallOrder(
  a: Pick<PluginSandboxInstance, 'pluginId' | 'installedAt'>,
  b: Pick<PluginSandboxInstance, 'pluginId' | 'installedAt'>,
): number {
  const aRank = installedAtRank(a.installedAt);
  const bRank = installedAtRank(b.installedAt);
  if (aRank !== bRank) return aRank < bRank ? -1 : 1;
  return a.pluginId.localeCompare(b.pluginId);
}

function orderedInstances(): PluginSandboxInstance[] {
  return Object.values(instances)
    .filter((instance): instance is PluginSandboxInstance => Boolean(instance))
    .toSorted(compareInstallOrder);
}

function applyPluginPageOrder<T extends { key: string }>(list: readonly T[], order: readonly string[]): T[] {
  if (order.length === 0) return [...list];
  const rank = new Map(order.map((key, index) => [key, index]));
  return list
    .map((entry, index) => ({ entry, index, rank: rank.get(entry.key) ?? Number.POSITIVE_INFINITY }))
    .toSorted((a, b) => (a.rank !== b.rank ? (a.rank < b.rank ? -1 : 1) : a.index - b.index))
    .map(({ entry }) => entry);
}

const registeredPages: ComputedRef<UiPluginPageEntry[]> = computed(() => {
  if (registryVersion.value < 0) return [];
  const list: UiPluginPageEntry[] = [];
  for (const instance of orderedInstances()) {
    if (instance.disabledCapabilities.has('pages')) continue;
    const boundPageIds = getBoundMarketplacePageIds(instance.manifest);
    for (const page of instance.pages.values()) {
      if (boundPageIds.has(page.id)) continue;
      list.push(page);
    }
  }
  return applyPluginPageOrder(list, pluginPageOrder.value);
});

const registeredMarketplacePages: ComputedRef<UiPluginMarketplacePageEntry[]> = computed(() => {
  if (registryVersion.value < 0) return [];
  const list: UiPluginMarketplacePageEntry[] = [];
  for (const instance of orderedInstances()) {
    if (instance.disabledCapabilities.has('marketplaces')) continue;
    const allowed =
      hasScopePermission(instance.effectivePermissions, 'plugins:manage') ||
      (instance.needsPermissionApproval &&
        hasScopePermission(instance.declaredPermissions, 'plugins:manage'));
    if (!allowed) continue;
    list.push(...instance.marketplacePages.values());
  }
  return list;
});

const registeredPanels: ComputedRef<UiPluginPanelEntry[]> = computed(() => {
  if (registryVersion.value < 0) return [];
  const list: UiPluginPanelEntry[] = [];
  for (const instance of orderedInstances()) {
    if (instance.disabledCapabilities.has('panels')) continue;
    list.push(...instance.panels.values());
  }
  return list;
});

const registeredSelectionActions: ComputedRef<UiPluginSelectionActionEntry[]> = computed(() => {
  if (registryVersion.value < 0) return [];
  const list: UiPluginSelectionActionEntry[] = [];
  for (const instance of orderedInstances()) {
    for (const action of instance.manifest.selectionActions ?? []) {
      const icon = resolvePluginContributionIcon({
        pluginId: instance.pluginId, rawIcon: action.icon, fallbackPluginIcon: instance.pluginIcon ?? instance.manifest.icon,
        assetToken: instance.assetToken, bootNonce: instance.bootNonce, effectivePermissions: instance.effectivePermissions,
      });
      const title = resolveEffectiveContributionTitle(instance, 'selectionActions', action.id, undefined, action.title);
      list.push({ key: `${instance.pluginId}:${action.id}`, pluginId: instance.pluginId, id: action.id, title, icon: icon.icon, iconName: icon.iconName, ...(icon.iconUrl !== undefined ? { iconUrl: icon.iconUrl } : {}) });
    }
  }
  return list;
});

const registeredSessionCards: ComputedRef<UiPluginSessionCardEntry[]> = computed(() => {
  if (registryVersion.value < 0) return [];
  const list: Array<{ card: UiPluginSessionCardEntry; instanceIndex: number; declarationIndex: number }> = [];
  orderedInstances().forEach((instance, instanceIndex) => {
    if (instance.disabledCapabilities.has('sessionCards')) return;
    let declarationIndex = 0;
    for (const card of instance.sessionCards.values()) {
      list.push({ card, instanceIndex, declarationIndex });
      declarationIndex += 1;
    }
  });
  return list
    .toSorted((a, b) =>
      a.card.order !== b.card.order
        ? a.card.order - b.card.order
        : a.instanceIndex !== b.instanceIndex
          ? a.instanceIndex - b.instanceIndex
          : a.declarationIndex - b.declarationIndex,
    )
    .map(({ card }) => card);
});

export function canMovePluginPageOrder(pageKey: string, direction: 'up' | 'down'): boolean {
  const keys = registeredPages.value.map((page) => page.key);
  const index = keys.indexOf(pageKey);
  if (index < 0 || keys.length < 2) return false;
  return direction === 'up' ? index > 0 : index < keys.length - 1;
}

export function movePluginPageOrder(pageKey: string, direction: 'up' | 'down'): boolean {
  if (!canMovePluginPageOrder(pageKey, direction)) return false;
  const keys = registeredPages.value.map((page) => page.key);
  const index = keys.indexOf(pageKey);
  const target = direction === 'up' ? index - 1 : index + 1;
  [keys[index], keys[target]] = [keys[target]!, keys[index]!];
  const visible = new Set(keys);
  const next = [...keys, ...pluginPageOrder.value.filter((key) => !visible.has(key))];
  pluginPageOrder.value = next;
  safeSetJson(STORAGE_KEYS.uiPluginPageOrder, next);
  return true;
}

function resolveInstanceBrandIcon(instance: PluginSandboxInstance): {
  pluginIcon: IconName;
  pluginIconDataUri?: string;
} {
  const candidate = instance.pluginIcon ?? instance.manifest.icon;
  const rawPluginIcon = typeof candidate === 'string' && candidate.trim() ? candidate.trim() : undefined;
  const resolved = resolvePluginContributionIcon({
    pluginId: instance.pluginId,
    rawIcon: rawPluginIcon,
    assetToken: instance.assetToken,
    bootNonce: instance.bootNonce,
    effectivePermissions: instance.effectivePermissions,
  });
  const pluginIcon = resolvePluginIcon(rawPluginIcon, resolved.iconName);
  const pluginIconDataUri =
    rawPluginIcon !== undefined && isSafePluginDataImageUri(rawPluginIcon)
      ? rawPluginIcon
      : resolved.iconUrl;
  return {
    pluginIcon,
    ...(pluginIconDataUri !== undefined ? { pluginIconDataUri } : {}),
  };
}

const registeredModes: ComputedRef<UiPluginModeEntry[]> = computed(() => {
  if (registryVersion.value < 0) return [];
  const list: UiPluginModeEntry[] = [];
  for (const instance of orderedInstances()) {
    if (instance.disabledCapabilities.has('modes')) continue;
    const brand = resolveInstanceBrandIcon(instance);
    for (const mode of instance.manifest.modes ?? []) {
      const copy = resolveEffectiveModeCopy(instance, mode);
      const rawModeIcon = typeof mode.icon === 'string' ? mode.icon.trim() : '';
      let icon: IconName = 'sparkles';
      let iconDataUri: string | undefined;
      if (rawModeIcon.length > 0) {
        const resolvedMode = resolvePluginContributionIcon({
          pluginId: instance.pluginId,
          rawIcon: rawModeIcon,
          assetToken: instance.assetToken,
          bootNonce: instance.bootNonce,
          effectivePermissions: instance.effectivePermissions,
        });
        icon =
          resolveBuiltinIconName(rawModeIcon) ??
          (resolvedMode.iconName !== 'plugin' ? resolvedMode.iconName : 'sparkles');
        iconDataUri = isSafePluginDataImageUri(rawModeIcon) ? rawModeIcon : resolvedMode.iconUrl;
      }
      list.push({
        key: `${instance.pluginId}:${mode.id}`,
        pluginId: instance.pluginId,
        pluginDisplayName: instance.displayName,
        id: mode.id,
        title: copy.title,
        ...(copy.description !== undefined ? { description: copy.description } : {}),
        icon,
        ...(iconDataUri !== undefined ? { iconDataUri } : {}),
        pluginIcon: brand.pluginIcon,
        ...(brand.pluginIconDataUri !== undefined
          ? { pluginIconDataUri: brand.pluginIconDataUri }
          : {}),
        ...(mode.slashCommand !== undefined ? { slashCommand: mode.slashCommand } : {}),
        ...(mode.tools !== undefined ? { tools: mode.tools } : {}),
      });
    }
  }
  return list;
});

const pluginSlashCommands: ComputedRef<SlashCommand[]> = computed(() => {
  if (registryVersion.value < 0) return [];
  const allCmds: Array<{
    name: string;
    slashName: string;
    pluginId: string;
    pluginDisplayName: string;
    description: string;
    noArgs?: boolean;
    pluginIcon: IconName;
    pluginIconDataUri?: string;
  }> = [];
  const countByName = new Map<string, number>();

  for (const mode of registeredModes.value) {
    if (!mode.slashCommand) continue;
    const lower = mode.slashCommand.toLowerCase();
    if (RESERVED_BUILTIN_SLASH_COMMANDS.has(lower)) continue;
    allCmds.push({
      name: mode.slashCommand,
      slashName: `/${mode.slashCommand}`,
      pluginId: mode.pluginId,
      pluginDisplayName: mode.pluginDisplayName,
      description: mode.description ?? mode.title,
      pluginIcon: mode.pluginIcon,
      ...(mode.pluginIconDataUri !== undefined
        ? { pluginIconDataUri: mode.pluginIconDataUri }
        : {}),
    });
    countByName.set(lower, (countByName.get(lower) ?? 0) + 1);
  }

  for (const instance of Object.values(instances)) {
    if (
      !instance ||
      instance.disabledCapabilities.has('commands') ||
      !hasScopePermission(instance.effectivePermissions, 'commands:register')
    ) {
      continue;
    }
    const brand = resolveInstanceBrandIcon(instance);
    for (const cmd of instance.commands.values()) {
      const lower = cmd.name.toLowerCase();
      allCmds.push({
        ...cmd,
        pluginIcon: brand.pluginIcon,
        ...(brand.pluginIconDataUri !== undefined
          ? { pluginIconDataUri: brand.pluginIconDataUri }
          : {}),
      });
      countByName.set(lower, (countByName.get(lower) ?? 0) + 1);
    }
  }
  return allCmds.map((cmd) => {
    const collided = (countByName.get(cmd.name.toLowerCase()) ?? 0) > 1;
    const brandMeta = {
      pluginIcon: cmd.pluginIcon,
      ...(cmd.pluginIconDataUri !== undefined
        ? { pluginIconDataUri: cmd.pluginIconDataUri }
        : {}),
      pluginDisplayName: cmd.pluginDisplayName,
    };
    if (!collided) {
      return {
        name: cmd.slashName,
        desc: cmd.description,
        ...(cmd.noArgs ? { noArgs: true } : {}),
        ...brandMeta,
      };
    }
    return {
      name: `/${cmd.pluginId}:${cmd.name}`,
      desc: `[${cmd.pluginDisplayName}] ${cmd.description}`,
      ...(cmd.noArgs ? { noArgs: true } : {}),
      ...brandMeta,
    };
  });
});

const pluginMentionSources: ComputedRef<UiPluginMentionSourceEntry[]> = computed(() => {
  if (registryVersion.value < 0) return [];
  const list: UiPluginMentionSourceEntry[] = [];
  for (const instance of Object.values(instances)) {
    if (
      !instance ||
      instance.disabledCapabilities.has('mentions') ||
      !hasScopePermission(instance.effectivePermissions, 'mentions:register')
    ) {
      continue;
    }
    list.push(...instance.mentionSources.values());
  }
  return list;
});

const activeHostFrames: ComputedRef<UiPluginHostFrameDescriptor[]> = computed(() => {
  if (registryVersion.value < 0) return [];
  const list: UiPluginHostFrameDescriptor[] = [];
  for (const instance of Object.values(instances)) {
    if (!instance || !instance.booted || !instance.src) continue;
    list.push({
      pluginId: instance.pluginId,
      version: instance.version,
      bootKey: instance.bootKey,
      handshakeNonce: instance.handshakeNonce,
      src: instance.src,
      main: instance.manifest.main ?? '',
      sandbox: instance.sandbox,
      allow: instance.allow,
    });
  }
  return list;
});

const keptAlivePanelKeys: ComputedRef<readonly string[]> = computed(
  () => keepAliveHiddenPanelsLru.value,
);

const activePluginDevMode: ComputedRef<boolean> = computed(() => useSessionModes().pluginDevMode.value);

function setActivePluginDevMode(on: boolean): void {
  useSessionModes().setPluginDevMode(on);
}

function toggleActivePluginDevMode(): void {
  useSessionModes().togglePluginDevMode();
}

export function useUiPlugins(): {
  pluginDevMode: ComputedRef<boolean>;
  setPluginDevMode: (on: boolean) => void;
  togglePluginDevMode: () => void;
  pages: ComputedRef<UiPluginPageEntry[]>;
  marketplacePages: ComputedRef<UiPluginMarketplacePageEntry[]>;
  panels: ComputedRef<UiPluginPanelEntry[]>;
  sessionCards: ComputedRef<UiPluginSessionCardEntry[]>;
  selectionActions: ComputedRef<UiPluginSelectionActionEntry[]>;
  modes: ComputedRef<UiPluginModeEntry[]>;
  canMovePageOrder: typeof canMovePluginPageOrder;
  movePageOrder: typeof movePluginPageOrder;
  slashCommands: ComputedRef<SlashCommand[]>;
  mentionSources: ComputedRef<UiPluginMentionSourceEntry[]>;
  pendingRuntimePermissionRequest: Ref<UiPluginRuntimePermissionRequest | null>;
  hostFrames: ComputedRef<UiPluginHostFrameDescriptor[]>;
  keptAlivePanelKeys: ComputedRef<readonly string[]>;
  pluginDiagnostics: Record<string, UiPluginDiagnosticEntry[]>;
  pluginCrashErrors: Record<string, string | null>;
  activePluginPageKey: Ref<string | null>;
  activeHostTarget: Ref<{ pluginId: string; viewKind: UiPluginHostViewKind; viewId: string } | null>;
  openPluginPage: typeof openPluginPage;
  closePluginPage: typeof closePluginPage;
  setActivePluginHostTarget: typeof setActivePluginHostTarget;
  setSessionInfoPanelOpen: typeof setSessionInfoPanelOpen;
  activateSessionHookAndToolPlugins: typeof activateSessionHookAndToolPlugins;
  ensurePluginSandboxBooted: typeof ensurePluginSandboxBooted;
  reloadUiPlugin: typeof reloadUiPlugin;
  reloadPluginSandbox: typeof reloadPluginSandbox;
  requestPermissionApproval: typeof requestPluginPermissionApproval;
  touchKeepAlivePluginPanel: typeof touchKeepAlivePluginPanel;
  removeKeepAlivePluginPanel: typeof removeKeepAlivePluginPanel;
  isPluginPanelKeptAlive: typeof isPluginPanelKeptAlive;
  triggerSessionCardAction: typeof triggerPluginSessionCardAction;
  triggerSessionCardToggle: typeof triggerPluginSessionCardToggle;
  triggerSelectionAction: typeof triggerPluginSelectionAction;
  ensurePageFrame: typeof ensurePluginPageFrame;
  teardownPageFrame: typeof teardownPluginPageFrame;
  registerPageIframeWindow: typeof registerPageIframeWindow;
  ensureSessionCardFrame: typeof ensurePluginSessionCardFrame;
  teardownSessionCardFrame: typeof teardownPluginSessionCardFrame;
  registerSessionCardIframeWindow: typeof registerSessionCardIframeWindow;
  runSlashCommand: typeof runPluginSlashCommand;
  findSlashCommand: typeof findPluginSlashCommand;
  searchMentionSource: typeof searchPluginMentionSource;
  resolveMentionContext: typeof resolvePluginMentionItemContext;
  resolveToolPresentation: typeof resolvePluginToolPresentation;
  dispatchDeepLink: typeof dispatchPluginDeepLink;
  clearPluginDiagnostics: typeof clearPluginDiagnostics;
  reportPluginSandboxCrash: typeof reportPluginSandboxCrash;
  dismissPluginCrashError: typeof dismissPluginCrashError;
  pluginBrowserAudioStates: Record<string, PluginBrowserAudioConsentState>;
  getPluginBrowserAudioConsent: typeof getPluginBrowserAudioConsent;
  setPluginBrowserAudioConsent: typeof setPluginBrowserAudioConsent;
} {
  ensureBrowserAudioStatesHydrated();
  return {
    pluginDevMode: activePluginDevMode,
    setPluginDevMode: setActivePluginDevMode,
    togglePluginDevMode: toggleActivePluginDevMode,
    pages: registeredPages,
    marketplacePages: registeredMarketplacePages,
    panels: registeredPanels,
    sessionCards: registeredSessionCards,
    selectionActions: registeredSelectionActions,
    modes: registeredModes,
    canMovePageOrder: canMovePluginPageOrder,
    movePageOrder: movePluginPageOrder,
    slashCommands: pluginSlashCommands,
    mentionSources: pluginMentionSources,
    pendingRuntimePermissionRequest,
    hostFrames: activeHostFrames,
    keptAlivePanelKeys,
    pluginDiagnostics,
    pluginCrashErrors,
    activePluginPageKey,
    activeHostTarget,
    openPluginPage,
    closePluginPage,
    setActivePluginHostTarget,
    setSessionInfoPanelOpen,
    activateSessionHookAndToolPlugins,
    ensurePluginSandboxBooted,
    reloadUiPlugin,
    reloadPluginSandbox,
    requestPermissionApproval: requestPluginPermissionApproval,
    touchKeepAlivePluginPanel,
    removeKeepAlivePluginPanel,
    isPluginPanelKeptAlive,
    triggerSessionCardAction: triggerPluginSessionCardAction,
    triggerSessionCardToggle: triggerPluginSessionCardToggle,
    triggerSelectionAction: triggerPluginSelectionAction,
    ensurePageFrame: ensurePluginPageFrame,
    teardownPageFrame: teardownPluginPageFrame,
    registerPageIframeWindow,
    ensureSessionCardFrame: ensurePluginSessionCardFrame,
    teardownSessionCardFrame: teardownPluginSessionCardFrame,
    registerSessionCardIframeWindow,
    runSlashCommand: runPluginSlashCommand,
    findSlashCommand: findPluginSlashCommand,
    searchMentionSource: searchPluginMentionSource,
    resolveMentionContext: resolvePluginMentionItemContext,
    resolveToolPresentation: resolvePluginToolPresentation,
    dispatchDeepLink: dispatchPluginDeepLink,
    clearPluginDiagnostics,
    reportPluginSandboxCrash,
    dismissPluginCrashError,
    pluginBrowserAudioStates,
    getPluginBrowserAudioConsent,
    setPluginBrowserAudioConsent,
  };
}
