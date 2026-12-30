import { say } from '@moonshot-ai/testkit/model';

import { ACCOUNT_FLASH as FLASH, ACCOUNT_PRO as PRO, expect, scenario } from '../../support/scenario';

const WARNING = 'Switching to a K3.1 series model in this session may affect output quality.';

scenario(
  'asks before a session moves from K3.2 Flash to K3.1 Pro, and does what the user picks: stays, compacts first, or goes on as it is',
  {
    kimiAccount: 'only',
    accountModels: [FLASH, PRO],
    except: { acp: 'An editor sets the model of a session itself, and kimi acp has no request that asks the user about it.' },
  },
  async ({ product, model }) => {
    const summary = 'The user is choosing a name for the ferry.';
    model.script(say('Flash suggests Tern.'), say('Flash also likes Heron.'), say('Pro prefers Heron.'), say('Flash is back.'), say('Pro is back.'));
    model.lane('compaction').script(say(summary));

    await product.signIn();
    await product.send('Suggest a name for the ferry.');
    await product.waitIdle();
    await product.expectReply('Flash suggests Tern.');

    await product.switchModel(PRO.display_name, { asks: { says: WARNING, choose: 'cancel' } });
    await product.send('Suggest another name.');
    await product.waitIdle();
    await product.expectReply('Flash also likes Heron.');

    await product.switchModel(PRO.display_name, { asks: { says: WARNING, choose: 'compact' } });
    await product.send('Which name is better?');
    await product.waitIdle();
    await product.expectReply('Pro prefers Heron.');

    await product.switchModel(FLASH.display_name);
    await product.send('Are you Flash again?');
    await product.waitIdle();
    await product.expectReply('Flash is back.');

    await product.switchModel(PRO.display_name, { asks: { says: WARNING, choose: 'continue' } });
    await product.send('Are you Pro again?');
    await product.waitIdle();
    await product.expectReply('Pro is back.');

    const requests = model.requests('main');
    expect(requests.map((request) => request.view.model), '取消后仍用原模型，其余每次按用户选的模型回答').toEqual([FLASH.id, FLASH.id, PRO.id, FLASH.id, PRO.id]);
    expect(model.requests('compaction').map((request) => request.view.model), '只有选了“压缩后继续”才压缩一次，由原模型完成').toEqual([FLASH.id]);
    expect(requests[2]?.rawBody, '压缩后新模型接着摘要往下答').toContain(summary);
    expect(requests[2]?.texts('assistant'), '压缩前的回复不再原样发给新模型').not.toContain('Flash suggests Tern.');
    expect(requests[4]?.texts('assistant'), '直接继续时，新模型收到原样的历史').toEqual(expect.arrayContaining(['Pro prefers Heron.', 'Flash is back.']));
  },
);
