import { Service } from '#/_base/di/service';
import { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import type { ContextMessage } from '#/agent/contextMemory/types';
import type { IAgentReminderService } from '#/features/reminder/reminderService';

import { IAgentSuperAgentModeService } from './superAgentMode';
import {
  renderSuperAgentStateDelta,
  superAgentStateSnapshot,
  type SuperAgentStateCounts,
  type SuperAgentStateSnapshot,
  type SuperAgentStateSpaceView,
  type SuperAgentStateTicketView,
} from './superAgentStateBlock';
import SUPERAGENT_MODE_EXIT_REMINDER from './superagent-mode-exit-reminder.md?raw';
import SUPERAGENT_MODE_FULL_REMINDER from './superagent-mode-full-reminder.md?raw';
import SUPERAGENT_MODE_SPARSE_REMINDER from './superagent-mode-sparse-reminder.md?raw';

const SUPERAGENT_MODE_DEDUP_MIN_TURNS = 2;
const SUPERAGENT_MODE_FULL_REFRESH_TURNS = 5;
const SUPERAGENT_MODE_INJECTION_VARIANT = 'superagent_mode';
const SUPERAGENT_STATE_INJECTION_VARIANT = 'superagent_state';
const SUPERAGENT_MODE_EXIT_DISCLOSURE = 'exit';

export interface SuperAgentModeState {
  readonly counts: SuperAgentStateCounts;
  readonly views: readonly SuperAgentStateTicketView[];
  readonly spaces: readonly SuperAgentStateSpaceView[];
}

export class SuperAgentModeInjection extends Service {
  private lastState: SuperAgentStateSnapshot | undefined;

  constructor(
    injector: IAgentReminderService,
    @IAgentSuperAgentModeService private readonly mode: IAgentSuperAgentModeService,
    @IAgentContextMemoryService private readonly context: IAgentContextMemoryService,
    private readonly readState: () => SuperAgentModeState | undefined,
  ) {
    super();
    this._register(
      injector.register<typeof SUPERAGENT_MODE_EXIT_DISCLOSURE>(
        SUPERAGENT_MODE_INJECTION_VARIANT,
        ({ injectedPositions, lastInjectedAt: injectedAt, lastDisclosure }) => {
          if (!this.mode.isActive) {
            if (injectedPositions.length === 0 || lastDisclosure === SUPERAGENT_MODE_EXIT_DISCLOSURE) {
              return;
            }
            return { content: SUPERAGENT_MODE_EXIT_REMINDER, disclosure: SUPERAGENT_MODE_EXIT_DISCLOSURE };
          }
          if (injectedPositions.length === 0 || lastDisclosure === SUPERAGENT_MODE_EXIT_DISCLOSURE) {
            return SUPERAGENT_MODE_FULL_REMINDER;
          }
          const variant = superAgentModeReminderVariant(injectedAt, this.context.get());
          if (variant === 'full') return SUPERAGENT_MODE_FULL_REMINDER;
          if (variant === 'sparse') return SUPERAGENT_MODE_SPARSE_REMINDER;
          return;
        },
      ),
    );
    this._register(
      injector.register(SUPERAGENT_STATE_INJECTION_VARIANT, ({ injectedPositions }) => {
        if (!this.mode.isActive) {
          this.lastState = undefined;
          return;
        }
        const current = this.readState();
        if (current === undefined) return;
        const snapshot = superAgentStateSnapshot(current.counts, current.views, current.spaces);
        const previous = injectedPositions.length === 0 ? undefined : this.lastState;
        const content = renderSuperAgentStateDelta(previous, snapshot);
        if (content !== undefined) this.lastState = snapshot;
        return content;
      }),
    );
  }

  reset(): void {
    this.lastState = undefined;
  }
}

type SuperAgentModeReminderVariant = 'full' | 'sparse';

function superAgentModeReminderVariant(
  injectedAt: number | null,
  history: readonly ContextMessage[],
): SuperAgentModeReminderVariant | null {
  if (injectedAt === null) return 'full';
  let assistantTurnsSince = 0;
  for (let i = injectedAt + 1; i < history.length; i++) {
    const message = history[i];
    if (message === undefined) continue;
    if (message.role === 'assistant') {
      assistantTurnsSince += 1;
      continue;
    }
    if (
      message.role === 'user' &&
      message.origin?.kind !== 'injection' &&
      assistantTurnsSince >= 1
    ) {
      return 'full';
    }
  }
  if (assistantTurnsSince >= SUPERAGENT_MODE_FULL_REFRESH_TURNS) return 'full';
  if (assistantTurnsSince >= SUPERAGENT_MODE_DEDUP_MIN_TURNS) return 'sparse';
  return null;
}
