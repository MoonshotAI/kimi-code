import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'a session an older release wrote goes on with kimi -S and its ID',
  {
    onlyOn: ['print'],
    reason: 'Scripts keep session IDs across updates and pass them to kimi -S -p.',
    releasedSession: true,
  },
  async ({ product, model, releasedSession }) => {
    model.script(say(releasedSession.continueAnswer));

    await product.typeCommand(`kimi -S ${releasedSession.id} -p '${releasedSession.continuePrompt}'`, { newSessions: 1, continues: true });
    await product.expectExitCode(0);
    await product.expectOnTerminal(`To resume this session: kimi -r ${releasedSession.id}`);
    expect(model.requests('main')[0]!.texts('assistant').at(-1), '模型收到旧版本会话里的最后一条回复').toContain(releasedSession.lastAnswer);
  },
);
