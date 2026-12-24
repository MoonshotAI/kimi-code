import { stripTerminalSequences, TuiDomScreen, type Component } from '@moonshot-ai/pi-tui';
import {
  AnsiComponentElement,
  DOM_ELEMENT,
  renderElementToAnsiLines,
  TextBlock,
  type DomComponent,
  type Element,
} from '@moonshot-ai/pi-tui/dom';
import { describe, expect, it, vi } from 'vitest';

import {
  playScenario,
  SCENARIOS,
  WIDTHS,
  type Scenario,
  type Screen,
} from './screen-diff/scenarios';

vi.mock('#/utils/clipboard/clipboard-text', () => ({
  copyTextToClipboard: vi.fn(async () => 'native'),
}));
vi.mock('#/utils/open-url', () => ({ openUrl: vi.fn() }));

const SCENARIO_TIMEOUT_MS = 60_000;

const ANSI_LEAVES_LEFT_TO_MIGRATE: Readonly<Record<string, readonly string[]>> = {
  startup: ['StickyUserMessageComponent'],
  'input latency': ['StickyUserMessageComponent'],
  'welcome and banner': ['BannerComponent', 'StickyUserMessageComponent', 'WelcomeComponent'],
  conversation: ['MermaidBlock', 'StickyUserMessageComponent', 'anonymous in MermaidBlock'],
  'thinking ungrouped': ['StickyUserMessageComponent', 'anonymous in ThinkingComponent'],
  'mermaid next to prose': [
    'MermaidBlock',
    'Spacer',
    'StickyUserMessageComponent',
    'anonymous in MermaidBlock',
  ],
  'tools compact': ['PlanBoxComponent', 'StickyUserMessageComponent'],
  'tools balanced': ['PlanBoxComponent', 'StickyUserMessageComponent'],
  'tools detailed': ['PlanBoxComponent', 'StickyUserMessageComponent'],
  'tools ungrouped': ['PlanBoxComponent', 'StickyUserMessageComponent'],
  'step summary': ['StepSummaryComponent', 'StickyUserMessageComponent'],
  notices: [
    'CompactionComponent',
    'NoticeMessageComponent',
    'SkillActivationComponent',
    'StatusMessageComponent',
    'StickyUserMessageComponent',
  ],
  activity: [
    'BackgroundAgentStatusComponent',
    'CronMessageComponent',
    'PluginCommandComponent',
    'StickyUserMessageComponent',
  ],
  swarm: ['AgentSwarmProgressComponent', 'StickyUserMessageComponent', 'SwarmModeMarkerComponent'],
  goal: [
    'GoalCompletionMessageComponent',
    'GoalMarkerComponent',
    'GoalSetMessageComponent',
    'GoalStatusMessageComponent',
    'StickyUserMessageComponent',
    'UpcomingGoalAddedMessageComponent',
  ],
  commands: [
    'DeviceCodeBoxComponent',
    'ReplayTurnBoundaryComponent',
    'Spacer',
    'StickyUserMessageComponent',
    'UsagePanelComponent',
    'WorktreeProgressComponent',
  ],
  'shell command': ['StickyUserMessageComponent'],
  'long history': ['StickyUserMessageComponent'],
  'message jumps': ['StickyUserMessageComponent'],
};

function documentRoot(screen: Screen): Element {
  expect(screen.state.ui).toBeInstanceOf(TuiDomScreen);
  return (screen.state.ui as TuiDomScreen).document.root;
}

function descendants(element: Element): Element[] {
  return [element, ...element.children.flatMap(descendants)];
}

function transcriptView(screen: Screen): Element {
  const view = descendants(documentRoot(screen)).find(
    (element) => (element as { component?: unknown }).component === screen.state.transcriptView,
  );
  if (view === undefined) throw new Error('the transcript view is not in the element tree');
  return view;
}

function ownerRoots(screen: Screen, leaves: readonly AnsiComponentElement[]): Map<Element, string> {
  const owners = new Map<Element, string>();
  const seen = new Set<Component>();
  const visit = (component: Component): void => {
    if (seen.has(component)) return;
    seen.add(component);
    if (DOM_ELEMENT in component)
      owners.set((component as DomComponent)[DOM_ELEMENT](), component.constructor.name);
    for (const child of (component as { children?: readonly Component[] }).children ?? [])
      visit(child);
  };
  visit(screen.state.transcriptContainer);
  for (const leaf of leaves) visit(leaf.component);
  return owners;
}

function leafName(leaf: AnsiComponentElement, owners: ReadonlyMap<Element, string>): string {
  const { name } = leaf.component.constructor;
  if (name !== '' && name !== 'Object') return name;
  for (let element = leaf.parent; element !== null; element = element.parent) {
    const owner = owners.get(element);
    if (owner !== undefined) return `anonymous in ${owner}`;
  }
  return 'anonymous';
}

function transcriptLeaves(screen: Screen): string[] {
  const leaves = descendants(transcriptView(screen)).filter(
    (element) => element instanceof AnsiComponentElement,
  );
  const owners = ownerRoots(screen, leaves);
  return leaves.map((leaf) => leafName(leaf, owners));
}

function leafText(leaf: AnsiComponentElement): string[] {
  const [box] = leaf.getClientRects();
  if (box === undefined || box.height === 0) return [];
  const lines = renderElementToAnsiLines(leaf, box.width);
  if (lines.length === 0) {
    throw new Error(
      `${leaf.component.constructor.name} takes ${box.height} rows but renders no lines to read`,
    );
  }
  return lines.map(stripTerminalSequences);
}

function treeText(screen: Screen): string {
  return descendants(documentRoot(screen))
    .flatMap((element) => {
      if (element instanceof TextBlock) return [element.textContent];
      if (element instanceof AnsiComponentElement) return leafText(element);
      return [];
    })
    .join('\n');
}

function scenario(name: string): Scenario {
  const found = SCENARIOS.find((item) => item.name === name);
  if (found === undefined) throw new Error(`no scenario named ${name}`);
  return found;
}

describe('ANSI leaves in the TuiDomScreen transcript view', () => {
  it('lists only scenarios that exist', () => {
    expect(
      Object.keys(ANSI_LEAVES_LEFT_TO_MIGRATE).filter(
        (name) => !SCENARIOS.some((item) => item.name === name),
      ),
    ).toEqual([]);
  });

  it.each(SCENARIOS.map((item) => [item.name, item] as const))(
    '%s shows only the leaves left to migrate',
    async (_name, item) => {
      const shown = new Set<string>();
      for (const columns of WIDTHS) {
        await playScenario(item, {
          host: 'dom',
          columns,
          onCheckpoint: (_label, screen) => {
            for (const leaf of transcriptLeaves(screen)) shown.add(leaf);
          },
        });
      }
      const allowed = ANSI_LEAVES_LEFT_TO_MIGRATE[item.name] ?? [];
      expect({
        notAllowed: [...shown].filter((leaf) => !allowed.includes(leaf)).toSorted(),
        noLongerShown: allowed.filter((leaf) => !shown.has(leaf)),
      }).toEqual({ notAllowed: [], noLongerShown: [] });
    },
    SCENARIO_TIMEOUT_MS,
  );
});

type Seen = Record<string, { onScreen: boolean; inTree: boolean }>;

async function whereShown(name: string, checkpoint: string, texts: readonly string[]): Promise<Seen | undefined> {
  let seen: Seen | undefined;
  await playScenario(scenario(name), {
    host: 'dom',
    columns: 80,
    onCheckpoint: (label, screen) => {
      if (label !== checkpoint) return;
      const rows = screen.rows();
      const tree = treeText(screen);
      seen = Object.fromEntries(
        texts.map((text) => [
          text,
          { onScreen: rows.some((row) => row.includes(text)), inTree: tree.includes(text) },
        ]),
      );
    },
  });
  return seen;
}

function drawnByTree(texts: readonly string[]): Seen {
  return Object.fromEntries(texts.map((text) => [text, { onScreen: true, inTree: true }]));
}

describe('text the TuiDomScreen host draws over the element tree', () => {
  it.each([
    [
      'the Jump to bottom indicator',
      'long history',
      'scrolled up',
      'Jump to bottom',
      ['answer 3 line 5', '❯ question number 2'],
    ],
  ])(
    'shows %s on screen but not in the element tree',
    async (_what, name, checkpoint, overlay, shownByTree) => {
      expect(await whereShown(name, checkpoint, [overlay, ...shownByTree])).toEqual({
        [overlay]: { onScreen: true, inTree: false },
        ...drawnByTree(shownByTree),
      });
    },
    SCENARIO_TIMEOUT_MS,
  );
});

describe('notices the app shows as elements on TuiDomScreen', () => {
  it.each([
    [
      'the copy toast',
      'long history',
      'selected',
      'Copied!',
      ['answer 3 line 1', '❯ question number 2'],
    ],
    ['the input latency panel', 'input latency', 'typed', 'p50', ['moonshot-v1']],
  ])(
    'shows %s on screen and in the element tree',
    async (_what, name, checkpoint, notice, shownByTree) => {
      const texts = [notice, ...shownByTree];
      expect(await whereShown(name, checkpoint, texts)).toEqual(drawnByTree(texts));
    },
    SCENARIO_TIMEOUT_MS,
  );
});
