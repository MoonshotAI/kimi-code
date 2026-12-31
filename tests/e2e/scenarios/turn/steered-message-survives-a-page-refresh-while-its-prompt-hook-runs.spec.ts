import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const HOOK = `
const fs = require('fs');
if (JSON.parse(fs.readFileSync(0, 'utf8')).is_steer) {
  const open = () => { if (fs.existsSync('gate')) fs.unwatchFile('gate'); };
  fs.watchFile('gate', { interval: 20 }, open);
  fs.stat('gate', open);
}
`;

scenario(
  'keeps a steered message out of the model while its UserPromptSubmit hook runs across a page refresh, and delivers and records it once the hook lets it through',
  {
    onlyOn: ['web'],
    reason: 'Only Web can reload the page while the same server keeps generating the response.',
    workspace: { 'check.cjs': HOOK },
    config: { hooks: [{ event: 'UserPromptSubmit', command: 'node check.cjs', timeout: 120 }] },
  },
  async ({ product, model, workspace }) => {
    const steer = 'Only show file names.';
    const answer = 'Found app.log.';
    model.script(held('list', say(['Listing ', 'the whole folder.']), 1), say(answer));

    await product.send('List the log files.');
    await model.hold('list').reached();
    await product.expectReply('Listing');
    await product.steer(steer);
    await product.reloadPage();
    await product.expectTranscript(steer, 0);
    expect(model.requests('main'), '脚本放行之前，插话没有送给模型').toHaveLength(1);

    await workspace.write('gate', 'open\n');
    await product.waitIdle();
    await product.expectReply(answer);
    await product.expectTranscript(steer);
    await product.reloadPage();
    await product.expectTranscript(steer);
    const requests = model.requests('main');
    expect(requests.map((request) => request.state), '放行后插话中断正在输出的请求').toEqual(['aborted', 'finished']);
    expect(requests[1]?.userTextsSinceReply.at(-1), '模型收到插话').toBe(steer);
  },
);
