import { describe, expect, it, vi } from 'vitest';

import type { SlashCommandHost } from '#/tui/commands/dispatch';
import {
  handleExportDebugZipCommand,
  handleExportMdCommand,
  handleTitleCommand,
} from '#/tui/commands/session';

vi.mock('#/cli/update/source', () => ({ detectInstallSource: async () => 'npm-global' }));

function setup(options: { session?: { id: string }; rename?: () => Promise<void> } = {}) {
  const titles = new Map<string, string>();
  const messages: string[] = [];
  const host = {
    state: { appState: { sessionId: options.session?.id ?? '', sessionTitle: null } },
    session: options.session,
    ensureSession: vi.fn(async () => ({ id: 'created' })),
    harness: {
      renameSession: options.rename ?? (async ({ id, title }: { id: string; title: string }) => {
        titles.set(id, title);
      }),
    },
    showError: (message: string) => messages.push(`error: ${message}`),
    showStatus: (message: string) => messages.push(message),
  };
  return { host: host as unknown as SlashCommandHost, messages, titles };
}

describe('/title', () => {
  it.each([
    { name: 'the open conversation', session: { id: 'open' }, renamed: 'open' },
    { name: 'a conversation without a message yet, which it creates', session: undefined, renamed: 'created' },
  ])('renames $name', async ({ session, renamed }) => {
    const { host, messages, titles } = setup({ session });

    await handleTitleCommand(host, '  West route by rail ');

    expect([...titles]).toEqual([[renamed, 'West route by rail']]);
    expect(messages).toEqual(['Session title set to: West route by rail']);
  });

  it('says so when the conversation could not be renamed', async () => {
    const { host, messages } = setup({
      session: { id: 'open' },
      rename: async () => {
        throw new Error('disk is full');
      },
    });

    await handleTitleCommand(host, 'West route by rail');

    expect(messages).toEqual(['error: Failed to set title: disk is full']);
  });
});

describe('exporting a conversation', () => {
  function open(session: { id: string; getContext?: () => Promise<unknown> }, exportSession = vi.fn()) {
    const messages: string[] = [];
    const host = {
      session,
      harness: { exportSession },
      state: { appState: { version: '1.2.3' } },
      showError: (message: string) => messages.push(`error: ${message}`),
      showStatus: (message: string) => messages.push(message),
      showNotice: (title: string, detail: string) => messages.push(`${title} ${detail}`),
    } as unknown as SlashCommandHost;
    return { host, messages, exportSession };
  }

  it.each([
    { name: 'the conversation is empty', getContext: async () => ({ history: [], tokenCount: 0 }), said: 'No messages to export.' },
    { name: 'the conversation cannot be read', getContext: async () => { throw new Error('not reachable'); }, said: 'Failed to export session: not reachable' },
  ])('says so instead of writing Markdown when $name', async ({ getContext, said }) => {
    const { host, messages } = open({ id: 'open', getContext });

    await handleExportMdCommand(host, '');

    expect(messages).toEqual(['Exporting session as Markdown…', `error: ${said}`]);
  });

  it('says where the debug ZIP of the open conversation is', async () => {
    const { host, messages, exportSession } = open({ id: 'open' }, vi.fn(async () => ({ zipPath: '/tmp/debug-open.zip' })));

    await handleExportDebugZipCommand(host);

    expect(exportSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'open', includeGlobalLog: true }));
    expect(messages).toEqual(['Exporting session…', expect.stringMatching(/^Export complete .*\/tmp\/debug-open\.zip/)]);
  });

  it('says why the debug ZIP could not be written', async () => {
    const { host, messages, exportSession } = open({ id: 'open' }, vi.fn(async () => { throw new Error('the disk is full'); }));

    await handleExportDebugZipCommand(host);

    expect(exportSession).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: 'open', version: '1.2.3', installSource: 'npm-global', includeGlobalLog: true }),
    );
    expect(messages).toEqual(['Exporting session…', 'error: Failed to export session: the disk is full']);
  });
});
