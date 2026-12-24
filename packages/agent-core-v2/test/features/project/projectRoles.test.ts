import { cp, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ILogService } from '#/_base/log/log';
import type { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { ErrorCodes } from '#/errors';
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

  it('gives a new project four roles', async () => {
    const roles = await store.listRoles(projectId);
    expect(roles.map(({ id, name, icon, color }) => [id, name, icon, color])).toEqual([
      ['implementer', 'Implementer', 'x-code', 'blue'],
      ['reviewer', 'Reviewer', 'x-eye', 'violet'],
      ['researcher', 'Researcher', 'microscope', 'teal'],
      ['writer', 'Writer', 'pencil', 'pink'],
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
      'Zed', 'Reviewer', 'Researcher', 'Writer', 'Accountant', 'Translator',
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
      changes: [{ field: 'name', before: 'Reviewer', after: 'Second pair of eyes' }],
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
      ['writer', { color: 'orange' as never }],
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

  it('skips a broken role file instead of failing the list', async () => {
    await writeFile(join(rolesDir, 'broken.md'), '---\nname: [\n---\ntext');
    expect(await store.listRoles(projectId)).toHaveLength(4);
  });
});
