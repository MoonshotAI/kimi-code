import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('expectModes', {
  positive: {
    'reads every mode in the order the status line shows them, and none once they are off': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.expectModes([]);
        await product.setPermissionMode('yolo');
        await product.expectModes(['yolo']);
        await product.setPlanMode('on');
        await product.expectModes(['yolo', 'plan']);
        await product.setPlanMode('off');
        await product.setSwarmMode('on');
        await product.expectModes(['yolo', 'swarm']);
        await product.setSwarmMode('off');
        await product.setPermissionMode('manual');
        await product.expectModes([]);
        await product.send('Are you ready?');
        await product.waitIdle();
        await product.expectReply('Ready.');
      },
    },
  },
  negative: {
    'fails when a mode it expects is off': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.setPlanMode('on');
        await expect(product.expectModes(['auto', 'plan'])).rejects.toThrow('expected "Never Ask", "plan", but the footer shows "plan"');
        await product.send('Are you ready?');
        await product.waitIdle();
        await product.expectReply('Ready.');
      },
    },
    'fails when a mode is on that it does not expect, even when the conversation names no mode': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.setPermissionMode('auto');
        await product.send('Are you ready?');
        await product.waitIdle();
        await product.expectReply('Ready.');
        await expect(product.expectModes([])).rejects.toThrow('expected no mode, but the footer shows "Never Ask"');
      },
    },
  },
});
