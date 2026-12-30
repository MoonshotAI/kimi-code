import { fakeModelConfig } from '@moonshot-ai/testkit/model';
import type { FixtureDefinition, HomeFixtures, ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { homeFixtures, modelFixtures } from '@moonshot-ai/testkit/vitest';
import { vi, type TestContext } from 'vitest';

import { createKimiHarness, type Event, type KimiConfigPatch, type KimiHarness, type Session } from '#/index';

import { TEST_IDENTITY } from './test-identity';

export const MODEL_CONFIG = fakeModelConfig({
  origin: 'https://model.example.test',
  baseUrl: 'https://model.example.test/v1',
}) as KimiConfigPatch;

export type OpenHarness = (options?: Partial<Parameters<typeof createKimiHarness>[0]>) => KimiHarness;

export interface HarnessFixtures extends HomeFixtures, ModelFixtures {
  openHarness: OpenHarness;
  harness: KimiHarness;
}

export interface HarnessFixtureDefinitions
  extends ReturnType<typeof homeFixtures>,
    ReturnType<typeof modelFixtures> {
  readonly openHarness: FixtureDefinition<HomeFixtures & ModelFixtures & TestContext, OpenHarness>;
  readonly harness: FixtureDefinition<{ openHarness: OpenHarness } & TestContext, KimiHarness>;
}

export function harnessFixtures(): HarnessFixtureDefinitions {
  return {
    ...homeFixtures(),
    ...modelFixtures(),
    openHarness: async ({ testHome, model }, use) => {
      const opened: KimiHarness[] = [];
      const fetchStub = vi.spyOn(globalThis, 'fetch').mockImplementation(model.fetch);
      try {
        await use((options = {}) => {
          const harness = createKimiHarness({ homeDir: testHome.dataDir, identity: TEST_IDENTITY, ...options });
          opened.push(harness);
          return harness;
        });
      } finally {
        await Promise.all(opened.map((harness) => harness.close()));
        fetchStub.mockRestore();
      }
    },
    harness: async ({ openHarness }, use) => {
      const harness = openHarness();
      await harness.setConfig({ ...MODEL_CONFIG, promptPrediction: { enabled: false } });
      await use(harness);
    },
  };
}

export function nextEvent<T extends Event['type']>(session: Session, type: T): Promise<Extract<Event, { type: T }>> {
  return new Promise((resolve) => {
    const unsubscribe = session.onEvent((event) => {
      if (event.type !== type) return;
      unsubscribe();
      resolve(event as Extract<Event, { type: T }>);
    });
  });
}

export async function runTurn(session: Session, input: string): Promise<Extract<Event, { type: 'turn.ended' }>> {
  const ended = nextEvent(session, 'turn.ended');
  await session.prompt(input);
  return ended;
}
