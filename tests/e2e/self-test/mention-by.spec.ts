import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const FILES = { 'src/addUser.ts': 'export const role = "member";\n', 'src/removeUser.ts': 'export const role = "none";\n' };

selfTest('mentionBy', {
  positive: {
    'picks a file from the @ menu after typing only a few letters of its name': {
      workspace: FILES,
      run: async ({ product, model }) => {
        model.script(say('Ready.'), say('Reviewed.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await product.mentionBy('remove', 'src/removeUser.ts', 'Review it.');
        await product.waitIdle();
        await product.expectReply('Reviewed.');
        const sent = model.requests('main')[1]?.userTextsSinceReply.join('\n') ?? '';
        expect(sent).toContain('src/removeUser.ts');
        expect(sent).not.toContain('addUser.ts');
      },
    },
  },
  negative: {
    'fails when the letters do not lead to the file, and refuses letters with a space': {
      workspace: FILES,
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await expect(product.mentionBy('add user', 'src/addUser.ts', 'Review it.')).rejects.toThrow('without spaces');
        await expect(product.mentionBy('remove', 'src/addUser.ts', 'Review it.')).rejects.toThrow(/does not offer "src\/addUser\.ts"|the @ menu to offer "src\/addUser\.ts"/);
        expect(model.requests('main')).toHaveLength(1);
        await product.expectReply('Ready.');
      },
    },
  },
});
