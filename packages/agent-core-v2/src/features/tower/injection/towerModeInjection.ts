import { Service } from '#/_base/di/service';
import type { IAgentReminderService } from '#/features/reminder/reminderService';
import { IAgentLoopService } from '#/agent/loop/loop';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { IFlagService } from '#/app/flag/flag';
import { IAgentTowerService, TOWER_FLAG_ID } from '#/features/tower/tower';
import TOWER_MODE_EXIT_REMINDER from './tower-mode-exit-reminder.md?raw';
import TOWER_MODE_FULL_REMINDER from './tower-mode-full-reminder.md?raw';
import TOWER_MODE_SPARSE_REMINDER from './tower-mode-sparse-reminder.md?raw';

const TOWER_MODE_DEDUP_MIN_TURNS = 2;
const TOWER_MODE_FULL_REFRESH_TURNS = 5;
const TOWER_MODE_INJECTION_VARIANT = 'tower_mode';

type TowerModeDisclosure = 'exit' | 'full' | 'sparse';

const TOWER_MODE_EXIT_DISCLOSURE = 'exit' as const;
const TOWER_MODE_FULL_DISCLOSURE = 'full' as const;
const TOWER_MODE_SPARSE_DISCLOSURE = 'sparse' as const;

export class TowerModeInjection extends Service {
  constructor(
    injector: IAgentReminderService,
    @IAgentTowerService private readonly tower: IAgentTowerService,
    @IAgentLoopService private readonly context: IAgentLoopService,
    @IFlagService private readonly flags: IFlagService,
  ) {
    super();
    this._register(
      injector.register<TowerModeDisclosure>(
        TOWER_MODE_INJECTION_VARIANT,
        ({ injectedPositions, lastDisclosure }) => {
          if (!this.tower.isActive) {
            if (injectedPositions.length === 0 || lastDisclosure === TOWER_MODE_EXIT_DISCLOSURE) {
              return undefined;
            }
            return { content: TOWER_MODE_EXIT_REMINDER, disclosure: TOWER_MODE_EXIT_DISCLOSURE };
          }
          if (!this.flags.enabled(TOWER_FLAG_ID)) return undefined;
          if (injectedPositions.length === 0 || lastDisclosure === TOWER_MODE_EXIT_DISCLOSURE) {
            return { content: TOWER_MODE_FULL_REMINDER, disclosure: TOWER_MODE_FULL_DISCLOSURE };
          }
          const variant = towerModeReminderVariant(injectedPositions, this.context.history());
          if (variant === 'full') {
            return { content: TOWER_MODE_FULL_REMINDER, disclosure: TOWER_MODE_FULL_DISCLOSURE };
          }
          if (variant === 'sparse') {
            return { content: TOWER_MODE_SPARSE_REMINDER, disclosure: TOWER_MODE_SPARSE_DISCLOSURE };
          }
          return undefined;
        },
      ),
    );
  }
}

type TowerModeReminderVariant = 'full' | 'sparse';

function towerModeReminderVariant(
  injectedPositions: readonly number[],
  history: readonly ContextMessage[],
): TowerModeReminderVariant | null {
  const lastInjectedAt = injectedPositions.at(-1);
  if (lastInjectedAt === undefined) return 'full';
  const lastFullAt = findLastFullInjection(history, injectedPositions);
  if (lastFullAt === undefined) return 'full';
  if (assistantMessagesSince(history, lastFullAt) >= TOWER_MODE_FULL_REFRESH_TURNS) return 'full';
  if (assistantMessagesSince(history, lastInjectedAt) >= TOWER_MODE_DEDUP_MIN_TURNS) return 'sparse';
  return null;
}

function findLastFullInjection(
  history: readonly ContextMessage[],
  injectedPositions: readonly number[],
): number | undefined {
  for (let index = injectedPositions.length - 1; index >= 0; index -= 1) {
    const position = injectedPositions[index];
    if (position === undefined) continue;
    const origin = history[position]?.origin;
    if (origin?.kind !== 'injection') continue;
    if (origin.disclosure === TOWER_MODE_FULL_DISCLOSURE) return position;
    if (origin.disclosure === undefined) return position;
  }
  return undefined;
}

function assistantMessagesSince(
  history: readonly ContextMessage[],
  position: number,
): number {
  let count = 0;
  for (let index = position + 1; index < history.length; index += 1) {
    if (history[index]?.role === 'assistant') count += 1;
  }
  return count;
}
