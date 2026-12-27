import type { Session, SessionTakeoverResult } from '@moonshot-ai/kimi-code-sdk';

import type { SlashCommandHost } from '../commands/dispatch';
import { ChoicePickerComponent } from '../components/dialogs/choice-picker';
import { formatErrorMessage } from '../utils/event-payload';
import { occupiedHolderClientId } from '../utils/session-lock-errors';
import { CLI_MSH_PLATFORM } from '#/constant/app';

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

const TAKEOVER_NOTICE =
  "The other instance will save and release the session if it can. If it's busy, it will say why — the lock is never forced.";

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
      title: 'Session in use',
      notice: error instanceof Error ? error.message : String(error),
      noticeTone: 'warning',
      options: [
        { value: 'retry', label: 'Retry', description: 'send again now' },
        { value: 'cancel', label: 'Cancel', description: 'get your message back' },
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
      title: 'Session still in use',
      notice: TAKEOVER_NOTICE,
      noticeTone: 'warning',
      options: [
        { value: 'cancel', label: 'Cancel', description: 'get your message back' },
        {
          value: 'takeover',
          label: 'Take over',
          tone: 'danger',
          description: 'ask the other instance to hand over',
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
            host.showError(`Failed to take over the session: ${formatErrorMessage(takeoverError)}`);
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
      title: `Background tasks running (${tasks.length})`,
      notice: {
        lines: [
          ...tasks.slice(0, 5).map((task) => ({
            text: `• ${taskLine(task)}`,
            tone: 'warning' as const,
          })),
          ...(tasks.length > 5
            ? [{ text: `…and ${tasks.length - 5} more`, tone: 'text' as const }]
            : []),
          {
            text: 'Stop these tasks first, or keep them running in the other instance.',
            tone: 'text' as const,
          },
        ],
      },
      options: [
        { value: 'cancel', label: 'Cancel', description: 'keep the other instance running' },
        {
          value: 'kill_background',
          label: 'End background tasks & take over',
          tone: 'danger',
          description: 'stop these tasks first, then take over',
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
            host.showError(`Failed to take over the session: ${formatErrorMessage(takeoverError)}`);
            restore();
          },
        );
      },
      onCancel: cancel,
    }),
  );
}

function taskLine(task: TakeoverTask): string {
  const name = task.toolName || 'Task';
  const label = task.description || task.taskId;
  const duration = formatTaskDuration(task.startedAt);
  return `${name}: ${label} (running ${duration})`;
}

function formatTaskDuration(startedAt: number | undefined): string {
  const totalSeconds = Math.max(0, Math.floor((Date.now() - (startedAt ?? Date.now())) / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  return `${Math.floor(totalSeconds / 60)}m ${totalSeconds % 60}s`;
}

function takeoverDeclineMessage(result: SessionTakeoverResult): string {
  if (result.status === 'timeout') {
    return "The other instance didn't respond to the takeover request (it may be busy or stuck). Not forced — try again later.";
  }
  if (result.status !== 'declined') {
    return 'Takeover was cancelled.';
  }
  switch (result.reason) {
    case 'busy':
      return 'The other instance is running a turn right now. Try again once it finishes.';
    case 'compacting':
      return 'The other instance is compacting context right now. Try again once it finishes.';
    case 'awaiting_interaction':
      return 'The other instance is waiting for approval or an answer. Resolve it there first, then try again.';
    case 'background_tasks':
      return 'The other instance still has running background tasks. Takeover was not completed.';
    case 'flush_failed':
      return "The other instance couldn't save the session to disk. Takeover was cancelled to protect your data — try again shortly.";
    case 'quiescence_timeout':
      return "The other instance couldn't stop its current work in time. Takeover was not started — try again shortly.";
  }
}
