import { describe, expect, it } from 'bun:test';

import type { AcpClient } from '../src/acp-client';
import type { IAcpConnection } from '../src/acp-fs';
import { AcpServer } from '../src/server';

import type { Klient, SessionSummary } from '@moonshot-ai/klient';

function summary(id: string, cwd: string | undefined): SessionSummary {
  return {
    id,
    workspaceId: 'ws',
    cwd,
    title: id,
    createdAt: 1,
    updatedAt: 1,
    archived: false,
  } as SessionSummary;
}

function makeServer(
  pages: ReadonlyMap<string, { items: SessionSummary[]; nextCursor?: string }>,
  authed: boolean,
): { server: AcpServer; queries: Array<{ after?: string }> } {
  const queries: Array<{ after?: string }> = [];
  const klient = {
    global: {
      sessions: {
        list: async (query: { after?: string } = {}) => {
          queries.push(query);
          const page = pages.get(query.after ?? '');
          if (page === undefined) throw new Error(`unexpected cursor: ${String(query.after)}`);
          return page;
        },
      },
      auth: {
        ensureReady: async (): Promise<void> => {
          if (!authed) throw new Error('not authed');
        },
        summarize: async (): Promise<Array<{ loggedIn: boolean }>> =>
          authed ? [{ loggedIn: true }] : [],
      },
    },
  } as unknown as Klient;
  const server = new AcpServer({} as AcpClient, klient, {} as IAcpConnection, {
    disableAuth: false,
  });
  return { server, queries };
}

describe('AcpServer.listSessions', () => {
  it('refuses an unauthenticated listing', async () => {
    const { server } = makeServer(new Map([['', { items: [summary('ses_a', '/repo')] }]]), false);
    await expect(server.listSessions({})).rejects.toThrow();
  });

  it('walks every page while a cwd filter is active and reports no cursor', async () => {
    const pages = new Map<string, { items: SessionSummary[]; nextCursor?: string }>([
      [
        '',
        {
          items: [summary('ses_a', '/repo'), summary('ses_b', '/other')],
          nextCursor: 'ses_b',
        },
      ],
      ['ses_b', { items: [summary('ses_c', '/repo')] }],
    ]);
    const { server, queries } = makeServer(pages, true);

    const result = await server.listSessions({ cwd: '/repo' });

    expect(result.sessions.map((s) => s.sessionId)).toEqual(['ses_a', 'ses_c']);
    expect(result.nextCursor ?? null).toBeNull();
    expect(queries).toEqual([{}, { after: 'ses_b' }]);
  });

  it('forwards the request cursor when no cwd filter is active', async () => {
    const pages = new Map<string, { items: SessionSummary[]; nextCursor?: string }>([
      ['ses_b', { items: [summary('ses_c', '/repo')] }],
    ]);
    const { server, queries } = makeServer(pages, true);

    const result = await server.listSessions({ cursor: 'ses_b' });

    expect(result.sessions.map((s) => s.sessionId)).toEqual(['ses_c']);
    expect(queries).toEqual([{ after: 'ses_b' }]);
  });
});
