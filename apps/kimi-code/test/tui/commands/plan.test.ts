import { describe, expect, it } from 'vitest';

import { handlePlanCommand } from '#/tui/commands/config';
import type { SlashCommandHost } from '#/tui/commands/dispatch';

function setup(options: { planning?: boolean; refuse?: string } = {}) {
  const engine = { planning: options.planning === true, plan: '1. Pack the bags.' };
  const messages: string[] = [];
  const appState = { planMode: engine.planning, towerMode: false };
  const session = {
    setPlanMode: async (enabled: boolean) => {
      if (options.refuse !== undefined) throw new Error(options.refuse);
      engine.planning = enabled;
    },
    clearPlan: async () => {
      engine.plan = '';
    },
    getPlan: async () => ({ path: '/plans/trip.md' }),
  };
  const host = {
    session,
    state: { appState },
    setAppState: (patch: object) => Object.assign(appState, patch),
    showNotice: (...lines: (string | undefined)[]) => messages.push(lines.filter(Boolean).join(' ')),
    showError: (message: string) => messages.push(`error: ${message}`),
  };
  return { appState, engine, messages, run: (args: string) => handlePlanCommand(host as unknown as SlashCommandHost, args) };
}

describe('/plan', () => {
  it.each([
    { args: '', planning: false, after: true, said: 'Plan mode: ON Plan will be created here: /plans/trip.md' },
    { args: 'on', planning: false, after: true, said: 'Plan mode: ON Plan will be created here: /plans/trip.md' },
    { args: '', planning: true, after: false, said: 'Plan mode: OFF' },
    { args: 'off', planning: true, after: false, said: 'Plan mode: OFF' },
    { args: 'on', planning: true, after: true, said: 'Plan mode is already on' },
    { args: 'off', planning: false, after: false, said: 'Plan mode is already off' },
    { args: 'later', planning: false, after: false, said: 'error: Unknown plan subcommand: later' },
  ])('/plan $args with planning=$planning says "$said"', async ({ args, planning, after, said }) => {
    const { appState, engine, messages, run } = setup({ planning });

    await run(args);

    expect({ engine: engine.planning, shown: appState.planMode }).toEqual({ engine: after, shown: after });
    expect(messages).toEqual([said]);
  });

  it('clear empties the plan and keeps planning', async () => {
    const { engine, messages, run } = setup({ planning: true });

    await run('clear');

    expect(engine).toEqual({ planning: true, plan: '' });
    expect(messages).toEqual(['Plan cleared']);
  });

  it('says so when the mode could not be changed, and keeps showing the real one', async () => {
    const { appState, messages, run } = setup({ refuse: 'Managed policy blocks plan mode' });

    await run('on');

    expect(appState.planMode).toBe(false);
    expect(messages).toEqual(['error: Failed to set plan mode: Managed policy blocks plan mode']);
  });
});
