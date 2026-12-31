import { nextTick } from 'vue';
import type {
  AppRegisterPluginProviderInput, AppSessionInteractions, ApprovalDecision, PluginWsHookEventType,
} from '../../../core/api';
import { composerSessionScope, encodePluginItemUrl, isUrlAllowedByPluginNetwork } from '../../../core/lib';
import { serializeMention, serializeQuote } from '../../../editor/model';
import { liveComposerEditorFor } from '../../../editor/runtime';
import { getClientApi } from '../../client/api';
import { newPromptId } from '../../client/promptId';
import { usePlugins } from '../../composables/plugins/usePlugins';
import { useWorkspaceViews } from '../../composables/useWorkspaceViews';
import { approvalsStore } from '../../stores/approvals';
import { getEventConn } from '../../stores/connection';
import { sessionShellStore } from '../../stores/sessionShell';
import { sessionsStore } from '../../stores/sessions';
import { activePluginPageKey } from '../pluginPageRouteBridge';
import { PLUGIN_RESOLVE_CONTEXT_TIMEOUT_MS, registerPluginMentionContextResolver } from '../pluginReferences';
import { coreAndUiRpcHandlers } from './rpcCoreAndUi';
import { bindingForPort, invokePortCallback, splitCompositeKey } from './sandboxFrames';
import {
  assertAnyScopePermission, assertScopePermission, hasScopePermission, isDisallowedRelativeWorkspaceInput,
  normalizePluginWorkspaceRpcError, refreshClientModelCatalogQuietly, renderHostToolTitleTemplate,
  resolveOrCreateActiveWorkspaceSession, resolveRequestedPluginWorkspace, resolveWorkspaceGitSnapshot,
  type SessionWithOptionalGitFields,
} from './securityAndPresentation';
import {
  buildSessionInfo, buildSessionPendingInteractions, formatPluginSessionRecord, readLiveOrProvisionalTurns,
  recordSubmittedPluginPrompt, releaseWatchedSession, resolveCurrentPluginWorkspaceAndSession,
  retainWatchedSession, setPortGlobalSessionSubscribed,
} from './sessionStreamBridge';
import {
  assertNotAborted, bumpRegistry, hostLifecycleHooks, hostState, isAbortLikeError,
  normalizePluginQuestionAnswers, optTrimmed, parsePluginComposerImageFiles, readPluginInteractionId,
  recordPluginDiagnostic, reqTrimmed, requireExplicitPluginSessionId, RESERVED_BUILTIN_SLASH_COMMANDS,
  strParam, toPluginApprovalInteraction, toPluginQuestionInteraction, withHiddenSignal,
  type PluginRpcContext, type PluginRpcMethodHandler, type PluginSandboxInstance,
  type RegisteredHookInternal, type RegisteredToolInternal,
  type UiPluginMentionSearchItem, type UiPluginToolPresentation,
} from './stateAndTypes';

const resolvePluginTargetSessionId = (params: Record<string, unknown>): string =>
  optTrimmed(params, 'sessionId') ?? sessionsStore().activeSessionId ?? '';

const requirePluginTargetSessionId = (params: Record<string, unknown>, method: string): string => {
  const sessionId = resolvePluginTargetSessionId(params);
  if (!sessionId) throw new Error(`${method} requires sessionId (no active session)`);
  return sessionId;
};

const listSessionTurnsHandler: PluginRpcMethodHandler = async ({ instance, method, params }) => {
  assertScopePermission(instance, 'session:read', method);
  const targetId = strParam(params, 'sessionId') || sessionsStore().activeSessionId || '';
  if (!targetId) return [];
  const limit = typeof params['limit'] === 'number' && Number.isFinite(params['limit']) ? params['limit'] : undefined;
  const serverTurns = [...(await getClientApi().getAgentTurns(targetId, 'main', { pageSize: limit })).turns];
  return readLiveOrProvisionalTurns(targetId, serverTurns, limit);
};

const forkSessionHandler: PluginRpcMethodHandler = async ({ instance, method, params }) => {
  assertAnyScopePermission(instance, ['workspace:sessions', 'workspace:all'], method);
  const sessionId = requirePluginTargetSessionId(params, method);
  const title = optTrimmed(params, 'title');
  const turnIndex = typeof params['turnIndex'] === 'number' && Number.isInteger(params['turnIndex']) ? params['turnIndex'] : undefined;
  const forked = await getClientApi().forkSession(sessionId, {
    ...(title !== undefined ? { title } : {}),
    ...(turnIndex !== undefined ? { turnIndex } : {}),
  });
  return { id: forked.id, title: forked.title, workspaceId: forked.workspaceId ?? '', cwd: forked.cwd };
};

const sessionWorkspaceAndAgentRpcHandlers: Readonly<Record<string, PluginRpcMethodHandler>> = {
  'session.getCurrent': ({ instance, method }) => {
    assertScopePermission(instance, 'session:read', method);
    const activeId = sessionsStore().activeSessionId;
    return activeId ? buildSessionInfo(activeId) : null;
  },
  'session.get': async ({ instance, method, params }) => {
    assertScopePermission(instance, 'session:read', method);
    const sessionId = strParam(params, 'sessionId');
    if (!sessionId) return null;
    const local = buildSessionInfo(sessionId);
    if (local !== null) return local;
    try {
      const api = getClientApi();
      const fetched = await api.getSession(sessionId, { background: true });
      const hasLocal =
        (approvalsStore().approvalsBySession[sessionId]?.length ?? 0) > 0 ||
        (approvalsStore().questionsBySession[sessionId]?.length ?? 0) > 0;
      const remote =
        !hasLocal && fetched.pendingInteraction && fetched.pendingInteraction !== 'none'
          ? await api.listInteractions(sessionId).catch(() => undefined)
          : undefined;
      return formatPluginSessionRecord(
        fetched,
        { id: fetched.model, displayName: fetched.model, maxContextSize: fetched.usage.contextLimit, capabilities: [] },
        { used: fetched.usage.contextTokens, max: fetched.usage.contextLimit },
        buildSessionPendingInteractions(sessionId, remote),
      );
    } catch {
      return null;
    }
  },
  'session.getMessages': listSessionTurnsHandler,
  'session.listTurns': listSessionTurnsHandler,
  'session.subscribeEvents': ({ instance, binding, method, params }) => {
    assertScopePermission(instance, 'session:read', method);
    const explicitSid = optTrimmed(params, 'sessionId');
    if (explicitSid) retainWatchedSession(instance, binding, explicitSid);
    else setPortGlobalSessionSubscribed(instance, binding, true);
    return null;
  },
  'session.unsubscribeEvents': ({ instance, binding, params }) => {
    const explicitSid = optTrimmed(params, 'sessionId');
    if (explicitSid) releaseWatchedSession(instance, binding, explicitSid);
    else setPortGlobalSessionSubscribed(instance, binding, false);
    return null;
  },
  'session.sendPrompt': async ({ instance, method, params }) => {
    assertScopePermission(instance, 'session:write', method);
    const text = strParam(params, 'text');
    const explicitSid = optTrimmed(params, 'sessionId');
    const background = params['background'] === true;
    if (!text.trim()) throw new Error('session.sendPrompt requires non-empty text');
    const api = getClientApi();
    const navigateToChat =
      params['navigateToChat'] === true || (params['navigateToChat'] !== false && !background && explicitSid === undefined);

    let targetSid = explicitSid ?? sessionsStore().activeSessionId;
    if (!targetSid) {
      targetSid = await resolveOrCreateActiveWorkspaceSession(api);
      if (targetSid) {
        if (navigateToChat && hostState.delegates.selectSession) {
          activePluginPageKey.value = null;
          sessionShellStore().mainView = 'chat';
          await hostState.delegates.selectSession(targetSid);
        } else {
          sessionsStore().setActiveSessionId(targetSid);
        }
      }
    }

    if (navigateToChat) {
      activePluginPageKey.value = null;
      sessionShellStore().mainView = 'chat';
      if (targetSid && targetSid !== sessionsStore().activeSessionId) {
        if (hostState.delegates.selectSession) await hostState.delegates.selectSession(targetSid);
        else sessionsStore().setActiveSessionId(targetSid);
      }
    }

    if (!background && hostState.delegates.sendPrompt && targetSid !== undefined && targetSid === sessionsStore().activeSessionId) {
      recordSubmittedPluginPrompt(targetSid, text);
      return hostState.delegates.sendPrompt({ text, sessionId: targetSid });
    }
    if (!targetSid) throw new Error('No active session');
    const promptId = newPromptId();
    recordSubmittedPluginPrompt(targetSid, text, promptId);
    const res = await api.submitPrompt(targetSid, { promptId, delivery: 'queue', content: [{ type: 'text', text }] });
    return { status: res.status ?? res.acceptedAs, promptId, sessionId: targetSid };
  },
  'session.fillDraft': async ({ instance, method, params }) => {
    assertScopePermission(instance, 'session:write', method);
    activePluginPageKey.value = null;
    sessionShellStore().mainView = 'chat';
    await hostState.delegates.fillDraft?.({
      text: strParam(params, 'text'),
      mode: params['mode'] === 'append' ? 'append' : 'replace',
    });
    return null;
  },
  'session.steer': async ({ instance, method, params }) => {
    assertScopePermission(instance, 'session:write', method);
    const text = strParam(params, 'text');
    const sessionId = strParam(params, 'sessionId') || sessionsStore().activeSessionId;
    if (!sessionId) throw new Error('No active session');
    if (hostState.delegates.steerPrompt && sessionId === sessionsStore().activeSessionId) {
      await hostState.delegates.steerPrompt({ text, sessionId });
      return null;
    }
    await getClientApi().submitPrompt(sessionId, {
      promptId: newPromptId(),
      delivery: 'steer',
      content: [{ type: 'text', text }],
    });
    return null;
  },
  'session.cancel': async ({ instance, method, params }) => {
    assertScopePermission(instance, 'session:write', method);
    const sessionId = strParam(params, 'sessionId') || sessionsStore().activeSessionId;
    if (sessionId) await getClientApi().cancelSession(sessionId);
    return null;
  },
  'session.rename': async ({ instance, method, params }) => {
    assertScopePermission(instance, 'session:write', method);
    const sessionId = requirePluginTargetSessionId(params, method);
    const title = reqTrimmed(params, 'title', 'session.rename requires a non-empty title');
    await getClientApi().updateSession(sessionId, { title });
    if (sessionsStore().sessions.some((s) => s.id === sessionId)) {
      sessionsStore().updateSession(sessionId, (s) => ({ ...s, title }));
    }
    return { id: sessionId, title };
  },
  'session.generateTitle': async ({ instance, method, params }) => {
    assertScopePermission(instance, 'session:write', method);
    const sessionId = requirePluginTargetSessionId(params, method);
    const source =
      params['source'] === 'user_prompts' || params['source'] === 'first_turn' || params['source'] === 'digest'
        ? params['source']
        : undefined;
    const title = await getClientApi().generateSessionTitle(sessionId, {
      ...(params['force'] === true ? { force: true } : {}),
      ...(source !== undefined ? { source } : {}),
    });
    if (typeof title === 'string' && sessionsStore().sessions.some((s) => s.id === sessionId)) {
      sessionsStore().updateSession(sessionId, (s) => ({ ...s, title }));
    }
    return { id: sessionId, title: title ?? null };
  },
  'session.compact': async ({ instance, method, params }) => {
    assertScopePermission(instance, 'session:write', method);
    const sessionId = requirePluginTargetSessionId(params, method);
    const res = await getClientApi().compactSession(sessionId, optTrimmed(params, 'instruction'));
    return { sessionId, acceptedAs: res.acceptedAs, promptId: res.promptId };
  },
  'session.undo': async ({ instance, method, params }) => {
    assertScopePermission(instance, 'session:write', method);
    const sessionId = requirePluginTargetSessionId(params, method);
    const turnId = reqTrimmed(params, 'turnId', 'session.undo requires turnId');
    const removedTurnIds = await getClientApi().undoSession(sessionId, turnId, optTrimmed(params, 'agentId'));
    return { sessionId, removedTurnIds: [...removedTurnIds] };
  },
  'session.fork': forkSessionHandler,
  'workspace.forkSession': forkSessionHandler,
  'workspace.archiveSession': async ({ instance, method, params }) => {
    assertAnyScopePermission(instance, ['workspace:sessions', 'workspace:all'], method);
    const sessionId = requireExplicitPluginSessionId(params, method);
    await getClientApi().archiveSession(sessionId);
    return { id: sessionId, archived: true };
  },
  'workspace.restoreSession': async ({ instance, method, params }) => {
    assertAnyScopePermission(instance, ['workspace:sessions', 'workspace:all'], method);
    const sessionId = requireExplicitPluginSessionId(params, method);
    const restored = await getClientApi().restoreSession(sessionId);
    return { id: restored.id, title: restored.title, workspaceId: restored.workspaceId ?? '', cwd: restored.cwd, archived: false };
  },
  'workspace.deleteSession': async ({ instance, method, params, rpcSignal }) => {
    assertAnyScopePermission(instance, ['workspace:sessions', 'workspace:all'], method);
    const sessionId = requireExplicitPluginSessionId(params, method);
    const res = await getClientApi().deleteSession(
      sessionId,
      withHiddenSignal(
        {
          ...(params['removeWorktree'] === true ? { removeWorktree: true } : {}),
          ...(params['deleteBranch'] === true ? { deleteBranch: true } : {}),
        },
        rpcSignal,
      ),
    );
    return { id: sessionId, deleted: true, ...(res.worktree ? { worktree: res.worktree } : {}) };
  },
  'session.listInteractions': async ({ instance, method, params }) => {
    assertAnyScopePermission(instance, ['session:interactions', 'session:read'], method);
    const sessionId = resolvePluginTargetSessionId(params);
    if (!sessionId) return { sessionId: null, approvals: [], questions: [] };
    let pending: AppSessionInteractions;
    try {
      pending = await getClientApi().listInteractions(sessionId);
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
  },
  'session.respondApproval': async ({ instance, method, params }) => {
    assertScopePermission(instance, 'session:interactions', method);
    const sessionId = requirePluginTargetSessionId(params, method);
    const interactionId = readPluginInteractionId(params, 'approvalId');
    if (!interactionId) throw new Error('session.respondApproval requires interactionId');
    const decision = params['decision'];
    if (decision !== 'approved' && decision !== 'rejected' && decision !== 'cancelled') {
      throw new Error('session.respondApproval requires decision "approved" | "rejected" | "cancelled"');
    }
    const feedback = optTrimmed(params, 'feedback') ? (params['feedback'] as string) : undefined;
    const result = await getClientApi().respondApproval(sessionId, interactionId, {
      decision: decision satisfies ApprovalDecision,
      ...(params['scope'] === 'session' ? { scope: 'session' as const } : {}),
      ...(feedback !== undefined ? { feedback } : {}),
    });
    return { sessionId, interactionId, outcome: result.outcome, endedAt: result.endedAt };
  },
  'session.respondQuestion': async ({ instance, method, params }) => {
    assertScopePermission(instance, 'session:interactions', method);
    const sessionId = requirePluginTargetSessionId(params, method);
    const interactionId = readPluginInteractionId(params, 'questionId');
    if (!interactionId) throw new Error('session.respondQuestion requires interactionId');
    const api = getClientApi();
    if (params['dismissed'] === true) {
      const dismissed = await api.dismissQuestion(sessionId, interactionId);
      return { sessionId, interactionId, outcome: dismissed.outcome, endedAt: dismissed.endedAt };
    }
    const answers = normalizePluginQuestionAnswers(params['answers']);
    if (Object.keys(answers).length === 0) throw new Error('session.respondQuestion requires answers or dismissed: true');
    const note = optTrimmed(params, 'note') ? (params['note'] as string) : undefined;
    const result = await api.respondQuestion(sessionId, interactionId, {
      answers,
      method: 'click',
      ...(note !== undefined ? { note } : {}),
    });
    return { sessionId, interactionId, outcome: result.outcome, endedAt: result.endedAt };
  },
  'workspace.getCurrent': async ({ instance, method }) => {
    assertAnyScopePermission(instance, ['workspace:read', 'workspace:sessions', 'workspace:all'], method);
    const ws = useWorkspaceViews().visibleWorkspace.value;
    if (!ws) return null;
    const git = await resolveWorkspaceGitSnapshot(getClientApi(), ws.root, sessionsStore().activeSessionId);
    return { id: ws.id, name: ws.name, root: ws.root, ...(git !== undefined ? { git } : {}) };
  },
  'workspace.getGitStatus': async ({ instance, method, params, rpcSignal }) => {
    assertScopePermission(instance, 'workspace:git', method);
    const cwd = optTrimmed(params, 'cwd');
    try {
      return await getClientApi().pluginWorkspaceGitStatus(
        instance.pluginId,
        withHiddenSignal({ ...resolveCurrentPluginWorkspaceAndSession(), ...(cwd !== undefined ? { cwd } : {}) }, rpcSignal),
      );
    } catch (e) {
      throw normalizePluginWorkspaceRpcError(instance, method, e);
    }
  },
  'workspace.listFiles': async ({ instance, method, params, rpcSignal }) => {
    assertScopePermission(instance, 'workspace:files', method);
    const subPath = optTrimmed(params, 'subPath');
    if (subPath !== undefined && isDisallowedRelativeWorkspaceInput(subPath, true)) {
      const msg = `Subpath "${subPath}" escapes the workspace boundary`;
      recordPluginDiagnostic(instance.pluginId, 'permission-denied', msg, method);
      throw Object.assign(new Error(msg), { code: 'PERMISSION_DENIED' });
    }
    const glob = optTrimmed(params, 'glob');
    const maxEntries =
      typeof params['maxEntries'] === 'number' && Number.isFinite(params['maxEntries'])
        ? Math.max(1, Math.min(10_000, Math.trunc(params['maxEntries'])))
        : undefined;
    try {
      return (
        await getClientApi().pluginWorkspaceListFiles(
          instance.pluginId,
          withHiddenSignal({
            ...resolveCurrentPluginWorkspaceAndSession(),
            ...(subPath !== undefined ? { subPath } : {}),
            ...(glob !== undefined ? { glob } : {}),
            ...(maxEntries !== undefined ? { maxEntries } : {}),
            ...(params['includeHidden'] === true ? { includeHidden: true } : {}),
          }, rpcSignal),
        )
      ).files;
    } catch (e) {
      throw normalizePluginWorkspaceRpcError(instance, method, e);
    }
  },
  'workspace.readText': async ({ instance, method, params, rpcSignal }) => {
    assertScopePermission(instance, 'workspace:files', method);
    const relPath = reqTrimmed(params, 'path', 'workspace.readText requires a non-empty relative file path');
    if (isDisallowedRelativeWorkspaceInput(relPath, false)) {
      const msg = `Path "${relPath}" is blocked by workspace security rules`;
      recordPluginDiagnostic(instance.pluginId, 'permission-denied', msg, method);
      throw Object.assign(new Error(msg), { code: 'PERMISSION_DENIED' });
    }
    const maxBytes =
      typeof params['maxBytes'] === 'number' && Number.isFinite(params['maxBytes'])
        ? Math.max(1, Math.min(1_048_576, Math.trunc(params['maxBytes'])))
        : undefined;
    try {
      return (
        await getClientApi().pluginWorkspaceReadText(
          instance.pluginId,
          withHiddenSignal({ ...resolveCurrentPluginWorkspaceAndSession(), path: relPath, ...(maxBytes !== undefined ? { maxBytes } : {}) }, rpcSignal),
        )
      ).content;
    } catch (e) {
      throw normalizePluginWorkspaceRpcError(instance, method, e);
    }
  },
  'workspace.listWorkspaces': async ({ instance, method }) => {
    assertScopePermission(instance, 'workspace:all', method);
    const { mergedWorkspaces } = useWorkspaceViews();
    const list = mergedWorkspaces.value.length > 0 ? mergedWorkspaces.value : await getClientApi().listWorkspaces();
    return list.map((ws) => ({ id: ws.id, name: ws.name, root: ws.root }));
  },
  'workspace.listSessions': async ({ instance, method, params }) => {
    assertAnyScopePermission(instance, ['workspace:sessions', 'workspace:read', 'workspace:all'], method);
    const { requestedWsId } = resolveRequestedPluginWorkspace(instance, params, method);
    const limit = typeof params['limit'] === 'number' && Number.isFinite(params['limit']) ? params['limit'] : 50;
    const page = await getClientApi().listSessions({
      workspaceId: requestedWsId,
      pageSize: limit,
      archived: params['includeArchived'] === true ? 'all' : false,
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
        ? { git: { ...(s.worktree?.branch ? { branch: s.worktree.branch } : {}), ...(s.pullRequest ? { pullRequest: s.pullRequest } : {}) } }
        : {}),
      ...(s.worktree ? { worktree: s.worktree } : {}),
    }));
  },
  'workspace.createSession': async ({ instance, method, params, rpcSignal }) => {
    assertAnyScopePermission(instance, ['workspace:sessions', 'workspace:all'], method);
    const api = getClientApi();
    const { requestedWsId, ws } = resolveRequestedPluginWorkspace(instance, params, method);
    const rawWorktree =
      typeof params['worktree'] === 'object' && params['worktree'] !== null
        ? (params['worktree'] as { sourceBranch?: unknown })
        : undefined;
    const agentProfileId = optTrimmed(params, 'agentProfileId');
    const toolsOption = params['tools'] === 'none' ? 'none' : params['tools'] === 'default' ? 'default' : undefined;
    const sourceBranch =
      typeof rawWorktree?.sourceBranch === 'string' && rawWorktree.sourceBranch.length > 0
        ? rawWorktree.sourceBranch
        : 'HEAD';
    const created = await api.createSession(withHiddenSignal({
      title: typeof params['title'] === 'string' ? params['title'] : undefined,
      workspaceId: requestedWsId,
      cwd: ws?.root,
      model: typeof params['model'] === 'string' ? params['model'] : undefined,
      ...(params['hidden'] === true ? { hidden: true } : {}),
      ...(toolsOption !== undefined ? { tools: toolsOption } : {}),
      ...(agentProfileId !== undefined ? { agentProfileId } : {}),
      ...(rawWorktree !== undefined ? { worktree: { sourceBranch } } : {}),
    }, rpcSignal));
    assertNotAborted(rpcSignal);
    if (params['permissionMode'] === 'manual' || params['permissionMode'] === 'auto') {
      await api.updateSession(created.id, { permissionMode: params['permissionMode'] });
    }
    const initialPrompt = optTrimmed(params, 'initialPrompt') ? (params['initialPrompt'] as string) : undefined;
    if (initialPrompt !== undefined) {
      await api.submitPrompt(created.id, { promptId: newPromptId(), delivery: 'queue', content: [{ type: 'text', text: initialPrompt }] });
    }
    return { id: created.id, workspaceId: created.workspaceId ?? requestedWsId ?? '', cwd: created.cwd };
  },
  'workspace.activateSession': async ({ instance, method, params }) => {
    assertAnyScopePermission(instance, ['workspace:sessions', 'workspace:read', 'workspace:all'], method);
    const rawSessionId = params['sessionId'];
    const sessionId =
      typeof rawSessionId === 'string'
        ? rawSessionId.trim()
        : typeof rawSessionId === 'object' && rawSessionId !== null && typeof (rawSessionId as { sessionId?: unknown }).sessionId === 'string'
          ? (rawSessionId as { sessionId: string }).sessionId.trim()
          : '';
    if (!sessionId) throw new Error('workspace.activateSession requires sessionId');
    activePluginPageKey.value = null;
    sessionShellStore().mainView = 'chat';
    if (hostState.delegates.selectSession) await hostState.delegates.selectSession(sessionId);
    else sessionsStore().setActiveSessionId(sessionId);
    return null;
  },
  'workspace.removeWorktree': async ({ instance, method, params, rpcSignal }) => {
    assertAnyScopePermission(instance, ['workspace:sessions', 'workspace:all'], method);
    const sessionId = strParam(params, 'sessionId');
    if (!sessionId) return { removed: false, reason: 'missing_session_id' };
    const api = getClientApi();
    const session =
      sessionsStore().sessions.find((s) => s.id === sessionId) ??
      (await api.getSession(sessionId).catch(() => null));
    if (!session) return { removed: false, reason: 'session_not_found' };
    if (session.busy || session.mainTurnActive) return { removed: false, reason: 'session_busy' };
    const wtPath = session.worktree?.path;
    if (!wtPath) return { removed: false, reason: 'not_a_worktree' };
    const inspection = await api.inspectWorktrees(withHiddenSignal([wtPath], rpcSignal));
    assertNotAborted(rpcSignal);
    if (inspection.errors?.[wtPath] !== undefined) return { removed: false, reason: 'dirty_worktree' };
    const risk = inspection.items.find((item) => item.path === wtPath);
    if (risk && risk.uncommittedFiles > 0) return { removed: false, reason: 'dirty_worktree' };
    const prMerged =
      (session as SessionWithOptionalGitFields).pullRequest?.state === 'merged' ||
      (session as SessionWithOptionalGitFields).git?.pullRequest?.state === 'merged';
    if (risk && risk.unpushedCommits > 0 && !prMerged) return { removed: false, reason: 'unmerged_commits' };
    try {
      await api.removeWorktree(withHiddenSignal({ path: wtPath, deleteBranch: false }, rpcSignal));
      return { removed: true };
    } catch (error) {
      if (rpcSignal?.aborted || isAbortLikeError(error)) throw error;
      return { removed: false, reason: error instanceof Error ? error.message : String(error) };
    }
  },
  'tools.register': async ({ instance, binding, method, params }) => {
    assertScopePermission(instance, 'tools:register', method);
    if (instance.disabledCapabilities.has('tools')) return null;
    const name = reqTrimmed(params, 'name', 'tools.register requires tool name');
    const overwrite = params['overwrite'] === true;
    if (instance.tools.has(name) && !overwrite) {
      throw new Error(`Tool "${name}" is already registered; pass overwrite: true to replace it`);
    }
    const rawDisclosure = params['disclosure'];
    if (rawDisclosure !== undefined && rawDisclosure !== 'inline' && rawDisclosure !== 'deferred') {
      throw new Error('tools.register disclosure must be "inline" or "deferred"');
    }
    const staticTitle = optTrimmed(params, 'title');
    const titleTemplate = optTrimmed(params, 'titleTemplate');
    const entry: RegisteredToolInternal = {
      pluginId: instance.pluginId,
      name,
      overwrite,
      ...(rawDisclosure !== undefined ? { disclosure: rawDisclosure } : {}),
      description: strParam(params, 'description'),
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
        pluginId: instance.pluginId,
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
      if (res.code !== 0) throw new Error(res.msg ?? `Tool registration rejected (${res.code})`);
    }
    instance.tools.set(name, entry);
    for (const cacheKey of Object.keys(hostState.toolPresentations)) {
      if (cacheKey.startsWith(`${name}\0`) || cacheKey.includes(`__${name}\0`)) {
        delete hostState.toolPresentations[cacheKey];
      }
    }
    bumpRegistry();
    return null;
  },
  'tools.unregister': ({ instance, params }) => {
    const name = strParam(params, 'name');
    if (instance.tools.delete(name)) {
      void getEventConn()?.unregisterPluginTool?.({ pluginId: instance.pluginId, name }).catch(() => {});
      bumpRegistry();
    }
    return null;
  },
  'hooks.register': async ({ instance, binding, method, params }) => {
    assertScopePermission(instance, 'hooks:register', method);
    if (instance.disabledCapabilities.has('hooks')) return null;
    const hookId = strParam(params, 'hookId');
    const event = typeof params['event'] === 'string' ? (params['event'] as PluginWsHookEventType) : undefined;
    if (!hookId || !event) throw new Error('hooks.register requires hookId and event');
    const matcher = typeof params['matcher'] === 'string' ? params['matcher'] : undefined;
    const entry: RegisteredHookInternal = { pluginId: instance.pluginId, hookId, event, matcher, port: binding.port };
    const conn = getEventConn();
    if (conn?.registerPluginHook) {
      const res = await conn.registerPluginHook({ hookId, pluginId: instance.pluginId, event, matcher });
      if (res.code !== 0) throw new Error(res.msg ?? `Hook registration rejected (${res.code})`);
    }
    instance.hooks.set(hookId, entry);
    bumpRegistry();
    return null;
  },
  'hooks.unregister': ({ instance, params }) => {
    const hookId = strParam(params, 'hookId');
    if (instance.hooks.delete(hookId)) {
      void getEventConn()?.unregisterPluginHook?.({ hookId }).catch(() => {});
      bumpRegistry();
    }
    return null;
  },
  'commands.register': ({ instance, binding, method, params }) => {
    assertScopePermission(instance, 'commands:register', method);
    if (instance.disabledCapabilities.has('commands')) return null;
    const cleanName = strParam(params, 'name').trim().replace(/^\/+/, '');
    if (!cleanName || /\s/.test(cleanName)) throw new Error('commands.register requires a single-token command name');
    if (RESERVED_BUILTIN_SLASH_COMMANDS.has(cleanName.toLowerCase())) {
      const message = `Slash command "/${cleanName}" is a reserved built-in command and cannot be overridden`;
      recordPluginDiagnostic(instance.pluginId, 'permission-denied', message, method);
      throw Object.assign(new Error(message), { code: 'RESERVED_COMMAND' });
    }
    instance.commands.set(cleanName, {
      key: `${instance.pluginId}:${cleanName}`,
      pluginId: instance.pluginId,
      pluginDisplayName: instance.displayName,
      name: cleanName,
      slashName: `/${cleanName}`,
      description: strParam(params, 'description'),
      port: binding.port,
    });
    bumpRegistry();
    return null;
  },
  'commands.unregister': ({ instance, params }) => {
    if (instance.commands.delete(strParam(params, 'name').trim().replace(/^\/+/, ''))) bumpRegistry();
    return null;
  },
  'composer.registerMentionSource': ({ instance, binding, method, params }) => {
    assertScopePermission(instance, 'mentions:register', method);
    if (instance.disabledCapabilities.has('mentions')) return null;
    const id = reqTrimmed(params, 'id', 'composer.registerMention requires id');
    instance.mentionSources.set(id, {
      key: `${instance.pluginId}:${id}`,
      pluginId: instance.pluginId,
      id,
      title: strParam(params, 'title').trim() || id,
      icon: typeof params['icon'] === 'string' ? params['icon'] : undefined,
      port: binding.port,
    });
    bumpRegistry();
    return null;
  },
  'composer.unregisterMentionSource': ({ instance, params }) => {
    if (instance.mentionSources.delete(strParam(params, 'id'))) bumpRegistry();
    return null;
  },
  'providers.register': async ({ instance, method, params }) => {
    const pluginId = instance.pluginId;
    assertScopePermission(instance, 'providers:register', method);
    if (instance.disabledCapabilities.has('providers:register')) {
      const msg = `Plugin "${pluginId}" capability "providers:register" is disabled`;
      recordPluginDiagnostic(pluginId, 'permission-denied', msg, method);
      throw Object.assign(new Error(msg), { code: 'PERMISSION_DENIED' });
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
    const { state: shelfState } = usePlugins();
    if (transport.kind === 'http') {
      const baseUrl = typeof transport.baseUrl === 'string' ? transport.baseUrl.trim() : '';
      if (!baseUrl || !isUrlAllowedByPluginNetwork(baseUrl, instance.effectivePermissions.network)) {
        const msg = `HTTP provider baseUrl "${baseUrl}" is not allowed by approved permissions.network`;
        recordPluginDiagnostic(pluginId, 'network-denied', msg, method);
        throw Object.assign(new Error(msg), { code: 'NETWORK_BLOCKED' });
      }
    } else if (transport.kind === 'acp' || transport.kind === 'backend') {
      const installedSummary = shelfState.installed.find((item) => item.id === pluginId);
      if (transport.kind === 'backend' && installedSummary && !installedSummary.hasBackend) {
        const msg = `Plugin "${pluginId}" must declare a top-level "backend" in kimi.plugin.json for backend providers`;
        recordPluginDiagnostic(pluginId, 'permission-denied', msg, method);
        throw Object.assign(new Error(msg), { code: 'PERMISSION_DENIED' });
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
        throw Object.assign(new Error(msg), { code: 'PERMISSION_DENIED' });
      }
    }
    const api = getClientApi();
    if (typeof api.registerPluginProvider !== 'function') {
      throw new Error('Dynamic plugin provider registration is unavailable on this host');
    }
    const result = await api.registerPluginProvider(pluginId, providerInput);
    instance.providers.add(result.providerId);
    refreshClientModelCatalogQuietly(api);
    bumpRegistry();
    return result;
  },
  'providers.unregister': async ({ instance, method, params }) => {
    assertScopePermission(instance, 'providers:register', method);
    const providerId = reqTrimmed(params, 'providerId', 'providers.unregister requires a non-empty providerId');
    instance.providers.delete(providerId);
    const api = getClientApi();
    if (typeof api.unregisterPluginProvider === 'function') await api.unregisterPluginProvider(instance.pluginId, providerId);
    refreshClientModelCatalogQuietly(api);
    bumpRegistry();
    return { ok: true };
  },
  'composer.insertReference': async ({ instance, method, params }) => {
    const pluginId = instance.pluginId;
    assertScopePermission(instance, 'session:write', method);
    const explicitSid = optTrimmed(params, 'sessionId');
    const shouldFocus = params['focus'] !== false;
    const mentionId = optTrimmed(params, 'mentionId');
    const imageFiles = parsePluginComposerImageFiles(pluginId, params);

    let mentionReference: { readonly name: string; readonly path: string; readonly wire: string } | undefined;
    let quoteReference:
      | { readonly text: string; readonly source?: string; readonly comment?: string; readonly wire: string }
      | undefined;

    if (mentionId !== undefined) {
      const itemId = strParam(params, 'itemId').trim();
      const label = strParam(params, 'label').trim();
      if (!itemId || !label) {
        throw new Error('composer.insertReference mention mode requires non-empty mentionId, itemId, and label');
      }
      if (mentionId.includes('/') || mentionId.includes('\0') || itemId.includes('\0')) {
        throw new Error('Invalid mentionId or itemId for composer.insertReference');
      }
      if (instance.mentionSources.size > 0 && !instance.mentionSources.has(mentionId)) {
        throw new Error(`Mention source "${mentionId}" is not registered by plugin "${pluginId}"`);
      }
      const compositeItemId = `${mentionId}/${itemId}`;
      const pluginUri = encodePluginItemUrl(pluginId, compositeItemId, hostState.currentUriScheme.value);
      hostState.mentionItemSourceByKey.set(`${pluginId}\0${compositeItemId}`, mentionId);
      mentionReference = {
        name: label,
        path: pluginUri,
        wire: serializeMention({ kind: 'plugin', name: label, path: pluginUri }),
      };
    } else {
      const content = strParam(params, 'content');
      if (content.trim().length === 0 && imageFiles.length === 0) {
        throw new Error('composer.insertReference quote mode requires non-empty content');
      }
      if (content.trim().length > 0) {
        const rawSource = optTrimmed(params, 'source') ?? optTrimmed(params, 'label');
        const comment = typeof params['comment'] === 'string' && params['comment'].length > 0 ? params['comment'] : undefined;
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
        if (hostState.delegates.selectSession) await hostState.delegates.selectSession(explicitSid);
        else sessionsStore().setActiveSessionId(explicitSid);
      }
      if (activePluginPageKey.value !== null || sessionShellStore().mainView !== 'chat') {
        activePluginPageKey.value = null;
        sessionShellStore().mainView = 'chat';
        await nextTick();
      }
    }

    const targetSid = explicitSid ?? (sessionsStore().activeSessionId || undefined);
    if (imageFiles.length > 0 && hostState.delegates.addComposerAttachments) {
      await hostState.delegates.addComposerAttachments({
        files: imageFiles,
        ...(targetSid !== undefined ? { sessionId: targetSid } : {}),
      });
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
        editor.insertMention({ kind: 'plugin', name: mentionReference.name, path: mentionReference.path }, undefined, { focus: shouldFocus });
      } else if (quoteReference !== undefined) {
        editor.insertQuote(
          { text: quoteReference.text, ...(quoteReference.source !== undefined ? { source: quoteReference.source } : {}) },
          quoteReference.comment,
          { focus: shouldFocus },
        );
      }
      return null;
    }

    const fallbackWire = mentionReference?.wire ?? quoteReference?.wire ?? '';
    if (fallbackWire.length > 0 && hostState.delegates.fillDraft && (explicitSid === undefined || explicitSid === sessionsStore().activeSessionId)) {
      await hostState.delegates.fillDraft({ text: fallbackWire, mode: 'append' });
    }
    return null;
  },
};

export function dispatchPluginRpc(ctx: PluginRpcContext): unknown {
  const handler = coreAndUiRpcHandlers[ctx.method] ?? sessionWorkspaceAndAgentRpcHandlers[ctx.method];
  if (!handler) throw new Error(`Unsupported plugin RPC method: ${ctx.method}`);
  return handler(ctx);
}

export async function searchPluginMentionSource(
  sourceKey: string,
  query: string,
): Promise<UiPluginMentionSearchItem[]> {
  const parsed = splitCompositeKey(sourceKey);
  if (!parsed) return [];
  const { pluginId, viewId: sourceId } = parsed;
  await hostLifecycleHooks.ensureSandboxBooted(pluginId);
  const instance = hostState.instances[pluginId];
  const src = instance?.mentionSources.get(sourceId);
  if (!instance || !src || !hasScopePermission(instance.effectivePermissions, 'mentions:register')) return [];
  const binding = bindingForPort(instance, src.port);
  if (!binding) return [];
  try {
    const raw = await invokePortCallback(binding, 'mention.search', sourceId, { query }, undefined, 5000);
    if (!Array.isArray(raw)) return [];
    const results: UiPluginMentionSearchItem[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const id = strParam(obj, 'id');
      if (!id) continue;
      hostState.mentionItemSourceByKey.set(`${pluginId}\0${id}`, sourceId);
      results.push({
        id,
        label: typeof obj['label'] === 'string' ? obj['label'] : id,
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
  if (!hostState.instances[pluginId]) return '';
  let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      (async () => {
        await hostLifecycleHooks.ensureSandboxBooted(pluginId, timeoutMs);
        const instance = hostState.instances[pluginId];
        if (!instance || !hasScopePermission(instance.effectivePermissions, 'mentions:register')) return '';
        const slashIdx = itemId.indexOf('/');
        const prefixMentionId = slashIdx > 0 ? itemId.slice(0, slashIdx) : undefined;
        const strippedItemId = slashIdx > 0 ? itemId.slice(slashIdx + 1) : undefined;
        const knownSourceId =
          hostState.mentionItemSourceByKey.get(`${pluginId}\0${itemId}`) ??
          (prefixMentionId !== undefined && instance.mentionSources.has(prefixMentionId) ? prefixMentionId : undefined);
        const candidateSources =
          knownSourceId !== undefined && instance.mentionSources.has(knownSourceId)
            ? [instance.mentionSources.get(knownSourceId)!]
            : [...instance.mentionSources.values()];
        for (const src of candidateSources) {
          const binding = bindingForPort(instance, src.port);
          if (!binding) continue;
          const candidateIds =
            prefixMentionId === src.id && strippedItemId !== undefined && strippedItemId.length > 0
              ? [strippedItemId, itemId]
              : [itemId];
          for (const candidateId of candidateIds) {
            try {
              const value = await invokePortCallback(binding, 'mention.resolveContext', src.id, { id: candidateId }, undefined, timeoutMs);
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

function resolveStaticOrTemplatedToolLabel(
  tool: RegisteredToolInternal,
  parsedArgs: Readonly<Record<string, unknown>>,
): string | undefined {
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

function findMatchedDynamicTool(toolName: string): { instance: PluginSandboxInstance; tool: RegisteredToolInternal } | null {
  for (const instance of Object.values(hostState.instances)) {
    if (!instance) continue;
    const direct = instance.tools.get(toolName);
    if (direct && toolHasPresentationMeta(direct)) return { instance, tool: direct };
    const sanitizedPrefix = `${instance.pluginId.replace(/[^A-Za-z0-9_-]/g, '_')}__`;
    if (toolName.startsWith(sanitizedPrefix)) {
      const prefixed = instance.tools.get(toolName.slice(sanitizedPrefix.length));
      if (prefixed && toolHasPresentationMeta(prefixed)) return { instance, tool: prefixed };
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
  if (cacheKey in hostState.toolPresentations) return hostState.toolPresentations[cacheKey] ?? null;
  if (hostState.toolPresentationInFlight.has(cacheKey)) return null;

  let parsedArgs: Record<string, unknown> = {};
  if (rawArg.trim().length > 0) {
    try {
      const parsed = JSON.parse(rawArg) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) parsedArgs = parsed as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  const staticOrTemplated = resolveStaticOrTemplatedToolLabel(matchedTool, parsedArgs);
  if (!matchedTool.hasPresent && !matchedTool.hasTitle) {
    const p = staticOrTemplated !== undefined ? { label: staticOrTemplated } : null;
    hostState.toolPresentations[cacheKey] = p;
    return p;
  }

  const binding = bindingForPort(matchedInstance, matchedTool.port);
  if (!binding) return null;
  hostState.toolPresentationInFlight.add(cacheKey);
  void invokePortCallback(binding, 'tool.present', matchedTool.name, parsedArgs, undefined, 1500)
    .then((raw) => {
      if (raw && typeof raw === 'object') {
        const obj = raw as Record<string, unknown>;
        const rawLabel = optTrimmed(obj, 'label');
        const rawSummary = optTrimmed(obj, 'summary');
        if (rawLabel !== undefined || rawSummary !== undefined) {
          hostState.toolPresentations[cacheKey] = {
            label: rawLabel ?? staticOrTemplated ?? matchedTool.name,
            ...(rawSummary !== undefined ? { summary: rawSummary } : {}),
          };
          return;
        }
      }
      hostState.toolPresentations[cacheKey] = staticOrTemplated !== undefined ? { label: staticOrTemplated } : null;
    })
    .catch(() => {
      hostState.toolPresentations[cacheKey] = staticOrTemplated !== undefined ? { label: staticOrTemplated } : null;
    })
    .finally(() => {
      hostState.toolPresentationInFlight.delete(cacheKey);
    });

  return null;
}
