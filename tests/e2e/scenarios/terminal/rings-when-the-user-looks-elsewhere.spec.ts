import { bash, held, say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

const COMMAND = "printf 'shipped\\n' > shipped.txt";

scenario(
  'rings the terminal when a turn ends or needs an approval while the user is in another window, also in a session started later, and stays quiet while the user watches',
  { except: { desktop: 'Only the terminal UI notifies through the bell of the terminal.', web: 'Only the terminal UI notifies through the bell of the terminal.', acp: 'The editor decides how to notify its user.' } },
  async ({ product, model, workspace }) => {
    model.script(
      held('first', say(['Checked the ', 'release.']), 1),
      held('asking', bash(COMMAND)),
      held('shipping', say(['Shipped the ', 'release.']), 1),
      say('You were watching.'),
    );

    await product.send('Check the release.');
    await model.hold('first').reached();
    await product.lookAway();
    model.hold('first').release();
    await product.waitIdle();
    await product.expectNotifications(1);
    await product.lookBack();

    await product.newSession();
    await product.send('Ship the release.');
    await model.hold('asking').reached();
    await product.lookAway();
    model.hold('asking').release();
    await product.expectApproval({ name: 'Bash', target: COMMAND });
    await product.expectNotifications(1);
    await product.lookBack();
    await product.approve();
    await model.hold('shipping').reached();
    await product.lookAway();
    model.hold('shipping').release();
    await product.waitIdle();
    await product.expectNotifications(1);
    await workspace.expectFile('shipped.txt', 'shipped\n');

    await product.lookBack();
    await product.send('Am I watching?');
    await product.waitIdle();
    await product.expectReply('You were watching.');
    await product.expectNotifications(0);
  },
);
