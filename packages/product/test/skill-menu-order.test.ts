import { describe, expect, it } from 'vitest';

import { sortSkillsForMenu, type SkillMenuOrderEntry } from '#/skill-menu/common/order';

function order(skills: readonly SkillMenuOrderEntry[], currentDir?: string): string[] {
  return sortSkillsForMenu(skills, (skill) => skill, currentDir).map((skill) =>
    skill.workspaceDir === undefined ? skill.name : `${skill.name}@${skill.workspaceDir}`,
  );
}

describe('sortSkillsForMenu', () => {
  it('lists project, global, plugin, then built-in skills, each group alphabetically', () => {
    expect(order([
      { name: 'agent-browser', source: 'user' },
      { name: 'check-docs', source: 'builtin' },
      { name: 'brainstorm', source: 'user' },
      { name: 'gen-changesets', source: 'project' },
      { name: 'deploy', source: 'plugin' },
      { name: 'write-goal', source: 'builtin' },
      { name: 'extra-skill', source: 'extra' },
      { name: 'commit', source: 'project' },
    ])).toEqual([
      'commit',
      'gen-changesets',
      'agent-browser',
      'brainstorm',
      'extra-skill',
      'deploy',
      'check-docs',
      'write-goal',
    ]);
  });

  it('puts skills with an unrecognized source after every group', () => {
    expect(order([
      { name: 'zeta' },
      { name: 'beta', source: 'future-source' },
      { name: 'alpha', source: 'builtin' },
      { name: 'gamma', source: 'user' },
    ])).toEqual(['gamma', 'alpha', 'beta', 'zeta']);
  });

  it('skips empty groups without changing the order of the rest', () => {
    expect(order([
      { name: 'b', source: 'builtin' },
      { name: 'a', source: 'user' },
    ])).toEqual(['a', 'b']);
  });

  it('groups project skills by folder with the folder holding the current directory first', () => {
    expect(order([
      { name: 'review', source: 'project', workspaceDir: '/work/zeta' },
      { name: 'deploy', source: 'project', workspaceDir: '/work/alpha' },
      { name: 'build', source: 'project', workspaceDir: '/work/main' },
      { name: 'audit', source: 'project', workspaceDir: '/work/alpha' },
      { name: 'review', source: 'project', workspaceDir: '/work/main' },
    ], '/work/main/packages/app')).toEqual([
      'build@/work/main',
      'review@/work/main',
      'audit@/work/alpha',
      'deploy@/work/alpha',
      'review@/work/zeta',
    ]);
  });

  it('picks the innermost folder that contains the current directory', () => {
    expect(order([
      { name: 'outer', source: 'project', workspaceDir: '/work' },
      { name: 'inner', source: 'project', workspaceDir: '/work/nested' },
    ], '/work/nested/src')).toEqual(['inner@/work/nested', 'outer@/work']);
  });

  it('does not treat a sibling folder sharing a name prefix as the main folder', () => {
    expect(order([
      { name: 'one', source: 'project', workspaceDir: '/work/app' },
      { name: 'two', source: 'project', workspaceDir: '/work/app-extra' },
    ], '/work/app-extra')).toEqual(['two@/work/app-extra', 'one@/work/app']);
  });

  it('matches Windows folders regardless of separators, trailing slashes, and drive letter case', () => {
    expect(order([
      { name: 'one', source: 'project', workspaceDir: 'C:\\work\\alpha\\' },
      { name: 'two', source: 'project', workspaceDir: 'C:\\work\\main' },
    ], 'c:/Work/Main/src')).toEqual(['two@C:\\work\\main', 'one@C:\\work\\alpha\\']);
  });

  it('orders every folder by name when no folder holds the current directory', () => {
    expect(order([
      { name: 'one', source: 'project', workspaceDir: '/work/zeta' },
      { name: 'two', source: 'project', workspaceDir: '/work/alpha' },
    ], '/elsewhere')).toEqual(['two@/work/alpha', 'one@/work/zeta']);
    expect(order([
      { name: 'one', source: 'project', workspaceDir: '/work/zeta' },
      { name: 'two', source: 'project', workspaceDir: '/work/alpha' },
    ])).toEqual(['two@/work/alpha', 'one@/work/zeta']);
  });

  it('keeps the incoming order of entries that compare equal', () => {
    const first = { name: 'review', source: 'project', workspaceDir: '/work/A' };
    const second = { name: 'review', source: 'project', workspaceDir: '/work/A' };
    const sorted = sortSkillsForMenu([first, second], (skill) => skill, undefined);
    expect(sorted[0]).toBe(first);
    expect(sorted[1]).toBe(second);
  });

  it('sorts arbitrary items through the entry mapper without mutating the input', () => {
    const items = [
      { label: 'skill:zeta', source: 'user' },
      { label: 'alpha', source: 'builtin' },
      { label: 'skill:beta', source: 'user' },
    ];
    const sorted = sortSkillsForMenu(
      items,
      (item) => ({ name: item.label.replace(/^skill:/, ''), source: item.source }),
      undefined,
    );
    expect(sorted.map((item) => item.label)).toEqual(['skill:beta', 'skill:zeta', 'alpha']);
    expect(items.map((item) => item.label)).toEqual(['skill:zeta', 'alpha', 'skill:beta']);
  });
});
