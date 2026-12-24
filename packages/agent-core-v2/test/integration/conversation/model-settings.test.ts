import { say, type ModelRequest } from '@moonshot-ai/testkit/model';
import { afterEach, expect, it, vi } from 'vitest';

import { IAgentLoopService, IConfigService } from '#/index';

import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';
import { configServices, openTestAgent, telemetryServices, useTestkitModel, type TestAgentContext } from '../../harness';

const model = useTestkitModel();
let session: TestAgentContext;
let telemetry: TelemetryRecord[];

afterEach(async () => {
  await session.dispose();
  vi.unstubAllEnvs();
});

/** A model that can think. `efforts` are the levels it lists. */
const thinker = (name: string, efforts?: readonly string[], more: object = {}) => ({
  provider: 'kimi', model: name, maxContextSize: 128_000, capabilities: ['thinking', 'tool_use'], supportEfforts: efforts, ...more,
});
const always = { capabilities: ['thinking', 'always_thinking', 'tool_use'] };
const MODELS = {
  toggle: thinker('toggle'),
  deep: thinker('deep', ['low', 'high', 'max'], always),
  custom: thinker('custom', ['low', 'medium', 'max'], { defaultEffort: 'max' }),
  ultra: thinker('ultra', ['low', 'high', 'ultra'], { defaultEffort: 'ultra' }),
  messages: thinker('messages', ['low', 'high'], { protocol: 'anthropic', maxOutputSize: 8_192 }),
  compatible: thinker('compatible', ['max'], { ...always, protocol: 'anthropic', defaultEffort: 'max' }),
  other: thinker('other', ['low', 'high'], { provider: 'acme' }),
};

async function open(config: object = {}): Promise<void> {
  telemetry = [];
  const file = {
    providers: {
      kimi: { type: 'kimi', apiKey: 'test-key', baseUrl: 'https://api.example.test/v1' },
      acme: { type: 'anthropic', apiKey: 'test-key', baseUrl: 'https://api.acme.test' },
    },
    models: MODELS,
    ...config,
  };
  session = await openTestAgent(configServices(() => file as never), telemetryServices(recordingTelemetry(telemetry)), { model: model() });
}

async function ask(): Promise<ModelRequest> {
  model().script(say('All right.'));
  await session.rpc.prompt({ input: [{ type: 'text', text: 'Go on.' }] });
  await session.get(IAgentLoopService).settled();
  return model().requests('main').at(-1)!;
}

type Choice = readonly [alias: string, level?: string];

/** The user picks a model, or a thinking level, or both. An empty name keeps the model. */
async function choose(...choices: readonly Choice[]): Promise<void> {
  for (const [alias, level] of choices) {
    if (alias !== '') await session.rpc.setModel({ model: alias });
    if (level !== undefined) await session.rpc.setThinking({ level });
  }
}

interface Body {
  readonly model: string;
  readonly thinking?: { readonly type: string; readonly effort?: string; readonly keep?: string };
  readonly output_config?: { readonly effort?: string };
  readonly context_management?: { readonly edits: readonly { readonly keep?: string }[] };
  readonly [field: string]: unknown;
}

/** What a request asks of the model, for either protocol. */
function asked({ body, view }: ModelRequest) {
  const { model: name, thinking, output_config: output, context_management: context, temperature, top_p: topP } = body as Body;
  return {
    model: name,
    effort: thinking?.type === 'disabled' ? 'off' : (thinking?.effort ?? output?.effort ?? 'on'),
    keep: thinking?.keep ?? context?.edits[0]?.keep,
    temperature,
    topP,
    stream: view.stream,
  };
}

const told = (event: string) => session.allEvents.filter(({ type, event: name }) => type !== '[wire]' && name === event).map(({ args }) => args as Record<string, unknown>);
/** What a client that follows the session shows about it. */
const shown = (): Record<string, unknown> => Object.assign({}, ...told('agent.status.updated')) as Record<string, unknown>;

it.each<[string, readonly Choice[], string, string]>([
  ['thinking can be turned off where the model allows it', [['toggle', 'off']], 'toggle', 'off'],
  ['a model that always thinks uses its usual level instead of off', [['deep', 'off']], 'deep', 'high'],
  ['and so does one behind the other protocol', [['compatible', 'off']], 'compatible', 'max'],
  ['off does not carry over to a model that always thinks', [['toggle', 'off'], ['deep']], 'deep', 'high'],
  ['on means the usual level of the model', [['custom', 'on']], 'custom', 'max'],
  ['no level means the usual one as well', [['custom', 'low'], ['', '   ']], 'custom', 'max'],
  ['a level the next model does not list becomes its usual one', [['ultra', 'ultra'], ['custom']], 'custom', 'max'],
  ['any level becomes on for a model without levels', [['ultra', 'ultra'], ['toggle']], 'toggle', 'on'],
  ['a level can be written in any case', [['ultra', ' HIGH ']], 'ultra', 'high'],
  ['and off too', [['ultra', 'OFF']], 'ultra', 'off'],
])('how hard the model thinks: %s', async (_, choices, name, effort) => {
  await open();
  await choose(...choices);
  expect(asked(await ask())).toMatchObject({ model: name, effort, keep: effort === 'off' ? undefined : 'all' });
  expect(shown()).toMatchObject({ model: name, thinkingEffort: effort, maxContextTokens: 128_000 });
});

it('a level the model does not list is refused, except where the service behind it may know better', async () => {
  await open();
  await choose(['custom', 'low']);
  await expect((async () => choose(['', 'ultra']))()).rejects.toThrow('Thinking effort "ultra" is not supported by model "custom". Supported efforts: off, low, medium, max.');
  expect(asked(await ask()).effort).toBe('low');
  expect(told('warning')).toEqual([]);

  await choose(['compatible', 'high'], ['', 'low'], ['', 'high']);
  expect(told('warning')).toMatchObject(['low', 'high'].map((level) => ({
    code: 'anthropic-thinking-effort-not-listed',
    message: `Thinking effort "${level}" is not listed for model "compatible" (known: max). The configured value will be sent unchanged to the Anthropic-compatible backend.`,
  })));
  expect(asked(await ask())).toMatchObject({ model: 'compatible', effort: 'high' });
});

it('every change of the model or its thinking level is counted once, and a reopened session still knows its model', async () => {
  await open();
  await choose(['toggle', 'off'], ['deep', 'low'], ['', 'low'], ['', 'max']);
  const about = (name: string) => ({ agent_id: 'main', mode: 'agent', model: name, provider_type: 'kimi', protocol: 'openai' });
  expect(telemetry).toEqual([
    { event: 'model_switch', properties: about('toggle') },
    { event: 'thinking_toggle', properties: { ...about('toggle'), enabled: false, from: 'on', effort: 'off' } },
    { event: 'model_switch', properties: about('deep') },
    { event: 'thinking_toggle', properties: { ...about('deep'), enabled: true, from: 'high', effort: 'low' } },
    { event: 'thinking_toggle', properties: { ...about('deep'), enabled: true, from: 'low', effort: 'max' } },
  ]);
  await ask();
  const reopened = await session.resumeFromWire();
  await session.dispose();
  session = reopened;
  telemetry.length = 0;
  await ask();
  expect(telemetry[0]).toMatchObject({ event: 'turn_started', properties: { ...about('deep'), thinking_effort: 'max' } });
});

const SAMPLING = { KIMI_MODEL_TEMPERATURE: '0.3', KIMI_MODEL_TOP_P: '0.8' };
const FORCED = { KIMI_MODEL_THINKING_EFFORT: ' max ' };
const keep = (value: string) => ({ KIMI_MODEL_THINKING_KEEP: value });
const stream = (value: string) => ({ KIMI_CODE_MODEL_STREAM: value });

it.each<[string, { readonly file?: object; readonly env?: Record<string, string> }, readonly Choice[], object]>([
  ['the temperature and its companion from the environment', { env: SAMPLING }, [['toggle', 'on']], { temperature: 0.3, topP: 0.8 }],
  ['no streaming when the file turns it off', { file: { modelOverrides: { stream: false } } }, [['toggle', 'on']], { stream: false }],
  ['streaming off in the environment only', { file: { modelOverrides: { stream: true } }, env: stream('0') }, [['toggle', 'on']], { stream: false }],
  ['streaming on in the environment only', { file: { modelOverrides: { stream: false } }, env: stream('true') }, [['toggle', 'on']], { stream: true }],
  ['streaming off in the environment only, in the other protocol', { file: { modelOverrides: { stream: true } }, env: stream('false') }, [['messages', 'high']], { stream: false, effort: 'high' }],
  ['streaming on in the environment only, in the other protocol', { file: { modelOverrides: { stream: false } }, env: stream('1') }, [['messages', 'high']], { stream: true, effort: 'high' }],
  ['the thoughts to keep from the file', { file: { thinking: { keep: 'some' } } }, [['toggle', 'on']], { keep: 'some' }],
  ['the thoughts to keep from the file, for another provider', { file: { thinking: { keep: 'some' } } }, [['other', 'high']], { effort: 'high', keep: 'some' }],
  ['the thoughts to keep from the environment', { file: { thinking: { keep: 'all' } }, env: keep('some') }, [['toggle', 'on']], { keep: 'some' }],
  ['the thoughts to keep from the environment, for another provider', { env: keep('some') }, [['other', 'high']], { effort: 'high', keep: 'some' }],
  ['no thoughts to keep', { env: keep('off') }, [['toggle', 'on']], { keep: undefined }],
  ['nothing about thoughts when the model does not think', { env: { ...SAMPLING, ...FORCED, ...keep('all') } }, [['toggle', 'off']], { effort: 'off', keep: undefined, temperature: 0.3, topP: 0.8 }],
  ['the usual level from the file', { file: { thinking: { effort: ' max ' } } }, [['deep']], { effort: 'max' }],
  ['the level the user picked over the one in the file', { file: { thinking: { effort: ' max ' } } }, [['deep', 'low']], { effort: 'low' }],
  ['the level from the file for a model that cannot stop thinking', { file: { thinking: { effort: 'max' } } }, [['deep', 'off']], { effort: 'max' }],
  ['the level the environment forces', { file: { thinking: { effort: 'low' } }, env: FORCED }, [['deep', 'high']], { effort: 'max' }],
  ['the level the environment forces, in the other protocol', { env: FORCED }, [['messages', 'high']], { effort: 'max' }],
  ['the level the user picked once the model is from another provider', { env: FORCED }, [['messages', 'high'], ['other']], { effort: 'high' }],
])('each request, also the one that shortens the conversation, carries %s', async (_, { file, env = {} }, choices, expected) => {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  await open(file);
  await choose(...choices);
  const sent = asked(await ask());
  expect(sent).toEqual({ model: choices.at(-1)![0], effort: 'on', keep: 'all', stream: true, temperature: undefined, ...expected });
  expect(shown()['thinkingEffort']).toBe(sent.effort);
  // Only Kimi models are told what a request is for, and the fake model sorts requests by that.
  model().lane(sent.model === 'other' ? 'main' : 'compaction').script(say('Summary.'));
  const compacted = session.once('compaction.completed');
  await session.rpc.beginCompaction({});
  await compacted;
  expect(model().requests()).toHaveLength(2);
  expect(asked(model().requests()[1]!)).toEqual(sent);
});

it('a session whose model is gone from the file still opens, and says so at the next message', async () => {
  const models: Record<string, object> = { small: thinker('small'), large: thinker('large') };
  await open({ models });
  await choose(['large', 'off']);
  await ask();
  const [before, { large }] = [session, models];
  delete models['large'];
  session = await before.resumeFromWire();
  await session.rpc.prompt({ input: [{ type: 'text', text: 'Next.' }] });
  await session.get(IAgentLoopService).settled();
  expect(told('error')).toMatchObject([{ code: 'config.invalid', message: 'Model "large" is not configured in config.toml.' }]);
  expect([shown()['model'], shown()['maxContextTokens']]).toEqual(['large', undefined]);
  models['large'] = large!;
  await before.dispose();
});

it('a setting that makes no sense stops the turn and says which one', async () => {
  await open({ modelOverrides: { stream: 'false' } });
  await choose(['toggle']);
  await session.rpc.prompt({ input: [{ type: 'text', text: 'Go on.' }] });
  await session.get(IAgentLoopService).settled();
  expect(told('error')).toMatchObject([{ code: 'config.invalid', message: 'modelOverrides.stream must be a boolean, got "false".' }]);
  expect(model().requests()).toEqual([]);
});

it('a change of the model or its settings applies from the next message on, also in a reopened session', async () => {
  const longest = ({ body }: ModelRequest) => (body as { readonly max_completion_tokens?: number }).max_completion_tokens;
  const models = { small: thinker('small', undefined, { maxOutputSize: 4_096 }), large: thinker('large', undefined, { maxContextSize: 1_000_000, maxOutputSize: 128_000 }) };
  await open({ models, modelOverrides: { temperature: 0.2 } });
  await choose(['small', 'off']);
  const first = await ask();
  expect([asked(first), longest(first)]).toEqual([{ model: 'small', effort: 'off', stream: true, temperature: 0.2 }, 4_096]);
  expect((await session.rpc.getConfig({})).modelCapabilities).toMatchObject({ thinking: true, tool_use: true, image_in: false, max_context_tokens: 128_000 });

  await choose(['large']);
  await session.get(IConfigService).set('modelOverrides', { temperature: 0.9 });
  const second = await ask();
  expect([first, second].map(({ body }) => (body as Body)['prompt_cache_key'])).toEqual(['test-session', 'test-session']);
  expect([asked(second), longest(second)]).toEqual([{ model: 'large', effort: 'off', stream: true, temperature: 0.9 }, 128_000]);
  expect(second.view.system).toBe(first.view.system);
  expect(shown()).toMatchObject({ model: 'large', maxContextTokens: 1_000_000 });
  await expect((async () => choose(['ghost']))()).rejects.toThrow('Model "ghost" is not configured in config.toml.');

  const reopened = await session.resumeFromWire();
  await session.dispose();
  session = reopened;
  await session.get(IConfigService).set('modelOverrides', { temperature: 0.4, stream: false });
  expect(asked(await ask())).toEqual({ model: 'large', effort: 'off', stream: false, temperature: 0.4 });
});
