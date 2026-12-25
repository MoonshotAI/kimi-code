import {
  BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
  ErrorCodes,
  isBusinessMembershipRevokedCode,
  type AgentReplayRecord,
  type BackgroundTaskInfo,
  type ContextMessage,
  type GoalChange,
  type PermissionMode,
  type ResumedAgentState,
  type Session,
  type ToolCall,
  type ToolInputDisplay,
} from '@moonshot-ai/kimi-code-sdk/lite';

import { t } from '#/tui/i18n';

import { isAgentSwarmRejection } from '../components/messages/agent-swarm-progress';
import { ToolCallComponent } from '../components/messages/tool-call';
import { ShellRunComponent } from '../components/messages/shell-run';
import { ReplayTurnBoundaryComponent } from '../components/messages/user-message';
import { errorReportHintLine } from '../constant/feedback';
import {
  ERROR_STATUS_PREFIX,
  OAUTH_LOGIN_REQUIRED_CODE,
  OAUTH_LOGIN_REQUIRED_STARTUP_NOTICE,
  PROMPT_HOOK_BLOCKED_TURN_STOPPED_NOTICE,
  PROVIDER_FILTERED_TURN_STOPPED_NOTICE,
  TURN_INTERRUPTED_BY_USER_NOTICE,
} from '../constant/kimi-tui';
import { currentTheme, type ColorToken } from '../theme';
import type {
  AppState,
  BackgroundAgentMetadata,
  ToolResultBlockData,
  TranscriptEntry,
} from '../types';
import { formatErrorMessage, formatErrorPayload } from '../utils/event-payload';
import { formatCliBusinessMembershipRevokedMessage } from '../utils/business-membership';
import { formatBackgroundAgentTranscript } from '../utils/background-agent-status';
import { formatBackgroundTaskTranscript } from '../utils/background-task-status';
import { modelDisplayName } from '../components/dialogs/model-selector';
import { buildGoalCompletionMessage } from '../utils/goal-completion';
import { PERMISSION_MODE_DISPLAY_NAMES } from '../utils/permission-mode';
import { formatBashOutputForDisplay } from '../utils/shell-output';
import { markTranscriptComponent } from '../utils/transcript-component-metadata';
import {
  appStateFromResumeAgent,
  backgroundOrigin,
  bundledSkillsFromOrigin,
  collectReplayMessageContent,
  contentPartsToText,
  countActiveBackgroundTasks,
  createReplayRenderContext,
  formatHookResultMessageForTranscript,
  isTerminalBackgroundTask,
  isUserPromptSubmitHookPart,
  limitReplayRecordsByTurn,
  REPLAY_TURN_LIMIT,
  replayBackgroundProjection,
  replayEntry,
  skillActivationFromOrigin,
  stripBundledSkillParts,
  pluginCommandFromOrigin,
  toolCallFromReplayMessage,
  toolResultOutput,
  userSlashSkillPromptText,
  withoutUserPromptSubmitHookParts,
  type BackgroundTaskNotificationOrigin,
  type ReplayRenderContext,
  type SkillActivationProjection,
  type PluginCommandProjection,
} from '../utils/message-replay';
import type { StreamingUIController } from './streaming-ui';
import type { SessionEventHandler } from './session-event-handler';
import type { TUIState } from '../tui-state';

type GoalReplayRecord = Extract<AgentReplayRecord, { type: 'goal_updated' }>;
type CompactionReplayRecord = Extract<AgentReplayRecord, { type: 'compaction' }>;
type TurnEndedReplayRecord = Extract<AgentReplayRecord, { type: 'turn_ended' }>;
type GoalReplayLifecycleChange = GoalChange & { readonly kind: 'lifecycle' };

export interface SessionReplayHost {
  state: TUIState;
  readonly streamingUI: StreamingUIController;
  readonly sessionEventHandler: SessionEventHandler;
  setAppState(patch: Partial<AppState>): void;
  showError(msg: string): void;
  showStatus?(message: string, color?: 'warning'): void;
  appendTranscriptEntry(entry: TranscriptEntry): void;
  mergeAllTurnSteps(): void;
  restoreProgramStatusBackground?(tasks: readonly BackgroundTaskInfo[]): void;
}

function extractBashTag(
  text: string,
  tag: 'bash-input' | 'bash-stdout' | 'bash-stderr',
): string | undefined {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(text);
  return match?.[1] === undefined ? undefined : unescapeBashXml(match[1]);
}

function unescapeBashXml(text: string): string {
  return text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&');
}

function preserveBundleHookResults(
  replay: readonly AgentReplayRecord[],
  maxTurns: number,
): readonly AgentReplayRecord[] {
  const limited = limitReplayRecordsByTurn(replay, maxTurns);
  const first = limited[0];
  if (first?.type !== 'message' || bundledSkillsFromOrigin(first.message.origin).length === 0) {
    return limited;
  }
  const firstIndex = replay.indexOf(first);
  if (firstIndex < 0) return limited;
  let start = firstIndex;
  for (;;) {
    const candidate = replay[start - 1];
    if (candidate?.type !== 'message' || candidate.message.origin?.kind !== 'hook_result') break;
    start -= 1;
  }
  return start === firstIndex ? limited : [...replay.slice(start, firstIndex), ...limited];
}

export class SessionReplayRenderer {
  constructor(private readonly host: SessionReplayHost) {}

  async hydrateFromReplay(session: Session): Promise<boolean> {
    this.host.setAppState({ isReplaying: true });
    try {
      const main = session.getResumeState()?.agents['main'];
      if (main === undefined) {
        this.host.showError(
          t({
            en: 'Session history is unavailable for this session.',
            zh: '这个会话的历史记录不可用。',
          }),
        );
        return false;
      }
      if (main.replayError !== undefined) {
        this.host.showError(
          t({
            en: `Failed to replay session history: ${main.replayError}`,
            zh: `回放会话历史失败：${main.replayError}`,
          }),
        );
        return false;
      }
      if (main.replayWarning !== undefined) {
        this.host.showStatus?.(
          t({ en: `Warning: ${main.replayWarning}`, zh: `警告：${main.replayWarning}` }),
          'warning',
        );
      }

      this.hydrateSnapshot(main);
      this.renderRecords(main);
      this.applyTerminalBackgroundAgentStatuses(main);
      this.host.sessionEventHandler.notifications.restore(session.getResumeState());
      this.host.mergeAllTurnSteps();
      return true;
    } catch (error) {
      const message = formatErrorMessage(error);
      this.host.showError(
        t({
          en: `Failed to replay session history: ${message}`,
          zh: `回放会话历史失败：${message}`,
        }),
      );
      return false;
    } finally {
      this.host.setAppState({ isReplaying: false });
    }
  }

  private hydrateSnapshot(agent: ResumedAgentState): void {
    this.host.setAppState(appStateFromResumeAgent(agent));
    this.hydrateBackgroundState(agent);
  }

  private applyTerminalBackgroundAgentStatuses(agent: ResumedAgentState): void {
    for (const info of agent.background) {
      if (info.kind !== 'agent') continue;
      if (!isTerminalBackgroundTask(info)) continue;
      const status = info.status;
      if (
        status !== 'completed' &&
        status !== 'failed' &&
        status !== 'timed_out' &&
        status !== 'killed' &&
        status !== 'lost'
      ) {
        continue;
      }
      this.host.streamingUI.applyBackgroundTaskTerminalStatus({
        agentId: info.agentId,
        description: info.description,
        status,
      });
    }
  }

  private hydrateBackgroundState(agent: ResumedAgentState): void {
    const { state, sessionEventHandler } = this.host;
    const projection = replayBackgroundProjection(agent.background, state.appState.availableModels);
    sessionEventHandler.subAgentEventHandler.backgroundAgentMetadata = new Map(
      projection.backgroundAgentMetadata,
    );
    sessionEventHandler.backgroundTasks.clear();
    for (const info of agent.background) {
      sessionEventHandler.backgroundTasks.set(info.taskId, info);
    }
    this.host.restoreProgramStatusBackground?.(agent.background);
    sessionEventHandler.backgroundTaskTranscriptedTerminal.clear();
    for (const info of agent.background) {
      if (isTerminalBackgroundTask(info)) {
        sessionEventHandler.backgroundTaskTranscriptedTerminal.add(info.taskId);
      }
    }
    state.footer.setBackgroundCounts(countActiveBackgroundTasks(sessionEventHandler.backgroundTasks));
    state.ui.requestRender();
  }

  private renderRecords(agent: ResumedAgentState): void {
    const context = createReplayRenderContext();
    const records = [...preserveBundleHookResults(agent.replay, REPLAY_TURN_LIMIT)];
    for (let i = 0; i < records.length; i++) {
      i = this.renderRecordWithBundleLookahead(context, records, i);
    }
    this.flushAssistant(context);
    this.cleanupRuntime(context);
  }

  private renderRecordWithBundleLookahead(
    context: ReplayRenderContext,
    records: readonly AgentReplayRecord[],
    index: number,
  ): number {
    const record = records[index]!;
    if (record.type === 'message' && record.message.origin?.kind === 'hook_result') {
      let end = index;
      for (;;) {
        const candidate = records[end + 1];
        if (candidate?.type !== 'message' || candidate.message.origin?.kind !== 'hook_result') {
          break;
        }
        end += 1;
      }
      const next = records[end + 1];
      if (next?.type === 'message' && bundledSkillsFromOrigin(next.message.origin).length > 0) {
        const hookResults: ContextMessage[] = [];
        for (let j = index; j <= end; j++) {
          const hookRecord = records[j]!;
          if (hookRecord.type === 'message') hookResults.push(hookRecord.message);
        }
        this.renderBundledPrompt(context, next.message, hookResults);
        return end + 1;
      }
    }
    this.renderRecord(context, record);
    return index;
  }

  private renderRecord(context: ReplayRenderContext, record: AgentReplayRecord): void {
    switch (record.type) {
      case 'message':
        this.renderMessage(context, record.message);
        return;
      case 'compaction':
        this.renderCompaction(context, record);
        return;
      case 'goal_updated':
        this.renderGoalReplayRecord(context, record);
        return;
      case 'plan_updated':
        this.flushAssistant(context);
        if (!record.enabled && context.suppressNextPlanModeOffNotice) {
          context.suppressNextPlanModeOffNotice = false;
          return;
        }
        context.suppressNextPlanModeOffNotice = false;
        this.host.appendTranscriptEntry(
          replayEntry(
            context,
            'status',
            t({
              en: `Plan mode: ${record.enabled ? 'ON' : 'OFF'}`,
              zh: `Plan 模式：${record.enabled ? '开启' : '关闭'}`,
            }),
            'notice',
          ),
        );
        return;
      case 'permission_updated':
        this.flushAssistant(context);
        this.renderPermissionUpdate(context, record.mode);
        return;
      case 'approval_result':
        this.flushAssistant(context);
        this.renderApprovalResult(context, record.record);
        return;
      case 'config_updated':
        return;
      case 'turn_ended':
        this.renderTurnEnded(context, record);
        return;
    }
  }

  private renderTurnEnded(
    context: ReplayRenderContext,
    { reason, error }: TurnEndedReplayRecord,
  ): void {
    this.flushAssistant(context);
    const show = (content: string, color?: ColorToken): void => {
      this.host.appendTranscriptEntry({
        ...replayEntry(context, 'status', content, 'plain'),
        color,
      });
    };
    if (reason === 'cancelled') {
      show(t(TURN_INTERRUPTED_BY_USER_NOTICE), 'error');
      return;
    }
    if (reason === 'blocked') {
      show(t(PROMPT_HOOK_BLOCKED_TURN_STOPPED_NOTICE), 'error');
      return;
    }
    if (reason !== 'failed' || error === undefined) return;
    if (error.code === ErrorCodes.PROVIDER_FILTERED) {
      show(t(PROVIDER_FILTERED_TURN_STOPPED_NOTICE), 'error');
    }
    if (
      isBusinessMembershipRevokedCode(error.details?.['providerErrorCode']) ||
      error.message === BUSINESS_MEMBERSHIP_REVOKED_MESSAGE
    ) {
      show(`${t(ERROR_STATUS_PREFIX)}${formatCliBusinessMembershipRevokedMessage()}`, 'error');
      return;
    }
    if (error.code === OAUTH_LOGIN_REQUIRED_CODE) {
      show(`${t(ERROR_STATUS_PREFIX)}${t(OAUTH_LOGIN_REQUIRED_STARTUP_NOTICE)}`, 'error');
      return;
    }
    show(`${t(ERROR_STATUS_PREFIX)}${formatErrorPayload(error)}`, 'error');
    show(errorReportHintLine());
  }

  private renderMessage(context: ReplayRenderContext, message: ContextMessage): void {
    switch (message.role) {
      case 'user':
        this.renderUserMessage(context, message);
        return;
      case 'assistant':
        if (message.origin?.kind === 'hook_result') {
          this.renderHookResult(context, message);
          this.renderToolCalls(context, message.toolCalls, message.toolCallDisplays);
          return;
        }
        collectReplayMessageContent(context.assistant, message.content);
        this.flushAssistant(context);
        this.renderToolCalls(context, message.toolCalls, message.toolCallDisplays);
        return;
      case 'tool':
        this.flushAssistant(context);
        this.renderToolResult(context, message);
        return;
      case 'system':
        return;
      default:
        return;
    }
  }

  private renderUserMessage(context: ReplayRenderContext, message: ContextMessage): void {
    const origin = backgroundOrigin(message);
    if (origin !== undefined) {
      this.flushAssistant(context);
      this.renderBackgroundTaskNotification(context, origin);
      return;
    }
    if (message.origin?.kind === 'hook_result') {
      this.renderHookResult(context, message);
      return;
    }
    if (message.origin?.kind === 'injection') {
      return;
    }
    if (message.origin?.kind === 'shell_command') {
      this.flushAssistant(context);
      const text = contentPartsToText(message.content);
      if (message.origin.phase === 'input') {
        const cmd = (extractBashTag(text, 'bash-input') ?? text).trim();
        this.advanceTurn(context);
        this.host.appendTranscriptEntry({
          ...replayEntry(context, 'user', currentTheme.fg('shellMode', `$ ${cmd}`), 'plain', {
            bullet: '',
          }),
          color: 'shellMode',
          shellCommand: true,
        });
      } else {
        const stdout = (extractBashTag(text, 'bash-stdout') ?? '').trim();
        const stderr = (extractBashTag(text, 'bash-stderr') ?? '').trim();
        const output = new ShellRunComponent(() => this.host.state.ui.requestRender());
        output.finish(stdout, stderr, message.origin.isError);
        if (this.host.state.transcriptContainer.toolOutputExpanded) output.setExpanded(true);
        markTranscriptComponent(output, {
          ...replayEntry(
            context,
            'status',
            formatBashOutputForDisplay(stdout, stderr, message.origin.isError),
            'plain',
          ),
          shellCommand: true,
        });
        this.host.state.transcriptContainer.addChild(output);
      }
      return;
    }
    if (message.origin?.kind === 'cron_job') {
      this.renderCronJob(context, message);
      return;
    }
    if (message.origin?.kind === 'cron_missed') {
      this.renderCronMissed(context, message);
      return;
    }
    if (message.origin?.kind === 'system_trigger') {
      if (message.origin.name === 'goal_continuation') {
        this.advanceTurn(context);
        const boundary = new ReplayTurnBoundaryComponent();
        markTranscriptComponent(boundary, replayEntry(context, 'user', '', 'plain'));
        this.host.state.transcriptContainer.addChild(boundary);
      }
      return;
    }

    this.flushAssistant(context);
    const skill = skillActivationFromOrigin(message.origin);
    if (skill !== undefined) {
      if (skill.trigger === 'user-slash') {
        this.renderUserSlashSkillPrompt(context, message, skill);
        return;
      }
      this.renderSkillActivation(context, skill);
      this.renderHookParts(context, message);
      return;
    }
    const pluginCommand = pluginCommandFromOrigin(message.origin);
    if (pluginCommand !== undefined) {
      this.renderPluginCommand(context, pluginCommand);
      if (message.origin?.kind === 'plugin_command' && message.origin.trigger === 'user-slash') {
        this.advanceTurn(context);
      }
      this.renderHookParts(context, message);
      return;
    }

    if (bundledSkillsFromOrigin(message.origin).length > 0) {
      this.renderBundledPrompt(context, message);
      return;
    }
    this.advanceTurn(context);
    this.renderHookParts(context, message);
    this.host.appendTranscriptEntry(
      replayEntry(
        context,
        'user',
        contentPartsToText(withoutUserPromptSubmitHookParts(message.content)),
        'plain',
      ),
    );
  }

  private renderHookParts(context: ReplayRenderContext, message: ContextMessage): void {
    for (const part of message.content.filter(isUserPromptSubmitHookPart)) {
      this.renderHookResultEntry(
        context,
        formatHookResultMessageForTranscript(part.text, 'UserPromptSubmit', false),
      );
    }
  }

  private renderBundledPrompt(
    context: ReplayRenderContext,
    message: ContextMessage,
    hookResults: readonly ContextMessage[] = [],
  ): void {
    this.advanceTurn(context);
    this.registerBundledSkillActivations(context, message);
    for (const hookResult of hookResults) {
      this.renderHookResult(context, hookResult);
    }
    this.renderHookParts(context, message);
    const callerMessage = { ...message, content: withoutUserPromptSubmitHookParts(message.content) };
    this.host.appendTranscriptEntry({
      ...replayEntry(
        context,
        'user',
        contentPartsToText(stripBundledSkillParts(callerMessage)),
        'plain',
      ),
      skillNames: bundledSkillsFromOrigin(message.origin).map((skill) => skill.skillName),
      inlineSkillActivations: bundledSkillsFromOrigin(message.origin).map((skill) => ({
        skillName: skill.skillName,
        path: skill.skillPath,
      })),
    });
  }

  private registerBundledSkillActivations(
    context: ReplayRenderContext,
    message: ContextMessage,
  ): void {
    const { sessionEventHandler } = this.host;
    for (const skill of bundledSkillsFromOrigin(message.origin)) {
      context.skillActivationIds.add(skill.activationId);
      sessionEventHandler.seenSkillActivationIds.add(skill.activationId);
    }
  }

  private renderToolCalls(
    context: ReplayRenderContext,
    toolCalls: readonly ToolCall[],
    displays?: Record<string, ToolInputDisplay>,
  ): void {
    if (toolCalls.length === 0) return;
    const { streamingUI } = this.host;
    context.stepIndex += 1;
    this.applyStepContext(context);
    for (const rawToolCall of toolCalls) {
      const toolCall = toolCallFromReplayMessage(rawToolCall, context, displays?.[rawToolCall.id]);
      if (toolCall === undefined) continue;
      context.toolCalls.set(toolCall.id, toolCall);
      streamingUI.setActiveToolCall(toolCall.id, toolCall);
      streamingUI.onToolCallStart(toolCall);
    }
  }

  private renderToolResult(context: ReplayRenderContext, message: ContextMessage): void {
    const toolCallId = message.toolCallId;
    if (toolCallId === undefined) return;
    const call = context.toolCalls.get(toolCallId);
    if (call === undefined) return;

    const result: ToolResultBlockData = {
      tool_call_id: toolCallId,
      output: toolResultOutput(message.content),
      is_error: message.isError,
    };
    if (call.name === 'AgentSwarm' && result.is_error === true && isAgentSwarmRejection(result.output)) {
      this.host.streamingUI.discardToolCall(toolCallId);
      return;
    }
    call.result = result;
    this.applyStepContext(context);
    this.host.streamingUI.onToolCallEnd(toolCallId, result);
    this.host.streamingUI.removeActiveToolCall(toolCallId);
    context.completedToolCallIds.add(toolCallId);
  }

  private advanceTurn(context: ReplayRenderContext): void {
    context.turnIndex += 1;
    context.stepIndex = 0;
    context.currentTurnId = `replay:${String(context.turnIndex)}`;
    this.applyStepContext(context);
  }

  private applyStepContext(context: ReplayRenderContext): void {
    this.host.streamingUI.setTurnId(context.currentTurnId);
    this.host.streamingUI.setStep(context.stepIndex);
  }

  private flushAssistant(context: ReplayRenderContext): void {
    const { streamingUI } = this.host;
    const thinking = context.assistant.thinking.join('');
    const text = context.assistant.text.join('');
    context.assistant = { thinking: [], text: [] };
    this.applyStepContext(context);

    if (thinking.length > 0) {
      streamingUI.onThinkingUpdate(thinking);
      streamingUI.onThinkingEnd();
    }
    if (text.length > 0) {
      streamingUI.onStreamingTextStart();
      streamingUI.onStreamingTextUpdate(text);
      streamingUI.onStreamingTextEnd();
      streamingUI.clearAssistantDraft();
    }
  }

  private cleanupRuntime(context: ReplayRenderContext): void {
    this.flushAssistant(context);
    this.host.streamingUI.cleanupAfterReplay(context.completedToolCallIds);
  }

  private renderUserSlashSkillPrompt(
    context: ReplayRenderContext,
    message: ContextMessage,
    skill: SkillActivationProjection,
  ): void {
    const { sessionEventHandler } = this.host;
    if (context.skillActivationIds.has(skill.activationId)) return;
    if (sessionEventHandler.seenSkillActivationIds.has(skill.activationId)) return;
    context.skillActivationIds.add(skill.activationId);
    sessionEventHandler.seenSkillActivationIds.add(skill.activationId);
    this.advanceTurn(context);
    this.renderHookParts(context, message);
    this.host.appendTranscriptEntry({
      ...replayEntry(context, 'user', userSlashSkillPromptText(message, skill), 'plain'),
      skillNames: [skill.skillName],
      inlineSkillActivations: [{ skillName: skill.skillName, path: skill.skillPath }],
      skillActivationId: skill.activationId,
      skillName: skill.skillName,
      skillArgs: skill.skillArgs,
      skillTrigger: skill.trigger,
    });
  }

  private renderSkillActivation(
    context: ReplayRenderContext,
    skill: SkillActivationProjection,
  ): void {
    const { sessionEventHandler } = this.host;
    if (context.skillActivationIds.has(skill.activationId)) return;
    if (sessionEventHandler.seenSkillActivationIds.has(skill.activationId)) return;
    context.skillActivationIds.add(skill.activationId);
    sessionEventHandler.seenSkillActivationIds.add(skill.activationId);
    this.host.appendTranscriptEntry({
      ...replayEntry(
        context,
        'skill_activation',
        t({ en: `Activated skill: ${skill.skillName}`, zh: `已激活 Skill：${skill.skillName}` }),
        'plain',
      ),
      skillActivationId: skill.activationId,
      skillName: skill.skillName,
      skillArgs: skill.skillArgs,
      skillTrigger: skill.trigger,
      bundledWithPrompt: skill.bundled === true ? true : undefined,
    });
  }

  private renderPluginCommand(
    context: ReplayRenderContext,
    command: PluginCommandProjection,
  ): void {
    const { sessionEventHandler } = this.host;
    if (context.pluginCommandActivationIds.has(command.activationId)) return;
    if (sessionEventHandler.renderedPluginCommandActivationIds.has(command.activationId)) return;
    context.pluginCommandActivationIds.add(command.activationId);
    sessionEventHandler.renderedPluginCommandActivationIds.add(command.activationId);
    this.host.appendTranscriptEntry({
      ...replayEntry(
        context,
        'plugin_command',
        `/${command.pluginId}:${command.commandName}`,
        'plain',
      ),
      pluginCommandData: {
        activationId: command.activationId,
        pluginId: command.pluginId,
        commandName: command.commandName,
        args: command.commandArgs,
        trigger: command.trigger,
      },
    });
  }

  private renderCompaction(context: ReplayRenderContext, record: CompactionReplayRecord): void {
    this.flushAssistant(context);
    if (record.result === undefined) return;
    if (record.result === 'cancelled') {
      this.host.appendTranscriptEntry({
        ...replayEntry(
          context,
          'status',
          t({ en: 'Compaction cancelled', zh: '上下文压缩已取消' }),
          'plain',
        ),
        compactionData: {
          result: 'cancelled',
          instruction: record.instruction,
        },
      });
      return;
    }

    this.host.appendTranscriptEntry({
      ...replayEntry(
        context,
        'status',
        t({ en: 'Compaction complete', zh: '上下文压缩完成' }),
        'plain',
      ),
      compactionData: {
        summary: record.result.summary,
        tokensBefore: record.result.tokensBefore,
        tokensAfter: record.result.tokensAfter,
        instruction: record.instruction,
      },
    });
  }

  private renderGoalReplayRecord(context: ReplayRenderContext, record: GoalReplayRecord): void {
    this.flushAssistant(context);
    const { change } = record;
    switch (change.kind) {
      case 'created':
        this.host.appendTranscriptEntry({
          ...replayEntry(context, 'goal', t({ en: 'Goal set', zh: '目标已设定' }), 'plain'),
          goalData: { kind: 'created' },
        });
        return;
      case 'completion':
        this.host.appendTranscriptEntry({
          ...replayEntry(
            context,
            'assistant',
            buildGoalCompletionMessage(record.snapshot),
            'markdown',
          ),
          goalData: { kind: 'completion' },
        });
        return;
      case 'lifecycle': {
        const lifecycleChange: GoalReplayLifecycleChange = { ...change, kind: 'lifecycle' };
        if (isResumeNormalizationGoalPause(lifecycleChange)) return;
        if (isModelBlockedGoalLifecycle(lifecycleChange)) {
          return;
        }
        this.appendGoalLifecycleReplayEntry(context, lifecycleChange);
        return;
      }
    }
  }

  private appendGoalLifecycleReplayEntry(
    context: ReplayRenderContext,
    change: GoalReplayLifecycleChange,
  ): void {
    this.host.appendTranscriptEntry({
      ...replayEntry(context, 'goal', goalLifecycleReplayContent(change), 'plain'),
      goalData: { kind: 'lifecycle', change },
    });
  }

  private renderHookResult(context: ReplayRenderContext, message: ContextMessage): void {
    if (message.origin?.kind !== 'hook_result') return;
    this.renderHookResultEntry(
      context,
      formatHookResultMessageForTranscript(
        contentPartsToText(message.content),
        message.origin.event,
        message.origin.blocked === true,
      ),
    );
  }

  private renderHookResultEntry(context: ReplayRenderContext, formatted: string): void {
    this.flushAssistant(context);
    this.host.appendTranscriptEntry({
      ...replayEntry(context, 'assistant', formatted, 'markdown'),
      hookResult: true,
    });
  }

  private renderCronJob(context: ReplayRenderContext, message: ContextMessage): void {
    if (message.origin?.kind !== 'cron_job') return;
    this.flushAssistant(context);
    this.host.appendTranscriptEntry({
      ...replayEntry(
        context,
        'cron',
        extractCronPrompt(contentPartsToText(message.content)),
        'plain',
      ),
      cronData: {
        jobId: message.origin.jobId,
        cron: message.origin.cron,
        recurring: message.origin.recurring,
        coalescedCount: message.origin.coalescedCount,
        stale: message.origin.stale,
      },
    });
  }

  private renderCronMissed(context: ReplayRenderContext, message: ContextMessage): void {
    if (message.origin?.kind !== 'cron_missed') return;
    this.flushAssistant(context);
    this.host.appendTranscriptEntry({
      ...replayEntry(context, 'cron', stripCronEnvelope(contentPartsToText(message.content)), 'plain'),
      cronData: {
        missedCount: message.origin.count,
      },
    });
  }

  private renderPermissionUpdate(context: ReplayRenderContext, mode: PermissionMode): void {
    if (mode === 'yolo') {
      this.host.appendTranscriptEntry(
        replayEntry(
          context,
          'status',
          t({ en: 'Ask When Needed mode: ON', zh: '必要时询问模式：开启' }),
          'notice',
          {
            detail: t({
              en: 'Routine edits and commands run automatically; risky actions, questions, and plans still ask.',
              zh: '常规修改和命令自动完成；高危操作、提问和计划仍会问你。',
            }),
          },
        ),
      );
      return;
    }
    this.host.appendTranscriptEntry(
      replayEntry(
        context,
        'status',
        mode === 'manual'
          ? t({ en: 'Ask When Needed mode: OFF', zh: '必要时询问模式：关闭' })
          : t({
              en: `Permission mode: ${t(PERMISSION_MODE_DISPLAY_NAMES[mode])}`,
              zh: `权限模式：${t(PERMISSION_MODE_DISPLAY_NAMES[mode])}`,
            }),
        'notice',
      ),
    );
  }

  private renderApprovalResult(
    context: ReplayRenderContext,
    record: Extract<AgentReplayRecord, { type: 'approval_result' }>['record'],
  ): void {
    if (record.toolName === 'ExitPlanMode') {
      this.renderPlanReviewResult(context, record);
      return;
    }

    const { result } = record;
    const parts: string[] = [];
    switch (result.decision) {
      case 'approved':
        parts.push(
          result.scope === 'session'
            ? t({ en: 'Approved for session: ', zh: '已在本会话内批准：' })
            : t({ en: 'Approved: ', zh: '已批准：' }),
        );
        break;
      case 'rejected':
        parts.push(t({ en: 'Rejected: ', zh: '已拒绝：' }));
        break;
      case 'cancelled':
        parts.push(t({ en: 'Cancelled: ', zh: '已取消：' }));
        break;
    }
    parts.push(record.action);
    if (result.feedback !== undefined && result.feedback.length > 0) {
      parts.push(t({ en: ` — "${result.feedback}"`, zh: `（反馈：${result.feedback}）` }));
    }
    this.host.appendTranscriptEntry(replayEntry(context, 'status', parts.join(''), 'notice'));
  }

  private renderPlanReviewResult(
    context: ReplayRenderContext,
    record: Extract<AgentReplayRecord, { type: 'approval_result' }>['record'],
  ): void {
    const { result } = record;
    if (result.decision === 'approved') {
      context.suppressNextPlanModeOffNotice = true;
      return;
    }
    this.removeToolCall(record.toolCallId);

    let content: string;
    switch (result.decision) {
      case 'rejected':
        content =
          result.selectedLabel === 'Revise'
            ? t({ en: 'Plan sent back for revision', zh: '计划已退回修改' })
            : t({ en: 'Plan review rejected', zh: '已拒绝计划' });
        break;
      case 'cancelled':
        content = t({ en: 'Plan review cancelled', zh: '已取消计划审阅' });
        break;
    }
    const detail =
      result.feedback !== undefined && result.feedback.length > 0
        ? t({ en: `Feedback: ${result.feedback}`, zh: `反馈：${result.feedback}` })
        : undefined;
    this.host.appendTranscriptEntry(replayEntry(context, 'status', content, 'notice', { detail }));
  }

  private removeToolCall(toolCallId: string): void {
    const { state, streamingUI } = this.host;
    streamingUI.removeActiveToolCall(toolCallId);
    streamingUI.removeToolComponent(toolCallId);
    const index = state.transcriptEntries.findIndex(
      (entry) => entry.toolCallData?.id === toolCallId,
    );
    if (index >= 0) state.transcriptEntries.splice(index, 1);
    const children = state.transcriptContainer.children;
    const childIndex = children.findIndex(
      (child) => child instanceof ToolCallComponent && child.toolCallView.id === toolCallId,
    );
    if (childIndex >= 0) {
      const component = children[childIndex];
      if (component !== undefined) this.host.state.transcriptContainer.removeChild(component);
    }
  }

  private renderBackgroundTaskNotification(
    context: ReplayRenderContext,
    origin: BackgroundTaskNotificationOrigin,
  ): void {
    const { sessionEventHandler } = this.host;
    const task = sessionEventHandler.backgroundTasks.get(origin.taskId);
    if (task !== undefined && task.kind !== 'agent') {
      const status = formatBackgroundTaskTranscript({ ...task, status: origin.status });
      this.host.appendTranscriptEntry({
        ...replayEntry(context, 'status', status.headline, 'plain'),
        detail: status.detail,
        backgroundAgentStatus: status,
      });
      sessionEventHandler.backgroundTaskTranscriptedTerminal.add(origin.taskId);
      return;
    }

    const meta: BackgroundAgentMetadata = {
      agentId: origin.taskId,
      parentToolCallId: origin.taskId,
      description: task?.description,
      model:
        task?.model === undefined
          ? undefined
          : modelDisplayName(
              task.model,
              this.host.state.appState.availableModels[task.model],
            ),
      effort:
        task?.thinkingEffort === undefined ||
        task.thinkingEffort === 'off' ||
        task.thinkingEffort === 'on'
          ? undefined
          : task.thinkingEffort,
    };
    const status = formatBackgroundAgentTranscript(
      origin.status === 'completed' ? 'completed' : 'failed',
      meta,
    );
    const headline = unfinishedAgentHeadline(origin.status) ?? status.headline;
    this.host.appendTranscriptEntry({
      ...replayEntry(context, 'status', headline, 'plain'),
      detail: status.detail,
      backgroundAgentStatus: { ...status, headline },
    });
    sessionEventHandler.subAgentEventHandler.backgroundAgentMetadata.delete(meta.agentId);
  }
}

function unfinishedAgentHeadline(
  status: BackgroundTaskNotificationOrigin['status'],
): string | undefined {
  switch (status) {
    case 'lost':
      return t({ en: 'agent lost in background', zh: '后台 Agent 已丢失' });
    case 'killed':
      return t({ en: 'agent stopped', zh: '后台 Agent 已停止' });
    case 'timed_out':
      return t({ en: 'agent timed out', zh: '后台 Agent 超时' });
    default:
      return undefined;
  }
}

const RESUME_NORMALIZATION_GOAL_PAUSE_REASONS = new Set([
  'Paused after agent resume',
  'Paused after session resume',
]);

function isResumeNormalizationGoalPause(change: GoalReplayLifecycleChange): boolean {
  return (
    change.status === 'paused' &&
    change.reason !== undefined &&
    RESUME_NORMALIZATION_GOAL_PAUSE_REASONS.has(change.reason)
  );
}

function goalLifecycleReplayContent(change: GoalReplayLifecycleChange): string {
  switch (change.status) {
    case 'paused':
      return t({ en: 'Goal paused', zh: '目标已暂停' });
    case 'active':
      return t({ en: 'Goal resumed', zh: '目标已继续' });
    case 'blocked':
      return t({ en: 'Goal blocked', zh: '目标已阻塞' });
    case 'complete':
    case undefined:
      return t({ en: 'Goal updated', zh: '目标已更新' });
  }
}

function isModelBlockedGoalLifecycle(change: GoalReplayLifecycleChange): boolean {
  return change.status === 'blocked' && change.actor === 'model';
}

function extractCronPrompt(text: string): string {
  const open = '<prompt>\n';
  const close = '\n</prompt>';
  const start = text.indexOf(open);
  const end = text.lastIndexOf(close);
  if (start >= 0 && end >= start + open.length) {
    return text.slice(start + open.length, end);
  }
  return stripCronEnvelope(text);
}

function stripCronEnvelope(text: string): string {
  const lines = text.split('\n');
  if (
    lines.length >= 2 &&
    lines[0]?.startsWith('<cron-fire ') &&
    lines.at(-1) === '</cron-fire>'
  ) {
    return lines.slice(1, -1).join('\n');
  }
  return text;
}
