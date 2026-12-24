import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { IAgentScopeHandle } from '#/_base/di/scope';
import type { Event } from '#/_base/event';

import type {
  ProjectThreadRecord,
  ProjectThreadsChangedEvent,
  ProjectThreadStatus,
  ThreadWrapUp,
  TurnProgressItem,
} from './projectTypes';

export interface CreateProjectThreadInput {
  readonly title: string;
  readonly brief: string;
  readonly model?: string;
  readonly thinking?: string;
  readonly role?: string;
  readonly rolePrompt?: string;
  readonly readOnly?: boolean;
  readonly disallowedTools?: readonly string[];
  readonly autoStart?: boolean;
  readonly worktree?: boolean;
  readonly base?: string;
  readonly branch?: string;
  readonly includeUncommitted?: boolean;
}

export interface ConfigureProjectThreadInput {
  readonly title?: string;
  readonly model?: string;
  readonly thinking?: string;
  readonly role?: string;
  readonly rolePrompt?: string;
  readonly readOnly?: boolean;
  readonly disallowedTools?: readonly string[];
  readonly status?: ProjectThreadStatus;
  readonly statusNote?: string | null;
}

export interface ISessionThreadsService {
  readonly _serviceBrand: undefined;

  readonly ready: Promise<void>;
  readonly onDidChangeThreads: Event<ProjectThreadsChangedEvent>;

  list(): Promise<readonly ProjectThreadRecord[]>;
  get(threadId: string): Promise<ProjectThreadRecord | undefined>;
  create(input: CreateProjectThreadInput): Promise<ProjectThreadRecord>;
  configure(threadId: string, patch: ConfigureProjectThreadInput): Promise<ProjectThreadRecord>;
  stop(
    threadId: string,
    opts?: {
      readonly reason?: string;
      readonly markDone?: boolean;
      readonly by?: 'user' | 'coordinator';
    },
  ): Promise<ProjectThreadRecord>;
  continueInterrupted(threadIds?: readonly string[]): Promise<readonly ProjectThreadRecord[]>;
  retry(threadId: string): Promise<ProjectThreadRecord>;
  setBrowserState(threadId: string, state: ProjectThreadRecord['browser'] | undefined): Promise<void>;
  delete(threadId: string): Promise<void>;

  ensureLiveAgent(threadId: string): Promise<IAgentScopeHandle>;
  updateTurnProgress(threadId: string, items: readonly TurnProgressItem[]): Promise<void>;
  recordWrapUp(
    threadId: string,
    wrapUp: ThreadWrapUp,
    status?: ProjectThreadStatus,
  ): Promise<void>;
  updateStatus(
    threadId: string,
    status: ProjectThreadStatus,
    opts?: { readonly statusNote?: string | null; readonly lastSummary?: string },
  ): Promise<void>;
  hasThread(threadId: string): boolean;
  getSync(threadId: string): ProjectThreadRecord | undefined;
}

export const ISessionThreadsService: ServiceIdentifier<ISessionThreadsService> =
  createDecorator<ISessionThreadsService>('sessionThreadsService');
