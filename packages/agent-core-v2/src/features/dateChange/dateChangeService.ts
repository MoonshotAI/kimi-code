import { createDecorator, IInstantiationService } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { sameDir } from '#/_base/utils/workdir-slug';
import { IAgentEnvironmentBindingService } from '#/agent/environmentBinding/environmentBinding';
import { IAgentLoopService } from '#/agent/loop/loop';
import { LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import { reminderOriginOf } from '#/features/reminder/hashStateFold';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import type { ReminderFold } from '#/features/reminder/types';
import { IAgentWorkdirMoveService } from '#/features/worktree/agent/workdirMove';
import { IHostClock } from '#/os/interface/hostClock';
import { ISessionContext } from '#/session/sessionContext/sessionContext';

import type { DateInjectionDisclosure } from './dateChange';

const DATE_CHANGE_INJECTION_VARIANT = 'date_change';

interface DateBaseline {
  readonly localDate: string;
  readonly timeZone: string;
  readonly renderGeneration: number;
}

interface DateChangeFoldState {
  readonly last?: DateBaseline;
}

let cachedLocalDateFormat: { readonly timeZone: string; readonly format: Intl.DateTimeFormat } | undefined;

function localDateFormat(timeZone: string): Intl.DateTimeFormat {
  if (cachedLocalDateFormat?.timeZone !== timeZone) {
    cachedLocalDateFormat = {
      timeZone,
      format: new Intl.DateTimeFormat('en-US', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }),
    };
  }
  return cachedLocalDateFormat.format;
}

function currentDateDisclosure(clock: IHostClock): { readonly localDate: string; readonly timeZone: string } {
  const date = clock.now();
  const timeZone = clock.timeZone();
  const parts = localDateFormat(timeZone).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((candidate) => candidate.type === type)?.value ?? '';
  return {
    localDate: `${part('year')}-${part('month')}-${part('day')}`,
    timeZone,
  };
}

function baselineFromDisclosure(disclosure: unknown): DateBaseline | undefined {
  if (disclosure === undefined || disclosure === null || typeof disclosure !== 'object') {
    return undefined;
  }
  const candidate = disclosure as Partial<DateInjectionDisclosure>;
  if (typeof candidate.localDate !== 'string' || typeof candidate.timeZone !== 'string') {
    return undefined;
  }
  return {
    localDate: candidate.localDate,
    timeZone: candidate.timeZone,
    renderGeneration: typeof candidate.renderGeneration === 'number' ? candidate.renderGeneration : 0,
  };
}

const dateChangeFold: ReminderFold<DateChangeFoldState> = {
  initial: () => ({}),
  reduce: (state, message) => {
    const origin = reminderOriginOf(message);
    if (origin?.kind === 'compaction_summary') return {};
    if (origin?.kind !== 'injection' || origin.variant !== DATE_CHANGE_INJECTION_VARIANT) return state;
    const candidate = baselineFromDisclosure(origin.disclosure);
    if (candidate === undefined) return state;
    if (state.last !== undefined && candidate.renderGeneration < state.last.renderGeneration) {
      return state;
    }
    return { last: candidate };
  },
};

export interface IAgentDateChangeService {
  readonly _serviceBrand: undefined;
}

export const IAgentDateChangeService = createDecorator<IAgentDateChangeService>('agentDateChangeService');

export class AgentDateChangeService extends Disposable implements IAgentDateChangeService {
  declare readonly _serviceBrand: undefined;

  constructor(
    @IAgentReminderService reminder: IAgentReminderService,
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @IHostClock private readonly clock: IHostClock,
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IInstantiationService private readonly instantiation: IInstantiationService,
  ) {
    super();
    this._register(
      reminder.registerState<DateChangeFoldState>(
        DATE_CHANGE_INJECTION_VARIANT,
        dateChangeFold,
        async (state, { signal }) => {
          signal?.throwIfAborted();
          return this.compute(state);
        },
      ),
    );
  }

  private compute(state: DateChangeFoldState) {
    if (!this.belongsToCurrentCwd()) return undefined;
    const renderGeneration = this.loop.data().renderGeneration ?? 0;
    const current = currentDateDisclosure(this.clock);
    const baseline = state.last;
    const disclosure: DateInjectionDisclosure = {
      kind: 'date',
      renderGeneration,
      localDate: current.localDate,
      timeZone: current.timeZone,
    };
    if (
      baseline !== undefined &&
      (baseline.localDate !== current.localDate || baseline.timeZone !== current.timeZone)
    ) {
      return {
        content: `The date has changed. Today's date is now ${current.localDate}, in the local client machine's timezone (${current.timeZone}). Rely on this reminder over any earlier date statement for the current date. DO NOT mention this to the user explicitly.`,
        disclosure,
      };
    }
    if (baseline !== undefined) return undefined;
    return {
      content: `Today's date is ${current.localDate}, in the local client machine's timezone (${current.timeZone}). The current date is restated in a reminder whenever it changes; rely on the latest such reminder for the current date. DO NOT mention this to the user explicitly.`,
      disclosure,
    };
  }

  private belongsToCurrentCwd(): boolean {
    const environment = this.loop.data().environmentDisclosure;
    if (environment === undefined || environment.cwd === '') return true;
    const currentBinding = (() => {
      try {
        return this.instantiation.invokeFunction((accessor) =>
          accessor.get(IAgentEnvironmentBindingService).current,
        );
      } catch {
        return undefined;
      }
    })();
    const originCwd = (() => {
      if ((currentBinding?.environmentId ?? LOCAL_ENVIRONMENT_ID) !== LOCAL_ENVIRONMENT_ID) {
        return undefined;
      }
      try {
        return this.instantiation.invokeFunction((accessor) =>
          accessor.get(IAgentWorkdirMoveService).originCwd,
        );
      } catch {
        return undefined;
      }
    })();
    if (originCwd !== undefined && sameDir(environment.cwd, originCwd)) {
      return true;
    }
    return sameDir(environment.cwd, currentBinding?.cwd ?? this.sessionContext.cwd);
  }
}
