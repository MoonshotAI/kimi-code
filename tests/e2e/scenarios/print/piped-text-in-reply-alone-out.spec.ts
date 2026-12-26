import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const REASON = 'Only kimi -p takes its prompt from a pipe and leaves its answer in a file.';
const RELEASE_NOTES = '第一条：修复了登录页的「重试」按钮。\n\n  - 缩进的一行，带 emoji 🚀 和 "引号"\n第二条：导出支持 CSV。';

scenario('a user pipes a Chinese file into kimi -p and redirects the answer into another file', { onlyOn: ['print'], reason: REASON, workspace: { '更新说明.txt': `${RELEASE_NOTES}\n` } }, async ({ product, model, workspace }) => {
  model.script(say('总结：两处改动。\n1. 登录页\n2. 导出'));

  await product.typeCommand('cat 更新说明.txt | kimi -p --stdin > 总结.txt');
  await product.expectExitCode(0);

  expect(model.requests('main'), '管道里的文字只发给模型一次').toHaveLength(1);
  expect(model.requests('main')[0]!.userTextsSinceReply, '模型收到的就是管道里的原文').toEqual([RELEASE_NOTES]);
  await workspace.expectFile('总结.txt', '• 总结：两处改动。\n  1. 登录页\n  2. 导出\n\n');
  await product.expectOnTerminal('To resume this session: kimi -r session_');
  await product.expectNotOnTerminal('总结：两处改动');
});
