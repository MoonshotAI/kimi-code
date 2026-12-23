import type { ExportSessionInput } from '@moonshot-ai/kimi-code-sdk';
import { describe, expect, it, vi } from 'vitest';

import type { SlashCommandHost } from '#/tui/commands/dispatch';
import { handleExportDebugZipCommand, handleTitleCommand } from '#/tui/commands/session';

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

describe('/export-debug-zip', () => {
  function exporter(exportSession: (input: ExportSessionInput) => Promise<{ zipPath: string }>) {
    const messages: string[] = [];
    const host = {
      state: { appState: { version: '1.2.3' } },
      session: { id: 'open' },
      harness: { exportSession },
      showStatus: (message: string) => messages.push(message),
      showNotice: (...lines: string[]) => messages.push(lines.join(' ')),
      showError: (message: string) => messages.push(`error: ${message}`),
    };
    return { host: host as unknown as SlashCommandHost, messages };
  }

  it('packs the open conversation with the global log and says where the file is', async () => {
    const asked: ExportSessionInput[] = [];
    const { host, messages } = exporter(async (input) => {
      asked.push(input);
      return { zipPath: '/tmp/debug-open.zip' };
    });

    await handleExportDebugZipCommand(host);

    expect(asked).toEqual([expect.objectContaining({ id: 'open', version: '1.2.3', includeGlobalLog: true })]);
    expect(messages).toEqual(['Exporting session…', expect.stringMatching(/^Export complete .*\/tmp\/debug-open\.zip/)]);
  });

  it('says so when the file could not be written', async () => {
    const { host, messages } = exporter(async () => {
      throw new Error('disk is full');
    });

    await handleExportDebugZipCommand(host);

    expect(messages).toEqual(['Exporting session…', 'error: Failed to export session: disk is full']);
  });
});
