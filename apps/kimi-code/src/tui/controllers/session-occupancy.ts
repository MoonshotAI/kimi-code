import type { Session, SessionTakeoverResult } from '@moonshot-ai/kimi-code-sdk';

import type { SlashCommandHost } from '../commands/dispatch';
import { ChoicePickerComponent } from '../components/dialogs/choice-picker';
import { formatErrorMessage } from '../utils/event-payload';
import { occupiedHolderClientId } from '../utils/session-lock-errors';
import { CLI_MSH_PLATFORM } from '#/constant/app';
import { t, type LocalizedText } from '#/tui/i18n';

type TakeoverTask = NonNullable<
  Extract<SessionTakeoverResult, { status: 'declined' }>['backgroundTasks']
>[number];

type SessionOccupancyHost = Pick<
  SlashCommandHost,
  'track' | 'showError' | 'mountEditorReplacement' | 'restoreEditor'
>;

interface SessionOccupancyPrompt {
  readonly session: Session;
  readonly error: unknown;
  readonly retried: boolean;
  readonly retry: () => void;
  readonly restore: () => void;
}

const TAKEOVER_NOTICE: LocalizedText = {
  en: "The other instance will save and release the session if it can. If it's busy, it will say why — the lock is never forced.",
  zh: '接管时，另一个实例会先保存，再交出会话。如果它正忙，会告诉你原因，不会强制接管。',
};

export function showSessionOccupancyPrompt(
  host: SessionOccupancyHost,
  prompt: SessionOccupancyPrompt,
): void {
  if (prompt.retried) {
    showSessionTakeover(host, prompt);
  } else {
    showSessionOccupied(host, prompt);
  }
}

function showSessionOccupied(
  host: SessionOccupancyHost,
  { error, retry, restore }: SessionOccupancyPrompt,
): void {
  const holderClient = occupiedHolderClientId(error);
  host.track('occupied_prompt_shown', {
    holder_client: holderClient,
    opener_client: CLI_MSH_PLATFORM,
  });
  const cancel = (): void => {
    host.track('occupied_choice', { choice: 'cancel', holder_client: holderClient });
    restore();
  };
  host.mountEditorReplacement(
    new ChoicePickerComponent({
      title: t({ en: 'Session in use', zh: '会话被占用' }),
      notice: error instanceof Error ? error.message : String(error),
      noticeTone: 'warning',
      options: [
        {
          value: 'retry',
          label: t({ en: 'Retry', zh: '重试' }),
          description: t({ en: 'send again now', zh: '立即重新发送' }),
        },
        {
          value: 'cancel',
          label: t({ en: 'Cancel', zh: '取消' }),
          description: t({ en: 'get your message back', zh: '取回你的消息' }),
        },
      ],
      spaceSelect: false,
      onSelect: (action) => {
        if (action !== 'retry') {
          cancel();
          return;
        }
        host.track('occupied_choice', { choice: 'retry', holder_client: holderClient });
        host.restoreEditor();
        retry();
      },
      onCancel: cancel,
    }),
  );
}

function showSessionTakeover(
  host: SessionOccupancyHost,
  { session, error, retry, restore }: SessionOccupancyPrompt,
): void {
  const holderClient = occupiedHolderClientId(error);
  let pending = false;
  const cancel = (): void => {
    if (pending) return;
    host.track('occupied_choice', { choice: 'cancel', holder_client: holderClient });
    restore();
  };
  host.mountEditorReplacement(
    new ChoicePickerComponent({
      title: t({ en: 'Session still in use', zh: '会话仍被占用' }),
      notice: t(TAKEOVER_NOTICE),
      noticeTone: 'warning',
      options: [
        {
          value: 'cancel',
          label: t({ en: 'Cancel', zh: '取消' }),
          description: t({ en: 'get your message back', zh: '取回你的消息' }),
        },
        {
          value: 'takeover',
          label: t({ en: 'Take over', zh: '接管' }),
          tone: 'danger',
          description: t({ en: 'ask the other instance to hand over', zh: '让另一个实例交出会话' }),
        },
      ],
      spaceSelect: false,
      onSelect: (action) => {
        if (action !== 'takeover') {
          cancel();
          return;
        }
        if (pending) return;
        pending = true;
        host.track('occupied_choice', { choice: 'takeover', holder_client: holderClient });
        void session.takeOverLock({ mode: 'graceful' }).then(
          (result) => handleTakeoverResult(host, session, result, retry, restore, true),
          (takeoverError: unknown) => {
            host.showError(
              t({
                en: `Failed to take over the session: ${formatErrorMessage(takeoverError)}`,
                zh: `接管会话失败：${formatErrorMessage(takeoverError)}`,
              }),
            );
            restore();
          },
        );
      },
      onCancel: cancel,
    }),
  );
}

function handleTakeoverResult(
  host: SessionOccupancyHost,
  session: Session,
  result: SessionTakeoverResult,
  retry: () => void,
  restore: () => void,
  allowBackgroundTasksPicker: boolean,
): void {
  if (result.status === 'accepted' || result.status === 'already_writable') {
    host.restoreEditor();
    retry();
    return;
  }
  if (result.status === 'cancelled') {
    restore();
    return;
  }
  if (
    result.status === 'declined' &&
    result.reason === 'background_tasks' &&
    allowBackgroundTasksPicker
  ) {
    showKillBackgroundTasks(host, session, result.backgroundTasks ?? [], retry, restore);
    return;
  }
  host.showError(takeoverDeclineMessage(result));
  restore();
}

function showKillBackgroundTasks(
  host: SessionOccupancyHost,
  session: Session,
  tasks: readonly TakeoverTask[],
  retry: () => void,
  restore: () => void,
): void {
  let pending = false;
  const cancel = (): void => {
    if (pending) return;
    restore();
  };
  host.mountEditorReplacement(
    new ChoicePickerComponent({
      title: t({
        en: `Background tasks running (${tasks.length})`,
        zh: `还有 ${tasks.length} 个后台任务在运行`,
      }),
      notice: {
        lines: [
          ...tasks.slice(0, 5).map((task) => ({
            text: `• ${taskLine(task)}`,
            tone: 'warning' as const,
          })),
          ...(tasks.length > 5
            ? [
                {
                  text: t({
                    en: `…and ${tasks.length - 5} more`,
                    zh: `…还有 ${tasks.length - 5} 个`,
                  }),
                  tone: 'text' as const,
                },
              ]
            : []),
          {
            text: t({
              en: 'Stop these tasks first, or keep them running in the other instance.',
              zh: '先停止这些任务，或者让它们在另一个实例中继续运行。',
            }),
            tone: 'text' as const,
          },
        ],
      },
      options: [
        {
          value: 'cancel',
          label: t({ en: 'Cancel', zh: '取消' }),
          description: t({ en: 'keep the other instance running', zh: '让另一个实例继续运行' }),
        },
        {
          value: 'kill_background',
          label: t({ en: 'End background tasks & take over', zh: '结束后台任务并接管' }),
          tone: 'danger',
          description: t({
            en: 'stop these tasks first, then take over',
            zh: '先停止这些任务，再接管会话',
          }),
        },
      ],
      spaceSelect: false,
      onSelect: (action) => {
        if (action !== 'kill_background') {
          cancel();
          return;
        }
        if (pending) return;
        pending = true;
        void session.takeOverLock({ mode: 'kill_background' }).then(
          (result) => handleTakeoverResult(host, session, result, retry, restore, false),
          (takeoverError: unknown) => {
            host.showError(
              t({
                en: `Failed to take over the session: ${formatErrorMessage(takeoverError)}`,
                zh: `接管会话失败：${formatErrorMessage(takeoverError)}`,
              }),
            );
            restore();
          },
        );
      },
      onCancel: cancel,
    }),
  );
}

function taskLine(task: TakeoverTask): string {
  const name = task.toolName || t({ en: 'Task', zh: '任务' });
  const label = task.description || task.taskId;
  const duration = formatTaskDuration(task.startedAt);
  return t({
    en: `${name}: ${label} (running ${duration})`,
    zh: `${name}：${label}（已运行 ${duration}）`,
  });
}

function formatTaskDuration(startedAt: number | undefined): string {
  const totalSeconds = Math.max(0, Math.floor((Date.now() - (startedAt ?? Date.now())) / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  return `${Math.floor(totalSeconds / 60)}m ${totalSeconds % 60}s`;
}

function takeoverDeclineMessage(result: SessionTakeoverResult): string {
  if (result.status === 'timeout') {
    return t({
      en: "The other instance didn't respond to the takeover request (it may be busy or stuck). Not forced — try again later.",
      zh: '另一个实例没有响应接管请求（可能正忙或已卡住）。没有强制接管，稍后再试。',
    });
  }
  if (result.status !== 'declined') {
    return t({ en: 'Takeover was cancelled.', zh: '接管已取消。' });
  }
  switch (result.reason) {
    case 'busy':
      return t({
        en: 'The other instance is running a turn right now. Try again once it finishes.',
        zh: '另一个实例的当前轮次还在运行。等它结束后再试。',
      });
    case 'compacting':
      return t({
        en: 'The other instance is compacting context right now. Try again once it finishes.',
        zh: '另一个实例正在压缩上下文。等它完成后再试。',
      });
    case 'awaiting_interaction':
      return t({
        en: 'The other instance is waiting for approval or an answer. Resolve it there first, then try again.',
        zh: '另一个实例正在等待审批或回答。先到那边处理，再回来重试。',
      });
    case 'background_tasks':
      return t({
        en: 'The other instance still has running background tasks. Takeover was not completed.',
        zh: '另一个实例仍有后台任务在运行，接管没有完成。',
      });
    case 'flush_failed':
      return t({
        en: "The other instance couldn't save the session to disk. Takeover was cancelled to protect your data — try again shortly.",
        zh: '另一个实例无法把会话保存到磁盘。为保护你的数据，已取消接管，稍后再试。',
      });
    case 'quiescence_timeout':
      return t({
        en: "The other instance couldn't stop its current work in time. Takeover was not started — try again shortly.",
        zh: '另一个实例没能及时停止当前工作。接管没有开始，稍后再试。',
      });
  }
}
