import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

// The script records its own process id: the Windows one where the shell keeps a second, private id.
const SCRIPT = `if [ -r /proc/$$/winpid ]; then cat /proc/$$/winpid > script.pid; else echo $$ > script.pid; fi
echo ready
while :; do sleep 0.1; done
`;

scenario(
  'ends the script a command started when the user stops the command',
  {
    workspace: { 'watch.sh': SCRIPT },
    except: { acp: "Over ACP the editor's terminal runs the command and ends it, so what the command started is the editor's to end; the driver's stand-in terminal does not end it on Windows." },
  },
  async ({ product, model, workspace }) => {
    const command = 'bash watch.sh; true';
    model.script(bash(command), say('The watcher was stopped.'));

    await product.send('Start the watcher.');
    await product.approve();
    await product.expectTool({ name: 'Bash', target: command, status: 'running', output: 'ready' });
    await product.stop();
    await product.waitIdle();
    await product.expectTool({ name: 'Bash', target: command, status: 'failed', output: 'ready' });
    await workspace.expectExited('script.pid');
    expect(model.requests('main').map((request) => request.state), '停止命令后未再请求模型').toEqual(['finished']);

    await product.send('Is the watcher still running?');
    await product.waitIdle();
    await product.expectReply('The watcher was stopped.');
  },
);
