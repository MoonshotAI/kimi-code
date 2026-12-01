import { describe, expect, it } from 'bun:test';

import { visibleWidth } from '@moonshot-ai/pi-tui';

import { SuperAgentAttentionDialogComponent } from '#/tui/components/dialogs/superagent-attention-dialog';

const ANSI = /\u001B\[[0-9;]*m/g;
const strip = (text: string): string => text.replaceAll(ANSI, '');

function makeDialog(collected: { answers: string[]; dismissed: number }) {
  const dialog = new SuperAgentAttentionDialogComponent({
    ticketTitle: 'Bump the docs dependency',
    question: 'The worker has been inactive for 15 minutes; retry or stop?',
    onAnswer: (answer) => {
      collected.answers.push(answer);
    },
    onDismiss: () => {
      collected.dismissed += 1;
    },
  });
  dialog.focused = true;
  return dialog;
}

describe('SuperAgentAttentionDialogComponent', () => {
  it('renders the ticket title and the question', () => {
    const dialog = makeDialog({ answers: [], dismissed: 0 });

    const rendered = strip(dialog.render(60).join('\n'));

    expect(rendered).toContain('Bump the docs dependency');
    expect(rendered).toContain('inactive for 15 minutes');
  });

  it('answers with the trimmed text on Enter', () => {
    const collected = { answers: [] as string[], dismissed: 0 };
    const dialog = makeDialog(collected);

    dialog.handleInput('  retry  ');
    dialog.handleInput('\r');

    expect(collected.answers).toEqual(['retry']);
    expect(collected.dismissed).toBe(0);
  });

  it('ignores an empty answer', () => {
    const collected = { answers: [] as string[], dismissed: 0 };
    const dialog = makeDialog(collected);

    dialog.handleInput('   ');
    dialog.handleInput('\r');

    expect(collected.answers).toEqual([]);
    expect(collected.dismissed).toBe(0);
  });

  it('dismisses on Escape without answering', () => {
    const collected = { answers: [] as string[], dismissed: 0 };
    const dialog = makeDialog(collected);

    dialog.handleInput('retry');
    dialog.handleInput('\u001B');

    expect(collected.answers).toEqual([]);
    expect(collected.dismissed).toBe(1);
  });

  it('keeps every line within narrow widths', () => {
    const dialog = makeDialog({ answers: [], dismissed: 0 });

    for (const width of [60, 39, 20, 10]) {
      for (const line of dialog.render(width)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });

  it('strips control sequences from the question and the title', () => {
    const dialog = new SuperAgentAttentionDialogComponent({
      ticketTitle: 'Ticket\u001B]0;pwned\u0007',
      question: 'Retry\u001B[2J or stop?',
      onAnswer: () => {},
      onDismiss: () => {},
    });
    dialog.focused = true;

    const rendered = strip(dialog.render(60).join('\n'));

    expect(rendered).not.toContain('\u001B]0;');
    expect(rendered).not.toContain('\u001B[2J');
    expect(rendered).toContain('Retry or stop?');
  });

  it('caps a very long question', () => {
    const dialog = new SuperAgentAttentionDialogComponent({
      ticketTitle: 'Ticket',
      question: Array.from({ length: 40 }, (_, index) => `line ${String(index)}`).join('\n'),
      onAnswer: () => {},
      onDismiss: () => {},
    });
    dialog.focused = true;

    const rendered = strip(dialog.render(60).join('\n'));

    expect(rendered).toContain('line 0');
    expect(rendered).not.toContain('line 39');
  });
});
