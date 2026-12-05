import { describe, expect } from 'bun:test';

import { scenarioTest, type ScenarioFixtures } from './support/scenario';

async function mainSwarmMode(kap: ScenarioFixtures['kap'], sessionId: string): Promise<unknown> {
  const socket = await kap.connect();
  await socket.subscribe(sessionId);
  const frame = await socket.waitFor(
    (candidate) =>
      candidate.type === 'agent' &&
      candidate['session_id'] === sessionId &&
      candidate['agent_id'] === 'main',
  );
  return frame['swarm_mode'];
}

describe('KIMI_CODE_SWARM truthy', () => {
  for (const value of ['1', 'true', ' TRUE ', 'yes', 'on']) {
    const test = scenarioTest({ env: { KIMI_CODE_SWARM: value } }, 30_000);
    test(`starts new sessions with swarm mode active for ${JSON.stringify(value)}`, async ({ kap }) => {
      const session = await kap.createSession();
      expect(await mainSwarmMode(kap, session.id)).toBe(true);
    });
  }
});

describe('KIMI_CODE_SWARM falsy', () => {
  for (const value of [undefined, '', '0', 'false', 'off', 'invalid']) {
    const test = scenarioTest({ env: { KIMI_CODE_SWARM: value } }, 30_000);
    test(`keeps new sessions out of swarm mode for ${JSON.stringify(value)}`, async ({ kap }) => {
      const session = await kap.createSession();
      expect(await mainSwarmMode(kap, session.id)).toBe(false);
    });
  }
});
