import { afterEach, describe, expect, it, mock, setSystemTime, spyOn, type Mock } from 'bun:test';

import { Container, Text, VStack } from '@moonshot-ai/pi-tui';

import { t } from '#/i18n';
import { StatusSurfaceComponent } from '#/tui/components/chrome/status-surface/index';
import {
  SURFACE_INSET,
  SURFACE_SIDE_PADDING,
} from '#/tui/components/chrome/status-surface/layout';
import type {
  RegionId,
  RegionPlacement,
  StatusRegion,
} from '#/tui/components/chrome/status-surface/region';
import { ApprovalRegion } from '#/tui/components/chrome/status-surface/regions/approval-region';
import { StatsRegion } from '#/tui/components/chrome/status-surface/regions/stats-region';
import { ApprovalPanelComponent } from '#/tui/components/dialogs/approval-panel';
import type { ApprovalPanelData } from '#/tui/reverse-rpc/types';

const strip = (value: string): string => value.replace(/\u001b\[[0-9;]*m/g, '');

/**
 * A minimal right-hand region: enough to make the surface plan a real second
 * column, so the approval's placement can be measured against a neighbour that
 * actually exists rather than against a `true` returned by a stub probe.
 */
class StandInRightRegion implements StatusRegion {
  readonly id: RegionId = 'updates';
  readonly priority = 20;
  readonly blocking = false;
  private lines: string[] = [];

  setLines(lines: readonly string[]): void {
    this.lines = [...lines];
  }

  placement(): RegionPlacement {
    return 'right';
  }

  isEmpty(): boolean {
    return this.lines.length === 0;
  }

  measure(): number {
    return this.lines.length;
  }

  render(): string[] {
    return [...this.lines];
  }

  isExpanded(): boolean {
    return true;
  }

  setExpanded(): void {}

  hasHiddenContent(): boolean {
    return false;
  }

  handleKey(): boolean {
    return false;
  }
}

function payload(overrides: Partial<ApprovalPanelData> = {}): ApprovalPanelData {
  return {
    id: 'req-1',
    tool_call_id: 'tc-1',
    tool_name: 'Bash',
    action: 'run command',
    description: '',
    display: [{ type: 'shell', language: 'bash', command: 'rm -rf node_modules' }],
    choices: [
      { label: 'Allow', response: 'approved' },
      { label: 'Allow for session', response: 'approved_for_session' },
      { label: 'Reject', response: 'rejected' },
    ],
    ...overrides,
  };
}

function makeRegion(rows = 40) {
  // Responses travel through the panel (the dialog host wires its callback to
  // the approval controller), so the spy on the panel's response callback is
  // what observes an answer.
  const onRespond = mock();
  const surface = new StatusSurfaceComponent({ terminalRows: () => rows });
  // `setRegion` installs the change signal, so the region needs no wiring of
  // its own — registering it is enough for a later `show` to be noticed.
  const region = new ApprovalRegion();
  surface.setRegion(region);
  return { region, surface, onRespond };
}

function showPayload(
  region: ApprovalRegion,
  data: ApprovalPanelData,
  onResponse = mock(),
): ApprovalPanelComponent {
  const panel = new ApprovalPanelComponent({ data }, onResponse);
  region.show(data, panel);
  return panel;
}

/** Build a region whose panel records answers into `onRespond`. */
function makeRegionWithPanel(rows = 40) {
  const onRespond = mock();
  const surface = new StatusSurfaceComponent({ terminalRows: () => rows });
  const region = new ApprovalRegion();
  surface.setRegion(region);
  const data = payload();
  const panel = new ApprovalPanelComponent({ data }, onRespond);
  region.show(data, panel);
  return { region, surface, onRespond };
}

describe('ApprovalRegion', () => {
  it('is empty until a request arrives', () => {
    const { region, surface } = makeRegion();
    expect(region.isEmpty()).toBe(true);
    expect(surface.render(80)).toEqual([]);
  });

  it('takes the keyboard as soon as a request arrives', () => {
    const { region, surface } = makeRegion();
    showPayload(region, payload(), mock());
    expect(surface.focusedRegion()).toBe('approval');
  });

  it('renders the folded summary inside the surface frame, one option per row', () => {
    const { region, surface } = makeRegion();
    showPayload(region, payload());

    const out = surface.render(80);
    // Top border / the question / one row per option / the key hint / bottom
    // border. The approval lives in the strip's left half, but its summary does
    // not pack options into whatever the width allows: each option keeps a row
    // of its own, so numbers hold their places at any width.
    expect(out).toHaveLength(7);
    // The folded rows reuse the panel's tool-specific prompt, so a Bash
    // approval reads the same question in both shapes.
    expect(strip(out[1]!)).toContain('Run this command?');
    expect(strip(out[1]!)).not.toContain('Allow');
    expect(strip(out[2]!)).toContain('1. Allow');
    expect(strip(out[3]!)).toContain('2. Allow for session');
    expect(strip(out[4]!)).toContain('3. Reject');
    expect(strip(out[5]!)).toContain('ctrl+t');
  });

  it('keeps the numbered options visible while folded', () => {
    const { region, surface } = makeRegion();
    showPayload(region, payload());

    const summary = surface.render(80).slice(1, -1).map(strip).join('\n');
    // The fold is only safe because the user can still answer: every number has
    // to be on the summary rows that are always drawn, each on its own row with
    // the label beside it.
    expect(summary).toContain('1. Allow');
    expect(summary).toContain('2. Allow for session');
    expect(summary).toContain('3. Reject');
  });

  it('stays folded by default so it cannot push the editor away', () => {
    const { region, surface } = makeRegion(6);
    showPayload(
      region,
      payload({
        display: [{ type: 'shell', language: 'bash', command: 'x\n'.repeat(40) }],
      }),
    );
    // Six rows -> a three-row budget: top border + the folded summary + bottom
    // border. The folded form still costs one content row.
    expect(surface.render(80)).toHaveLength(3);
  });

  it('expands to the panel body inside the granted budget', () => {
    const { region, surface } = makeRegion(24);
    showPayload(
      region,
      payload({
        display: [
          {
            type: 'file_content',
            path: 'a.ts',
            content: Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n'),
          },
        ],
      }),
    );
    region.setExpanded(true);

    const out = surface.render(80);
    // 24 rows -> a 12-row total; the frame takes two of those rows and the
    // single region fills the rest, summary rows first (the question, one row
    // per option, the key hint) and the panel body below them.
    expect(out).toHaveLength(12);
    expect(strip(out[1]!)).toContain('Run this command?');
    expect(strip(out[2]!)).toContain('1. Allow');
    // The body follows the summary and is clipped to what the budget has left:
    // the file's opening lines are on screen and its later ones are not.
    const body = out.map(strip).join('\n');
    expect(body).toContain('line 0');
    expect(body).not.toContain('line 39');
    // Every body row stays inside the granted budget, which is the clip the
    // expanded form is defined by.
    expect(out.length).toBeLessThanOrEqual(12);
  });

  it('reports hidden content only while folded', () => {
    const { region } = makeRegion();
    showPayload(region, payload());
    expect(region.isExpanded()).toBe(false);
    expect(region.hasHiddenContent()).toBe(true);

    region.setExpanded(true);
    expect(region.hasHiddenContent()).toBe(false);
  });

  it('moves the highlight with the arrow keys', () => {
    const { region, surface } = makeRegion();
    showPayload(region, payload());

    // Every option keeps its own row, so the highlight moves down the list no
    // matter how wide the column is.
    const selected = (): string => surface.render(80).slice(1, -1).map(strip).join('\n');
    expect(selected()).toContain('1. Allow');
    region.handleKey('down');
    expect(selected()).toContain('2. Allow for session');
    region.handleKey('up');
    expect(selected()).toContain('1. Allow');
  });

  it('answers with Enter', () => {
    const { region, onRespond } = makeRegionWithPanel();

    expect(region.handleKey('enter')).toBe(true);
    expect(onRespond).toHaveBeenCalledWith({
      response: 'approved',
      feedback: undefined,
      selected_label: undefined,
    });
  });

  it('answers with a number without expanding first', () => {
    const { region, onRespond } = makeRegionWithPanel();
    expect(region.isExpanded()).toBe(false);

    expect(region.handleNumber(2)).toBe(true);
    expect(onRespond).toHaveBeenCalledWith({
      response: 'approved_for_session',
      feedback: undefined,
      selected_label: undefined,
    });
  });

  it('answers with a digit key routed the same way as handleNumber', () => {
    const first = makeRegionWithPanel();
    expect(first.region.handleKey('digit1')).toBe(true);
    expect(first.onRespond).toHaveBeenCalledWith({
      response: 'approved',
      feedback: undefined,
      selected_label: undefined,
    });

    const second = makeRegionWithPanel();
    expect(second.region.handleKey('digit2')).toBe(true);
    expect(second.onRespond).toHaveBeenCalledWith({
      response: 'approved_for_session',
      feedback: undefined,
      selected_label: undefined,
    });
  });

  it('ignores a digit past the last option', () => {
    const { region, onRespond } = makeRegionWithPanel();
    expect(region.handleKey('digit9')).toBe(false);
    expect(onRespond).not.toHaveBeenCalled();
  });

  it('ignores an out-of-range number', () => {
    const { region, onRespond } = makeRegionWithPanel();
    expect(region.handleNumber(9)).toBe(false);
    expect(onRespond).not.toHaveBeenCalled();
  });

  it('rejects on escape', () => {
    const { region, onRespond } = makeRegionWithPanel();
    expect(region.handleKey('escape')).toBe(true);
    expect(onRespond).toHaveBeenCalledWith({ response: 'rejected' });
  });

  it('carries a session-scoped choice through unchanged', () => {
    const { region, onRespond } = makeRegionWithPanel();
    // Printed digit 2 is "Allow for session" in the fixture above.
    region.handleNumber(2);
    expect(onRespond).toHaveBeenCalledWith({
      response: 'approved_for_session',
      feedback: undefined,
      selected_label: undefined,
    });
  });

  it('toggles the fold through the surface', () => {
    const { region, surface } = makeRegion();
    showPayload(region, payload());
    expect(surface.toggleFold('approval')).toBe(true);
    expect(region.isExpanded()).toBe(true);
  });

  it('ignores keys when no request is pending', () => {
    const { region } = makeRegion();
    expect(region.handleKey('enter')).toBe(false);
    expect(region.handleKey('escape')).toBe(false);
    expect(region.handleNumber(0)).toBe(false);
  });

  it('routes a numeric answer through the panel so feedback choices still prompt', () => {
    const onRespond = mock();
    const surface = new StatusSurfaceComponent({ terminalRows: () => 40 });
    const region = new ApprovalRegion();
    surface.setRegion(region);
    const data = payload({
      choices: [
        { label: 'Allow', response: 'approved' },
        { label: 'Reject with note', response: 'rejected', requires_feedback: true },
      ],
    });
    region.show(data, new ApprovalPanelComponent({ data }, onRespond));

    // A feedback choice must NOT submit immediately: the panel enters its
    // inline input instead, so the user's note is not silently dropped.
    expect(region.handleNumber(2)).toBe(true);
    expect(onRespond).not.toHaveBeenCalled();
  });

  it('goes empty again after clear', () => {
    const { region, surface } = makeRegion();
    showPayload(region, payload());
    region.clear();
    expect(region.isEmpty()).toBe(true);
    expect(surface.render(80)).toEqual([]);
  });

  it('lets the editor keep its rows while an approval is up', () => {
    // A dock shaped like the real one: transcript, the strip, the editor.
    const { region, surface } = makeRegion(24);
    const editor = new Text('editor', 0, 0);
    const root = new VStack();
    root.addChild(new Text('history\n'.repeat(50), 0, 0), {
      basis: 0,
      grow: 1,
      shrink: 1,
      minSize: 1,
    });
    const stripBox = new Container();
    stripBox.addChild(surface);
    root.addChild(stripBox, { shrink: 1, minSize: 0, maxSize: 20 });
    root.addChild(editor, { shrink: 1, minSize: 3 });
    showPayload(
      region,
      payload({
        display: [
          {
            type: 'file_content',
            path: 'big.ts',
            content: Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n'),
          },
        ],
      }),
    );

    // The approval is present and the editor is still a mounted child, which
    // is the whole difference from the old editor-replacement mount.
    expect(region.isEmpty()).toBe(false);
    expect(root.children).toContain(editor);
  });

  describe('folding both ways', () => {
    it('can be folded shut again after being opened', () => {
      // The old predicate was `!expanded`, so an expanded approval reported
      // nothing hidden and the fold was refused — the summary could be opened
      // but never closed.
      const { region, surface } = makeRegion();
      showPayload(
        region,
        payload({
          display: [
            {
              type: 'file_content',
              path: 'big.ts',
              content: Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n'),
            },
          ],
        }),
      );
      surface.render(80);
      expect(region.isExpanded()).toBe(false);

      expect(surface.toggleFold('approval')).toBe(true);
      expect(region.isExpanded()).toBe(true);
      // The body is being clipped by the budget, so folding still hides rows.
      expect(region.hasHiddenContent()).toBe(true);

      expect(surface.toggleFold('approval')).toBe(true);
      expect(region.isExpanded()).toBe(false);
    });

    it('takes the left half beside an updates box and the full band when alone', () => {
      // Folded, the prompt declares the left column; the surface widens it to
      // the whole band only when there is no right-hand region to share with,
      // because a lone left column would otherwise sit beside an empty half
      // with a divider between them. Unfolded, the body is the diff, which a
      // half-width column would wrap into noise either way.
      const { region, surface } = makeRegion();
      showPayload(region, payload());

      // Alone: declared left, but drawn across the whole band.
      expect(region.placement()).toBe('left');
      surface.render(80);
      const alone = surface.regionRects().find((entry) => entry.id === 'approval')!;
      expect(alone.col).toBe(SURFACE_SIDE_PADDING + 1);
      expect(alone.width).toBe(80 - SURFACE_INSET);

      // An updates box arrives: two columns, the prompt on the left.
      const updates = new StandInRightRegion();
      updates.setLines(['  main · Updates 1/1']);
      surface.setRegion(updates);
      expect(region.placement()).toBe('left');
      surface.render(80);
      const shared = surface.regionRects().find((entry) => entry.id === 'approval')!;
      expect(shared.col).toBe(alone.col);
      expect(shared.width).toBe(Math.ceil((80 - SURFACE_INSET) / 2));

      region.setExpanded(true);
      expect(region.placement()).toBe('full');
      surface.render(80);
      const expanded = surface.regionRects().find((entry) => entry.id === 'approval')!;
      expect(expanded.col).toBe(shared.col);
      expect(expanded.width).toBe(80 - SURFACE_INSET);
    });

    it('stacks the stats readout under itself when no updates box is present', () => {
      // The prompt used to claim a full-width band of its own whenever the
      // updates box was empty, which put a rule between it and the stats
      // readout and read as a second bar. Both regions declare the left
      // column, so the surface lays them out in one band with no split and no
      // rule: the prompt on top, the readout underneath, same frame.
      const surface = new StatusSurfaceComponent({ terminalRows: () => 40 });
      const region = new ApprovalRegion();
      const stats = new StatsRegion(() => [{ items: [{ text: '2 轮 · 7 步', priority: 0 }] }]);
      surface.setRegion(stats);
      surface.setRegion(region);
      showPayload(region, payload());

      const out = surface.render(80).map(strip);
      // Top border + the five summary rows + the readout row + bottom border.
      // A second unit would add a rule between the two blocks.
      expect(out).toHaveLength(8);
      expect(out.some((line) => line.includes('├'))).toBe(false);

      const approval = surface.regionRects().find((entry) => entry.id === 'approval')!;
      const readout = surface.regionRects().find((entry) => entry.id === 'stats')!;
      const band = 80 - SURFACE_INSET;
      expect(approval.col).toBe(SURFACE_SIDE_PADDING + 1);
      expect(approval.width).toBe(band);
      expect(readout.col).toBe(approval.col);
      expect(readout.width).toBe(band);
      expect(readout.from).toBe(approval.from + 5);
      expect(out[1]).toContain('Run this command?');
      expect(out[6]).toContain('2 轮 · 7 步');
    });
  });

  describe('mouse', () => {
    afterEach(() => setSystemTime());

    it('answers with a click on the printed option number', () => {
      // The defect this replaces: the surface consumed the click for focus and
      // returned, so an approval — which is auto-focused the moment it appears
      // — never received a click at all and could not be opened or answered.
      const { region, surface, onRespond } = makeRegionWithPanel();
      // Answering now goes through the shared settling guard, so move past its
      // window before clicking.
      setSystemTime(new Date(Date.now() + 1000));
      const painted = surface.render(80);
      const box = surface.regionRects().find((entry) => entry.id === 'approval')!;

      // Each option has its own summary row; find the row it is painted on and
      // click the same column. The region records those spans while painting,
      // so the click and the paint cannot drift apart.
      const row = painted.findIndex((line) => strip(line).includes('2. Allow for session'));
      expect(row).toBeGreaterThanOrEqual(box.from);
      const second = strip(painted[row]!).indexOf('2. Allow for session');
      expect(second).toBeGreaterThan(-1);

      const result = surface.handleMouse({
        type: 'click',
        button: 'left',
        x: box.col + second + 1,
        y: row,
        screenX: box.col + second + 1,
        screenY: row,
        width: 80,
        height: 24,
        shift: false,
        alt: false,
        ctrl: false,
      });
      expect(result?.handled).toBe(true);
      expect(onRespond).toHaveBeenCalledWith(
        expect.objectContaining({ response: 'approved_for_session' }),
      );
    });

    it('unfolds when the summary row is clicked away from an option', () => {
      const { region, surface, onRespond } = makeRegionWithPanel();
      surface.render(80);
      const box = surface.regionRects().find((entry) => entry.id === 'approval')!;
      expect(region.isExpanded()).toBe(false);

      surface.handleMouse({
        type: 'click',
        button: 'left',
        x: box.col,
        y: box.from,
        screenX: box.col,
        screenY: box.from,
        width: 80,
        height: 24,
        shift: false,
        alt: false,
        ctrl: false,
      });
      expect(region.isExpanded()).toBe(true);
      expect(onRespond).not.toHaveBeenCalled();
    });

    it('does not answer with a click inside the settling window', () => {
      const { surface, onRespond } = makeRegionWithPanel();
      const painted = surface.render(80);
      const box = surface.regionRects().find((entry) => entry.id === 'approval')!;
      const row = painted.findIndex((line) => strip(line).includes('2. Allow for session'));
      const second = strip(painted[row]!).indexOf('2. Allow for session');

      const result = surface.handleMouse({
        type: 'click',
        button: 'left',
        x: box.col + second + 1,
        y: row,
        screenX: box.col + second + 1,
        screenY: row,
        width: 80,
        height: 24,
        shift: false,
        alt: false,
        ctrl: false,
      });
      expect(result?.handled).toBe(true);
      expect(onRespond).not.toHaveBeenCalled();
    });

    it('does not draw the panel body while the approval is folded', () => {
      const onRespond = mock();
      const surface = new StatusSurfaceComponent({ terminalRows: () => 40 });
      const region = new ApprovalRegion();
      surface.setRegion(region);
      const data = payload({
        display: [{ type: 'file_content', path: 'big.ts', content: 'one\ntwo\nthree' }],
      });
      const panel = new ApprovalPanelComponent({ data }, onRespond);
      region.show(data, panel);
      const render = spyOn(panel, 'render');

      surface.render(80);

      expect(render).not.toHaveBeenCalled();
    });

    it('keeps one settling window for the whole prompt', () => {
      const { region, surface, onRespond } = makeRegionWithPanel();
      surface.render(80);
      setSystemTime(new Date(Date.now() + 1000));
      // A content refresh must not restart the guard the surface owns.
      region.onChange?.();
      const painted = surface.render(80);
      const box = surface.regionRects().find((entry) => entry.id === 'approval')!;
      const row = painted.findIndex((line) => strip(line).includes('2. Allow for session'));
      const second = strip(painted[row]!).indexOf('2. Allow for session');

      surface.handleMouse({
        type: 'click',
        button: 'left',
        x: box.col + second + 1,
        y: row,
        screenX: box.col + second + 1,
        screenY: row,
        width: 80,
        height: 24,
        shift: false,
        alt: false,
        ctrl: false,
      });

      expect(onRespond).toHaveBeenCalledWith(
        expect.objectContaining({ response: 'approved_for_session' }),
      );
    });

    it('scrolls the expanded body with the wheel', () => {
      const onRespond = mock();
      const surface = new StatusSurfaceComponent({ terminalRows: () => 40 });
      const region = new ApprovalRegion();
      surface.setRegion(region);
      const data = payload({
        display: [
          {
            type: 'file_content',
            path: 'one.ts',
            content: Array.from({ length: 40 }, (_, index) => `one ${index}`).join('\n'),
          },
          {
            type: 'file_content',
            path: 'two.ts',
            content: Array.from({ length: 40 }, (_, index) => `two ${index}`).join('\n'),
          },
          {
            type: 'file_content',
            path: 'three.ts',
            content: Array.from({ length: 40 }, (_, index) => `three ${index}`).join('\n'),
          },
        ],
      });
      const panel = new ApprovalPanelComponent({ data }, onRespond, undefined, undefined, {
        layout: { maxBodyRows: 5 },
      });
      region.show(data, panel);
      region.setExpanded(true);
      surface.render(80);
      const box = surface.regionRects().find((entry) => entry.id === 'approval')!;
      const wheel = (wheelDelta: number) =>
        surface.handleMouse({
          type: 'wheel',
          button: 'none',
          x: box.col + 1,
          y: box.from,
          screenX: box.col + 1,
          screenY: box.from,
          width: 80,
          height: 24,
          shift: false,
          alt: false,
          ctrl: false,
          wheelDelta,
        });

      const result = wheel(2);

      expect(result?.handled).toBe(true);
      // The region owns the clip, so it owns the scroll: the wheel moves the
      // body and asks for a repaint, and it stops asking once the body ends.
      expect(result?.render).toBe(true);
      expect(wheel(1_000)?.render).toBe(true);
      expect(wheel(1_000)?.render).toBe(false);
      expect(onRespond).not.toHaveBeenCalled();
    });
  });

  describe('raw keys (text entry)', () => {
    function makeFeedbackRegion(): {
      region: ApprovalRegion;
      surface: StatusSurfaceComponent;
      onRespond: Mock<(...args: any[]) => any>;
      panel: ApprovalPanelComponent;
    } {
      const onRespond = mock();
      const surface = new StatusSurfaceComponent({ terminalRows: () => 40 });
      const region = new ApprovalRegion();
      surface.setRegion(region);
      const data = payload({
        choices: [
          { label: 'Allow', response: 'approved' },
          { label: 'Reject with note', response: 'rejected', requires_feedback: true },
        ],
      });
      const panel = new ApprovalPanelComponent({ data }, onRespond);
      region.show(data, panel);
      return { region, surface, onRespond, panel };
    }

    function makeFeedbackRegionWithSurface(): {
      surface: StatusSurfaceComponent;
      onRespond: Mock<(...args: any[]) => any>;
    } {
      const { surface, onRespond } = makeFeedbackRegion();
      return { surface, onRespond };
    }

    it('takes the keyboard for the inline input and submits the typed reason', () => {
      const { region, surface, onRespond, panel } = makeFeedbackRegion();
      // Enter the requires_feedback choice from the folded form, then type.
      expect(region.handleNumber(2)).toBe(true);
      expect(panel.isTextEntryActive()).toBe(true);

      // Through the surface, which is the entry point the editor calls.
      expect(surface.handleRawInput('r')).toBe(true);
      expect(surface.handleRawInput('e')).toBe(true);
      expect(surface.handleRawInput('j')).toBe(true);
      // Digits are text here, not answers: the old path read them as choices.
      expect(onRespond).not.toHaveBeenCalled();
      expect(surface.handleRawInput('\r')).toBe(true);

      expect(onRespond).toHaveBeenCalledWith({
        response: 'rejected',
        feedback: 'rej',
        selected_label: undefined,
      });
    });

    it('sends typed digits to the inline input instead of answering with them', () => {
      const { region, surface, onRespond } = makeFeedbackRegion();
      expect(region.handleNumber(2)).toBe(true);

      // '1' would answer "Allow" through the normalized mapping; with the
      // inline input up it is text.
      expect(surface.handleRawInput('1')).toBe(true);
      expect(onRespond).not.toHaveBeenCalled();
      expect(surface.handleRawInput('\r')).toBe(true);
      expect(onRespond).toHaveBeenCalledWith(
        expect.objectContaining({ response: 'rejected', feedback: '1' }),
      );
    });

    it('falls through to the editor for keys the panel does not want', () => {
      const { region, surface, panel } = makeFeedbackRegion();
      // No inline input is up and 'r' is not one of the panel's Ctrl
      // shortcuts, so the surface refuses it and the editor keeps the key.
      expect(panel.isTextEntryActive()).toBe(false);
      expect(region.handleRawInput('r')).toBe(false);
      expect(surface.handleRawInput('r')).toBe(false);
      expect(surface.handleRawInput('\u000F')).toBe(true);
    });

    it('consumes Ctrl+E and opens the preview for a previewable block', () => {
      const onOpenPreview = mock();
      const surface = new StatusSurfaceComponent({ terminalRows: () => 40 });
      const region = new ApprovalRegion();
      surface.setRegion(region);
      const data = payload({
        display: [
          { type: 'diff', path: 'a.ts', old_text: 'a\n', new_text: 'b\n', is_summary: false },
        ],
      });
      const panel = new ApprovalPanelComponent({ data }, mock(), undefined, onOpenPreview);
      region.show(data, panel);

      expect(surface.focusedRegion()).toBe('approval');
      expect(surface.handleRawInput('\u0005')).toBe(true);
      expect(onOpenPreview).toHaveBeenCalledTimes(1);
      expect(onOpenPreview.mock.calls[0]?.[0]).toMatchObject({ type: 'diff', path: 'a.ts' });

      // Nothing previewable: the panel answers Ctrl+E as a no-op (the same as
      // `handleInput`), so the editor still must not see it.
      const second = new StatusSurfaceComponent({ terminalRows: () => 40 });
      const secondRegion = new ApprovalRegion();
      second.setRegion(secondRegion);
      const noPreview = mock();
      secondRegion.show(
        payload(),
        new ApprovalPanelComponent({ data: payload() }, mock(), undefined, noPreview),
      );
      expect(second.handleRawInput('\u0005')).toBe(true);
      expect(noPreview).not.toHaveBeenCalled();
    });

    it('types an approval rejection reason through the editor end to end', async () => {
      // The whole chain the defect was about: the editor is the only place the
      // keys arrive, and `StatusSurfaceKey` cannot carry them.
      const { CustomEditor } = await import('#/tui/components/editor/custom-editor');
      const tui = {
        requestRender: mock(),
        render: mock(() => []),
        terminal: { rows: 40, cols: 120 },
      } as unknown as import('@moonshot-ai/pi-tui').TUI;
      const editor = new CustomEditor(tui);
      const { surface, onRespond } = makeFeedbackRegionWithSurface();
      editor.onStatusSurfaceKey = (key) => surface.handleStatusSurfaceKey(key);
      editor.onStatusSurfaceRawInput = (data) => surface.handleRawInput(data);

      // 2 enters the feedback choice, then the reason is typed and submitted.
      for (const key of ['2', 'n', 'o', '!']) editor.handleInput(key);
      expect(onRespond).not.toHaveBeenCalled();
      editor.handleInput('\r');

      expect(onRespond).toHaveBeenCalledWith({
        response: 'rejected',
        feedback: 'no!',
        selected_label: undefined,
      });
      // None of it leaked into the draft.
      expect(editor.getText()).toBe('');
    });

    it('does not consume Ctrl+E when the approval lost focus', () => {
      const onOpenPreview = mock();
      const surface = new StatusSurfaceComponent({ terminalRows: () => 40 });
      const region = new ApprovalRegion();
      surface.setRegion(region);
      const data = payload({
        display: [
          { type: 'diff', path: 'a.ts', old_text: 'a\n', new_text: 'b\n', is_summary: false },
        ],
      });
      const panel = new ApprovalPanelComponent({ data }, mock(), undefined, onOpenPreview);
      region.show(data, panel);
      surface.focusRegion(null);

      expect(surface.handleRawInput('\u0005')).toBe(false);
      expect(onOpenPreview).not.toHaveBeenCalled();
    });
  });

  describe('left column keys', () => {
    it('walks the options with the arrow keys', () => {
      const { region, onRespond } = makeRegionWithPanel();
      // ↑/↓ move the highlight; Enter answers with whatever is highlighted.
      expect(region.handleKey('down')).toBe(true);
      expect(region.handleKey('enter')).toBe(true);
      expect(onRespond).toHaveBeenCalledWith(
        expect.objectContaining({ response: 'approved_for_session' }),
      );
    });

    it('reads ←/→ as option stepping, not as a column switch', () => {
      // The left column owns a horizontal meaning of its own; switching columns
      // is `Tab`, which is a strip-level gesture.
      const { region, onRespond } = makeRegionWithPanel();
      expect(region.handleKey('right')).toBe(true);
      expect(region.handleKey('enter')).toBe(true);
      expect(onRespond).toHaveBeenCalledWith(
        expect.objectContaining({ response: 'approved_for_session' }),
      );
    });
  });

  describe('escape reaches the focused region', () => {
    it('rejects through the surface, which is the path the editor calls', () => {
      const { surface, onRespond } = makeRegionWithPanel();
      expect(surface.focusedRegion()).toBe('approval');

      expect(surface.handleKey('escape')).toBe(true);

      expect(onRespond).toHaveBeenCalledWith({ response: 'rejected' });
      // The answer travels back through the controller; until the host clears
      // the region the surface must not release the keyboard on its own.
      expect(surface.focusedRegion()).toBe('approval');
    });

    it('hands the keyboard back when the focused region declines escape', () => {
      const surface = new StatusSurfaceComponent({ terminalRows: () => 40 });
      const updates = new StandInRightRegion();
      updates.setLines(['u1']);
      surface.setRegion(updates);
      surface.focusRegion('updates');

      expect(surface.handleKey('escape')).toBe(true);
      expect(surface.focusedRegion()).toBeNull();
    });
  });

  describe('paging never answers', () => {
    it('leaves a folded prompt unanswered', () => {
      const { region, onRespond } = makeRegionWithPanel();
      expect(region.handleKey('pageDown')).toBe(false);
      expect(region.handleKey('pageUp')).toBe(false);
      expect(onRespond).not.toHaveBeenCalled();
    });

    it('leaves the prompt unanswered through the surface', () => {
      const { surface, onRespond } = makeRegionWithPanel();
      expect(surface.handleKey('pageDown')).toBe(false);
      expect(surface.handleKey('pageUp')).toBe(false);
      expect(onRespond).not.toHaveBeenCalled();
    });

    it('scrolls the expanded body instead', () => {
      const onRespond = mock();
      const surface = new StatusSurfaceComponent({ terminalRows: () => 24 });
      const region = new ApprovalRegion();
      surface.setRegion(region);
      const data = payload({
        display: [
          {
            type: 'file_content',
            path: 'big.ts',
            content: Array.from({ length: 60 }, (_, index) => `line ${index}`).join('\n'),
          },
        ],
      });
      const panel = new ApprovalPanelComponent({ data }, onRespond);
      region.show(data, panel);
      region.setExpanded(true);
      surface.render(80);

      expect(region.handleKey('pageDown')).toBe(true);
      expect(region.handleKey('pageUp')).toBe(true);
      expect(onRespond).not.toHaveBeenCalled();
    });
  });

  describe('the interrupted-keystroke guard', () => {
    function makeGuardedRegion(wasTyping: boolean) {
      const onRespond = mock();
      const surface = new StatusSurfaceComponent({ terminalRows: () => 40 });
      const region = new ApprovalRegion();
      surface.setRegion(region);
      const data = payload();
      const panel = new ApprovalPanelComponent({ data }, onRespond, undefined, undefined, {
        wasTyping,
      });
      region.show(data, panel);
      return { region, surface, onRespond, panel };
    }

    it('drops the first approving keystroke routed by the surface', () => {
      const { region, onRespond } = makeGuardedRegion(true);
      // The Enter that was about to send the draft must not approve.
      expect(region.handleKey('enter')).toBe(true);
      expect(onRespond).not.toHaveBeenCalled();
      expect(region.handleKey('enter')).toBe(true);
      expect(onRespond).toHaveBeenCalledWith(expect.objectContaining({ response: 'approved' }));
    });

    it('drops it for a digit answer too', () => {
      const { region, onRespond } = makeGuardedRegion(true);
      expect(region.handleKey('digit1')).toBe(true);
      expect(onRespond).not.toHaveBeenCalled();
    });

    it('never drops a rejection', () => {
      const { region, onRespond } = makeGuardedRegion(true);
      expect(region.handleKey('digit3')).toBe(true);
      expect(onRespond).toHaveBeenCalledWith(expect.objectContaining({ response: 'rejected' }));
    });

    it('answers normally when the prompt did not interrupt typing', () => {
      const { region, onRespond } = makeGuardedRegion(false);
      expect(region.handleKey('enter')).toBe(true);
      expect(onRespond).toHaveBeenCalledWith(expect.objectContaining({ response: 'approved' }));
    });
  });

  describe('the inline feedback input is on screen', () => {
    it('unfolds when a choice owes a reason', () => {
      const onRespond = mock();
      const surface = new StatusSurfaceComponent({ terminalRows: () => 40 });
      const region = new ApprovalRegion();
      surface.setRegion(region);
      const data = payload({
        choices: [
          { label: 'Allow', response: 'approved' },
          { label: 'Reject with note', response: 'rejected', requires_feedback: true },
        ],
      });
      const panel = new ApprovalPanelComponent({ data }, onRespond);
      region.show(data, panel);

      expect(region.isExpanded()).toBe(false);
      expect(region.handleNumber(2)).toBe(true);
      expect(panel.isTextEntryActive()).toBe(true);
      // Folded, the region draws only its own summary, so the input would
      // collect the reason into nothing.
      expect(region.isExpanded()).toBe(true);
      expect(strip(surface.render(80).join('\n'))).toContain(
        t('tui.dialogs.approvalPanel.feedbackHint'),
      );
    });
  });

  describe('a long review keeps its answer surface', () => {
    afterEach(() => setSystemTime());

    function reviewPayload(): ApprovalPanelData {
      const lines = (prefix: string): string =>
        Array.from({ length: 40 }, (_, index) => `${prefix} ${index}`).join('\n');
      return payload({
        tool_name: 'ExitSpecMode',
        display: [
          {
            type: 'file_content',
            path: 'requirements.md',
            content: lines('req'),
            language: 'markdown',
          },
          { type: 'file_content', path: 'design.md', content: lines('design'), language: 'markdown' },
          { type: 'file_content', path: 'tasks.md', content: lines('task'), language: 'markdown' },
        ],
        choices: [
          { label: 'Approve', response: 'approved', selected_label: 'approve' },
          { label: 'Reject', response: 'rejected', selected_label: 'reject' },
          { label: 'Revise', response: 'rejected', selected_label: 'revise', requires_feedback: true },
        ],
      });
    }

    function makeReview() {
      const onRespond = mock();
      const surface = new StatusSurfaceComponent({ terminalRows: () => 40 });
      const region = new ApprovalRegion();
      surface.setRegion(region);
      const data = reviewPayload();
      const panel = new ApprovalPanelComponent({ data }, onRespond);
      region.show(data, panel);
      return { region, surface, onRespond, panel };
    }

    it('keeps the inline feedback field on screen when the body is long', () => {
      const { region, surface, panel } = makeReview();

      expect(region.handleKey('digit3')).toBe(true);
      expect(panel.isTextEntryActive()).toBe(true);

      // A spec review's body is far taller than the strip; the foot carrying
      // the choices and the field must survive the clip.
      const rows = strip(surface.render(80).join('\n'));
      expect(rows).toContain(t('tui.dialogs.approvalPanel.feedbackHint'));
      expect(rows).toContain('Revise');
    });

    it('pages the clipped body without answering', () => {
      const { region, surface, onRespond } = makeReview();
      region.setExpanded(true);
      surface.render(80);

      expect(region.handleKey('pageDown')).toBe(true);
      expect(onRespond).not.toHaveBeenCalled();
    });

    it('mirrors the surface focus into the panel', () => {
      const { surface, panel } = makeReview();
      expect(panel.focused).toBe(true);

      surface.focusRegion(null);
      expect(panel.focused).toBe(false);

      surface.focusRegion('approval');
      expect(panel.focused).toBe(true);
    });

    it('answers a click inside the panel instead of handing focus over', () => {
      const { region, surface, panel } = makeReview();
      region.handleKey('digit3');
      const rows = surface.render(80).map(strip);
      const footRow = rows.findLastIndex((line) => line.includes('2. Reject'));
      expect(footRow).toBeGreaterThan(0);
      const box = surface.regionRects().find((entry) => entry.id === 'approval')!;
      // Past the settling window the surface owns, so the click may commit.
      setSystemTime(new Date(Date.now() + 1_000));

      const result = surface.handleMouse({
        type: 'click',
        button: 'left',
        x: box.col + 6,
        y: footRow,
        screenX: box.col + 6,
        screenY: footRow,
        width: 80,
        height: 24,
        shift: false,
        alt: false,
        ctrl: false,
      });

      expect(result?.handled).toBe(true);
      // A panel that reads as unfocused answers every click as a hand-off and
      // never reaches its own rows; this one selected the row and left the
      // inline field.
      expect(result?.focus).not.toBe(true);
      expect(panel.isTextEntryActive()).toBe(false);
    });

    it('carries the reject label on escape', () => {
      const { surface, onRespond } = makeReview();

      expect(surface.handleKey('escape')).toBe(true);

      // A plan or spec review tells reject from revise by that label.
      expect(onRespond).toHaveBeenCalledWith({ response: 'rejected', selected_label: 'reject' });
    });

    it('keeps the prompt open while a reason is being typed', () => {
      const { region, surface, panel } = makeReview();
      region.handleKey('digit3');
      surface.render(80);
      expect(panel.isTextEntryActive()).toBe(true);
      expect(region.isExpanded()).toBe(true);

      // Neither Ctrl+T nor a click on the panel's body may fold the field the
      // reason is being typed into.
      expect(region.handleKey('toggle')).toBe(true);
      expect(region.isExpanded()).toBe(true);

      const box = surface.regionRects().find((entry) => entry.id === 'approval')!;
      surface.handleMouse({
        type: 'click',
        button: 'left',
        x: box.col + 4,
        y: box.from + 7,
        screenX: box.col + 4,
        screenY: box.from + 7,
        width: 80,
        height: 24,
        shift: false,
        alt: false,
        ctrl: false,
      });
      expect(region.isExpanded()).toBe(true);
      expect(panel.isTextEntryActive()).toBe(true);
    });
  });
});
