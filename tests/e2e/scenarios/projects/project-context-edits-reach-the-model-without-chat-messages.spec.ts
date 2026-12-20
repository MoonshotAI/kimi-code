import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'edits project instructions, memory, and files directly in ProjectPanel without sending chat messages',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Projects Hub and the Project side panel exist only in Desktop and Web.',
  },
  async ({ product, model }) => {
    await product.createBetaProject({
      name: 'Nova Atlas',
      description: 'Architecture synthesis',
      instructions: 'Use metric units in every answer.',
    });

    model.script(say('Acknowledged metric units.'), say('Acknowledged updated guidelines and files.'));
    await product.send('Confirm the initial project guidelines.');
    await product.expectReply('Acknowledged metric units.');

    const firstReq = model.requests('main')[0];
    expect(firstReq?.rawBody, '首次请求带入新建项目时填写的指令').toContain('Use metric units in every answer.');
    const tools = firstReq?.view.tools.map((tool) => tool.name) ?? [];
    expect(tools, 'Project 会话不提供 TodoList 工具').not.toContain('TodoList');
    expect(tools, 'Project 会话不提供 AgentSwarm 工具').not.toContain('AgentSwarm');
    expect(tools, 'Project 会话不提供 CreateGoal 工具').not.toContain('CreateGoal');

    const countBeforeEdits = model.requests('main').length;
    await product.editProjectPanel({
      instructions: 'Include a checklist at the end.',
      memory: { file: 'MEMORY.md', content: '# Index\n- decisions.md: Release criteria\n' },
      textFile: { name: 'brief.md', content: 'Ship beta after E2E passes.' },
    });
    await product.editProjectPanel({
      memory: { file: 'decisions.md', content: 'Direct REST edits without manual refresh buttons.' },
    });
    expect(model.requests('main').length, '右侧面板直接编辑不向 Coordinator 发送任何对话消息').toBe(countBeforeEdits);

    await product.send('Confirm the latest project context.');
    await product.expectReply('Acknowledged updated guidelines and files.');

    const secondReq = model.requests('main')[1];
    expect(secondReq?.rawBody, '下一次请求通过增量提醒同步修改后的项目指令').toContain('Include a checklist at the end.');
    expect(secondReq?.rawBody, '下一次请求带入更新后的 MEMORY.md 与主题记忆文件').toContain('decisions.md');
    expect(secondReq?.rawBody, '下一次请求带入右侧面板新增的文本文件').toContain('brief.md');
  },
);
