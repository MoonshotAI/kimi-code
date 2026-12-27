import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const instructions = 'Use the project name Copper Finch in summaries.\n';

scenario(
  'loads workspace instructions after the user trusts a new folder',
  {
    except: { acp: 'kimi acp never asks whether to trust the folder an editor opens.' },
    workspace: { 'AGENTS.md': instructions },
    workspaceTrust: 'trust',
  },
  async ({ product, model, workspace }) => {
    model.script(say('Copper Finch is ready.'), say('Copper Finch still follows its instructions.'));
    await product.send('Summarize this project.');
    await product.waitIdle();
    await product.expectReply('Copper Finch is ready.');
    const requests = model.requests('main');
    expect(requests, '信任文件夹后的首条问题只请求模型一次').toHaveLength(1);
    expect(requests[0]?.remindersSinceReply.join('\n'), '信任后项目指令随首条问题交给模型').toContain(instructions.trim());

    await product.restart();
    await product.expectTranscript('Copper Finch is ready.');
    await workspace.expectFile('AGENTS.md', instructions);

    await product.send('Do you still follow the project instructions?');
    await product.waitIdle();
    await product.expectReply('Copper Finch still follows its instructions.');
    expect(model.requests('main')[1]?.texts('user').join('\n'), '重启后仍将已信任项目的指令交给模型').toContain(instructions.trim());
  },
);
