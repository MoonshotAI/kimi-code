import { edit, read, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const path = 'release.txt';
const original = '\uFEFFstage: draft\r\nday: Monday\r\nowner: docs\r\n';
const updated = '\uFEFFstage: ready\r\nday: Friday\r\nowner: docs\r\n';

scenario(
  'edits a UTF-8 BOM file through the LF read view and keeps its CRLF bytes and conversation across a restart',
  { workspace: { [path]: original } },
  async ({ product, model, workspace }) => {
    const prompt = 'Read release.txt and update the first two lines for the launch.';
    const reply = 'Updated the release schedule.';
    const followUp = 'Read the same file again. When is the release?';
    model.script(
      read(path),
      edit({ path, old_string: 'stage: draft\nday: Monday', new_string: 'stage: ready\nday: Friday' }),
      say(reply),
      read(path),
      say('The release is on Friday.'),
    );

    await product.send(prompt);
    await product.expectApproval({ name: 'Edit', target: path });
    await workspace.expectFile(path, original);
    await product.approve();
    await product.waitIdle();
    await product.expectTool({ name: 'Edit', target: path, status: 'done' });
    await product.expectReply(reply);
    await workspace.expectFile(path, updated);
    expect(model.requests('main')[1]?.texts('tool').at(-1), '模型读到两行 LF 文本，能跨行精确匹配').toContain('stage: draft\n2\tday: Monday');

    await product.restart();
    await product.expectTranscript(prompt);
    await product.expectReply(reply);
    await product.expectTool({ name: 'Edit', target: path, status: 'done' });
    await workspace.expectFile(path, updated);
    expect(model.requests('main'), '重开仅回放历史，没有重新执行编辑').toHaveLength(3);

    await product.send(followUp);
    await product.waitIdle();
    await product.expectReply('The release is on Friday.');
    const requests = model.requests('main');
    expect(requests, '追问只增加读文件请求和结果回传').toHaveLength(5);
    expect(requests[3]?.texts('user'), '重开后的模型请求保留最初的编辑要求').toContain(prompt);
    expect(requests[3]?.texts('assistant'), '追问仍在刚才完成编辑的会话里').toContain(reply);
    expect(requests[3]?.userTextsSinceReply, '追问只发一次').toEqual([followUp]);
    expect(requests[4]?.texts('tool').at(-1), '重读得到编辑后的两行和未改动的第三行').toContain('stage: ready\n2\tday: Friday\n3\towner: docs');
    await workspace.expectFile(path, updated);
  },
);
