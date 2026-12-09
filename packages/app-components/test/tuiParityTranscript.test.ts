import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

interface Evidence {
  readonly file: string;
  readonly testName: string;
}

interface Disposition {
  readonly prefix?: string;
  readonly ids?: readonly string[];
  readonly evidence: Evidence;
}

const REPO_ROOT = resolve(process.cwd(), '../..');
const TUI_COMPONENTS = resolve(REPO_ROOT, 'apps/kimi-code/src/tui/components');

const GROUPS: readonly Disposition[] = [
  {
    ids: ['components/messages/thinking.ts'],
    evidence: {
      file: 'packages/app-components/test/thinkingBlock.test.ts',
      testName: 'shows no 30s jump on the first frame and counts up from 1s when the daemon clock is 30s behind',
    },
  },
  {
    prefix: 'components/messages/shell-',
    evidence: {
      file: 'packages/app-components/test/bashToolCommand.test.ts',
      testName: 'shows the whole command in the expanded panel',
    },
  },
  {
    prefix: 'components/messages/goal-',
    evidence: {
      file: 'apps/desktop/tests/renderer/chat-dock-goal.test.ts',
      testName: 'resumes a paused goal when UpdateGoal is available and keeps Pause enabled for an active goal when disabled',
    },
  },
  {
    prefix: 'components/messages/hello-world-',
    evidence: {
      file: 'packages/app-components/test/tuiParityDialogs.test.ts',
      testName: 'renders the run stage, checklist evidence, and waivers',
    },
  },
  {
    ids: ['components/messages/usage-panel.ts'],
    evidence: {
      file: 'packages/app-components/test/tuiParityDialogs.test.ts',
      testName: 'renders session context metrics and managed account quota',
    },
  },
  {
    ids: ['components/messages/cron-message.ts'],
    evidence: {
      file: 'packages/app-components/test/tuiParityDialogs.test.ts',
      testName: 'lists cron tasks, creates a task, and deletes a task',
    },
  },
  {
    ids: ['components/messages/mcp-status-panel.ts'],
    evidence: {
      file: 'packages/app-components/test/tuiParityPanels.test.ts',
      testName: 'lists servers, tests a server, creates a stdio server, and deletes a server',
    },
  },
  {
    ids: ['components/messages/plugins-status-panel.ts'],
    evidence: {
      file: 'packages/app-components/test/pluginsPanel.test.ts',
      testName: 'renders managed plugins as read-only in the installed list and details',
    },
  },
  {
    ids: [
      'components/messages/plan-box.ts',
      'components/messages/swarm-markers.ts',
      'components/messages/agent-swarm-progress.ts',
      'components/messages/agent-swarm-progress-estimator.ts',
    ],
    evidence: {
      file: 'packages/app-components/test/tuiParityPanels.test.ts',
      testName: 'shows plan and swarm modes in the status panel',
    },
  },
  {
    ids: ['components/messages/read-group.ts'],
    evidence: {
      file: 'packages/app-components/test/chatPaneTranscriptList.test.ts',
      testName: 'renders one virtual list with static block lists and row and block keys',
    },
  },
  {
    prefix: 'components/messages/tool-renderers/',
    evidence: {
      file: 'packages/app-components/test/genericTool.test.ts',
      testName: 'renders other MCP tools with the raw name and args',
    },
  },
  {
    prefix: 'components/markdown/',
    evidence: {
      file: 'packages/app-markdown/src/MarkdownCodeWrap.test.ts',
      testName: 'overrides markstream unsafeCSS white-space/overflow-wrap on highlighted blocks and restores scroll mode on unwrap',
    },
  },
  {
    ids: ['components/media/code-highlight.ts'],
    evidence: {
      file: 'packages/app-markdown/src/MarkdownCodeWrap.test.ts',
      testName: 'overrides markstream unsafeCSS white-space/overflow-wrap on highlighted blocks and restores scroll mode on unwrap',
    },
  },
  {
    ids: ['components/media/diff-preview.ts'],
    evidence: {
      file: 'packages/app-components/test/turnDiffPanel.test.ts',
      testName: 'renders additions from fetched snapshots across a 2830-line file',
    },
  },
  {
    ids: ['components/media/image-thumbnail.ts', 'components/media/inline-image.ts'],
    evidence: {
      file: 'packages/app-components/test/mediaLightbox.test.ts',
      testName: 'shows a picture that is not in the gallery on its own instead of the first gallery image',
    },
  },
  {
    prefix: 'components/media/',
    evidence: {
      file: 'packages/app-components/test/mediaLightbox.test.ts',
      testName: 'shows a picture that is not in the gallery on its own instead of the first gallery image',
    },
  },
  {
    prefix: 'components/messages/',
    evidence: {
      file: 'packages/app-components/test/chatPaneTranscriptList.test.ts',
      testName: 'renders one virtual list with static block lists and row and block keys',
    },
  },
];

function listFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listFiles(path);
    if (!entry.name.endsWith('.ts') || entry.name.endsWith('.test.ts')) return [];
    return [`components/${relative(TUI_COMPONENTS, path).replaceAll('\\', '/')}`];
  });
}

function transcriptFiles(): string[] {
  return ['messages', 'markdown', 'media'].flatMap((root) => listFiles(join(TUI_COMPONENTS, root))).toSorted();
}

function evidenceFor(id: string): Evidence | undefined {
  for (const group of GROUPS) {
    if (group.ids?.includes(id) === true) return group.evidence;
    if (group.prefix !== undefined && id.startsWith(group.prefix)) return group.evidence;
  }
  return undefined;
}

function evidenceViolations(): string[] {
  const violations: string[] = [];
  for (const file of transcriptFiles()) {
    const evidence = evidenceFor(file);
    if (evidence === undefined) {
      violations.push(`${file}: missing disposition`);
      continue;
    }
    const testPath = resolve(REPO_ROOT, evidence.file);
    if (!existsSync(testPath)) {
      violations.push(`${file}: missing ${evidence.file}`);
      continue;
    }
    if (!readFileSync(testPath, 'utf8').includes(evidence.testName)) {
      violations.push(`${file}: test name missing from ${evidence.file}`);
    }
  }
  return violations;
}

describe('TUI transcript dispositions', () => {
  it('maps every transcript component to a desktop behavior test', () => {
    const files = transcriptFiles();
    expect(files).toHaveLength(53);
    expect(files.filter((file) => evidenceFor(file) === undefined)).toEqual([]);
  });

  it('keeps every disposition backed by an existing test', () => {
    expect(evidenceViolations()).toEqual([]);
  });

  it('keeps the named transcript features on their own desktop tests', () => {
    expect(evidenceFor('components/messages/plan-box.ts')?.testName).toContain('plan and swarm');
    expect(evidenceFor('components/messages/goal-panel.ts')?.testName).toContain('paused goal');
    expect(evidenceFor('components/messages/hello-world-markers.ts')?.testName).toContain('run stage');
    expect(evidenceFor('components/messages/usage-panel.ts')?.testName).toContain('context metrics');
    expect(evidenceFor('components/media/diff-preview.ts')?.testName).toContain('fetched snapshots');
    expect(evidenceFor('components/media/inline-image.ts')?.testName).toContain('gallery');
    expect(evidenceFor('components/markdown/mermaid-block.ts')?.testName).toContain('highlighted blocks');
  });
});
