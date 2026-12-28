import type { GoalSnapshot } from '@moonshot-ai/kimi-code-sdk';
import { TuiDomScreen, type Component } from '@moonshot-ai/pi-tui';
import {
  DOM_ELEMENT,
  renderElementToAnsiLines,
  ScrollView,
  TextBlock,
  TuiPointerEvent,
  type Element,
} from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MermaidBlock } from '#/tui/components/markdown/mermaid-block';
import { AgentGroupComponent } from '#/tui/components/messages/agent-group';
import { AgentSwarmProgressComponent } from '#/tui/components/messages/agent-swarm-progress';
import { AssistantMessageComponent } from '#/tui/components/messages/assistant-message';
import { BackgroundAgentStatusComponent } from '#/tui/components/messages/background-agent-status';
import { CardBranchRow, CardHeader } from '#/tui/components/messages/card-header';
import { CronMessageComponent } from '#/tui/components/messages/cron-message';
import { GoalMarkerComponent } from '#/tui/components/messages/goal-markers';
import {
  GoalCompletionMessageComponent,
  GoalStatusMessageComponent,
} from '#/tui/components/messages/goal-panel';
import { InvocationMessageComponent } from '#/tui/components/messages/invocation-message';
import { JumpToBottomButton } from '#/tui/components/messages/jump-to-bottom';
import { ReadGroupComponent } from '#/tui/components/messages/read-group';
import { ShellExecutionComponent } from '#/tui/components/messages/shell-execution';
import { ShellRunComponent } from '#/tui/components/messages/shell-run';
import { NoticeMessageComponent, StatusMessageComponent } from '#/tui/components/messages/status-message';
import { StickyUserMessageComponent } from '#/tui/components/messages/sticky-user-message';
import { SwarmModeMarkerComponent } from '#/tui/components/messages/swarm-markers';
import { ThinkingComponent } from '#/tui/components/messages/thinking';
import { ToolCallComponent } from '#/tui/components/messages/tool-call';
import { TranscriptContainer } from '#/tui/components/messages/transcript-container';
import {
  TranscriptGroupComponent,
  TranscriptRowComponent,
} from '#/tui/components/messages/transcript-group';
import { TranscriptView } from '#/tui/components/messages/transcript-view';
import { UsagePanelComponent, usageReportParts } from '#/tui/components/messages/usage-panel';
import { UserMessageComponent } from '#/tui/components/messages/user-message';
import { WorktreeProgressComponent } from '#/tui/components/messages/worktree-progress';
import { currentTheme } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';
import { createMarkdownTheme } from '#/tui/theme/pi-tui-theme';
import type { LogicalTranscriptItem } from '#/tui/utils/transcript-items';
import { isToolCallId, TurnTimeline } from '#/tui/utils/turn-timeline';
import { copyTextToClipboard } from '#/utils/clipboard/clipboard-text';

import { expectCleanComponentLifecycle } from '../helpers/component-lifecycle';

vi.mock('#/utils/clipboard/clipboard-text', () => ({
  copyTextToClipboard: vi.fn(async () => 'native' as const),
}));

const MERMAID_BODY = 'flowchart LR\n  A-->B';
const MERMAID_RAW = `\`\`\`mermaid\n${MERMAID_BODY}\n\`\`\``;

function findCopyButton(root: Element): TextBlock {
  const visit = (node: Element): TextBlock | undefined => {
    if (node instanceof TextBlock && node.textContent.includes('Copy')) return node;
    for (const child of node.children) {
      const found = visit(child);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const button = visit(root);
  if (button === undefined) throw new Error('expected Mermaid copy button');
  return button;
}

function sampleGoal(): GoalSnapshot {
  return {
    goalId: 'g-lifecycle',
    objective: 'Verify DOM lifecycle cleanup',
    status: 'active',
    turnsUsed: 2,
    tokensUsed: 1200,
    wallClockMs: 5000,
    budget: {
      turnBudget: 10,
      tokenBudget: null,
      wallClockBudgetMs: null,
    },
  } as GoalSnapshot;
}

function logicalItem(display: Component, callId?: string): LogicalTranscriptItem {
  return {
    kind: 'logical',
    source: display,
    display,
    sourceIndex: 0,
    projectionVersion: 1,
    family: 'tool',
    fold: { kind: 'explore' },
    current: true,
    event: {
      kind: 'read',
      path: 'src/index.ts',
      outcome: { calls: 1, failed: 0, interrupted: 0 },
    },
    label: { verb: 'Read', rowVerb: 'Read', subject: 'src/index.ts' },
    status: { kind: 'running' },
    ...(callId !== undefined && isToolCallId(callId) ? { callId } : {}),
  };
}

function groupInteraction(screen: TuiDomScreen) {
  return {
    toggleGroup: () => {},
    toggleRow: () => true,
    plainClick: () => true,
    viewportRows: () => 24,
    requestRender: () => screen.requestRender(),
    requestAnimationFrame: (callback: (time: number) => void) => screen.requestAnimationFrame(callback),
    cancelAnimationFrame: (handle: number) => screen.cancelAnimationFrame(handle),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.mocked(copyTextToClipboard).mockReset();
  vi.mocked(copyTextToClipboard).mockResolvedValue('native');
});

describe('main messages and MermaidBlock DOM component lifecycle', () => {
  it('cleans up MermaidBlock on mount/unmount and clears the copy revert timer on disconnect', async () => {
    await expectCleanComponentLifecycle(() =>
      new MermaidBlock(MERMAID_BODY, MERMAID_RAW, 0, createMarkdownTheme(), { copySource: true })[
        DOM_ELEMENT
      ](),
    );

    const vt = new VirtualTerminal(80, 24);
    const screen = new TuiDomScreen(vt);
    screen.document.theme = documentTheme(currentTheme.palette);
    screen.start();
    screen.renderNow();
    await vt.flush();

    const visualChanges = vi.fn();
    const block = new MermaidBlock(MERMAID_BODY, MERMAID_RAW, 0, createMarkdownTheme(), {
      copySource: true,
      onVisualStateChange: visualChanges,
    });
    const el = block[DOM_ELEMENT]();
    const button = findCopyButton(el);

    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    const pendingTimers = new Set<unknown>();
    globalThis.setTimeout = ((cb: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      const handle: unknown = origSetTimeout(
        (...cbArgs: unknown[]) => {
          pendingTimers.delete(handle);
          cb(...cbArgs);
        },
        ms,
        ...args,
      );
      pendingTimers.add(handle);
      return handle as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout;
    globalThis.clearTimeout = ((handle?: ReturnType<typeof setTimeout>) => {
      pendingTimers.delete(handle);
      origClearTimeout(handle);
    }) as typeof clearTimeout;

    try {
      for (let cycle = 0; cycle < 2; cycle += 1) {
        screen.document.root.append(el);
        screen.renderNow();
        await vt.flush();
        expect(button.textContent).toContain('Copy Source');

        button.dispatchEvent(new TuiPointerEvent('click', { x: 0, y: 0, button: 'left' }));
        await vi.waitFor(() => {
          expect(pendingTimers.size).toBe(1);
          expect(button.textContent).toContain('Copied');
        });

        el.remove();
        expect(pendingTimers.size).toBe(0);
        expect(button.textContent).toContain('Copy Source');
      }
    } finally {
      for (const handle of pendingTimers) {
        origClearTimeout(handle as ReturnType<typeof setTimeout>);
      }
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClearTimeout;
      screen.stop();
    }
  });

  it.each([
    {
      name: 'UserMessageComponent',
      create: () => new UserMessageComponent('Hello lifecycle')[DOM_ELEMENT](),
    },
    {
      name: 'AssistantMessageComponent',
      create: () => {
        const message = new AssistantMessageComponent();
        message.updateContent(`Summary:\n\n${MERMAID_RAW}`);
        return message[DOM_ELEMENT]();
      },
    },
    {
      name: 'ThinkingComponent (finalized)',
      create: () => {
        const thinking = new ThinkingComponent('Line 1\nLine 2\nLine 3\nLine 4', true, 'finalized');
        thinking.finalize({ known: true, ms: 2_000 });
        return thinking[DOM_ELEMENT]();
      },
    },
    {
      name: 'ThinkingComponent (live animated)',
      create: (screen: TuiDomScreen) => {
        const thinking = new ThinkingComponent('Streaming thought…', true, 'live', screen);
        return thinking[DOM_ELEMENT]();
      },
    },
    {
      name: 'ToolCallComponent (completed)',
      create: () =>
        new ToolCallComponent(
          { id: 'tc-1', name: 'Bash', args: { command: 'echo hi\necho bye' } },
          { tool_call_id: 'tc-1', output: 'hi\nbye', is_error: false },
        )[DOM_ELEMENT](),
    },
    {
      name: 'ToolCallComponent (running subagent timer)',
      create: (screen: TuiDomScreen) => {
        const card = new ToolCallComponent(
          { id: 'tc-agent', name: 'Agent', args: { description: 'inspect code' } },
          undefined,
          screen,
        );
        card.onSubagentSpawned({ agentId: 'sub-1', agentName: 'explore', runInBackground: false });
        card.onSubagentStarted({ agentId: 'sub-1', agentName: 'explore', runInBackground: false });
        return card[DOM_ELEMENT]();
      },
    },
    {
      name: 'ToolCallComponent (foreground bash detach timer)',
      create: (screen: TuiDomScreen) => {
        const card = new ToolCallComponent(
          { id: 'tc-bash', name: 'Bash', args: { command: 'sleep 10' } },
          undefined,
          screen,
        );
        card.markForegroundTaskRunning(Date.now());
        return card[DOM_ELEMENT]();
      },
    },
    {
      name: 'TranscriptGroupComponent',
      create: (screen: TuiDomScreen) => {
        const timeline = new TurnTimeline();
        timeline.turnStarted();
        timeline.thinkingDelta('Inspecting repository');
        const tool = new ToolCallComponent(
          { id: 'tc-read', name: 'Read', args: { path: '/work/src/index.ts' } },
          { tool_call_id: 'tc-read', output: 'export const x = 1;', is_error: false },
          screen,
          '/work',
        );
        const item = logicalItem(tool, 'tc-read');
        const group = new TranscriptGroupComponent(
          {
            anchor: tool,
            sourceIndex: 0,
            members: [item],
            pending: [],
            last: true,
            expanded: false,
            timeline,
          },
          groupInteraction(screen),
        );
        return group[DOM_ELEMENT]();
      },
    },
    {
      name: 'TranscriptRowComponent',
      create: (screen: TuiDomScreen) => {
        const timeline = new TurnTimeline();
        timeline.turnStarted();
        const tool = new ToolCallComponent(
          { id: 'tc-row', name: 'Bash', args: { command: 'npm test' } },
          undefined,
          screen,
          '/work',
        );
        const row = new TranscriptRowComponent(
          logicalItem(tool, 'tc-row'),
          timeline,
          groupInteraction(screen),
        );
        return row[DOM_ELEMENT]();
      },
    },
    {
      name: 'JumpToBottomButton',
      create: () => {
        const button = new JumpToBottomButton(() => {});
        button.place(80, true);
        return button[DOM_ELEMENT]();
      },
    },
    {
      name: 'StickyUserMessageComponent',
      create: () => {
        const user = new UserMessageComponent('Pinned prompt');
        const sticky = new StickyUserMessageComponent(() => {});
        sticky.setJudgment({ component: user, summary: 'Pinned prompt', targetY: 0 });
        return sticky[DOM_ELEMENT]();
      },
    },
    {
      name: 'StatusMessageComponent',
      create: () =>
        new StatusMessageComponent(['Run ', { command: '/help' }, ' for commands'])[DOM_ELEMENT](),
    },
    {
      name: 'NoticeMessageComponent',
      create: () => new NoticeMessageComponent('Notice title', 'Notice detail')[DOM_ELEMENT](),
    },
    {
      name: 'UsagePanelComponent',
      create: () =>
        new UsagePanelComponent(
          () =>
            usageReportParts({
              sessionUsage: { byModel: {} },
              contextUsage: 0.25,
              contextTokens: 2500,
              maxContextTokens: 10000,
            }),
          'primary',
        )[DOM_ELEMENT](),
    },
    {
      name: 'GoalStatusMessageComponent',
      create: () => new GoalStatusMessageComponent(sampleGoal())[DOM_ELEMENT](),
    },
    {
      name: 'GoalCompletionMessageComponent',
      create: () => new GoalCompletionMessageComponent('Goal complete\nAll checks pass')[DOM_ELEMENT](),
    },
    {
      name: 'ShellRunComponent',
      create: (screen: TuiDomScreen) => {
        const run = new ShellRunComponent(() => screen.requestRender());
        run.appendOutput('building...\n');
        return run[DOM_ELEMENT]();
      },
    },
    {
      name: 'WorktreeProgressComponent',
      create: (screen: TuiDomScreen) => {
        const progress = new WorktreeProgressComponent(() => screen.requestRender());
        progress.update({
          phase: 'creating',
          name: 'feat-wt',
          rows: [{ step: 'check', status: 'running', sourceDir: '/work' }],
        });
        return progress[DOM_ELEMENT]();
      },
    },
    {
      name: 'AgentSwarmProgressComponent',
      create: (screen: TuiDomScreen) => {
        const swarm = new AgentSwarmProgressComponent({
          description: 'Review files',
          requestRender: () => screen.requestRender(),
          ui: screen,
        });
        swarm.updateArgs({ description: 'Review files', items: ['a.ts', 'b.ts'] });
        swarm.markInputComplete();
        swarm.registerSubagent({ agentId: 'sw-1', swarmIndex: 1 });
        swarm.markStarted('sw-1');
        return swarm[DOM_ELEMENT]();
      },
    },
    {
      name: 'ReadGroupComponent',
      create: (screen: TuiDomScreen) => {
        const group = new ReadGroupComponent(screen);
        group.attach(
          'r1',
          new ToolCallComponent(
            { id: 'r1', name: 'Read', args: { path: 'src/a.ts' } },
            { tool_call_id: 'r1', output: 'const a = 1;', is_error: false },
          ),
        );
        return group[DOM_ELEMENT]();
      },
    },
    {
      name: 'AgentGroupComponent',
      create: (screen: TuiDomScreen) => {
        const group = new AgentGroupComponent(screen);
        const call = new ToolCallComponent(
          { id: 'ag1', name: 'Agent', args: { description: 'scan repo' } },
          undefined,
          screen,
        );
        group.attach('ag1', call);
        return group[DOM_ELEMENT]();
      },
    },
    {
      name: 'TranscriptView content box',
      create: (screen: TuiDomScreen) => {
        const container = new TranscriptContainer(2, 2, screen);
        container.addChild(new UserMessageComponent('Hello transcript'));
        const view = new TranscriptView(container);
        const scroller = view.children[1] as unknown as {
          readonly children: readonly [{ [DOM_ELEMENT](): Element }];
        };
        return scroller.children[0][DOM_ELEMENT]();
      },
    },
    {
      name: 'BackgroundAgentStatusComponent',
      create: () =>
        new BackgroundAgentStatusComponent({
          agentId: 'bg-1',
          phase: 'completed',
          headline: 'Background research finished',
          detail: '12s',
        })[DOM_ELEMENT](),
    },
    {
      name: 'CardHeader',
      create: () => {
        const header = new CardHeader();
        header.setParts({
          marker: { text: '● ' },
          title: [{ text: 'Read src/index.ts' }],
          tail: { text: ' (12 lines)' },
        });
        return header;
      },
    },
    {
      name: 'CardBranchRow',
      create: () => {
        const row = new CardBranchRow(3);
        row.setBranch('└ ');
        row.setContent([{ text: '1 match' }]);
        return row;
      },
    },
    {
      name: 'CronMessageComponent',
      create: () =>
        new CronMessageComponent('Check CI status', {
          jobId: 'cron-1',
          cron: '*/5 * * * *',
        })[DOM_ELEMENT](),
    },
    {
      name: 'GoalMarkerComponent',
      create: () =>
        new GoalMarkerComponent('Goal updated', 'Added acceptance test', 'primary')[DOM_ELEMENT](),
    },
    {
      name: 'InvocationMessageComponent',
      create: () =>
        new InvocationMessageComponent('Skill ', 'write-tui', '--strict')[DOM_ELEMENT](),
    },
    {
      name: 'ShellExecutionComponent',
      create: () =>
        new ShellExecutionComponent({
          command: 'pnpm test',
          showCommand: true,
          result: {
            tool_call_id: 'sh-1',
            output: Array.from({ length: 12 }, (_, idx) => `line ${String(idx)}`).join('\n'),
            is_error: false,
          },
        })[DOM_ELEMENT](),
    },
    {
      name: 'SwarmModeMarkerComponent',
      create: () => new SwarmModeMarkerComponent('active')[DOM_ELEMENT](),
    },
  ])(
    '$name leaves no timers, intervals, rAFs, or document/root listeners across two mount/unmount cycles',
    async ({ create }) => {
      await expectCleanComponentLifecycle(create);
    },
  );

  it('sets scrollbarGutter stable and keeps transcript content width constant across overflow', async () => {
    const vt = new VirtualTerminal(80, 12);
    const screen = new TuiDomScreen(vt);
    screen.document.theme = documentTheme(currentTheme.palette);
    const container = new TranscriptContainer(2, 2, screen);
    const view = new TranscriptView(container);
    container.addChild(new UserMessageComponent('Check stable scrollbar gutter'));
    screen.setLayoutRoot(view);
    screen.start();
    screen.renderNow();
    await vt.flush();

    try {
      const scroller = screen.document.scrollingElement;
      expect(scroller).toBeInstanceOf(ScrollView);
      expect(scroller?.style.scrollbarGutter).toBe('stable');
      const initialWidth = container[DOM_ELEMENT]().getBoundingClientRect().width;
      expect(initialWidth).toBeGreaterThan(0);

      for (let index = 0; index < 24; index += 1) {
        container.addChild(new UserMessageComponent(`Overflow line ${String(index)}`));
      }
      screen.renderNow();
      await vt.flush();

      expect(scroller!.scrollHeight).toBeGreaterThan(scroller!.clientHeight);
      expect(container[DOM_ELEMENT]().getBoundingClientRect().width).toBe(initialWidth);
    } finally {
      screen.stop();
    }
  });

  it('flushes throttled ToolCallGroupComponent snapshot updates upon reattachment', async () => {
    vi.useFakeTimers();
    const vt = new VirtualTerminal(80, 12);
    const screen = new TuiDomScreen(vt);
    screen.document.theme = documentTheme(currentTheme.palette);

    try {
      const tool = new ToolCallComponent(
        { id: 'tc-read-1', name: 'Read', args: { path: '/work/old.ts' } },
        undefined,
        screen,
        '/work',
      );
      const group = new ReadGroupComponent(screen);
      group.setExpanded(true);
      group.attach('tc-read-1', tool);
      const el = group[DOM_ELEMENT]();

      screen.document.root.append(el);
      screen.renderNow();
      expect(renderElementToAnsiLines(el, 80).join('\n')).toContain('old.ts');

      tool.updateToolCall({ id: 'tc-read-1', name: 'Read', args: { path: '/work/updated.ts' } });
      expect(renderElementToAnsiLines(el, 80).join('\n')).toContain('old.ts');

      el.remove();
      vi.advanceTimersByTime(500);

      screen.document.root.append(el);
      screen.renderNow();
      expect(renderElementToAnsiLines(el, 80).join('\n')).toContain('updated.ts');
      expect(group.render(80).join('\n')).toContain('updated.ts');
    } finally {
      vi.useRealTimers();
      screen.stop();
    }
  });
});
