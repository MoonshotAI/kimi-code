import { edit, read, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const SCRIPT = [
  'set -e',
  "kimi -p 'Bump the version.' --output-format stream-json > bump.jsonl",
  `id=$(sed -n 's/.*"type":"session.resume_hint","session_id":"\\([^"]*\\)".*/\\1/p' bump.jsonl)`,
  'rm bump.jsonl',
  `kimi -p 'Unrelated question.' > unrelated.txt`,
  `kimi -S "$id" -p 'Write the commit message.' > message.txt`,
  'echo script finished',
  '',
].join('\n');

scenario(
  'a script takes the session ID from the JSON output and goes on with that session, not with the latest one',
  { onlyOn: ['print'], reason: 'Only kimi -p is called from scripts.', workspace: { 'release.sh': SCRIPT, 'version.txt': '1.0.0\n' } },
  async ({ product, model, workspace }) => {
    model.script(
      read('version.txt'),
      edit({ path: 'version.txt', old_string: '1.0.0', new_string: '1.1.0' }),
      say('Bumped to 1.1.0.'),
      say('Nothing to do with the release.'),
      say('chore: release 1.1.0'),
    );

    await product.typeCommand('bash release.sh', { newSessions: 2, continues: true });
    await product.expectExitCode(0);
    await product.expectOnTerminal('script finished');

    await workspace.expectFile('version.txt', '1.1.0\n');
    await workspace.expectFile('unrelated.txt', '• Nothing to do with the release.\n\n');
    await workspace.expectFile('message.txt', '• chore: release 1.1.0\n\n');
    const last = model.requests('main').at(-1)!;
    expect(last.texts('assistant'), '接上的是改版本号的那段对话').toContain('Bumped to 1.1.0.');
    expect(last.texts('user').join('\n'), '最近那段无关的对话没有混进来').not.toContain('Unrelated question.');
  },
);
