import { ref, type Ref } from 'vue';

import type {
  AppCreatedWorktree,
  AppSession,
  AppWorktreeListing,
  AppWorktreeRemovalCheck,
  KimiWebApi,
} from '@moonshot-ai/app-core/api';

import { getKimiWebApi } from '../client/deps';

export interface WorktreeCreateInput {
  readonly name?: string;
  readonly base?: string;
  readonly branch?: string;
}

export interface WorktreeRemovalInput {
  readonly path: string;
  readonly deleteBranch?: boolean;
  readonly excludeSessionId?: string;
}

export interface WorktreeRemoveInput extends WorktreeRemovalInput {
  readonly discard: 'all' | { readonly uncommittedFiles: number; readonly uniqueCommits: number };
  readonly force?: boolean;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface UseWorktrees {
  readonly listing: Ref<AppWorktreeListing | null>;
  readonly loading: Ref<boolean>;
  readonly creating: Ref<boolean>;
  readonly error: Ref<string | null>;
  refresh(workspaceId: string): Promise<void>;
  create(workspaceId: string, input: WorktreeCreateInput): Promise<AppCreatedWorktree | null>;
  inspectRemoval(
    workspaceId: string,
    input: WorktreeRemovalInput,
  ): Promise<AppWorktreeRemovalCheck | null>;
  remove(workspaceId: string, input: WorktreeRemoveInput): Promise<boolean>;
  openSessionAt(workspaceId: string, path: string): Promise<AppSession>;
  moveCurrentSession(sessionId: string, path: string): Promise<AppSession | null>;
}

export function useWorktrees(api: KimiWebApi = getKimiWebApi()): UseWorktrees {
  const listing = ref<AppWorktreeListing | null>(null);
  const loading = ref(false);
  const creating = ref(false);
  const errorRef = ref<string | null>(null);

  async function refresh(workspaceId: string): Promise<void> {
    loading.value = true;
    errorRef.value = null;
    try {
      listing.value = await api.listWorktrees(workspaceId);
    } catch (error) {
      errorRef.value = messageOf(error);
    } finally {
      loading.value = false;
    }
  }

  async function create(
    workspaceId: string,
    input: WorktreeCreateInput,
  ): Promise<AppCreatedWorktree | null> {
    creating.value = true;
    errorRef.value = null;
    try {
      const created = await api.createWorktree(workspaceId, input);
      await refresh(workspaceId);
      return created;
    } catch (error) {
      errorRef.value = messageOf(error);
      return null;
    } finally {
      creating.value = false;
    }
  }

  async function inspectRemoval(
    workspaceId: string,
    input: WorktreeRemovalInput,
  ): Promise<AppWorktreeRemovalCheck | null> {
    errorRef.value = null;
    try {
      return await api.inspectWorktreeRemoval(workspaceId, input);
    } catch (error) {
      errorRef.value = messageOf(error);
      return null;
    }
  }

  async function remove(workspaceId: string, input: WorktreeRemoveInput): Promise<boolean> {
    errorRef.value = null;
    try {
      await api.removeWorktree(workspaceId, input);
      await refresh(workspaceId);
      return true;
    } catch (error) {
      errorRef.value = messageOf(error);
      return false;
    }
  }

  async function openSessionAt(workspaceId: string, path: string): Promise<AppSession> {
    void workspaceId;
    errorRef.value = null;
    try {
      return await api.createSession({ cwd: path });
    } catch (error) {
      errorRef.value = messageOf(error);
      throw error;
    }
  }

  async function moveCurrentSession(sessionId: string, path: string): Promise<AppSession | null> {
    errorRef.value = null;
    try {
      return await api.moveSession(sessionId, path);
    } catch (error) {
      errorRef.value = messageOf(error);
      return null;
    }
  }

  return {
    listing,
    loading,
    creating,
    error: errorRef,
    refresh,
    create,
    inspectRemoval,
    remove,
    openSessionAt,
    moveCurrentSession,
  };
}
