import { TuiDomScreen, type TUI } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  type DomComponent,
  type Element,
  type TextBlock,
} from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import { describe, expect, it, vi } from 'vitest';

import { BannerComponent, BannerView } from '#/tui/components/chrome/banner';
import { DeviceCodeBoxComponent, DeviceCodeBoxView } from '#/tui/components/chrome/device-code-box';
import { FooterComponent } from '#/tui/components/chrome/footer';
import { MoonLoader, MoonLoaderView } from '#/tui/components/chrome/moon-loader';
import { NotifyPanelComponent } from '#/tui/components/chrome/notify-panel';
import { Toast } from '#/tui/components/chrome/toast';
import { WelcomeComponent, WelcomeView } from '#/tui/components/chrome/welcome';
import { CompletionList, CompletionMenu } from '#/tui/components/editor/completion-menu';
import { Composer } from '#/tui/components/editor/composer';
import { ComposerView } from '#/tui/components/editor/composer-view';
import { ImagePreview } from '#/tui/components/editor/image-preview';
import { PromptHistory } from '#/tui/components/editor/prompt-history';
import { ActivityPaneComponent, LastTurnSummary } from '#/tui/components/panes/activity-pane';
import { QueuePaneComponent } from '#/tui/components/panes/queue-pane';
import { SurveyPanelComponent } from '#/tui/components/panes/survey-panel';
import { currentTheme } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';
import { createEditorTheme } from '#/tui/theme/pi-tui-theme';
import { ImageAttachmentStore } from '#/tui/utils/image-attachment-store';
import { instant } from '#/tui/utils/turn-timeline';

import { expectCleanComponentLifecycle } from '../helpers/component-lifecycle';
import { parityAppState } from '../helpers/element-parity';

const DOCK_LAYOUT = { maxBodyRows: 4 };
const BANNER = {
  key: 'banner',
  tag: 'New',
  mainText: 'Goals can now run for hours.',
  subText: 'See /goal',
  display: 'once',
} as const;
const DEVICE_CODE = {
  title: 'Sign in',
  url: 'https://example.test/device',
  code: 'ABCD-1234',
  hint: 'Press Ctrl-C to cancel',
};

function composerOn(screen: TuiDomScreen): Composer {
  const composer = new Composer(screen, {
    disablePasteBurst: true,
    history: new PromptHistory(),
    attachments: new ImageAttachmentStore(),
  });
  composer.focused = true;
  return composer;
}

async function startScreen(
  rendered = true,
): Promise<{ readonly vt: VirtualTerminal; readonly screen: TuiDomScreen }> {
  const vt = new VirtualTerminal(60, 24);
  const screen = new TuiDomScreen(vt);
  screen.document.theme = documentTheme(currentTheme.palette);
  screen.start();
  if (rendered) await vt.waitForRender();
  return { vt, screen };
}

function busyFooter(): FooterComponent {
  const footer = new FooterComponent(
    {
      ...parityAppState(),
      goal: {
        goalId: 'g1',
        objective: 'Ship it',
        status: 'active',
        turnsUsed: 1,
        tokensUsed: 10,
        wallClockMs: 1_000,
        budget: { turnBudget: null, tokenBudget: null, wallClockBudgetMs: null },
      } as never,
      environment: { environmentId: 'remote', type: 'ssh', status: 'connecting' },
    },
    () => {},
    true,
  );
  footer.setTransientHint('Saving…', { spinning: true });
  return footer;
}

function spinningLoader(screen: TUI): MoonLoader {
  return new MoonLoader(screen, 'braille', undefined, (now) => `Working for ${String(now)}`);
}

function elementOf(component: DomComponent): Element {
  return component[DOM_ELEMENT]();
}

describe('main shell component mount and unmount', () => {
  it.each<{ name: string; create: (screen: TuiDomScreen) => Element }>([
    { name: 'Toast', create: () => new Toast({ message: 'Copied!', duration: 60_000 }) },
    { name: 'ComposerView', create: (screen) => new ComposerView({ screen }) },
    { name: 'Composer', create: (screen) => elementOf(composerOn(screen)) },
    {
      name: 'CompletionMenu',
      create: (screen) => {
        const editor = composerOn(screen);
        const anchor = editor[DOM_ELEMENT]();
        const host = new Box();
        host.append(anchor, new CompletionMenu({ editor, anchor }));
        return host;
      },
    },
    { name: 'CompletionMenu without an editor', create: () => new CompletionMenu() },
    {
      name: 'ImagePreview',
      create: (screen) => {
        const composer = composerOn(screen);
        const host = new Box();
        host.append(
          composer[DOM_ELEMENT](),
          new ImagePreview({ composer, attachments: new ImageAttachmentStore() }),
        );
        return host;
      },
    },
    { name: 'ImagePreview without a composer', create: () => new ImagePreview() },
    { name: 'Footer', create: () => elementOf(busyFooter()) },
    { name: 'BannerView', create: () => new BannerView({ banner: BANNER }) },
    { name: 'Banner', create: () => elementOf(new BannerComponent(BANNER)) },
    { name: 'WelcomeView', create: () => new WelcomeView({ state: parityAppState() }) },
    { name: 'Welcome', create: () => elementOf(new WelcomeComponent(parityAppState())) },
    { name: 'DeviceCodeBoxView', create: () => new DeviceCodeBoxView(DEVICE_CODE) },
    { name: 'DeviceCodeBox', create: () => elementOf(new DeviceCodeBoxComponent(DEVICE_CODE)) },
    { name: 'MoonLoaderView', create: () => new MoonLoaderView({ active: true }) },
    { name: 'MoonLoader', create: (screen) => elementOf(spinningLoader(screen)) },
    {
      name: 'NotifyPanel',
      create: () => {
        const panel = new NotifyPanelComponent(DOCK_LAYOUT);
        panel.upsert({ id: 'u1', agentId: 'main', time: 0, title: 'Update', text: 'All **good**.' });
        return elementOf(panel as unknown as DomComponent);
      },
    },
    {
      name: 'ActivityPane',
      create: (screen) =>
        elementOf(
          new ActivityPaneComponent({
            mode: 'waiting',
            spinner: spinningLoader(screen),
            tip: 'ctrl+s: steer mid-turn',
            detail: '429 · rate limited',
            copyDetail: () => {},
          }),
        ),
    },
    {
      name: 'LastTurnSummary',
      create: () =>
        elementOf(
          new LastTurnSummary({
            turn: () => ({
              kind: 'ended',
              start: instant(0),
              end: instant(5_000),
              endedAtMs: 5_000,
              outcome: 'completed',
            }),
          }),
        ),
    },
    {
      name: 'QueuePane',
      create: () => {
        const pane = new QueuePaneComponent(DOCK_LAYOUT);
        pane.setOptions({
          messages: [{ text: 'next question', agentId: 'main' }],
          isCompacting: false,
          isStreaming: true,
          canSteerImmediately: true,
        });
        return elementOf(pane as unknown as DomComponent);
      },
    },
    { name: 'SurveyPanel', create: () => elementOf(new SurveyPanelComponent({ phase: 'open' })) },
  ])('$name leaves no timer, animation frame or document listener behind', async ({ create }) => {
    await expectCleanComponentLifecycle(create);
  });

  it('counts what a mounted footer and loader run, so the checks above are not empty', async () => {
    const intervals = vi.spyOn(globalThis, 'setInterval');
    const frames = vi.spyOn(globalThis, 'requestAnimationFrame');
    try {
      const { vt, screen } = await startScreen();
      const footer = elementOf(busyFooter());
      const loader = new MoonLoaderView({ active: true });
      const before = intervals.mock.calls.length;
      screen.document.root.append(footer, loader);
      expect(intervals.mock.calls.length - before).toBe(3);
      expect(frames).toHaveBeenCalledTimes(1);
      footer.remove();
      loader.remove();
      screen.document.root.append(footer, loader);
      expect(intervals.mock.calls.length - before).toBe(6);
      expect(frames).toHaveBeenCalledTimes(2);
      footer.remove();
      loader.remove();
      screen.stop();
      await vt.flush();
    } finally {
      intervals.mockRestore();
      frames.mockRestore();
    }
  });
});

describe('main shell components after a second mount', () => {
  it('move a key typed with nothing focused into the composer, without losing it', async () => {
    const { vt, screen } = await startScreen();
    try {
      const composer = composerOn(screen);
      const view = composer[DOM_ELEMENT]();
      for (const typed of ['a', 'b']) {
        screen.document.root.append(view);
        await vt.waitForRender();
        composer.textArea.blur();
        expect(screen.document.activeElement).toBeNull();
        vt.sendInput(typed);
        await vt.waitForRender();
        expect(screen.document.activeElement).toBe(composer.textArea);
        view.remove();
        await vt.waitForRender();
        vt.sendInput('x');
        await vt.waitForRender();
      }
      expect(composer.getText()).toBe('ab');
    } finally {
      screen.stop();
    }
  });

  it('open the completion menu again, and close it when the composer leaves', async () => {
    const { vt, screen } = await startScreen();
    try {
      const view = new ComposerView({ screen });
      const list = new CompletionList('/', [{ value: 'help', label: 'help' }], createEditorTheme().selectList);
      const menu = new CompletionMenu({
        editor: {
          focused: true,
          getAutocompleteList: () => list,
          closeAutocomplete: () => {},
          [DOM_ELEMENT]: () => view,
        },
        anchor: view,
      });
      const spacer = new Box();
      spacer.style.height = 8;
      screen.document.root.append(spacer, view, menu);
      await vt.waitForRender();
      expect(menu.open).toBe(true);
      expect(vt.getViewport().join('\n')).toContain('→ /help');

      menu.remove();
      await vt.waitForRender();
      expect(vt.getViewport().join('\n')).not.toContain('/help');
      screen.document.root.append(menu);
      await vt.waitForRender();
      expect(menu.open).toBe(true);
      expect(vt.getViewport().join('\n')).toContain('→ /help');

      view.remove();
      await vt.waitForRender();
      expect(menu.open).toBe(false);
      spacer.after(view);
      await vt.waitForRender();
      expect(menu.open).toBe(true);
    } finally {
      screen.stop();
    }
  });

  it('turn the spinner again from where the clock is', async () => {
    vi.useFakeTimers();
    try {
      const { screen } = await startScreen(false);
      const loader = new MoonLoader(screen, 'braille');
      const view = elementOf(loader);
      const frame = (): string => (view.children[0]!.children[0] as TextBlock).textContent;
      screen.document.root.append(view);
      expect(frame()).toBe('⠋');
      await vi.advanceTimersByTimeAsync(1_000);
      const turned = frame();
      expect(turned).not.toBe('⠋');
      view.remove();
      await vi.advanceTimersByTimeAsync(500);
      expect(frame()).toBe(turned);
      screen.document.root.append(view);
      await vi.advanceTimersByTimeAsync(500);
      expect(frame()).not.toBe(turned);
      expect(loader.renderInline()).toBe(frame());
      loader.stop();
      const stopped = frame();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(frame()).toBe(stopped);
      screen.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
