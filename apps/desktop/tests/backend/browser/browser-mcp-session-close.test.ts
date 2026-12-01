import { describe, expect, it, vi } from 'vitest';

import {
  createDesktopBrowserAccess,
  registerDesktopBrowserMcp,
} from '../../../src/backend/browser/browser-mcp-registration';
import type {
  DesktopBrowserAgentControl,
  DesktopBrowserMcpHandle,
} from '../../../src/backend/browser/browser-mcp';

function createControl(): DesktopBrowserAgentControl {
  return { enabled: () => true, onDidChange: () => () => {} };
}

function createFakeCore(): {
  core: Parameters<typeof registerDesktopBrowserMcp>[0];
  closeSession: (sessionId: string) => void;
} {
  const closeListeners: ((event: { sessionId: string }) => void)[] = [];
  const sessions = {
    onWillCreateSession: () => ({ dispose: () => {} }),
    onDidCreateSession: () => ({ dispose: () => {} }),
    onDidCloseSession: (listener: (event: { sessionId: string }) => void) => {
      closeListeners.push(listener);
      return { dispose: () => {} };
    },
    list: () => [],
  };
  return {
    core: { accessor: { get: () => sessions } } as unknown as Parameters<
      typeof registerDesktopBrowserMcp
    >[0],
    closeSession: (sessionId) => {
      for (const listener of closeListeners) listener({ sessionId });
    },
  };
}

const config: DesktopBrowserMcpHandle['config'] = {
  transport: 'http',
  url: 'http://127.0.0.1:1/mcp',
  headers: { Authorization: 'Bearer token' },
};

describe('desktop browser MCP session lifecycle', () => {
  it('closes the MCP sessions of a chat session when it ends', () => {
    const closeSessionsForOwner = vi.fn(async (_owner: string): Promise<void> => {});
    const { core, closeSession } = createFakeCore();
    const registration = registerDesktopBrowserMcp(
      core,
      config,
      createDesktopBrowserAccess(createControl()),
      undefined,
      { closeSessionsForOwner },
    );

    closeSession('session-1');

    expect(closeSessionsForOwner).toHaveBeenCalledTimes(1);
    expect(closeSessionsForOwner).toHaveBeenCalledWith('session-1');
    registration.dispose();
  });

  it('closes the MCP sessions of every attached chat session on dispose', () => {
    const closeSessionsForOwner = vi.fn(async (_owner: string): Promise<void> => {});
    const { core, closeSession } = createFakeCore();
    const registration = registerDesktopBrowserMcp(
      core,
      config,
      createDesktopBrowserAccess(createControl()),
      undefined,
      { closeSessionsForOwner },
    );

    closeSession('session-1');
    closeSession('session-2');
    registration.dispose();

    expect(closeSessionsForOwner.mock.calls.map((call) => call[0])).toEqual([
      'session-1',
      'session-2',
    ]);
  });

  it('keeps working when no browser MCP handle is wired', () => {
    const { core, closeSession } = createFakeCore();
    const registration = registerDesktopBrowserMcp(
      core,
      config,
      createDesktopBrowserAccess(createControl()),
    );

    expect(() => {
      closeSession('session-1');
    }).not.toThrow();
    registration.dispose();
  });
});
