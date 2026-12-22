import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'shows the conversation as it was, with the summary of the last turn, after the user opens the session list and backs out with Esc',
  { except: { desktop: 'The session list stays in the sidebar beside the conversation, so there is nothing to back out of.', web: 'The session list stays in the sidebar beside the conversation, so there is nothing to back out of.', acp: 'The editor draws its own session list.' } },
  async ({ product, model }) => {
    model.script(say('The build is green.'), say('Still green.'));
    await product.send('Is the build green?');
    await product.waitIdle();
    await product.glanceAtSessions();
    await product.expectReply('The build is green.');

    await product.send('And now?');
    await product.waitIdle();
    await product.expectReply('Still green.');
    expect(model.requests('main').map((request) => request.userTextsSinceReply), '看一眼会话列表不影响后续对话').toEqual([['Is the build green?'], ['And now?']]);
  },
);
