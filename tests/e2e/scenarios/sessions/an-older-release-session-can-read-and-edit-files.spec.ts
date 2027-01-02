import { edit, read, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'reopens a published-version session, reads one file and changes another after approval',
  {
    outsideGit: 'The user sees the change before it is made only when an edit asks.',
    releasedSession: '2.9.1', workspace: { 'schedule.txt': 'release day: Friday\n', 'status.txt': 'draft\n' },
  },
  async ({ product, model, releasedSession, workspace }) => {
    const prompt = 'Read the release schedule and mark the release as ready.';
    const reply = 'The Friday release is ready.';
    model.script(
      read('schedule.txt'),
      edit({ path: 'status.txt', old_string: 'draft', new_string: 'ready' }),
      say(reply),
    );

    await product.newSession();
    await product.openSession(releasedSession.title);
    await product.expectTranscript(releasedSession.title);
    await product.expectTranscript(releasedSession.lastAnswer);
    expect(model.requests('main'), '从会话列表重开只回放历史').toHaveLength(0);

    await product.send(prompt);
    await product.expectApproval({ name: 'Edit', target: 'status.txt', added: ['ready'], removed: ['draft'] });
    await workspace.expectFile('status.txt', 'draft\n');
    await product.approve();
    await product.waitIdle();

    await product.expectTool({ name: 'Read', target: 'schedule.txt', status: 'done' });
    await product.expectTool({ name: 'Edit', target: 'status.txt', status: 'done' });
    await product.expectReply(reply);
    await workspace.expectFile('status.txt', 'ready\n');
    const [first, afterRead, afterEdit] = model.requests('main');
    expect(first?.texts('user'), '读文件的请求仍带着真实发布版留下的提问').toContain(releasedSession.title);
    expect(first?.texts('assistant'), '读文件的请求仍带着真实发布版留下的回答').toContain(releasedSession.lastAnswer);
    expect(first?.userTextsSinceReply, '读改要求在重开的会话里成为新的用户消息').toEqual([prompt]);
    expect(afterRead?.texts('tool').join('\n'), '编辑前模型收到读到的日期').toContain('release day: Friday');
    expect(afterEdit?.texts('tool').join('\n'), '批准后模型收到实际编辑的结果').toContain('Replaced 1 occurrence in status.txt');
  },
);
