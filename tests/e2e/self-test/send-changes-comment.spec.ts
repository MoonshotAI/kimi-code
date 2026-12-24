import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('sendChangesComment', {
  positive: {
    'sends the comment with the message': {
      git: {},
      workspace: { 'README.md': '# Demo\nOld intro line.\n' },
      run: async ({ product, model, workspace }) => {
        model.script(say('Ready.'), say('Noted.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await workspace.write('README.md', '# Demo\nNew intro line.\nSecond line.\n');
        await product.expectGitChanges({ 'README.md': { status: 'modified', added: ['New intro line.', 'Second line.'], removed: ['Old intro line.'] } });
        await product.startChangesComment('README.md', { from: 'New intro line.', to: 'Second line.' }, 'Too short');
        await product.sendChangesComment('Please fix.');
        await product.waitIdle();
        await product.expectReply('Noted.');
        expect(model.requests('main')[1]?.userTextsSinceReply.join('\n'), '评论和两行代码都交给了模型').toContain('> New intro line.\n> Second line.');
      },
    },
  },
  negative: {
    'fails when no comment is open': {
      git: {},
      workspace: { 'README.md': '# Demo\nOld intro line.\n' },
      run: async ({ product, model, workspace }) => {
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await workspace.write('README.md', '# Demo\nNew intro line.\nSecond line.\n');
        await product.expectGitChanges({ 'README.md': { status: 'modified', added: ['New intro line.', 'Second line.'], removed: ['Old intro line.'] } });
        await expect(product.sendChangesComment('Please fix.')).rejects.toThrow('found no comment to send');
      },
    },
  },
});
