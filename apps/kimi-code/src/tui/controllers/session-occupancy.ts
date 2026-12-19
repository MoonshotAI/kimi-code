import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { processStampAlive, type ProcessStamp } from '@moonshot-ai/agent-core-v2/_base/utils/processLiveness';
import { SESSION_PRESENCE_DIR } from '@moonshot-ai/agent-core-v2/app/sessionPresence/sessionPresence';
import type { Session } from '@moonshot-ai/kimi-code-sdk';

import type { SlashCommandHost } from '../commands/dispatch';
import { ChoicePickerComponent } from '../components/dialogs/choice-picker';
import { formatErrorMessage } from '../utils/event-payload';
import { occupiedHolderClientId } from '../utils/session-lock-errors';
import { CLI_MSH_PLATFORM } from '#/constant/app';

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

export type SessionOpenElsewhereChoice = 'pick-another' | 'resume-anyway';

export async function otherOpenSessionPids(
  sessionDir: string,
  selfPid: number = process.pid,
): Promise<readonly number[]> {
  const dir = join(sessionDir, SESSION_PRESENCE_DIR);
  let names: readonly string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const pids = new Set<number>();
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    let raw: string;
    try {
      raw = await readFile(join(dir, name), 'utf8');
    } catch {
      continue;
    }
    const stamp = parseProcessStamp(raw);
    if (stamp === undefined || stamp.pid === selfPid) continue;
    if (processStampAlive(stamp)) pids.add(stamp.pid);
  }
  return [...pids].toSorted((a, b) => a - b);
}

function parseProcessStamp(raw: string): ProcessStamp | undefined {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record['pid'] !== 'number' || typeof record['startedAt'] !== 'number') return undefined;
  return {
    pid: record['pid'],
    startedAt: record['startedAt'],
    ...(typeof record['hostname'] === 'string' ? { hostname: record['hostname'] } : {}),
    ...(typeof record['liveness'] === 'string' && record['liveness'].length > 0
      ? { liveness: record['liveness'] }
      : {}),
  };
}

export function promptSessionOpenElsewhere(
  host: Pick<SlashCommandHost, 'mountEditorReplacement' | 'restoreEditor'>,
  prompt: { readonly sessionId: string; readonly pids: readonly number[] },
): Promise<SessionOpenElsewhereChoice> {
  return new Promise((resolve) => {
    let finished = false;
    const finish = (choice: SessionOpenElsewhereChoice): void => {
      if (finished) return;
      finished = true;
      host.restoreEditor();
      resolve(choice);
    };
    host.mountEditorReplacement(
      new ChoicePickerComponent({
        title: 'Session already open',
        notice: `Session ${prompt.sessionId} is open in another Kimi Code process (PID ${prompt.pids.join(', ')}). Opening it in two places can cause slow reloads and history conflicts.`,
        noticeTone: 'warning',
        options: [
          {
            value: 'pick-another',
            label: 'Choose another session',
            description: 'open the session picker',
          },
          {
            value: 'resume-anyway',
            label: 'Resume here anyway',
            tone: 'danger',
            description: 'open it in both places',
          },
        ],
        spaceSelect: false,
        onSelect: (value) => {
          finish(value === 'resume-anyway' ? 'resume-anyway' : 'pick-another');
        },
        onCancel: () => finish('pick-another'),
      }),
    );
  });
}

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
  const cancel = (): void => {
    host.track('occupied_choice', { choice: 'cancel', holder_client: holderClient });
    restore();
  };
  host.mountEditorReplacement(
    new ChoicePickerComponent({
      title: 'Session still in use',
      notice: 'If another Kimi Code process is still running, taking over may mix up the history.',
      noticeTone: 'warning',
      options: [
        { value: 'cancel', label: 'Cancel', description: 'get your message back' },
        {
          value: 'takeover',
          label: 'Take over',
          tone: 'danger',
          description: 'send your message anyway',
        },
      ],
      spaceSelect: false,
      onSelect: (action) => {
        if (action !== 'takeover') {
          cancel();
          return;
        }
        host.track('occupied_choice', { choice: 'takeover', holder_client: holderClient });
        host.restoreEditor();
        void session.takeOverLock().then(retry, (takeoverError: unknown) => {
          host.showError(`Failed to take over the session: ${formatErrorMessage(takeoverError)}`);
          restore();
        });
      },
      onCancel: cancel,
    }),
  );
}
