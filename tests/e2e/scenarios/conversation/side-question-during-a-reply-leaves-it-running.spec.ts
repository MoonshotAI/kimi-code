import { held, kimiModelOptions, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'answers a side question while the main reply is still being written, and lets that reply finish untouched, also after a restart',
  {
    // On k3.1-pro a side question does not reuse the prompt cache of the conversation yet, which fails the closing checks.
    provider: kimiModelOptions('k3.2-flash'),
    except: { acp: 'ACP has no side question: an editor can only send /btw as a prompt, which the agent answers with "Unknown ACP command: /btw".' },
  },
  async ({ product, model }) => {
    const earlier = 'Which branch should the release go out from?';
    const earlierReply = 'The release goes out from main.';
    const asked = 'Write the release notes.';
    const reply = 'The notes cover the parser and the emitter.';
    const sideQuestion = 'Who approved the branch rule?';
    const sideReply = 'The release team approved it.';
    model.script(say(earlierReply), held('writing', say(['The notes cover the parser ', 'and the emitter.']), 1), say('Tag it v2.0.'), say('Yes, tag main.'));
    model.lane('subagent').script(say(sideReply));

    await product.send(earlier);
    await product.waitIdle();
    await product.send(asked);
    await model.hold('writing').reached();
    await product.btwDuringTurn(sideQuestion, sideReply);
    expect(model.requests('main').at(-1)?.state, '旁路问答结束并关掉后，主回答还在写').toBe('held');
    const [side] = model.requests('subagent');
    expect(side?.userTextsSinceReply.at(-1), '旁路问题单独交给子 agent').toBe(sideQuestion);
    expect(side?.texts('assistant'), '旁路请求带着主对话之前的回答').toContain(earlierReply);

    model.hold('writing').release();
    await product.waitIdle();
    await product.expectReply(reply);
    await product.expectAbsent(sideReply);
    expect(model.requests('main').map((request) => request.state), '主回答没有被旁路问答打断或重发').toEqual(['finished', 'finished']);

    await product.send('What tag should it get?');
    await product.waitIdle();
    await product.expectReply('Tag it v2.0.');
    await product.restart();
    await product.expectTranscript(reply);
    await product.expectAbsent(sideReply);
    await product.send('Should I tag main?');
    await product.waitIdle();
    await product.expectReply('Yes, tag main.');
    for (const sent of model.requests('main').slice(2)) {
      expect(sent.texts('assistant'), '后续主请求带着完整的主回答，不混入旁路回答').toEqual(expect.arrayContaining([earlierReply, reply]));
      expect([...sent.texts('user'), ...sent.texts('assistant')].filter((text) => text.includes(sideQuestion) || text.includes(sideReply)), '后续主请求不混入旁路问答').toEqual([]);
    }
  },
);
