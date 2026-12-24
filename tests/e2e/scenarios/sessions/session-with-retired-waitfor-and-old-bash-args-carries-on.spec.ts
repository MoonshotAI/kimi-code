import { bash, call, edit, read, say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

scenario(
  'opens a 2.10.2 session with retired WaitFor and legacy tool arguments, replays its tools, and continues after reopening it from the list',
  {
    releasedSession: '2.10.2',
    workspace: { 'notes.txt': 'edited alpha\nbeta line\n' },
    except: {
      acp: 'ACP session/list only lists sessions whose visibility includes acp, and this KAP-written 2.10.2 session has cli/desktop visibility.',
    },
  },
  async ({ product, model, releasedSession, workspace }) => {
    const probeCommand = "printf '%s%s\\n' ui-payload- from-old-session";

    await product.newSession();
    await product.openSession(releasedSession.title);
    await product.expectReply(releasedSession.lastAnswer);
    await product.expectTool({ name: 'Bash', target: 'ls', status: 'done', output: 'notes.txt' });

    model.script(
      call('WaitFor', { timeout: 30 }),
      bash({ command: probeCommand, timeout: 30 }),
      read('notes.txt'),
      edit({ path: 'notes.txt', old_string: 'edited alpha', new_string: 'continued on old session' }),
      say('Retired WaitFor and file edit finished.'),
    );
    await product.send(releasedSession.continuePrompt);
    await product.waitIdle();
    await product.expectTool({ name: 'Bash', target: probeCommand, status: 'done', output: 'ui-payload-from-old-session' });
    await product.expectTool({ name: 'Read', target: 'notes.txt', status: 'done' });
    await product.expectTool({ name: 'Edit', target: 'notes.txt', status: 'done' });
    await product.expectReply('Retired WaitFor and file edit finished.');
    await workspace.expectFile('notes.txt', 'continued on old session\nbeta line\n');

    await product.newSession();
    await product.openSession(releasedSession.title);
    await product.expectTranscript('Retired WaitFor and file edit finished.');
    await product.expectTranscript(releasedSession.lastAnswer);
    await product.expectTool({ name: 'Bash', target: probeCommand, status: 'done', output: 'ui-payload-from-old-session' });

    model.script(say('Still chatting after reopening.'));
    await product.send('One more message after reopening.');
    await product.waitIdle();
    await product.expectReply('Still chatting after reopening.');
  },
);
