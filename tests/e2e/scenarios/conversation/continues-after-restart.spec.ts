import { read, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'brings the conversation back after a restart and carries it into the next turn',
  { workspace: { 'notes.txt': 'launch on friday\n' } },
  async ({ product, model, workspace }) => {
    model.script(read('notes.txt'), say('The notes say launch on friday.'), say('You asked me to read notes.txt.'));

    await product.send('Read notes.txt and tell me what it says.');
    await product.waitIdle();
    await product.expectTool({ name: 'Read', target: 'notes.txt', status: 'done' });
    await product.expectReply('The notes say launch on friday.');

    await product.restart();
    await product.expectTranscript('Read notes.txt and tell me what it says.');
    await product.expectTranscript('The notes say launch on friday.');
    expect(model.requests('main'), '重启没有重发读文件或回答请求').toHaveLength(2);

    await product.send('What did I ask you before the restart?');
    await product.waitIdle();
    await product.expectReply('You asked me to read notes.txt.');
    const resumed = model.requests('main')[2];
    expect(resumed?.texts('user'), '重启后模型仍收到之前的用户问题').toContain('Read notes.txt and tell me what it says.');
    expect(resumed?.texts('assistant').join('\n'), '重启后模型仍收到之前的回复').toContain('The notes say launch on friday.');
    expect(resumed?.texts('tool').join('\n'), '重启后模型仍收到之前读到的文件内容').toContain('launch on friday');
    await workspace.expectFile('notes.txt', 'launch on friday\n');
  },
);
