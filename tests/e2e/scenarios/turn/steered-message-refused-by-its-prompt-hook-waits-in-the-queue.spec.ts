import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const HOOK = `
const fs = require('fs');
if (JSON.parse(fs.readFileSync(0, 'utf8')).is_steer) {
  const open = () => {
    if (!fs.existsSync('gate')) return;
    fs.unwatchFile('gate');
    console.log(JSON.stringify({ hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'Not during a reply.' } }));
  };
  fs.watchFile('gate', { interval: 20 }, open);
  fs.stat('gate', open);
}
`;

scenario(
  'moves a steered message to the queue when its UserPromptSubmit hook refuses it, without interrupting the reply or giving it to the model',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'The terminal UI keeps the refused message in the conversation and shows the reason under it.',
    workspace: { 'check.cjs': HOOK },
    config: { hooks: [{ event: 'UserPromptSubmit', command: 'node check.cjs', timeout: 120 }] },
  },
  async ({ product, model, workspace }) => {
    const steer = 'Only show file names.';
    const next = 'Which one is the largest?';
    const answer = 'The largest is app.log.';
    model.script(held('list', say(['Listing ', 'the whole folder.']), 1), say(answer));

    await product.send('List the log files.');
    await model.hold('list').reached();
    await product.expectReply('Listing');
    await product.steer(steer);
    await workspace.write('gate', 'refuse\n');
    await product.expectQueued(steer);

    model.hold('list').release();
    await product.waitIdle();
    await product.send(next);
    await product.waitIdle();
    await product.expectReply(answer);
    const requests = model.requests('main');
    expect(requests.map((request) => request.state), '被拦下的插话不打断正在输出的回复').toEqual(['finished', 'finished']);
    expect(requests[1]?.userTextsSinceReply, '被拦下的插话没有送给模型').toEqual([next]);
  },
);
