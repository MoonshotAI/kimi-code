import { pathToFileURL } from 'node:url';

import type { GoalSnapshot } from '@moonshot-ai/kimi-code-sdk';
import {
  resetCapabilitiesCache,
  setCapabilities,
  TuiDomScreen,
  visibleWidth,
  VStack,
  type Component,
} from '@moonshot-ai/pi-tui';
import {
  AnsiComponentElement,
  Box,
  DOM_ELEMENT,
  Span,
  TextBlock,
  type DomComponent,
  type Element,
} from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BackgroundAgentStatusComponent } from '#/tui/components/messages/background-agent-status';
import { CronMessageComponent } from '#/tui/components/messages/cron-message';
import { GoalMarkerComponent } from '#/tui/components/messages/goal-markers';
import {
  GoalCompletionMessageComponent,
  GoalSetMessageComponent,
  GoalStatusMessageComponent,
  UpcomingGoalAddedMessageComponent,
} from '#/tui/components/messages/goal-panel';
import { PlanBoxComponent } from '#/tui/components/messages/plan-box';
import { PluginCommandComponent } from '#/tui/components/messages/plugin-command';
import { SkillActivationComponent } from '#/tui/components/messages/skill-activation';
import {
  NoticeMessageComponent,
  StatusMessageComponent,
} from '#/tui/components/messages/status-message';
import { StepSummaryComponent } from '#/tui/components/messages/step-summary';
import { StickyUserMessageComponent } from '#/tui/components/messages/sticky-user-message';
import { SwarmModeMarkerComponent } from '#/tui/components/messages/swarm-markers';
import { TranscriptContainer } from '#/tui/components/messages/transcript-container';
import { UsagePanelComponent } from '#/tui/components/messages/usage-panel';
import {
  ReplayTurnBoundaryComponent,
  UserMessageComponent,
} from '#/tui/components/messages/user-message';
import { WorktreeProgressComponent } from '#/tui/components/messages/worktree-progress';
import { BRAILLE_SPINNER_FRAMES, BRAILLE_SPINNER_INTERVAL_MS } from '#/tui/constant/rendering';
import { currentTheme, darkColors, lightColors } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';
import { createMarkdownTheme } from '#/tui/theme/pi-tui-theme';
import { hasLayoutWidth } from '#/tui/utils/component-capabilities';
import { setMarkdownMermaidMode } from '#/tui/utils/markdown-options';
import { openUrl } from '#/utils/open-url';

import { enableOsc22CursorCapture } from '../../../helpers/element-parity';

const clipboardCopies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    clipboardCopies.push(text);
    return 'native' as const;
  },
}));

vi.mock('#/utils/open-url', () => ({
  openUrl: vi.fn(),
}));

interface MountedHarness {
  readonly vt: VirtualTerminal;
  readonly screen: TuiDomScreen;
  readonly copied: string[];
  readonly getCursors: () => string[];
}

const activeScreens: TuiDomScreen[] = [];
let savedChalkLevel = chalk.level;

beforeEach(() => {
  savedChalkLevel = chalk.level;
  chalk.level = 3;
  setCapabilities({ images: null, trueColor: true, hyperlinks: true });
});

afterEach(() => {
  for (const screen of activeScreens.splice(0)) screen.stop();
  clipboardCopies.length = 0;
  vi.mocked(openUrl).mockClear();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  resetCapabilitiesCache();
  setMarkdownMermaidMode('final');
  chalk.level = savedChalkLevel;
  currentTheme.setPalette(darkColors);
});

function findAnsiElements(root: Element): AnsiComponentElement[] {
  const found: AnsiComponentElement[] = [];
  const visit = (node: Element): void => {
    if (node instanceof AnsiComponentElement) {
      found.push(node);
      return;
    }
    for (const child of node.children) visit(child);
  };
  visit(root);
  return found;
}

function findSpans(root: Element): Span[] {
  const found: Span[] = [];
  const visit = (node: Element): void => {
    if (node instanceof Span) {
      found.push(node);
      for (const child of node.children) visit(child);
      return;
    }
    if (node instanceof TextBlock) {
      for (const child of node.children) visit(child);
      return;
    }
    for (const child of node.children) visit(child);
  };
  visit(root);
  return found;
}

async function mountOnDom(
  components: readonly Component[],
  width = 80,
  height = 28,
  copyOnSelect = true,
): Promise<MountedHarness> {
  for (const item of components) {
    if (hasLayoutWidth(item)) item.setLayoutWidth(width);
  }
  const vt = new VirtualTerminal(width, height, { matchVisibleWidth: true });
  const getCursors = enableOsc22CursorCapture(vt);
  const copied: string[] = [];
  const screen = new TuiDomScreen(vt, {
    colorMode: 'truecolor',
    openUrl,
    copyOnSelect,
    copySelection: async (text) => {
      copied.push(text);
      clipboardCopies.push(text);
      return true;
    },
  });
  activeScreens.push(screen);
  screen.document.theme = documentTheme(currentTheme.palette);
  screen.setLayoutRoot(
    new VStack(components.map((component) => ({ component, basis: 'auto' as const }))),
  );
  screen.start();
  vt.sendInput('\u001B]11;rgb:1818/1818/1818\u0007');
  vt.sendInput('\u001B[?1;2c');
  await Promise.resolve();
  await Promise.resolve();
  screen.renderNow();
  await vt.flush();
  return { vt, screen, copied, getCursors };
}

function sgrMouse(code: number, x: number, y: number, final: 'M' | 'm' = 'M'): string {
  return `\u001B[<${String(code)};${String(x + 1)};${String(y + 1)}${final}`;
}

function locateText(vt: VirtualTerminal, needle: string): { readonly x: number; readonly y: number } {
  const rows = vt.getViewport();
  for (let y = 0; y < rows.length; y += 1) {
    const x = rows[y]!.indexOf(needle);
    if (x >= 0) return { x, y };
  }
  throw new Error(`Could not find "${needle}" in viewport:\n${rows.join('\n')}`);
}

async function dragSelectRows(
  harness: MountedHarness,
  startRow: number,
  startCol: number,
  endRow: number,
  endCol: number,
): Promise<string> {
  const before = harness.copied.length;
  harness.vt.sendInput(sgrMouse(0, startCol, startRow, 'M'));
  harness.vt.sendInput(sgrMouse(32, endCol, endRow, 'M'));
  harness.vt.sendInput(sgrMouse(0, endCol, endRow, 'm'));
  harness.screen.renderNow();
  await harness.vt.flush();
  await vi.waitFor(() => expect(harness.copied.length).toBeGreaterThan(before));
  return harness.copied.at(-1) ?? '';
}

function sampleGoal(overrides: Partial<GoalSnapshot> = {}): GoalSnapshot {
  return {
    goalId: 'g-dom',
    objective: 'Migrate every transcript component to native DOM boxes',
    completionCriterion: 'Zero AnsiComponentElement wrappers remain',
    status: 'active',
    turnsUsed: 4,
    tokensUsed: 64_000,
    wallClockMs: 125_000,
    budget: {
      turnBudget: 12,
      tokenBudget: null,
      wallClockBudgetMs: null,
    },
    ...overrides,
  } as GoalSnapshot;
}

describe('transcript message components as native DOM elements', () => {
  it('mounts all 18 message-directory components on TuiDomScreen with zero AnsiComponentElement wrappers (and allows only Markdown Mermaid inside PlanBoxComponent)', async () => {
    const stepSummary = new StepSummaryComponent();
    stepSummary.addCounts(2, 5, 1);

    const worktree = new WorktreeProgressComponent(() => {});
    worktree.update({
      phase: 'entered',
      name: 'feat-dom',
      sourceDir: '/tmp/repo',
      sourceDirty: true,
    });

    const sticky = new StickyUserMessageComponent(() => {});
    sticky.setJudgment({
      component: new UserMessageComponent('Inspect the virtual list anchor'),
      summary: 'Inspect the virtual list anchor',
      targetY: 0,
    });

    const allComponents: DomComponent[] = [
      new PlanBoxComponent('# Plan\n\n- first item\n- second item', createMarkdownTheme(), darkColors.success, '/tmp/plan.md'),
      new UsagePanelComponent(() => ['Session usage', '  kimi  input 2k  output 500'], 'primary'),
      new GoalSetMessageComponent(),
      new UpcomingGoalAddedMessageComponent(),
      new GoalCompletionMessageComponent('✓ Goal complete.\nFinished in 3 turns.'),
      new GoalStatusMessageComponent(sampleGoal()),
      new GoalMarkerComponent('Goal: retrying step', 'Rate limit encountered on upstream', 'warning'),
      new SwarmModeMarkerComponent('active'),
      new BackgroundAgentStatusComponent({
        phase: 'completed',
        headline: 'verifier agent completed in background',
        detail: 'All checks green',
      }),
      new CronMessageComponent('Check deployment health', {
        cron: '*/10 * * * *',
        jobId: 'deploy-watch',
        recurring: true,
      }),
      stepSummary,
      worktree,
      new StatusMessageComponent('Connected to workspace'),
      new NoticeMessageComponent('Plan mode: ON', 'Writing plan to /tmp/plan.md'),
      new PluginCommandComponent('git-tools', 'sync', '--rebase main'),
      new SkillActivationComponent('code-review', 'apps/kimi-code', 'user-slash'),
      sticky,
      new ReplayTurnBoundaryComponent(),
    ];

    const { screen } = await mountOnDom(allComponents, 80, 60);
    for (const component of allComponents) {
      const box = component[DOM_ELEMENT]();
      expect(box).toBeInstanceOf(Box);
      expect(box[DOM_ELEMENT as never]).toBeUndefined();
      expect(component[DOM_ELEMENT]()).toBe(box);
      expect(box.isConnected).toBe(true);
    }
    expect(findAnsiElements(screen.document.root)).toEqual([]);
    expect(new ReplayTurnBoundaryComponent()[DOM_ELEMENT]().hidden).toBe(true);
    screen.stop();

    setMarkdownMermaidMode('final');
    const mermaidPlan = new PlanBoxComponent(
      '# Diagram Plan\n\n```mermaid\nflowchart LR\n  A-->B\n```',
      createMarkdownTheme(),
      darkColors.primary,
    );
    const mermaidHarness = await mountOnDom([mermaidPlan], 80, 20);
    const planRoot = mermaidPlan[DOM_ELEMENT]();
    expect(planRoot).toBeInstanceOf(Box);
    const ansiLeaves = findAnsiElements(planRoot);
    expect(ansiLeaves.length).toBeGreaterThanOrEqual(1);
    for (const leaf of ansiLeaves) {
      expect(leaf.parent).not.toBe(planRoot);
    }
    mermaidHarness.screen.stop();
    worktree.dispose();
  });

  it('renders cleanly across widths 80, 40, 20 and extreme narrow fallbacks without horizontal overflow', async () => {
    const plan = new PlanBoxComponent(
      '# Rollout\n\nVerify narrow responsive layout behavior across viewports.',
      createMarkdownTheme(),
      darkColors.primary,
      '/tmp/rollout-plan.md',
      { status: { label: 'Approved', colorHex: darkColors.success } },
    );
    const usage = new UsagePanelComponent(
      () => [
        currentTheme.boldFg('primary', 'Session usage'),
        `  ${currentTheme.fg('textDim', 'kimi-k2')}  input 12k  output 3.4k`,
      ],
      'primary',
    );
    const goalStatus = new GoalStatusMessageComponent(sampleGoal());
    const cron = new CronMessageComponent('Run nightly verification suite and summarize failures.', {
      cron: '0 2 * * *',
      jobId: 'nightly-suite',
      missedCount: 2,
      stale: true,
    });

    for (const width of [80, 40, 20]) {
      const { vt, screen } = await mountOnDom([plan, usage, goalStatus, cron], width, 45);
      const text = vt.getViewport().join('\n');
      expect(text).toContain('Rollout');
      expect(text).toContain('Session usage');
      expect(text).toContain('Goal · active');
      expect(text).toContain('Missed scheduled');
      expect(text).toContain('reminders');
      for (const row of vt.getViewport()) {
        expect(visibleWidth(row.trimEnd())).toBeLessThanOrEqual(width);
      }
      screen.stop();
    }

    const narrowPlan = await mountOnDom([plan], 5, 12);
    const narrowPlanView = narrowPlan.vt.getViewport().join('\n');
    expect(narrowPlanView).not.toContain('┌');
    expect(narrowPlanView).not.toContain('│');
    narrowPlan.screen.stop();

    const narrowUsage = await mountOnDom([usage], 6, 12);
    const narrowUsageView = narrowUsage.vt.getViewport().join('\n');
    expect(narrowUsageView).not.toContain('╭');
    expect(narrowUsageView).toContain('Usage');
    narrowUsage.screen.stop();
  });

  it('copies clean text without bullets, box borders, blockquote bars, or leading indentation spaces', async () => {
    const cases: {
      readonly name: string;
      readonly component: Component;
      readonly mustContain: readonly string[];
      readonly mustExclude: readonly string[];
    }[] = [
      {
        name: 'PlanBoxComponent',
        component: new PlanBoxComponent(
          'First plan step\n\nSecond plan step',
          createMarkdownTheme(),
          darkColors.success,
          '/tmp/my-plan.md',
        ),
        mustContain: ['First plan step', 'Second plan step'],
        mustExclude: ['┌', '─', '┐', '│', '└', '┘', 'my-plan.md'],
      },
      {
        name: 'UsagePanelComponent',
        component: new UsagePanelComponent(
          () => ['Session usage', '  kimi  input 2k  output 250'],
          'primary',
        ),
        mustContain: ['Session usage', 'kimi  input 2k  output 250'],
        mustExclude: ['╭', '╮', '╰', '╯', '│', 'Usage\n'],
      },
      {
        name: 'GoalSetMessageComponent',
        component: new GoalSetMessageComponent(),
        mustContain: ['Goal set'],
        mustExclude: ['●'],
      },
      {
        name: 'UpcomingGoalAddedMessageComponent',
        component: new UpcomingGoalAddedMessageComponent(),
        mustContain: ['Upcoming goal added.'],
        mustExclude: ['●'],
      },
      {
        name: 'GoalCompletionMessageComponent',
        component: new GoalCompletionMessageComponent('Goal complete.\nWorked 2 turns.'),
        mustContain: ['Goal complete.', 'Worked 2 turns.'],
        mustExclude: ['●'],
      },
      {
        name: 'GoalStatusMessageComponent',
        component: new GoalStatusMessageComponent(sampleGoal()),
        mustContain: [
          'Migrate every transcript component to native DOM boxes',
          '✓ Zero AnsiComponentElement wrappers remain',
          'Turns',
        ],
        mustExclude: ['╭', '╮', '╰', '╯', '│', '▌'],
      },
      {
        name: 'GoalMarkerComponent',
        component: (() => {
          const marker = new GoalMarkerComponent('Goal: blocked on CI', 'Pipeline timed out twice', 'warning');
          marker.setExpanded(true);
          return marker;
        })(),
        mustContain: ['Goal: blocked on CI', 'Pipeline timed out twice'],
        mustExclude: ['◦', '(ctrl+o)'],
      },
      {
        name: 'SwarmModeMarkerComponent',
        component: new SwarmModeMarkerComponent('ended'),
        mustContain: ['Swarm ended'],
        mustExclude: ['●'],
      },
      {
        name: 'BackgroundAgentStatusComponent',
        component: new BackgroundAgentStatusComponent({
          phase: 'failed',
          headline: 'research agent failed in background',
          detail: 'network error',
        }),
        mustContain: ['research agent failed in background (network error)'],
        mustExclude: ['✗', '●'],
      },
      {
        name: 'CronMessageComponent',
        component: new CronMessageComponent('Verify backup integrity', {
          cron: '0 * * * *',
          jobId: 'backup-1',
        }),
        mustContain: ['Scheduled reminder fired', '0 * * * * | job backup-1', 'Verify backup integrity'],
        mustExclude: ['●'],
      },
      {
        name: 'StatusMessageComponent',
        component: (() => {
          const status = new StatusMessageComponent('initial');
          status.updateContent('Updated line one\r\nUpdated line two\r');
          return status;
        })(),
        mustContain: ['Updated line one', 'Updated line two'],
        mustExclude: ['\r', 'initial'],
      },
      {
        name: 'NoticeMessageComponent',
        component: new NoticeMessageComponent('Sandbox active', 'First detail line\nSecond detail line'),
        mustContain: ['Sandbox active', 'First detail line', 'Second detail line'],
        mustExclude: [],
      },
      {
        name: 'PluginCommandComponent',
        component: new PluginCommandComponent('deploy', 'ship', '--env staging'),
        mustContain: ['Invoked command: /deploy:ship', '--env staging'],
        mustExclude: ['▶'],
      },
      {
        name: 'SkillActivationComponent',
        component: new SkillActivationComponent('architect', 'design virtual list', 'model-tool'),
        mustContain: ['Activated skill: architect', 'design virtual list'],
        mustExclude: ['▶'],
      },
    ];

    const skill = cases.find((entry) => entry.name === 'SkillActivationComponent')!
      .component as SkillActivationComponent;
    expect(skill.loadedByModel).toBe(true);
    expect(new SkillActivationComponent('architect', undefined, 'user-slash').loadedByModel).toBe(false);

    for (const testCase of cases) {
      const harness = await mountOnDom([testCase.component], 80, 18);
      const copied = await dragSelectRows(harness, 0, 0, 15, 79);
      for (const expected of testCase.mustContain) {
        expect(copied, `${testCase.name} should copy "${expected}"`).toContain(expected);
      }
      for (const forbidden of testCase.mustExclude) {
        expect(copied, `${testCase.name} must not copy "${forbidden}"`).not.toContain(forbidden);
      }
      const nonEmptyLines = copied.split('\n').filter((line) => line.length > 0);
      expect(
        nonEmptyLines.some((line) => line.startsWith(' ')),
        `${testCase.name} copied lines have leading spaces:\n${copied}`,
      ).toBe(false);
      harness.screen.stop();
    }
  });

  it('updates StepSummaryComponent and CronMessageComponent theme colors in-place', async () => {
    const step = new StepSummaryComponent();
    const cron = new CronMessageComponent('Ping healthcheck', { cron: '*/5 * * * *' });
    const harness = await mountOnDom([step, cron], 80, 12);

    expect(step[DOM_ELEMENT]().hidden).toBe(true);
    expect(harness.vt.getViewport().join('\n')).not.toContain('thinking');

    step.addCounts(3, 7);
    harness.screen.renderNow();
    await harness.vt.flush();
    expect(step[DOM_ELEMENT]().hidden).toBe(false);
    expect(harness.vt.getViewport().join('\n')).toContain('… thinking 3 times, call 7 tools');

    const promptPos = locateText(harness.vt, 'Ping healthcheck');
    const darkFg = harness.vt.getCell(promptPos.x, promptPos.y).fg;
    currentTheme.setPalette(lightColors);
    harness.screen.document.theme = documentTheme(currentTheme.palette);
    harness.screen.renderNow();
    await harness.vt.flush();
    expect(harness.vt.getCell(promptPos.x, promptPos.y).fg).not.toBe(darkFg);
  });

  it('supports pointer cursor, hover/press look, click jump, userSelect contain, and steer dimming on StickyUserMessageComponent', async () => {
    const jumps: number[] = [];
    const sticky = new StickyUserMessageComponent((targetY) => jumps.push(targetY));
    const below = new UserMessageComponent('Body transcript line below sticky header');
    const harness = await mountOnDom([sticky, below], 80, 10);

    const rootBox = sticky[DOM_ELEMENT]();
    expect(rootBox.hidden).toBe(true);
    expect(rootBox.style.userSelect).toBe('contain');

    const steerUser = new UserMessageComponent('Steer prompt summary', undefined, undefined, undefined, true);
    sticky.setJudgment({ component: steerUser, summary: 'Steer prompt summary', targetY: 14 });
    harness.screen.renderNow();
    await harness.vt.flush();

    expect(rootBox.hidden).toBe(false);
    expect(sticky[DOM_ELEMENT]()).toBe(rootBox);
    const pos = locateText(harness.vt, 'Steer prompt summary');
    expect(harness.vt.getCell(pos.x, pos.y).dim).toBe(true);

    steerUser.setSteerPending(false);
    sticky.setJudgment({ component: steerUser, summary: 'Steer prompt summary', targetY: 22 });
    harness.screen.renderNow();
    await harness.vt.flush();
    expect(harness.vt.getCell(pos.x, pos.y).dim).toBe(false);

    const restBg = harness.vt.getCell(pos.x, pos.y).bg;
    harness.vt.sendInput(sgrMouse(35, pos.x, pos.y, 'M'));
    harness.screen.renderNow();
    await harness.vt.flush();
    const hoverBg = harness.vt.getCell(pos.x, pos.y).bg;
    expect(hoverBg).not.toBe(restBg);
    expect(harness.getCursors().at(-1)).toBe('pointer');

    harness.vt.sendInput(sgrMouse(0, pos.x, pos.y, 'M'));
    harness.screen.renderNow();
    await harness.vt.flush();
    const pressedBg = harness.vt.getCell(pos.x, pos.y).bg;
    expect(pressedBg).not.toBe(restBg);
    expect(pressedBg).not.toBe(hoverBg);

    harness.vt.sendInput(sgrMouse(0, pos.x, pos.y, 'm'));
    harness.screen.renderNow();
    await harness.vt.flush();
    expect(jumps).toEqual([22]);

    const bodyPos = locateText(harness.vt, 'Body transcript line');
    const containedCopy = await dragSelectRows(harness, pos.y, 0, bodyPos.y, 30);
    expect(containedCopy).toBe('Steer prompt summary');
    expect(containedCopy).not.toContain('❯');
    expect(containedCopy).not.toContain('Body transcript line');
  });

  it('toggles GoalMarkerComponent directly via DOM click without GutterContainer, shows pointer hover look, and ignores drag-select', async () => {
    const toggled: boolean[] = [];
    const expandable = new GoalMarkerComponent(
      'Goal: provider backoff',
      'Retrying after upstream 503 response',
      'warning',
      { onToggle: (next) => toggled.push(next) },
    );
    const nonExpandable = new GoalMarkerComponent('Goal paused', undefined, 'warning', {
      expandable: false,
    });
    const harness = await mountOnDom([expandable, nonExpandable], 80, 12);

    const staticPos = locateText(harness.vt, 'Goal paused');
    const staticRestBg = harness.vt.getCell(staticPos.x, staticPos.y).bg;
    harness.vt.sendInput(sgrMouse(35, staticPos.x, staticPos.y, 'M'));
    harness.screen.renderNow();
    await harness.vt.flush();
    expect(harness.vt.getCell(staticPos.x, staticPos.y).bg).toBe(staticRestBg);

    const headPos = locateText(harness.vt, 'Goal: provider backoff');
    const restBg = harness.vt.getCell(headPos.x, headPos.y).bg;
    harness.vt.sendInput(sgrMouse(35, headPos.x, headPos.y, 'M'));
    harness.screen.renderNow();
    await harness.vt.flush();
    expect(harness.vt.getCell(headPos.x, headPos.y).bg).not.toBe(restBg);
    expect(harness.getCursors().at(-1)).toBe('pointer');

    const dragged = await dragSelectRows(harness, headPos.y, headPos.x, headPos.y, headPos.x + 12);
    expect(dragged).toBe('Goal: provide');
    expect(expandable.isExpanded()).toBe(false);

    harness.vt.sendInput(sgrMouse(0, headPos.x, headPos.y, 'M'));
    harness.vt.sendInput(sgrMouse(0, headPos.x, headPos.y, 'm'));
    harness.screen.renderNow();
    await harness.vt.flush();
    expect(expandable.isExpanded()).toBe(true);
    expect(toggled).toEqual([true]);
    expect(harness.vt.getViewport().join('\n')).toContain('Retrying after upstream 503 response');
    expect(harness.vt.getViewport().join('\n')).not.toContain('(ctrl+o)');

    harness.vt.sendInput(sgrMouse(0, headPos.x, headPos.y, 'M'));
    harness.vt.sendInput(sgrMouse(0, headPos.x, headPos.y, 'm'));
    harness.screen.renderNow();
    await harness.vt.flush();
    expect(expandable.isExpanded()).toBe(false);
    expect(toggled).toEqual([true, false]);
    expect(harness.vt.getViewport().join('\n')).not.toContain('Retrying after upstream 503 response');
  });

  it('does not double-toggle GoalMarkerComponent when clicked inside TranscriptContainer', async () => {
    const marker = new GoalMarkerComponent('Goal: check container click', 'Detailed explanation', 'warning');
    const vt = new VirtualTerminal(80, 12, { matchVisibleWidth: true });
    const screen = new TuiDomScreen(vt, { colorMode: 'truecolor' });
    activeScreens.push(screen);
    screen.document.theme = documentTheme(currentTheme.palette);
    const container = new TranscriptContainer(2, 2, screen);
    container.addChild(marker);
    screen.setLayoutRoot(new VStack([{ component: container, basis: 'auto' }]));
    screen.start();
    screen.renderNow();
    await vt.flush();

    const pos = locateText(vt, 'Goal: check container click');
    vt.sendInput(sgrMouse(0, pos.x, pos.y, 'M'));
    vt.sendInput(sgrMouse(0, pos.x, pos.y, 'm'));
    screen.renderNow();
    await vt.flush();

    expect(marker.isExpanded()).toBe(true);
    expect(vt.getViewport().join('\n')).toContain('Detailed explanation');
  });

  it('exposes OSC 8 file:// Span.href, pointer cursor, hover highlight, and click openUrl on PlanBoxComponent basename', async () => {
    const planPath = '/tmp/plans/architecture-spec.md';
    const expectedHref = pathToFileURL(planPath).href;
    const plan = new PlanBoxComponent('# Architecture\n\nShip VirtualList', createMarkdownTheme(), darkColors.success, planPath);
    const relativePlan = new PlanBoxComponent('# Relative', createMarkdownTheme(), darkColors.success, 'plans/local.md');
    const harness = await mountOnDom([plan, relativePlan], 80, 16);

    const linkSpan = findSpans(plan[DOM_ELEMENT]()).find((span) => span.textContent === 'architecture-spec.md');
    expect(linkSpan?.href).toBe(expectedHref);
    const relativeSpan = findSpans(relativePlan[DOM_ELEMENT]()).find((span) => span.textContent === 'local.md');
    expect(relativeSpan?.href).toBeUndefined();

    const pos = locateText(harness.vt, 'architecture-spec.md');
    const restCell = harness.vt.getCell(pos.x + 2, pos.y);
    expect(linkSpan?.style.underline).toBeUndefined();

    harness.vt.sendInput(sgrMouse(35, pos.x + 2, pos.y, 'M'));
    harness.screen.renderNow();
    await harness.vt.flush();
    const hoverCell = harness.vt.getCell(pos.x + 2, pos.y);
    expect(linkSpan?.style.underline).toBe(true);
    expect(hoverCell.bg).not.toBe(restCell.bg);
    expect(harness.getCursors().at(-1)).toBe('pointer');

    harness.vt.sendInput(sgrMouse(0, pos.x + 2, pos.y, 'M'));
    harness.vt.sendInput(sgrMouse(0, pos.x + 2, pos.y, 'm'));
    harness.screen.renderNow();
    await harness.vt.flush();
    expect(vi.mocked(openUrl)).toHaveBeenCalledWith(expectedHref);
  });

  it('updates WorktreeProgressComponent spinner in-place without clobbering active selection and clears timers on dispose', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    vi.stubEnv('HOME', '/home/me');
    vi.stubEnv('USERPROFILE', '/home/me');

    const holder: { screen?: TuiDomScreen } = {};
    const worktree = new WorktreeProgressComponent(() => {
      holder.screen?.requestRender();
    });
    worktree.update({
      phase: 'creating',
      name: 'dom-branch',
      rows: [
        { step: 'check', status: 'done', sourceDir: '/home/me/repo' },
        { step: 'add', status: 'running', path: '/home/me/.kimi-code/wt/dom-branch', head: '1234567890abcdef' },
      ],
    });
    expect(vi.getTimerCount()).toBe(1);

    const harness = await mountOnDom([worktree], 80, 14, false);
    holder.screen = harness.screen;
    const rootBefore = worktree[DOM_ELEMENT]();

    expect(harness.vt.getViewport().join('\n')).toContain(`${BRAILLE_SPINNER_FRAMES[0]} Creating ~/.kimi-code/wt/dom-branch`);

    const targetPos = locateText(harness.vt, 'Creating ~/.kimi-code/wt/dom-branch');
    harness.vt.sendInput(sgrMouse(0, targetPos.x, targetPos.y, 'M'));
    harness.vt.sendInput(sgrMouse(32, targetPos.x + 35, targetPos.y, 'M'));
    harness.vt.sendInput(sgrMouse(0, targetPos.x + 35, targetPos.y, 'm'));
    harness.screen.renderNow();
    await harness.vt.flush();
    expect(harness.screen.hasActiveSelection()).toBe(true);

    await vi.advanceTimersByTimeAsync(BRAILLE_SPINNER_INTERVAL_MS * 2 + 10);
    harness.screen.renderNow();
    await harness.vt.flush();

    expect(worktree[DOM_ELEMENT]()).toBe(rootBefore);
    expect(harness.vt.getViewport().join('\n')).toContain(`${BRAILLE_SPINNER_FRAMES[2]} Creating ~/.kimi-code/wt/dom-branch`);
    expect(harness.screen.hasActiveSelection()).toBe(true);
    await expect(harness.screen.copyActiveSelectionToClipboard()).resolves.toBe(true);
    expect(harness.copied.at(-1)).toBe('Creating ~/.kimi-code/wt/dom-branch');

    worktree.update({
      phase: 'stopped',
      name: 'dom-branch',
      rows: [
        {
          step: 'add',
          status: 'failed',
          path: '/home/me/.kimi-code/wt/dom-branch',
          head: '1234567890abcdef',
          output: ['fatal: branch already checked out', 'hint: choose another worktree path'],
        },
      ],
    });
    harness.screen.renderNow();
    await harness.vt.flush();

    const failPos = locateText(harness.vt, 'fatal: branch already checked out');
    harness.vt.sendInput(sgrMouse(0, 0, failPos.y, 'M'));
    harness.vt.sendInput(sgrMouse(32, 79, failPos.y + 1, 'M'));
    harness.vt.sendInput(sgrMouse(0, 79, failPos.y + 1, 'm'));
    harness.screen.renderNow();
    await harness.vt.flush();
    await expect(harness.screen.copyActiveSelectionToClipboard()).resolves.toBe(true);
    expect(harness.copied.at(-1)).toBe(
      'fatal: branch already checked out\nhint: choose another worktree path',
    );

    harness.screen.stop();
    activeScreens.length = 0;
    worktree.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
