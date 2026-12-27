import { edit, glob, grep, read, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

function matchPaths(text: string): string[] {
  return text.replaceAll('\\', '/').trim().split(/\r?\n/).filter(line => !line.startsWith('Wall time: ')).toSorted();
}

scenario(
  'finds a file by name and content, then reads and edits only that match after restarting',
  {
    ripgrep: true,
    workspace: {
      'plans/north/release.txt': 'stage: ready\nowner: Cedar\n',
      'plans/south/release.txt': 'stage: draft\nowner: Rowan\n',
      'plans/south/release.md': 'stage: draft\nowner: Aspen\n',
      'archive/release.txt': 'stage: draft\nowner: Linden\n',
    },
  },
  async ({ product, model, workspace }) => {
    const find = 'Find the draft release.txt under plans.';
    const followUp = 'Read the match and mark it ready.';
    model.script(
      glob({ pattern: '**/release.txt', path: 'plans' }),
      grep({ pattern: 'stage: draft', glob: 'release.txt', path: 'plans', output_mode: 'files_with_matches' }),
      say('I found a single draft.'),
    );

    await product.send(find);
    await product.waitIdle();
    await product.expectReply('I found a single draft.');
    const before = model.requests('main');
    expect(before, '按文件名查找后再按内容筛选').toHaveLength(3);
    const results = before[2]!.view.messages.filter(message => message.role === 'tool');
    expect(results.map(result => result.callId), '文件名和内容搜索各返回一次结果').toEqual([model.callId(0, 0), model.callId(1, 0)]);
    expect(matchPaths(results[0]!.text), '按文件名只找到目标目录内的两份同名文件').toEqual(['north/release.txt', 'south/release.txt']);
    const matches = matchPaths(results[1]!.text);
    expect(matches, '同时按目录、文件名和正文筛选，只命中南区草稿').toEqual(['plans/south/release.txt']);
    const path = matches[0]!;

    await product.restart();
    await product.expectReply('I found a single draft.');
    model.script(read(path), edit({ path, old_string: 'stage: draft', new_string: 'stage: ready' }), say('Marked the draft ready.'));
    await product.send(followUp);
    await product.expectApproval({ name: 'Edit', target: path });
    await workspace.expectFile(path, 'stage: draft\nowner: Rowan\n');
    await product.approve();
    await product.waitIdle();
    await product.expectReply('Marked the draft ready.');
    await product.expectTool({ name: 'Read', target: path, status: 'done' });
    await product.expectTool({ name: 'Edit', target: path, status: 'done' });

    const requests = model.requests('main');
    expect(requests, '重开不重跑搜索，追问只读取并编辑一次').toHaveLength(6);
    expect(requests[3]!.view.messages.filter(message => message.role === 'tool'), '重开后两个搜索结果的调用标识和内容原样进入追问').toEqual(results);
    expect(requests[3]!.userTextsSinceReply, '接回后只发送当前追问').toEqual([followUp]);
    expect(requests[4]!.texts('tool').at(-1), '模型读到南区文件独有的负责人').toContain('owner: Rowan');
    await workspace.expectFile(path, 'stage: ready\nowner: Rowan\n');
    await workspace.expectFile('plans/north/release.txt', 'stage: ready\nowner: Cedar\n');
    await workspace.expectFile('plans/south/release.md', 'stage: draft\nowner: Aspen\n');
    await workspace.expectFile('archive/release.txt', 'stage: draft\nowner: Linden\n');
  },
);
