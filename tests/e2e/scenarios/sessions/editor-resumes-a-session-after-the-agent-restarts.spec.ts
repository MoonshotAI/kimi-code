import { read, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'resumes a session in a restarted agent without replaying it to the editor, and the next request carries the earlier turn and its tool result',
  {
    onlyOn: ['acp'],
    reason: 'session/resume is how an ACP editor that keeps its own conversation reconnects to a restarted agent; the other surfaces show the history the product replays.',
    workspace: { 'notes.txt': 'The parser reads tokens one at a time.\n' },
  },
  async ({ product, model }) => {
    model.script(read('notes.txt'), say('The notes describe the parser.'), say('It reads tokens one at a time.'));

    await product.send('Read notes.txt.');
    await product.waitIdle();
    await product.expectReply('The notes describe the parser.');

    await product.reconnect();
    await product.send('How does the parser read?');
    await product.waitIdle();
    await product.expectReply('It reads tokens one at a time.');

    const next = model.requests('main').at(-1);
    expect(next?.texts('user'), '接回之后的请求带着接回之前的提问').toContain('Read notes.txt.');
    expect(next?.texts('tool').join('\n'), '接回之后的请求带着接回之前读到的文件内容').toContain('The parser reads tokens one at a time.');
    expect(next?.texts('assistant'), '接回之后的请求带着接回之前的回答').toContain('The notes describe the parser.');
  },
);
