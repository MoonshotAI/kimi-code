import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'sends the edited contents of a long pasted block and retains just the saved version after reopening',
  { onlyOn: ['web', 'desktop'], reason: 'The graphical composer lets the user edit a pasted block in a dialog.', clipboard: true },
  async ({ product, model }) => {
    const body = 'The route follows the north bank. '.repeat(68);
    const original = `Old manifest. ${body}Ship Friday.`;
    const edited = `New manifest. ${body}Ship Monday.`;
    model.script(say('The manifest is saved.'), say('Monday.'));
    const preview = 'New manifest.';
    await product.editPastedText(original, edited, preview);
    await product.waitIdle();
    await product.expectReply('The manifest is saved.');
    expect(model.requests('main')[0]?.userTextsSinceReply, '模型收到编辑后完整的长文本一次').toEqual([edited]);
    await product.restart();
    await product.expectTranscript(preview);
    await product.expectReply('The manifest is saved.');
    await product.send('When do we ship?');
    await product.waitIdle();
    await product.expectReply('Monday.');
    const requests = model.requests('main');
    expect(requests, '重开只多一次追问').toHaveLength(2);
    expect(requests[1]?.texts('user').filter(text => text.includes('manifest.')), '重开后只有保存的版本').toEqual([edited]);
  },
);
