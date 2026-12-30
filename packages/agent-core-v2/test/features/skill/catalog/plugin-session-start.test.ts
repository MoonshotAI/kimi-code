import { describe, expect, it } from 'vitest';
import { appendContext } from '../../../agent/contextMemory/stubs';

import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import { runWillBeginStepHooks, type StubLoop } from '../../../agent/loop/stubs';
import type { LogContext, LogPayload } from '#/_base/log/log';
import { IPluginService } from '#/features/plugin/app/plugin';
import type { EnabledPluginSessionStart } from '#/features/plugin/app/types';
import { InMemorySkillCatalog } from '#/features/skill/catalog/registry';
import type { SkillDefinition } from '#/features/skill/catalog/types';
import { appService, logServices, openTestAgent, skillServices, type TestAgentContext } from '../../../harness';
import { stubPluginService } from '../../plugin/app/stubs';
import { stubSkill } from './stubs';

interface CapturedWarn {
  readonly message: string;
  readonly payload?: LogPayload;
}

interface RecordingLogger {
  warn(message: string, payload?: LogPayload): void;
  info(message: string, payload?: LogPayload): void;
  debug(message: string, payload?: LogPayload): void;
  error(message: string, payload?: LogPayload): void;
  createChild(ctx: LogContext): RecordingLogger;
}

const CURRENT_PLUGIN_SESSION_START_REMINDER = `<system-reminder>
<plugin_session_start plugin="superpowers" skill="using-superpowers">
body
</plugin_session_start>
</system-reminder>`;

function skill(
  name: string,
  body: string,
  plugin?: SkillDefinition['plugin'],
): SkillDefinition {
  return stubSkill(name, {
    description: '',
    path: `/fake/${name}/SKILL.md`,
    dir: `/fake/${name}`,
    content: body,
    metadata: {},
    source: 'extra',
    plugin,
  });
}

function recordingLogger(warnings: CapturedWarn[]): RecordingLogger {
  return {
    warn: (message, payload) => {
      warnings.push({ message, payload });
    },
    info: () => {},
    debug: () => {},
    error: () => {},
    createChild: (_ctx: LogContext) => recordingLogger(warnings),
  };
}

async function sessionStartRuntime(input: {
  readonly sessionStarts: readonly EnabledPluginSessionStart[];
  readonly skills: readonly SkillDefinition[];
  readonly history?: readonly ContextMessage[];
  readonly skipRestore?: boolean;
}): Promise<{
  readonly ctx: TestAgentContext;
  readonly warnings: readonly CapturedWarn[];
}> {
  const warnings: CapturedWarn[] = [];
  const skills = new InMemorySkillCatalog();
  for (const skill of input.skills) {
    skills.register(skill);
  }
  const ctx = await openTestAgent(
    appService(IPluginService, stubPluginService({ sessionStarts: input.sessionStarts })),
    skillServices(skills),
    logServices(recordingLogger(warnings)),
  );
  if (input.skipRestore !== true) await ctx.restorePersisted();
  if (input.history !== undefined) {
    appendContext(ctx.context,...input.history);
  }
  return { ctx, warnings };
}

async function injectDynamic(ctx: TestAgentContext): Promise<void> {
  await ctx.restorePersisted();
  await runWillBeginStepHooks(ctx.get(IAgentLoopService) as StubLoop, false);
}

function lastReminder(ctx: TestAgentContext): string {
  const last = ctx.context.messages().findLast((message) => message.role === 'user');
  return last?.content.map((part) => (part.type === 'text' ? part.text : '')).join('') ?? '';
}

function pluginSessionStartMessages(ctx: TestAgentContext) {
  return ctx.context.messages().filter(
    (message) =>
      {
      const origin = message.attributes?.origin;
      return origin?.kind === 'injection' && (origin as Extract<PromptOrigin, { kind: 'injection' }>).variant === 'plugin_session_start';
    },
  );
}

describe('plugin session-start dynamic injection', () => {
  it('injects one <plugin_session_start> block per declared sessionStart on first call', async () => {
    const { ctx } = await sessionStartRuntime({
      sessionStarts: [{ pluginId: 'superpowers', skillName: 'using-superpowers' }],
      skills: [
        skill('using-superpowers', 'body of skill', {
          id: 'superpowers',
          instructions: 'Use AskUserQuestion and TodoList.',
        }),
      ],
    });

    await injectDynamic(ctx);

    const text = lastReminder(ctx);
    expect(text).toContain('<plugin_session_start plugin="superpowers" skill="using-superpowers">');
    expect(text).toContain('<plugin-instructions plugin="superpowers">');
    expect(text).toContain('AskUserQuestion');
    expect(text).toContain('TodoList');
    expect(text).toContain('body of skill');
    expect(text).toContain('</plugin_session_start>');
    expect(ctx.context.messages().at(-1)?.attributes?.origin).toEqual({
      kind: 'injection',
      variant: 'plugin_session_start',
    });
  });

  it('does not hard-code Superpowers guidance when the skill has no plugin instructions', async () => {
    const { ctx } = await sessionStartRuntime({
      sessionStarts: [{ pluginId: 'superpowers', skillName: 'using-superpowers' }],
      skills: [skill('using-superpowers', 'body', { id: 'superpowers' })],
    });

    await injectDynamic(ctx);

    const text = lastReminder(ctx);
    expect(text).toContain('<plugin_session_start plugin="superpowers" skill="using-superpowers">');
    expect(text).toContain('body');
    expect(text).not.toContain('<plugin-instructions plugin="superpowers">');
    expect(text).not.toContain('AskUserQuestion');
  });

  it('does not re-inject on subsequent calls within the same session', async () => {
    const { ctx } = await sessionStartRuntime({
      sessionStarts: [{ pluginId: 'superpowers', skillName: 'using-superpowers' }],
      skills: [skill('using-superpowers', 'body', { id: 'superpowers' })],
    });

    await injectDynamic(ctx);
    await injectDynamic(ctx);

    expect(pluginSessionStartMessages(ctx)).toHaveLength(1);
  });

  it('does not re-inject when live-spliced history contains the current plugin sessionStart', async () => {
    const { ctx } = await sessionStartRuntime({
      sessionStarts: [{ pluginId: 'superpowers', skillName: 'using-superpowers' }],
      skills: [skill('using-superpowers', 'body', { id: 'superpowers' })],
      history: [
        {
          role: 'user',
          content: [{ type: 'text', text: CURRENT_PLUGIN_SESSION_START_REMINDER }],
          origin: { kind: 'injection', variant: 'plugin_session_start' },
        },
      ],
    });

    await injectDynamic(ctx);

    expect(pluginSessionStartMessages(ctx)).toHaveLength(1);
  });

  it('does not re-inject after wire replay restores the current plugin sessionStart', async () => {
    const { ctx } = await sessionStartRuntime({
      sessionStarts: [{ pluginId: 'superpowers', skillName: 'using-superpowers' }],
      skills: [skill('using-superpowers', 'body', { id: 'superpowers' })],
      skipRestore: true,
    });

    await ctx.restore([{
      type: 'context.append_message',
      time: 1,
      message: {
        role: 'user',
        content: [{ type: 'text', text: CURRENT_PLUGIN_SESSION_START_REMINDER }],
        toolCalls: [],
        origin: { kind: 'injection', variant: 'plugin_session_start' },
      },
    }]);

    await injectDynamic(ctx);

    expect(pluginSessionStartMessages(ctx)).toHaveLength(1);
  });

  it('skips a sessionStart whose skill is not registered and warns', async () => {
    const { ctx, warnings } = await sessionStartRuntime({
      sessionStarts: [
        { pluginId: 'demo', skillName: 'missing' },
        { pluginId: 'superpowers', skillName: 'using-superpowers' },
      ],
      skills: [skill('using-superpowers', 'body', { id: 'superpowers' })],
    });

    await injectDynamic(ctx);

    const text = lastReminder(ctx);
    expect(text).not.toContain('plugin="demo"');
    expect(text).toContain('plugin="superpowers"');
    expect(warnings).toContainEqual(
      expect.objectContaining({
        message: 'plugin sessionStart skill not found',
        payload: expect.objectContaining({ pluginId: 'demo', skillName: 'missing' }),
      }),
    );
  });

  it('warns only once for a missing skill across repeated reconciliations', async () => {
    const { ctx, warnings } = await sessionStartRuntime({
      sessionStarts: [{ pluginId: 'demo', skillName: 'missing' }],
      skills: [],
    });

    await injectDynamic(ctx);
    await injectDynamic(ctx);
    await injectDynamic(ctx);

    expect(
      warnings.filter((warning) => warning.message === 'plugin sessionStart skill not found'),
    ).toHaveLength(1);
  });

  it('emits nothing when no sessionStart declarations are present', async () => {
    const { ctx } = await sessionStartRuntime({ sessionStarts: [], skills: [] });

    await injectDynamic(ctx);

    expect(ctx.context.messages()).toEqual([]);
  });

  it('resolves sessionStart skills by plugin identity when names collide', async () => {
    const { ctx } = await sessionStartRuntime({
      sessionStarts: [{ pluginId: 'superpowers', skillName: 'using-superpowers' }],
      skills: [
        skill('using-superpowers', 'project body'),
        skill('using-superpowers', 'plugin body', { id: 'superpowers' }),
      ],
    });

    await injectDynamic(ctx);

    const text = lastReminder(ctx);
    expect(text).toContain('plugin body');
    expect(text).not.toContain('project body');
  });
});
