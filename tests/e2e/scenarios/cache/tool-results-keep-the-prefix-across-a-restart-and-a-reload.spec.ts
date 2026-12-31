import { agent, askUserQuestion, bash, batch, edit, glob, grep, read, say, todoList, write, type PromptCacheEntry } from '@moonshot-ai/testkit/model';

import { approveRepositoryEdit, expect, scenario } from '../../support/scenario';

const DATABASE = { question: 'Which database should we use?', header: 'Database', options: [{ label: 'Postgres' }, { label: 'SQLite' }], multi_select: false };
const DEPLOY = { question: 'Should we deploy today?', header: 'Deploy', options: [{ label: 'Yes' }, { label: 'No' }], multi_select: false };

function lastTwoMainRequestsShareTheirPrefix(entries: readonly PromptCacheEntry[]): void {
  const main = entries.filter((entry) => entry.role === 'main' && !entry.rejected);
  const [before, after] = main.slice(-2);
  expect(after?.baseline, '重建工具历史后，接续重建前最后一次主通道请求').toBe(before?.request);
  expect(after?.break, '重建工具历史后，没有打断提示词缓存').toBeUndefined();
  expect(after?.reusedTokens, '重建工具历史后，完整复用重建前的缓存前缀').toBeGreaterThanOrEqual(before?.totalTokens ?? Number.POSITIVE_INFINITY);
}

scenario(
  'keeps the prompt cache prefix when the session restarts after tools of many kinds returned their results',
  { workspace: { 'notes.txt': 'alpha\n' } },
  async ({ product, model, workspace }) => {
    model.script(
      bash('exit 3'),
      write({ path: 'out.txt', content: 'written\n' }),
      edit({ path: 'notes.txt', old_string: 'alpha', new_string: 'beta' }),
      bash('touch refused.txt'),
      read('missing.txt'),
      grep('beta'),
      glob('*.txt'),
      todoList([{ title: 'step one', status: 'in_progress' }, { title: 'step two', status: 'pending' }]),
      askUserQuestion({ questions: [DATABASE] }),
      askUserQuestion({ questions: [DEPLOY] }),
      agent({ prompt: 'Say hello.', description: 'say hello' }),
      say('Done with the batch.'),
    );
    model.lane('subagent').script(say('Hello from the helper.'));
    await product.send('Run the batch.');
    await product.approve();
    await approveRepositoryEdit(product, { name: 'Write', target: 'out.txt' });
    await approveRepositoryEdit(product, { name: 'Edit', target: 'notes.txt' });
    await product.reject();
    await product.answer('SQLite');
    await product.dismissQuestion();
    await product.waitIdle();
    await product.expectReply('Done with the batch.');
    await workspace.expectFile('out.txt', 'written\n');
    await workspace.expectFile('notes.txt', 'beta\n');
    await workspace.expectMissing('refused.txt');

    await product.restart();
    model.script(say('Still here after the restart.'));
    await product.send('Continue after the restart.');
    await product.waitIdle();
    await product.expectReply('Still here after the restart.');

    const tools = model.requests('main').at(-1)?.texts('tool').join('\n') ?? '';
    expect(tools, '重启后，模型仍收到 out.txt 写入成功的结果').toContain('Wrote 8 bytes to out.txt');
    expect(tools, '重启后，模型仍收到 notes.txt 修改成功的结果').toContain('Replaced 1 occurrence in notes.txt');
    expect(tools, '重启后，模型仍收到子 agent 的回答').toContain('Hello from the helper.');
    lastTwoMainRequestsShareTheirPrefix(model.promptCache());
  },
);

scenario(
  'keeps the system prompt, the tool list and the prompt cache prefix when the user reloads the session after the model wrote and edited files',
  {
    except: { acp: 'ACP has no request to reload a session, and kimi acp does not offer /reload to the editor.' },
    workspace: { 'notes.txt': 'alpha\n' },
  },
  async ({ product, model, workspace }) => {
    model.script(write({ path: 'out.txt', content: 'written\n' }), edit({ path: 'notes.txt', old_string: 'alpha', new_string: 'beta' }), say('Wrote and edited.'));
    await product.send('Write out.txt and edit notes.txt.');
    await approveRepositoryEdit(product, { name: 'Write', target: 'out.txt' });
    await approveRepositoryEdit(product, { name: 'Edit', target: 'notes.txt' });
    await product.waitIdle();
    await product.expectReply('Wrote and edited.');
    await workspace.expectFile('out.txt', 'written\n');
    await workspace.expectFile('notes.txt', 'beta\n');

    await product.reload();
    model.script(say('Still here after the reload.'));
    await product.send('Continue after the reload.');
    await product.waitIdle();
    await product.expectReply('Still here after the reload.');

    const requests = model.requests('main');
    expect(requests, '重新加载没有重发，写入、修改、回答和追问共四次主通道请求').toHaveLength(4);
    expect(requests[3]?.texts('tool').join('\n'), '重新加载后，模型仍收到 out.txt 写入成功的结果').toContain('Wrote 8 bytes to out.txt');
    expect(requests[3]?.view.system, '配置未变时，重新加载不改系统提示词').toEqual(requests[2]?.view.system);
    expect(requests[3]?.tools, '配置未变时，重新加载不改工具列表').toEqual(requests[2]?.tools);
    lastTwoMainRequestsShareTheirPrefix(model.promptCache());
  },
);

scenario(
  'keeps the prompt cache prefix when the session restarts after the user stopped a turn whose command waited for approval',
  { except: { tui: 'The terminal UI cannot stop a turn while an approval is pending: Esc, Ctrl+C and Ctrl+D answer the approval panel.' } },
  async ({ product, model, workspace }) => {
    model.script(bash('touch never.txt'));
    await product.send('Create never.txt.');
    await product.expectApproval({ name: 'Bash', target: 'touch never.txt' });
    await product.stop();
    await product.waitIdle();
    await workspace.expectMissing('never.txt');

    await product.restart();
    model.script(say('Still here after the restart.'));
    await product.send('Continue after the restart.');
    await product.waitIdle();
    await product.expectReply('Still here after the restart.');

    expect(model.requests('main').at(-1)?.texts('user'), '审批时停止再重启，模型仍收到原来的建文件请求').toContain('Create never.txt.');
    lastTwoMainRequestsShareTheirPrefix(model.promptCache());
  },
);

scenario(
  'keeps the prompt cache prefix when the session restarts after a permission rule denied one call of a parallel batch',
  {
    workspace: { 'notes.txt': 'alpha\n', 'keep.txt': 'kept\n', 'other.txt': 'omega\n' },
    config: { extra: { permission: { rules: [{ decision: 'deny', pattern: 'Bash(rm *)', reason: 'keep.txt stays.' }] } } },
  },
  async ({ product, model, workspace }) => {
    model.script(batch(read('notes.txt'), bash('rm keep.txt'), read('other.txt')), say('Read both, and keep.txt stayed.'));
    await product.send('Read notes.txt and other.txt, and remove keep.txt.');
    await product.waitIdle();
    await product.expectReply('Read both, and keep.txt stayed.');
    await workspace.expectFile('keep.txt', 'kept\n');

    await product.restart();
    model.script(say('Still here after the restart.'));
    await product.send('Continue after the restart.');
    await product.waitIdle();
    await product.expectReply('Still here after the restart.');

    expect(model.requests('main').at(-1)?.texts('tool').join('\n'), '重启后，模型仍收到并行命令被权限规则拒绝的结果').toContain('was denied by permission rule');
    lastTwoMainRequestsShareTheirPrefix(model.promptCache());
  },
);
