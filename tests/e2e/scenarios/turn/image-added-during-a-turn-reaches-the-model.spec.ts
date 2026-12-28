import { bash, held, say, updateGoal, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, scenario, solidPng } from '../../support/scenario';

const SCREENSHOT = solidPng(40, 30, [200, 30, 30, 255]);
const GATED = "printf 'rea%s\\n' dy; while [ ! -f gate.txt ]; do sleep 0.1; done; printf 'buil%s\\n' t";
const OPTIONS = {
  workspace: { 'screenshot.png': SCREENSHOT },
  windowsClipboard: 'screenshot.png',
  provider: { capabilities: ['image_in'] },
  onlyOn: ['tui'],
  reason: 'Only the terminal UI pastes an image from the clipboard while a turn runs.',
} as const;

function pictures(request: ModelRequest | undefined): number {
  return (request?.view.messages ?? [])
    .filter((message) => message.role === 'user')
    .flatMap((message) => message.parts.filter((part) => part.type === 'image')).length;
}

function said(request: ModelRequest | undefined): string {
  return request?.userTextsSinceReply.join('\n') ?? '';
}

scenario(
  'gives the model the image of a message steered into a reply that is still streaming, and keeps it for the next question',
  OPTIONS,
  async ({ product, model }) => {
    model.script(held('drafting', say(['Drafting the ', 'page now.']), 1), say('It is a red rectangle.'), say('Still red.'));
    await product.send('Draft the page.');
    await model.hold('drafting').reached();
    await product.steerImage('screenshot.png', 'Match this screenshot.');
    await product.waitIdle();
    await product.expectReply('It is a red rectangle.');
    await product.send('Which color is it?');
    await product.waitIdle();
    await product.expectReply('Still red.');

    const requests = model.requests('main');
    expect(requests, '提问、插话、追问各请求模型一次').toHaveLength(3);
    expect(said(requests[1]), '插话的文字送到模型').toContain('Match this screenshot.');
    expect(requests.map((request) => pictures(request)), '插话带的图片送到模型，追问时还在').toEqual([0, 1, 1]);
  },
);

scenario(
  'gives the model the image steered right after a text message while a command runs',
  OPTIONS,
  async ({ product, model, workspace }) => {
    model.script(bash(GATED), say('Built to match the picture.'));
    await product.send('Run the slow build.');
    await product.approve();
    await product.expectTool({ name: 'Bash', target: GATED, status: 'running', output: 'ready' });
    await product.steer('Use the release profile.');
    await product.steerImage('screenshot.png', 'Match this screenshot.');
    await workspace.write('gate.txt', '');
    await product.waitIdle();
    await product.expectReply('Built to match the picture.');

    const requests = model.requests('main');
    expect(requests, '两条插话随命令结果一起送出').toHaveLength(2);
    expect(said(requests[1]), '先插的文字送到模型').toContain('Use the release profile.');
    expect(said(requests[1]), '后插的文字送到模型').toContain('Match this screenshot.');
    expect(pictures(requests[1]), '后一条插话的图片没有随前一条文字丢掉').toBe(1);
  },
);

scenario(
  'gives the model the image of a message queued while a goal keeps working',
  OPTIONS,
  async ({ product, model, workspace }) => {
    model.script(bash(GATED), say('The build is done.'), say('The page matches.'), updateGoal('complete'), say('All finished.'));
    await product.startGoal('Rebuild the page');
    await product.approve();
    await product.expectTool({ name: 'Bash', target: GATED, status: 'running', output: 'ready' });
    await product.queueImage('screenshot.png', 'Match this screenshot.');
    await workspace.write('gate.txt', '');
    await product.waitIdle();
    await product.expectGoal('none');

    const received = model.requests('main').filter((request) => said(request).includes('Match this screenshot.'));
    expect(received.length, '排队的消息送到模型').toBeGreaterThan(0);
    expect(received.map((request) => pictures(request)), '排队消息带的图片一起送到').toEqual(received.map(() => 1));
  },
);
