import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { ILogService } from '#/_base/log/log';
import { ErrorCodes, isError2 } from '#/errors';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { ConfigTarget, IConfigRegistry, IConfigService } from '#/app/config/config';
import { ConfigRegistry, ConfigService } from '#/app/config/configService';
import '#/features/providerCatalog/config/envOverlay';
import { LOOP_CONTROL_SECTION } from '#/agent/loop/configSection';
import type { LoopControl } from '#/agent/loop/loopControlConfig';
import { PERMISSION_SECTION } from '#/agent/permissionRules/configSection';
import type { PermissionConfig } from '#/agent/permissionRules/permissionConfig';
import { HOOKS_SECTION } from '#/features/externalHooks/configSection';
import type { HookDefConfig } from '#/features/externalHooks/hookConfig';
import {
  BROWSER_SECTION,
  type BrowserConfig,
} from '#/features/browserPolicy/configSection';
import {
  EMPTY_MANAGED_POLICY,
  MANAGED_INSTRUCTIONS_HEADER,
  MANAGED_INSTRUCTIONS_MAX_BYTES,
  IManagedPolicyOptions,
  IManagedPolicyService,
  isPluginAllowedByPolicy,
  modelPolicyViolation,
  permissionModePolicyViolation,
  withManagedInstructions,
} from '#/app/managedPolicy/managedPolicy';
import {
  ManagedPolicyService,
  resolveManagedRoot,
} from '#/app/managedPolicy/managedPolicyService';
import { ManagedPolicyErrors } from '#/app/managedPolicy/errors';
import {
  IManagedPolicyTrustChecker,
  ManagedPolicyTrustCheckerService,
  createPosixTrustChecker,
  posixTrustViolation,
  windowsTrustViolation,
} from '#/app/managedPolicy/trust';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { FileStorageService } from '#/persistence/backends/node-fs/fileStorageService';
import { IAtomicTomlDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { TomlAtomicDocumentStore } from '#/persistence/backends/node-fs/atomicDocumentStore';
import { stubLog } from '../../_base/log/stubs';
import { stubBootstrap } from '../bootstrap/stubs';

function writeManaged(root: string, rel: string, content: string, mode = 0o644): string {
  const path = join(root, rel);
  mkdirSync(join(path, '..'), { recursive: true, mode: 0o755 });
  writeFileSync(path, content, { mode });
  chmodSync(path, mode);
  return path;
}

function captureThrow(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

function permissiveTrust(untrusted: Readonly<Record<string, string>> = {}): IManagedPolicyTrustChecker {
  return {
    _serviceBrand: undefined,
    checkPaths(paths) {
      return new Map(
        paths.flatMap((path) => (untrusted[path] === undefined ? [] : [[path, untrusted[path]]])),
      );
    },
  };
}

describe('managed policy service', () => {
  const disposables = new DisposableStore();
  let workDir: string;
  let managedDir: string;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'kimi-managed-'));
    managedDir = join(workDir, 'managed');
  });

  afterEach(() => {
    disposables.clear();
    rmSync(workDir, { recursive: true, force: true });
  });

  function createServices(
    env: NodeJS.ProcessEnv = {},
    trust: IManagedPolicyTrustChecker = permissiveTrust(),
  ) {
    const ix = disposables.add(new TestInstantiationService());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap(join(workDir, 'home'), env));
    ix.stub(IManagedPolicyOptions, { _serviceBrand: undefined, rootDir: managedDir });
    ix.stub(IManagedPolicyTrustChecker, trust);
    ix.stub(
      IFileSystemStorageService,
      new FileStorageService(join(workDir, 'home'), 0o700, 0o600),
    );
    ix.set(IAtomicTomlDocumentStore, new SyncDescriptor(TomlAtomicDocumentStore));
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IManagedPolicyService, new SyncDescriptor(ManagedPolicyService));
    ix.set(IConfigService, new SyncDescriptor(ConfigService));
    return {
      managed: ix.get(IManagedPolicyService),
      config: ix.get(IConfigService),
    };
  }

  it('resolves fixed OS managed roots without consulting environment variables', () => {
    expect(resolveManagedRoot('darwin')).toBe('/Library/Application Support/Kimi/Code');
    expect(resolveManagedRoot('linux')).toBe('/etc/kimi/code');
    expect(resolveManagedRoot('win32')).toBe('C:/Program Files/Kimi/Code');
  });

  it('keeps the OS managed root when KIMI_CODE_MANAGED_DIR points to an empty directory', () => {
    const ix = disposables.add(new TestInstantiationService());
    ix.stub(ILogService, stubLog());
    const bootstrap = stubBootstrap(join(workDir, 'home'), {
      KIMI_CODE_MANAGED_DIR: join(workDir, 'nonexistent'),
    });
    ix.stub(IBootstrapService, { ...bootstrap, platform: 'darwin' });
    ix.stub(IManagedPolicyOptions, { _serviceBrand: undefined });
    ix.stub(IManagedPolicyTrustChecker, permissiveTrust());
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IManagedPolicyService, new SyncDescriptor(ManagedPolicyService));

    const managed = ix.get(IManagedPolicyService);
    expect(managed.rootDir).toBe('/Library/Application Support/Kimi/Code');
    expect(
      managed.loadedFiles.every((file) =>
        file.startsWith('/Library/Application Support/Kimi/Code/'),
      ),
    ).toBe(true);
  });

  it('is inactive when the managed directory does not exist', () => {
    const { managed } = createServices();
    expect(managed.active).toBe(false);
    expect(managed.managedConfig).toEqual({});
    expect(managed.policy).toEqual(EMPTY_MANAGED_POLICY);
    expect(managed.instructions).toBe('');
  });

  it('ignores legacy managed.toml and managed.d files', async () => {
    writeManaged(managedDir, 'managed.toml', '[loop_control]\nmax_steps_per_turn = 40\n');
    writeManaged(managedDir, 'managed.d/10-legacy.toml', '[loop_control]\nmax_steps_per_turn = 50\n');
    const { managed, config } = createServices();
    await config.ready;
    expect(managed.active).toBe(false);
    expect(managed.loadedFiles).toEqual([]);
    expect(config.inspect<LoopControl>(LOOP_CONTROL_SECTION).managedValue).toBeUndefined();
  });

  it('exposes the managed update_channel as the resolved value in IConfigService', async () => {
    writeManaged(join(workDir, 'home'), 'config.toml', 'update_channel = "canary"\n');
    writeManaged(managedDir, 'config.toml', 'update_channel = "latest"\n');
    writeManaged(managedDir, 'config.d/10-stable.toml', 'update_channel = "stable"\n');

    const { config } = createServices();
    await config.ready;

    expect(config.get<string>('updateChannel')).toBe('stable');
    expect(config.getAll()['updateChannel']).toBe('stable');
    expect(config.inspect<string>('updateChannel').managedValue).toBe('stable');
  });

  it('pins managed [browser] section above user config and rejects invalid keys or modes', async () => {
    writeManaged(
      join(workDir, 'home'),
      'config.toml',
      '[browser]\nmode = "enabled"\nagent_control = true\nsubagent_control = true\n',
    );
    writeManaged(
      managedDir,
      'config.toml',
      '[browser]\nmode = "agent_only"\nagent_control = false\n',
    );

    const { managed, config } = createServices();
    await config.ready;

    expect(config.get<BrowserConfig>(BROWSER_SECTION)).toEqual({
      mode: 'agent_only',
      agentControl: false,
      subagentControl: true,
    });
    expect(config.inspect<BrowserConfig>(BROWSER_SECTION).managedValue).toEqual({
      mode: 'agent_only',
      agentControl: false,
    });
    expect(managed.pinnedKeys).toContain('browser.mode');
    expect(managed.pinnedKeys).toContain('browser.agentControl');
  });

  it.each([
    '[browser]\nmode = "bogus"\n',
    '[browser]\nagent_controls = false\n',
  ])('fails closed on invalid managed [browser] config: %s', (content) => {
    writeManaged(managedDir, 'config.toml', content);
    expect(captureThrow(() => createServices())).toMatchObject({
      code: ManagedPolicyErrors.codes.MANAGED_POLICY_INVALID,
    });
  });

  it('merges config.toml and config.d fragments above user, env, and memory config', async () => {
    writeManaged(managedDir, 'config.toml', '[loop_control]\nmax_steps_per_turn = 40\n');
    writeManaged(
      managedDir,
      'config.d/10-base.toml',
      '[loop_control]\nmax_steps_per_turn = 50\nmax_attempts_per_step = 3\n',
    );
    writeManaged(managedDir, 'config.d/20-override.toml', '[loop_control]\nmax_steps_per_turn = 60\n');
    writeManaged(
      join(workDir, 'home'),
      'config.toml',
      '[loop_control]\nmax_steps_per_turn = 5\ncompaction_trigger_ratio = 0.75\n',
    );
    const { managed, config } = createServices({ KIMI_LOOP_MAX_STEPS_PER_TURN: '10' });
    await config.ready;
    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION)).toMatchObject({
      maxStepsPerTurn: 60,
      maxAttemptsPerStep: 3,
      compactionTriggerRatio: 0.75,
    });
    await config.set(
      LOOP_CONTROL_SECTION,
      { maxStepsPerTurn: 20, maxAttemptsPerStep: 9 },
      ConfigTarget.Memory,
    );

    expect(config.get<LoopControl>(LOOP_CONTROL_SECTION)).toMatchObject({
      maxStepsPerTurn: 60,
      maxAttemptsPerStep: 3,
    });
    expect(config.getAll()[LOOP_CONTROL_SECTION]).toMatchObject({ maxStepsPerTurn: 60 });
    const inspected = config.inspect<LoopControl>(LOOP_CONTROL_SECTION);
    expect(inspected.userValue).toMatchObject({ maxStepsPerTurn: 5 });
    expect(inspected.memoryValue).toMatchObject({ maxStepsPerTurn: 20, maxAttemptsPerStep: 9 });
    expect(inspected.managedValue).toMatchObject({ maxStepsPerTurn: 60, maxAttemptsPerStep: 3 });
    expect(managed.pinnedKeys).toContain('loopControl.maxStepsPerTurn');
  });

  it('extracts managed hooks and permission rules without replacing user arrays', async () => {
    writeManaged(
      managedDir,
      'config.toml',
      [
        '[[hooks]]',
        'event = "PreToolUse"',
        'command = "/usr/local/bin/org-guard"',
        '',
        '[permission]',
        'rules = [{ decision = "deny", pattern = "Bash(rm -rf:*)", reason = "org policy" }]',
      ].join('\n'),
    );
    writeManaged(
      join(workDir, 'home'),
      'config.toml',
      [
        '[[hooks]]',
        'event = "PostToolUse"',
        'command = "echo user"',
        '',
        '[permission]',
        'rules = [{ decision = "allow", pattern = "Bash(git status)" }]',
      ].join('\n'),
    );
    const { managed, config } = createServices();
    await config.ready;

    expect(managed.managedHooks).toEqual([
      { event: 'PreToolUse', command: '/usr/local/bin/org-guard' },
    ]);
    expect(config.get<HookDefConfig[]>(HOOKS_SECTION)).toEqual([
      { event: 'PostToolUse', command: 'echo user' },
    ]);
    expect(managed.managedRules).toEqual([
      { decision: 'deny', scope: 'managed', pattern: 'Bash(rm -rf:*)', reason: 'org policy' },
    ]);
    expect(config.get<PermissionConfig>(PERMISSION_SECTION)?.rules).toEqual([
      { decision: 'allow', scope: 'user', pattern: 'Bash(git status)' },
    ]);
  });

  it('accumulates managed hooks and permission rules across config.toml and config.d fragments', () => {
    writeManaged(
      managedDir,
      'config.toml',
      [
        '[[hooks]]',
        'event = "PreToolUse"',
        'command = "/usr/local/bin/org-main"',
        '',
        '[[permission.rules]]',
        'decision = "deny"',
        'pattern = "Bash(rm -rf:*)"',
      ].join('\n'),
    );
    writeManaged(
      managedDir,
      'config.d/10-audit.toml',
      [
        '[[hooks]]',
        'event = "PostToolUse"',
        'command = "/usr/local/bin/org-audit"',
        '',
        '[[permission.rules]]',
        'decision = "ask"',
        'pattern = "Bash(git push:*)"',
      ].join('\n'),
    );
    writeManaged(
      managedDir,
      'config.d/20-extra.toml',
      [
        '[[hooks]]',
        'event = "Stop"',
        'command = "/usr/local/bin/org-stop"',
      ].join('\n'),
    );
    const { managed } = createServices();

    expect(managed.managedHooks).toEqual([
      { event: 'PreToolUse', command: '/usr/local/bin/org-main' },
      { event: 'PostToolUse', command: '/usr/local/bin/org-audit' },
      { event: 'Stop', command: '/usr/local/bin/org-stop' },
    ]);
    expect(managed.managedRules).toEqual([
      { decision: 'deny', scope: 'managed', pattern: 'Bash(rm -rf:*)' },
      { decision: 'ask', scope: 'managed', pattern: 'Bash(git push:*)' },
    ]);
  });

  it('parses policy.toml constraints and ignores unknown keys with diagnostics', () => {
    writeManaged(
      managedDir,
      'policy.toml',
      [
        '[models]',
        'allowed_providers = ["acme"]',
        'denied_models = ["acme/legacy-*"]',
        '[permission]',
        'allowed_modes = ["manual", "auto"]',
        'allow_managed_rules_only = true',
        '[hooks]',
        'allow_managed_only = true',
        'disabled = ["Notification"]',
        '[tools]',
        'disabled = ["Bash"]',
        '[mcp]',
        'allow_managed_only = true',
        'allowed_servers = ["org-*"]',
        'denied_servers = ["org-legacy-*"]',
        '[plugins]',
        'allow_managed_only = true',
        'allowed_plugins = ["acme-*"]',
        'denied_plugins = ["acme-legacy-*"]',
      ].join('\n'),
    );
    const { managed } = createServices();
    expect(managed.policy).toEqual({
      models: { allowedProviders: ['acme'], deniedModels: ['acme/legacy-*'] },
      permission: { allowedModes: ['manual', 'auto'], allowManagedRulesOnly: true },
      hooks: { allowManagedOnly: true, disabled: ['Notification'] },
      tools: { disabled: ['Bash'] },
      mcp: {
        allowManagedOnly: true,
        allowedServers: ['org-*'],
        deniedServers: ['org-legacy-*'],
      },
      plugins: {
        allowManagedOnly: true,
        allowedPlugins: ['acme-*'],
        deniedPlugins: ['acme-legacy-*'],
      },
    });
    expect(managed.diagnostics).toEqual([]);

    const policyPath = writeManaged(
      managedDir,
      'policy.toml',
      [
        'future_top_level = "ignored"',
        '[models]',
        'allowed_providers = ["acme"]',
        'deny_models = ["acme/typo-*"]',
        '[sandbox]',
        'enabled = false',
        '[mcp]',
        'allow_managed_only = true',
        'future_flag = true',
      ].join('\n'),
    );
    const tolerant = createServices();
    expect(tolerant.managed.policy.models).toEqual({ allowedProviders: ['acme'] });
    expect(tolerant.managed.policy.mcp).toEqual({ allowManagedOnly: true });
    expect('sandbox' in tolerant.managed.policy).toBe(false);
    const expectedMessage = `Ignoring unknown keys in managed policy file ${policyPath}: future_top_level, mcp.future_flag, models.deny_models, sandbox`;
    expect(tolerant.managed.diagnostics).toEqual([
      { severity: 'warning', path: policyPath, message: expectedMessage },
    ]);
    expect(tolerant.config.diagnostics()).toContainEqual({
      severity: 'warning',
      message: expectedMessage,
    });
  });

  it('still fails closed when known policy.toml fields have invalid types or values', () => {
    for (const content of [
      '[permission]\nallowed_modes = ["invalid-mode"]\n',
      '[permission]\nallowed_modes = []\n',
      '[mcp]\nallow_managed_only = "yes"\n',
      '[models]\nallowed_models = [""]\n',
      'models = "not-a-table"\n',
    ]) {
      const policyPath = writeManaged(managedDir, 'policy.toml', content);
      const error = captureThrow(() => createServices());
      expect(isError2(error) && error.code === ErrorCodes.MANAGED_POLICY_INVALID).toBe(true);
      expect(String(error)).toContain(policyPath);
    }
  });

  it('emits diagnostics changes when managed policy diagnostics change on reload', async () => {
    const policyPath = writeManaged(managedDir, 'policy.toml', '[tools]\ndisabled = ["Bash"]\n');
    const { managed, config } = createServices();
    await config.ready;
    const snapshots: string[][] = [];
    config.onDidChangeDiagnostics((items) => {
      snapshots.push(items.map((item) => item.message));
    });

    writeManaged(managedDir, 'policy.toml', '[unknown_section]\nfoo = 1\n');
    await managed.reload();
    expect(snapshots).toEqual([
      [`Ignoring unknown keys in managed policy file ${policyPath}: unknown_section`],
    ]);

    writeManaged(managedDir, 'policy.toml', '[tools]\ndisabled = ["Bash"]\n');
    await managed.reload();
    expect(snapshots).toEqual([
      [`Ignoring unknown keys in managed policy file ${policyPath}: unknown_section`],
      [],
    ]);
  });

  it('emits section changes when managed-only configuration domains change on reload', async () => {
    writeManaged(managedDir, 'config.toml', 'default_model = "org-v1"\n');
    const { managed, config } = createServices();
    await config.ready;
    const changed: Array<{ domain: string; value: unknown }> = [];
    config.onDidSectionChange((event) => {
      changed.push({ domain: event.domain, value: event.value });
    });

    writeManaged(managedDir, 'config.toml', 'default_model = "org-v2"\n');
    await managed.reload();

    expect(config.get<string>('defaultModel')).toBe('org-v2');
    expect(changed).toContainEqual({ domain: 'defaultModel', value: 'org-v2' });
  });

  it('warns when managed default_permission_mode conflicts with policy.toml allowed_modes', () => {
    writeManaged(managedDir, 'config.toml', 'default_permission_mode = "yolo"\n');
    const policyPath = writeManaged(
      managedDir,
      'policy.toml',
      '[permission]\nallowed_modes = ["manual", "auto"]\n',
    );
    const { managed, config } = createServices();
    const expected = `Managed default_permission_mode "yolo" conflicts with policy.toml allowed_modes [manual, auto]; using "manual".`;
    expect(managed.diagnostics).toContainEqual({ severity: 'warning', path: policyPath, message: expected });
    expect(config.diagnostics().some((item) => item.message === expected)).toBe(true);
  });

  it('fails closed with the file path when a trusted file has invalid syntax or schema', () => {
    const bad = writeManaged(managedDir, 'config.toml', '[loop_control\n');
    const error = captureThrow(() => createServices());
    expect(isError2(error) && error.code === ErrorCodes.MANAGED_POLICY_INVALID).toBe(true);
    expect(String(error)).toContain(bad);

    writeManaged(managedDir, 'config.toml', '[[hooks]]\nevent = "NotAHook"\ncommand = "x"\n');
    expect(() => createServices()).toThrow(/section 'hooks'/);
  });

  it('loads trusted mcp.json with relative stdio cwd resolution and skips untrusted mcp.json', () => {
    const mcpPath = writeManaged(
      managedDir,
      'mcp.json',
      JSON.stringify({
        mcpServers: {
          'org-http': { transport: 'http', url: 'https://example.com/mcp' },
          'org-stdio': { transport: 'stdio', command: 'node', cwd: './bin' },
          vetoed: { enabled: false },
        },
      }),
    );
    const { managed } = createServices();
    expect(managed.mcpPath).toBe(mcpPath);
    expect(managed.mcpServers).toEqual({
      'org-http': { transport: 'http', url: 'https://example.com/mcp' },
      'org-stdio': { transport: 'stdio', command: 'node', cwd: join(managedDir, 'bin') },
      vetoed: { enabled: false },
    });

    writeManaged(managedDir, 'mcp.json', '{ not json');
    const syntaxError = captureThrow(() => createServices());
    expect(isError2(syntaxError) && syntaxError.code === ErrorCodes.MANAGED_POLICY_INVALID).toBe(true);
    expect(String(syntaxError)).toContain(mcpPath);

    writeManaged(managedDir, 'mcp.json', JSON.stringify({ mcpServers: { bad: { transport: 'stdio' } } }));
    const schemaError = captureThrow(() => createServices());
    expect(isError2(schemaError) && schemaError.code === ErrorCodes.MANAGED_POLICY_INVALID).toBe(true);
    expect(String(schemaError)).toContain(mcpPath);

    writeManaged(
      managedDir,
      'mcp.json',
      JSON.stringify({ mcpServers: { 'org-http': { transport: 'http', url: 'https://example.com/mcp' } } }),
    );
    const untrusted = createServices(
      {},
      permissiveTrust({ [mcpPath]: 'mode 666 allows group/other write access' }),
    ).managed;
    expect(untrusted.mcpPath).toBeUndefined();
    expect(untrusted.mcpServers).toEqual({});
    expect(untrusted.skippedFiles).toEqual([mcpPath]);
  });

  it('skips untrusted files with a warning instead of failing startup', () => {
    const badPolicy = writeManaged(managedDir, 'policy.toml', 'not valid toml [');
    writeManaged(managedDir, 'AGENTS.md', 'Follow org rules.');
    const { managed, config } = createServices(
      {},
      permissiveTrust({ [badPolicy]: 'mode 666 allows group/other write access' }),
    );
    expect(managed.skippedFiles).toEqual([badPolicy]);
    expect(managed.diagnostics).toHaveLength(1);
    expect(config.diagnostics().some((item) => item.message.includes(badPolicy))).toBe(true);
    expect(managed.policy).toEqual(EMPTY_MANAGED_POLICY);
    expect(managed.instructions).toContain('Follow org rules.');
  });

  it.skipIf(process.platform === 'win32')('skips group/other-writable files with the real POSIX trust checker', () => {
    const writable = writeManaged(managedDir, 'policy.toml', 'not valid toml [', 0o666);
    writeManaged(managedDir, 'AGENTS.md', 'Trusted instructions.', 0o644);
    const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
    const { managed } = createServices({}, createPosixTrustChecker(uid));
    expect(managed.skippedFiles).toEqual([writable]);
    expect(managed.instructions).toContain('Trusted instructions.');
  });

  it('accepts managed files on Windows, where every writable file reports mode 666', () => {
    const file = writeManaged(managedDir, 'config.toml', '[loop_control]\nmax_steps_per_turn = 99\n', 0o666);
    const violations = (platform: NodeJS.Platform) =>
      new ManagedPolicyTrustCheckerService({ ...stubBootstrap(workDir), platform }).checkPaths([file]);
    expect(violations('win32')).toEqual(new Map());
    expect([...violations('linux').keys()]).toEqual([file]);
  });

  it('skips the whole layer when the managed root directory is untrusted', () => {
    writeManaged(managedDir, 'config.toml', '[loop_control]\nmax_steps_per_turn = 99\n');
    const { managed } = createServices(
      {},
      permissiveTrust({ [managedDir]: 'owned by uid 501, expected uid 0' }),
    );
    expect(managed.active).toBe(false);
    expect(managed.managedConfig).toEqual({});
    expect(managed.skippedFiles).toEqual([managedDir]);
  });

  it('concatenates AGENTS.md and sorted rules with a hard size cap and idempotent injection', () => {
    writeManaged(managedDir, 'AGENTS.md', '\uFEFFPrimary org instructions.');
    writeManaged(managedDir, 'rules/20-b.md', 'Second rule.');
    writeManaged(managedDir, 'rules/10-a.md', 'First rule.');
    const { managed } = createServices();

    expect(managed.instructions.indexOf('Primary org instructions.')).toBeLessThan(
      managed.instructions.indexOf('First rule.'),
    );
    expect(managed.instructions.indexOf('First rule.')).toBeLessThan(
      managed.instructions.indexOf('Second rule.'),
    );

    const once = withManagedInstructions('Base SP', managed.instructions);
    const twice = withManagedInstructions(once, managed.instructions);
    expect(twice).toBe(once);
    expect(twice.startsWith(`Base SP\n\n${MANAGED_INSTRUCTIONS_HEADER}`)).toBe(true);
    const customHeading = `Intro\n\n${MANAGED_INSTRUCTIONS_HEADER}\n\nUser authored body.`;
    expect(withManagedInstructions(customHeading, '')).toBe(customHeading);
    const emptyBase = withManagedInstructions('', managed.instructions);
    expect(withManagedInstructions(emptyBase, managed.instructions)).toBe(emptyBase);

    writeManaged(managedDir, 'rules/30-huge.md', 'x'.repeat(MANAGED_INSTRUCTIONS_MAX_BYTES + 1));
    expect(() => createServices()).toThrow(/exceeds the .* byte limit/);
  });

  it('loads managed plugins in place and appends their system prompts after rules', () => {
    writeManaged(managedDir, 'AGENTS.md', 'Org root rules.');
    writeManaged(
      managedDir,
      'plugins/zeta/.kimi-plugin/plugin.json',
      JSON.stringify({
        name: 'Zeta',
        skills: ['./skills'],
        systemPrompt: 'Zeta inline.',
        systemPromptPath: './prompt.md',
      }),
    );
    writeManaged(managedDir, 'plugins/zeta/skills/review/SKILL.md', '---\nname: review\n---\nReview.');
    writeManaged(managedDir, 'plugins/zeta/prompt.md', '\uFEFFZeta file.');
    writeManaged(
      managedDir,
      'plugins/alpha/kimi.plugin.json',
      JSON.stringify({ name: 'alpha', systemPrompt: 'Alpha prompt.' }),
    );

    const { managed } = createServices();
    expect(managed.pluginsDir).toBe(join(managedDir, 'plugins'));
    expect(managed.managedPlugins.map((plugin) => plugin.id)).toEqual(['alpha', 'zeta']);
    expect(managed.managedPlugins[1]?.systemPrompt).toBe('Zeta inline.\n\nZeta file.');
    expect(managed.instructions.indexOf('## AGENTS.md')).toBeLessThan(
      managed.instructions.indexOf('## plugins/alpha'),
    );
    expect(managed.instructions.indexOf('## plugins/alpha')).toBeLessThan(
      managed.instructions.indexOf('## plugins/zeta'),
    );
    expect(managed.instructions).toContain('## plugins/zeta\n\nZeta inline.\n\nZeta file.');
  });

  it('skips a whole managed plugin when any nested file is untrusted', () => {
    writeManaged(managedDir, 'plugins/bad/kimi.plugin.json', JSON.stringify({ name: 'bad' }));
    const script = writeManaged(managedDir, 'plugins/bad/scripts/hook.sh', '#!/bin/sh\n');
    writeManaged(
      managedDir,
      'plugins/good/kimi.plugin.json',
      JSON.stringify({ name: 'good', systemPrompt: 'Good prompt.' }),
    );
    const { managed } = createServices(
      {},
      permissiveTrust({ [script]: 'mode 666 allows group/other write access' }),
    );
    expect(managed.managedPlugins.map((plugin) => plugin.id)).toEqual(['good']);
    expect(managed.skippedFiles).toEqual([join(managedDir, 'plugins/bad')]);
    expect(managed.diagnostics.some((item) => item.message.includes(script))).toBe(true);
    expect(managed.instructions).not.toContain('plugins/bad');
  });

  it.skipIf(process.platform === 'win32')('skips a nested symlink inside a managed plugin with the real POSIX trust checker', () => {
    const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
    writeManaged(managedDir, 'plugins/linked/kimi.plugin.json', JSON.stringify({ name: 'linked' }));
    const outside = writeManaged(workDir, 'outside.md', 'secret');
    symlinkSync(outside, join(managedDir, 'plugins/linked/escape.md'));
    const { managed } = createServices({}, createPosixTrustChecker(uid));
    expect(managed.managedPlugins).toEqual([]);
    expect(managed.skippedFiles).toEqual([join(managedDir, 'plugins/linked')]);
  });

  it('fails closed on invalid trusted managed plugin manifests and duplicate ids', () => {
    writeManaged(managedDir, 'plugins/broken/kimi.plugin.json', '{ bad json');
    const syntaxError = captureThrow(() => createServices());
    expect(isError2(syntaxError) && syntaxError.code === ErrorCodes.MANAGED_POLICY_INVALID).toBe(true);

    writeManaged(
      managedDir,
      'plugins/broken/kimi.plugin.json',
      JSON.stringify({ name: 'broken', skills: ['../outside'] }),
    );
    const escapeError = captureThrow(() => createServices());
    expect(isError2(escapeError) && escapeError.code === ErrorCodes.MANAGED_POLICY_INVALID).toBe(true);
    expect(String(escapeError)).toContain('must start with "./"');

    writeManaged(
      managedDir,
      'plugins/broken/kimi.plugin.json',
      JSON.stringify({
        name: 'broken',
        hooks: [{ event: 'NotAnEvent', command: 'echo hi' }],
      }),
    );
    const hookError = captureThrow(() => createServices());
    expect(isError2(hookError) && hookError.code === ErrorCodes.MANAGED_POLICY_INVALID).toBe(true);

    rmSync(join(managedDir, 'plugins/broken'), { recursive: true, force: true });
    writeManaged(managedDir, 'plugins/one/kimi.plugin.json', JSON.stringify({ name: 'Acme' }));
    writeManaged(managedDir, 'plugins/two/kimi.plugin.json', JSON.stringify({ name: 'acme' }));
    const duplicateError = captureThrow(() => createServices());
    expect(isError2(duplicateError) && duplicateError.code === ErrorCodes.MANAGED_POLICY_INVALID).toBe(
      true,
    );
    expect(String(duplicateError)).toContain('duplicate managed plugin id "acme"');
  });

  it.each([
    {
      reason: 'a Skill folder that does not exist',
      manifest: { skills: './skills' },
      message: '"skills" path does not exist (./skills)',
    },
    {
      reason: 'an agents path that is a file',
      manifest: { agents: ['./note.txt'] },
      message: '"agents" path is not a directory (./note.txt)',
    },
    {
      reason: 'a Skill folder linked from outside the plugin',
      manifest: { skills: ['./linked'] },
      message: '"skills" path resolves outside the plugin (./linked)',
    },
    {
      reason: 'a command that is not Markdown',
      manifest: { commands: ['./commands', './note.txt'] },
      message: '"commands" entry must be a directory or .md file (./note.txt)',
    },
    {
      reason: 'translations that are not a folder',
      manifest: { interface: { locales: './note.txt' } },
      message: '"interface.locales" path is not a directory (./note.txt)',
    },
    {
      reason: 'an MCP program that is a folder',
      manifest: { mcpServers: { audit: { command: './commands' } } },
      message: '"mcpServers.audit.command" path is not a file (./commands)',
    },
    {
      reason: 'an MCP program outside the plugin',
      manifest: { mcpServers: { audit: { command: '/usr/local/bin/audit' } } },
      message: '"mcpServers.audit.command" must be a PATH command or start with "./"',
    },
    {
      reason: 'an MCP working folder that is a file',
      manifest: { mcpServers: { audit: { command: 'node', cwd: './note.txt' } } },
      message: '"mcpServers.audit.cwd" path is not a directory (./note.txt)',
    },
    {
      reason: 'an inline prompt over 32 KB',
      manifest: { systemPrompt: 'x'.repeat(32 * 1024 + 1) },
      message: '"systemPrompt" is 32769 bytes, exceeding the 32768 byte limit',
    },
    {
      reason: 'a prompt file over 32 KB',
      manifest: { systemPromptPath: './long.md' },
      message: '"systemPromptPath" is 32769 bytes, exceeding the 32768 byte limit (./long.md)',
    },
  ])('refuses to start on a managed plugin with $reason', ({ manifest, message }) => {
    const manifestPath = writeManaged(
      managedDir,
      'plugins/audit/kimi.plugin.json',
      JSON.stringify({ name: 'audit', ...manifest }),
    );
    writeManaged(managedDir, 'plugins/audit/commands/run.md', 'Run the audit.');
    writeManaged(managedDir, 'plugins/audit/note.txt', 'Note');
    writeManaged(managedDir, 'plugins/audit/long.md', 'x'.repeat(32 * 1024 + 1));
    mkdirSync(join(workDir, 'outside'));
    symlinkSync(join(workDir, 'outside'), join(managedDir, 'plugins/audit/linked'));

    const error = captureThrow(() => createServices());

    expect(isError2(error) && error.code).toBe(ErrorCodes.MANAGED_POLICY_INVALID);
    expect(isError2(error) && error.message).toBe(
      `Invalid managed plugin file ${manifestPath}: ${message}`,
    );
  });

  it('refuses to start on a managed plugin folder without a manifest', () => {
    writeManaged(managedDir, 'plugins/empty/README.md', 'No manifest here.');

    const error = captureThrow(() => createServices());

    expect(isError2(error) && error.code).toBe(ErrorCodes.MANAGED_POLICY_INVALID);
    expect(isError2(error) && error.message).toBe(
      `Invalid managed plugin file ${join(managedDir, 'plugins/empty')}: no manifest at kimi.plugin.json or .kimi-plugin/plugin.json`,
    );
  });

  it('loads a managed plugin whose commands, translations and MCP servers all stay inside it', () => {
    writeManaged(
      managedDir,
      'plugins/audit/kimi.plugin.json',
      JSON.stringify({
        name: 'audit',
        commands: ['./commands', './extra.md'],
        interface: { locales: './locales' },
        mcpServers: {
          bundled: { command: './bin/server.mjs', cwd: './bin' },
          remote: { url: 'https://example.com/mcp' },
          tool: { command: 'uvx' },
        },
        systemPrompt: 'x'.repeat(32 * 1024),
      }),
    );
    writeManaged(managedDir, 'plugins/audit/commands/run.md', 'Run the audit.');
    writeManaged(managedDir, 'plugins/audit/extra.md', 'Extra command.');
    writeManaged(managedDir, 'plugins/audit/locales/zh-CN.json', '{}');
    writeManaged(managedDir, 'plugins/audit/bin/server.mjs', '');

    const { managed } = createServices();

    expect(managed.managedPlugins.map((plugin) => plugin.id)).toEqual(['audit']);
    expect(managed.diagnostics).toEqual([]);
  });

  it('leaves out loose files and an untrusted plugins folder and names what it skipped', () => {
    writeManaged(managedDir, 'plugins/good/kimi.plugin.json', JSON.stringify({ name: 'good' }));
    const loose = writeManaged(managedDir, 'plugins/readme.txt', 'Put plugins here.');
    writeManaged(managedDir, 'plugins/.DS_Store', '');

    const { managed } = createServices();
    expect(managed.managedPlugins.map((plugin) => plugin.id)).toEqual(['good']);
    expect(managed.skippedFiles).toEqual([loose]);
    expect(managed.diagnostics).toEqual([
      { severity: 'warning', path: loose, message: `Skipping non-directory entry in managed plugins ${loose}` },
    ]);

    const pluginsDir = join(managedDir, 'plugins');
    const untrusted = createServices({}, permissiveTrust({ [pluginsDir]: 'owned by uid 501, expected uid 0' })).managed;
    expect(untrusted.managedPlugins).toEqual([]);
    expect(untrusted.skippedFiles).toEqual([pluginsDir]);
    expect(untrusted.diagnostics).toEqual([
      {
        severity: 'warning',
        path: pluginsDir,
        message: `Skipping untrusted managed directory ${pluginsDir}: owned by uid 501, expected uid 0`,
      },
    ]);
  });

  it('keeps the last valid policy when a reload finds a broken file and applies the repaired one', async () => {
    writeManaged(managedDir, 'policy.toml', '[plugins]\ndenied_plugins = ["blocked"]\n');
    const { managed } = createServices();
    let reloads = 0;
    disposables.add(managed.onDidReload(() => {
      reloads += 1;
    }));

    writeManaged(managedDir, 'policy.toml', '[plugins\n');
    await expect(managed.reload()).rejects.toMatchObject({ code: ErrorCodes.MANAGED_POLICY_INVALID });
    expect(isPluginAllowedByPolicy(managed.policy.plugins, 'blocked', false)).toBe(false);
    expect(reloads).toBe(0);

    writeManaged(managedDir, 'policy.toml', '[plugins]\ndenied_plugins = ["other"]\n');
    await managed.reload();
    expect(isPluginAllowedByPolicy(managed.policy.plugins, 'blocked', false)).toBe(true);
    expect(isPluginAllowedByPolicy(managed.policy.plugins, 'other', false)).toBe(false);
    expect(reloads).toBe(1);
  });

  it('skips an untrusted rules folder but keeps the other managed instructions', () => {
    writeManaged(managedDir, 'AGENTS.md', 'Org root rules.');
    writeManaged(managedDir, 'rules/10-security.md', 'Never exfiltrate secrets.');
    const rulesDir = join(managedDir, 'rules');

    const { managed } = createServices({}, permissiveTrust({ [rulesDir]: 'mode 777 allows group/other write access' }));

    expect(managed.instructions).toContain('Org root rules.');
    expect(managed.instructions).not.toContain('Never exfiltrate secrets.');
    expect(managed.diagnostics).toEqual([
      {
        severity: 'warning',
        path: rulesDir,
        message: `Skipping untrusted managed directory ${rulesDir}: mode 777 allows group/other write access`,
      },
    ]);
  });

  it('applies [plugins] policy to managed plugins and warns on unknown keys', () => {
    writeManaged(
      managedDir,
      'policy.toml',
      '[plugins]\nallowed_plugins = ["acme-*"]\ndenied_plugins = ["acme-blocked"]\nunknown_flag = true\n',
    );
    for (const name of ['acme-tools', 'acme-blocked', 'other']) {
      writeManaged(
        managedDir,
        `plugins/${name}/kimi.plugin.json`,
        JSON.stringify({ name, systemPrompt: `${name} prompt.` }),
      );
    }
    const { managed } = createServices();
    expect(managed.managedPlugins.map((plugin) => plugin.id)).toEqual(['acme-tools']);
    expect(managed.instructions).toContain('plugins/acme-tools');
    expect(managed.instructions).not.toContain('plugins/acme-blocked');
    expect(managed.instructions).not.toContain('plugins/other');
    expect(
      managed.diagnostics.some((item) => item.message.includes('plugins.unknown_flag')),
    ).toBe(true);

    writeManaged(managedDir, 'policy.toml', '[plugins]\nallow_managed_only = "yes"\n');
    const invalid = captureThrow(() => createServices());
    expect(isError2(invalid) && invalid.code === ErrorCodes.MANAGED_POLICY_INVALID).toBe(true);
  });
});

describe('managed policy trust and rule helpers', () => {
  it('enforces POSIX ownership and write bits', () => {
    const base = {
      isSymbolicLink: () => false,
      isFile: () => true,
      isDirectory: () => false,
      uid: 0,
      mode: 0o100644,
    } as Parameters<typeof posixTrustViolation>[0];
    expect(posixTrustViolation(base, 'file')).toBeUndefined();
    expect(posixTrustViolation({ ...base, uid: 501 }, 'file')).toMatch(/uid 501/);
    expect(posixTrustViolation({ ...base, mode: 0o100664 }, 'file')).toMatch(/group\/other write/);
    expect(posixTrustViolation({ ...base, isSymbolicLink: () => true }, 'file')).toMatch(/symbolic/);
    expect(posixTrustViolation({ ...base, mode: 0o100755, uid: 501 }, 'file', 501)).toBeUndefined();
  });

  it('relies on Program Files permissions on Windows and rejects links or reparse points without spawning processes', () => {
    const file = {
      isSymbolicLink: () => false,
      isFile: () => true,
      isDirectory: () => false,
      uid: 0,
      mode: 0o100644,
    } as Parameters<typeof windowsTrustViolation>[0];
    const dir = { ...file, isFile: () => false, isDirectory: () => true };
    expect(windowsTrustViolation(file, 'file')).toBeUndefined();
    expect(windowsTrustViolation(dir, 'directory')).toBeUndefined();
    expect(windowsTrustViolation({ ...file, isSymbolicLink: () => true }, 'file')).toMatch(
      /symbolic links or reparse points/,
    );
    expect(windowsTrustViolation(file, 'directory')).toMatch(/not a directory/);
    expect(windowsTrustViolation(dir, 'file')).toMatch(/not a regular file/);
  });

  it('evaluates model and permission mode policy constraints', () => {
    expect(
      modelPolicyViolation(
        { allowedProviders: ['acme'], allowedModels: ['acme/pro*'], deniedModels: ['*beta*'] },
        { alias: 'pro-1', id: 'acme/pro-1', providerName: 'acme' },
      ),
    ).toBeUndefined();
    expect(
      modelPolicyViolation({ allowedProviders: ['acme'] }, { alias: 'm', providerName: 'other' }),
    ).toMatch(/allowed_providers/);
    expect(
      modelPolicyViolation({ deniedModels: ['*beta*'] }, { alias: 'm', id: 'acme/pro-beta' }),
    ).toMatch(/denied_models/);
    expect(
      modelPolicyViolation({ allowedModels: ['acme/pro'] }, { alias: 'other' }),
    ).toMatch(/allowed_models/);

    expect(permissionModePolicyViolation({}, 'auto', 'manual')).toMatch(/pinned to "manual"/);
    expect(permissionModePolicyViolation({ allowedModes: ['manual'] }, 'yolo')).toMatch(
      /allowed_modes/,
    );
    expect(permissionModePolicyViolation({ allowedModes: ['manual', 'auto'] }, 'auto')).toBeUndefined();
  });

  it('evaluates plugin policy constraints', () => {
    expect(isPluginAllowedByPolicy({}, 'acme', false)).toBe(true);
    expect(isPluginAllowedByPolicy({ allowManagedOnly: true }, 'acme', false)).toBe(false);
    expect(isPluginAllowedByPolicy({ allowManagedOnly: true }, 'acme', true)).toBe(true);
    expect(
      isPluginAllowedByPolicy(
        { allowedPlugins: ['acme-*'], deniedPlugins: ['*-beta'] },
        'acme-beta',
        true,
      ),
    ).toBe(false);
    expect(isPluginAllowedByPolicy({ allowedPlugins: ['acme-*'] }, 'other', true)).toBe(false);
    expect(isPluginAllowedByPolicy({ allowedPlugins: ['acme-*'] }, 'acme-core', false)).toBe(true);
  });
});
