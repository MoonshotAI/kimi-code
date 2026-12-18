import { bash, say, withUsage } from '@moonshot-ai/testkit/model';
import { test as base, describe, expect } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(scenarioFixtures());

interface ExchangeSummary {
  readonly id: string;
  readonly seq?: number;
  readonly kind: string;
  readonly status: string;
  readonly turn_id?: number;
  readonly step?: number;
  readonly model?: string;
  readonly protocol?: string;
  readonly tokens: { readonly input: number; readonly measured: boolean; readonly output?: number };
}

interface ExchangesPage {
  readonly exchanges: readonly ExchangeSummary[];
}

interface ProfilerItem {
  readonly role: string;
  readonly preview: string;
  readonly entered_exchange_id?: string;
}

interface ExchangeDetail {
  readonly exchange: ExchangeSummary;
  readonly items: readonly ProfilerItem[];
  readonly delta: { readonly previous_exchange_id: string; readonly prefix_intact: boolean; readonly added_items: readonly ProfilerItem[] } | null;
}

describe('context exchanges over KAP', () => {
  test('lists every model request of a turn rebuilt from the session records, then the next request', async ({ kap, model }) => {
    model.script(
      withUsage({ input: 1200, output: 30 }, bash('echo hi')),
      withUsage({ input: 1400, output: 10 }, say('done')),
    );
    const session = await kap.createSession();
    await kap.prompt(session.id, 'run it');
    await kap.waitIdle(session.id);

    const page = await kap.rest.get<ExchangesPage>(`/api/v1/sessions/${session.id}/context/exchanges`);
    expect(page.exchanges.map(({ kind, status, turn_id, step, seq }) => ({ kind, status, turn_id, step, seq }))).toEqual([
      { kind: 'turn', status: 'completed', turn_id: 0, step: 1, seq: 1 },
      { kind: 'turn', status: 'completed', turn_id: 0, step: 2, seq: 2 },
      { kind: 'next', status: 'preview', turn_id: undefined, step: undefined, seq: undefined },
    ]);
    const [first, second] = page.exchanges;
    expect(first).toMatchObject({ model: 'testkit-model', protocol: 'openai', tokens: { measured: true, output: 30 } });
    expect(second).toMatchObject({ tokens: { measured: true, output: 10 } });

    const detail = await kap.rest.get<ExchangeDetail>(`/api/v1/sessions/${session.id}/context/exchanges/${second!.id}`);
    const sentRoles = model.requests()[1]!.view.messages.filter((message) => message.role !== 'system').map((message) => message.role);
    const itemRoles = detail.items
      .filter((item) => item.role !== 'system' && item.role !== 'definition')
      .map((item) => (item.role === 'reminder' ? 'user' : item.role));
    expect(itemRoles).toEqual(sentRoles);
    expect(detail.items.find((item) => item.role === 'user')?.preview).toContain('run it');
    expect(detail.delta).toMatchObject({ previous_exchange_id: first!.id, prefix_intact: true });
    expect(detail.delta?.added_items.map((item) => item.role)).toContain('tool');
  });

  test('shows a request recorded after the list was last read', async ({ kap, model }) => {
    model.script(say('first answer'), say('second answer'));
    const session = await kap.createSession();
    await kap.prompt(session.id, 'first');
    await kap.waitIdle(session.id);

    const before = await kap.rest.get<ExchangesPage>(`/api/v1/sessions/${session.id}/context/exchanges`);
    expect(before.exchanges.map(({ kind, turn_id }) => [kind, turn_id])).toEqual([
      ['turn', 0],
      ['next', undefined],
    ]);

    await kap.prompt(session.id, 'second');
    await kap.waitIdle(session.id);

    const after = await kap.rest.get<ExchangesPage>(`/api/v1/sessions/${session.id}/context/exchanges`);
    expect(after.exchanges.map(({ kind, turn_id }) => [kind, turn_id])).toEqual([
      ['turn', 0],
      ['turn', 1],
      ['next', undefined],
    ]);
    expect(after.exchanges[0]?.id).toBe(before.exchanges[0]?.id);
  });

  test('drops the requests of an undone turn', async ({ kap, model }) => {
    model.script(say('first answer'), say('second answer'));
    const session = await kap.createSession();
    await kap.prompt(session.id, 'first');
    await kap.waitIdle(session.id);
    await kap.prompt(session.id, 'second');
    await kap.waitIdle(session.id);

    const before = await kap.rest.get<ExchangesPage>(`/api/v1/sessions/${session.id}/context/exchanges`);
    expect(before.exchanges.map(({ kind, turn_id }) => [kind, turn_id])).toEqual([
      ['turn', 0],
      ['turn', 1],
      ['next', undefined],
    ]);

    const turns = await kap.turns(session.id);
    await kap.undo(session.id, turns.at(-1)!.turn_id);

    const after = await kap.rest.get<ExchangesPage>(`/api/v1/sessions/${session.id}/context/exchanges`);
    expect(after.exchanges.map(({ kind, turn_id }) => [kind, turn_id])).toEqual([
      ['turn', 0],
      ['next', undefined],
    ]);
  });
});
