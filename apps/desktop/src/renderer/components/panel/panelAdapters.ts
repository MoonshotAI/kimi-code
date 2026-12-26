import type { ComposerDocumentSnapshot } from '../../editor/model';

import type { Ref } from 'vue';
import type { ChatTurn, FilePreviewRequest } from '../../core/client';
import type { useFilePreview, usePanelTabs } from '../../client/composables';
import type { PanelTab } from '../../client/composables';
import type {
  AgentTabPayload,
  BtwTabPayload,
  CompactionTabPayload,
  DiffTabPayload,
  FileTabPayload,
  TurnDiffTabPayload,
} from '../../client/panel';
import type { PromptAttachment, SideChatTurnError } from '../../client/client';
import type { SelectionActionPayload } from '../../client/lib';
import type { OpenMediaRequest } from '../../types';
import { isWindowsPath, normalizeRelativePath, pathRelativeTo, resolveLocalPath } from '../../core/lib';
import { useWorkspaceTrust, useWorkspaceViews } from '../../client/composables';
import { filesStore } from '../../client/stores';
import { projectFileLabel } from '../../features';
import { focusAfterTabClose } from './tabCloseFocus';

export interface PanelAdapterClient {
  activeSessionId: Ref<string | null>;
  status: Ref<{ cwd: string }>;
  turns: Ref<ChatTurn[]>;
  changes: Ref<{ path: string; status: string }[]>;
  gitInfo: Ref<{ branch: string; ahead: number; behind: number } | null>;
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
  filePreview: ReturnType<typeof useFilePreview>;
  previewStale: Ref<boolean>;
  diffStale: Ref<boolean>;
  onOpenMedia: (payload: OpenMediaRequest) => void;
  onQuoteAction?: (payload: SelectionActionPayload, source?: string) => void;
  openFile: (target: FilePreviewRequest) => void;
  project?: () => ProjectPanelContext | undefined;
}

export interface ProjectPanelContext {
  projectId: string;
  changes?: { agentId: string; path: string };
  previewFile: (request: { fileId: string; path?: string }) => void;
  requestRolePrompt: (request: { roleId?: string; mode: 'describe' | 'change' }) => void;
  openSettings: (section?: string) => void;
  showChanges: (threadId: string) => void;
  askBlocked: boolean;
  askAbout: (title: string) => void;
  openPr: (url: string) => void;
  openBrowserTab: (browserId: string) => void;
  stepBack?: () => void;
  pickFolder?: () => Promise<string | undefined>;
  quoteToThread: (threadId: string, payload: SelectionActionPayload, source: string) => void;
}

type LineSpan = readonly [from: number, to: number];

interface DiffCommentPayload {
  path: string;
  line: number;
  side: 'old' | 'new';
  code: string;
  comment: string;
  range?: { side: 'old' | 'new' | 'both'; oldLines?: LineSpan; newLines?: LineSpan };
  outdated?: boolean;
}

function spanText([from, to]: LineSpan): string {
  return from === to ? `L${from}` : `L${from}-L${to}`;
}

function diffCommentPlace({ line, side, range, outdated }: DiffCommentPayload): string {
  const notes: string[] = [];
  let place = `L${line}`;
  if (range === undefined) {
    if (side === 'old') notes.push('deleted line; the number is from the old side of the diff, not the current file');
  } else {
    place = spanText(range.newLines ?? range.oldLines ?? [line, line]);
    if (range.side === 'old') notes.push('old side of the diff; the numbers are from before the change, not the current file');
    if (range.side === 'both' && range.oldLines) {
      notes.push(`quoted as a diff: "-" lines are deleted and were ${spanText(range.oldLines)} before the change, "+" lines are added`);
    }
  }
  if (outdated) notes.push(`the file changed since; ${range === undefined ? 'this line is' : 'these lines are'} no longer in the diff`);
  return `${place}${notes.length > 0 ? ` (${notes.join('; ')})` : ''}`;
}

export function panelTabProps(tab: PanelTab, ctx: PanelAdapterCtx): Record<string, unknown> | null {
  const { panel, client, filePreview } = ctx;
  const { activeWorkspaceId, activePanelRoots } = useWorkspaceViews();
  const closeThis = () => {
    panel.closeTab(tab.id);
    focusAfterTabClose();
  };

  const toTreePath = (p: string): string => {
    const windows = isWindowsPath(p) || isWindowsPath(client.status.value.cwd);
    const isAbsolute = p.startsWith('/') || p.startsWith('\\\\') || /^[a-zA-Z]:[\\/]/.test(p);
    const fold = (s: string): string => (windows ? s.toLowerCase() : s);
    const unified = fold(normalizeRelativePath(p));
    if (!isAbsolute) return unified;
    const base = fold(normalizeRelativePath(client.status.value.cwd));
    if (base === '') return unified;
    return pathRelativeTo(unified, base) ?? `/${unified}`;
  };

  switch (tab.type) {
    case 'file': {
      const payload = tab.payload as FileTabPayload;
      const sessionId = client.activeSessionId.value;
      const workspaceId = activeWorkspaceId.value;
      const { root: panelRoot, roots } = activePanelRoots.value;
      const root = filesStore().resolveFileTreeRoot(workspaceId, roots, panelRoot);
      const displayPath = filePreview.previewAbsolutePath.value ?? undefined;
      const label = displayPath === undefined ? undefined : projectFileLabel(sessionId);
      return {
        preview: {
          file: filePreview.previewFile.value,
          loading: filePreview.previewLoading.value,
          error: filePreview.previewError.value,
          line: payload.line,
          downloadUrl: filePreview.previewDownloadUrl.value,
          mediaUrl: filePreview.previewMediaUrl.value,
          displayPath,
          ...(label === undefined ? {} : { displayTitle: `\u2066${label(displayPath!)}\u2069` }),
          closable: true,
          externalActions: filePreview.previewExternalActions.value,
          assumed: filePreview.previewTarget.value?.assumed === true && label === undefined,
          stale: ctx.previewStale.value,
          refreshing: filePreview.previewRefreshing.value,
          openFile: ctx.openFile,
          onClose: closeThis,
          onOpenExternal: () => filePreview.openPreviewInEditor(),
          onReveal: () => filePreview.revealPreviewFile(),
          onRefresh: () => filePreview.refreshFilePreview(),
        },
        tree: {
          available: sessionId !== null,
          sessionId,
          roots,
          root,
          cwd: panelRoot,
          selectedPath: filePreview.previewNormalizedPath.value,
          onSelectRoot: (nextRoot: string) =>
            filesStore().selectFileTreeRoot(workspaceId, roots, nextRoot, panelRoot),
          onSelectFile: (path: string) => {
            const existing = panel.panelTabs.value.find(
              (candidate) =>
                candidate.type === 'file' &&
                candidate.id !== tab.id &&
                (candidate.payload as FileTabPayload | undefined)?.path !== undefined &&
                toTreePath((candidate.payload as FileTabPayload).path) === toTreePath(path),
            );
            if (existing !== undefined) {
              panel.activateTab(existing.id);
              return;
            }
            panel.updateTabPayload(tab.id, { path } satisfies FileTabPayload);
          },
        },
      };
    }
    case 'files':
      return {};
    case 'diff': {
      const payload = (tab.payload as DiffTabPayload | undefined) ?? {};
      const project = ctx.project?.();
      const sessionId = client.activeSessionId.value;
      if (payload.agentId !== undefined && project !== undefined) {
        const agentId = payload.agentId;
        const threadRoot = payload.root ?? (project.changes?.agentId === agentId ? project.changes.path : undefined);
        const { root: panelRoot, roots } = activePanelRoots.value;
        const base = threadRoot ?? panelRoot;
        return {
          sessionId,
          cwd: base,
          root: threadRoot,
          roots: threadRoot === undefined ? roots : [threadRoot],
          agentId,
          turnNumber: null,
          onOpenFile: (path: string) => panel.openFilePreview({ path: base === undefined ? path : resolveLocalPath(base, path) }),
          onOpenFileTab: (path: string) => panel.openFilePreview({ path: base === undefined ? path : resolveLocalPath(base, path) }),
          onAttachComment: (comment: DiffCommentPayload) => {
            project.quoteToThread(
              agentId,
              { action: 'comment', quote: comment.code, comment: comment.comment },
              `${base === undefined ? comment.path : resolveLocalPath(base, comment.path)}:${diffCommentPlace(comment)}`,
            );
          },
        };
      }
      const root = payload.root;
      const { root: panelRoot, roots } = activePanelRoots.value;
      const turns = client.turns?.value ?? [];
      let latestTurnNumber: number | null = null;
      for (let i = turns.length - 1; i >= 0; i -= 1) {
        const turn = turns[i];
        if (turn?.role === 'assistant' && typeof turn.daemonTurnId === 'number') {
          latestTurnNumber = turn.daemonTurnId;
          break;
        }
      }
      return {
        sessionId,
        cwd: root ?? panelRoot,
        root: root ?? panelRoot,
        roots,
        turnNumber: latestTurnNumber,
        onSelectRoot: (nextRoot: string) => panel.openDiffDetail(nextRoot),
        onOpenFile: (path: string) => panel.openFilePreview({ path: root === undefined ? path : resolveLocalPath(root, path) }),
        onOpenFileTab: (path: string) => panel.openFilePreview({ path: root === undefined ? path : resolveLocalPath(root, path) }),
        onAttachComment: (payload: DiffCommentPayload) => {
          ctx.onQuoteAction?.(
            { action: 'comment', quote: payload.code, comment: payload.comment },
            `${resolveLocalPath(root ?? panelRoot, payload.path)}:${diffCommentPlace(payload)}`,
          );
        },
      };
    }
    case 'turn-diff': {
      const payload = tab.payload as TurnDiffTabPayload;
      return {
        change: payload.change,
        daemonTurnId: payload.daemonTurnId,
        sessionId: payload.sessionId,
        agentId: payload.agentId,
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
        cwd: payload.cwd ?? client.status.value.cwd,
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
    case 'project-threads': {
      const sessionId = client.activeSessionId.value;
      const project = ctx.project?.();
      if (!sessionId || project === undefined) return null;
      return {
        sessionId,
        projectId: project.projectId,
        onOpenMedia: ctx.onOpenMedia,
        onOpenFile: (path: string) => ctx.openFile({ path }),
        onOpenBrowserTab: project.openBrowserTab,
      };
    }
    case 'project-details': {
      const project = ctx.project?.();
      if (project === undefined) return null;
      return {
        projectId: project.projectId,
        sessionId: client.activeSessionId.value ?? undefined,
        onPreviewFile: project.previewFile,
        onRequestRolePrompt: project.requestRolePrompt,
        onOpenSettings: project.openSettings,
        askBlocked: project.askBlocked,
        onAskAbout: project.askAbout,
        onShowChanges: project.showChanges,
        onOpenPr: project.openPr,
        pickFolder: project.pickFolder,
      };
    }
    default:
      return null;
  }
}
