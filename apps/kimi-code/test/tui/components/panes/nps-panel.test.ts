import {
  resetCapabilitiesCache,
  setCapabilityOverrides,
  Spacer,
  visibleWidth,
  type Component,
} from '@moonshot-ai/pi-tui';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  NpsPanelComponent,
  type NpsPanelActions,
  type NpsPanelView,
} from '#/tui/components/panes/nps-panel';
import { setLocale } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import { darkColors } from '#/tui/theme/colors';

import {
  expectSameBothWays,
  settle,
  showOnDomHost,
  type Screen,
  type Shown,
} from '../../../helpers/element-parity';

function stripControlSequences(text: string): string {
  return text
    .replaceAll(/\u001B\]8;;[^\u001B\u0007]*(?:\u001B\\|\u0007)/g, '')
    .replaceAll(/\u001B\[[0-9;]*m/g, '');
}

function shown(component: Component): Shown {
  return Object.assign(component, { focused: false });
}

function linesOf(panel: NpsPanelComponent): Shown {
  return { focused: false, render: (width) => panel.render(width), invalidate: () => {} };
}

const mount = (state: Screen['state'], panel: Shown): void => {
  state.surveyContainer.addChild(new Spacer(1));
  state.surveyContainer.addChild(panel);
  state.ui.setFocus(state.editor);
};

function createView(overrides: Partial<NpsPanelView> = {}): NpsPanelView {
  return {
    phase: 'open',
    fullUrl: 'https://survey.example.com/nps?source=cli_bar&session_id=s1&turn_id=5',
    linkText: {
      zh: '花 3 分钟给 Kimi Code 打个分',
      en: 'Rate Kimi Code in 3 minutes',
    },
    subText: {
      zh: '有机会获得月度会员',
      en: 'for a chance at a 1-month membership',
    },
    ...overrides,
  };
}

function find(screen: Screen, text: string): { x: number; y: number } {
  const rows = screen.vt.getViewport();
  const y = rows.findIndex((row) => row.includes(text));
  if (y < 0) throw new Error(`no "${text}" on the screen:\n${rows.join('\n')}`);
  return { x: rows[y]!.indexOf(text), y };
}

function click(screen: Screen, target: { x: number; y: number }): void {
  const col = String(target.x + 1);
  const row = String(target.y + 1);
  screen.vt.sendInput(`\u001B[<0;${col};${row}M`);
  screen.vt.sendInput(`\u001B[<0;${col};${row}m`);
}

describe('NpsPanelComponent', () => {
  const previousChalkLevel = chalk.level;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    chalk.level = 3;
    setLocale('en');
    setCapabilityOverrides({ hyperlinks: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    chalk.level = previousChalkLevel;
    setLocale('en');
    setCapabilityOverrides({});
    resetCapabilitiesCache();
    currentTheme.setPalette(darkColors);
  });

  it('renders OSC 8 hyperlink, two-space separators, narrow 2-column hanging indent, and thanks line', () => {
    const view = createView();
    const wide = new NpsPanelComponent(view).render(100);
    expect(wide).toHaveLength(1);
    expect(wide[0]).toContain(
      '\u001B]8;;https://survey.example.com/nps?source=cli_bar&session_id=s1&turn_id=5\u001B\\',
    );
    expect(stripControlSequences(wide[0]!)).toBe(
      '● Rate Kimi Code in 3 minutes  for a chance at a 1-month membership  [esc]',
    );

    // Narrow width wraps with 2-column left indent on continuation lines and keeps [esc] intact
    const narrow = new NpsPanelComponent(view).render(42).map(stripControlSequences);
    expect(narrow.length).toBeGreaterThan(1);
    expect(narrow[0]?.startsWith('● ')).toBe(true);
    for (const continuation of narrow.slice(1)) {
      expect(continuation.startsWith('  ')).toBe(true);
      expect(visibleWidth(continuation)).toBeLessThanOrEqual(42);
    }
    expect(narrow.at(-1)?.endsWith('[esc]')).toBe(true);

    setLocale('zh');
    const thanks = new NpsPanelComponent({ ...view, phase: 'thanks' }).render(80);
    expect(thanks.map(stripControlSequences)).toEqual(['● 感谢你的反馈！']);
  });

  it('renders identically across legacy line mode and TuiDomScreen and dispatches mouse clicks', async () => {
    for (const width of [36, 52, 100]) {
      const views: NpsPanelView[] = [];
      await expectSameBothWays(
        (_record, linesOnly) => {
          const view = createView();
          views.push(view);
          const panel = new NpsPanelComponent(view);
          return linesOnly ? linesOf(panel) : shown(panel);
        },
        [
          (screen) => {
            const active = views[screen.state.surveyContainer.children.length > 0 ? 0 : 1];
            if (active !== undefined) {
              for (const v of views) v.phase = 'thanks';
            }
            screen.state.ui.requestRender();
          },
        ],
        { width, height: 24, mount },
      );
    }

    const calls: string[] = [];
    const actions: NpsPanelActions = {
      openLink: () => calls.push('openLink'),
      dismiss: () => calls.push('dismiss'),
    };
    const view = createView();
    const panel = new NpsPanelComponent(view, actions);
    const screen = await showOnDomHost(shown(panel), { width: 100, height: 24, mount });
    try {
      screen.vt.sendInput('\u001B]11;rgb:1818/1818/1818\u0007');
      screen.vt.sendInput('\u001B[?1;2c');
      await settle(screen);

      click(screen, find(screen, 'Rate Kimi Code'));
      await settle(screen);
      expect(calls).toEqual(['openLink']);

      click(screen, find(screen, '[esc]'));
      await settle(screen);
      expect(calls).toEqual(['openLink', 'dismiss']);
    } finally {
      screen.state.ui.stop();
    }
  });
});
