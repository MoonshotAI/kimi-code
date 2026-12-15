import { isDaemonApiError, isDaemonNetworkError, type ReadRequestOptions } from '@moonshot-ai/app-core/api';
import { errorInfo } from '@moonshot-ai/app-core/client';
import type { Translator } from '@moonshot-ai/app-core/contracts';
import { getClientApi } from '../client/api';
import { hostsStore } from '../stores/hosts';
import {
  workspacesStore,
  type WorkspaceTrustError,
  type WorkspaceTrustRequest,
  type WorkspaceTrustResult,
} from '../stores/workspaces';
import { useWarningActions } from './useWarningActions';
import { useWorkspaceViews } from './useWorkspaceViews';

function toWorkspaceTrustError(operation: 'read' | 'write', error: unknown): WorkspaceTrustError {
  const result: WorkspaceTrustError = {
    operation,
    message: errorInfo(error).message ?? String(error),
    originalError: error,
    cause: error instanceof Error ? error.cause : undefined,
  };
  if (isDaemonApiError(error)) {
    return { ...result, code: error.code, requestId: error.requestId };
  }
  if (isDaemonNetworkError(error)) {
    return { ...result, requestId: error.requestId, status: error.status, cause: error.cause };
  }
  return result;
}

export function useWorkspaceTrustActions(t: Translator) {
  const store = workspacesStore();
  const hosts = hostsStore();
  const { pushOperationFailure } = useWarningActions();
  const { activeWorkspaceId, mergedWorkspaces } = useWorkspaceViews();

  function reportTrustError(workspaceId: string, error: WorkspaceTrustError): void {
    store.setTrustError(workspaceId, error);
    if (activeWorkspaceId.value !== workspaceId || store.hasTrustErrorNotified(workspaceId, error)) return;
    pushOperationFailure(
      error.operation === 'read' ? 'ensureWorkspaceTrust' : 'trustWorkspace',
      error.originalError,
      {
        title: t(error.operation === 'read'
          ? 'workspace.trust.readFailedTitle'
          : 'workspace.trust.writeFailedTitle'),
        message: error.message,
      },
    );
    store.markTrustErrorNotified(workspaceId, error);
  }

  function ensureWorkspaceTrust(workspaceId: string, options?: ReadRequestOptions): Promise<WorkspaceTrustResult> {
    if (
      options?.signal?.aborted ||
      hosts.blocked(mergedWorkspaces.value.find((w) => w.id === workspaceId)?.hostId)
    ) {
      return Promise.resolve({ status: 'aborted' });
    }
    const trusted = store.trustByWorkspaceId[workspaceId];
    if (trusted !== undefined) return Promise.resolve({ status: 'success', trusted });
    const existing = store.trustRequest(workspaceId);
    if (existing && !existing.signal?.aborted && (!existing.signal || existing.signal === options?.signal)) {
      return existing.promise;
    }
    const request: WorkspaceTrustRequest = {
      signal: options?.signal,
      promise: Promise.resolve<WorkspaceTrustResult>({ status: 'aborted' }),
    };
    store.beginTrustRequest(workspaceId, request);
    request.promise = (async (): Promise<WorkspaceTrustResult> => {
      try {
        const api = getClientApi();
        const { trusted } = options === undefined
          ? await api.getWorkspaceTrust(workspaceId)
          : await api.getWorkspaceTrust(workspaceId, options);
        if (request.signal?.aborted || store.trustRequest(workspaceId) !== request) {
          return { status: 'aborted' };
        }
        store.recordWorkspaceTrust(workspaceId, trusted);
        return { status: 'success', trusted };
      } catch (error) {
        const cancelled = request.signal?.aborted === true ||
          (error instanceof Error && error.name === 'AbortError');
        if (cancelled || store.trustRequest(workspaceId) !== request) return { status: 'aborted' };
        const failure = toWorkspaceTrustError('read', error);
        reportTrustError(workspaceId, failure);
        return { status: 'error', error: failure };
      } finally {
        store.settleTrustRequest(workspaceId, request);
      }
    })();
    return request.promise;
  }

  async function trustWorkspace(workspaceId: string): Promise<WorkspaceTrustResult> {
    try {
      const { trusted } = await getClientApi().trustWorkspace(workspaceId);
      store.dropTrustRequest(workspaceId);
      store.recordWorkspaceTrust(workspaceId, trusted);
      return { status: 'success', trusted };
    } catch (error) {
      const failure = toWorkspaceTrustError('write', error);
      reportTrustError(workspaceId, failure);
      return { status: 'error', error: failure };
    }
  }

  return {
    ensureWorkspaceTrust,
    trustWorkspace,
  };
}
