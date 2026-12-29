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
  'shows a message steered into the turn while its UserPromptSubmit hook still runs, and gives it to the model once the hook lets it through',
  {
    except: { acp: 'The editor, not the product, shows the message the user sent' },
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
    expect(model.requests('main'), '脚本放行之前，插话没有送给模型').toHaveLength(1);

    await workspace.write('gate', 'open\n');
    await product.waitIdle();
    await product.expectReply(answer);
    await product.expectTranscript(steer);
    const requests = model.requests('main');
    expect(requests.map((request) => request.state), '放行后插话中断正在输出的请求').toEqual(['aborted', 'finished']);
    expect(requests[1]?.userTextsSinceReply.at(-1), '模型收到插话').toBe(steer);
  },
);
