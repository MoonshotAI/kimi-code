import { BUSINESS_MEMBERSHIP_REVOKED_MESSAGE } from '@moonshot-ai/kimi-code-sdk/lite';
import { visibleWidth } from '@moonshot-ai/pi-tui';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { showUsage } from '#/tui/commands/info';
import { styledPanelLine, usageReportParts, UsagePanelComponent } from '#/tui/components/messages/usage-panel';
import { currentTheme, darkColors, lightColors } from '#/tui/theme';

afterEach(() => {
  currentTheme.setPalette(darkColors);
});

function strip(text: string): string {
  return text.replaceAll(/\u001B\[[0-9;]*m/g, '');
}

describe('UsagePanelComponent', () => {
  it('formats session, context, and managed usage sections', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-28T00:00:00Z'));
    try {
      const lines = usageReportParts({
        sessionUsage: {
          byModel: {
            kimi: {
              inputOther: 1000,
              inputCacheRead: 500,
              inputCacheCreation: 500,
              output: 250,
            },
          },
        },
        contextUsage: 0.25,
        contextTokens: 2500,
        maxContextTokens: 10000,
        managedUsage: {
          rows: [
            {
              name: 'daily',
              usedRatio: 0.2,
              resetAt: new Date(Date.now() + 3600_000).toISOString(),
            },
          ],
        },
      }).map(styledPanelLine).map(strip);

      expect(lines).toContain('Session usage');
      expect(lines).toContain('  kimi  input 2k  output 250  total 2.2k');
      expect(lines).toContain('Context window');
      expect(lines.join('\n')).toContain('25%');
      expect(lines).toContain('Plan usage');
      expect(lines.join('\n')).toContain('daily');
      expect(lines.join('\n')).toContain('20% used');
      expect(lines.join('\n')).toContain('resets in 1h');
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders plan usage rows with their names and the monthly breakdown line', () => {
    const lines = usageReportParts({
      sessionUsage: { byModel: {} },
      contextUsage: 0,
      contextTokens: 0,
      maxContextTokens: 0,
      managedUsage: {
        rows: [
          { name: '5h limit', usedRatio: 0.2 },
          {
            name: 'Monthly limit',
            usedRatio: 0.4,
            breakdown: { kimiRatio: 0.15, codeRatio: 0.25 },
          },
        ],
      },
    }).map(styledPanelLine).map(strip);

    const output = lines.join('\n');
    expect(output).toContain('5h limit');
    expect(output).toContain('Monthly limit');
    expect(output).toContain('40% used');
    expect(output).toContain('kimi 15% · code 25%');
  });

  it('shows "reset" when the reset timestamp is already in the past', () => {
    const lines = usageReportParts({
      sessionUsage: { byModel: {} },
      contextUsage: 0,
      contextTokens: 0,
      maxContextTokens: 0,
      managedUsage: {
        rows: [
          {
            name: 'daily',
            usedRatio: 0.1,
            resetAt: new Date(Date.now() - 60_000).toISOString(),
          },
        ],
      },
    }).map(styledPanelLine).map(strip);

    expect(lines.join('\n')).toContain('reset');
    expect(lines.join('\n')).not.toContain('resets in');
  });

  it('formats extra usage with a monthly limit', () => {
    const lines = usageReportParts({
      sessionUsage: { byModel: {} },
      contextUsage: 0,
      contextTokens: 0,
      maxContextTokens: 0,
      managedUsage: {
        rows: [],
        extraUsage: {
          balanceCents: 10000,
          totalCents: 20000,
          monthlyChargeLimitEnabled: true,
          monthlyChargeLimitCents: 20000,
          monthlyUsedCents: 5000,
          currency: 'USD',
        },
      },
    }).map(styledPanelLine).map(strip);

    const output = lines.join('\n');
    expect(lines).toContain('Extra Usage');
    expect(output).toContain('Balance');
    expect(output).toContain('100.00');
    expect(output).toContain('Used this month');
    expect(output).toContain('50.00');
    expect(output).toContain('Monthly limit');
    expect(output).toContain('200.00');
    expect(output).toContain('░');
  });

  it('formats extra usage without a monthly limit and omits the progress bar', () => {
    const lines = usageReportParts({
      sessionUsage: { byModel: {} },
      contextUsage: 0,
      contextTokens: 0,
      maxContextTokens: 0,
      managedUsage: {
        rows: [],
        extraUsage: {
          balanceCents: 18208,
          totalCents: 40000,
          monthlyChargeLimitEnabled: false,
          monthlyChargeLimitCents: 0,
          monthlyUsedCents: 21792,
          currency: 'CNY',
        },
      },
    }).map(styledPanelLine).map(strip);

    const output = lines.join('\n');
    expect(lines).toContain('Extra Usage');
    expect(output).toContain('Balance');
    expect(output).toContain('¥182.08');
    expect(output).toContain('Used this month');
    expect(output).toContain('¥217.92');
    expect(output).toContain('Monthly limit');
    expect(output).toContain('Unlimited');
    expect(output).not.toContain('░');
    expect(output).not.toContain('█');
  });

  it('omits the extra usage section when extraUsage is omitted or null', () => {
    for (const extraUsage of [undefined, null]) {
      const lines = usageReportParts({
        sessionUsage: { byModel: {} },
        contextUsage: 0,
        contextTokens: 0,
        maxContextTokens: 0,
        managedUsage: { rows: [], extraUsage },
      }).map(styledPanelLine).map(strip);

      expect(lines).not.toContain('Extra Usage');
    }
  });

  it('formats extra usage with CNY currency', () => {
    const lines = usageReportParts({
      sessionUsage: { byModel: {} },
      contextUsage: 0,
      contextTokens: 0,
      maxContextTokens: 0,
      managedUsage: {
        rows: [],
        extraUsage: {
          balanceCents: 10000,
          totalCents: 20000,
          monthlyChargeLimitEnabled: true,
          monthlyChargeLimitCents: 20000,
          monthlyUsedCents: 5000,
          currency: 'CNY',
        },
      },
    }).map(styledPanelLine).map(strip);

    const output = lines.join('\n');
    expect(output).toContain('Balance');
    expect(output).toContain('100.00');
    expect(output).toContain('Used this month');
    expect(output).toContain('50.00');
    expect(output).toContain('Monthly limit');
    expect(output).toContain('200.00');
  });

  it('aligns the currency symbol and decimal point across extra usage rows', () => {
    const lines = usageReportParts({
      sessionUsage: { byModel: {} },
      contextUsage: 0,
      contextTokens: 0,
      maxContextTokens: 0,
      managedUsage: {
        rows: [],
        extraUsage: {
          balanceCents: 15901,
          totalCents: 300000,
          monthlyChargeLimitEnabled: true,
          monthlyChargeLimitCents: 300000,
          monthlyUsedCents: 24099,
          currency: 'CNY',
        },
      },
    }).map(styledPanelLine).map(strip);

    const extraRows = lines.filter((line) => line.includes('¥'));
    expect(extraRows).toHaveLength(3);
    expect(new Set(extraRows.map((line) => line.indexOf('¥'))).size).toBe(1);
    expect(new Set(extraRows.map((line) => line.length)).size).toBe(1);
  });

  it('shows an empty-hint instead of an error when there is no session yet', async () => {
    const added: string[] = [];
    const host = {
      session: undefined,
      state: {
        appState: {
          model: 'kimi',
          availableModels: {},
          contextUsage: 0,
          contextTokens: 0,
          maxContextTokens: 1_000_000,
        },
        transcriptContainer: {
          addChild: (component: { render(width: number): string[] }) => {
            added.push(...component.render(80).map(strip));
          },
        },
        ui: { requestRender: () => {} },
      },
    };

    await showUsage(host as never);

    const output = added.join('\n');
    expect(output).toContain('No token usage recorded yet.');
    expect(output).not.toContain('No active session');
  });

  it('wraps preformatted usage lines in a bordered panel', () => {
    const component = new UsagePanelComponent(() => ['Session usage'], 'primary');
    const output = component.render(80).map(strip);

    expect(output[0]).toContain(' Usage ');
    expect(output[1]).toContain('Session usage');
  });

  it('truncates lines wider than the terminal so the panel never overflows', () => {
    const longLine = 'error: ' + 'x'.repeat(200);
    const component = new UsagePanelComponent(() => [longLine], 'primary');
    const width = 60;

    const output = component.render(width);

    for (const line of output) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(width);
    }
  });

  it('keeps the bordered panel within narrow terminal widths', () => {
    const component = new UsagePanelComponent(() => ['Session usage', '  kimi  input 2.0k'], 'primary');

    for (const width of [39, 24, 20, 10, 4, 1]) {
      for (const line of component.render(width)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });

  it('rebuilds its body from the active palette on invalidate', () => {
    const component = new UsagePanelComponent(() => [`text=${currentTheme.color('text')}`], 'primary');
    const bodyOf = (): string => {
      const line = component.render(80).map(strip).find((l) => l.includes('text='));
      if (line === undefined) throw new Error('body line not found');
      return line;
    };

    expect(bodyOf()).toContain(darkColors.text);
    currentTheme.setPalette(lightColors);
    component.invalidate();
    expect(bodyOf()).toContain(lightColors.text);
  });

  it('formats /usage membership revocation with the active workspace name before clearing managedWorkspace', async () => {
    const added: string[] = [];
    const appState: Record<string, unknown> = {
      model: 'k2',
      availableModels: {
        k2: { provider: 'managed:kimi-code', model: 'kimi-k2', maxContextSize: 100_000 },
      },
      contextUsage: 0,
      contextTokens: 0,
      maxContextTokens: 100_000,
      managedWorkspace: {
        hasBusinessWorkspace: true,
        workspaceName: 'Acme Corp',
        statusWorkspaceLine: 'Alice · Acme Corp',
      },
    };
    const handleBusinessMembershipRevoked = vi.fn(() => {
      appState['managedWorkspace'] = null;
    });
    const host = {
      session: undefined,
      harness: {
        auth: {
          getManagedUsage: vi.fn(async () => ({
            kind: 'error',
            status: 401,
            message: BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
          })),
        },
      },
      authFlow: { handleBusinessMembershipRevoked },
      state: {
        appState,
        transcriptContainer: {
          addChild: (component: { render(width: number): string[] }) => {
            added.push(...component.render(200).map(strip));
          },
        },
        ui: { requestRender: vi.fn() },
      },
    };

    await showUsage(host as never);

    expect(handleBusinessMembershipRevoked).toHaveBeenCalledTimes(1);
    expect(appState['managedWorkspace']).toBeNull();
    expect(added.join('\n')).toContain(
      'You have been removed from Acme Corp. Run /login to sign in to another workspace, or contact your workspace administrator.',
    );
  });

  it('falls back to "your business workspace" when /usage hits revocation without a known workspace name', async () => {
    const added: string[] = [];
    const handleBusinessMembershipRevoked = vi.fn();
    const host = {
      session: undefined,
      harness: {
        auth: {
          getManagedUsage: vi.fn(async () => ({
            kind: 'error',
            status: 401,
            message: BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
          })),
        },
      },
      authFlow: { handleBusinessMembershipRevoked },
      state: {
        appState: {
          model: 'k2',
          availableModels: {
            k2: { provider: 'managed:kimi-code', model: 'kimi-k2', maxContextSize: 100_000 },
          },
          contextUsage: 0,
          contextTokens: 0,
          maxContextTokens: 100_000,
          managedWorkspace: null,
        },
        transcriptContainer: {
          addChild: (component: { render(width: number): string[] }) => {
            added.push(...component.render(200).map(strip));
          },
        },
        ui: { requestRender: vi.fn() },
      },
    };

    await showUsage(host as never);

    expect(handleBusinessMembershipRevoked).toHaveBeenCalledTimes(1);
    expect(added.join('\n')).toContain(
      'You have been removed from your business workspace. Run /login to sign in to another workspace, or contact your workspace administrator.',
    );
  });
});
