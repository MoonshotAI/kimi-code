import { createKimiHarness, type Event } from '@moonshot-ai/kimi-code-sdk';
import { waitForEvent } from '@moonshot-ai/testkit/fixtures';

import { createKimiCodeHostIdentity } from '#/cli/host-identity';

type TurnEndedEvent = Extract<Event, { readonly type: 'turn.ended' }>;

export async function runHarnessTurn(options: {
  readonly homeDir?: string;
  readonly workDir: string;
  readonly model?: string;
  readonly prompt: string;
}): Promise<TurnEndedEvent> {
  const harness = createKimiHarness({ homeDir: options.homeDir, identity: createKimiCodeHostIdentity() });
  try {
    const session = await harness.createSession({ workDir: options.workDir, model: options.model });
    return await waitForEvent<TurnEndedEvent>((settle, fail) => {
      const unsubscribe = session.onEvent(event => {
        if (event.type === 'turn.ended') settle(event);
      });
      void session.prompt(options.prompt).catch(fail);
      return unsubscribe;
    }, { timeoutMs: 60_000, describe: () => 'the SDK turn to finish' });
  } finally {
    await harness.close();
  }
}
