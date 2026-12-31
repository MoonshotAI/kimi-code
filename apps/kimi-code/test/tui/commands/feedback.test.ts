import { stripVTControlCharacters } from 'node:util';

import type { Component } from '@moonshot-ai/pi-tui';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SlashCommandHost } from '#/tui/commands/dispatch';
import { handleFeedbackCommand } from '#/tui/commands/info';
import { openUrl } from '#/utils/open-url';

vi.mock('#/utils/open-url', () => ({ openUrl: vi.fn() }));
vi.mock('#/cli/update/source', () => ({ detectInstallSource: async () => 'npm-global' }));

const ENTER = '\r';
const TAB = '\t';
const DOWN = '\u001B[B';
const ESCAPE = '\u001B';
const NOTE = '\u001B[200~It froze\u001B[201~';
const ISSUES = 'https://github.com/MoonshotAI/kimi-code/issues';

type Harness = SlashCommandHost['harness'];
type Availability = Awaited<ReturnType<Harness['feedbackAvailability']>>;
type Outcome = Awaited<ReturnType<Harness['submitFeedback']>>;

function setup(options: { availability?: Availability; outcome?: Outcome } = {}) {
  const said: string[] = [];
  const sent: unknown[] = [];
  const dialogs: Component[] = [];
  const host = {
    state: {
      ui: { requestRender: () => {}, terminal: { rows: 40, columns: 100 } },
      appState: { model: 'kimi', sessionId: 'session_1', version: '1.2.3', workDir: '/work' },
    },
    harness: {
      feedbackAvailability: async () => options.availability ?? { kind: 'ok' },
      submitFeedback: async (body: unknown) => {
        sent.push(body);
        return options.outcome ?? { kind: 'ok', feedbackId: 7 };
      },
    },
    showStatus: (text: string) => { said.push(text); },
    showLoginProgressSpinner: () => ({
      stop: ({ ok, label }: { ok: boolean; label: string }) => { said.push(`${ok ? 'ok' : 'failed'}: ${label}`); },
    }),
    mountEditorReplacement: (dialog: Component) => { dialogs.push(dialog); },
    restoreEditor: vi.fn(),
    track: vi.fn(),
  };
  const answer = async (question: string, ...keys: string[]) => {
    await vi.waitFor(() => {
      expect(stripVTControlCharacters(dialogs.at(-1)?.render(100).join('\n') ?? '')).toContain(question);
    });
    for (const key of keys) dialogs.at(-1)?.handleInput?.(key);
  };
  return { host: host as unknown as SlashCommandHost, answer, said, sent, dialogs, track: host.track };
}

describe('/feedback', () => {
  beforeEach(() => {
    vi.mocked(openUrl).mockClear();
  });

  it('sends the note with the contact address and what the user agreed to attach', async () => {
    const { host, answer, said, sent, track } = setup();
    const done = handleFeedbackCommand(host);
    await answer('Send feedback to Kimi Code', NOTE, TAB, '\u001B[200~me@example.com\u001B[201~', ENTER);
    await answer('Choose what to include with your feedback', DOWN, ENTER);
    await done;

    expect(sent).toMatchObject([
      { content: 'It froze', contact: 'me@example.com', attachmentLevel: 'logs+codebase', sessionId: 'session_1', workDir: '/work', model: 'kimi' },
    ]);
    expect(said).toEqual([
      "ok: Thanks for taking the time to write this. It'll help us make Kimi better",
      'Session: session_1',
      'Feedback ID: 7',
    ]);
    expect(track).toHaveBeenCalledWith('feedback_submitted');
    expect(openUrl).not.toHaveBeenCalled();
  });

  it('attaches only the session logs unless the user asks for more, and needs no contact address', async () => {
    const { host, answer, sent } = setup();
    const done = handleFeedbackCommand(host);
    await answer('Send feedback to Kimi Code', NOTE, ENTER, ENTER);
    await answer('Choose what to include with your feedback', ENTER);
    await done;

    expect(sent).toMatchObject([{ content: 'It froze', attachmentLevel: 'logs' }]);
    expect(sent[0]).not.toHaveProperty('contact');
  });

  it('sends nothing when the user leaves either question', async () => {
    const { host, answer, said, sent } = setup();
    const first = handleFeedbackCommand(host);
    await answer('Send feedback to Kimi Code', NOTE, ESCAPE);
    await first;
    expect(said).toEqual(['Feedback cancelled.']);

    const second = handleFeedbackCommand(host);
    await answer('Send feedback to Kimi Code', NOTE, ENTER, ENTER);
    await answer('Choose what to include with your feedback', ESCAPE);
    await second;
    expect(said).toEqual(['Feedback cancelled.', 'Feedback cancelled.']);
    expect(sent).toEqual([]);
    expect(openUrl).not.toHaveBeenCalled();
  });

  it('sends the user to GitHub Issues when feedback is not available', async () => {
    const { host, said, dialogs } = setup({ availability: { kind: 'error', message: 'Feedback is paused.' } as Availability });

    await handleFeedbackCommand(host);

    expect(said).toEqual(['Feedback is paused.', 'Opening GitHub Issues as fallback…', ISSUES]);
    expect(openUrl).toHaveBeenCalledExactlyOnceWith(ISSUES);
    expect(dialogs).toEqual([]);
  });

  it('asks the user to sign in when the login ran out while writing', async () => {
    const { host, answer, said, track } = setup({ outcome: { kind: 'needs-login' } as Outcome });
    const done = handleFeedbackCommand(host);
    await answer('Send feedback to Kimi Code', NOTE, ENTER, ENTER);
    await answer('Choose what to include with your feedback', ENTER);
    await done;

    expect(said[0]).toBe("failed: You're not signed in. Sign up or leave feedback on GitHub:");
    expect(said.at(-1)).toBe(ISSUES);
    expect(track).not.toHaveBeenCalled();
    expect(openUrl).not.toHaveBeenCalled();
  });
});
