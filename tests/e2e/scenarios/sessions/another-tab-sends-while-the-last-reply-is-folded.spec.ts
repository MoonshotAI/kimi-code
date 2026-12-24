import { read, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const NOTES = Array.from({ length: 12 }, (_, index) => `note-${index + 1}.txt`);

function report(topic: string, points: number): string {
  return [`Report on ${topic}.`, ...Array.from({ length: points }, (_, index) => `Point ${index + 1}: this part agrees with the plan, so nothing has to change here.`), `That is all on ${topic}.`].join('\n\n');
}

scenario(
  'keeps a finished reply and its folded steps in place in one tab while another tab sends the next message',
  {
    onlyOn: ['web'],
    reason: 'Only Web lets the user open the same conversation in two tabs of one product.',
    serverMessageGapMs: 60,
    workspace: Object.fromEntries(NOTES.map((file) => [file, `Notes in ${file}\n`])),
  },
  async ({ product, model, secondClient }) => {
    model.script(...NOTES.map((file) => read(file)), say(report('the notes', 3)), say(report('the budget', 2)));
    await product.send('Read every note.');
    await product.waitIdle();
    await product.expectReply('That is all on the notes.');

    const other = await secondClient();
    await other.send('Report on the budget.');
    await other.waitIdle();
    await product.waitIdle();
    await product.expectReply('That is all on the budget.');
    expect(model.requests('main'), '另一个标签页的追问只请求模型一次').toHaveLength(NOTES.length + 2);
  },
);
