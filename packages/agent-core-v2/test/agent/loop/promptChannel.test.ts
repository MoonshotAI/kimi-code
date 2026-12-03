import { describe, expect, it } from 'bun:test';

import type { ILogService } from '#/_base/log/log';
import type { IAgentLoopService } from '#/agent/loop/loop';
import { AgentPromptChannel } from '#/agent/loop/promptChannel';
import type { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import type { IEventService } from '#/app/event/event';
import type { ITelemetryService } from '#/app/telemetry/telemetry';
import type { ISessionContext } from '#/session/sessionContext/sessionContext';
import type { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';

function createHarness(options: { readonly busy: boolean }): {
  readonly channel: AgentPromptChannel;
  readonly metadataTexts: string[];
  readonly submitted: unknown[];
} {
  const metadataTexts: string[] = [];
  const submitted: unknown[] = [];
  const loop = {
    snapshot: () => ({
      state: options.busy ? 'running' : 'idle',
      paused: false,
      queue: [] as unknown[],
    }),
    submit: (entry: unknown) => {
      submitted.push(entry);
      return { id: 'prompt-1' };
    },
    promptHandle: () => ({
      launched: Promise.resolve({
        id: 7,
        ready: Promise.resolve(),
        started: Promise.resolve(),
      }),
    }),
  } as unknown as IAgentLoopService;
  const metadata = {
    applyPromptMetadata: (lastPrompt: string) => {
      metadataTexts.push(lastPrompt);
      return Promise.resolve(false);
    },
  } as unknown as ISessionMetadata;
  const channel = new AgentPromptChannel(
    loop,
    { agentId: 'main' } as IAgentScopeContext,
    metadata,
    { publish: () => undefined } as unknown as IEventService,
    { sessionId: 'session-test' } as ISessionContext,
    { track2: () => undefined } as unknown as ITelemetryService,
    { warn: () => undefined } as unknown as ILogService,
  );
  return { channel, metadataTexts, submitted };
}

describe('Agent prompt channel', () => {
  it('rejects an opt-out prompt before admission while the agent is busy', async () => {
    const { channel, metadataTexts, submitted } = createHarness({ busy: true });
    let failure: unknown;
    try {
      await channel.submit({
        input: [{ type: 'text', text: 'Reject this prompt.' }],
        rejectIfBusy: true,
      });
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({ code: 'turn.agent_busy' });
    expect(metadataTexts).toEqual([]);
    expect(submitted).toEqual([]);
  });

  it('accepts an opt-out prompt on an idle agent and updates metadata after admission', async () => {
    const { channel, metadataTexts, submitted } = createHarness({ busy: false });
    expect(
      await channel.submit({
        input: [{ type: 'text', text: 'Run this prompt.' }],
        promptId: 'prompt-1',
        rejectIfBusy: true,
      }),
    ).toEqual({ turn_id: 7 });
    expect(metadataTexts).toEqual(['Run this prompt.']);
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({
      role: 'user',
      attributes: { promptId: 'prompt-1', origin: { kind: 'user' }, tracked: true },
    });
  });

  it('updates metadata before admission for a prompt that allows queueing', async () => {
    const { channel, metadataTexts, submitted } = createHarness({ busy: true });
    expect(
      await channel.submit({ input: [{ type: 'text', text: 'Queue this prompt.' }] }),
    ).toBeUndefined();
    expect(metadataTexts).toEqual(['Queue this prompt.']);
    expect(submitted).toHaveLength(1);
  });
});
