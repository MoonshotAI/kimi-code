import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const SCRIPT = `if [ -r /proc/$$/winpid ]; then cat /proc/$$/winpid > script.pid; else echo $$ > script.pid; fi
echo ready
while :; do
  if [ -f next.log ] && [ ! -f processed-after-restart.txt ]; then
    echo processed > processed-after-restart.txt
  fi
  sleep 0.1
done
`;

scenario(
  'ends a background command and the script it started when the user quits',
  {
    workspace: { 'watch.sh': SCRIPT },
    except: { acp: 'Over ACP a background command stays a running tool call for the editor, and the driver closes kimi acp only when no tool call is running.' },
  },
  async ({ product, model, workspace }) => {
    const command = 'bash watch.sh; true';
    model.script(bash({ command, description: 'Watch the logs', run_in_background: true }), say('The watcher runs in the background.'), say('The watcher stopped when you quit.'));

    await product.send('Watch the logs in the background.');
    await product.approve();
    await product.waitIdle();
    await product.expectReply('The watcher runs in the background.');
    await expect.poll(() => workspace.read('script.pid').catch(() => ''), { message: '后台命令启动的脚本已经在运行，并记下了自己的进程号' }).toMatch(/^\d+\s*$/);

    await product.restart();
    try {
      await workspace.expectMissing('next.log');
      await workspace.expectMissing('processed-after-restart.txt');
      await workspace.write('next.log', 'New entry after restart.\n');
    } finally {
      await workspace.expectExited('script.pid');
    }
    await product.expectReply('The watcher runs in the background.');

    await product.send('Is the watcher still running?');
    await product.waitIdle();
    await product.expectReply('The watcher stopped when you quit.');
    await workspace.expectMissing('processed-after-restart.txt');
  },
);
