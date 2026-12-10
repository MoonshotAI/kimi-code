import { effectScope, ref } from 'vue';
import { expect, it, vi } from 'vitest';
import type { TaskCenterTarget } from '@moonshot-ai/app-core/lib';
import { DaemonKimiWebApi } from '@moonshot-ai/app-core/api';
import { initClientApi, resetClientApi } from '../src/client/api';
import { taskSessionPages, useWorkspaceTasks } from '../src/composables/useWorkspaceTasks';
import { createFakeKimiWebApi } from '../src/testing';

it('discovers new tasks on a visible page and discards superseded responses', async () => {
  vi.useFakeTimers();
  const late = Promise.withResolvers<never>();
  const page = (workspaceId: string) => ({ items: [{ workspaceId }], incompleteSessionIds: [] });
  const list = vi.fn().mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce({ items: [], incompleteSessionIds: [] }).mockResolvedValue(page('B'));
  const api = createFakeKimiWebApi({ listWorkspaceTasks: list });
  const scope = effectScope();
  const context = ref({ target: { workspaceId: 'A' }, enabled: true });
  try {
    const data = scope.run(() => useWorkspaceTasks(context, api))!;
    context.value = { target: { workspaceId: 'B' }, enabled: true };
    await vi.advanceTimersByTimeAsync(3000);
    expect(data.tasks.value).toEqual(page('B').items);
    late.reject(new Error('old workspace'));
    await vi.advanceTimersByTimeAsync(0);
    expect(data.error.value).toBe('');
    expect(list.mock.calls[0]?.[2].signal.aborted).toBe(true);
    context.value = { ...context.value, enabled: false };
    await vi.advanceTimersByTimeAsync(6000);
    expect(list).toHaveBeenCalledTimes(3);
    expect(data.tasks.value).toEqual(page('B').items);
    expect(data.updatedAt.value).toBeDefined();
  } finally {
    scope.stop();
    vi.useRealTimers();
  }
});

it('rejects a late response after returning to the same workspace and reads every page of the new snapshot', async () => {
  const old = Promise.withResolvers<never>();
  const page = (ids: string[], before?: string) => ({ items: ids.map(id => ({ taskId: id })), nextCursor: before, incompleteSessionIds: ['missing'] });
  const list = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValueOnce(page(['B']))
    .mockResolvedValueOnce(page(['first'], 'next')).mockResolvedValueOnce(page(['second']));
  const context = ref({ target: { workspaceId: 'A' }, enabled: true });
  const scope = effectScope();
  vi.useFakeTimers();
  try {
    const data = scope.run(() => useWorkspaceTasks(context, createFakeKimiWebApi({ listWorkspaceTasks: list })))!;
    context.value = { target: { workspaceId: 'B' }, enabled: true };
    context.value = { target: { workspaceId: 'A' }, enabled: true };
    await vi.advanceTimersByTimeAsync(0);
    old.reject(new Error('obsolete'));
    await vi.advanceTimersByTimeAsync(0);
    expect(data.tasks.value.map(t => t.taskId)).toEqual(['first', 'second']);
    expect(data.incomplete.value).toEqual(['missing']);
    expect(data.error.value).toBe('');
  } finally { scope.stop(); vi.useRealTimers(); }
});

it.each([false, 'all'] as const)('keeps every workspace session page on its owning host (archived=%s)', async archived => {
  const api = new DaemonKimiWebApi({ origin: 'http://daemon.test', includeHosts: true,
    identity: { clientId: 'example', clientName: 'example', clientVersion: '1', clientUiMode: 'web' } });
  const requests: URLSearchParams[] = [];
  vi.stubGlobal('fetch', async (input: string) => {
    const query = new URL(input).searchParams;
    requests.push(query);
    const first = !query.has('page_token');
    const data = { items: first ? [] : [{ id: 'source', title: 'Local source', workspace_id: 'workspace' }],
      has_more: first, next_page_token: first ? 'next' : null, unavailable_hosts: query.has('hosts') ? ['offline'] : [] };
    return Response.json({ code: 0, data });
  });
  initClientApi(api);
  try {
    const names: string[] = [];
    for await (const page of taskSessionPages(undefined, { workspaceId: 'workspace', archived }, new AbortController().signal)) {
      names.push(...page.map(session => session.title));
    }
    expect(names).toEqual(['Local source']);
    expect(requests.map(query => Object.fromEntries(query))).toEqual([
      { workspace_id: 'workspace', archived: String(archived) },
      { workspace_id: 'workspace', archived: String(archived), page_token: 'next' },
    ]);
  } finally { resetClientApi(); vi.unstubAllGlobals(); }
});


it('keeps the same workspace list behind task details but clears it before a host or workspace switch', async () => {
  vi.useFakeTimers();
  const context = ref<{ target: TaskCenterTarget; hostId: string; enabled: boolean }>({ target: { workspaceId: 'A' }, hostId: 'first', enabled: true });
  const row = { taskId: 'task', workspaceId: 'A', sessionId: 'source' };
  const pending = Promise.withResolvers<never>();
  const list = vi.fn().mockResolvedValueOnce({ items: [row], incompleteSessionIds: [] }).mockReturnValue(pending.promise);
  const scope = effectScope();
  try {
    const data = scope.run(() => useWorkspaceTasks(context, createFakeKimiWebApi({ listWorkspaceTasks: list })))!;
    await vi.advanceTimersByTimeAsync(0);
    expect(data.tasks.value).toEqual([row]);
    context.value = { ...context.value, target: { workspaceId: 'A', sessionId: 'source', taskId: 'task' } };
    expect(data.tasks.value).toEqual([row]);
    context.value = { ...context.value, target: { workspaceId: 'A' } };
    expect(data.tasks.value).toEqual([row]);
    context.value = { ...context.value, hostId: 'second' };
    expect(data.tasks.value).toEqual([]);
    context.value = { ...context.value, target: { workspaceId: 'B' } };
    expect(data.tasks.value).toEqual([]);
    pending.reject(new Error('obsolete pending snapshot'));
    await vi.advanceTimersByTimeAsync(0);
  } finally { scope.stop(); vi.useRealTimers(); }
});
