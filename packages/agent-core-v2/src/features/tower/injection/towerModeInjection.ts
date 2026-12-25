import { Service } from '#/_base/di/service';
import type { IAgentReminderService } from '#/features/reminder/reminderService';
import type { ContextInjectionContext, ContextInjectionResult } from '#/features/reminder/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { IFlagService } from '#/app/flag/flag';
import type { TowerHandoverState } from '#/features/tower/protocol/types';
import { IAgentTowerService, TOWER_FLAG_ID } from '#/features/tower/tower';
import {
  handoverDeliveryLevel,
  handoverDeliveryLevelGuidance,
  handoverDeliveryLevelLabel,
  handoverDeliveryLevelShortRule,
  handoverPhase,
  isHumanPromptOrigin,
} from '#/features/tower/handover';
import TOWER_MODE_EXIT_REMINDER from './tower-mode-exit-reminder.md?raw';
import TOWER_MODE_FULL_REMINDER from './tower-mode-full-reminder.md?raw';
import TOWER_MODE_SPARSE_REMINDER from './tower-mode-sparse-reminder.md?raw';
import HANDOVER_COLLECT_REMINDER from './handover-collect-reminder.md?raw';
import HANDOVER_MODE_REMINDER from './handover-mode-reminder.md?raw';

const TOWER_MODE_DEDUP_MIN_TURNS = 2;
const TOWER_MODE_FULL_REFRESH_TURNS = 5;
const TOWER_MODE_INJECTION_VARIANT = 'tower_mode';
const TOWER_MODE_EXIT_DISCLOSURE = 'exit';
const TOWER_HANDOVER_EXIT_DISCLOSURE = 'handover-exit';
const TOWER_HANDOVER_COLLECT_DISCLOSURE = 'handover-collect';
const TOWER_HANDOVER_ACTIVE_DISCLOSURE = 'handover';
type TowerModeDisclosure =
  | typeof TOWER_MODE_EXIT_DISCLOSURE
  | typeof TOWER_HANDOVER_EXIT_DISCLOSURE
  | typeof TOWER_HANDOVER_COLLECT_DISCLOSURE
  | typeof TOWER_HANDOVER_ACTIVE_DISCLOSURE;

export class TowerModeInjection extends Service {
  constructor(
    injector: IAgentReminderService,
    @IAgentTowerService private readonly tower: IAgentTowerService,
    @IAgentLoopService private readonly context: IAgentLoopService,
    @IFlagService private readonly flags: IFlagService,
  ) {
    super();
    this._register(
      injector.register<TowerModeDisclosure>(TOWER_MODE_INJECTION_VARIANT, (providerContext) => {
          if (this.tower.needsHandoverReminderPrep?.()) {
            return Promise.resolve(this.tower.prepareHandoverTurn?.()).then(() => this.renderReminder(providerContext));
          }
          return this.renderReminder(providerContext);
        },
      ),
    );
  }

  private renderReminder({
    injectedPositions,
    lastInjectedAt: injectedAt,
    lastDisclosure,
  }: ContextInjectionContext<TowerModeDisclosure>): ContextInjectionResult<TowerModeDisclosure> | string | undefined {
    const handoverExitNotice = this.tower.takeHandoverExitNotice?.();
    if (handoverExitNotice !== undefined) {
      return { content: handoverExitNotice, disclosure: TOWER_HANDOVER_EXIT_DISCLOSURE };
    }
    if (!this.tower.isActive) {
      if (injectedPositions.length === 0 || lastDisclosure === TOWER_MODE_EXIT_DISCLOSURE) {
        return undefined;
      }
      return { content: TOWER_MODE_EXIT_REMINDER, disclosure: TOWER_MODE_EXIT_DISCLOSURE };
    }
    if (!this.flags.enabled(TOWER_FLAG_ID)) return undefined;
    const handover = this.tower.handoverState?.();
    const handoverActive = handover !== undefined;
    if (!handoverActive) {
      const commandIndex = lastHandoverCommandIndex(this.context.history());
      if (commandIndex !== -1 && commandIndex > (injectedAt ?? -1)) {
        return {
          content: `${HANDOVER_COLLECT_REMINDER}\n\n---\n\n${TOWER_MODE_FULL_REMINDER}`,
          disclosure: TOWER_HANDOVER_COLLECT_DISCLOSURE,
        };
      }
    }
    if (handover !== undefined) {
      const full = `${renderHandoverReminder(handover, Date.now())}\n\n---\n\n${TOWER_MODE_FULL_REMINDER}`;
      if (injectedPositions.length === 0 || lastDisclosure !== TOWER_HANDOVER_ACTIVE_DISCLOSURE) {
        return { content: full, disclosure: TOWER_HANDOVER_ACTIVE_DISCLOSURE };
      }
      const variant = towerModeReminderVariant(injectedAt, this.context.history());
      if (variant === 'sparse') {
        return {
          content: renderHandoverSparseReminder(handover, Date.now()),
          disclosure: TOWER_HANDOVER_ACTIVE_DISCLOSURE,
        };
      }
      if (variant === 'full') return { content: full, disclosure: TOWER_HANDOVER_ACTIVE_DISCLOSURE };
      return undefined;
    }
    if (injectedPositions.length === 0 || lastDisclosure === TOWER_MODE_EXIT_DISCLOSURE) {
      return TOWER_MODE_FULL_REMINDER;
    }
    const variant = towerModeReminderVariant(injectedAt, this.context.history());
    if (variant === 'full') return TOWER_MODE_FULL_REMINDER;
    if (variant === 'sparse') return TOWER_MODE_SPARSE_REMINDER;
    return undefined;
  }
}

type TowerModeReminderVariant = 'full' | 'sparse';

function lastHandoverCommandIndex(history: readonly ContextMessage[]): number {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const message = history[i];
    if (message === undefined || message.role !== 'user' || !isHumanPromptOrigin(message.origin)) continue;
    const text = message.content
      .filter((part) => part.type === 'text')
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join('')
      .trim();
    if (text === '/tower handover' || text.startsWith('/tower handover ') || text.startsWith('/tower handover\n')) {
      return i;
    }
    return -1;
  }
  return -1;
}

function renderHandoverReminder(handover: TowerHandoverState, nowMs: number): string {
  const directions =
    handover.directions.length === 0
      ? '- (none supplied — propose directions yourself from the vision)'
      : handover.directions.map((direction) => `- ${direction}`).join('\n');
  const replacements: Readonly<Record<string, string>> = {
    '{{DEADLINE_AT}}': handover.deadlineAt,
    '{{PHASE}}': handoverPhase(handover, nowMs),
    '{{REMAINING_MINUTES}}': String(
      Math.max(0, Math.ceil((Date.parse(handover.deadlineAt) - nowMs) / 60_000)),
    ),
    '{{VISION}}': handover.vision,
    '{{DELIVERY_LEVEL}}': `${handoverDeliveryLevelLabel(handoverDeliveryLevel(handover))} — ${handoverDeliveryLevelGuidance(handoverDeliveryLevel(handover))}`,
    '{{BOUNDARIES}}':
      handover.boundaries.trim().length === 0
        ? '(none stated beyond the standing safety boundaries below)'
        : handover.boundaries,
    '{{DIRECTIONS}}': directions,
    '{{FORBIDDEN_SCOPES}}':
      handover.forbiddenScopes === undefined || handover.forbiddenScopes.length === 0
        ? '- (none specified beyond the standing safety rules below)'
        : handover.forbiddenScopes.map((glob) => `- ${glob}`).join('\n'),
    '{{VERIFY_COMMANDS}}':
      handover.verifyCommands === undefined || handover.verifyCommands.length === 0
        ? '- (none declared in charter)'
        : handover.verifyCommands.map((command) => `- \`${command}\``).join('\n'),
  };
  let text = HANDOVER_MODE_REMINDER;
  for (const [token, value] of Object.entries(replacements)) {
    text = text.replaceAll(token, value);
  }
  return text;
}

function renderHandoverSparseReminder(handover: TowerHandoverState, nowMs: number): string {
  return [
    `Handover mode is still active (phase ${handoverPhase(handover, nowMs)}, deadline ${handover.deadlineAt}). Keep running the loop: domain standard -> concrete evidence-backed gap diagnosis -> frozen acceptance tests first (TDD) -> independent review and verification -> re-diagnose. Never ask the human to choose or loosen tests to pass.`,
    `Delivery bar (产物交付级): ${handoverDeliveryLevelLabel(handoverDeliveryLevel(handover))} — ${handoverDeliveryLevelShortRule(handoverDeliveryLevel(handover))}.`,
    'Read .tower/HANDOVER.md for the charter, forbiddenScopes, Inherited Live Board, and prior rulings; tend to inherited in-flight work (never cancel/restart live workers to start fresh) alongside new bets, and record declined/changed directions with reasons. Directions given by the human are non-binding hints. Do not sleep or poll workers — end your turn to be woken.',
    'Pull external entropy between bets (WebSearch if in your tools, else FetchURL; view reference screenshots via ReadMediaFile): successful games/software effects and real user feedback, including criticism. Reference only, never a spec to copy; never claim searches or views you did not run.',
    handover.allowExternalSideEffects === true
      ? 'External remote effects were explicitly authorized in charter (allowExternalSideEffects: true).'
      : 'Remote side effects (git push non-dry-run, gh writes, package publish) are code-blocked into .tower/HANDOVER-DEFERRED.md for the human — never work around them; local commits/merges are fine.',
    'Worker field notes live in tower.handover.notes() (worker-authored dead ends/declined directions/evidence — read them before major direction choices or declining a direction; advice with evidence, not orders; never edit that file yourself). Never retry tower.merge unchanged on the same branch tip against the same gate block.',
  ].join('\n');
}

function towerModeReminderVariant(
  injectedAt: number | null,
  history: readonly ContextMessage[],
): TowerModeReminderVariant | null {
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
  if (assistantTurnsSince >= TOWER_MODE_FULL_REFRESH_TURNS) return 'full';
  if (assistantTurnsSince >= TOWER_MODE_DEDUP_MIN_TURNS) return 'sparse';
  return null;
}
