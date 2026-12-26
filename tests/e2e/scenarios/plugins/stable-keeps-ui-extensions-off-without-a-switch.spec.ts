import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

scenario(
  'keeps UI extensions off in a stable build and offers no switch for them, also when the user turned them on in an earlier version',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'UI extensions draw pages and panels in the app window; the terminal UI and an editor over ACP have no place for them.',
    releaseChannel: 'stable',
    config: { extra: { experimental: { cli: { ui_plugins: true }, desktop: { ui_plugins: true } } } },
  },
  async ({ product, model }) => {
    model.script(say('Hello from the stable build.'));

    await product.send('Say hello.');
    await product.waitIdle();
    await product.expectReply('Hello from the stable build.');
    await product.expectUiExtensions('off');
  },
);
