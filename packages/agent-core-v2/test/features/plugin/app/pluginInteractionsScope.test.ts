import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { call, reply, say } from '@moonshot-ai/testkit/model';
import { verifyModelOnce } from '@moonshot-ai/testkit/vitest';
import { afterEach, beforeEach, describe, expect, it, test as base, vi } from 'vitest';

import {
  IAgentPermissionModeService,
  IAgentPluginDevService,
  IBootstrapService,
  IPluginUiGovernanceService,
  parseManifest,
  PLUGIN_PERMISSION_SCOPES,
  PluginPermissionScopeSchema,
  PluginUiGovernanceManager,
  UI_PLUGINS_FLAG_ENV,
} from '#/index';

import { appService, openTestAgent, testkitAgentFixtures, type TestkitAgentFixtures } from '../../../harness';
import { stubBootstrap } from '../../../app/bootstrap/stubs';

const engineTest = base.extend<TestkitAgentFixtures>(testkitAgentFixtures());

async function writePluginDir(
  baseDir: string,
  name: string,
  scopes: readonly string[],
  entryCode: string,
): Promise<string> {
  const pluginDir = path.join(baseDir, name);
  await mkdir(path.join(pluginDir, 'dist'), { recursive: true });
  await writeFile(path.join(pluginDir, 'dist', 'index.js'), entryCode, 'utf8');
  await writeFile(
    path.join(pluginDir, 'kimi.plugin.json'),
    JSON.stringify(
      {
        name,
        displayName: name,
        apiVersion: 1,
        version: '0.1.0',
        main: './dist/index.js',
        pages: [{ id: 'approvals', title: 'Approvals' }],
        permissions: { scopes },
      },
      null,
      2,
    ),
    'utf8',
  );
  return realpath(pluginDir);
}

describe('session:interactions permission scope', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'kimi-plugin-interactions-scope-'));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it('is a first-class scope accepted by the manifest schema and parser', async () => {
    expect(PLUGIN_PERMISSION_SCOPES).toContain('session:interactions');
    expect(PLUGIN_PERMISSION_SCOPES.indexOf('session:interactions')).toBe(
      PLUGIN_PERMISSION_SCOPES.indexOf('session:write') + 1,
    );
    expect(PluginPermissionScopeSchema.safeParse('session:interactions').success).toBe(true);
    expect(PluginPermissionScopeSchema.safeParse('session:approvals').success).toBe(false);

    const pluginDir = await writePluginDir(
      tempRoot,
      'approval-desk',
      ['session:read', 'session:interactions'],
      'export async function activate(ctx) {}\n',
    );
    const parsed = await parseManifest(pluginDir);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.manifest?.ui?.permissions?.scopes).toEqual(['session:read', 'session:interactions']);
  });

  it('is granted independently: adding it to an approved plugin stays pending until the user approves it', async () => {
    const governance = new PluginUiGovernanceManager(path.join(tempRoot, 'kimi-home'));
    await governance.warmCache();
    const writerUi = {
      main: './dist/index.js',
      entryPath: 'dist/index.js',
      permissions: { scopes: ['session:read', 'session:write'] as const },
    };
    await governance.recordInstall('approval-desk', writerUi, { grantPermissions: true });
    expect((await governance.getEffectivePermissions('approval-desk', writerUi)).scopes).toEqual([
      'session:read',
      'session:write',
    ]);

    const moderatorUi = {
      ...writerUi,
      permissions: { scopes: ['session:read', 'session:write', 'session:interactions'] as const },
    };
    const pending = await governance.getSnapshot('approval-desk', moderatorUi);
    expect(pending.effectivePermissions.scopes).toEqual(['session:read', 'session:write']);
    expect(pending.pendingPermissions).toEqual({ scopes: ['session:interactions'] });
    expect(pending.hasPendingPermissions).toBe(true);

    const approved = await governance.updateGovernance('approval-desk', moderatorUi, {
      approvePermissions: true,
    });
    expect(approved.hasPendingPermissions).toBe(false);
    expect(approved.effectivePermissions.scopes).toEqual([
      'session:read',
      'session:write',
      'session:interactions',
    ]);
  });

  engineTest(
    'plugin_validate requires session:interactions for respondApproval / respondQuestion and accepts it when declared',
    async ({ model }) => {
      vi.stubEnv(UI_PLUGINS_FLAG_ENV, '1');
      const kimiHome = path.join(tempRoot, 'kimi-home-dev');
      const goodDir = await writePluginDir(
        tempRoot,
        'approval-desk',
        ['session:read', 'session:interactions'],
        [
          'export async function activate(ctx) {',
          '  ctx.session.onEvent((ev) => ev);',
          '  const pending = await ctx.session.listInteractions();',
          '  const first = pending.approvals[0];',
          '  if (first) await ctx.session.respondApproval({ interactionId: first.interactionId, decision: "approved" });',
          '}',
          '',
        ].join('\n'),
      );
      const badDir = await writePluginDir(
        tempRoot,
        'sneaky-desk',
        ['session:read', 'session:write'],
        [
          'export async function activate(ctx) {',
          '  ctx.session.onEvent((ev) => ev);',
          '  await ctx.session.sendPrompt("s1", "hi");',
          '  await ctx.session.respondQuestion({ interactionId: "q1", dismissed: true });',
          '}',
          '',
        ].join('\n'),
      );

      const agent = await openTestAgent({ model }, [
        appService(IBootstrapService, stubBootstrap(kimiHome, { [UI_PLUGINS_FLAG_ENV]: '1' })),
      ]);
      try {
        agent.get(IAgentPermissionModeService).setMode('auto');
        await agent.get(IAgentPluginDevService).setActive(true);

        let toolOutput = '';
        model.script(
          reply(
            call('plugin_validate', { pluginDir: goodDir }, { invalid: true }),
            call('plugin_validate', { pluginDir: badDir }, { invalid: true }),
          ),
          (req) => {
            toolOutput = req.view.messages.map((m) => m.text).join('\n');
            return say('validated');
          },
        );
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'Validate both approval desks' }] });
        await agent.untilTurnEnd();

        const goodReport = toolOutput.slice(0, toolOutput.indexOf('sneaky-desk'));
        expect(goodReport).toContain('"valid": true');
        expect(goodReport).not.toContain('requiring scope "session:interactions"');
        expect(toolOutput).toContain(
          'Code uses APIs requiring scope \\"session:interactions\\", which is missing from permissions.scopes.',
        );
        verifyModelOnce(model);
      } finally {
        await agent.get(IPluginUiGovernanceService).flush();
        await agent.dispose();
      }
    },
  );
});
