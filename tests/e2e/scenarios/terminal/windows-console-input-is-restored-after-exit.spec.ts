import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'returns the original Windows console input mode to the shell after a conversation and /exit',
  {
    onlyOn: ['tui'],
    reason: 'The terminal UI owns the console while the user is chatting.',
    exceptPlatforms: { linux: 'Linux uses POSIX terminal modes.', darwin: 'macOS uses POSIX terminal modes.' },
    windowsConsole: true,
  },
  async ({ product, model }) => {
    model.script(say('Archive complete.'));
    await product.send('Archive the report.');
    await product.waitIdle();
    await product.expectReply('Archive complete.');
    expect(model.requests('main').map(request => request.firstUserText), '退出前只有一次用户请求').toEqual(['Archive the report.']);
    await product.exit();
    await product.expectWindowsConsoleRestored();
  },
);
