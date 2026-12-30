import { call, held, say, write } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'an ordinary session beside a project with a working thread keeps its own tools, panel and place in the sidebar',
  { onlyOn: ['desktop', 'web'], reason: 'Projects exist only in the app.', git: {}, workspace: { 'README.md': '# Atlas\n' } },
  async ({ product, model, workspace }) => {
    model.scriptFor('Check every route.', held('routes', say('All nine routes answer.')));
    model.script(
      say('The folder is ready.'),
      call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }),
      say('One thread is on it.'),
      write({ path: 'notes.md', content: 'Plain notes.\n' }),
      say('The notes are written.'),
      say('Noted in the project.'),
      say('Still an ordinary session.'),
    );
    await product.send('Tidy the folder');
    await product.expectReply('The folder is ready.');

    await product.startProject('Atlas Reader');
    await product.send('Check the routes.');
    await product.expectReply('One thread is on it.');
    await model.hold('routes').reached();

    await product.openSession('Tidy the folder');
    await product.expectReply('The folder is ready.');
    await product.expectPanelTabs([]);
    await product.send('Write the notes.');
    await product.expectReply('The notes are written.');
    await product.expectGitChanges({ 'notes.md': { status: 'added', added: ['Plain notes.'] } });
    await workspace.expectFile('notes.md', 'Plain notes.\n');
    const plain = model.requests('main').findLast((request) => request.texts('user').join('\n').includes('Write the notes.'));
    const tools = plain?.view.tools.map((tool) => tool.name) ?? [];
    expect(tools, '普通会话没有项目工具').not.toContain('ThreadCreate');
    expect(tools, '普通会话保留自己的工具').toContain('TodoList');
    expect(plain?.rawBody, '普通会话不知道项目').not.toContain('project_context');
    await product.expectSessions(['Tidy the folder']);
    await product.expectProjects(['Atlas Reader']);

    await product.openProject('Atlas Reader');
    model.hold('routes').release();
    await product.expectProjectLine('All nine routes answer.');
    await product.expectReply('Noted in the project.');
    await product.openSession('Tidy the folder');
    await product.send('Are you still ordinary?');
    await product.expectReply('Still an ordinary session.');
  },
);
