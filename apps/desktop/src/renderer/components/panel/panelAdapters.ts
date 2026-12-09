import { parseDashboardTabPayload } from '@moonshot-ai/app-client/panel';
import type { ComposerDocumentSnapshot } from '@moonshot-ai/app-composer/model';

import type { Ref } from 'vue';
import type {
  ChatTurn,
  DiffFullTexts,
  DiffViewLine,
  FilePreviewRequest,
} from '@moonshot-ai/app-core/client';
import type { useFilePreview, usePanelTabs } from '@moonshot-ai/app-client/composables';
import type { PanelTab } from '@moonshot-ai/app-client/composables';
import type {
  AgentTabPayload,
  BtwTabPayload,
  CompactionTabPayload,
  DiffTabPayload,
  FileTabPayload,
  TurnDiffTabPayload,
} from '@moonshot-ai/app-client/panel';
import type { PromptAttachment, SideChatTurnError } from '@moonshot-ai/app-client/client';
import type { OpenMediaRequest } from '../../types';
import { pathRelativeTo, resolveLocalPath } from '@moonshot-ai/app-core/lib';
import { useWorkspaceTrust } from '@moonshot-ai/app-client/composables';
import { filesStore, workspacesStore } from '@moonshot-ai/app-client/stores';
import { focusAfterTabClose } from './tabCloseFocus';

export interface PanelAdapterClient {
  activeSessionId: Ref<string | null>;
  activeWorkspaceId: Ref<string | null>;
  status: Ref<{ cwd: string }>;
  turns: Ref<ChatTurn[]>;
  changes: Ref<{ path: string; status: string }[]>;
  gitInfo: Ref<{ branch: string; ahead: number; behind: number } | null>;
  fileDiff: Ref<DiffViewLine[]>;
  fileDiffTexts: Ref<DiffFullTexts | null>;
  fileDiffEmptyFile: Ref<boolean>;
  selectedDiffPath: Ref<string | null>;
  fileDiffLoading: Ref<boolean>;
  fileDiffLoadedSeq: Ref<number>;
  fileDiffLoadStartedSeq: Ref<number>;
  fileDiffRefreshing: Ref<boolean>;
  clearFileDiff: () => void;
  loadFileDiff: (path: string, opts?: { preserveCurrent?: boolean; root?: string }) => Promise<void>;
  sideChatTurnsOf: (agentId: string) => ChatTurn[];
  sideChatSendingOf: (agentId: string) => boolean;
  sideChatRunningOf: (agentId: string) => boolean;
  sideChatTurnErrorOf: (agentId: string) => SideChatTurnError | null;
  sendSideChatPromptOn: (parent: string, agentId: string, text: string | { text: string; attachments?: PromptAttachment[]; snapshot?: ComposerDocumentSnapshot }, opts?: { attachments?: PromptAttachment[] }) => Promise<boolean>;
  cancelSideChatOn?: (parent: string, agentId: string) => Promise<boolean>;
}

export interface PanelAdapterCtx {
  panel: ReturnType<typeof usePanelTabs>;
  client: PanelAdapterClient;
  diffStale: Ref<boolean>;
  onOpenMedia: (payload: OpenMediaRequest) => void;
  openFile: (target: FilePreviewRequest) => void;
}

export interface FilePanelAdapterCtx extends Pick<PanelAdapterCtx, 'panel' | 'client' | 'openFile'> {
  filePreview: ReturnType<typeof useFilePreview>;
  previewStale: Ref<boolean>;
}

export function filePreviewPanelProps(tab: PanelTab, ctx: FilePanelAdapterCtx) {
  const { panel, client, filePreview } = ctx;
  const closeThis = () => {
    panel.closeTab(tab.id);
    focusAfterTabClose();
  };
  const payload = tab.payload as FileTabPayload;
  const sessionId = client.activeSessionId.value || null;
  const workspaceId = client.activeWorkspaceId.value;
  const { root: panelRoot, roots } = workspacesStore().activePanelRoots;
  const root = filesStore().resolveFileTreeRoot(workspaceId, roots, panelRoot);
  return {
    preview: {
      file: filePreview.previewFile.value,
      loading: filePreview.previewLoading.value,
      error: filePreview.previewError.value,
      line: payload.line,
      downloadUrl: filePreview.previewDownloadUrl.value,
      mediaUrl: filePreview.previewMediaUrl.value,
      documentBlob: filePreview.previewBlob.value,
      refreshError: filePreview.previewRefreshError.value,
      downloadFile: filePreview.downloadPreviewFile,
      displayPath: filePreview.previewAbsolutePath.value ?? undefined,
      closable: true,
      externalActions: filePreview.previewExternalActions.value,
      assumed: filePreview.previewTarget.value?.assumed === true,
      stale: ctx.previewStale.value,
      refreshing: filePreview.previewRefreshing.value,
      openFile: ctx.openFile,
      onClose: closeThis,
      onOpenExternal: () => filePreview.openPreviewInEditor(),
      onReveal: () => filePreview.revealPreviewFile(),
      onRefresh: () => filePreview.refreshFilePreview(),
    },
    tree: {
      available: sessionId !== null || panelRoot !== '',
      sessionId,
      workspaceId: workspaceId !== null && workspacesStore().workspaces.some(workspace => workspace.id === workspaceId) ? workspaceId : undefined,
      roots,
      root,
      cwd: panelRoot,
      selectedPath: filePreview.previewAbsolutePath.value === null ? null : pathRelativeTo(filePreview.previewAbsolutePath.value, root),
      onSelectRoot: (nextRoot: string) =>
        filesStore().selectFileTreeRoot(workspaceId, roots, nextRoot, panelRoot),
      onSelectFile: (path: string) => {
        const target = { path: resolveLocalPath(root, path) };
        ctx.openFile(target);
      },
    },
  };
}

export function panelTabProps(tab: PanelTab, ctx: PanelAdapterCtx): Record<string, unknown> | null {
  const { panel, client } = ctx;
  const closeThis = () => {
    panel.closeTab(tab.id);
    focusAfterTabClose();
  };

  switch (tab.type) {
    case 'dashboard': {
      const workspaceId = client.activeWorkspaceId.value;
      const payload = parseDashboardTabPayload(tab.payload);
      return {
        project: { workspaceId, ...(payload?.workspaceId === workspaceId && payload.cardId ? { cardId: payload.cardId } : {}) },
        onSelectCard: (cardId?: string) => {
          if (!workspaceId || client.activeWorkspaceId.value !== workspaceId || !workspacesStore().visibleWorkspaceIds.has(workspaceId)) return;
          panel.updateTabPayload(tab.id, { workspaceId, ...(cardId ? { cardId } : {}) });
        },
      };
    }
    case 'files':
      return { openFile: ctx.openFile };
    case 'diff': {
      const root = (tab.payload as DiffTabPayload | undefined)?.root;
      const sessionId = client.activeSessionId.value;
      const { root: panelRoot, roots } = workspacesStore().activePanelRoots;
      const status = root === undefined || sessionId === null ? undefined : filesStore().gitStatusForRoot(sessionId, root);
      const changes = root === undefined
        ? client.changes.value
        : Object.entries(status?.entries ?? {}).map(([path, state]) => ({ path, status: state })).sort((a, b) => a.path.localeCompare(b.path));
      const gitInfo = root === undefined
        ? client.gitInfo.value
        : status === undefined ? null : { branch: status.branch, ahead: status.ahead, behind: status.behind };
      return {
        mode: panel.detailDiffMode.value,
        changes,
        gitInfo,
        roots,
        fileDiff: client.fileDiff.value,
        fullTexts: client.fileDiffTexts.value,
        emptyFile: client.fileDiffEmptyFile.value,
        selectedDiffPath: client.selectedDiffPath.value,
        fileDiffLoading: client.fileDiffLoading.value,
        stale: ctx.diffStale.value,
        refreshing: client.fileDiffRefreshing.value,
        cwd: root ?? panelRoot,
        onSelectRoot: (nextRoot: string) => panel.openDiffDetail(nextRoot),
        onOpen: (path: string) => void panel.selectDiffFile(path, root),
        onOpenFile: (path: string) => panel.openFilePreview({ path: root === undefined ? path : resolveLocalPath(root, path) }),
        onBack: () => {
          panel.detailDiffMode.value = 'list';
          panel.detailDiffPath.value = null;
          client.clearFileDiff();
        },
        onRefresh: () => {
          const path = client.selectedDiffPath.value;
          if (path) void client.loadFileDiff(path, root === undefined ? { preserveCurrent: true } : { preserveCurrent: true, root });
        },
      };
    }
    case 'turn-diff': {
      const payload = tab.payload as TurnDiffTabPayload;
      return {
        change: payload.change,
        daemonTurnId: payload.daemonTurnId,
        sessionId: payload.sessionId,
        cwd: payload.cwd ?? client.status.value.cwd,
        onOpenFile: (path: string) => panel.openFilePreview({ path }),
      };
    }
    case 'compaction': {
      const payload = tab.payload as CompactionTabPayload;
      const text = panel.compactionPanelTextOf(payload.turnId);
      return {
        turnId: payload.turnId,
        text,
        cwd: client.status.value.cwd,
        openFile: ctx.openFile,
      };
    }
    case 'agent': {
      const payload = tab.payload as AgentTabPayload;
      return {
        member: panel.agentPanelMemberOf(payload),
        turns: panel.agentPanelTurnsOf(payload),
        running: panel.agentPanelRunningOf(payload),
        loading: panel.agentPanelLoadingOf(payload),
        loadError: panel.agentPanelLoadErrorOf(payload),
        hasMore: panel.agentPanelHasMoreOf(payload),
        loadingMore: panel.agentPanelLoadingMoreOf(payload),
        loadMoreError: panel.agentPanelLoadMoreErrorOf(payload),
        cwd: client.status.value.cwd,
        onClose: closeThis,
        onLoadOlderMessages: () => panel.loadOlderAgentMessages(payload),
        onOpenMedia: ctx.onOpenMedia,
      };
    }
    case 'btw': {
      const payload = tab.payload as BtwTabPayload;
      const running = client.sideChatRunningOf(payload.agentId);
      const sending = client.sideChatSendingOf(payload.agentId);
      const turnError = client.sideChatTurnErrorOf(payload.agentId);
      return {
        turns: client.sideChatTurnsOf(payload.agentId),
        running,
        sending,
        turnFailed: turnError !== null && !running && !sending,
        turnError,
        agentId: payload.agentId,
        cwd: client.status.value.cwd,
        onSend: (text: string, attachments?: PromptAttachment[], snapshot?: ComposerDocumentSnapshot) => {
          if (!useWorkspaceTrust().gateSubmitForTrust()) return Promise.resolve(false);
          return client.sendSideChatPromptOn(payload.parentId, payload.agentId, { text, attachments, snapshot });
        },
        onInterrupt: () => client.cancelSideChatOn?.(payload.parentId, payload.agentId),
        onOpenMedia: ctx.onOpenMedia,
      };
    }
    case 'inspector':
      return {};
    case 'context':
      return { sessionId: client.activeSessionId.value ?? '' };
    default:
      return null;
  }
}
