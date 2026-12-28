import type { ModelAlias } from '@moonshot-ai/kimi-code-sdk/lite';
import { TuiDomScreen } from '@moonshot-ai/pi-tui';
import {
  Box,
  Dialog,
  DOM_ELEMENT,
  ResizeObserver,
  TextBlock,
  type DomComponent,
  type Element,
  type Span,
} from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import { describe, expect, it, vi } from 'vitest';

import { DomTabStrip } from '#/tui/components/dialogs/form-elements';
import { ModelPickerDialog } from '#/tui/components/dialogs/model-picker-dialog';
import { CopyText, ReportDialog, SpinnerGlyph } from '#/tui/components/dialogs/report-dialog';
import { currentTheme } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';

import { expectCleanComponentLifecycle } from '../helpers/component-lifecycle';
import {
  apiKeyDialog,
  approvalPanel,
  feedbackDialog,
  goalDialog,
  goalManager,
  questionDialog,
  registryDialog,
  worktreeForm,
} from '../helpers/panels';

const MODELS = Object.fromEntries(
  ['alpha', 'beta', 'gamma'].flatMap((provider) =>
    Array.from({ length: 8 }, (_, index): [string, ModelAlias] => [
      `${provider}/${String(index)}`,
      { provider, model: `${provider}-${String(index)}`, maxContextSize: 100 },
    ]),
  ),
);

function elementOf(component: unknown): Element {
  return (component as DomComponent)[DOM_ELEMENT]();
}

function lineWith(...spans: Span[]): TextBlock {
  const line = new TextBlock();
  line.append(...spans);
  return line;
}

class OpensOnMount extends Box {
  constructor(private readonly dialog: Dialog) {
    super();
    this.append(dialog);
  }

  override connectedCallback(): void {
    this.dialog.showModal();
  }
}

function modelPicker(): ModelPickerDialog {
  return new ModelPickerDialog({ models: MODELS, currentValue: 'beta/2', allowSessionOnly: true });
}

function loadingReport(): ReportDialog {
  return new ReportDialog({
    tabs: ['Status', 'Usage'],
    pages: [
      [new CopyText({ text: 'session-1' }), lineWith(new SpinnerGlyph())],
      [lineWith(new SpinnerGlyph({ tone: 'textMuted' }))],
    ],
    actionLabel: 'reload',
  });
}

function tabStrip(): DomTabStrip {
  const strip = new DomTabStrip({
    tone: 'textDim',
    shownAt: 0,
    active: () => true,
    onSelect: vi.fn(),
    onWheelStep: vi.fn(),
  });
  strip.sync([{ text: ' One ' }, { text: ' Two ' }], 0, 40);
  return strip;
}

async function startScreen(): Promise<{ readonly vt: VirtualTerminal; readonly screen: TuiDomScreen }> {
  const vt = new VirtualTerminal(100, 32);
  const screen = new TuiDomScreen(vt);
  screen.document.theme = documentTheme(currentTheme.palette);
  screen.start();
  await vt.waitForRender();
  return { vt, screen };
}

async function mountTwice(
  element: Element,
  check: (shown: { readonly vt: VirtualTerminal; readonly rows: () => string }) => Promise<void> | void,
): Promise<void> {
  const { vt, screen } = await startScreen();
  try {
    for (let mount = 0; mount < 2; mount++) {
      vt.resize(100, 32);
      screen.document.root.append(element);
      await vt.waitForRender();
      await check({ vt, rows: () => vt.getViewport().join('\n') });
      element.remove();
      await vt.waitForRender();
    }
  } finally {
    screen.stop();
  }
}

describe('dialogs and forms leave nothing running after each unmount', () => {
  it.each<{ readonly name: string; readonly create: (screen: TuiDomScreen) => Element }>([
    { name: 'ModelPickerDialog', create: modelPicker },
    { name: 'ModelPickerDialog while open', create: () => new OpensOnMount(modelPicker()) },
    { name: 'ReportDialog', create: loadingReport },
    { name: 'ReportDialog while open', create: () => new OpensOnMount(loadingReport()) },
    { name: 'CopyText', create: () => new CopyText({ text: 'session-1', copy: 'full-session-1' }) },
    { name: 'SpinnerGlyph', create: () => lineWith(new SpinnerGlyph()) },
    { name: 'DomTabStrip', create: tabStrip },
    { name: 'ApiKeyInputDialog', create: () => elementOf(apiKeyDialog()) },
    { name: 'CustomRegistryImportDialog', create: () => elementOf(registryDialog()) },
    { name: 'FeedbackInputDialog', create: (screen) => elementOf(feedbackDialog(screen)) },
    { name: 'GoalQueueManager', create: () => elementOf(goalManager()) },
    { name: 'GoalQueueEditDialog', create: () => elementOf(goalDialog()) },
    { name: 'WorktreeForm', create: () => elementOf(worktreeForm()) },
    { name: 'ApprovalPanel', create: () => elementOf(approvalPanel()) },
    { name: 'QuestionDialog', create: () => elementOf(questionDialog()) },
  ])('$name', async ({ create }) => {
    await expectCleanComponentLifecycle(create);
  });

  it.each([
    { name: 'ModelPickerDialog', create: modelPicker },
    { name: 'ReportDialog', create: loadingReport },
    { name: 'FeedbackInputDialog', create: (screen: TuiDomScreen) => elementOf(feedbackDialog(screen)) },
    { name: 'QuestionDialog', create: () => elementOf(questionDialog()) },
  ])('$name stops every size observer it started', async ({ create }) => {
    const observe = vi.spyOn(ResizeObserver.prototype, 'observe');
    const disconnect = vi.spyOn(ResizeObserver.prototype, 'disconnect');
    const { vt, screen } = await startScreen();
    try {
      const element = create(screen);
      for (let mount = 0; mount < 2; mount++) {
        screen.document.root.append(element);
        await vt.waitForRender();
        element.remove();
        expect(new Set(disconnect.mock.contexts)).toEqual(new Set(observe.mock.contexts));
      }
    } finally {
      screen.stop();
      observe.mockRestore();
      disconnect.mockRestore();
    }
  });
});

describe('dialogs work again after a second mount', () => {
  it('ModelPickerDialog follows the size of the window', async () => {
    const picker = modelPicker();
    await mountTwice(new OpensOnMount(picker), async ({ vt, rows }) => {
      expect(picker.open).toBe(true);
      expect(rows()).toContain('▪ beta-2');
      const { width } = picker.getBoundingClientRect();
      vt.resize(60, 24);
      await vt.waitForRender();
      expect(picker.getBoundingClientRect().width).toBeLessThan(width);
      expect(rows()).toContain('▪ beta-2');
    });
  });

  it('ReportDialog turns its spinner', async () => {
    const intervals = vi.spyOn(globalThis, 'setInterval');
    const cleared = vi.spyOn(globalThis, 'clearInterval');
    const glyph = new SpinnerGlyph();
    const report = new ReportDialog({ title: 'Report', pages: [[lineWith(glyph)]] });
    try {
      await mountTwice(new OpensOnMount(report), async () => {
        expect(report.open).toBe(true);
        expect(intervals.mock.calls.length - cleared.mock.calls.length).toBeGreaterThan(0);
        const before = glyph.textContent;
        await vi.waitFor(() => {
          expect(glyph.textContent).not.toBe(before);
        });
      });
    } finally {
      intervals.mockRestore();
      cleared.mockRestore();
    }
  });
});
