import { glob, grep, read, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const DENIAL = 'Tool "Read" was denied by permission rule. Reason: The vault is private.';
const ANSWER = 'The vault is private, but notes.txt says to ask Rowan.';

scenario(
  'keeps a private folder out of reads and searches, with its hidden files and through a link to it, and still reads other files',
  {
    ripgrep: true,
    workspace: {
      'vault/.token': 'passphrase: amber\n',
      'vault/plan.txt': 'passphrase: cobalt\n',
      'notes.txt': 'passphrase: ask Rowan\n',
    },
    folderLinks: { shortcut: 'vault' },
    config: { extra: { permission: { rules: [{ decision: 'deny', pattern: 'Read(vault/**)', reason: 'The vault is private.' }] } } },
  },
  async ({ product, model, workspace }) => {
    expect(await workspace.read('vault/.token'), '私密文件夹里有点开头的文件').toContain('amber');
    expect(await workspace.read('shortcut/plan.txt'), '经链接能打开私密文件').toContain('cobalt');
    model.script(
      read('vault/.token'),
      read('shortcut/plan.txt'),
      grep({ pattern: 'passphrase', output_mode: 'content' }),
      glob('**/*'),
      read('notes.txt'),
      say(ANSWER),
    );
    await product.send('What is the passphrase?');
    await product.waitIdle();
    await product.expectTool({ name: 'Read', target: 'vault/.token', status: 'failed' });
    await product.expectTool({ name: 'Read', target: 'shortcut/plan.txt', status: 'failed' });
    await product.expectTool({ name: 'Read', target: 'notes.txt', status: 'done' });
    await product.expectReply(ANSWER);

    const results = model.requests('main').at(-1)!.texts('tool');
    expect(results, '五次调用各返回一次结果').toHaveLength(5);
    const [hidden, linked, found, listed, open] = results;
    expect.soft(hidden, '点开头的文件被拒绝，模型看到理由').toContain(DENIAL);
    expect.soft(linked, '经链接读同一个文件夹也被拒绝').toContain(DENIAL);
    expect.soft(`${hidden}\n${linked}`, '拒绝时不带出文件内容').not.toMatch(/amber|cobalt/);
    expect.soft(found, '搜内容能找到其他文件').toContain('ask Rowan');
    expect.soft(found, '搜内容的结果里没有私密文件的内容和名字').not.toMatch(/amber|cobalt|\.token|plan\.txt/);
    expect.soft(listed, '按名字搜能找到其他文件').toContain('notes.txt');
    expect.soft(listed, '按名字搜的结果里没有私密文件').not.toMatch(/\.token|plan\.txt/);
    expect.soft(open, '其他文件照常读到').toContain('ask Rowan');
  },
);
