import { Spacer, type Component } from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT, type DomComponent } from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  SurveyPanelComponent,
  type SurveyPanelActions,
  type SurveyPanelView,
} from '#/tui/components/panes/survey-panel';
import { currentTheme } from '#/tui/theme';
import { darkColors, lightColors } from '#/tui/theme/colors';
import { invalidateThemedContent } from '#/tui/tui-state';

import {
  expectSameBothWays,
  settle,
  showOnDomHost,
  type Screen,
  type Shown,
  type Step,
} from '../../../helpers/element-parity';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

const DEFAULT_BACKGROUND = '0:-1';

function shown(component: Component): Shown {
  return Object.assign(component, { focused: false });
}

function linesOf(panel: SurveyPanelComponent): Shown {
  return { focused: false, render: (width) => panel.render(width), invalidate: () => {} };
}

const mount = (state: Screen['state'], panel: Shown): void => {
  state.surveyContainer.addChild(new Spacer(1));
  state.surveyContainer.addChild(panel);
  state.ui.setFocus(state.editor);
};

const CHANGES: readonly Partial<SurveyPanelView>[] = [
  { hoverIndex: 0 },
  { hoverIndex: 1 },
  { hoverIndex: 3 },
  { hoverIndex: undefined, phase: 'pending', response: 'bad' },
  { response: 'good' },
  { phase: 'thanks' },
  { phase: 'open', response: undefined, hoverIndex: 2 },
];

async function renderSettled(screen: Screen): Promise<void> {
  await new Promise<void>((resolve) => process.nextTick(resolve));
  screen.state.ui.renderNow();
  await screen.vt.flush();
}

function expectSurveySameAsLines(width: number, changes: readonly Partial<SurveyPanelView>[]): Promise<unknown> {
  const views: SurveyPanelView[] = [];
  let panel: SurveyPanelComponent | undefined;
  const viewOf = (screen: Screen): SurveyPanelView =>
    screen.state.surveyContainer.children.at(-1) === panel ? views[1]! : views[0]!;
  return expectSameBothWays(
    (_record, linesOnly) => {
      const view: SurveyPanelView = { phase: 'open' };
      views.push(view);
      if (linesOnly) return linesOf(new SurveyPanelComponent(view));
      panel = new SurveyPanelComponent(view);
      return shown(panel);
    },
    [
      () => {
        expect(panel?.['elements']?.root.isConnected).toBe(true);
      },
      ...changes.map(
        (change): Step =>
          (screen) => {
            Object.assign(viewOf(screen), change);
            screen.state.ui.requestRender();
          },
      ),
    ],
    { width, height: 30, mount, settle: renderSettled },
  );
}

async function showSurvey(view: SurveyPanelView, actions: SurveyPanelActions, width = 100): Promise<Screen> {
  const panel = new SurveyPanelComponent(view, actions);
  const screen = await showOnDomHost(shown(panel), { width, height: 30, mount });
  screen.vt.sendInput('\u001B]11;rgb:1818/1818/1818\u0007');
  screen.vt.sendInput('\u001B[?1;2c');
  screen.state.ui.setFocus(screen.state.editor);
  await settle(screen);
  expect(panel['elements']?.root.isConnected).toBe(true);
  return screen;
}

function find(screen: Screen, text: string): { x: number; y: number } {
  const rows = screen.vt.getViewport();
  const y = rows.findIndex((row) => row.includes(text));
  if (y < 0) throw new Error(`no "${text}" on the screen:\n${rows.join('\n')}`);
  return { x: rows[y]!.indexOf(text), y };
}

function send(screen: Screen, code: number, final: 'M' | 'm', { x, y }: { x: number; y: number }): void {
  screen.vt.sendInput(`\u001B[<${String(code)};${String(x + 1)};${String(y + 1)}${final}`);
}

function background(screen: Screen, { x, y }: { x: number; y: number }): string {
  const cell = screen.vt.getCell(x, y);
  return `${String(cell.bgMode)}:${String(cell.bg)}`;
}

function recorder(): { readonly calls: string[]; readonly actions: SurveyPanelActions } {
  const calls: string[] = [];
  return {
    calls,
    actions: {
      choose: (index) => calls.push(`choose ${String(index)}`),
      undo: () => calls.push('undo'),
    },
  };
}

let chalkLevel = chalk.level;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  chalkLevel = chalk.level;
  chalk.level = 3;
});

afterEach(() => {
  copies.length = 0;
  vi.useRealTimers();
  chalk.level = chalkLevel;
  currentTheme.setPalette(darkColors);
});

describe('SurveyPanelComponent on the new host', () => {
  it('draws the question, the options in a row or a column, and the status lines as the lines did', { timeout: 60_000 }, async () => {
    for (const width of [14, 16, 20, 28, 34, 39, 40, 41, 60, 100]) {
      await expectSurveySameAsLines(width, width < 35 ? [CHANGES[0]!, CHANGES[2]!, CHANGES.at(-1)!] : CHANGES);
    }
  });

  it('draws as the lines did after a theme switch', async () => {
    await expectSameBothWays(
      (_record, linesOnly) => {
        const panel = new SurveyPanelComponent({ phase: 'open', hoverIndex: 1 });
        return linesOnly ? linesOf(panel) : shown(panel);
      },
      [
        (screen) => {
          currentTheme.setPalette(lightColors);
          invalidateThemedContent(screen.state);
          screen.state.ui.requestRender();
        },
      ],
      { width: 100, height: 30, mount },
    );
  });

  it('ends a cut status line with one …, where the lines end it with ...', async () => {
    const views: SurveyPanelView[] = [
      { phase: 'pending', response: 'good' },
      { phase: 'pending', response: 'good' },
    ];
    const screens = [
      await showOnDomHost(linesOf(new SurveyPanelComponent(views[0]!)), { width: 26, height: 30, mount }),
      await showSurvey(views[1]!, recorder().actions, 26),
    ];
    try {
      await Promise.all(screens.map((screen) => settle(screen)));
      const rows = screens.map((screen) => screen.vt.getViewport().find((row) => row.includes('Feedback'))?.trimEnd());
      expect(rows).toEqual([' ● Feedback: Good · [e...', ' ● Feedback: Good · [esc…']);
      for (const view of views) view.response = 'fine';
      for (const screen of screens) screen.state.ui.requestRender();
      await Promise.all(screens.map((screen) => settle(screen)));
      const narrow = await Promise.all(
        [linesOf(new SurveyPanelComponent(views[0]!)), shown(new SurveyPanelComponent(views[1]!))].map((panel) =>
          showOnDomHost(panel, { width: 16, height: 30, mount }),
        ),
      );
      try {
        await Promise.all(narrow.map((screen) => settle(screen)));
        expect(narrow.map((screen) => screen.vt.getViewport().find((row) => row.includes('●'))?.trimEnd())).toEqual([
          ' ● Feedback:...',
          ' ● Feedback: F…',
        ]);
      } finally {
        for (const screen of narrow) screen.state.ui.stop();
      }
    } finally {
      for (const screen of screens) screen.state.ui.stop();
    }
  });

  it('rates on a release inside an option, with the hover and pressed backgrounds, and cancels on a drag out', async () => {
    const { calls, actions } = recorder();
    const screen = await showSurvey({ phase: 'open' }, actions);
    try {
      const fine = find(screen, '2: Fine');
      expect(background(screen, fine)).toBe(DEFAULT_BACKGROUND);
      send(screen, 35, 'M', fine);
      await settle(screen);
      const hovered = background(screen, fine);
      expect(hovered).not.toBe(DEFAULT_BACKGROUND);
      expect(background(screen, { x: fine.x - 1, y: fine.y })).toBe(DEFAULT_BACKGROUND);
      send(screen, 0, 'M', fine);
      await settle(screen);
      const pressed = background(screen, fine);
      expect(pressed).not.toBe(hovered);
      expect(pressed).not.toBe(DEFAULT_BACKGROUND);
      send(screen, 32, 'M', { x: fine.x + 9, y: fine.y });
      send(screen, 0, 'm', { x: fine.x + 9, y: fine.y });
      await settle(screen);
      expect(calls).toEqual([]);
      expect(background(screen, fine)).toBe(DEFAULT_BACKGROUND);
      send(screen, 0, 'M', fine);
      send(screen, 0, 'm', fine);
      await settle(screen);
      expect(calls).toEqual(['choose 1']);
      expect(background(screen, fine)).toBe(hovered);
      expect(screen.state.ui.getFocusedComponent()).toBe(screen.state.editor);
    } finally {
      screen.state.ui.stop();
    }
  });

  it('rates on a release back inside the pressed option after a drag out', async () => {
    const { calls, actions } = recorder();
    const screen = await showSurvey({ phase: 'open' }, actions);
    try {
      const fine = find(screen, '2: Fine');
      send(screen, 0, 'M', fine);
      send(screen, 32, 'M', { x: fine.x + 9, y: fine.y });
      await settle(screen);
      expect(calls).toEqual([]);
      send(screen, 32, 'M', fine);
      send(screen, 0, 'm', fine);
      await settle(screen);
      expect(calls).toEqual(['choose 1']);
    } finally {
      screen.state.ui.stop();
    }
  });

  it('rates from a column of options on a narrow screen, lighting only the label', async () => {
    const { calls, actions } = recorder();
    const screen = await showSurvey({ phase: 'open' }, actions, 30);
    try {
      const good = find(screen, '3: Good');
      expect(find(screen, '2: Fine').y).toBe(good.y - 1);
      send(screen, 35, 'M', good);
      await settle(screen);
      expect(background(screen, good)).not.toBe(DEFAULT_BACKGROUND);
      expect(background(screen, { x: good.x + '3: Good'.length, y: good.y })).toBe(DEFAULT_BACKGROUND);
      send(screen, 0, 'M', good);
      send(screen, 0, 'm', good);
      const dismiss = find(screen, '0: Dismiss');
      send(screen, 0, 'M', dismiss);
      send(screen, 0, 'm', dismiss);
      await settle(screen);
      expect(calls).toEqual(['choose 2', 'choose 3']);
    } finally {
      screen.state.ui.stop();
    }
  });

  it('keeps the keyboard fill on a highlighted option under the pointer', async () => {
    const screen = await showSurvey({ phase: 'open', hoverIndex: 2 }, recorder().actions);
    try {
      const good = find(screen, '3: Good');
      const highlighted = background(screen, good);
      expect(highlighted).not.toBe(DEFAULT_BACKGROUND);
      send(screen, 35, 'M', good);
      await settle(screen);
      expect(background(screen, good)).toBe(highlighted);
    } finally {
      screen.state.ui.stop();
    }
  });

  it('undoes from the undo button while pending, and has no buttons in the thanks line', async () => {
    const { calls, actions } = recorder();
    const view: SurveyPanelView = { phase: 'pending', response: 'bad' };
    const screen = await showSurvey(view, actions);
    try {
      const undo = find(screen, '[escape: undo]');
      send(screen, 35, 'M', undo);
      await settle(screen);
      expect(background(screen, undo)).not.toBe(DEFAULT_BACKGROUND);
      expect(background(screen, find(screen, 'Feedback'))).toBe(DEFAULT_BACKGROUND);
      send(screen, 0, 'M', undo);
      send(screen, 0, 'm', undo);
      await settle(screen);
      expect(calls).toEqual(['undo']);
      view.phase = 'thanks';
      screen.state.ui.requestRender();
      await settle(screen);
      const thanks = find(screen, 'Thanks for your feedback!');
      send(screen, 35, 'M', thanks);
      send(screen, 0, 'M', thanks);
      send(screen, 0, 'm', thanks);
      await settle(screen);
      expect(background(screen, thanks)).toBe(DEFAULT_BACKGROUND);
      expect(calls).toEqual(['undo']);
    } finally {
      screen.state.ui.stop();
    }
  });

  it('leaves the survey out of a copy across it', async () => {
    const screen = await showSurvey({ phase: 'open' }, recorder().actions);
    try {
      const transcript = find(screen, 'transcript line 2');
      const dismiss = find(screen, '0: Dismiss');
      send(screen, 0, 'M', transcript);
      send(screen, 32, 'M', { x: dismiss.x + '0: Dismiss'.length, y: dismiss.y });
      send(screen, 0, 'm', { x: dismiss.x + '0: Dismiss'.length, y: dismiss.y });
      for (let frame = 0; frame < 20 && copies.length === 0; frame++) await screen.vt.waitForRender();
      expect(copies.join('\n')).not.toMatch(/Kimi doing|Bad|Dismiss/);
    } finally {
      screen.state.ui.stop();
    }
  });

  it('handles presses, drags and clicks directly on its element tree without handleMouse', async () => {
    const { calls, actions } = recorder();
    const view: SurveyPanelView = { phase: 'open' };
    const panel = new SurveyPanelComponent(view, actions);
    const elementOnly: Shown & DomComponent = {
      focused: false,
      render: () => [],
      invalidate: () => {},
      [DOM_ELEMENT]: () => panel[DOM_ELEMENT](),
    };
    const screen = await showOnDomHost(elementOnly, {
      width: 100,
      height: 30,
      mount: (state, item) => {
        state.surveyContainer.addChild(new Spacer(1));
        state.surveyContainer.addChild(item);
        state.ui.setFocus(state.editor);
      },
    });
    try {
      screen.state.ui.setFocus(screen.state.editor);
      screen.vt.sendInput('\u001B]11;rgb:1818/1818/1818\u0007');
      screen.vt.sendInput('\u001B[?1;2c');
      panel.consumeLayoutChange();
      screen.state.ui.requestRender();
      await settle(screen);
      const fine = find(screen, '2: Fine');
      send(screen, 35, 'M', fine);
      await settle(screen);
      const hovered = background(screen, fine);
      expect(hovered).not.toBe(DEFAULT_BACKGROUND);
      send(screen, 0, 'M', fine);
      await settle(screen);
      expect(background(screen, fine)).not.toBe(hovered);
      send(screen, 32, 'M', { x: fine.x + 9, y: fine.y });
      send(screen, 32, 'M', fine);
      send(screen, 0, 'm', fine);
      await settle(screen);
      expect(calls).toEqual(['choose 1']);
      view.phase = 'pending';
      view.response = 'fine';
      panel.consumeLayoutChange();
      screen.state.ui.requestRender();
      await settle(screen);
      const undo = find(screen, '[escape: undo]');
      send(screen, 0, 'M', undo);
      send(screen, 0, 'm', undo);
      await settle(screen);
      expect(calls).toEqual(['choose 1', 'undo']);
      expect(screen.state.ui.getFocusedComponent()).toBe(screen.state.editor);
      expect('handleMouse' in panel).toBe(false);
    } finally {
      screen.state.ui.stop();
    }
  });
});
