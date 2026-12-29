
import type { InjectionKey, ComputedRef, Ref } from 'vue';
import type { TaskItem } from '../core/client/types';
import type {
  AppEvent,
  AppSessionRatingResponse,
  AppSessionRatingView,
  TurnFileHistoryChange,
  TurnFileHistoryContent,
} from '../core/api';
import type { SwarmMember } from '../core/client';

export const MobilePredictionHostKey: InjectionKey<Ref<HTMLElement | null>> = Symbol('mobilePredictionHost');
export const LatestNotifyToolCallIdKey: InjectionKey<ComputedRef<string | undefined>> = Symbol('latestNotifyToolCallId');
export const NotifyUserEnabledKey: InjectionKey<ComputedRef<boolean>> = Symbol('notifyUserEnabled');

export interface ProductTracker {
  track(event: string, payload?: Record<string, unknown>): void;
}

export interface OperationFailureOptions {
  title?: string;
  message?: string;
  sessionId?: string;
}

export type OperationFailureReporter = (
  operation: string,
  err: unknown,
  opts?: OperationFailureOptions,
) => void;

export const noopProductTracker: ProductTracker = {
  track: () => {},
};

let activeProductTracker: ProductTracker = noopProductTracker;

export function setProductTracker(tracker: ProductTracker): void {
  activeProductTracker = tracker;
}

export function track(event: string, payload?: Record<string, unknown>): void {
  activeProductTracker.track(event, payload);
}

export const ResolveAgentTaskIdKey: InjectionKey<(toolCallId: string) => string | undefined> =
  Symbol('resolveAgentTaskId');

export const ResolveAgentModelKey: InjectionKey<
  (toolCallId: string, agentId?: string) => { display?: string; effort?: string } | undefined
> = Symbol('resolveAgentModel');

export const ResolveAgentTaskStateKey: InjectionKey<
  (toolCallId: string, agentId: string | undefined) => TaskItem['state'] | undefined
> = Symbol('resolveAgentTaskState');

export const ResolveDetachableTaskKey: InjectionKey<(toolCallId: string) => boolean> =
  Symbol('resolveDetachableTask');

export const ResolveSwarmMembersKey: InjectionKey<(toolCallId: string) => SwarmMember[] | undefined> =
  Symbol('resolveSwarmMembers');

export const ModelDisplayKey: InjectionKey<(alias: string | undefined) => string | undefined> =
  Symbol('modelDisplay');

export type TurnFileChangesResult = readonly TurnFileHistoryChange[] | undefined | 'cancelled';

export interface FetchTurnFileChanges {
  (turnId: number): Promise<TurnFileChangesResult>;
  getSignal(): AbortSignal | undefined;
  peek?(turnId: number): TurnFileChangesResult;
}

export const FetchTurnFileChangesKey: InjectionKey<FetchTurnFileChanges | undefined> =
  Symbol('fetchTurnFileChanges');

export const FetchTurnFileContentKey: InjectionKey<
  (
    turnId: number,
    path: string,
    phase: 'start' | 'end',
    sessionId?: string,
    agentId?: string,
  ) => Promise<TurnFileHistoryContent | undefined>
> = Symbol('fetchTurnFileContent');

export const SubagentEffortKey: InjectionKey<(effort: string | undefined) => string | undefined> =
  Symbol('subagentEffort');

export interface OpenInAppEntry {
  id: string;
  label: string;
  preferred?: boolean;
}

export interface OpenInService {
  catalog(kind?: 'dir' | 'file', filePath?: string): Promise<OpenInAppEntry[]>;
  open(appId: string, target: { path: string; line?: number; isDirectory?: boolean }): Promise<boolean>;
  icon(appId: string): string;
}

export const OpenInServiceKey: InjectionKey<OpenInService> = Symbol('openInService');

export interface SessionRatingBinding {
  view(sessionId: string): AppSessionRatingView;
  shown(sessionId: string, appearanceId: string): void;
  select(sessionId: string, appearanceId: string, response: AppSessionRatingResponse): void;
  undo(sessionId: string, appearanceId: string): void;
}

export const SessionRatingKey: InjectionKey<SessionRatingBinding> = Symbol('sessionRating');

export const SelectionContextMenuKey: InjectionKey<(selectionText: string) => void> = Symbol('selectionContextMenu');

export type ComposerKeymapAction = 'send' | 'newline' | 'swallow';

export interface ComposerKeyBinding {
  matches(e: KeyboardEvent): boolean;
}

export interface ComposerKeymapContext {
  expanded: boolean;
}

export type ComposerKeymapResolver = (
  action: ComposerKeymapAction,
  ctx: ComposerKeymapContext,
) => ComposerKeyBinding | null;

const defaultComposerKeymapResolver: ComposerKeymapResolver = (action, ctx) => {
  if (action === 'newline') {
    return {
      matches: (e) => e.key === 'Enter' && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey,
    };
  }
  if (action === 'send') {
    return {
      matches: (e) =>
        e.key === 'Enter' && !e.shiftKey && !e.altKey && (e.metaKey || e.ctrlKey || !ctx.expanded),
    };
  }
  return null;
};

let activeComposerKeymapResolver: ComposerKeymapResolver = defaultComposerKeymapResolver;

export function setComposerKeymapResolver(resolver: ComposerKeymapResolver | null): void {
  activeComposerKeymapResolver = resolver ?? defaultComposerKeymapResolver;
}

export function resolveComposerBinding(
  action: ComposerKeymapAction,
  ctx: ComposerKeymapContext,
): ComposerKeyBinding | null {
  return activeComposerKeymapResolver(action, ctx);
}

export type RevealInFolder = (path: string) => Promise<boolean>;

export const RevealInFolderKey: InjectionKey<RevealInFolder | undefined> = Symbol('revealInFolder');

export const InsertPathMentionKey: InjectionKey<((path: string, kind: 'file' | 'folder') => void) | undefined> =
  Symbol('insertPathMention');

export interface ProjectFileMentionTarget {
  readonly kind: 'file' | 'folder';
  readonly path?: string;
  readonly file?: File;
}

export const MentionProjectFileKey: InjectionKey<((target: ProjectFileMentionTarget) => Promise<boolean> | boolean) | undefined> =
  Symbol('mentionProjectFile');

export const OpenWithDefaultAppKey: InjectionKey<RevealInFolder | undefined> = Symbol('openWithDefaultApp');

export type SessionCreatedSource =
  | 'sidebar'
  | 'shortcut'
  | 'menu'
  | 'jump_list'
  | 'tray'
  | 'notification'
  | 'search'
  | 'slash_command'
  | 'mention'
  | 'deep_link';

let sessionIntentConsumer: ((fallback: SessionCreatedSource) => SessionCreatedSource) | null = null;

export function setSessionIntentConsumer(
  consumer: ((fallback: SessionCreatedSource) => SessionCreatedSource) | null,
): void {
  sessionIntentConsumer = consumer;
}

export function consumeSessionIntent(fallback: SessionCreatedSource): SessionCreatedSource {
  return sessionIntentConsumer?.(fallback) ?? fallback;
}

export type PluginsShelfEvent = Extract<AppEvent, { type: 'pluginsChanged' | 'capabilityChanged' }>;

let pluginsShelfEventHandler: ((event: PluginsShelfEvent) => void) | null = null;

export function setPluginsShelfEventHandler(handler: ((event: PluginsShelfEvent) => void) | null): void {
  pluginsShelfEventHandler = handler;
}

export function notifyPluginsShelfEvent(event: PluginsShelfEvent): boolean {
  if (!pluginsShelfEventHandler) return false;
  pluginsShelfEventHandler(event);
  return true;
}

let archivedSettingsOpener: (() => void) | null = null;

export function registerArchivedSettingsOpener(opener: () => void): void {
  archivedSettingsOpener = opener;
}

export function openArchivedSettings(): void {
  archivedSettingsOpener?.();
}

let modelPickerOpener: ((sessionId?: string) => Promise<void>) | null = null;

export function registerModelPickerOpener(opener: (sessionId?: string) => Promise<void>): void {
  modelPickerOpener = opener;
}

export async function openModelPicker(sessionId?: string): Promise<void> {
  await modelPickerOpener?.(sessionId);
}
