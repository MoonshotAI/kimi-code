import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const REASON = 'Policy requires keeping the log files.';
const HOOK = `node -e "console.log(JSON.stringify({hookSpecificOutput:{permissionDecision:'deny',permissionDecisionReason:'${REASON}'}}))"`;

scenario(
  'answers a different question after a hook blocks the first terminal prompt',
  {
    onlyOn: ['tui'],
    reason: 'The terminal withdraws the blocked message and controls when the next Enter leaves its local queue.',
    config: { hooks: [{ event: 'UserPromptSubmit', matcher: 'Delete the logs', command: HOOK }] },
  },
  async ({ product, model }) => {
    const next = 'Which log files are present?';
    const answer = 'The only log file is app.log.';
    model.script(say(answer));

    await product.send('Delete the logs.');
    await product.waitIdle();
    await product.expectNotice(REASON);
    expect(model.requests(), '被拦截的首句没有触发模型请求').toHaveLength(0);

    await product.send(next);
    await product.waitIdle();
    const requests = model.requests('main');
    expect(requests.map((request) => request.userTextsSinceReply), '只有下一问送达模型一次').toEqual([[next]]);
    expect(requests.map((request) => request.state), '下一问正常完成').toEqual(['finished']);
    await product.expectReply(answer);
  },
);
