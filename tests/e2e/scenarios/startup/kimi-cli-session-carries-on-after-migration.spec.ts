import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'migrates a kimi-cli session at first start and carries it on with its old history',
  {
    onlyOn: ['tui'],
    reason: 'Only the terminal UI offers to migrate kimi-cli data when it starts.',
    kimiCliSession: { prompt: 'Describe the parser.', answer: 'The parser reads one token at a time.' },
  },
  async ({ product, model }) => {
    model.script(say('Errors carry their line number.'));

    await product.openSession('[imported] Describe the parser.');
    await product.expectTranscript('The parser reads one token at a time.');
    await product.send('How are errors reported?');
    await product.waitIdle();
    await product.expectReply('Errors carry their line number.');
    const [request] = model.requests('main');
    expect(request?.texts('user'), '接着聊的请求带着 kimi-cli 会话里的提问').toContain('Describe the parser.');
    expect(request?.texts('assistant'), '接着聊的请求带着 kimi-cli 会话里的回答').toContain('The parser reads one token at a time.');
  },
);
