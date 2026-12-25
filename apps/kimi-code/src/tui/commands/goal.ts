import { ErrorCodes, isKimiError, type PermissionMode } from '@moonshot-ai/kimi-code-sdk/lite';

import { t, type LocalizedText } from '#/tui/i18n';

import {
  GoalStartPermissionPromptComponent,
  type GoalStartPermissionChoice,
} from '../components/dialogs/goal-start-permission-prompt';
import {
  GoalQueueEditDialogComponent,
  GoalQueueManagerComponent,
  type GoalQueueEditResult,
  type GoalQueueManagerAction,
} from '../components/dialogs/goal-queue-manager';
import {
  GoalSetMessageComponent,
  GoalStatusMessageComponent,
  UpcomingGoalAddedMessageComponent,
} from '../components/messages/goal-panel';
import { LLM_NOT_SET_MESSAGE } from '../constant/kimi-tui';
import { DOCK_APPROVAL_ROWS } from '../constant/rendering';
import {
  appendGoalQueueItem,
  moveGoalQueueItem,
  readGoalQueue,
  removeGoalQueueItem,
  updateGoalQueueItem,
  type GoalQueueSnapshot,
} from '../goal-queue-store';
import { formatErrorMessage } from '../utils/event-payload';
import { PERMISSION_MODE_DESCRIPTIONS, PERMISSION_MODE_DISPLAY_NAMES } from '../utils/permission-mode';
import { isBlockingPromptPending } from '../tui-state';
import { canRestoreSubmittedInput } from './resolve';
import type { SlashCommandHost } from './dispatch';

const MAX_GOAL_OBJECTIVE_LENGTH = 4000;
const START_NEXT_GOAL_NOW_MESSAGE: LocalizedText = {
  en: 'No active goal. Starting this goal now.',
  zh: '没有进行中的目标，直接开始这个目标。',
};

type GoalCommandHost = Pick<
  SlashCommandHost,
  | 'state'
  | 'session'
  | 'requireSession'
  | 'setAppState'
  | 'showError'
  | 'showNotice'
  | 'showStatus'
  | 'track'
  | 'mountEditorReplacement'
  | 'restoreEditor'
  | 'restoreInputText'
  | 'sendNormalUserInput'
>;

export interface GoalStartOptions {
  readonly beforeSend?: () => boolean | Promise<boolean>;
  readonly sendInput?: (objective: string) => void;
}

export type ParsedGoalCommand =
  | { readonly kind: 'status' }
  | { readonly kind: 'pause' }
  | { readonly kind: 'resume' }
  | { readonly kind: 'cancel' }
  | {
      readonly kind: 'create';
      readonly objective: string;
      readonly replace: boolean;
    }
  | { readonly kind: 'next-add'; readonly objective: string }
  | { readonly kind: 'next-manage' }
  | {
      readonly kind: 'error';
      readonly message: string;
      readonly severity?: 'error' | 'hint';
      readonly restoreInput?: boolean;
    };

const CONTROL_SUBCOMMANDS = new Set(['pause', 'resume', 'cancel']);

export function parseGoalCommand(rawArgs: string): ParsedGoalCommand {
  const args = rawArgs.trim();
  if (args.length === 0 || args === 'status') return { kind: 'status' };

  const tokens = args.split(/\s+/);
  const first = tokens[0];
  if (first === 'next') {
    return parseNextGoalCommand(tokens);
  }
  if (first !== undefined && CONTROL_SUBCOMMANDS.has(first) && tokens.length === 1) {
    return { kind: first as 'pause' | 'resume' | 'cancel' };
  }

  let index = 0;
  let replace = false;
  if (tokens[index] === 'replace') {
    replace = true;
    index += 1;
  }
  if (tokens[index] === '--') {
    index += 1;
  }

  const objective = tokens.slice(index).join(' ').trim();
  if (objective.length === 0) {
    return {
      kind: 'error',
      severity: 'hint',
      message: t({
        en: 'Provide a goal objective, e.g. `/goal Ship feature X`.',
        zh: '请写明目标，例如 `/goal 完成功能 X`。',
      }),
    };
  }
  if (objective.length > MAX_GOAL_OBJECTIVE_LENGTH) {
    return {
      kind: 'error',
      restoreInput: true,
      message: t({
        en: `Goal objective is too long (max ${MAX_GOAL_OBJECTIVE_LENGTH} characters). Put long content in a file and reference the file path.`,
        zh: `目标内容太长（最多 ${MAX_GOAL_OBJECTIVE_LENGTH} 个字符）。把长内容放进文件，再引用文件路径。`,
      }),
    };
  }
  return { kind: 'create', objective, replace };
}

export async function handleGoalCommand(host: SlashCommandHost, args: string): Promise<void> {
  const parsed = parseGoalCommand(args);
  switch (parsed.kind) {
    case 'error':
      if (parsed.severity === 'hint') host.showStatus(parsed.message);
      else host.showError(parsed.message);
      if (parsed.restoreInput === true && canRestoreSubmittedInput(host))
        host.restoreInputText(`/goal ${args}`);
      return;
    case 'status':
      await showGoalStatus(host);
      return;
    case 'pause':
      await pauseGoal(host);
      return;
    case 'resume':
      await resumeGoal(host);
      return;
    case 'cancel':
      await cancelGoal(host);
      return;
    case 'next-add':
      await queueNextGoal(host, parsed);
      return;
    case 'next-manage':
      await showGoalQueueManager(host);
      return;
    case 'create':
      await createGoal(host, parsed, args);
      return;
  }
}

function parseNextGoalCommand(tokens: readonly string[]): ParsedGoalCommand {
  if (tokens.length === 2 && tokens[1] === 'manage') return { kind: 'next-manage' };
  let index = 1;
  if (tokens[index] === '--') index += 1;
  const objective = tokens.slice(index).join(' ').trim();
  if (objective.length === 0) {
    return {
      kind: 'error',
      severity: 'hint',
      message: t({
        en: 'Provide an upcoming goal objective, e.g. `/goal next Ship feature X`, or use `/goal next manage`.',
        zh: '请写明后续目标，例如 `/goal next 完成功能 X`，或用 `/goal next manage` 管理。',
      }),
    };
  }
  if (objective.length > MAX_GOAL_OBJECTIVE_LENGTH) {
    return {
      kind: 'error',
      restoreInput: true,
      message: t({
        en: `Goal objective is too long (max ${MAX_GOAL_OBJECTIVE_LENGTH} characters). Put long content in a file and reference the file path.`,
        zh: `目标内容太长（最多 ${MAX_GOAL_OBJECTIVE_LENGTH} 个字符）。把长内容放进文件，再引用文件路径。`,
      }),
    };
  }
  return { kind: 'next-add', objective };
}

export function goalObjectiveLengthWarning(text: string): string | undefined {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('/goal')) return undefined;
  const args = trimmed.slice('/goal'.length);
  if (args.length > 0 && args.charAt(0) !== ' ') return undefined;
  const objective = extractGoalObjective(args);
  if (objective === undefined || objective.length <= MAX_GOAL_OBJECTIVE_LENGTH) return undefined;
  return t({
    en: `Goal objective is too long (${objective.length}/${MAX_GOAL_OBJECTIVE_LENGTH} characters); put long content in a file and reference the file path.`,
    zh: `目标内容太长（${objective.length}/${MAX_GOAL_OBJECTIVE_LENGTH} 个字符）。把长内容放进文件，再引用文件路径。`,
  });
}

function extractGoalObjective(rawArgs: string): string | undefined {
  const args = rawArgs.trim();
  if (args.length === 0 || args === 'status') return undefined;
  const tokens = args.split(/\s+/);
  const first = tokens[0];
  let index = 0;
  if (first === 'next') {
    if (tokens.length === 2 && tokens[1] === 'manage') return undefined;
    index = 1;
  } else {
    if (first !== undefined && CONTROL_SUBCOMMANDS.has(first) && tokens.length === 1) {
      return undefined;
    }
    if (tokens[index] === 'replace') index += 1;
  }
  if (tokens[index] === '--') index += 1;
  return tokens.slice(index).join(' ').trim();
}

async function queueNextGoal(
  host: SlashCommandHost,
  parsed: Extract<ParsedGoalCommand, { kind: 'next-add' }>,
): Promise<void> {
  const session = host.requireSession();
  let hasCurrentGoal: boolean;
  try {
    const { goal } = await session.getGoal();
    hasCurrentGoal = goal !== null;
  } catch (error) {
    host.showError(
      t({
        en: `Failed to inspect current goal: ${formatErrorMessage(error)}`,
        zh: `读取当前目标失败：${formatErrorMessage(error)}`,
      }),
    );
    return;
  }

  if (!hasCurrentGoal && !isBusy(host)) {
    host.showStatus(t(START_NEXT_GOAL_NOW_MESSAGE));
    await createGoal(
      host,
      { kind: 'create', objective: parsed.objective, replace: false },
      `next ${parsed.objective}`,
    );
    return;
  }

  try {
    await appendGoalQueueItem(session, { objective: parsed.objective });
  } catch (error) {
    host.showError(formatErrorMessage(error));
    return;
  }
  host.track('goal_queue_append');
  if (!hasCurrentGoal) host.requestQueuedGoalPromotion?.();
  host.state.transcriptContainer.addChild(
    new UpcomingGoalAddedMessageComponent(),
  );
  host.state.ui.requestRender();
}

async function showGoalQueueManager(
  host: SlashCommandHost,
  selectedGoalId?: string,
): Promise<void> {
  let snapshot: GoalQueueSnapshot;
  try {
    snapshot = await readGoalQueue(host.requireSession());
  } catch (error) {
    host.showError(
      t({
        en: `Failed to load upcoming goals: ${formatErrorMessage(error)}`,
        zh: `加载后续目标失败：${formatErrorMessage(error)}`,
      }),
    );
    return;
  }

  host.track('goal_queue_manage');
  host.mountEditorReplacement(
    new GoalQueueManagerComponent({
      goals: snapshot.goals,
      selectedGoalId,
      onAction: async (action) => {
        try {
          return await handleGoalQueueManagerAction(host, action);
        } catch (error) {
          host.showError(
            t({
              en: `Failed to update upcoming goals: ${formatErrorMessage(error)}`,
              zh: `更新后续目标失败：${formatErrorMessage(error)}`,
            }),
          );
          return undefined;
        }
      },
      onCancel: () => {
        host.restoreEditor();
      },
    }),
  );
}

async function handleGoalQueueManagerAction(
  host: SlashCommandHost,
  action: GoalQueueManagerAction,
): Promise<GoalQueueSnapshot | void> {
  const session = host.requireSession();
  switch (action.kind) {
    case 'move': {
      const snapshot = await moveGoalQueueItem(session, {
        goalId: action.goalId,
        direction: action.direction,
      });
      host.track('goal_queue_move', { direction: action.direction });
      return snapshot;
    }
    case 'delete': {
      const snapshot = await removeGoalQueueItem(session, { goalId: action.goalId });
      host.track('goal_queue_remove');
      return snapshot;
    }
    case 'edit':
      await showGoalQueueEditDialog(host, action.goalId);
      return;
  }
}

async function showGoalQueueEditDialog(
  host: SlashCommandHost,
  goalId: string,
): Promise<void> {
  let snapshot: GoalQueueSnapshot;
  try {
    snapshot = await readGoalQueue(host.requireSession());
  } catch (error) {
    host.showError(
      t({
        en: `Failed to load upcoming goals: ${formatErrorMessage(error)}`,
        zh: `加载后续目标失败：${formatErrorMessage(error)}`,
      }),
    );
    return;
  }

  const goal = snapshot.goals.find((item) => item.id === goalId);
  if (goal === undefined) {
    host.showStatus(t({ en: 'Queued goal no longer exists.', zh: '这个后续目标已不存在。' }));
    await showGoalQueueManager(host);
    return;
  }

  host.mountEditorReplacement(
    new GoalQueueEditDialogComponent({
      goal,
      onDone: (result) => {
        void handleGoalQueueEditResult(host, result).catch((error: unknown) => {
          host.showError(
            t({
              en: `Failed to update upcoming goal: ${formatErrorMessage(error)}`,
              zh: `更新后续目标失败：${formatErrorMessage(error)}`,
            }),
          );
        });
      },
    }),
  );
}

async function handleGoalQueueEditResult(
  host: SlashCommandHost,
  result: GoalQueueEditResult,
): Promise<void> {
  if (result.kind === 'cancel') {
    await showGoalQueueManager(host, result.goalId);
    return;
  }

  await updateGoalQueueItem(host.requireSession(), {
    goalId: result.goalId,
    objective: result.objective,
  });
  host.track('goal_queue_update');
  await showGoalQueueManager(host, result.goalId);
}

export async function createGoal(
  host: GoalCommandHost,
  parsed: Extract<ParsedGoalCommand, { kind: 'create' }>,
  rawArgs?: string,
  options: GoalStartOptions = {},
): Promise<boolean> {
  if (host.state.appState.model.trim().length === 0 || host.session === undefined) {
    host.showError(t(LLM_NOT_SET_MESSAGE));
    return false;
  }

  if (
    host.state.appState.permissionMode === 'manual' ||
    host.state.appState.permissionMode === 'yolo'
  ) {
    showGoalStartPermissionPrompt(host, parsed, rawArgs ?? parsed.objective, options);
    return false;
  }

  return startGoal(host, parsed, options);
}

function showGoalStartPermissionPrompt(
  host: GoalCommandHost,
  parsed: Extract<ParsedGoalCommand, { kind: 'create' }>,
  rawArgs: string,
  options: GoalStartOptions,
): void {
  const commandText = `/goal ${rawArgs.trim()}`;
  const cancelStart = (): void => {
    host.restoreInputText(commandText);
    host.showStatus(t({ en: 'Goal not started.', zh: '目标未开始。' }));
  };
  syncGoalStartPrompt(host, true);
  host.mountEditorReplacement(
    new GoalStartPermissionPromptComponent({
      mode: host.state.appState.permissionMode === 'yolo' ? 'yolo' : 'manual',
      onSelect: (choice) => {
        if (choice === 'cancel') {
          cancelStart();
          return;
        }
        host.restoreEditor();
        void startGoalWithPermission(host, parsed, choice, options);
      },
      onCancel: cancelStart,
      layout: host.state.dockContainer === undefined ? undefined : { maxBodyRows: DOCK_APPROVAL_ROWS },
    }),
    () => syncGoalStartPrompt(host, false),
  );
}

function syncGoalStartPrompt(host: GoalCommandHost, pending: boolean): void {
  if (host.state.dockContainer === undefined) return;
  if (pending) host.state.activeDialog = 'goal-start';
  else if (host.state.activeDialog === 'goal-start') host.state.activeDialog = null;
  host.state.notifyPanel.setPrompt(isBlockingPromptPending(host.state));
  host.state.ui.requestRender();
}

async function startGoalWithPermission(
  host: GoalCommandHost,
  parsed: Extract<ParsedGoalCommand, { kind: 'create' }>,
  choice: GoalStartPermissionChoice,
  options: GoalStartOptions,
): Promise<void> {
  const previousMode = host.state.appState.permissionMode;
  const switched =
    choice !== previousMode && (choice === 'auto' || choice === 'yolo');
  if (switched) {
    if (!(await setPermissionForGoal(host, choice))) return;
  }
  const started = await startGoal(host, parsed, options);
  if (!started && switched) {
    await setPermissionForGoal(host, previousMode);
    return;
  }
  if (switched) {
    host.showNotice(
      t({
        en: `Permission mode: ${t(PERMISSION_MODE_DISPLAY_NAMES[choice])}`,
        zh: `权限模式：${t(PERMISSION_MODE_DISPLAY_NAMES[choice])}`,
      }),
    );
    host.showStatus(t(PERMISSION_MODE_DESCRIPTIONS[choice]), 'warning');
  }
}

async function setPermissionForGoal(host: GoalCommandHost, mode: PermissionMode): Promise<boolean> {
  try {
    await host.requireSession().setPermission(mode);
  } catch (error) {
    host.showError(
      t({
        en: `Failed to set permission mode: ${formatErrorMessage(error)}`,
        zh: `设置权限模式失败：${formatErrorMessage(error)}`,
      }),
    );
    return false;
  }
  host.setAppState({ permissionMode: mode });
  return true;
}

async function startGoal(
  host: GoalCommandHost,
  parsed: Extract<ParsedGoalCommand, { kind: 'create' }>,
  options: GoalStartOptions,
): Promise<boolean> {
  try {
    await host.requireSession().createGoal({
      objective: parsed.objective,
      replace: parsed.replace,
    });
  } catch (error) {
    if (isKimiError(error) && error.code === ErrorCodes.GOAL_ALREADY_EXISTS) {
      host.showError(
        t({
          en: 'A goal is already active. Use `/goal replace <objective>` to replace it, or `/goal status` to inspect it.',
          zh: '已有进行中的目标。用 `/goal replace <目标>` 替换它，或用 `/goal status` 查看。',
        }),
      );
      return false;
    }
    host.showError(formatErrorMessage(error));
    return false;
  }
  if (options.beforeSend !== undefined && !(await options.beforeSend())) {
    return false;
  }
  host.state.transcriptContainer.addChild(new GoalSetMessageComponent());
  host.state.ui.requestRender();
  if (options.sendInput !== undefined) {
    options.sendInput(parsed.objective);
  } else {
    host.sendNormalUserInput(parsed.objective);
  }
  return true;
}

async function pauseGoal(host: SlashCommandHost): Promise<void> {
  const session = host.requireSession();
  try {
    await session.pauseGoal();
    if (isStreaming(host)) await session.cancel();
  } catch (error) {
    if (isKimiError(error) && error.code === ErrorCodes.GOAL_NOT_FOUND) {
      host.showStatus(t({ en: 'No goal to pause.', zh: '没有可暂停的目标。' }));
      return;
    }
    host.showError(formatErrorMessage(error));
    return;
  }
  host.track('goal_pause');
  host.showStatus(
    t({
      en: 'Goal paused. Use `/goal resume` to continue.',
      zh: '目标已暂停。运行 `/goal resume` 继续。',
    }),
  );
}

async function resumeGoal(host: SlashCommandHost): Promise<void> {
  if (host.state.appState.model.trim().length === 0 || host.session === undefined) {
    host.showError(t(LLM_NOT_SET_MESSAGE));
    return;
  }

  try {
    await host.requireSession().resumeGoal({ continueIfPaused: true, continueIfBlocked: true });
  } catch (error) {
    if (isKimiError(error) && error.code === ErrorCodes.GOAL_NOT_FOUND) {
      host.showStatus(t({ en: 'No goal to resume.', zh: '没有可继续的目标。' }));
      return;
    }
    host.showError(formatErrorMessage(error));
    return;
  }
  host.track('goal_resume');
}

async function cancelGoal(host: SlashCommandHost): Promise<void> {
  const session = host.requireSession();
  try {
    await session.cancelGoal();
    if (isStreaming(host)) await session.cancel();
  } catch (error) {
    if (isKimiError(error) && error.code === ErrorCodes.GOAL_NOT_FOUND) {
      host.showStatus(t({ en: 'No goal to cancel.', zh: '没有可取消的目标。' }));
      return;
    }
    host.showError(formatErrorMessage(error));
    return;
  }
  host.track('goal_cancel');
  host.showNotice(t({ en: 'Goal cancelled.', zh: '目标已取消。' }));
}

async function showGoalStatus(host: SlashCommandHost): Promise<void> {
  const { goal } = await host.requireSession().getGoal();
  host.track('goal_status', { status: goal?.status ?? 'none' });
  if (goal === null) {
    host.showStatus(
      t({
        en: 'No goal set. Start one with `/goal <objective>`.',
        zh: '还没有目标。运行 `/goal <目标>` 开始。',
      }),
    );
    return;
  }
  host.state.transcriptContainer.addChild(
    new GoalStatusMessageComponent(goal),
  );
  host.state.ui.requestRender();
}

function isStreaming(host: SlashCommandHost): boolean {
  return host.state.appState.streamingPhase !== 'idle';
}

function isBusy(host: SlashCommandHost): boolean {
  return isStreaming(host) || host.state.appState.isCompacting;
}
