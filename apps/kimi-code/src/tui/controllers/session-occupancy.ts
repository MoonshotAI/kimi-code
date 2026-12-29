import type { Session, SessionTakeoverResult } from '@moonshot-ai/kimi-code-sdk';

import type { SlashCommandHost } from '../commands/dispatch';
import { ChoicePickerComponent } from '../components/dialogs/choice-picker';
import { formatErrorMessage } from '../utils/event-payload';
import { occupiedHolderClientId } from '../utils/session-lock-errors';
import { CLI_MSH_PLATFORM } from '#/constant/app';
import { t, type LocalizedText } from '#/tui/i18n';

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
  en: "Taking over interrupts the other instance's active work and background tasks, saves what it can, then hands the session here.",
  zh: '接管会中断另一个实例正在进行的回合、压缩、待处理审批和后台任务；对方尽量保存数据后，把会话交给当前实例。',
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
        requestTakeover(host, session, 'graceful', retry, restore);
      },
      onCancel: cancel,
    }),
  );
}

function requestTakeover(
  host: SessionOccupancyHost,
  session: Session,
  mode: 'graceful' | 'kill_background',
  retry: () => void,
  restore: () => void,
): void {
  void session.takeOverLock({ mode }).then(
    (result) => handleTakeoverResult(host, result, retry, restore),
    (error: unknown) => {
      host.showError(
        t({
          en: `Failed to take over the session: ${formatErrorMessage(error)}`,
          zh: `接管会话失败：${formatErrorMessage(error)}`,
        }),
      );
      restore();
    },
  );
}

function handleTakeoverResult(
  host: SessionOccupancyHost,
  result: SessionTakeoverResult,
  retry: () => void,
  restore: () => void,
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
  host.showError(takeoverDeclineMessage(result));
  restore();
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
        zh: '另一个实例正在生成回复。等它完成后再试。',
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
