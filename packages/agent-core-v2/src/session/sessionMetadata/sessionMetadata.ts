import type { Event } from '#/_base/event';
import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { ClientKind, VisibilityClientKind } from '#/app/clientKind/clientKind';
import type { SessionClientIdentity } from '#/session/clientIdentity/sessionClientIdentity';
import type { SessionSnapshot } from '#/session/sessionSnapshot/sessionSnapshot';

export interface AgentMeta {
  readonly homedir?: string;
  readonly type?: 'main' | 'sub' | 'independent';
  readonly parentAgentId?: string | null;
  readonly forkedFrom?: string;
  readonly labels?: Readonly<Record<string, string>>;
  readonly swarmItem?: string;
}

export const SESSION_META_VERSION = 2;

export type SessionTitleKind = 'replaceable' | 'generated' | 'custom';

export interface SessionMeta {
  readonly id: string;
  readonly version?: number;
  readonly title?: string;
  readonly titleKind?: SessionTitleKind;
  readonly lastPrompt?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly archived: boolean;
  readonly archivedAt?: number;
  readonly cwd?: string;
  readonly environmentId?: string;
  readonly environmentCwd?: string;
  readonly forkedFrom?: string;
  readonly agents?: Readonly<Record<string, AgentMeta>>;
  readonly custom?: Record<string, unknown>;
  readonly snapshot?: SessionSnapshot;
  readonly lastTurnReason?: 'completed' | 'cancelled' | 'failed';
  readonly clientIdentity?: SessionClientIdentity;
  readonly clientKind?: ClientKind;
  readonly visibility?: readonly VisibilityClientKind[];
}

export type SessionMetaPatch = Omit<
  Partial<Omit<SessionMeta, 'id' | 'createdAt'>>,
  'snapshot' | 'clientIdentity' | 'clientKind' | 'visibility'
>;

export interface SessionMetadataChangedEvent {
  readonly changed: readonly (keyof SessionMeta)[];
}

export interface ISessionMetadata {
  readonly _serviceBrand: undefined;

  readonly ready: Promise<void>;
  readonly effectiveCwd: string;
  readonly onDidChangeMetadata: Event<SessionMetadataChangedEvent>;
  read(): Promise<SessionMeta>;
  update(patch: SessionMetaPatch, opts?: { readonly touchUpdatedAt?: boolean }): Promise<void>;
  updateSnapshot(snapshot: SessionSnapshot): Promise<void>;
  applyPromptMetadata(lastPrompt: string, title: string): Promise<boolean>;
  addVisibleClients(clientKinds: readonly VisibilityClientKind[]): Promise<readonly VisibilityClientKind[] | undefined>;
  setTitle(title: string): Promise<void>;
  setGeneratedTitleIfUncustomized(
    title: string,
    opts?: { force?: boolean },
  ): Promise<boolean>;
  setArchived(archived: boolean): Promise<void>;
  registerAgent(agentId: string, meta: AgentMeta): Promise<void>;
  unregisterAgent(agentId: string): Promise<void>;
}

export const ISessionMetadata: ServiceIdentifier<ISessionMetadata> =
  createDecorator<ISessionMetadata>('sessionMetadata');
