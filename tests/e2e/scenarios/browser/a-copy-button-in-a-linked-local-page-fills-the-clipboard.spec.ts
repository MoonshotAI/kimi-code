import { say } from '@moonshot-ai/testkit/model';

import { expect, localPageUrl, scenario } from '../../support/scenario';

const REPORT = `<!doctype html>
<meta charset="utf-8">
<title>Release notes</title>
<button>Copy summary</button>
<script>
  const button = document.querySelector('button');
  button.addEventListener('click', () => navigator.clipboard.writeText('Shipped the Juniper fix.').then(() => { button.textContent = 'Copied'; }));
</script>
`;

scenario(
  'puts the text on the clipboard when the user presses a copy button in a local page the agent linked',
  { onlyOn: ['desktop'], reason: 'Only the Desktop app opens local HTML pages in a built-in browser.', clipboard: true, localPages: true, workspace: { 'notes.html': REPORT } },
  async ({ product, model, workspace }) => {
    model.script(say(`I put the summary on [the release page](${localPageUrl(workspace.path('notes.html'))}).`));
    await product.send('Make a page I can copy the release summary from.');
    await product.waitIdle();
    await product.expectReply('I put the summary on the release page.');
    await product.copyFromLinkedPage('the release page', 'Copy summary', 'Shipped the Juniper fix.');
    expect(await workspace.read('notes.html'), '打开和复制没有改动页面文件').toBe(REPORT);
  },
);
