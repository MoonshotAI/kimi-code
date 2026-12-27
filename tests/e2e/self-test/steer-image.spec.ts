import { bash, held, say, think, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, selfTest, solidPng } from '../support/scenario';

const SETUP = {
  workspace: { 'shot.png': solidPng(8, 8) },
  windowsClipboard: 'shot.png',
  provider: { capabilities: ['image_in'] },
} as const;

function userImages(request: ModelRequest) {
  return request.view.messages
    .filter((message) => message.role === 'user')
    .flatMap((message) => message.parts.filter((part) => part.type === 'image'));
}

selfTest('steerImage', {
  positive: {
    'keeps the first image when another steer interrupts thinking before a reply appears': {
      ...SETUP,
      run: async ({ product, model }) => {
        model.script(
          held('first', think(['Planning ', 'the page']), 1),
          held('second', think(['Checking ', 'the header']), 1),
          say('I checked both areas.'),
        );
        await product.send('Review the page.');
        await model.hold('first').reached();
        await product.steerImage('shot.png', 'Check the header.');
        await model.hold('second').reached();
        await product.steerImage('shot.png', 'Check the footer.');
        await product.waitIdle();
        await product.expectReply('I checked both areas.');
        const requests = model.requests('main');
        expect(requests.map((request) => request.state)).toEqual(['aborted', 'aborted', 'finished']);
        expect(requests.map((request) => userImages(request).length)).toEqual([0, 1, 2]);
      },
    },
    'delivers both pastes when two steers share the request after a command': {
      ...SETUP,
      run: async ({ product, model, workspace }) => {
        const command = "printf 'rea%s\\n' dy; while [ ! -f gate.txt ]; do sleep 0.1; done";
        model.script(bash(command), say('I have both notes.'));
        await product.send('Start the build.');
        await product.approve();
        await product.expectTool({ name: 'Bash', target: command, status: 'running', output: 'ready' });
        try {
          await product.steerImage('shot.png', 'Check the header.');
          await product.steerImage('shot.png', 'Check the footer.');
        } finally {
          await workspace.write('gate.txt', '');
        }
        await product.waitIdle();
        await product.expectReply('I have both notes.');
        const requests = model.requests('main');
        expect(requests).toHaveLength(2);
        expect(requests[1]?.userTextsSinceReply).toEqual([
          expect.stringContaining('Check the header.'),
          expect.stringContaining('Check the footer.'),
        ]);
        expect(userImages(requests[1]!)).toHaveLength(2);
      },
    },
    'steers the pasted image into the turn that is still writing': {
      ...SETUP,
      run: async ({ product, model }) => {
        model.script(held('drafting', say(['Drafting the ', 'page now.']), 1), say('A red square.'));
        await product.send('Draft the page.');
        await model.hold('drafting').reached();
        await product.steerImage('shot.png', 'Use this picture.');
        await product.waitIdle();
        const requests = model.requests('main');
        expect(requests.map((request) => request.state)).toEqual(['aborted', 'finished']);
        expect(userImages(requests[1]!)).toHaveLength(1);
        await product.expectReply('A red square.');
      },
    },
  },
  negative: {
    'fails when no turn runs': {
      ...SETUP,
      run: async ({ product, model }) => {
        model.script(say('Nothing runs now.'));
        await product.send('Say one line.');
        await product.waitIdle();
        await expect(product.steerImage('shot.png', 'Use this picture.')).rejects.toThrow('steerImage()');
        expect(model.requests('main')).toHaveLength(1);
        await product.expectReply('Nothing runs now.');
      },
    },
  },
});
