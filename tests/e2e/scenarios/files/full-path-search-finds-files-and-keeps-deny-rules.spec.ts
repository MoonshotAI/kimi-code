import { glob, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const DENIAL = 'Tool "Glob" was denied by permission rule. Reason: Private notes stay private.';

scenario(
  'finds files when the model searches by the full path of the project, and still refuses the folder a rule protects',
  {
    ripgrep: true,
    workspace: { 'plans/north/release.txt': 'stage: ready\n', 'plans/release.txt': 'stage: draft\n', 'private/release.txt': 'stage: secret\n' },
    config: { extra: { permission: { rules: [{ decision: 'deny', pattern: 'Glob(private/**)', reason: 'Private notes stay private.' }] } } },
  },
  async ({ product, model, workspace }) => {
    const folder = (name: string) => workspace.path(name).replaceAll('\\', '/');
    model.script(
      glob({ pattern: `${folder('plans')}/**/*.txt` }),
      glob({ pattern: './plans/*.txt' }),
      glob({ pattern: `${folder('private')}/**` }),
      glob({ pattern: './private/**' }),
      say('Two plans, and the private notes are off limits.'),
    );
    await product.send('Which release plans are there?');
    await product.waitIdle();
    await product.expectReply('Two plans, and the private notes are off limits.');

    const results = model.requests('main').at(-1)!.view.messages.filter((message) => message.role === 'tool').map((message) => message.text.replaceAll('\\', '/'));
    expect(results, '四次搜索各返回一次结果').toHaveLength(4);
    const [byFullPath, byDot, ...refused] = results;
    expect(byFullPath, '按完整路径找到各层的计划').toContain('plans/north/release.txt');
    expect(byFullPath, '按完整路径找到顶层的计划').toContain('plans/release.txt');
    expect(byDot, '以 ./ 开头只找这一层').toContain('plans/release.txt');
    expect(byDot, '以 ./ 开头不找下一层').not.toContain('north');
    for (const result of refused) {
      expect(result, '换一种写法仍被规则拒绝').toContain(DENIAL);
      expect(result, '拒绝时不透露文件名').not.toContain('release.txt');
    }
  },
);
