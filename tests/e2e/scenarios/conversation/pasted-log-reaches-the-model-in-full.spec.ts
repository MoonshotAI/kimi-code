import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const TRACE = ['Error: cannot open  the store', '    at open (/srv/app/store.ts:12:5)', '', '\t- caused by: lock file exists'];
const LOG = Array.from({ length: 24 }, (_, index) => `${String(index + 1).padStart(2, '0')}  worker ${index % 3} finished step ${index + 1} of 24`);

function pastedAs(lines: readonly string[]): string {
  return lines.join('\n').replaceAll('\t', '    ');
}

scenario(
  'sends every line of a pasted error and of a longer pasted log, together with the question typed after them',
  { except: { desktop: 'The pasted-text scenarios of the conversation folder cover the app window.', web: 'The pasted-text scenarios of the conversation folder cover the page.', acp: 'The editor owns its input.' } },
  async ({ product, model }) => {
    model.script(say('Remove the lock file.'), say('Every step finished.'), say('You are welcome.'));

    await product.sendPasted(TRACE.join('\n'), 'What broke here?');
    await product.waitIdle();
    await product.expectReply('Remove the lock file.');
    await product.sendPasted(LOG.join('\n'), 'Did all of them finish?');
    await product.waitIdle();
    await product.expectReply('Every step finished.');

    await product.restart();
    await product.send('Thanks.');
    await product.waitIdle();
    await product.expectReply('You are welcome.');

    const requests = model.requests('main');
    expect(requests, '两次粘贴和一次追问各发一次请求').toHaveLength(3);
    expect(requests[0]?.userTextsSinceReply, '短的报错连同空行、缩进和连续空格原样交给模型').toEqual([`${pastedAs(TRACE)}\nWhat broke here?`]);
    expect(requests[1]?.userTextsSinceReply, '折叠显示的长日志展开成全文交给模型').toEqual([`${pastedAs(LOG)}\nDid all of them finish?`]);
    expect(requests[2]?.texts('user').filter((text) => text.includes('worker')), '重启后长日志仍是全文，只有一份').toEqual([`${pastedAs(LOG)}\nDid all of them finish?`]);
  },
);
