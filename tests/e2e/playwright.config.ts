import { TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import { defineConfig } from '@playwright/test';

import type { SurfaceOptions } from './support/scenario';

const SCENARIOS = ['scenarios/**/*.spec.ts', ...(process.env['E2E_SCENARIOS_ONLY'] === '1' ? [] : ['self-test/**/*.spec.ts'])];
const POSIX_DESCRIPTOR_CHECKS = ['surfaces/tui-pty.spec.ts'];
const NEW_RENDERER_ONLY = ['scenarios/composer/mouse-selection-is-what-typing-and-deleting-change.spec.ts', 'self-test/select-in-composer.spec.ts'];
const PRINT_CASES = ['scenarios/print/**/*.spec.ts', ...(process.env['E2E_SCENARIOS_ONLY'] === '1' ? [] : ['self-test/{type-command,press-ctrl-c,expect-on-terminal,expect-not-on-terminal,expect-started-process,expect-exit-code}.spec.ts'])];
const SUITE_MINUTES = Number(process.env['E2E_SUITE_MINUTES'] ?? 0);
const INSECURE_ORIGIN_SMOKE = [
  'scenarios/conversation/chinese-prompt-and-reply.spec.ts',
  'scenarios/files/attached-file-is-the-one-the-model-opens.spec.ts',
  'scenarios/files/attached-image-reaches-the-model.spec.ts',
  'scenarios/approval/new-session-asks-again.spec.ts',
];
const WEBKIT_SMOKE = [
  'scenarios/approval/permission-mode-changes-what-asks.spec.ts',
  'scenarios/changes/changes-comment-covers-several-lines.spec.ts',
  'scenarios/conversation/chinese-prompt-and-reply.spec.ts',
  'scenarios/conversation/continues-after-restart.spec.ts',
  'scenarios/conversation/edited-paste-replaces-the-original-text.spec.ts',
  'scenarios/conversation/markdown-reply-is-rendered.spec.ts',
  'scenarios/conversation/scrolls-back-through-a-long-conversation.spec.ts',
  'scenarios/conversation/selected-reply-reaches-the-model-with-the-follow-up.spec.ts',
  'scenarios/files/attached-image-reaches-the-model.spec.ts',
  'scenarios/files/mentioned-file-reaches-the-model.spec.ts',
  'scenarios/layout/narrow-window-wraps-chinese-text.spec.ts',
  'scenarios/sidebar/pinned-conversations-keep-the-order-the-user-drags.spec.ts',
  'scenarios/turn/stop-mid-turn.spec.ts',
];

export default defineConfig<SurfaceOptions>({
  testDir: '.',
  testMatch: SCENARIOS,
  outputDir: 'test-results',
  globalSetup: './support/global-setup.ts',
  fullyParallel: true,
  retries: 0,
  forbidOnly: true,
  timeout: TIMEOUTS.server * 4,
  globalTimeout: SUITE_MINUTES * 60_000,
  reporter: [
    ['./support/run-records.ts'],
    ['list'],
    ['html', { outputFolder: 'playwright-report', open: 'never' }],
    ['./support/run-summary.ts'],
    ...(process.env['E2E_PROGRESS_SOURCE'] ? [['../../scripts/test-infra/shard-progress.mjs'] as [string]] : []),
  ],
  projects: [
    { name: 'tui', testMatch: [...SCENARIOS, 'surfaces/tui-*.spec.ts'], testIgnore: [...NEW_RENDERER_ONLY, ...(process.platform === 'win32' ? POSIX_DESCRIPTOR_CHECKS : [])], use: { surface: 'tui' } },
    { name: 'tui-kitty', testIgnore: NEW_RENDERER_ONLY, use: { surface: 'tui', variant: 'kitty-keyboard' } },
    { name: 'tui-regular', testIgnore: NEW_RENDERER_ONLY, use: { surface: 'tui', variant: 'regular' } },
    { name: 'tui-dom', use: { surface: 'tui', variant: 'dom' } },
    { name: 'acp', testMatch: [...SCENARIOS, 'surfaces/acp-*.spec.ts', 'support/*.spec.ts'], use: { surface: 'acp' } },
    { name: 'acp-bare', testIgnore: process.platform === 'win32' ? ['self-test/**'] : [], use: { surface: 'acp', variant: 'bare-editor' } },
    { name: 'print', testMatch: PRINT_CASES, use: { surface: 'print' } },
    { name: 'desktop', use: { surface: 'desktop' }, workers: process.env['E2E_HEADED'] === '1' || process.platform !== 'darwin' ? 1 : 2 },
    { name: 'web', testMatch: [...SCENARIOS, 'surfaces/web-*.spec.ts'], use: { surface: 'web' } },
    { name: 'web-insecure', testMatch: INSECURE_ORIGIN_SMOKE, use: { surface: 'web', variant: 'insecure-origin' } },
    { name: 'web-webkit', testMatch: process.env['E2E_WEBKIT_ALL'] === '1' ? SCENARIOS : WEBKIT_SMOKE, use: { surface: 'web', variant: 'webkit' } },
  ],
});
