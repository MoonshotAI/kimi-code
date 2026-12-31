import { stripVTControlCharacters } from 'node:util';

import { expect, it, vi } from 'vitest';

import { showPermissionPicker } from '#/tui/commands/config';
import type { SlashCommandHost } from '#/tui/commands/dispatch';
import type { PermissionSelectorComponent } from '#/tui/components/dialogs/permission-selector';
import type { AppState } from '#/tui/types';

const EDITS_RUN = 'Reads run automatically, as do file edits in a Git repository; everything else asks first.';
const EDITS_ASK = 'Reads run automatically; everything else asks first.';

const remote = (cwd: string): AppState['environment'] => ({ environmentId: 'dev-box', type: 'ssh', status: 'ready', cwd });

it.each<[string, Pick<AppState, 'workDir' | 'environment'>, string]>([
  ['macOS or Linux', { workDir: '/home/me/app' }, EDITS_RUN],
  ['Windows', { workDir: 'C:\\Users\\me\\app' }, EDITS_ASK],
  ['a Windows network folder', { workDir: '\\\\server\\share\\app' }, EDITS_ASK],
  ['a Linux machine reached from Windows', { workDir: 'C:\\Users\\me\\app', environment: remote('/home/me/app') }, EDITS_RUN],
  ['a Windows machine reached from macOS', { workDir: '/Users/me/app', environment: remote('D:/app') }, EDITS_ASK],
])('says what Always Ask asks about on %s', (_where, folders, description) => {
  const mountEditorReplacement = vi.fn<(panel: PermissionSelectorComponent) => void>();
  const host = { state: { appState: { permissionMode: 'manual', ...folders } }, mountEditorReplacement } as unknown as SlashCommandHost;

  showPermissionPicker(host);

  const lines = mountEditorReplacement.mock.calls[0]![0].render(120).map((line) => stripVTControlCharacters(line).trim());
  expect(lines[lines.findIndex((line) => line.includes('Always Ask')) + 1]).toBe(description);
});
