import { kimiModelOptions, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const SIDE_CHANNEL = 'This is a side-channel conversation with the user.';

scenario(
  'answers a side question from the conversation so far, and keeps it out of the conversation and of later requests, also after a restart',
  {
    // On k3.1-pro a side question does not reuse the prompt cache of the conversation yet, which fails the closing checks.
    provider: kimiModelOptions('k3.2-flash'),
    except: { acp: 'ACP has no side question: an editor can only send /btw as a prompt, which the agent answers with "Unknown ACP command: /btw".' },
  },
  async ({ product, model }) => {
    const question = 'Which branch should the release go out from?';
    const answer = 'The release goes out from main.';
    const sideQuestion = 'Who approved the branch rule?';
    const sideReply = 'The release team approved it.';
    model.script(say(answer), say('Tag it v2.0.'), say('Yes, tag main.'));
    model.lane('subagent').script(say(sideReply));

    await product.send(question);
    await product.waitIdle();
    await product.expectReply(answer);

    await product.btw(sideQuestion, sideReply);
    await product.expectReply(answer);
    await product.expectAbsent(sideReply);

    const [side] = model.requests('subagent');
    expect(side?.userTextsSinceReply, '旁路问题单独交给子 agent').toEqual([sideQuestion]);
    expect(side?.texts('user').some((text) => text.includes(question)), '旁路请求带着主对话之前的问题').toBe(true);
    expect(side?.texts('assistant'), '旁路请求带着主对话之前的回答').toContain(answer);
    expect(side?.remindersSinceReply.some((reminder) => reminder.startsWith(SIDE_CHANNEL)), '旁路请求提醒模型这是旁路对话').toBe(true);

    await product.send('What tag should it get?');
    await product.waitIdle();
    await product.expectReply('Tag it v2.0.');

    await product.restart();
    await product.expectReply('Tag it v2.0.');
    await product.expectAbsent(sideReply);
    await product.send('Should I tag main?');
    await product.waitIdle();
    await product.expectReply('Yes, tag main.');

    const requests = model.requests('main');
    expect(requests, '旁路问答没有额外触发主通道请求').toHaveLength(3);
    for (const request of requests.slice(1)) {
      expect(request.texts('user').some((text) => text.includes(sideQuestion)), '后续主请求不混入旁路问题，重启后也一样').toBe(false);
      expect(request.texts('assistant'), '后续主请求不混入旁路回答，重启后也一样').not.toContain(sideReply);
    }
  },
);
