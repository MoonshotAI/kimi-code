import {
  Spacer,
  TuiDomScreen,
  type Component,
  type Terminal,
} from '@moonshot-ai/pi-tui';
import {
  AnsiComponentElement,
  DOM_ELEMENT,
  VirtualList,
  type Element,
} from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import { describe, expect, it, vi } from 'vitest';

import { CompactionComponent } from '#/tui/components/dialogs/compaction';
import { AgentSwarmProgressComponent } from '#/tui/components/messages/agent-swarm-progress';
import { AssistantMessageComponent } from '#/tui/components/messages/assistant-message';
import { GoalMarkerComponent } from '#/tui/components/messages/goal-markers';
import { PlanBoxComponent } from '#/tui/components/messages/plan-box';
import { ThinkingComponent } from '#/tui/components/messages/thinking';
import { ToolCallComponent } from '#/tui/components/messages/tool-call';
import { UsagePanelComponent } from '#/tui/components/messages/usage-panel';
import {
  ReplayTurnBoundaryComponent,
  UserMessageComponent,
} from '#/tui/components/messages/user-message';
import { createTUIState } from '#/tui/kimi-tui';
import { darkColors } from '#/tui/theme';
import { createMarkdownTheme } from '#/tui/theme/pi-tui-theme';
import { mountFooter } from '#/tui/tui-state';
import type { AppState } from '#/tui/types';
import { markTranscriptComponent } from '#/tui/utils/transcript-component-metadata';
import { isToolCallId, TurnTimeline } from '#/tui/utils/turn-timeline';
import { copyTextToClipboard } from '#/utils/clipboard/clipboard-text';

vi.mock('#/utils/clipboard/clipboard-text', () => ({
  copyTextToClipboard: vi.fn(async () => 'native' as const),
}));

const WIDTH = 80;
const HEIGHT = 24;
const TOTAL_ITEMS = 10_000;

type State = ReturnType<typeof createTUIState>;
type Cell = readonly [x: number, y: number];

function appState(): AppState {
  return {
    model: 'test-model',
    workDir: '/tmp/kimi-test',
    additionalDirs: [],
    sessionId: 'sess-virtual-10k',
    permissionMode: 'manual',
    planMode: false,
    inputMode: 'prompt',
    swarmMode: false,
    towerMode: false,
    thinkingEffort: 'off',
    contextUsage: 0,
    contextTokens: 0,
    maxContextTokens: 0,
    isCompacting: false,
    isReplaying: false,
    streamingPhase: 'idle',
    streamingStartTime: 0,
    stepRetry: null,
    theme: 'dark',
    version: '0.0.0-test',
    editorCommand: null,
    notifications: { enabled: true, condition: 'unfocused' },
    upgrade: { autoInstall: true },
    transcript: { toolCallDensity: 'compact', thinking: 'grouped' },
    availableModels: {},
    availableProviders: {},
    sessionTitle: null,
    mcpServersSummary: null,
    tuiMode: 'fullscreen',
  };
}

function stripAnsi(text: string): string {
  return text.replaceAll(/\u001B\[[0-9;?]*[a-zA-Z]|\u001B\][^\u0007]*\u0007/g, '');
}

function screenRows(vt: VirtualTerminal): string[] {
  return vt.getViewport().map((row) => stripAnsi(row).trimEnd());
}

function rowOf(vt: VirtualTerminal, needle: string): number {
  return screenRows(vt).findIndex((row) => row.includes(needle));
}

function countAnsiElements(root: Element): number {
  let count = root instanceof AnsiComponentElement ? 1 : 0;
  for (const child of root.children) {
    count += countAnsiElements(child);
  }
  return count;
}

function sgrMouse(button: number, [x, y]: Cell, final: 'M' | 'm' = 'M'): string {
  return `\u001B[<${String(button)};${String(x + 1)};${String(y + 1)}${final}`;
}

function addUserPrompt(state: State, id: string, text: string): UserMessageComponent {
  const user = new UserMessageComponent(text);
  markTranscriptComponent(user, {
    id,
    kind: 'user',
    content: text,
    renderMode: 'plain',
  });
  state.transcriptContainer.addChild(user);
  return user;
}

function addAssistantReply(state: State, markdown: string): AssistantMessageComponent {
  const assistant = new AssistantMessageComponent();
  assistant.updateContent(markdown);
  state.transcriptContainer.addChild(assistant);
  return assistant;
}

describe('10,000-item virtualized transcript on TuiDomScreen', () => {
  it('virtualizes 10,000 mixed items with zero AnsiComponentElements, exact sticky pill, anchor stability, O(log N) prompt jumps, offscreen Ctrl+F, and clean auto-scroll copy', async () => {
    const state = createTUIState({
      initialAppState: appState(),
      startup: { continueLast: false, yolo: false, auto: false, plan: false },
      tuiDom: true,
    });
    const vt = new VirtualTerminal(WIDTH, HEIGHT);
    (state.ui as { terminal: Terminal }).terminal = vt;
    mountFooter(state);
    state.editorContainer.addChild(state.editor);
    state.ui.setFocus(state.editor);
    const view = state.transcriptView!;
    state.transcriptContainer.setHost({
      withScrollAnchor: (toggle) => {
        view.withAnchoredScroll(toggle);
      },
      withBottomAnchor: (toggle, removedLines) => {
        view.withBottomAnchor(toggle, removedLines);
      },
      viewportRows: () => view.viewportRows,
      track: () => {},
      foldingChanged: () => {},
    });

    const mdTheme = createMarkdownTheme();
    let ancientAssistant: AssistantMessageComponent | undefined;
    let midStickyAUser: UserMessageComponent | undefined;
    let midStickyAAssistant: AssistantMessageComponent | undefined;
    let midStickyBAssistant: AssistantMessageComponent | undefined;

    for (let idx = 0; idx < TOTAL_ITEMS - 16; idx++) {
      if (idx === 120) {
        addUserPrompt(state, 'u-ancient', 'Locate the archived token from turn 120');
        idx++;
        ancientAssistant = addAssistantReply(
          state,
          'Archived historical record: ancient-needle-42 verified across distributed shards.',
        );
        continue;
      }
      if (idx === 4_200) {
        midStickyAUser = addUserPrompt(
          state,
          'u-sticky-a',
          'Sticky checkpoint alpha question header\nExtra detail line alpha',
        );
        idx++;
        midStickyAAssistant = addAssistantReply(
          state,
          Array.from({ length: 28 }, (_, line) => `Alpha long body line ${String(line)}`).join('\n\n'),
        );
        continue;
      }
      if (idx === 6_400) {
        addUserPrompt(state, 'u-sticky-b', 'Sticky checkpoint bravo question header');
        idx++;
        midStickyBAssistant = addAssistantReply(
          state,
          Array.from({ length: 28 }, (_, line) => `Bravo long body line ${String(line)}`).join('\n\n'),
        );
        continue;
      }

      const slot = idx % 12;
      switch (slot) {
        case 0:
          addUserPrompt(
            state,
            `u-${String(idx)}`,
            idx % 24 === 0
              ? `User turn ${String(idx)} multi-line request\nSecond line for turn ${String(idx)}`
              : `User turn ${String(idx)} concise prompt`,
          );
          break;
        case 1: {
          const thinking = new ThinkingComponent(
            Array.from({ length: 6 }, (_, j) => `Reasoning step ${String(j)} for ${String(idx)}`).join('\n'),
            true,
            'finalized',
          );
          thinking.finalize({ known: true, ms: 1_200 });
          state.transcriptContainer.addChild(thinking);
          break;
        }
        case 2:
          state.transcriptContainer.addChild(
            new ToolCallComponent(
              { id: `tc-${String(idx)}`, name: 'Read', args: { path: `/repo/src/mod-${String(idx)}.ts` } },
              {
                tool_call_id: `tc-${String(idx)}`,
                output: 'line 1\nline 2\nline 3\nline 4',
                is_error: false,
              },
              undefined,
              '/repo',
            ),
          );
          break;
        case 3:
          addAssistantReply(
            state,
            `Assistant synthesis for slot ${String(idx)} with **bold** details and clear wrap behavior across terminal widths.`,
          );
          break;
        case 4:
          state.transcriptContainer.addChild(
            new PlanBoxComponent(
              `Plan milestone ${String(idx)}\n\n- verify virtual window\n- verify clean selection`,
              mdTheme,
              darkColors.primary,
              `/tmp/plan-${String(idx)}.md`,
            ),
          );
          break;
        case 5:
          state.transcriptContainer.addChild(
            new UsagePanelComponent(
              () => ['Session usage', `  kimi-k2  turn ${String(idx)}  input 4k  output 1k`],
              'primary',
            ),
          );
          break;
        case 6: {
          const compaction = new CompactionComponent(undefined, undefined, undefined);
          compaction.markDone(120_000, 32_000, `Compacted context at ${String(idx)}`);
          state.transcriptContainer.addChild(compaction);
          break;
        }
        case 7:
          state.transcriptContainer.addChild(
            new GoalMarkerComponent(
              `Goal checkpoint ${String(idx)}`,
              `Criterion satisfied at ${String(idx)}`,
              'primary',
            ),
          );
          break;
        case 8: {
          const swarm = new AgentSwarmProgressComponent({
            description: `Parallel audit ${String(idx)}`,
          });
          swarm.updateArgs({
            description: `Parallel audit ${String(idx)}`,
            items: ['Inspect engine invariants', 'Verify selection output'],
          });
          swarm.markInputComplete();
          swarm.markToolCallEnded();
          state.transcriptContainer.addChild(swarm);
          break;
        }
        case 9:
          state.transcriptContainer.addChild(new Spacer(1));
          break;
        case 10:
          state.transcriptContainer.addChild(new ReplayTurnBoundaryComponent());
          break;
        default:
          addAssistantReply(
            state,
            `Follow-up note ${String(idx)}\n\n1. First bullet at ${String(idx)}\n2. Second bullet at ${String(idx)}`,
          );
          break;
      }
    }

    const unmountedJumpUser = addUserPrompt(state, 'u-jump-prev', 'Unmounted jump target question');
    const unmountedJumpAssistant = addAssistantReply(state, 'Unmounted jump target answer');

    const tallSepThinking = new ThinkingComponent(
      Array.from({ length: 12 }, (_, i) => `Deep thought line ${String(i)}`).join('\n'),
      true,
      'finalized',
    );
    tallSepThinking.finalize({ known: true, ms: 2_500 });
    state.transcriptContainer.addChild(tallSepThinking);
    for (let t = 0; t < 3; t++) {
      state.transcriptContainer.addChild(
        new ToolCallComponent(
          { id: `sep-tool-${String(t)}`, name: 'Bash', args: { command: `echo step-${String(t)}` } },
          {
            tool_call_id: `sep-tool-${String(t)}`,
            output: Array.from({ length: 12 }, (_, r) => `tool output ${String(t)}-${String(r)}`).join('\n'),
            is_error: false,
          },
          undefined,
          '/repo',
        ),
      );
    }
    state.transcriptContainer.toggleGroup(tallSepThinking);

    addUserPrompt(state, 'u-above-fold', 'Turn with expandable group above anchor');
    const foldThinking = new ThinkingComponent(
      Array.from({ length: 10 }, (_, i) => `Expandable above-viewport thought ${String(i)}`).join('\n'),
      true,
      'finalized',
    );
    foldThinking.finalize({ known: true, ms: 1_800 });
    const aboveFoldGroupAnchor: Component = foldThinking;
    state.transcriptContainer.addChild(foldThinking);
    state.transcriptContainer.addChild(
      new ToolCallComponent(
        { id: 'fold-tool-1', name: 'Read', args: { path: '/repo/anchor.ts' } },
        {
          tool_call_id: 'fold-tool-1',
          output: Array.from({ length: 8 }, (_, i) => `anchor file line ${String(i)}`).join('\n'),
          is_error: false,
        },
        undefined,
        '/repo',
      ),
    );
    addAssistantReply(
      state,
      Array.from({ length: 8 }, (_, i) => `Pre-anchor prose line ${String(i)}`).join('\n\n'),
    );

    addUserPrompt(state, 'u-anchor', 'Anchor section question');
    const anchorAssistant = addAssistantReply(
      state,
      [
        'ANCHOR-BODY-START paragraph zero with clean prose',
        ...Array.from({ length: 14 }, (_, i) => `Anchor section paragraph ${String(i + 1)} with clean prose`),
      ].join('\n\n'),
    );

    const tailUser = addUserPrompt(state, 'u-tail-copy', 'Final copyable question alpha');
    addAssistantReply(
      state,
      [
        'Final copyable response line one',
        'Final copyable response line two',
        'Final copyable response line three',
      ].join('\n\n'),
    );
    state.transcriptContainer.addChild(
      new PlanBoxComponent(
        'Final plan step one\n\nFinal plan step two',
        mdTheme,
        darkColors.success,
        '/tmp/final-plan.md',
      ),
    );
    addAssistantReply(
      state,
      Array.from({ length: 8 }, (_, i) => `Trailing copyable tail line ${String(i)}`).join('\n\n'),
    );

    expect(state.transcriptContainer.children.length).toBe(TOTAL_ITEMS);

    state.ui.start();
    await vt.waitForRender();
    if (!(state.ui instanceof TuiDomScreen)) {
      throw new Error('expected TuiDomScreen');
    }
    const screen = state.ui;

    try {
      const renderSpy = vi.spyOn(state.transcriptContainer, 'render');
      const virtualList = state.transcriptContainer[DOM_ELEMENT]();
      expect(virtualList).toBeInstanceOf(VirtualList);
      expect(virtualList.children.length).toBeLessThan(60);
      expect(countAnsiElements(view[DOM_ELEMENT]())).toBe(0);

      const layout = state.transcriptContainer.getElementLayout()!;
      const stickyAIdx = layout.children.indexOf(midStickyAAssistant!);
      const stickyBIdx = layout.children.indexOf(midStickyBAssistant!);
      expect(stickyAIdx).toBeGreaterThan(0);
      expect(stickyBIdx).toBeGreaterThan(stickyAIdx);

      virtualList.scrollToIndex(stickyAIdx + 1, { block: 'start', offset: 6 });
      screen.renderNow();
      await vt.flush();
      screen.renderNow();
      await vt.flush();
      expect(screenRows(vt)[0]).toContain('❯ Sticky checkpoint alpha question header');
      expect(virtualList.children.length).toBeLessThan(60);
      expect(countAnsiElements(view[DOM_ELEMENT]())).toBe(0);

      virtualList.scrollToIndex(stickyBIdx + 1, { block: 'start', offset: 6 });
      screen.renderNow();
      await vt.flush();
      screen.renderNow();
      await vt.flush();
      expect(screenRows(vt)[0]).toContain('❯ Sticky checkpoint bravo question header');

      virtualList.scrollToIndex(stickyAIdx + 1, { block: 'start', offset: 6 });
      screen.renderNow();
      await vt.flush();
      screen.renderNow();
      await vt.flush();
      expect(screenRows(vt)[0]).toContain('❯ Sticky checkpoint alpha question header');

      vt.sendInput(sgrMouse(0, [6, 0], 'M'));
      vt.sendInput(sgrMouse(0, [6, 0], 'm'));
      await vt.waitForRender();
      screen.renderNow();
      await vt.flush();
      expect(midStickyAUser![DOM_ELEMENT]().isConnected).toBe(true);
      expect(rowOf(vt, 'Sticky checkpoint alpha question header')).toBeGreaterThanOrEqual(0);
      expect(rowOf(vt, 'Extra detail line alpha')).toBeGreaterThan(0);

      const anchorIdx = state.transcriptContainer.getElementLayout()!.children.indexOf(anchorAssistant);
      expect(anchorIdx).toBeGreaterThan(0);
      virtualList.scrollToIndex(anchorIdx + 1, { block: 'start' });
      screen.renderNow();
      await vt.flush();
      screen.renderNow();
      await vt.flush();
      expect(screen.isFollowingOutput).toBe(false);
      const pinnedRow = rowOf(vt, 'ANCHOR-BODY-START');
      expect(pinnedRow).toBeGreaterThanOrEqual(0);

      state.transcriptContainer.toggleGroup(aboveFoldGroupAnchor);
      screen.renderNow();
      await vt.flush();
      screen.renderNow();
      await vt.flush();
      expect(rowOf(vt, 'ANCHOR-BODY-START')).toBe(pinnedRow);

      state.transcriptContainer.toggleGroup(aboveFoldGroupAnchor);
      screen.renderNow();
      await vt.flush();
      screen.renderNow();
      await vt.flush();
      expect(rowOf(vt, 'ANCHOR-BODY-START')).toBe(pinnedRow);

      vt.resize(48, HEIGHT);
      screen.renderNow();
      await vt.flush();
      screen.renderNow();
      await vt.flush();
      expect(rowOf(vt, 'ANCHOR-BODY-START')).toBe(pinnedRow);

      vt.resize(120, HEIGHT);
      screen.renderNow();
      await vt.flush();
      screen.renderNow();
      await vt.flush();
      expect(rowOf(vt, 'ANCHOR-BODY-START')).toBe(pinnedRow);

      vt.resize(WIDTH, HEIGHT);
      screen.renderNow();
      await vt.flush();
      screen.renderNow();
      await vt.flush();
      expect(rowOf(vt, 'ANCHOR-BODY-START')).toBe(pinnedRow);

      const tailIdx = state.transcriptContainer.getElementLayout()!.children.indexOf(tailUser);
      virtualList.scrollToIndex(tailIdx + 1, { block: 'start' });
      screen.renderNow();
      await vt.flush();
      expect(unmountedJumpUser[DOM_ELEMENT]().isConnected).toBe(false);
      expect(unmountedJumpAssistant[DOM_ELEMENT]().isConnected).toBe(false);

      vt.sendInput('\u001B[1;6A');
      await vt.waitForRender();
      expect(rowOf(vt, 'ANCHOR-BODY-START')).toBeGreaterThanOrEqual(0);
      vt.sendInput('\u001B[1;6A');
      await vt.waitForRender();
      expect(rowOf(vt, 'Anchor section question')).toBeGreaterThanOrEqual(0);
      vt.sendInput('\u001B[1;6A');
      await vt.waitForRender();
      expect(rowOf(vt, 'Anchor section question')).toBeGreaterThanOrEqual(0);
      vt.sendInput('\u001B[1;6A');
      await vt.waitForRender();
      expect(rowOf(vt, 'Pre-anchor prose line 0')).toBeGreaterThanOrEqual(0);
      vt.sendInput('\u001B[1;6A');
      await vt.waitForRender();
      expect(rowOf(vt, 'Turn with expandable group above anchor')).toBeGreaterThanOrEqual(0);
      vt.sendInput('\u001B[1;6A');
      await vt.waitForRender();
      expect(rowOf(vt, 'Unmounted jump target answer')).toBeGreaterThanOrEqual(0);

      vt.sendInput('\u001B[1;6A');
      await vt.waitForRender();
      expect(rowOf(vt, 'Unmounted jump target question')).toBeGreaterThanOrEqual(0);

      vt.sendInput('\u001B[1;6B');
      await vt.waitForRender();
      expect(rowOf(vt, 'Unmounted jump target answer')).toBeGreaterThanOrEqual(0);
      expect(renderSpy).not.toHaveBeenCalled();

      screen.scrollToBottom();
      screen.renderNow();
      await vt.flush();
      expect(ancientAssistant![DOM_ELEMENT]().isConnected).toBe(false);

      screen.openSearch('ancient-needle-42');
      screen.renderNow();
      await vt.flush();
      const matchRow = rowOf(vt, 'ancient-needle-42');
      expect(matchRow).toBeGreaterThanOrEqual(0);
      expect(ancientAssistant![DOM_ELEMENT]().isConnected).toBe(true);
      expect(virtualList.children.length).toBeLessThan(60);
      expect(countAnsiElements(view[DOM_ELEMENT]())).toBe(0);
      expect(screenRows(vt).some((row) => row.includes('1/1'))).toBe(true);

      vt.sendInput('\u001B');
      await vt.waitForRender();

      virtualList.scrollToIndex(tailIdx + 1, { block: 'start' });
      screen.renderNow();
      await vt.flush();
      screen.renderNow();
      await vt.flush();

      const dragStartRow = rowOf(vt, 'Final copyable question alpha');
      const editorTopRow = rowOf(vt, '│ >');
      expect(dragStartRow).toBeGreaterThanOrEqual(0);
      expect(editorTopRow).toBeGreaterThan(dragStartRow);
      const topBeforeDrag = screen.viewportTop;
      vi.mocked(copyTextToClipboard).mockClear();
      vt.sendInput(sgrMouse(0, [0, dragStartRow], 'M'));
      vt.sendInput(sgrMouse(32, [30, editorTopRow], 'M'));
      for (let frame = 0; frame < 60 && screen.viewportTop < topBeforeDrag + 4; frame++) {
        await vt.waitForRender();
      }
      vt.sendInput(sgrMouse(0, [30, editorTopRow], 'm'));
      await vt.waitForRender();

      const copied = vi.mocked(copyTextToClipboard).mock.calls.at(-1)?.[0] ?? '';
      expect(screen.viewportTop).toBeGreaterThanOrEqual(topBeforeDrag + 4);
      expect(copied).toContain('Final copyable question alpha');
      expect(copied).toContain('Final copyable response line one');
      expect(copied).toContain('Final plan step one');
      expect(copied).not.toContain('❯');
      expect(copied).not.toContain('●');
      expect(copied).not.toMatch(/[┌─┐│└┘╭╮╰╯]/);
      expect(
        copied
          .split('\n')
          .filter((line) => line.length > 0)
          .every((line) => !line.startsWith('  ')),
      ).toBe(true);
      expect(renderSpy).not.toHaveBeenCalled();
    } finally {
      screen.stop();
    }
  });

  it('pauses offscreen TranscriptGroupComponent animation frames when unmounted and resumes on scroll back', async () => {
    vi.useFakeTimers();
    const state = createTUIState({
      initialAppState: appState(),
      startup: { continueLast: false, yolo: false, auto: false, plan: false },
      tuiDom: true,
    });
    const vt = new VirtualTerminal(WIDTH, HEIGHT);
    (state.ui as { terminal: Terminal }).terminal = vt;
    mountFooter(state);
    state.editorContainer.addChild(state.editor);
    state.ui.setFocus(state.editor);
    const screen = state.ui as TuiDomScreen;
    const view = state.transcriptView!;
    const transcript = state.transcriptContainer;
    transcript.setHost({
      withScrollAnchor: (toggle) => {
        view.withAnchoredScroll(toggle);
      },
      withBottomAnchor: (toggle, removedLines) => {
        view.withBottomAnchor(toggle, removedLines);
      },
      viewportRows: () => view.viewportRows,
      track: () => {},
      foldingChanged: () => {},
    });

    try {
      for (let i = 0; i < 40; i++) {
        addUserPrompt(state, `u-fill-${String(i)}`, `Filler prompt ${String(i)}`);
        addAssistantReply(state, `Filler response ${String(i)}\nline two\nline three`);
      }
      addUserPrompt(state, 'u-live', 'Inspect live pending tools');
      const rafSpy = vi.spyOn(screen, 'requestAnimationFrame');
      transcript.setPresentationOptions({
        fullscreen: true,
        toolCallDensity: 'compact',
        thinking: 'grouped',
      });
      const timeline = new TurnTimeline();
      timeline.turnStarted();
      const doneId = 'tc-done-1';
      const liveId = 'tc-live-2';
      if (isToolCallId(doneId)) {
        timeline.callStarted(doneId, 'Read');
        timeline.callResult(doneId);
      }
      if (isToolCallId(liveId)) {
        timeline.callStarted(liveId, 'Read');
      }
      transcript.setTimeline(timeline);
      transcript.addChild(
        new ToolCallComponent(
          { id: doneId, name: 'Read', args: { path: '/repo/src/done-1.ts' } },
          { tool_call_id: doneId, output: 'ok', is_error: false },
          screen,
          '/repo',
        ),
      );
      transcript.addChild(
        new ToolCallComponent(
          { id: liveId, name: 'Read', args: { path: '/repo/src/live-2.ts' } },
          undefined,
          screen,
          '/repo',
        ),
      );

      screen.start();
      screen.renderNow();

      const virtualList = transcript.activeVirtualList!;
      expect(virtualList).toBeDefined();
      expect(screen.isFollowingOutput).toBe(true);
      expect(rafSpy).toHaveBeenCalled();

      virtualList.scrollToIndex(0, { block: 'start' });
      screen.renderNow();
      vi.advanceTimersByTime(50);
      rafSpy.mockClear();
      vi.advanceTimersByTime(80);
      expect(rafSpy).not.toHaveBeenCalled();

      screen.scrollToBottom();
      screen.renderNow();
      expect(view.viewportRows).toBeGreaterThan(0);
      expect(rafSpy).toHaveBeenCalled();
      rafSpy.mockRestore();
    } finally {
      screen.stop();
      vi.useRealTimers();
    }
  });
});
