import { describe, expect, it, mock } from 'bun:test';

import type { Event } from '@moonshot-ai/kimi-code-sdk';
import { Container } from '@moonshot-ai/pi-tui';

import { DraftReviewActivityController } from '#/tui/controllers/draft-review-activity';
import { createFakeClock } from '#test/helpers/fake-clock';

void mock.module('#/i18n', () => ({
  t: (key: string, params?: Record<string, string | number>): string => {
    const translations: Record<string, string> = {
      'tui.messages.draftReviewPhases.starting': 'starting the independent review…',
      'tui.messages.draftReviewPhases.thinking': 'checking the draft against the repository…',
      'tui.messages.draftReviewPhases.tool': 'checking {{tool}}…',
      'tui.messages.draftReviewPhases.writing': 'writing the review verdict…',
      'tui.messages.draftReviewPhases.hintCollapsed': 'ctrl+o for steps',
      'tui.messages.draftReviewPhases.hintExpanded': 'ctrl+o to collapse',
    };
    const msg = translations[key] ?? key;
    if (params === undefined) return msg;
    let result = msg;
    for (const [k, v] of Object.entries(params)) {
      result = result.replaceAll(`{{${k}}}`, String(v));
    }
    return result;
  },
}));

function strip(text: string): string {
  return text.replaceAll(/\u001B\[[0-9;]*m/g, '');
}

function makeHarness() {
  const activityContainer = new Container();
  const requestRender = mock();
  const host = {
    state: {
      ui: { requestRender, requestAnimationFrame: () => 0, cancelAnimationFrame: () => {} },
      activityContainer,
      renderClock: createFakeClock(0),
    },
  };
  const controller = new DraftReviewActivityController(host as never);
  const rows = (): readonly string[] => activityContainer.render(80).map((line) => strip(line));
  return { controller, activityContainer, rows, requestRender };
}

function event(type: string, rest: Record<string, unknown> = {}): Event {
  return { type, agentId: 'agent-review', sessionId: 's1', ...rest } as unknown as Event;
}

describe('DraftReviewActivityController', () => {
  it('mounts one row and starts at the review phase', () => {
    const h = makeHarness();
    h.controller.begin();

    expect(h.controller.active).toBe(true);
    expect(h.activityContainer.children).toHaveLength(1);
    expect(h.rows().join('\n')).toContain('starting the independent review…');
  });

  it('shows which tool the reviewer is running', () => {
    const h = makeHarness();
    h.controller.begin();
    h.controller.applyEvent(
      event('tool.call.started', {
        name: 'Grep',
        args: { pattern: 'emitAgentRunSpawned' },
        toolCallId: 'c1',
      }),
    );

    expect(h.rows().join('\n')).toContain('checking Grep emitAgentRunSpawned…');
  });

  it('returns to thinking after a tool result and writes on assistant text', () => {
    const h = makeHarness();
    h.controller.begin();
    h.controller.applyEvent(
      event('tool.call.started', { name: 'Read', args: { path: 'a.ts' }, toolCallId: 'c1' }),
    );
    h.controller.applyEvent(event('tool.result', { toolCallId: 'c1' }));
    expect(h.rows().join('\n')).toContain('checking the draft against the repository…');

    h.controller.applyEvent(event('assistant.delta', { delta: 'verdict' }));
    expect(h.rows().join('\n')).toContain('writing the review verdict…');
  });

  it('expands into the recent steps and folds back', () => {
    const h = makeHarness();
    h.controller.begin();
    h.controller.applyEvent(
      event('tool.call.started', { name: 'Read', args: { path: 'a.ts' }, toolCallId: 'c1' }),
    );
    h.controller.applyEvent(event('tool.result', { toolCallId: 'c1' }));

    expect(h.rows()).toHaveLength(1);
    expect(h.controller.toggleExpanded()).toBe(true);
    expect(h.rows().length).toBeGreaterThan(1);
    expect(h.rows().join('\n')).toContain('checking Read a.ts…');
    expect(h.rows().join('\n')).toContain('ctrl+o to collapse');

    expect(h.controller.toggleExpanded()).toBe(true);
    expect(h.rows()).toHaveLength(1);
  });

  it('re-attaches after the activity pane clears the container', () => {
    const h = makeHarness();
    h.controller.begin();
    h.activityContainer.clear();

    h.controller.applyEvent(
      event('tool.call.started', { name: 'Glob', args: { pattern: '*.ts' }, toolCallId: 'c1' }),
    );

    expect(h.activityContainer.children).toHaveLength(1);
    expect(h.rows().join('\n')).toContain('checking Glob *.ts…');
  });

  it('clears the row and is safe to clear twice', () => {
    const h = makeHarness();
    h.controller.begin();
    h.controller.clear();
    h.controller.clear();

    expect(h.controller.active).toBe(false);
    expect(h.activityContainer.children).toHaveLength(0);
  });
});
