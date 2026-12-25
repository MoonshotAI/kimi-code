import { held, say } from '@moonshot-ai/testkit/model';

import { scenario, solidPng } from '../../support/scenario';

const PURPLE = [150, 40, 200] as const;
const LARGE_PICTURE = Buffer.concat([solidPng(240, 60, [...PURPLE, 255]), Buffer.alloc(11 * 1024 * 1024)]);

scenario(
  'shows a large local picture written as HTML while the reply continues, and keeps it when the reply ends',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'The terminal UI prints the text of a reply without its pictures, and an ACP editor renders the reply itself.',
    workspace: { 'shots/large.png': LARGE_PICTURE },
  },
  async ({ product, model }) => {
    const ending = 'The chart is up to date.';
    model.script(held('ending', say(['<p align="center"><img src="shots/large.png" alt="Sales chart" width="240"></p>\n\n', ending]), 1));

    await product.send('Show me the sales chart.');
    await model.hold('ending').reached();
    await product.expectReplyPicture('Sales chart', PURPLE);

    model.hold('ending').release();
    await product.waitIdle();
    await product.expectReply(ending);
    await product.expectReplyPicture('Sales chart', PURPLE);
  },
);
