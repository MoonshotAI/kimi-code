import { agent, say } from '@moonshot-ai/testkit/model';

import { DEFAULT_MODEL, expect, scenario } from '../../support/scenario';

const HELPER = 'Helper Model';

scenario(
  'runs subagents on the model the user picked for them in the settings, keeps the main model for the main agent, and keeps the choice after a restart',
  {
    except: { acp: 'An ACP editor picks only the model of the session it shows; ACP offers no option for the model subagents use.' },
    config: { models: { helper: { provider: 'testkit', model: 'testkit-helper', maxContextSize: 262_144, displayName: HELPER } } },
  },
  async ({ product, model }) => {
    model.script(
      agent({ prompt: 'Count the files.', description: 'count files' }),
      say('The helper counted 42 files.'),
      agent({ prompt: 'Count the files again.', description: 'count files again' }),
      say('The helper counted 43 files.'),
    );
    model.lane('subagent').script(say('42 files'), say('43 files'));

    await product.setSubagentModel(HELPER);
    await product.send('Count the files with a subagent.');
    await product.waitIdle();
    await product.expectReply('The helper counted 42 files.');
    expect(model.requests('subagent').map((request) => request.view.model), '首次子 agent 请求使用为它单独选的模型').toEqual(['testkit-helper']);
    expect(model.requests('main').map((request) => request.view.model), '单独选择子 agent 模型不改变主通道模型').toEqual([DEFAULT_MODEL.modelName, DEFAULT_MODEL.modelName]);

    await product.restart();
    await product.send('Count them once more with a subagent.');
    await product.waitIdle();
    await product.expectReply('The helper counted 43 files.');
    expect(model.requests('subagent').map((request) => request.view.model), '重启后子 agent 仍使用单独选的模型').toEqual(['testkit-helper', 'testkit-helper']);
    expect(model.requests('main').map((request) => request.view.model), '重启后主通道仍使用原来的模型').toEqual([DEFAULT_MODEL.modelName, DEFAULT_MODEL.modelName, DEFAULT_MODEL.modelName, DEFAULT_MODEL.modelName]);
  },
);
