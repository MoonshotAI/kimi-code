import { bash, edit, read, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const instructions = 'Mention the release day in every status update.\n';
const checkScript = "grep -c 'state: ready' status.txt\n";

scenario(
  'works in a folder the user has just trusted: reads a file, edits another once the user saw the change, runs a check, and answers a follow-up from what it did',
  {
    outsideGit: 'The user sees the change before it is made only when an edit asks.',
    except: { acp: 'kimi acp never asks whether to trust the folder an editor opens; read-and-edit walks an editor through the same work.' },
    workspace: { 'AGENTS.md': instructions, 'check.sh': checkScript, 'notes.txt': 'release: friday\n', 'status.txt': 'state: draft\nowner: ops\n' },
    workspaceTrust: 'trust',
  },
  async ({ product, model, workspace }) => {
    const ask = 'Read notes.txt, mark status.txt as ready, and check it.';
    const check = 'sh check.sh';
    const followUp = 'What did you change, and when is the release?';
    const done = 'status.txt is ready for the friday release.';
    const answer = 'I changed state: draft to state: ready in status.txt; the release is on friday.';
    model.script(
      read('notes.txt'),
      edit({ path: 'status.txt', old_string: 'state: draft', new_string: 'state: ready' }),
      bash(check),
      say(done),
      say(answer),
    );

    await product.send(ask);
    await product.expectApproval({ name: 'Edit', target: 'status.txt', added: ['state: ready'], removed: ['state: draft'] });
    await workspace.expectFile('status.txt', 'state: draft\nowner: ops\n');
    await product.approve();
    await product.expectApproval({ name: 'Bash', target: check });
    await product.approve();
    await product.waitIdle();

    await product.expectTool({ name: 'Read', target: 'notes.txt', status: 'done' });
    await product.expectTool({ name: 'Edit', target: 'status.txt', status: 'done' });
    await product.expectTool({ name: 'Bash', target: check, status: 'done', output: '1' });
    await product.expectReply(done);
    await workspace.expectFile('status.txt', 'state: ready\nowner: ops\n');

    await product.send(followUp);
    await product.waitIdle();
    await product.expectReply(answer);

    const requests = model.requests('main');
    expect(requests, '读改检查与追问按顺序完成，无额外请求').toHaveLength(5);
    expect(requests[0]?.remindersSinceReply.join('\n'), '信任文件夹后项目说明随首条问题交给模型').toContain(instructions.trim());
    expect(requests[1]?.texts('tool').join('\n'), '模型收到 notes.txt 中的发布日期').toContain('release: friday');
    expect(requests[2]?.texts('tool').join('\n'), '批准后模型收到 status.txt 的编辑结果').toContain('Replaced 1 occurrence in status.txt');
    expect(requests[3]?.texts('tool').join('\n'), '模型收到检查脚本输出的一行计数').toMatch(/(^|\n)1(\n|$)/);
    expect(requests[4]?.firstUserText, '追问时模型仍保留最初的读改要求').toBe(ask);
    expect(requests[4]?.userTextsSinceReply, '追问作为原回答之后的新用户消息发出').toEqual([followUp]);
    expect(requests[4]?.texts('assistant').join('\n'), '追问时模型仍收到上一轮完成的回复').toContain(done);
  },
);
