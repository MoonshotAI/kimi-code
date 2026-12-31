import type { Klient, Page, SessionListQuery, SessionSummary } from '@moonshot-ai/klient';
import { describe, expect, it, vi } from 'vitest';

import type { AcpClient } from '../src/acp-client';
import type { IAcpConnection } from '../src/acp-fs';
import { AcpServer } from '../src/server';

const REPO = '/repo/app';
const OTHER = '/repo/other';

function summary(id: string, cwd = REPO): SessionSummary {
  return { id, projectId: `project-${id}`, cwd, createdAt: 1, updatedAt: 1, archived: false };
}

type ListSessions = (query: SessionListQuery) => Promise<Page<SessionSummary>>;

function serverWithList(list: ListSessions): { readonly server: AcpServer; readonly list: ReturnType<typeof vi.fn<ListSessions>> } {
  const spy = vi.fn<ListSessions>(list);
  const klient = { global: { sessions: { list: spy } } } as unknown as Klient;
  const server = new AcpServer({} as unknown as AcpClient, klient, {} as unknown as IAcpConnection, {
    resolveMainAgentBus: () => undefined,
  });
  return { server, list: spy };
}

describe('AcpServer.listSessions', () => {
  it('queries the first page without a keyset cursor and reports the next one', async () => {
    const { server, list } = serverWithList(async () => ({ items: [summary('a'), summary('b')], nextCursor: 'b' }));

    const result = await server.listSessions({});

    expect(list).toHaveBeenCalledTimes(1);
    expect(list.mock.calls[0]![0]).toEqual({ visibility: 'acp' });
    expect('before' in list.mock.calls[0]![0]).toBe(false);
    expect(result.sessions.map((session) => session.sessionId)).toEqual(['a', 'b']);
    expect(result.nextCursor).toBe('b');
  });

  it('forwards the request cursor as the keyset `before` cursor and returns the following page', async () => {
    const { server, list } = serverWithList(async (query) =>
      query.before === 'b' ? { items: [summary('c')] } : { items: [summary('a'), summary('b')], nextCursor: 'b' },
    );

    const first = await server.listSessions({});
    const second = await server.listSessions({ cursor: first.nextCursor ?? undefined });

    expect(list.mock.calls.map(([query]) => query)).toEqual([
      { visibility: 'acp' },
      { visibility: 'acp', before: 'b' },
    ]);
    expect(second.sessions.map((session) => session.sessionId)).toEqual(['c']);
    expect(second.nextCursor).toBeNull();
  });

  it('treats a null cursor like an absent one', async () => {
    const { server, list } = serverWithList(async () => ({ items: [summary('a')] }));

    await server.listSessions({ cursor: null });

    expect(list.mock.calls[0]![0]).toEqual({ visibility: 'acp' });
    expect('before' in list.mock.calls[0]![0]).toBe(false);
  });

  it('keeps the underlying nextCursor when filtering a page by cwd', async () => {
    const pages = new Map<string | undefined, Page<SessionSummary>>([
      [undefined, { items: [summary('a'), summary('b', OTHER)], nextCursor: 'b' }],
      ['b', { items: [summary('c', OTHER), summary('d')] }],
    ]);
    const { server, list } = serverWithList(async (query) => pages.get(query.before) ?? { items: [] });

    const first = await server.listSessions({ cwd: REPO });
    expect(first.sessions.map((session) => session.sessionId)).toEqual(['a']);
    expect(first.nextCursor).toBe('b');

    const second = await server.listSessions({ cwd: REPO, cursor: first.nextCursor ?? undefined });
    expect(list.mock.calls.map(([query]) => query)).toEqual([
      { visibility: 'acp' },
      { visibility: 'acp', before: 'b' },
    ]);
    expect(second.sessions.map((session) => session.sessionId)).toEqual(['d']);
    expect(second.nextCursor).toBeNull();
    expect([...first.sessions, ...second.sessions].map((session) => session.sessionId)).toEqual(['a', 'd']);
  });

  it('still advances when a cwd-filtered page has no sessions in the directory', async () => {
    const pages = new Map<string | undefined, Page<SessionSummary>>([
      [undefined, { items: [summary('a', OTHER)], nextCursor: 'a' }],
      ['a', { items: [summary('b')] }],
    ]);
    const { server } = serverWithList(async (query) => pages.get(query.before) ?? { items: [] });

    const first = await server.listSessions({ cwd: REPO });
    expect(first.sessions).toEqual([]);
    expect(first.nextCursor).toBe('a');

    const second = await server.listSessions({ cwd: REPO, cursor: first.nextCursor ?? undefined });
    expect(second.sessions.map((session) => session.sessionId)).toEqual(['b']);
    expect(second.nextCursor).toBeNull();
  });
});
