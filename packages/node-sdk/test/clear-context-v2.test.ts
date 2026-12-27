import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { SDKRpcClientV2 } from '#/index';
import {
  type IAgentScopeHandle,
  IAgentLoopService,
} from '@moonshot-ai/agent-core-v2';
import type { LoopEmitted } from '@moonshot-ai/core/loop/index';

import { TEST_IDENTITY } from './test-identity';

const clients: SDKRpcClientV2[] = [];
const dirs: string[] = [];

async function openSession(id: string): Promise<{ client: SDKRpcClientV2; loop: IAgentLoopService }> {
  const homeDir = await mkdtemp(join(tmpdir(), 'kimi-clear-home-'));
  const workDir = await mkdtemp(join(tmpdir(), 'kimi-clear-work-'));
  dirs.push(homeDir, workDir);
  const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
  clients.push(client);
  await client.createSession({ id, workDir });
  const handle = await (client as unknown as {
    agentScope(sessionId: string): Promise<IAgentScopeHandle>;
  }).agentScope(id);
  const loop = handle.accessor.get(IAgentLoopService);
  await loop.ready();
  return { client, loop };
}

afterEach(async () => {
  while (clients.length > 0) await clients.pop()!.close();
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true });
});

describe('SDKRpcClientV2.clearContext', () => {
  it('resets live context on an idle loop', async () => {
    const { client, loop } = await openSession('ses_clear_idle');
    loop.remind({ role: 'user', content: [{ type: 'text', text: 'before clear' }] });
    loop.flushReminders();
    expect(loop.messages().length).toBeGreaterThan(0);

    await client.clearContext({ sessionId: 'ses_clear_idle' });

    expect(loop.messages()).toEqual([]);
    loop.remind({ role: 'user', content: [{ type: 'text', text: 'after clear' }] });
    loop.flushReminders();
    expect(loop.messages().map((message) => message.content)).toEqual([[{ type: 'text', text: 'after clear' }]]);
  });

  it('waits for the running turn to end, clears, and keeps the running and queued prompts', async () => {
    const { client, loop } = await openSession('ses_clear_busy');
    const coreLoop = loop.loop;
    let hookCalls = 0;
    let releaseFirst!: () => void;
    const firstEntered = new Promise<void>((entered) => {
      loop.addLoopHook({
        id: 'clear-context-test-gate',
        point: 'turn.starting',
        hook: () => {
          hookCalls += 1;
          if (hookCalls > 1) return undefined;
          entered();
          return new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        },
      });
    });
    const events: LoopEmitted[] = [];
    const unsubscribe = coreLoop.subscribe((event) => events.push(event));

    loop.remind({ role: 'user', content: [{ type: 'text', text: 'stale context' }] });
    loop.flushReminders();
    coreLoop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'first active prompt' }],
      attributes: { promptId: 'p_active' },
    });
    await firstEntered;
    coreLoop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'queued prompt' }],
      attributes: { promptId: 'p_queued' },
    });

    try {
      let cleared = false;
      const clearing = client.clearContext({ sessionId: 'ses_clear_busy' }).then(() => {
        cleared = true;
      });
      await Promise.resolve();
      expect(cleared).toBe(false);
      expect(loop.messages().length).toBeGreaterThan(0);

      releaseFirst();
      await clearing;

      const firstEnded = events.find((event) => event.type === 'turn.ended' && event.promptIds.includes('p_active'));
      expect(firstEnded).toBeDefined();
      expect(firstEnded).not.toMatchObject({ outcome: { type: 'aborted' } });
      expect(events.some((event) => event.type === 'prompt.canceled')).toBe(false);
      const clearedAt = events.findIndex((event) => event.type === 'context.settled' && event.reason === 'clear');
      expect(clearedAt).toBeGreaterThan(events.indexOf(firstEnded!));
      await vi.waitFor(() => {
        const queuedStarted = events.findIndex((event) => event.type === 'turn.started' && event.promptIds.includes('p_queued'));
        expect(queuedStarted).toBeGreaterThan(clearedAt);
      });

    } finally {
      unsubscribe();
    }
  });
});
