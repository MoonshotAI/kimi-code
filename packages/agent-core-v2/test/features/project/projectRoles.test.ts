import { cp, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ILogService } from '#/_base/log/log';
import type { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { ErrorCodes } from '#/errors';
import type { WriteProjectRoleInput } from '#/features/project/projectStore';
import { ProjectStoreService } from '#/features/project/projectStoreService';

describe('project roles', () => {
  let homeDir: string;
  let store: ProjectStoreService;
  let projectId: string;
  let rolesDir: string;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-project-roles-'));
    const log = { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() };
    store = new ProjectStoreService(
      { homeDir } as unknown as IBootstrapService,
      log as unknown as ILogService,
    );
    projectId = (await store.create({ name: 'Roles', workspacePath: homeDir })).id;
    rolesDir = store.pathsOf(projectId).rolesDir;
  });

  afterEach(async () => {
    store.dispose();
    await rm(homeDir, { recursive: true, force: true });
  });

  it('gives a new project four roles named after the work', async () => {
    const roles = await store.listRoles(projectId);
    expect(roles.map(({ id, name, icon, color }) => [id, name, icon, color])).toEqual([
      ['implementer', 'Code changes', 'x-code', 'blue'],
      ['reviewer', 'Review', 'x-eye', 'violet'],
      ['researcher', 'Research', 'microscope', 'teal'],
      ['writer', 'Writing', 'pencil', 'pink'],
    ]);
    for (const role of roles) {
      expect(role.whenToUse?.length).toBeGreaterThan(10);
      expect(role.prompt.length).toBeGreaterThan(10);
    }
  });

  it('lists the default roles first, also when renamed, then the others by name', async () => {
    await store.writeRole(projectId, 'implementer', { name: 'Zed' });
    await store.writeRole(projectId, undefined, { name: 'Translator', prompt: 'Translate.' });
    await store.writeRole(projectId, undefined, { name: 'Accountant', prompt: 'Count.' });

    expect((await store.listRoles(projectId)).map((role) => role.name)).toEqual([
      'Zed', 'Review', 'Research', 'Writing', 'Accountant', 'Translator',
    ]);
  });

  it('writes the default roles in Chinese for a Chinese app, with the same ids', async () => {
    const { id } = await store.create({ name: '项目', workspacePath: homeDir, locale: 'zh-CN' });
    const roles = await store.listRoles(id);
    expect(roles.map((role) => role.id).toSorted()).toEqual(['implementer', 'researcher', 'reviewer', 'writer']);
    for (const role of roles) {
      for (const text of [role.name, role.whenToUse, role.prompt]) expect(text).toMatch(/^[\u4E00-\u9FFF]/);
    }
  });

  it('renames a role without changing its id or file', async () => {
    const files = await readdir(rolesDir);
    const result = await store.writeRole(projectId, 'reviewer', { name: 'Second pair of eyes' });
    expect(result).toMatchObject({
      created: false,
      role: { id: 'reviewer', file: 'reviewer.md', name: 'Second pair of eyes', icon: 'x-eye' },
      changes: [{ field: 'name', before: 'Review', after: 'Second pair of eyes' }],
    });
    expect(await readdir(rolesDir)).toEqual(files);
    expect((await store.readRole(projectId, 'reviewer'))?.name).toBe('Second pair of eyes');
    expect((await store.readRole(projectId, 'second pair of EYES'))?.id).toBe('reviewer');
  });

  it('reports each changed field with its value before and after, and nothing when nothing changed', async () => {
    const before = (await store.readRole(projectId, 'writer'))!;
    const { changes } = await store.writeRole(projectId, 'writer', {
      model: 'kimi-k2.5',
      whenToUse: '',
      prompt: `${before.prompt}\nNo jokes.`,
      icon: 'mail',
    });
    expect(changes).toEqual([
      { field: 'whenToUse', before: before.whenToUse },
      { field: 'model', after: 'kimi-k2.5' },
      { field: 'prompt', before: before.prompt, after: `${before.prompt}\nNo jokes.` },
      { field: 'icon', before: 'pencil', after: 'mail' },
    ]);
    const events: unknown[] = [];
    store.onDidChangeProject((event) => events.push(event));
    const { mtimeMs } = await stat(join(rolesDir, 'writer.md'));
    expect((await store.writeRole(projectId, 'writer', { model: 'kimi-k2.5' })).changes).toEqual([]);
    expect((await stat(join(rolesDir, 'writer.md'))).mtimeMs).toBe(mtimeMs);
    expect(events).toEqual([]);
    expect((await store.writeRole(projectId, 'writer', { model: '' })).role).not.toHaveProperty('model');
  });

  it.each([
    ['New', 'new-2'],
    ['Reviewer', 'reviewer-2'],
    ['Code & Docs!', 'code-docs'],
    ['审查员', 'role'],
    ['Crème brûlée', 'creme-brulee'],
  ])('creates "%s" with the id %s', async (name, id) => {
    const result = await store.writeRole(projectId, undefined, { name });
    expect(result).toMatchObject({ created: true, role: { id, name, prompt: '' } });
    expect((await store.listRoles(projectId)).find((role) => role.id === id)?.name).toBe(name);
  });

  it('gives a new role the first icon and color that no other role has', async () => {
    const first = await store.writeRole(projectId, undefined, { name: 'One' });
    const second = await store.writeRole(projectId, undefined, { name: 'Two', color: 'blue' });
    expect(first.role).toMatchObject({ icon: 'terminal', color: 'indigo' });
    expect(second.role).toMatchObject({ icon: 'x-tool', color: 'blue' });
  });

  it('rejects what cannot be saved', async () => {
    for (const [roleId, input] of [
      [undefined, { name: ' ' }],
      [undefined, { prompt: 'no name' }],
      ['writer', { name: '' }],
      ['writer', { color: 'magenta' as never }],
      ['writer', { icon: '../x' }],
      ['writer', { raw: '---\nname: [\n---\n' }],
    ] as const) {
      await expect(store.writeRole(projectId, roleId, input)).rejects.toMatchObject({
        code: ErrorCodes.REQUEST_INVALID,
      });
    }
    await expect(store.writeRole(projectId, 'nobody', { name: 'x' })).rejects.toMatchObject({
      code: ErrorCodes.PROJECT_ROLE_NOT_FOUND,
    });
    for (const roleId of ['nobody', '../project']) {
      await expect(store.deleteRole(projectId, roleId)).rejects.toMatchObject({
        code: ErrorCodes.PROJECT_ROLE_NOT_FOUND,
      });
    }
  });

  it('deletes a role', async () => {
    await store.deleteRole(projectId, 'writer');
    expect(await store.readRole(projectId, 'writer')).toBeUndefined();
  });

  it('reads an old role file and keeps fields it does not know when it is changed', async () => {
    await cp(join(import.meta.dirname, 'fixtures/v1-home/projects/old-project-1a2b3c4d/roles'), rolesDir, {
      recursive: true,
    });
    expect(await store.readRole(projectId, 'code-reviewer')).toMatchObject({
      id: 'code-reviewer',
      name: 'code-reviewer',
      description: 'Reviews finished changes',
      disallowedTools: ['Write'],
      prompt: 'Read the whole diff first.',
    });
    const { role } = await store.writeRole(projectId, 'code-reviewer', { name: 'Code reviewer', color: 'green' });
    expect(role).toMatchObject({ description: 'Reviews finished changes', disallowedTools: ['Write'], color: 'green' });
    expect(await readFile(join(rolesDir, 'code-reviewer.md'), 'utf8')).toContain('subagents:\n  - explore');
  });

  describe('models', () => {
    const file = (id = 'writer') => join(rolesDir, `${id}.md`);
    const stored = async (id = 'writer') => (await readFile(file(id), 'utf8')).split('---')[1]!;

    it('reads the one model of an earlier version as an entry with a fixed level, and writes a list from then on', async () => {
      await writeFile(file(), '---\nname: Writer\nmodel: kimi-k2.5\nthinking: high\n---\n\nWrite.\n');
      expect(await store.readRole(projectId, 'writer')).toMatchObject({
        models: [{ model: 'kimi-k2.5', from: 'high', to: 'high' }],
        model: 'kimi-k2.5',
        thinking: 'high',
      });
      const { changes } = await store.writeRole(projectId, 'writer', { name: 'Author' });
      expect(changes).toEqual([{ field: 'name', before: 'Writer', after: 'Author' }]);
      expect(await stored()).toContain('models:\n  - model: kimi-k2.5\n    from: high\n    to: high');
      expect(await stored()).not.toMatch(/^(model|thinking):/m);
    });

    it('keeps the order and the ranges, and repeats the first entry in the short fields', async () => {
      const models = [{ model: 'a', from: 'low', to: 'high' }, { model: 'b' }, { model: 'c', from: 'max', to: 'max' }];
      const { role, changes } = await store.writeRole(projectId, 'writer', { models });
      expect(role).toMatchObject({ models, model: 'a', thinking: 'high' });
      expect(changes).toEqual([{ field: 'models', after: 'a · low–high\nb\nc · max' }]);
      const short = await store.writeRole(projectId, 'writer', { model: 'd', thinking: 'low' });
      expect(short.role.models).toEqual([{ model: 'd', from: 'low', to: 'low' }]);
      expect((await store.writeRole(projectId, 'writer', { thinking: 'max' })).role.models).toEqual([
        { model: 'd', from: 'max', to: 'max' },
      ]);
      const none = await store.writeRole(projectId, 'writer', { models: [] });
      expect(none.role.models).toEqual([]);
      expect(none.role).not.toHaveProperty('thinking');
    });

    it('keeps a level without a model, for the model of the project', async () => {
      await writeFile(file(), '---\nname: Writer\nthinking: high\n---\n\nWrite.\n');
      expect(await store.readRole(projectId, 'writer')).toMatchObject({ models: [], thinking: 'high' });
      expect((await store.writeRole(projectId, 'writer', { icon: 'mail' })).role).toMatchObject({ models: [], thinking: 'high' });
    });

    it('reads what a hand-written list says and leaves out the rest', async () => {
      await writeFile(file(), '---\nmodels: [a, {model: b, to: high}, {from: low}, 7, a]\n---\nWrite.');
      expect((await store.readRole(projectId, 'writer'))?.models).toEqual([{ model: 'a' }, { model: 'b', to: 'high' }]);
      await expect(store.writeRole(projectId, 'writer', { models: [{ model: ' ' }] })).rejects.toMatchObject({
        code: ErrorCodes.REQUEST_INVALID,
      });
    });
  });

  describe('access', () => {
    it('keeps the choice, tells what changed, and allows everything again with null', async () => {
      const access = { off: ['edit', 'commands'], servers: { linear: 'all', 'my server': ['b', 'a'], old: 'none' }, newServers: false } as const;
      expect(await store.readRole(projectId, 'writer')).not.toHaveProperty('access');
      const { role, changes } = await store.writeRole(projectId, 'writer', { access });
      expect(role.access).toEqual(access);
      expect(changes).toEqual([
        { field: 'tools', after: 'off: edit, commands\nlinear: all\nmy server: b, a\nold: none\nnew servers: none' },
      ]);
      expect((await store.writeRole(projectId, 'writer', { name: 'Author' })).role.access).toEqual(access);
      expect((await store.writeRole(projectId, 'writer', { access: null })).role).not.toHaveProperty('access');
      const everything = { off: [], servers: {}, newServers: true };
      expect((await store.writeRole(projectId, 'writer', { access: everything })).role).not.toHaveProperty('access');
    });

    it.each([
      ['access: yes please', { off: ['read', 'edit', 'commands', 'browser', 'web', 'helpers'], servers: {}, newServers: false }],
      ['access: {off: web}', { off: ['read', 'edit', 'commands', 'browser', 'web', 'helpers'], servers: {}, newServers: false }],
      ['access: {off: [web, wings]}', { off: ['read', 'edit', 'commands', 'browser', 'web', 'helpers'], servers: {}, newServers: false }],
    ])('allows nothing and says so when it cannot be read: %s', async (yaml, expected) => {
      await writeFile(join(rolesDir, 'writer.md'), `---\n${yaml}\n---\nWrite.`);
      expect(await store.readRole(projectId, 'writer')).toMatchObject({ access: expected, accessUnreadable: true });
    });

    it('does not mind upper case, and reads an unknown choice for a server as none', async () => {
      await writeFile(join(rolesDir, 'writer.md'), '---\naccess: {off: [Commands, " WEB "], servers: {a: some, b: [x, 3]}}\n---\nWrite.');
      const role = await store.readRole(projectId, 'writer');
      expect(role?.access).toEqual({ off: ['commands', 'web'], servers: { a: 'none', b: ['x'] }, newServers: false });
      expect(role).not.toHaveProperty('accessUnreadable');
    });

    it('can be changed in part; what is not named stays, and taking a limit back is explicit', async () => {
      const change = async (accessChange: WriteProjectRoleInput['accessChange']) =>
        (await store.writeRole(projectId, 'writer', { accessChange })).role.access;
      expect(await change({ off: ['web'] })).toEqual({ off: ['web'], servers: {}, newServers: true });
      expect(await change({ off: ['commands'], servers: { linear: 'none' } })).toEqual({ off: ['commands', 'web'], servers: { linear: 'none' }, newServers: true });
      expect(await change({ servers: { figma: ['get'] }, newServers: false })).toEqual({ off: ['commands', 'web'], servers: { linear: 'none', figma: ['get'] }, newServers: false });
      expect(await change({ allow: ['web'] })).toMatchObject({ off: ['commands'] });
      await expect(change({ allow: ['edit'], off: ['edit'] })).rejects.toMatchObject({ code: ErrorCodes.REQUEST_INVALID });
    });

    describe('single tools', () => {
      const write = async (access: unknown) => (await store.writeRole(projectId, 'writer', { access: access as never })).role;
      const change = async (accessChange: WriteProjectRoleInput['accessChange']) =>
        (await store.writeRole(projectId, 'writer', { accessChange })).role.access;

      it('keeps single tools beside the groups, and reports them', async () => {
        const { role, changes } = await store.writeRole(projectId, 'writer', {
          access: { off: ['commands'], offTools: ['FetchURL', 'Read', 'Read'], servers: {}, newServers: true },
        });
        expect(role.access).toEqual({ off: ['commands'], offTools: ['Read', 'FetchURL'], servers: {}, newServers: true });
        expect(changes).toEqual([{ field: 'tools', after: 'off: commands\noff tools: Read, FetchURL\nnew servers: all' }]);
        expect(await readFile(join(rolesDir, 'writer.md'), 'utf8')).toContain('offTools:\n    - Read\n    - FetchURL');
      });

      it('stores a group when all its tools are off, so that no edits and no commands still change nothing', async () => {
        const role = await write({ off: [], offTools: ['Write', 'Edit', 'Bash', 'WebSearch'], servers: {}, newServers: true });
        expect(role.access).toEqual({ off: ['edit', 'commands'], offTools: ['WebSearch'], servers: {}, newServers: true });
        expect((await write({ off: ['edit'], offTools: ['Edit'], servers: {}, newServers: true })).access).toEqual({
          off: ['edit'], servers: {}, newServers: true,
        });
      });

      it('keeps a name it does not know, and drops the tools a sub-session cannot work without', async () => {
        await writeFile(join(rolesDir, 'writer.md'), '---\naccess: {offTools: [" Teleport ", WrapUp, TaskStop, Skill], newServers: true}\n---\nWrite.');
        const role = await store.readRole(projectId, 'writer');
        expect(role?.access).toEqual({ off: [], offTools: ['Skill', 'Teleport'], servers: {}, newServers: true });
        expect(role).not.toHaveProperty('accessUnreadable');
      });

      it.each(['access: {offTools: Bash}', 'access: {offTools: [Bash, 3]}', 'access: {offTools: [""]}'])(
        'allows nothing when the tools cannot be read: %s',
        async (yaml) => {
          await writeFile(join(rolesDir, 'writer.md'), `---\n${yaml}\n---\nWrite.`);
          const role = await store.readRole(projectId, 'writer');
          expect(role).toMatchObject({ accessUnreadable: true });
          expect(role?.access?.off).toHaveLength(6);
          expect(role?.access?.offTools).toEqual(['Skill', 'AskUserQuestion', 'NotifyUser', 'CronCreate', 'CronList', 'CronDelete']);
        },
      );

      it('can be changed by name; allowing one tool of a group that is off leaves the others off', async () => {
        expect(await change({ off: ['websearch'] })).toEqual({ off: [], offTools: ['WebSearch'], servers: {}, newServers: true });
        expect(await change({ off: ['edit', 'Bash'] })).toEqual({ off: ['edit', 'commands'], offTools: ['WebSearch'], servers: {}, newServers: true });
        expect(await change({ allow: ['Write', 'WebSearch'] })).toEqual({ off: ['commands'], offTools: ['Edit'], servers: {}, newServers: true });
        expect(await change({ allow: ['edit'] })).toEqual({ off: ['commands'], servers: {}, newServers: true });
        expect(await change({ off: ['read'], allow: ['Grep'] })).toEqual({
          off: ['commands'], offTools: ['Read', 'Glob', 'ReadMediaFile'], servers: {}, newServers: true,
        });
        await expect(change({ off: ['Write'], allow: ['edit'] })).rejects.toMatchObject({ code: ErrorCodes.REQUEST_INVALID });
        await expect(change({ off: ['Bsh'] })).rejects.toThrow('"Bsh" is neither a group nor a tool that a role can turn off.');
        await expect(change({ off: ['WrapUp'] })).rejects.toThrow('WrapUp cannot be turned off');
      });
    });
  });

  it('skips a broken role file instead of failing the list', async () => {
    await writeFile(join(rolesDir, 'broken.md'), '---\nname: [\n---\ntext');
    expect(await store.listRoles(projectId)).toHaveLength(4);
  });
});
