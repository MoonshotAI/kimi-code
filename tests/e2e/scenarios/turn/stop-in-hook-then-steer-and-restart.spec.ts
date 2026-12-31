import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const GATE_HOOK = "const fs=require('fs');const watcher=fs.watch('.',()=>{if(fs.existsSync('gate'))watcher.close()});if(fs.existsSync('gate'))watcher.close();";

scenario(
  'steers the next turn and restarts cleanly after stopping a prompt while its UserPromptSubmit hook runs',
  {
    except: { acp: 'ACP editors send one prompt per turn and have no steer action' },
    workspace: { 'app.log': 'ready\n' },
    config: { hooks: [{ event: 'UserPromptSubmit', command: `node -e "${GATE_HOOK}"` }] },
  },
  async ({ product, model, workspace }) => {
    const steer = 'Only show file names.';
    const tail = 'unused tail';
    const answer = 'Found app.log.';
    model.script(held('list-stream', say(['Listing ', tail]), 1), say(answer), say('Still here after restart.'));

    await product.send('Delete every log file.');
    await product.stop();
    await workspace.write('gate', 'open\n');
    await product.waitIdle();
    expect(model.requests('main'), 'hook 运行时停止，原提示没有请求模型').toHaveLength(0);

    await product.send('List the log files instead.');
    await model.hold('list-stream').reached();
    await product.expectReply('Listing');
    await product.steer(steer);
    await product.waitIdle();
    await product.expectReply(answer);
    expect(model.requests('main').map((request) => request.state), '插话中断正在输出的请求，替代请求完成').toEqual(['aborted', 'finished']);
    await product.expectTranscript(steer);
    await product.expectTranscript(tail, 0);

    await product.restart();
    await product.expectTranscript('Delete every log file.', 0);
    await product.expectTranscript(answer);
    await product.expectTranscript(steer);
    await product.expectTranscript(tail, 0);
    await product.send('Confirm the list is still visible.');
    await product.waitIdle();
    await product.expectReply('Still here after restart.');

    const requests = model.requests('main');
    expect(requests, '停止后插话并重启，主通道共发三个请求').toHaveLength(3);
    expect(requests[1]?.userTextsSinceReply.at(-1), '停止后的新回合仍把插话作为最新提示交给模型').toBe(steer);
    expect(requests[2]?.texts('assistant').join('\n'), '重启后的模型历史保留插话后的回复').toContain(answer);
    for (const request of requests.slice(1)) {
      expect(request.texts('assistant').join('\n'), '插话重发和重启后的模型历史都不包含被中断的尾文').not.toContain(tail);
    }
    expect(JSON.stringify(requests), 'hook 中被停止的提示不进入任何模型请求').not.toContain('Delete every log file.');
    await workspace.expectFile('app.log', 'ready\n');
  },
);
