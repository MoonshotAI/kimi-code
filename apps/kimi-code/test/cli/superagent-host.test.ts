import { describe, expect, it } from 'bun:test';

import { feishuSourceConfig } from '@moonshot-ai/agent-core-v2';
import type { ISuperAgentService } from '@moonshot-ai/agent-core-v2';

import { intakeFeishuEvent } from '#/cli/sub/superagent/host';

interface FakeCalls {
  readonly intake: unknown[];
  readonly cursors: { readonly id: string; readonly cursor: unknown }[];
  ensured: number;
}

function makeService(failIntake = false): { service: ISuperAgentService; calls: FakeCalls } {
  const calls: FakeCalls = { intake: [], cursors: [], ensured: 0 };
  let cursor: Record<string, unknown> | undefined;
  const service = {
    ensureStarted: () => {
      calls.ensured += 1;
      return Promise.resolve();
    },
    sources: () => [
      {
        id: 'feishu',
        kind: 'feishu',
        enabled: true,
        failures: 0,
        ...(cursor === undefined ? {} : { cursor }),
      },
    ],
    intake: (trigger: unknown) => {
      calls.intake.push(trigger);
      return failIntake
        ? Promise.reject(new Error('intake failed'))
        : Promise.resolve({ outcome: 'accepted' });
    },
    recordSourceCursor: (id: string, next: unknown) => {
      calls.cursors.push({ id, cursor: next });
      cursor = next as Record<string, unknown>;
      return Promise.resolve(true);
    },
  } as unknown as ISuperAgentService;
  return { service, calls };
}

const config = feishuSourceConfig({
  appId: 'cli_0123456789abcdef',
  allowedUsers: ['ou_alice'],
});

function messageEvent(messageId: string, text: string, openId = 'ou_alice'): unknown {
  return {
    header: { event_type: 'im.message.receive_v1' },
    event: {
      message: {
        message_id: messageId,
        chat_id: 'oc_1',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text }),
        mentions: [],
      },
      sender: { sender_type: 'user', sender_id: { open_id: openId } },
    },
  };
}

describe('intakeFeishuEvent', () => {
  it('maps a message event into a trigger and records the cursor', async () => {
    const { service, calls } = makeService();

    const result = await intakeFeishuEvent(service, config, messageEvent('om_1', 'fix the build'));

    expect(result.applied).toBe(true);
    expect(calls.ensured).toBe(1);
    expect(calls.intake).toHaveLength(1);
    expect((calls.intake[0] as { externalId: string }).externalId).toBe('om_1');
    expect(calls.cursors).toHaveLength(1);
  });

  it('ignores a sender that is not allowed', async () => {
    const { service, calls } = makeService();

    const result = await intakeFeishuEvent(
      service,
      config,
      messageEvent('om_2', 'hello', 'ou_bob'),
    );

    expect(result.applied).toBe(false);
    expect(result.reason).toBe('user_not_allowed');
    expect(calls.intake).toHaveLength(0);
  });

  it('drops a message id the cursor already recorded', async () => {
    const { service, calls } = makeService();

    await intakeFeishuEvent(service, config, messageEvent('om_3', 'first'));
    const again = await intakeFeishuEvent(service, config, messageEvent('om_3', 'first'));

    expect(again.applied).toBe(false);
    expect(again.reason).toBe('duplicate');
    expect(calls.intake).toHaveLength(1);
  });

  it('does not record the cursor when the intake fails', async () => {
    const { service, calls } = makeService(true);

    await expect(
      intakeFeishuEvent(service, config, messageEvent('om_4', 'boom')),
    ).rejects.toThrow('intake failed');
    expect(calls.cursors).toHaveLength(0);
  });
});
