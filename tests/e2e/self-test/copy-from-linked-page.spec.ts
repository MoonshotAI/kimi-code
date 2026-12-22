import { say } from '@moonshot-ai/testkit/model';

import { expect, localPageUrl, selfTest } from '../support/scenario';

const page = (click: string): string => `<!doctype html><meta charset="utf-8"><title>Copy check</title><button>Copy</button><script>const button = document.querySelector('button'); button.addEventListener('click', () => { ${click} });</script>`;

const options = (click: string) => ({ clipboard: true as const, localPages: true as const, workspace: { 'copy.html': page(click) } });

selfTest('copyFromLinkedPage', {
  positive: {
    'opens the linked page, presses the button and reads the copied text': {
      ...options(`const area = document.createElement('textarea'); area.value = 'blue'; document.body.append(area); area.select(); document.execCommand('copy');`),
      run: async ({ product, model, workspace }) => {
        model.script(say(`Open [the copy page](${localPageUrl(workspace.path('copy.html'))}).`));
        await product.send('Link the copy page.');
        await product.waitIdle();
        await product.expectReply('Open the copy page.');
        await product.copyFromLinkedPage('the copy page', 'Copy', 'blue');
      },
    },
    'keeps pasting while the clipboard is still empty after the button press': {
      ...options(`navigator.clipboard.writeText('').then(() => setTimeout(() => navigator.clipboard.writeText('blue'), 1500));`),
      run: async ({ product, model, workspace }) => {
        model.script(say(`Open [the copy page](${localPageUrl(workspace.path('copy.html'))}).`));
        await product.send('Link the copy page.');
        await product.waitIdle();
        await product.expectReply('Open the copy page.');
        await product.copyFromLinkedPage('the copy page', 'Copy', 'blue');
      },
    },
  },
  negative: {
    'fails when the page says it copied but the clipboard is unchanged': {
      ...options(`button.textContent = 'Copied';`),
      run: async ({ product, model, workspace }) => {
        model.script(say(`Open [the copy page](${localPageUrl(workspace.path('copy.html'))}).`));
        await product.send('Link the copy page.');
        await product.waitIdle();
        await product.expectReply('Open the copy page.');
        await expect(product.copyFromLinkedPage('the copy page', 'Copy', 'blue')).rejects.toThrow('pasting gives "copied before the page was opened"');
      },
    },
  },
});
