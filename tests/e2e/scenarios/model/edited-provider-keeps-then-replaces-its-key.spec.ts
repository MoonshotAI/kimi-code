import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'keeps the provider key on a display name edit and uses a replacement key after restarting',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only Desktop and Web have a settings form for editing an existing custom provider.',
  },
  async ({ product, model }) => {
    model.script(say('Ready to draft.'), say('The draft has two sections.'), say('The last section covers testing.'));
    await product.addProvider({ name: 'Studio', apiKey: 'sk-original', baseUrl: model.baseUrl, models: [{ id: 'studio-9', contextSize: 262_144, displayName: 'Studio Nine' }] });
    await product.switchModel('Studio Nine');
    await product.send('Prepare a draft.');
    await product.waitIdle();
    await product.expectReply('Ready to draft.');

    await product.editProvider('Studio', { displayName: 'Writing Room' });
    await product.send('How many sections are in the draft?');
    await product.waitIdle();
    await product.expectReply('The draft has two sections.');

    await product.editProvider('Writing Room', { apiKey: 'sk-replacement' });
    await product.restart();
    await product.send('What is in the last section?');
    await product.waitIdle();
    await product.expectReply('The last section covers testing.');
    const requests = model.requests('main');
    expect(requests.map((request) => request.view.model), '改显示名、更换密钥并重启后仍使用同一模型').toEqual(['studio-9', 'studio-9', 'studio-9']);
    expect(requests.map((request) => request.authorization?.split(' ')), '仅改显示名保留原密钥，重启后使用用户保存的新密钥').toEqual([
      ['Bearer', 'sk-original'],
      ['Bearer', 'sk-original'],
      ['Bearer', 'sk-replacement'],
    ]);
    expect(requests[2]?.texts('assistant'), '重开会话后模型仍收到改名后的回复').toContain('The draft has two sections.');
  },
);
