import { describe, expect, it, spyOn } from "bun:test";
import { randomUUID } from "node:crypto";
import { realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Emitter, Event } from "#/_base/event";
import type { ConfigSectionChangedEvent, IConfigService } from "#/app/config/config";
import type { PluginReloadEvent } from "#/app/plugin/types";
import type { ContentPart } from "@moonshot-ai/core/llm/message";
import { EMPTY_MANAGED_POLICY, type IManagedPolicyService } from "#/app/managedPolicy/managedPolicy";
import { ITelemetryService } from "#/app/telemetry/telemetry";
import { HOOKS_SECTION } from "#/features/externalHooks/configSection";
import type { HookDef } from "#/features/externalHooks/internal/types";
import { waitForAssertion } from "../../helpers/waitFor";
import { stubManagedPolicyService } from "../../app/managedPolicy/stubs";
import { makeHookRunner } from "./runner-stub";

const HOOK_BIN = process.execPath;

function nodeCommand(source: string): string {
  const file = join(tmpdir(), `kimi-hook-${randomUUID()}.mjs`);
  writeFileSync(file, source);
  const quoted = (value: string): string => (/\s/.test(value) ? `"${value}"` : value);
  return `${quoted(HOOK_BIN)} ${quoted(file)}`;
}

function hooksGetter(read: () => HookDef[]): IConfigService['get'] {
  return ((section: string) =>
    section === HOOKS_SECTION ? read() : undefined) as IConfigService['get'];
}

function holdPluginHooks(
  blocked: boolean,
  gates: Array<() => void>,
): Promise<readonly HookDef[]> {
  if (!blocked) return Promise.resolve([]);
  return new Promise<readonly HookDef[]>((resolve) => {
    gates.push(() => {
      resolve([]);
    });
  });
}

describe('ExternalHooksRunnerService', () => {
  it('fires a hook whose matcher regex matches the matcher value', async () => {
    const runner = makeHookRunner([
      {
        event: 'PreToolUse',
        matcher: 'Bash|Write',
        command: nodeCommand('process.exit(0);'),
        timeout: 5,
      },
      {
        event: 'PreToolUse',
        matcher: 'Read',
        command: nodeCommand('process.exit(2);'),
        timeout: 5,
      },
      {
        event: 'Stop',
        matcher: '',
        command: nodeCommand('process.stdout.write("done");'),
        timeout: 5,
      },
    ]);

    const results = await runner.trigger('PreToolUse', {
      matcherValue: 'Bash',
      inputData: { toolName: 'Bash' },
    });

    expect(results).toHaveLength(1);
    expect(results[0]?.action).toBe('allow');
  });

  it('returns no results when no hook matcher matches the matcher value', async () => {
    const runner = makeHookRunner([
      {
        event: 'PreToolUse',
        matcher: 'Bash|Write',
        command: nodeCommand('process.exit(0);'),
        timeout: 5,
      },
      {
        event: 'PreToolUse',
        matcher: 'Read',
        command: nodeCommand('process.exit(2);'),
        timeout: 5,
      },
    ]);

    const results = await runner.trigger('PreToolUse', { matcherValue: 'Grep', inputData: {} });
    expect(results).toHaveLength(0);
  });

  it('maps exit code 2 to a block action', async () => {
    const runner = makeHookRunner([
      {
        event: 'PreToolUse',
        matcher: 'Read',
        command: nodeCommand('process.exit(2);'),
        timeout: 5,
      },
    ]);

    const results = await runner.trigger('PreToolUse', { matcherValue: 'Read', inputData: {} });
    expect(results).toHaveLength(1);
    expect(results[0]?.action).toBe('block');
  });

  it('exposes a triggerBlock helper for block decisions', async () => {
    const runner = makeHookRunner([
      {
        event: 'PreToolUse',
        matcher: 'Read',
        command: nodeCommand('process.stderr.write("blocked"); process.exit(2);'),
        timeout: 5,
      },
    ]);

    await expect(
      runner.triggerBlock('PreToolUse', { matcherValue: 'Read', inputData: {} }),
    ).resolves.toEqual({ block: true, reason: 'blocked' });
  });

  it('fills a default triggerBlock reason when the hook result has none', async () => {
    const runner = makeHookRunner([
      {
        event: 'PreToolUse',
        matcher: 'Read',
        command: nodeCommand('process.exit(2);'),
        timeout: 5,
      },
    ]);

    await expect(
      runner.triggerBlock('PreToolUse', { matcherValue: 'Read', inputData: {} }),
    ).resolves.toEqual({ block: true, reason: 'Blocked by PreToolUse hook' });
  });

  it('aborts a running hook when the trigger signal aborts', async () => {
    const abortController = new AbortController();
    const runner = makeHookRunner([
      {
        event: 'PreToolUse',
        matcher: 'Bash',
        command: nodeCommand('setTimeout(() => {}, 60000);'),
        timeout: 60,
      },
    ]);
    const startedAt = Date.now();
    setTimeout(() => {
      abortController.abort();
    }, 50);

    const results = await runner.trigger('PreToolUse', {
      matcherValue: 'Bash',
      inputData: {},
      signal: abortController.signal,
    });

    expect(Date.now() - startedAt).toBeLessThan(15000);
    expect(results).toHaveLength(1);
    expect(results[0]?.action).toBe('allow');
    expect(results[0]?.timedOut).toBeUndefined();
  });

  it('serializes camelCase inputData as snake_case for hook stdin', async () => {
    const runner = makeHookRunner([
      {
        event: 'PreToolUse',
        matcher: 'Bash',
        command: nodeCommand(
          [
            'let input = "";',
            'process.stdin.on("data", (chunk) => { input += chunk; });',
            'process.stdin.on("end", () => {',
            '  const parsed = JSON.parse(input);',
            '  process.stdout.write(String(parsed.tool_name) + " " + String(parsed.tool_call_id));',
            '});',
          ].join('\n'),
        ),
        timeout: 5,
      },
    ]);

    const results = await runner.trigger('PreToolUse', {
      matcherValue: 'Bash',
      inputData: { toolName: 'Bash', toolCallId: 'call_1' },
    });

    expect(results[0]?.stdout?.trim()).toBe('Bash call_1');
  });

  it('adds sessionId, cwd, and hookEventName from runner context', async () => {
    const runner = makeHookRunner(
      [
        {
          event: 'SessionStart',
          command: nodeCommand(
            [
              'let input = "";',
              'process.stdin.on("data", (chunk) => { input += chunk; });',
              'process.stdin.on("end", () => {',
              '  const parsed = JSON.parse(input);',
              '  process.stdout.write(String(parsed.hook_event_name) + " " + String(parsed.session_id) + " " + String(parsed.cwd));',
              '});',
            ].join('\n'),
          ),
          timeout: 5,
        },
      ],
      { cwd: '/tmp' },
    );

    const results = await runner.trigger('SessionStart', { sessionId: 'ses_123' });
    expect(results[0]?.stdout?.trim()).toBe('SessionStart ses_123 /tmp');
  });

  it('runs hooks with per-hook cwd and env overrides', async () => {
    const runner = makeHookRunner(
      [
        {
          event: 'PreToolUse',
          command: nodeCommand(
            'process.stdout.write(process.cwd() + " " + String(process.env.PLUGIN_HOOK_TEST));',
          ),
          timeout: 5,
          cwd: realpathSync(tmpdir()),
          env: { PLUGIN_HOOK_TEST: 'plugin-env' },
        },
      ],
      { cwd: '/var/tmp' },
    );

    const results = await runner.trigger('PreToolUse', { matcherValue: '', inputData: {} });
    expect(results[0]?.stdout?.trim()).toBe(`${realpathSync(tmpdir())} plugin-env`);
  });

  it('treats an empty matcher string as a catch-all for any matcher value', async () => {
    const runner = makeHookRunner([
      {
        event: 'Stop',
        matcher: '',
        command: nodeCommand('process.stdout.write("done");'),
        timeout: 5,
      },
    ]);

    const results = await runner.trigger('Stop', { matcherValue: 'anything', inputData: {} });
    expect(results).toHaveLength(1);
  });

  it('matches ContentPart matcher values against their text content', async () => {
    const input = [
      { type: 'text', text: 'hello' },
      { type: 'image_url', imageUrl: { url: 'file:///tmp/a.png' } },
      { type: 'text', text: 'world' },
    ] satisfies readonly ContentPart[];
    const runner = makeHookRunner([
      {
        event: 'UserPromptSubmit',
        matcher: 'hello world',
        command: nodeCommand('process.exit(0);'),
        timeout: 5,
      },
    ]);

    const results = await runner.trigger('UserPromptSubmit', {
      matcherValue: input,
      inputData: {},
    });
    expect(results).toHaveLength(1);
  });

  it('returns no results for events that have no registered hooks', async () => {
    const runner = makeHookRunner([{ event: 'PreToolUse', matcher: 'Bash', command: 'echo 1' }]);

    const results = await runner.trigger('UserPromptSubmit', { matcherValue: '', inputData: {} });
    expect(results).toHaveLength(0);
  });

  it('dedupes hooks with identical command strings so they only fire once', async () => {
    const command = nodeCommand('process.stdout.write("once");');
    const runner = makeHookRunner([
      { event: 'Stop', command, timeout: 5 },
      { event: 'Stop', command, timeout: 5 },
    ]);

    const results = await runner.trigger('Stop', { inputData: {} });
    expect(results).toHaveLength(1);
  });

  it('does not dedupe hooks that share a command but have different cwd', async () => {
    const command = nodeCommand('process.stdout.write(process.cwd());');
    const runner = makeHookRunner([
      { event: 'Stop', command, timeout: 5, cwd: process.cwd() },
      { event: 'Stop', command, timeout: 5, cwd: tmpdir() },
    ]);

    const results = await runner.trigger('Stop', { inputData: {} });
    expect(results).toHaveLength(2);
    expect(new Set(results.map((result) => result.stdout?.trim()))).toEqual(
      new Set([realpathSync(process.cwd()), realpathSync(tmpdir())]),
    );
  });

  it('silently skips hooks whose matcher is not a valid regex', async () => {
    const runner = makeHookRunner([
      {
        event: 'PreToolUse',
        matcher: '[invalid',
        command: nodeCommand('process.exit(0);'),
        timeout: 5,
      },
    ]);

    const results = await runner.trigger('PreToolUse', { matcherValue: 'Bash', inputData: {} });
    expect(results).toHaveLength(0);
  });

  it('fails closed when trigger input preparation throws', async () => {
    const inputData = {};
    Object.defineProperty(inputData, 'broken', {
      enumerable: true,
      get() {
        throw new Error('broken input');
      },
    });
    const runner = makeHookRunner([
      {
        event: 'PreToolUse',
        matcher: 'Bash',
        command: nodeCommand('process.stdout.write("should-not-run");'),
      },
    ]);

    await expect(
      runner.trigger('PreToolUse', { matcherValue: 'Bash', inputData }),
    ).resolves.toEqual([]);
    await expect(
      runner.triggerBlock('PreToolUse', { matcherValue: 'Bash', inputData }),
    ).resolves.toEqual({ block: true, reason: 'broken input' });
  });

  it('fails open when fireAndForgetTrigger sees a synchronous trigger error', async () => {
    const runner = makeHookRunner([]);
    spyOn(runner, 'trigger').mockImplementation(() => {
      throw new Error('trigger failed');
    });

    await expect(runner.fireAndForgetTrigger('Notification')).resolves.toEqual([]);
  });

  it('invokes onTriggered with (event,target,count) and onResolved with (event,target,action)', async () => {
    const triggered: Array<[string, string, number]> = [];
    const resolved: Array<[string, string, string]> = [];
    const runner = makeHookRunner(
      [
        {
          event: 'PreToolUse',
          matcher: 'Bash',
          command: nodeCommand('process.exit(0);'),
          timeout: 5,
        },
      ],
      {
        onTriggered: (event, target, count) => triggered.push([event, target, count]),
        onResolved: (event, target, action) => resolved.push([event, target, action]),
      },
    );

    await runner.trigger('PreToolUse', { matcherValue: 'Bash', inputData: {} });

    expect(triggered).toEqual([['PreToolUse', 'Bash', 1]]);
    expect(resolved).toEqual([['PreToolUse', 'Bash', 'allow']]);
  });

  it('preserves a block result even when lifecycle callbacks throw', async () => {
    const runner = makeHookRunner(
      [
        {
          event: 'PreToolUse',
          matcher: 'Read',
          command: nodeCommand('process.exit(2);'),
          timeout: 5,
        },
      ],
      {
        onTriggered: () => {
          throw new Error('trigger telemetry failed');
        },
        onResolved: () => {
          throw new Error('resolve telemetry failed');
        },
      },
    );

    const results = await runner.trigger('PreToolUse', { matcherValue: 'Read', inputData: {} });
    expect(results).toHaveLength(1);
    expect(results[0]?.action).toBe('block');
  });

  it('reports external_hook_resolved telemetry only when hooks run', async () => {
    const tracked: [string, unknown][] = [];
    const telemetry = {
      track2: (event: string, properties: unknown) => tracked.push([event, properties]),
    } as unknown as ITelemetryService;
    const runner = makeHookRunner(
      [
        {
          event: 'PreToolUse',
          matcher: 'Bash',
          command: nodeCommand('process.exit(2);'),
          timeout: 5,
        },
        {
          event: 'PreToolUse',
          matcher: 'Bash',
          command: nodeCommand('process.exit(1);'),
          timeout: 5,
        },
      ],
      { telemetry },
    );

    await runner.trigger('PreToolUse', { matcherValue: 'Bash', inputData: {} });
    await runner.trigger('PreToolUse', { matcherValue: 'Grep', inputData: {} });

    const spawnFailRunner = makeHookRunner(
      [
        {
          event: 'PreToolUse',
          matcher: 'Bash',
          command: 'true',
          timeout: 5,
          cwd: '/nonexistent-hook-cwd',
        },
      ],
      { telemetry },
    );
    await spawnFailRunner.trigger('PreToolUse', { matcherValue: 'Bash', inputData: {} });

    expect(tracked).toEqual([
      [
        'external_hook_resolved',
        {
          event: 'PreToolUse',
          action: 'block',
          matched_count: 2,
          failed_count: 1,
        },
      ],
      [
        'external_hook_resolved',
        {
          event: 'PreToolUse',
          action: 'allow',
          matched_count: 1,
          failed_count: 1,
        },
      ],
    ]);
  });

  it('injects the bootstrap client platform as client_type into every payload', async () => {
    const runner = makeHookRunner([
      {
        event: 'SessionStart',
        command: nodeCommand(
          [
            'let input = "";',
            'process.stdin.on("data", (chunk) => { input += chunk; });',
            'process.stdin.on("end", () => {',
            '  process.stdout.write(String(JSON.parse(input).client_type));',
            '});',
          ].join('\n'),
        ),
        timeout: 5,
      },
    ]);

    const results = await runner.trigger('SessionStart', { inputData: {} });
    expect(results[0]?.stdout?.trim()).toBe('test_platform');
  });

  it('lets the caller override clientType in inputData', async () => {
    const runner = makeHookRunner([
      {
        event: 'SessionStart',
        command: nodeCommand(
          [
            'let input = "";',
            'process.stdin.on("data", (chunk) => { input += chunk; });',
            'process.stdin.on("end", () => {',
            '  process.stdout.write(String(JSON.parse(input).client_type));',
            '});',
          ].join('\n'),
        ),
        timeout: 5,
      },
    ]);

    const results = await runner.trigger('SessionStart', {
      inputData: { clientType: 'custom_client' },
    });
    expect(results[0]?.stdout?.trim()).toBe('custom_client');
  });

  it('reports hook presence through hasHooksFor', async () => {
    const runner = makeHookRunner([
      { event: 'PreToolUse', matcher: 'Bash', command: 'echo 1' },
      { event: 'SessionHeartbeat', command: 'echo 2' },
    ]);

    await runner.ready;
    expect(runner.hasHooksFor('PreToolUse')).toBe(true);
    expect(runner.hasHooksFor('SessionHeartbeat')).toBe(true);
    expect(runner.hasHooksFor('Stop')).toBe(false);
  });

  it('reloads hooks when the hooks config section changes and ignores other sections', async () => {
    const sectionChanges = new Emitter<ConfigSectionChangedEvent>();
    let hooks: HookDef[] = [
      {
        event: 'PreToolUse',
        matcher: 'Read',
        command: nodeCommand('process.stdout.write("v1");'),
        timeout: 5,
      },
    ];
    const runner = makeHookRunner([], {
      config: {
        onDidSectionChange: sectionChanges.event,
        get: hooksGetter(() => hooks),
      },
    });
    try {
      let reloads = 0;
      runner.onDidReload(() => {
        reloads += 1;
      });
      await runner.ready;
      expect(reloads).toBe(1);

      sectionChanges.fire({ domain: 'model', source: 'reload', value: 'x', previousValue: 'y' });
      expect(reloads).toBe(1);

      const first = await runner.trigger('PreToolUse', { matcherValue: 'Read', inputData: {} });
      expect(first.map((result) => result.stdout)).toEqual(['v1']);

      const previous = hooks;
      hooks = [
        {
          event: 'PreToolUse',
          matcher: 'Write',
          command: nodeCommand('process.stdout.write("v2");'),
          timeout: 5,
        },
      ];
      sectionChanges.fire({
        domain: HOOKS_SECTION,
        source: 'reload',
        value: hooks,
        previousValue: previous,
      });

      const removed = await runner.trigger('PreToolUse', { matcherValue: 'Read', inputData: {} });
      expect(removed).toHaveLength(0);
      const added = await runner.trigger('PreToolUse', { matcherValue: 'Write', inputData: {} });
      expect(added.map((result) => result.stdout)).toEqual(['v2']);
      expect(reloads).toBe(2);
    } finally {
      runner.dispose();
      sectionChanges.dispose();
    }
  });

  it('serializes overlapping config reloads and waits for pending reloads before triggering', async () => {
    const sectionChanges = new Emitter<ConfigSectionChangedEvent>();
    const pluginReload = new Emitter<PluginReloadEvent>();
    const gates: Array<() => void> = [];
    let blockPluginHooks = false;
    const echo = (label: string): HookDef => ({
      event: 'PreToolUse',
      command: nodeCommand(`process.stdout.write(${JSON.stringify(label)});`),
      timeout: 5,
    });
    let hooks: HookDef[] = [echo('v1')];
    const runner = makeHookRunner([], {
      config: {
        onDidSectionChange: sectionChanges.event,
        get: hooksGetter(() => hooks),
      },
      plugins: {
        onDidReload: pluginReload.event,
        enabledHooks: () => holdPluginHooks(blockPluginHooks, gates),
      },
    });
    try {
      await runner.ready;
      blockPluginHooks = true;

      hooks = [echo('v2')];
      sectionChanges.fire({ domain: HOOKS_SECTION, source: 'reload', value: hooks, previousValue: [] });
      hooks = [echo('v3')];
      sectionChanges.fire({ domain: HOOKS_SECTION, source: 'set', value: hooks, previousValue: [] });
      pluginReload.fire({
        added: [],
        removed: [],
        errors: [],
        signal: new AbortController().signal,
        waitUntil: () => {},
      });

      let settled = false;
      const pending = runner.trigger('PreToolUse', { inputData: {} }).then((results) => {
        settled = true;
        return results;
      });
      await waitForAssertion(() => {
        expect(gates).toHaveLength(1);
      });
      expect(settled).toBe(false);

      gates.shift()?.();
      await waitForAssertion(() => {
        expect(gates).toHaveLength(1);
      });
      expect(settled).toBe(false);

      gates.shift()?.();
      await waitForAssertion(() => {
        expect(gates).toHaveLength(1);
      });
      gates.shift()?.();

      const results = await pending;
      expect(results.map((result) => result.stdout)).toEqual(['v3']);
    } finally {
      runner.dispose();
      sectionChanges.dispose();
      pluginReload.dispose();
    }
  });

  it('orders managed hooks before managed plugin hooks and keeps both under allow_managed_only', async () => {
    const echoHook = (label: string) => ({
      event: 'PreToolUse' as const,
      matcher: 'Read',
      command: nodeCommand(`process.stdout.write(${JSON.stringify(label)});`),
      timeout: 5,
    });
    const managedPolicy: IManagedPolicyService = stubManagedPolicyService({
      managedHooks: [echoHook('managed')],
      policy: EMPTY_MANAGED_POLICY,
      onDidReload: Event.None as Event<void>,
    });
    const hookCwd = realpathSync(tmpdir());
    const allRunner = makeHookRunner([echoHook('user')], {
      pluginHooks: [{ ...echoHook('user-plugin'), cwd: hookCwd }],
      managedPluginHooks: [{ ...echoHook('managed-plugin'), cwd: hookCwd }],
      managedPolicy,
    });
    const all = await allRunner.trigger('PreToolUse', { matcherValue: 'Read', inputData: {} });
    expect(all.map((result) => result.stdout)).toEqual([
      'managed',
      'managed-plugin',
      'user',
      'user-plugin',
    ]);

    const onlyRunner = makeHookRunner([echoHook('user')], {
      pluginHooks: [{ ...echoHook('user-plugin'), cwd: hookCwd }],
      managedPluginHooks: [{ ...echoHook('managed-plugin'), cwd: hookCwd }],
      managedPolicy: stubManagedPolicyService({
        managedHooks: [echoHook('managed')],
        policy: { ...EMPTY_MANAGED_POLICY, hooks: { allowManagedOnly: true } },
      }),
    });
    await onlyRunner.ready;
    expect(onlyRunner.summary).toEqual({ PreToolUse: 2 });
    const only = await onlyRunner.trigger('PreToolUse', { matcherValue: 'Read', inputData: {} });
    expect(only.map((result) => result.stdout)).toEqual(['managed', 'managed-plugin']);
  });
});
