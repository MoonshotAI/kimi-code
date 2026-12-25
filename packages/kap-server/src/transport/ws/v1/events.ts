import type { HostSnapshot } from '../../../protocol/events-zod';
import type { CapabilityInstallProgressWire } from '../../../protocol/rest-capability';
import type { ConfigResponse } from '../../../protocol/rest-config';
import type { ProjectChangeArea } from '../../../protocol/rest-project';
import type { Session, SessionLockHolderWire } from '../../../protocol/session';
import type { Workspace } from '../../../protocol/workspace';

export interface SessionMetaUpdatedEvent {
  readonly type: 'session.meta.updated';
  readonly title?: string;
  readonly patch?: Record<string, unknown>;
}

export interface SessionCreatedEvent {
  readonly type: 'event.session.created';
  readonly session: Session;
}

export interface SessionGlobalEvent {
  readonly type: 'session';
  readonly change: 'created' | 'updated' | 'archived' | 'restored' | 'deleted';
  readonly session: Session;
}

export interface WorkspaceGlobalEvent {
  readonly type: 'workspace';
  readonly change: 'created' | 'updated' | 'deleted';
  readonly workspace: Workspace;
}

export interface ConfigWarningItem {
  readonly domain?: string;
  readonly message: string;
}

export interface ConfigGlobalEvent {
  readonly type: 'config';
  readonly config: ConfigResponse;
  readonly warnings?: readonly ConfigWarningItem[];
}

export interface InvalidatedGlobalEvent {
  readonly type: 'invalidated';
  readonly kind: 'models' | 'plugins';
}

export interface ModelCatalogRefreshChange {
  readonly provider_id: string;
  readonly provider_name: string;
  readonly added: number;
  readonly removed: number;
}

export interface ModelCatalogRefreshFailure {
  readonly provider: string;
  readonly reason: string;
}

export interface ModelCatalogRetiredDefault {
  readonly from: string;
  readonly to: string;
  readonly from_display_name: string;
}

export interface CapabilityChangedEvent {
  readonly type: 'event.capability.changed';
  readonly capability_id: string;
  readonly install: CapabilityInstallProgressWire;
}

export interface HostChangedEvent {
  readonly type: 'event.host.changed';
  readonly hosts: readonly HostSnapshot[];
}

export interface UiPreferencesGlobalEvent {
  readonly type: 'ui_preferences';
  readonly revision: number;
  readonly changed: Readonly<Record<string, unknown>>;
  readonly client_id?: string;
}

export interface ProjectUpdatedGlobalEvent {
  readonly type: 'project.updated';
  readonly project_id: string;
  readonly areas: readonly ProjectChangeArea[];
}

export interface SessionThreadsUpdatedGlobalEvent {
  readonly type: 'session.threads.updated';
  readonly session_id: string;
  readonly thread_id?: string;
}

export interface SessionAccessChangedEvent {
  readonly type: 'event.session.access_changed';
  readonly session_id: string;
  readonly writable: boolean;
  readonly reason?: 'takeover' | 'released' | 'acquired';
  readonly holder?: SessionLockHolderWire;
}

export type PushEvent =
  | SessionAccessChangedEvent  | SessionGlobalEvent
  | WorkspaceGlobalEvent
  | ConfigGlobalEvent
  | InvalidatedGlobalEvent
  | CapabilityChangedEvent
  | HostChangedEvent
  | UiPreferencesGlobalEvent
  | ProjectUpdatedGlobalEvent
  | SessionThreadsUpdatedGlobalEvent;

export type Event = PushEvent & {
  readonly agentId?: string;
  readonly sessionId?: string;
  readonly time?: number;
};
