import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { reply, call, say } from '@moonshot-ai/testkit/model';
import { afterEach, describe, expect, it, test as base, vi } from 'vitest';

import {
  IAgentPermissionModeService,
  IAgentPluginDevService,
  IBootstrapService,
  IPluginUiGovernanceService,
  UI_PLUGINS_FLAG_ENV,
} from '#/index';
import { runStaticPluginValidation } from '#/features/plugin/agent/pluginDevMode';

import { stubBootstrap } from '../../../app/bootstrap/stubs';
import {
  appService,
  openTestAgent,
  testkitAgentFixtures,
  type TestkitAgentFixtures,
} from '../../../harness';

const engineTest = base.extend<TestkitAgentFixtures>(testkitAgentFixtures());

const REPO_ROOT = fileURLToPath(new URL('../../../../../../', import.meta.url));

describe('plugin_validate unknown .kc-* class interception and focus-safe plugin_scaffold', () => {
  const tempDirs: string[] = [];

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it('flags hallucinated .kc-* classes with similar official hints while ignoring kct-*, --kc-*, data-kc-*, URLs, and plugin-defined <style>/.css classes', async () => {
    const root = await makeTempDir('kimi-plugin-validate-kc-');
    const pluginDir = path.join(root, 'kimi-code-audit');
    await mkdir(path.join(pluginDir, 'dist'), { recursive: true });
    await writeFile(
      path.join(pluginDir, 'kimi.plugin.json'),
      JSON.stringify(
        {
          id: 'kimi-code-audit',
          name: 'Audit Workbench',
          version: '0.1.0',
          apiVersion: 1,
          main: './dist/index.js',
          pages: [{ id: 'home', title: 'Audit', url: './dist/view.html' }],
        },
        null,
        2,
      ),
      'utf8',
    );
    await writeFile(
      path.join(pluginDir, 'dist', 'custom.css'),
      `.kc-custom-stat { color: var(--color-text); padding: var(--kc-custom-pad, 8px); }\n`,
      'utf8',
    );
    await writeFile(
      path.join(pluginDir, 'dist', 'view.html'),
      [
        '<!doctype html>',
        '<html><head>',
        '<link rel="stylesheet" href="./custom.css" />',
        '<style>.kc-inline-chip { display: inline-flex; }</style>',
        '</head><body>',
        '<div id="kc-ignored-id" data-kc-role="kc-ignored-data" class="kc-workbench kct-shell">',
        '  <aside class="kc-workbench-rail"><button class="kc-workbench-item is-active">All</button></aside>',
        '  <section class="kc-workbench-main">',
        '    <header class="kc-page-header"><h2 class="kc-page-title">Audit</h2><div class="kc-page-actions"></div></header>',
        '    <div class="kc-custom-stat kc-inline-chip kc-sidebar-fake">https://kc-extensions.example.com/feed</div>',
        '  </section>',
        '</div>',
        '</body></html>',
      ].join('\n'),
      'utf8',
    );
    await writeFile(
      path.join(pluginDir, 'dist', 'index.js'),
      [
        `const FEED_URL = 'https://kc-portal.example.com/api';`,
        `const INLINE_STYLE = '.kc-js-defined { gap: 4px; }';`,
        `export async function activate(ctx) {`,
        `  void FEED_URL;`,
        `  ctx.ui.registerPage({`,
        `    id: 'home',`,
        `    mount(el) {`,
        `      const style = document.createElement('style');`,
        `      style.textContent = INLINE_STYLE;`,
        `      const wrap = document.createElement('div');`,
        `      wrap.className = 'kct-board kc-js-defined kc-list kc-tab';`,
        `      const tone = 'success';`,
        `      const dot = document.createElement('span');`,
        `      dot.className = \`kc-status kc-status--\${tone}\`;`,
        `      el.append(style, wrap, dot);`,
        `    }`,
        `  });`,
        `}`,
      ].join('\n'),
      'utf8',
    );

    const report = await runStaticPluginValidation(pluginDir);
    expect(report.valid).toBe(true);
    expect(report.errors).toEqual([]);

    expect(report.warnings).toHaveLength(3);
    const warningText = report.warnings.join('\n');
    expect(warningText).toContain('Unknown Kimi UI class ".kc-list"');
    expect(warningText).toContain('.kc-row-list');
    expect(warningText).toContain('Unknown Kimi UI class ".kc-tab"');
    expect(warningText).toContain('.kc-page-tab');
    expect(warningText).toContain('Unknown Kimi UI class ".kc-sidebar-fake"');

    expect(warningText).not.toContain('kct-');
    expect(warningText).not.toContain('kc-custom-stat');
    expect(warningText).not.toContain('kc-inline-chip');
    expect(warningText).not.toContain('kc-js-defined');
    expect(warningText).not.toContain('kc-custom-pad');
    expect(warningText).not.toContain('kc-ignored');
    expect(warningText).not.toContain('kc-extensions');
    expect(warningText).not.toContain('kc-portal');
    expect(warningText).not.toContain('Unknown Kimi UI class ".kc-workbench"');
    expect(warningText).not.toContain('Unknown Kimi UI class ".kc-page-header"');
    expect(warningText).not.toContain('Unknown Kimi UI class ".kc-status"');
  });

  engineTest(
    'scaffolds focus-safe local list rendering plus single-source kimi-plugin.d.ts with zero validation warnings',
    async ({ model }) => {
      vi.stubEnv(UI_PLUGINS_FLAG_ENV, '1');
      const root = await makeTempDir('kimi-plugin-scaffold-dts-');
      const homeDir = path.join(root, 'home');
      const scaffoldDir = path.join(root, 'kimi-code-inbox');
      await mkdir(homeDir, { recursive: true });

      const agent = await openTestAgent(
        { model },
        [
          appService(
            IBootstrapService,
            stubBootstrap(homeDir, { [UI_PLUGINS_FLAG_ENV]: '1' }),
          ),
        ],
      );

      try {
        agent.get(IAgentPermissionModeService).setMode('auto');
        await agent.get(IAgentPluginDevService).setActive(true);

        let validateText = '';
        model.script(
          reply(
            call(
              'plugin_scaffold',
              {
                pluginDir: scaffoldDir,
                id: 'kimi-code-inbox',
                name: 'Triage Inbox',
                slots: ['page', 'panel', 'sessionCard'],
              },
              { invalid: true },
            ),
          ),
          reply(call('plugin_validate', { pluginDir: scaffoldDir }, { invalid: true })),
          (req) => {
            validateText = req.view.messages.filter((m) => m.role === 'tool').at(-1)?.text ?? '';
            return say('done');
          },
        );

        await agent.rpc.prompt({ input: [{ type: 'text', text: 'Scaffold triage inbox' }] });
        await agent.untilTurnEnd();

        const report = JSON.parse(validateText) as {
          valid: boolean;
          errors: string[];
          warnings: string[];
        };
        expect(report).toMatchObject({
          valid: true,
          errors: [],
          warnings: [],
        });

        const entryCode = await readFile(path.join(scaffoldDir, 'dist', 'index.js'), 'utf8');
        expect(entryCode).toContain('renderRows()');
        expect(entryCode).toContain("inputEl.addEventListener('input', (ev) => { query = ev.target.value; renderRows(); });");
        expect(entryCode).not.toContain("inputEl.addEventListener('input', (ev) => { query = ev.target.value; render(); });");
        expect(entryCode).not.toContain('//');
        expect(entryCode).not.toContain('/*');

        const generatedDts = await readFile(path.join(scaffoldDir, 'kimi-plugin.d.ts'), 'utf8');
        const publicDts = await readFile(
          path.join(REPO_ROOT, 'skills', 'create-kimi-plugin', 'references', 'kimi-plugin.d.ts'),
          'utf8',
        );
        expect(generatedDts).toBe(publicDts);
        expect(generatedDts).toContain('readonly mimeType: string;');
        expect(generatedDts).toContain('readonly bytes: Uint8Array;');
        expect(generatedDts).toContain('export interface SessionCardHeaderAction {');
        expect(generatedDts).toContain('export interface SessionCardController extends KimiPluginDisposable {');
        expect(generatedDts).toContain('export interface PluginSelectionActionPayload {');
        expect(generatedDts).toContain('registerSelectionAction(');
        expect(generatedDts).toContain('toast(message: string, options?: KimiPluginToastOptions): Promise<void>;');
        expect(generatedDts).toContain('readonly turn_id: string;');
        expect(generatedDts).toContain('readonly timeoutMs?: number;');
        expect(generatedDts).toContain('readonly updatedAt?: string;');
        expect(generatedDts).toContain('readonly sessionId: string | null;');
        expect(generatedDts).not.toContain('readonly id?: string;\n  readonly ordinal?: number;');
        expect(generatedDts).not.toContain('bytesBase64');
      } finally {
        await agent.get(IPluginUiGovernanceService).flush();
        await agent.dispose();
      }
    },
  );

  it('validates selectionActions manifest fields/icons and listInteractions / runPrompt scopes cleanly', async () => {
    const root = await makeTempDir('kimi-plugin-validate-sel-');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>';

    const validDir = path.join(root, 'kimi-code-notes');
    await mkdir(path.join(validDir, 'dist'), { recursive: true });
    await mkdir(path.join(validDir, 'icons'), { recursive: true });
    await writeFile(path.join(validDir, 'icons', 'note.svg'), svg, 'utf8');
    await writeFile(
      path.join(validDir, 'kimi.plugin.json'),
      JSON.stringify(
        {
          id: 'kimi-code-notes',
          name: 'Notes',
          version: '0.1.0',
          apiVersion: 1,
          main: './dist/index.js',
          selectionActions: [
            { id: 'save-note', title: { en: 'Save Note', 'zh-CN': '保存笔记' }, icon: './icons/note.svg' },
            { id: 'pin-note', title: 'Pin Note', icon: 'bookmark' },
          ],
          permissions: {
            scopes: ['session:read', 'session:write', 'workspace:sessions'],
          },
        },
        null,
        2,
      ),
      'utf8',
    );
    await writeFile(
      path.join(validDir, 'dist', 'index.js'),
      [
        'export async function activate(ctx) {',
        '  ctx.ui.registerSelectionAction({',
        '    id: "save-note",',
        '    async run(payload) {',
        '      await ctx.session.listInteractions();',
        '      await ctx.session.runPrompt("Summarize: " + payload.markdown);',
        '      await ctx.ui.toast("Saved", { variant: "success" });',
        '    }',
        '  });',
        '}',
      ].join('\n'),
      'utf8',
    );

    const validReport = await runStaticPluginValidation(validDir);
    expect(validReport).toEqual({
      valid: true,
      pluginId: 'kimi-code-notes',
      trustLevel: 'sandbox',
      errors: [],
      warnings: [],
    });

    const interactionsOnlyDir = path.join(root, 'kimi-code-interactions-only');
    await mkdir(path.join(interactionsOnlyDir, 'dist'), { recursive: true });
    await writeFile(
      path.join(interactionsOnlyDir, 'kimi.plugin.json'),
      JSON.stringify(
        {
          id: 'kimi-code-interactions-only',
          name: 'Interactions Desk',
          version: '0.1.0',
          apiVersion: 1,
          main: './dist/index.js',
          permissions: { scopes: ['session:interactions'] },
        },
        null,
        2,
      ),
      'utf8',
    );
    await writeFile(
      path.join(interactionsOnlyDir, 'dist', 'index.js'),
      'export async function activate(ctx) { await ctx.session.listInteractions(); }\n',
      'utf8',
    );
    const interactionsOnlyReport = await runStaticPluginValidation(interactionsOnlyDir);
    expect(interactionsOnlyReport.valid).toBe(true);
    expect(interactionsOnlyReport.errors).toEqual([]);
    expect(interactionsOnlyReport.warnings).toEqual([]);

    const badDir = path.join(root, 'kimi-code-bad-sel');
    await mkdir(path.join(badDir, 'dist'), { recursive: true });
    await writeFile(
      path.join(badDir, 'kimi.plugin.json'),
      JSON.stringify(
        {
          id: 'kimi-code-bad-sel',
          name: 'Bad Selection',
          version: '0.1.0',
          apiVersion: 1,
          main: './dist/index.js',
          selectionActions: [
            { id: 'a1', title: 'Action 1', icon: 'nonexistent-glyph-xyz', extraKey: true },
            { id: 'a2', title: 'Action 2', icon: './icons/missing.svg' },
          ],
          permissions: { scopes: ['session:read', 'session:write'] },
        },
        null,
        2,
      ),
      'utf8',
    );
    await writeFile(
      path.join(badDir, 'dist', 'index.js'),
      'export async function activate(ctx) { await ctx.session.runPrompt("Hello"); }\n',
      'utf8',
    );
    const badReport = await runStaticPluginValidation(badDir);
    expect(badReport.valid).toBe(false);
    expect(badReport.warnings.join('\n')).toContain('Unknown manifest field "selectionActions[0].extraKey"');
    expect(badReport.warnings.join('\n')).toContain('Unknown built-in icon "nonexistent-glyph-xyz" in "selectionActions[0].icon"');
    expect(badReport.errors.join('\n')).toContain('selectionActions[1].icon');
    expect(badReport.errors.join('\n')).toContain('requiring scope "workspace:sessions"');

    const missingListInteractionsScopeDir = path.join(root, 'kimi-code-no-scope');
    await mkdir(path.join(missingListInteractionsScopeDir, 'dist'), { recursive: true });
    await writeFile(
      path.join(missingListInteractionsScopeDir, 'kimi.plugin.json'),
      JSON.stringify(
        {
          id: 'kimi-code-no-scope',
          name: 'No Scope',
          version: '0.1.0',
          apiVersion: 1,
          main: './dist/index.js',
          permissions: { scopes: [] },
        },
        null,
        2,
      ),
      'utf8',
    );
    await writeFile(
      path.join(missingListInteractionsScopeDir, 'dist', 'index.js'),
      'export async function activate(ctx) { await ctx.session.listInteractions(); }\n',
      'utf8',
    );
    const missingScopeReport = await runStaticPluginValidation(missingListInteractionsScopeDir);
    expect(missingScopeReport.valid).toBe(false);
    expect(missingScopeReport.errors.join('\n')).toContain(
      'Code uses APIs requiring scope "session:interactions" or "session:read", which is missing from permissions.scopes.',
    );
  });
});
