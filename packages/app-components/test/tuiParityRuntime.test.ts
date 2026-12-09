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
const TUI_ROOT = resolve(REPO_ROOT, 'apps/kimi-code/src/tui');

const GROUPS: readonly Disposition[] = [
  {
    prefix: 'controllers/superagent-',
    evidence: {
      file: 'packages/app-components/test/tuiParityPanels.test.ts',
      testName: 'renders setup diagnostics, gates ticket actions by stage, forwards attention_id, filters evaluations, and reacts to WS snapshots',
    },
  },
  {
    prefix: 'controllers/worktree-',
    evidence: {
      file: 'apps/desktop/tests/renderer/tuiParityCommands.test.ts',
      testName: 'mounts the dialog and hands selection and move results to the client',
    },
  },
  {
    ids: ['controllers/tasks-browser.ts', 'controllers/task-panel-controller.ts'],
    evidence: {
      file: 'packages/app-components/test/tasksBrowserDialog.test.ts',
      testName: 'watches the running task first and renders the streamed output',
    },
  },
  {
    ids: ['controllers/transcript-renderer.ts', 'controllers/streaming-ui.ts'],
    evidence: {
      file: 'packages/app-components/test/transcriptList.test.ts',
      testName: 'renders only the rows around the viewport and sizes the placeholder from the model',
    },
  },
  {
    prefix: 'controllers/prompt-optimizer',
    evidence: {
      file: 'apps/desktop/tests/renderer/labExperimentalFlags.test.ts',
      testName: 'saves the prompt optimizer settings through the store',
    },
  },
  {
    ids: ['controllers/plugin-update-notifier.ts'],
    evidence: {
      file: 'packages/app-components/test/pluginsPanel.test.ts',
      testName: 'renders managed plugins as read-only in the installed list and details',
    },
  },
  {
    ids: ['controllers/notify.ts', 'controllers/helper-activity.ts'],
    evidence: {
      file: 'packages/app-components/test/appToasts.test.ts',
      testName: 'keeps a persistent notice until the user closes it',
    },
  },
  {
    ids: ['controllers/model-migration.ts'],
    evidence: {
      file: 'packages/app-components/test/modelQuickMenu.test.ts',
      testName: 'renders recent models as two-line rows and repeats the current provider group as single-line rows',
    },
  },
  {
    prefix: 'controllers/subagent-',
    evidence: {
      file: 'packages/app-components/test/tasksBrowserDialog.test.ts',
      testName: 'activates the subagent conversation and lists what it did',
    },
  },
  {
    ids: ['controllers/cache-hint-controller.ts'],
    evidence: {
      file: 'apps/desktop/tests/renderer/cacheHint.test.ts',
      testName: 'intercepts an idle submit and sends the message on continue',
    },
  },
  {
    ids: ['controllers/background-tasks-mini.ts'],
    evidence: {
      file: 'packages/app-components/test/tasksBrowserDialog.test.ts',
      testName: 'activates the subagent conversation and lists what it did',
    },
  },
  {
    ids: ['controllers/activity-pane.ts'],
    evidence: {
      file: 'apps/desktop/tests/renderer/activitySummary.test.ts',
      testName: 'aggregates per kind in first-appearance order',
    },
  },
  {
    ids: ['controllers/btw-panel.ts'],
    evidence: {
      file: 'apps/desktop/tests/renderer/sidechat-snapshot.test.ts',
      testName: 'follows to the bottom once when the user sends a message and leaves a later scroll-up alone',
    },
  },
  {
    ids: ['controllers/tui-mode-prompt.ts'],
    evidence: {
      file: 'apps/desktop/tests/renderer/settings-dialog-font-page.test.ts',
      testName: 'keeps window mode, appearance, language, rating prompts, and the default permission mode editable',
    },
  },
  {
    ids: ['controllers/auth-flow.ts'],
    evidence: {
      file: 'apps/desktop/tests/renderer/loginDialog.test.ts',
      testName: 'starts the chosen OAuth region and enters the device-code step',
    },
  },
  {
    ids: ['controllers/editor-keyboard.ts'],
    evidence: {
      file: 'packages/app-client/test/composer-keymap.test.ts',
      testName: 'shift+enter inserts a newline',
    },
  },
  {
    ids: ['controllers/survey-controller.ts'],
    evidence: {
      file: 'packages/app-components/test/sessionRatingStandalone.test.ts',
      testName: 'attaches the rating row to the reply footer when the last turn has output',
    },
  },
  {
    prefix: 'controllers/',
    evidence: {
      file: 'packages/app-core/test/conversation.test.ts',
      testName: 'applies turn and item frames while keeping untouched turns by identity',
    },
  },
  {
    prefix: 'theme/',
    evidence: {
      file: 'apps/desktop/tests/renderer/settings-dialog-font-page.test.ts',
      testName: 'keeps window mode, appearance, language, rating prompts, and the default permission mode editable',
    },
  },
];

function listFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listFiles(path);
    if (!entry.name.endsWith('.ts') || entry.name.endsWith('.test.ts')) return [];
    return [relative(TUI_ROOT, path).replaceAll('\\', '/')];
  });
}

function controllers(): string[] {
  return listFiles(join(TUI_ROOT, 'controllers')).toSorted();
}

function themes(): string[] {
  return listFiles(join(TUI_ROOT, 'theme')).toSorted();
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
  for (const file of [...controllers(), ...themes()]) {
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

describe('TUI runtime dispositions', () => {
  it('maps every controller and theme file to a desktop behavior test', () => {
    const controllerFiles = controllers();
    const themeFiles = themes();
    expect(controllerFiles).toHaveLength(38);
    expect(themeFiles).toHaveLength(11);
    const missing = [...controllerFiles, ...themeFiles].filter((file) => evidenceFor(file) === undefined);
    expect(missing).toEqual([]);
  });

  it('keeps every runtime disposition backed by an existing test', () => {
    expect(evidenceViolations()).toEqual([]);
  });

  it('keeps the named controllers on their own desktop tests', () => {
    expect(evidenceFor('controllers/superagent-watch.ts')?.testName).toContain('attention_id');
    expect(evidenceFor('controllers/worktree-panel.ts')?.testName).toContain('move results');
    expect(evidenceFor('controllers/cache-hint-controller.ts')?.testName).toContain('idle submit');
    expect(evidenceFor('controllers/survey-controller.ts')?.testName).toContain('rating row');
    expect(evidenceFor('controllers/prompt-optimizer.ts')?.testName).toContain('prompt optimizer');
  });
});
