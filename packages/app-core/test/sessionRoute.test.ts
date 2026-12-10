import { describe, expect, it } from 'vitest';

import { parseSessionIdOrLink, readTaskCenterTargetFromLocation, taskCenterUrl } from '../src/lib/sessionRoute';

describe('parseSessionIdOrLink', () => {
  it('parses raw session ids, kimi-code links, paths, and HTTP session URLs', () => {
    expect(parseSessionIdOrLink('session_1234-abcd')).toBe('session_1234-abcd');
    expect(parseSessionIdOrLink('  session_1234-abcd  ')).toBe('session_1234-abcd');
    expect(parseSessionIdOrLink('kimi-code://sessions/session_1234-abcd')).toBe('session_1234-abcd');
    expect(parseSessionIdOrLink('kimi-code://sessions/session%5Fabc')).toBe('session_abc');
    expect(parseSessionIdOrLink('/sessions/session_1234-abcd')).toBe('session_1234-abcd');
    expect(parseSessionIdOrLink('https://example.com/sessions/session_1234-abcd?from=rc')).toBe(
      'session_1234-abcd',
    );
  });

  it('returns undefined for empty input, multi-word searches, and non-session links', () => {
    expect(parseSessionIdOrLink('')).toBeUndefined();
    expect(parseSessionIdOrLink('fix windows enter')).toBeUndefined();
    expect(parseSessionIdOrLink('kimi-code://sessions/')).toBeUndefined();
    expect(parseSessionIdOrLink('/admin/sessions')).toBeUndefined();
    expect(parseSessionIdOrLink('https://example.com/settings')).toBeUndefined();
  });
});

describe('task center routes', () => {
  it('round trips the global overview independently of project routes', () => {
    const target = { kind: 'overview' } as const;
    expect(taskCenterUrl(target)).toBe('/tasks');
    expect(readTaskCenterTargetFromLocation({ pathname: '/tasks' })).toEqual(target);
  });

  it.each(['/tasks/', '/tasks/unknown', '/tasks/%ZZ', '/tasks/workspaces/project'])('rejects malformed overview route %s', pathname => {
    expect(readTaskCenterTargetFromLocation({ pathname })).toBeNull();
  });

  it.each(['/', '/sessions/source', '/dashboard', '/tasks-other'])('does not claim unrelated route %s', pathname => {
    expect(readTaskCenterTargetFromLocation({ pathname })).toBeUndefined();
  });

  it.each([
    { workspaceId: 'project/one' },
    { workspaceId: 'project/one', expectedHostId: null },
    { workspaceId: 'project/one', expectedHostId: 'device/a' },
    { workspaceId: 'project/one', expectedHostId: null, sessionId: 'source/one', taskId: 'task one' },
    { workspaceId: 'project/one', expectedHostId: 'device/a', sessionId: 'source/one', taskId: 'task one', executionId: 'run/one' },
  ])('preserves project and host binding in %j', target => {
    expect(readTaskCenterTargetFromLocation({ pathname: taskCenterUrl(target) })).toEqual(target);
  });

  it.each(['/workspaces//tasks', '/workspaces/project/tasks/source', '/workspaces/project/tasks/source/task/', '/workspaces/%ZZ/tasks'])('keeps invalid project deep links distinct from the overview: %s', pathname => {
    expect(readTaskCenterTargetFromLocation({ pathname })).toBeNull();
  });
});
