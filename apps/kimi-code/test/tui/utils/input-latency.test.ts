import { Text, TuiDomScreen } from '@moonshot-ai/pi-tui';
import {
  AnsiComponentElement,
  Box,
  DOM_ELEMENT,
  Popover,
  ScrollView,
  TextBlock,
  type DomComponent,
  type Element,
} from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import { describe, expect, onTestFinished, test } from 'vitest';

import { GoalStartPermissionPromptComponent } from '#/tui/components/dialogs/goal-start-permission-prompt';
import { WorktreePanelComponent } from '#/tui/components/dialogs/worktree-panel';
import {
  createInteractiveTui,
  showPersistentOverlay,
  TuiRendererSession,
  type ActiveTuiRenderer,
  type DomPersistentOverlayComponent,
} from '#/tui/tui-renderer';
import { installInputLatencyProbe, LatencyStats } from '#/tui/utils/input-latency';

function countAnsiLeaves(root: Element): number {
  let count = root instanceof AnsiComponentElement ? 1 : 0;
  for (const child of root.children) count += countAnsiLeaves(child);
  return count;
}

describe('LatencyStats (input→render probe)', () => {
  test('empty stats render the hint line', () => {
    expect(new LatencyStats().formatLines()).toEqual([' input→render: (type something) ']);
  });

  test('records counters, percentiles, max and the worst-five window', () => {
    const s = new LatencyStats();
    for (const v of [5, 12, 8, 150, 400, 30, 1200, 60, 22, 95]) s.record(v, 't');
    expect(s.events).toBe(10);
    expect(s.last).toBe(95);
    expect(s.over100).toBe(3);
    expect(s.over300).toBe(2);
    expect(s.over1000).toBe(1);
    expect(s.max()).toBe(1200);
    expect(s.percentile(50)).toBe(30);
    expect(s.worst.map((w) => w.latency)).toEqual([1200, 400, 150, 95, 60]);
  });

  test('rolling window drops old samples', () => {
    const s = new LatencyStats();
    for (let i = 0; i < 600; i++) s.record(1, 't');
    s.record(999, 't');
    expect(s.events).toBe(601);
    expect(s.max()).toBe(999);
    expect(s.percentile(99)).toBe(1);
  });

  test('mounts as a native top-layer Popover on TuiDomScreen, captures clicks, and passes wheel scroll to the page', async () => {
    const vt = new VirtualTerminal(80, 10);
    const screen = new TuiDomScreen(vt);
    onTestFinished(() => {
      screen.stop();
    });

    let underlyingClicked = false;
    const topRightButton = new TextBlock('UNDER_BUTTON');
    topRightButton.addEventListener('click', () => {
      underlyingClicked = true;
    });
    const headerRow = new Box();
    Object.assign(headerRow.style, { flexDirection: 'row' });
    const spacer = new Box();
    Object.assign(spacer.style, { flexBasis: 0, flexGrow: 1 });
    headerRow.append(spacer, topRightButton);

    const scroller = new ScrollView();
    Object.assign(scroller.style, { flexBasis: 0, flexGrow: 1 });
    for (let i = 0; i < 25; i++) scroller.append(new TextBlock(`row ${String(i)}`));
    screen.document.scrollingElement = scroller;

    const rootBox = new Box();
    rootBox.style.flexGrow = 1;
    rootBox.append(headerRow, scroller);
    const rootComponent: DomComponent = {
      render: () => [],
      invalidate: () => {},
      [DOM_ELEMENT]: () => rootBox,
    };

    screen.setLayoutRoot(rootComponent);
    installInputLatencyProbe(screen);
    screen.start();
    await vt.waitForRender();

    expect(screen.hasOverlayEntries).toBe(false);
    expect(countAnsiLeaves(screen.document.root)).toBe(0);
    expect(
      screen.document.root.children.some((child) => child instanceof Popover && child.open),
    ).toBe(true);
    expect(vt.getViewport()[0]).toContain('input→render: (type something)');

    vt.sendInput('a');
    screen.requestRender();
    await vt.waitForRender();
    expect(vt.getViewport()[0]).toContain('n=1');

    vt.sendInput('\u001B[<0;78;1M');
    vt.sendInput('\u001B[<0;78;1m');
    await vt.waitForRender();
    expect(underlyingClicked).toBe(false);

    expect(scroller.scrollTop).toBe(0);
    vt.sendInput('\u001B[<65;78;1M');
    await vt.waitForRender();
    expect(scroller.scrollTop).toBeGreaterThan(0);
  });

  test('migrates across fullscreen TuiDomScreen and regular TuiMainScreen mode switches without legacy ScreenPatch overlays', async () => {
    const vt = new VirtualTerminal(90, 12);
    const session = new TuiRendererSession({
      terminal: vt,
      initialMode: 'fullscreen',
      copyOnSelect: false,
      tuiDom: true,
    });
    onTestFinished(() => {
      session.ui.stop();
    });

    session.ui.addChild(new Text('transcript line', 0, 0));
    installInputLatencyProbe(session.ui);
    session.ui.start();
    await vt.waitForRender();

    expect(session.ui).toBeInstanceOf(TuiDomScreen);
    if (!(session.ui instanceof TuiDomScreen)) throw new Error('expected TuiDomScreen');
    expect(session.ui.hasOverlayEntries).toBe(false);
    expect(vt.getViewport()[0]).toContain('input→render: (type something)');

    vt.sendInput('x');
    session.ui.requestRender();
    await vt.waitForRender();
    expect(vt.getViewport()[0]).toContain('n=1');

    expect(
      session.switchMode('regular', {
        copyOnSelect: false,
        onBeforeStart: () => {
          session.ui.addChild(new Text('regular line', 0, 0));
        },
      }),
    ).toEqual({ status: 'switched', from: 'fullscreen', to: 'regular' });
    await vt.waitForRender();
    expect(vt.getViewport().join('\n')).toContain('n=1');

    expect(
      session.switchMode('fullscreen', {
        copyOnSelect: false,
        onBeforeStart: () => {
          session.ui.addChild(new Text('transcript line', 0, 0));
        },
      }),
    ).toEqual({ status: 'switched', from: 'regular', to: 'fullscreen' });
    await vt.waitForRender();

    expect(session.ui).toBeInstanceOf(TuiDomScreen);
    if (!(session.ui instanceof TuiDomScreen)) throw new Error('expected TuiDomScreen');
    expect(session.ui.hasOverlayEntries).toBe(false);
    expect(vt.getViewport()[0]).toContain('n=1');
  });

  test('migrates across mode switches even when installed directly on a registry-bound renderer instance', async () => {
    const vt = new VirtualTerminal(90, 12);
    let initialRenderer: ActiveTuiRenderer | undefined;
    const session = new TuiRendererSession({
      terminal: vt,
      initialMode: 'fullscreen',
      copyOnSelect: false,
      tuiDom: true,
      createRenderer: (options) => {
        const created = createInteractiveTui(options);
        initialRenderer ??= created;
        return created;
      },
    });
    onTestFinished(() => {
      session.ui.stop();
    });

    if (initialRenderer === undefined) throw new Error('expected initialRenderer');
    session.ui.addChild(new Text('transcript line', 0, 0));
    installInputLatencyProbe(initialRenderer);
    session.ui.start();
    await vt.waitForRender();

    expect(initialRenderer).toBeInstanceOf(TuiDomScreen);
    if (!(initialRenderer instanceof TuiDomScreen)) throw new Error('expected TuiDomScreen');
    expect(initialRenderer.hasOverlayEntries).toBe(false);
    expect(vt.getViewport()[0]).toContain('input→render: (type something)');

    expect(
      session.switchMode('regular', {
        copyOnSelect: false,
        onBeforeStart: () => {
          session.ui.addChild(new Text('regular line', 0, 0));
        },
      }),
    ).toEqual({ status: 'switched', from: 'fullscreen', to: 'regular' });
    await vt.waitForRender();
    expect(vt.getViewport().join('\n')).toContain('input→render: (type something)');
  });

  test('preserves full OverlayOptions on session.ui.showOverlay for arbitrary DomComponents and supports object margins and visible predicate on showPersistentOverlay', async () => {
    const vt = new VirtualTerminal(60, 10);
    const session = new TuiRendererSession({
      terminal: vt,
      initialMode: 'fullscreen',
      copyOnSelect: false,
      tuiDom: true,
    });
    onTestFinished(() => {
      session.ui.stop();
    });

    session.ui.addChild(new Text('main content', 0, 0));
    const hiddenBox = new Box();
    hiddenBox.append(new TextBlock('HIDDEN_LEGACY_DOM_OVERLAY'));
    const hiddenLegacyDomComp: DomComponent = {
      invalidate: () => {},
      render: () => ['HIDDEN_LEGACY_DOM_OVERLAY'],
      [DOM_ELEMENT]: () => hiddenBox,
    };
    const legacyHandle = session.ui.showOverlay(hiddenLegacyDomComp, {
      nonCapturing: true,
      row: 3,
      col: 4,
      width: 25,
      visible: () => false,
    });

    let allowDomHud = false;
    const domHudBox = new Box();
    domHudBox.append(new TextBlock('DOM_OPT_IN_HUD'));
    const domHud: DomPersistentOverlayComponent = {
      invalidate: () => {},
      render: () => ['DOM_OPT_IN_HUD'],
      [DOM_ELEMENT]: () => domHudBox,
    };
    const domHandle = showPersistentOverlay(session.ui, domHud, {
      anchor: 'top-right',
      margin: { top: 1, right: 2 },
      visible: () => allowDomHud,
    });

    session.ui.start();
    await vt.waitForRender();

    expect(vt.getViewport().join('\n')).not.toContain('HIDDEN_LEGACY_DOM_OVERLAY');
    expect(vt.getViewport().join('\n')).not.toContain('DOM_OPT_IN_HUD');

    allowDomHud = true;
    session.ui.requestRender();
    await vt.waitForRender();

    expect(vt.getViewport()[1]).toContain('DOM_OPT_IN_HUD');
    expect(domHandle.getBounds()).toEqual({ row: 1, col: 44, width: 14, height: 1 });

    domHandle.hide();
    legacyHandle.hide();
  });

  test('mounts WorktreePanelComponent and GoalStartPermissionPromptComponent with zero AnsiComponentElement leaves', () => {
    const worktree = new WorktreePanelComponent({
      repoName: 'repo',
      rows: [{ kind: 'source', path: '/srv/repo', branch: 'main', current: true }],
      layout: { maxBodyRows: 4 },
      onOpen: () => {},
      onNew: () => {},
      onDelete: () => {},
      onCancel: () => {},
    });
    const goalPrompt = new GoalStartPermissionPromptComponent({
      mode: 'manual',
      layout: { maxBodyRows: 4 },
      onSelect: () => {},
      onCancel: () => {},
    });

    const worktreeDom = (worktree as unknown as DomComponent)[DOM_ELEMENT]();
    const goalDom = (goalPrompt as unknown as DomComponent)[DOM_ELEMENT]();
    expect(countAnsiLeaves(worktreeDom)).toBe(0);
    expect(countAnsiLeaves(goalDom)).toBe(0);
  });
});
