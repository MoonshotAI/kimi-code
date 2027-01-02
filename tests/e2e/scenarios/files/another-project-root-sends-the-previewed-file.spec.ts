import { read, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const FILE = 'docs/book.txt';
const LOCAL = 'The east route stops at Elm.';
const IMPORTED = 'The west route stops at Oak.';

function linkedFile(prompt: string): string | undefined {
  const path = /\[book\.txt\]\(([^)]+)\)/.exec(prompt)?.[1];
  return path === undefined ? undefined : decodeURIComponent(path).replace(/^\/([A-Za-z]:)/, '$1');
}

scenario(
  'switches file tree roots after importing a directory and sends the previewed file, not its namesake',
  {
    onlyOn: ['web', 'desktop'],
    reason: 'Only these windows have a project editor and a Files panel with a root selector.',
    workspace: { [FILE]: LOCAL },
    outsideFiles: { [FILE]: IMPORTED },
  },
  async ({ product, model, workspace, outsideFile }) => {
    const selected = outsideFile(FILE);
    const root = selected.slice(0, -FILE.length - 1);
    const config = `[workspace]\nadditional_dir = [${JSON.stringify(root)}]\n`;
    const question = 'Which stop is in this file?';
    model.script(
      say('Ready to check routes.'),
      (request) => read(linkedFile(request.userTextsSinceReply.join('\n')) ?? 'missing-mention.txt'),
      say('The second route is open.'),
    );
    await product.send('Plan the journey.');
    await product.waitIdle();
    await workspace.write('.kimi-code/local.toml', config);
    await product.importProjectDirectory(root);
    await product.restart();
    await product.expectReply('Ready to check routes.');
    await product.previewTreeFile(FILE, LOCAL);
    await product.previewTreeFile(FILE, IMPORTED, root);
    await product.reopenFilesPanel(IMPORTED);
    await product.sendTreeFile(FILE, question);
    await product.waitIdle();
    await product.expectReply('The second route is open.');

    const requests = model.requests('main');
    expect(requests, '重启、切根和打开面板均未额外发送消息，读取后只回传一次结果').toHaveLength(3);
    const sent = requests[1]!.userTextsSinceReply.join('\n');
    expect(sent, '模型收到用户对所选文件的提问').toContain(question);
    expect(sent.match(/\[book\.txt\]\(/g), '用户只添加一次文件，模型收到一个文件引用').toHaveLength(1);
    expect(linkedFile(sent)?.replaceAll('\\', '/'), '模型收到所选根目录下的完整文件路径').toBe(selected.replaceAll('\\', '/'));
    const result = requests[2]!.texts('tool').join('\n');
    expect(result, '按实际收到的链接读取了预览中的正文').toContain(IMPORTED);
    expect(result, '读取结果没有混入原目录中的同名文件').not.toContain(LOCAL);
    await workspace.expectFile(FILE, LOCAL);
    await workspace.expectFile('.kimi-code/local.toml', config);
  },
);
