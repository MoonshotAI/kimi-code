import { afterEach, describe, expect, it } from 'vitest';

import { dataUrl, mp4Video, ONE_PIXEL_PNG_BASE64 } from '#/fixtures/media';
import { acceptanceProblems } from '#/model/acceptance/check';
import { createFakeModel, type FakeModel, type FakeModelOptions } from '#/model/fake-model';
import { call, reply, say, think, thinkRedacted, thinkSigned } from '#/model/steps';

const models: FakeModel[] = [];

afterEach(async () => {
  await Promise.all(models.splice(0).map((model) => model.close()));
});

function fakeModel(options: FakeModelOptions = {}): FakeModel {
  const model = createFakeModel(options);
  models.push(model);
  return model;
}

function post(model: FakeModel, path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return model.fetch(`http://testkit.invalid${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
}

const OBJECT = { type: 'object', properties: {} };

function chatTool(name: string, parameters?: unknown): Record<string, unknown> {
  return { type: 'function', function: { name, ...(parameters === undefined ? {} : { parameters }) } };
}

function kimiParameters(property: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { tools: [chatTool('Probe', { type: 'object', properties: { value: property }, ...extra })], messages: [{ role: 'user', content: 'hi' }] };
}

const USER = { role: 'user', content: 'hi' };

const ANTHROPIC_TOOLS = [{ name: 'Bash', input_schema: OBJECT }];

function videoMessage(seconds: number): Record<string, unknown> {
  return { role: 'user', content: [{ type: 'video_url', video_url: { url: dataUrl('video/mp4', mp4Video(seconds)) } }] };
}

describe('Kimi requests', () => {
  it.each([
    ['a tool name that starts with a digit', { tools: [chatTool('1tool', OBJECT)], messages: [USER] }, /^tools\[0\] has the name "1tool", which Kimi rejects/],
    ['parameters whose root is a union without an object type', { tools: [chatTool('Probe', { anyOf: [OBJECT] })], messages: [USER] }, /root is not an object schema, which Kimi rejects/],
    ['parameters whose root wraps an object in allOf without a root type', { tools: [chatTool('Probe', { allOf: [OBJECT] })], messages: [USER] }, /root is not an object schema, which Kimi rejects/],
    ['a type array', kimiParameters({ type: ['string', 'null'] }), /parameters at properties\.value: type is the array \["string","null"\], which .+ does not allow, although Kimi accepts it$/],
    ['an enum without a type', kimiParameters({ enum: ['auto'] }), /parameters at properties\.value: enum \["auto"\] has no type, which Kimi rejects/],
    ['an enum that mixes strings and numbers', kimiParameters({ type: 'string', enum: ['auto', 0] }), /enum \["auto",0\] mixes strings and numbers/],
    ['an enum holding a boolean next to a string', kimiParameters({ type: 'string', enum: ['auto', true] }), /holds a value that is neither a string nor a number/],
    ['a list for the parameters', { tools: [chatTool('Probe', [])], messages: [USER] }, /has the parameters \[\], which are no schema, and Kimi rejects them$/],
    ['an enum that contradicts its type', kimiParameters({ type: 'object', enum: ['circle'] }), /enum \["circle"\] does not match type "object"/],
    ['a required name that properties does not define', kimiParameters({ type: 'string' }, { required: ['missing'] }), /required names "missing", which properties does not define/],
    ['a property whose schema is a boolean', kimiParameters({ anyOf: [{ type: 'object', properties: { evidence: true } }] }), /parameters at properties\.value\.anyOf\.properties: the schema of property "evidence" is true, not an object, which Kimi rejects/],
    ['a reference to nothing', kimiParameters({ $ref: '#/$defs/missing' }), /parameters at properties\.value\.\$ref: \$ref "#\/\$defs\/missing" points to nothing, which Kimi rejects/],
    ['an image URL that is neither data nor an uploaded file', { messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'file:///tmp/a.png' } }] }] }, /has the image URL "file:\/\/\/tmp\/a\.png", which Kimi rejects/],
    ['an image URL on the web', { messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://example.com/a.png' } }] }] }, /has the image URL "https:\/\/example\.com\/a\.png", which Kimi rejects/],
    ['an inline SVG image', { messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: dataUrl('image/svg+xml', Buffer.from('<svg/>')) } }] }] }, /has the image URL "data:image\/svg\+xml;base64,PHN2Zy8\+", whose data Kimi rejects: unsupported image format/],
    ['more than 500 seconds of video over all messages', { messages: [videoMessage(300), videoMessage(201)] }, /^the videos of the request last 501 seconds together, which Kimi rejects/],
    ['a dynamic tool message with content', { messages: [USER, { role: 'system', content: 'Loaded.', tools: [chatTool('Load', OBJECT)] }] }, /carries content next to its tool declarations/],
    ['unloading a tool nothing declares', { messages: [USER, { role: 'system', unload_tools: ['Ghost'] }] }, /unloads tool "Ghost", which no earlier part of the request declares/],
    ['a tool declared twice', { tools: [chatTool('Read', OBJECT)], messages: [USER, { role: 'system', tools: [chatTool('Read', OBJECT)] }] }, /declares tool "Read" while tools\[0\] still declares it/],
    ['empty user content', { messages: [{ role: 'user', content: '' }] }, /^messages\[0\] \(user\) has no content/],
    ['an empty content array', { messages: [{ role: 'user', content: [] }] }, /^messages\[0\] \(user\) has no content/],
    ['an empty text part', { messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }, { type: 'text', text: '' }] }] }, /^messages\[0\] \(user\) content\[1\] is an empty text part/],
    ['an assistant message with nothing in it', { messages: [USER, { role: 'assistant' }] }, /^messages\[1\] \(assistant\) has no content/],
  ])('rejects %s', (_case, body, problem) => {
    expect(acceptanceProblems('openai', body, { dialect: 'kimi' })).toEqual([expect.stringMatching(problem)]);
  });

  it('accepts what the Kimi rules allow', () => {
    const body = {
      tools: [
        { type: 'builtin_function', function: { name: '$web_search' } },
        chatTool('RootUnion', {
          type: 'object',
          properties: { a: { type: 'integer', enum: [1, 2] }, b: { type: 'string' } },
          anyOf: [{ required: ['a'] }, { type: 'string', anyOf: [{ minLength: 1 }] }],
        }),
        chatTool('TypedEnums', { type: 'object', properties: { a: { type: 'boolean', enum: [true] }, b: { anyOf: [{ type: 'string', enum: ['auto'] }, { type: 'null', enum: [null] }] } } }),
        chatTool('Recursive', { type: 'object', properties: { child: { $ref: '#' } }, required: ['child'] }),
      ],
      messages: [
        USER,
        { role: 'system', tools: [chatTool('Load', OBJECT)] },
        { role: 'assistant', content: '', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'Load', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'call_1', content: 'loaded' },
        { role: 'assistant', content: '', reasoning_content: 'Thinking it over' },
        { role: 'system', unload_tools: ['Load'] },
        { role: 'system', tools: [chatTool('Load', OBJECT), chatTool('Large', { type: 'object', description: '-'.repeat(165_000) })] },
        { role: 'user', content: [{ type: 'image_url', image_url: { url: 'ms://file-1' } }, { type: 'image_url', image_url: { url: `data:image/png;base64,${ONE_PIXEL_PNG_BASE64}` } }] },
        videoMessage(250),
        videoMessage(250),
      ],
    };
    expect(acceptanceProblems('openai', body, { dialect: 'kimi' })).toEqual([]);
  });

  it('applies the Kimi rules to a request with dynamic tool messages even without the Kimi metadata', () => {
    expect(acceptanceProblems('openai', { messages: [USER, { role: 'system', content: 'tools', tools: [chatTool('Load', OBJECT)] }] })).toEqual([
      expect.stringMatching(/carries content next to its tool declarations/),
    ]);
  });
});

describe('OpenAI chat requests', () => {
  it.each([
    ['a tool name with a dot', { tools: [chatTool('docs.search', OBJECT)], messages: [USER] }, /has the name "docs\.search", which OpenAI rejects/],
    ['a tool name longer than 64 characters', { tools: [chatTool('t'.repeat(65), OBJECT)], messages: [USER] }, /which OpenAI rejects: tool names must match/],
    ['parameters whose root is a union', { tools: [chatTool('Probe', { anyOf: [OBJECT] })], messages: [USER] }, /root is not \{ "type": "object" \}, which an OpenAI-compatible service rejects/],
    ['an image URL that points to a file uploaded to Kimi', { messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'ms://file-1' } }] }] }, /has the image URL "ms:\/\/file-1", which an OpenAI-compatible service rejects/],
    ['an assistant message with null content and no tool calls', { messages: [USER, { role: 'assistant', content: null }] }, /has neither content nor tool_calls/],
  ])('rejects %s', (_case, body, problem) => {
    expect(acceptanceProblems('openai', body, { checkFileReferences: true })).toEqual([expect.stringMatching(problem)]);
  });

  it('accepts custom tools, a tool without parameters, call-only assistants and content Kimi would reject', () => {
    const body = {
      tools: [chatTool('NoArgs'), { type: 'custom', custom: { name: 'code exec', format: { type: 'text' } } }],
      messages: [
        { role: 'user', content: '  ' },
        { role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://example.com/a.png' } }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] },
        { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'NoArgs', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'call_1', content: '' },
        { role: 'assistant', content: null, function_call: { name: 'NoArgs', arguments: '{}' } },
        { role: 'function', name: 'NoArgs', content: 'done' },
      ],
    };
    expect(acceptanceProblems('openai', body)).toEqual([]);
  });
});

describe('OpenAI Responses requests', () => {
  it.each([
    ['an empty call_id', '', /input\[0\] \(function_call_output\) has call_id "", which OpenAI rejects: it must be 1 to 64 characters/],
    ['a call_id longer than 64 characters', 'c'.repeat(65), /must be 1 to 64 characters/],
  ])('rejects a function_call_output with %s', (_case, id, problem) => {
    expect(acceptanceProblems('openai-responses', { input: [{ type: 'function_call_output', call_id: id, output: 'done' }] })).toEqual([expect.stringMatching(problem)]);
  });

  it('accepts a call_id of 64 characters', () => {
    expect(acceptanceProblems('openai-responses', { input: [{ type: 'function_call_output', call_id: 'c'.repeat(64), output: 'done' }] })).toEqual([]);
  });
});

describe('Anthropic requests', () => {
  const tool = { name: 'Bash', input_schema: OBJECT };
  const image = (mediaType: string) => ({ type: 'image', source: { type: 'base64', media_type: mediaType, data: ONE_PIXEL_PNG_BASE64 } });
  const text = (value: string, cached = false) => ({ type: 'text', text: value, ...(cached ? { cache_control: { type: 'ephemeral' } } : {}) });

  it.each([
    ['a tool name with a space', { tools: [{ ...tool, name: 'run bash' }], messages: [USER] }, /has the name "run bash", which Anthropic rejects/],
    ['an input_schema whose root is not an object', { tools: [{ ...tool, input_schema: { type: 'string' } }], messages: [USER] }, /root is not \{ "type": "object" \}, which Anthropic rejects/],
    ['an input_schema with oneOf next to its object type', { tools: [{ ...tool, input_schema: { ...OBJECT, oneOf: [{ required: ['a'] }] } }], messages: [USER] }, /"Bash" has oneOf at the root of its input_schema, which Anthropic rejects/],
    ['a tool_use input that is an array', { messages: [USER, { role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'Bash', input: [] }] }] }, /has a tool_use input that is not an object, which Anthropic rejects: got \[\]/],
    ['a thinking block in a user message', { messages: [{ role: 'user', content: [{ type: 'thinking', thinking: 'Plan', signature: 's' }] }] }, /is a thinking block outside an assistant message/],
    ['a cache breakpoint on a thinking block', { messages: [USER, { role: 'assistant', content: [{ type: 'thinking', thinking: 'Plan', signature: 's', cache_control: { type: 'ephemeral' } }] }] }, /sets cache_control on a thinking block/],
    ['a tool_use id with a colon', { messages: [USER, { role: 'assistant', content: [{ type: 'tool_use', id: 'functions.Bash:0', name: 'Bash', input: {} }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'ok' }] }] }, /has tool_use id "functions\.Bash:0", which Anthropic rejects/],
    ['a tool_use_id with a dot', { messages: [USER, { role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'Bash', input: {} }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call.1', content: 'ok' }] }] }, /has tool_use_id "call\.1", which Anthropic rejects/],
    ['an image URL that is not a web URL', { messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'url', url: 'blobref:image/png;1' } }] }] }, /has the image URL "blobref:image\/png;1", which Anthropic rejects/],
    ['a whitespace-only text block', { messages: [{ role: 'user', content: [text('hi'), text(' \n')] }] }, /^messages\[0\] \(user\) content\[1\] is a text block without non-whitespace text/],
    ['five cache breakpoints', { system: [text('system', true)], tools: [{ ...tool, cache_control: { type: 'ephemeral' } }], messages: [{ role: 'user', content: [text('a', true), text('b', true), text('c', true)] }] }, /sets cache_control on 5 blocks, which Anthropic rejects: at most 4/],
  ])('rejects %s', (_case, body, problem) => {
    expect(acceptanceProblems('anthropic', body)).toEqual([expect.stringMatching(problem)]);
  });

  it('accepts server tools without an input_schema and four cache breakpoints next to null cache_control fields', () => {
    const body = {
      system: [text('system', true)],
      tools: [{ type: 'web_search_20250305', name: 'web_search' }, { ...tool, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: [text('a', true), text('b', true), { ...text('c'), cache_control: null }, image('image/png')] }],
    };
    expect(acceptanceProblems('anthropic', body)).toEqual([]);
  });

  it('refuses images Claude cannot read, which other services with this protocol may accept', async () => {
    const model = fakeModel();
    model.script(say('ok'));
    const ask = (name: string, mediaType: string) => post(model, '/v1/messages', { model: name, max_tokens: 10, messages: [{ role: 'user', content: [image(mediaType)] }] });
    for (const [mediaType, message] of [['image/heic', 'media_type: Input should be'], ['image/jpeg', 'Image does not match the provided media type image/jpeg']] as const) {
      const refused = await ask('claude-sonnet-5', mediaType);
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({ error: { message: expect.stringContaining(message) } });
    }
    expect((await ask('kimi-k3', 'image/heic')).status).toBe(200);
  });

  it.each([
    ['claude-opus-5-5', 128_000],
    ['claude-haiku-5-5', 128_000],
    ['anthropic/claude-sonnet-4.6', 128_000],
    ['claude-haiku-4-5-20251001', 64_000],
  ])('refuses more output tokens than %s can write', async (name, limit) => {
    const model = fakeModel();
    model.script(say('ok'));
    const ask = (max_tokens: number) => post(model, '/v1/messages', { model: name, max_tokens, messages: [USER] });
    const refused = await ask(limit + 1);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: { message: expect.stringContaining(`max_tokens: ${limit + 1} > ${limit}`) } });
    expect((await ask(limit)).status).toBe(200);
  });
});

describe('Google requests', () => {
  it.each([
    ['a function name with a space', { name: 'run bash' }, /has the name "run bash", which Gemini rejects/],
    ['both parameters and parametersJsonSchema', { name: 'Bash', parameters: OBJECT, parametersJsonSchema: OBJECT }, /"Bash" sets both parameters and parametersJsonSchema, which Gemini rejects/],
  ])('rejects a declaration with %s', (_case, declaration, problem) => {
    expect(acceptanceProblems('google', { tools: [{ functionDeclarations: [declaration] }], contents: [] })).toEqual([expect.stringMatching(problem)]);
  });

  it.each([
    ['a file URI that is not a web URL', [{ role: 'user', parts: [{ fileData: { mimeType: 'image/png', fileUri: 'blobref:image/png;1' } }] }], /has the file URI "blobref:image\/png;1", which Gemini rejects/],
    ['a content without parts', [{ role: 'user', parts: [{ text: 'hi' }] }, { role: 'model', parts: [] }], /^contents\[1\] \(model\) has no parts, which Gemini rejects$/],
    ['a function call that follows a model turn', [{ role: 'user', parts: [{ text: 'hi' }] }, { role: 'model', parts: [{ text: 'Let me look.' }] }, { role: 'model', parts: [{ functionCall: { name: 'Bash', args: {} } }] }], /^contents\[2\] \(model\) calls functions without following a user turn/],
  ])('rejects %s', (_case, contents, problem) => {
    expect(acceptanceProblems('google', { contents })).toEqual([expect.stringMatching(problem)]);
  });

  it('refuses trailing text after a function response where Gemini rejects the shape, and accepts it split or before', async () => {
    const toolResult = { functionResponse: { id: 'c1', name: 'Bash', response: { output: 'ok' } } };
    const call = { role: 'model', parts: [{ functionCall: { id: 'c1', name: 'Bash', args: {} }, thoughtSignature: 'sig' }] };
    const opening = { role: 'user', parts: [{ text: 'Run Bash.' }] };
    const send = async (
      userParts: unknown[][],
    ): Promise<{ status: number; message: unknown; problems: readonly string[] }> => {
      const model = fakeModel();
      model.script(say('ok'));
      const contents = [opening, call, ...userParts.map((parts) => ({ role: 'user', parts }))];
      const res = await post(model, '/v1beta/models/gemini-4-neon:generateContent', {
        tools: [{ functionDeclarations: [{ name: 'Bash', parametersJsonSchema: OBJECT }] }],
        contents,
      });
      const body = (await res.json()) as { error?: { message?: unknown } };
      return { status: res.status, message: body.error?.message, problems: model.problems() };
    };
    expect(await send([[toolResult, { text: 'reminder' }]])).toEqual({
      status: 400,
      message: 'Requests ending with a model turn are not supported.',
      problems: [expect.stringContaining('ends with text after its function responses, which Gemini rejects')],
    });
    expect(await send([[toolResult], [{ text: 'reminder' }]])).toEqual({ status: 200, message: undefined, problems: [] });
    expect(await send([[{ text: 'reminder' }, toolResult]])).toEqual({ status: 200, message: undefined, problems: [] });
  });

  it('keeps pairing and name rejections visible alongside trailing text and checks the observed model only', async () => {
    const toolResult = { functionResponse: { id: 'c1', name: 'Bash', response: { output: 'ok' } } };
    const call = { role: 'model', parts: [{ functionCall: { id: 'c1', name: 'Bash', args: {} }, thoughtSignature: 'sig' }] };
    const opening = { role: 'user', parts: [{ text: 'Run Bash.' }] };
    const send = async (name: string, middle: unknown[], tail: unknown[]): Promise<{ status: number; problems: readonly string[] }> => {
      const model = fakeModel();
      model.script(say('ok'));
      const contents = [opening, call, ...middle, { role: 'user', parts: tail }];
      const { status } = await post(model, `/v1beta/models/${name}:generateContent`, {
        tools: [{ functionDeclarations: [{ name: 'Bash', parametersJsonSchema: OBJECT }] }],
        contents,
      });
      return { status, problems: model.problems() };
    };
    expect(await send('gemini-4-neon', [], [{ ...toolResult, functionResponse: { ...toolResult.functionResponse, name: 'Read' } }, { text: 'reminder' }])).toEqual({
      status: 400,
      problems: expect.arrayContaining([expect.stringContaining('under the name "Read"'), expect.stringContaining('ends with text after its function responses')]),
    });
    expect(await send('gemini-4-neon', [{ role: 'user', parts: [{ text: 'steer' }] }], [toolResult, { text: 'reminder' }])).toEqual({
      status: 400,
      problems: expect.arrayContaining([expect.stringContaining('answers function calls without following the turn that makes them'), expect.stringContaining('ends with text after its function responses')]),
    });
    expect(await send('gemini-3.7-flash', [], [toolResult, { text: 'reminder' }])).toEqual({ status: 200, problems: [] });
    expect(acceptanceProblems('google', { contents: [opening, call, { parts: [toolResult, { text: 'reminder' }] }] }, { model: 'gemini-4-neon' })).toEqual([
      expect.stringContaining('ends with text after its function responses, which Gemini rejects'),
    ]);
    expect(acceptanceProblems('google', { contents: [opening, call, { role: 'user', parts: [toolResult] }, { role: 'user', parts: [{ text: 'reminder' }] }] }, { model: 'gemini-4-neon' })).toEqual([]);
  });

  it('accepts dots and colons in function names and a null parameters field next to parametersJsonSchema', () => {
    expect(acceptanceProblems('google', { tools: [{ functionDeclarations: [{ name: 'mcp:docs.search', parameters: null, parametersJsonSchema: OBJECT }] }], contents: [] })).toEqual([]);
  });
});

describe('what the fake model returned', () => {
  const KIMI_METADATA = { 'X-Msh-Client-Metadata': JSON.stringify({ agent_role: 'main' }) };

  const rejected = { model: 'testkit-model', tools: [chatTool('docs.search', OBJECT)], messages: [USER] };

  it('reports a request the real provider would reject through verify()', async () => {
    const model = fakeModel();
    model.script(say('ok'));
    await post(model, '/v1/chat/completions', rejected);
    expect(() => model.verify()).toThrow(/request #0 \(main\): tools\[0\] has the name "docs\.search", which OpenAI rejects/);
  });

  it('skips the provider checks when checkRequests is false', async () => {
    const model = fakeModel({ checkRequests: false });
    model.script(say('ok'));
    await post(model, '/v1/chat/completions', rejected);
    expect(() => model.verify()).not.toThrow();
  });

  it('returns OpenAI tool call extension fields and requires the next request to the same model to send them back', async () => {
    const extensions = { extra_content: { google: { thought_signature: 'c2ln' } } };
    const model = fakeModel();
    model.script(reply(call('Bash', {}, { id: 'call_1', invalid: true, extensions })), say('done'), say('again'));
    const first = await (await post(model, '/v1/chat/completions', { model: 'testkit-model', tools: [chatTool('Bash', OBJECT)], messages: [USER] })).json() as { choices: [{ message: { tool_calls: Record<string, unknown>[] } }] };
    const returned = first.choices[0].message.tool_calls[0]!;
    expect(returned).toMatchObject({ id: 'call_1', ...extensions });
    const history = (toolCall: Record<string, unknown>) => ({
      model: 'testkit-model',
      tools: [chatTool('Bash', OBJECT)],
      messages: [USER, { role: 'assistant', content: null, tool_calls: [toolCall] }, { role: 'tool', tool_call_id: 'call_1', content: 'ok' }],
    });
    await post(model, '/v1/chat/completions', history(returned));
    await post(model, '/v1/chat/completions', history({ id: 'call_1', type: 'function', function: returned['function'] }));
    expect(model.problems()).toEqual([
      expect.stringMatching(/^request #2 \(main\): messages\[1\]\.tool_calls\[0\] "call_1" does not send back the extension fields extra_content/),
    ]);
  });

  it('keeps what each model returned under a reused call id and stops checking an id one model returned twice', async () => {
    const model = fakeModel();
    const returnedBy = (name: string) => ({ model: name, tools: [chatTool('Bash', OBJECT)], messages: [USER] });
    const replayTo = (name: string, extensions: Record<string, unknown>) => ({
      ...returnedBy(name),
      messages: [USER, { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'Bash', arguments: '{}' }, ...extensions }] }, { role: 'tool', tool_call_id: 'call_1', content: 'ok' }],
    });
    model.script(
      reply(call('Bash', {}, { id: 'call_1', invalid: true, extensions: { state: 'a' } })),
      reply(call('Bash', {}, { id: 'call_1', invalid: true, extensions: { state: 'b' } })),
      say('a again'),
      reply(call('Bash', {}, { id: 'call_1', invalid: true, extensions: { state: 'b2' } })),
      say('b again'),
    );
    await post(model, '/v1/chat/completions', returnedBy('model-a'));
    await post(model, '/v1/chat/completions', returnedBy('model-b'));
    await post(model, '/v1/chat/completions', replayTo('model-a', {}));
    await post(model, '/v1/chat/completions', returnedBy('model-b'));
    await post(model, '/v1/chat/completions', replayTo('model-b', { state: 'b' }));
    expect(model.problems()).toEqual([
      expect.stringMatching(/^request #2 \(main\): messages\[1\]\.tool_calls\[0\] "call_1" does not send back the extension fields state/),
    ]);
  });

  it('requires the text of a signed Anthropic thinking block back unchanged', async () => {
    const model = fakeModel();
    model.script(thinkSigned('Plan it.\n', 'signature-1', say('first')), say('second'), say('third'));
    const ask = { model: 'testkit-model', max_tokens: 10, tools: ANTHROPIC_TOOLS, messages: [USER] };
    await post(model, '/v1/messages', ask);
    const replay = (thinking: string) => ({
      ...ask,
      messages: [USER, { role: 'assistant', content: [{ type: 'thinking', thinking, signature: 'signature-1' }, { type: 'text', text: 'first' }] }, { role: 'user', content: 'next' }],
    });
    await post(model, '/v1/messages', replay('Plan it.\n'));
    await post(model, '/v1/messages', replay('Plan it.'));
    expect(model.problems()).toEqual([
      expect.stringMatching(/^request #2 \(main\): messages\[1\] \(assistant\) content\[0\] changes the text of a thinking block the model returned/),
    ]);
  });

  it('requires the thoughtSignature of a Google function call back', async () => {
    const model = fakeModel();
    model.script(reply(call('Bash', {}, { id: 'call_1', invalid: true, extras: { thought_signature_b64: 'c2ln' } })), say('done'), say('again'));
    const tools = [{ functionDeclarations: [{ name: 'Bash', parametersJsonSchema: OBJECT }] }];
    const path = '/v1beta/models/gemini-3.7-flash:generateContent';
    await post(model, path, { tools, contents: [{ role: 'user', parts: [{ text: 'hi' }] }] });
    const replay = (signature: Record<string, string>) => ({
      tools,
      contents: [
        { role: 'user', parts: [{ text: 'hi' }] },
        { role: 'model', parts: [{ functionCall: { id: 'call_1', name: 'Bash', args: {} }, ...signature }] },
        { role: 'user', parts: [{ functionResponse: { id: 'call_1', name: 'Bash', response: { output: 'ok' } } }] },
      ],
    });
    await post(model, path, replay({ thoughtSignature: 'c2ln' }));
    await post(model, path, replay({}));
    expect(model.problems()).toEqual([
      expect.stringMatching(/^request #2 \(main\): contents\[1\]\.parts\[0\] replays function call "call_1" of the current turn without a thoughtSignature, which Gemini 3 and later reject/),
    ]);
  });

  it('checks the thoughtSignature only on the first function call of each step in the current turn', async () => {
    const model = fakeModel();
    const signed = { invalid: true, extras: { thought_signature_b64: 'c2ln' } } as const;
    model.script(reply(call('Bash', {}, { ...signed, id: 'call_1' }), call('Bash', {}, { ...signed, id: 'call_2' })), say('done'), say('again'));
    const tools = [{ functionDeclarations: [{ name: 'Bash', parametersJsonSchema: OBJECT }] }];
    const path = '/v1beta/models/gemini-3.7-flash:generateContent';
    const calls = { role: 'model', parts: [{ functionCall: { id: 'call_1', name: 'Bash', args: {} }, thoughtSignature: 'c2ln' }, { functionCall: { id: 'call_2', name: 'Bash', args: {} } }] };
    const results = { role: 'user', parts: ['call_1', 'call_2'].map((id) => ({ functionResponse: { id, name: 'Bash', response: { output: 'ok' } } })) };
    await post(model, path, { tools, contents: [{ role: 'user', parts: [{ text: 'hi' }] }] });
    await post(model, path, { tools, contents: [{ role: 'user', parts: [{ text: 'hi' }] }, calls, results] });
    const unsigned = { ...calls, parts: calls.parts.map(({ functionCall }) => ({ functionCall })) };
    await post(model, path, {
      tools,
      contents: [{ role: 'user', parts: [{ text: 'hi' }] }, unsigned, results, { role: 'model', parts: [{ text: 'done' }] }, { role: 'user', parts: [{ text: 'next' }] }],
    });
    expect(model.problems()).toEqual([]);
  });

  it('checks the replay only against the model that returned it', async () => {
    const model = fakeModel();
    model.script(thinkSigned('Plan it.', 'signature-1', say('first')), say('second'));
    await post(model, '/v1/messages', { model: 'model-a', max_tokens: 10, tools: ANTHROPIC_TOOLS, messages: [USER] });
    await post(model, '/v1/messages', {
      model: 'model-b',
      max_tokens: 10,
      tools: ANTHROPIC_TOOLS,
      messages: [USER, { role: 'assistant', content: [{ type: 'thinking', thinking: 'Rewritten', signature: 'signature-1' }, { type: 'text', text: 'first' }] }, { role: 'user', content: 'next' }],
    });
    expect(model.problems()).toEqual([]);
  });

  it('keeps Kimi metadata requests on the Kimi rules', async () => {
    const model = fakeModel();
    model.script(say('ok'));
    await post(model, '/v1/chat/completions', { model: 'testkit-model', tools: [chatTool('docs.search', OBJECT)], messages: [USER] }, KIMI_METADATA);
    expect(model.problems()).toEqual([expect.stringMatching(/^request #0 \(main\): tools\[0\] has the name "docs\.search", which Kimi rejects/)]);
  });

  it('reports a tool call sent back to Kimi without its reasoning_content while thinking is on', async () => {
    const problems = async (reasoning: Record<string, unknown>, options: Record<string, unknown> = {}): Promise<readonly string[]> => {
      const model = fakeModel();
      model.script(think('Plan it.', call('Bash', {}, { id: 'call_1', invalid: true })), say('done'));
      await post(model, '/v1/chat/completions', { model: 'kimi-test', messages: [USER] }, KIMI_METADATA);
      const calls = [{ id: 'call_1', type: 'function', function: { name: 'Bash', arguments: '{}' } }];
      const messages = [USER, { role: 'assistant', content: '', tool_calls: calls, ...reasoning }, { role: 'tool', tool_call_id: 'call_1', content: 'ok' }];
      expect((await post(model, '/v1/chat/completions', { model: 'kimi-test', messages, ...options }, KIMI_METADATA)).status).toBe(200);
      return model.problems();
    };
    expect(await problems({})).toEqual([expect.stringMatching(/drops the reasoning_content the model returned with its tool calls; Kimi asks for it/)]);
    expect(await problems({ reasoning_content: 'Plan it.' })).toEqual([]);
    expect(await problems({}, { thinking: { type: 'disabled' } })).toEqual([]);
  });

  it('answers a Kimi request with blank text or with empty content next to loaded tools, and still reports it', async () => {
    const calls = [{ id: 'call_1', type: 'function', function: { name: 'Bash', arguments: '{}' } }];
    const problems = async (...messages: Record<string, unknown>[]): Promise<readonly string[]> => {
      const model = fakeModel({ checkMessages: false });
      model.script(say('ok'));
      expect((await post(model, '/v1/chat/completions', { model: 'kimi-test', messages: [USER, ...messages] }, KIMI_METADATA)).status).toBe(200);
      return model.problems();
    };
    const blank = [expect.stringMatching(/carries blank text; Kimi takes it, but the product drops or replaces blank text/)];
    expect(await problems({ role: 'user', content: [{ type: 'text', text: 'hi' }, { type: 'text', text: ' \n' }] })).toEqual(blank);
    expect(await problems({ role: 'system', content: ' ' })).toEqual(blank);
    expect(await problems({ role: 'assistant', content: '', tool_calls: calls }, { role: 'tool', tool_call_id: 'call_1', content: '' })).toEqual(blank);
    expect(await problems({ role: 'assistant', content: '\n', tool_calls: calls }, { role: 'tool', tool_call_id: 'call_1', content: 'ok' })).toEqual([]);
    expect(await problems({ role: 'system', content: '', tools: [chatTool('Lookup', OBJECT)] })).toEqual([expect.stringMatching(/carries empty content next to its tool declarations; Kimi takes it, but its documentation asks to leave content out/)]);
    expect(await problems({ role: 'system', tools: [chatTool('Lookup', OBJECT)] })).toEqual([]);
  });

  it('refuses a file Kimi never received, and counts the seconds of an uploaded video', async () => {
    const model = fakeModel({ checkFileReferences: true });
    model.script(say('ok'));
    const ask = async (type: string, id: string): Promise<number> =>
      (await post(model, '/v1/chat/completions', { model: 'kimi-test', messages: [{ role: 'user', content: [{ type, [type]: { url: `ms://${id}` } }] }] }, KIMI_METADATA)).status;
    const upload = async (seconds: number): Promise<string> => {
      const form = new FormData();
      form.set('purpose', 'video');
      form.set('file', new Blob([mp4Video(seconds)], { type: 'video/mp4' }), 'clip.mp4');
      const stored = await model.fetch('http://testkit.invalid/v1/files', { method: 'POST', body: form });
      return ((await stored.json()) as { id: string }).id;
    };
    expect(await ask('image_url', 'file-gone')).toBe(404);
    expect(await ask('video_url', await upload(501))).toBe(400);
    expect(await ask('video_url', await upload(500))).toBe(200);
  });

  describe('Anthropic thinking', () => {
    const ask = { model: 'claude-test', max_tokens: 10, tools: ANTHROPIC_TOOLS, messages: [USER] };
    const signed = { type: 'thinking', thinking: 'Plan it.', signature: 'signature-1' };
    const redacted = { type: 'redacted_thinking', data: 'sealed-1' };
    const toolUse = { type: 'tool_use', id: 'call_1', name: 'Bash', input: {} };
    const result = { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'ok' }] };
    const continued = (...content: unknown[]) => ({ ...ask, messages: [USER, { role: 'assistant', content }, result] });

    async function afterThinking(body: unknown): Promise<{ status: number; message: string | undefined }> {
      const model = fakeModel();
      model.script(thinkSigned('Plan it.', 'signature-1', thinkRedacted('sealed-1', call('Bash', {}, { id: 'call_1', invalid: true }))), say('done'));
      await post(model, '/v1/messages', ask);
      const response = await post(model, '/v1/messages', body);
      const answer = (await response.json()) as { error?: { message: string } };
      expect(model.problems()).toHaveLength(response.status === 200 ? 0 : 1);
      return { status: response.status, message: answer.error?.message };
    }

    it.each([
      ['a dropped redacted block', continued(signed, toolUse)],
      ['blocks in another order', continued(redacted, signed, toolUse)],
      ['a redacted block with other data', continued(signed, { ...redacted, data: 'sealed-2' }, toolUse)],
    ])('refuses %s in the latest assistant message', async (_case, body) => {
      expect(await afterThinking(body)).toEqual({ status: 400, message: expect.stringMatching(/^messages\.1\.content\.0: `thinking` or `redacted_thinking` blocks in the latest assistant message cannot be modified/) });
    });

    it('refuses a thinking block without a signature sent to a Claude model', async () => {
      expect(await afterThinking(continued({ type: 'thinking', thinking: 'Plan it.' }, toolUse))).toEqual({ status: 400, message: 'messages.1.content.0.thinking.signature: Field required' });
    });

    it('refuses redacted data sent back as the signature of a thinking block, also in an older message', async () => {
      const older = { ...ask, messages: [USER, { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'sealed-1' }, toolUse] }, result, { role: 'assistant', content: [{ type: 'text', text: 'done' }] }, { role: 'user', content: 'next' }] };
      expect(await afterThinking(older)).toEqual({ status: 400, message: 'messages.1.content.0: Invalid `signature` in `thinking` block' });
    });

    it.each([
      ['the whole run', continued(signed, redacted, toolUse)],
      ['part of the run in an older message', { ...ask, messages: [USER, { role: 'assistant', content: [signed, toolUse] }, result, { role: 'assistant', content: [{ type: 'text', text: 'done' }] }, { role: 'user', content: 'next' }] }],
      ['an unsigned block sent to a model that is not Claude', { ...continued({ type: 'thinking', thinking: 'Plan it.' }, toolUse), model: 'kimi-test' }],
    ])('accepts %s', async (_case, body) => {
      expect(await afterThinking(body)).toEqual({ status: 200, message: undefined });
    });
  });

  it('refuses an image next to its function response on Gemini 3, and accepts it nested or on Gemini 2', async () => {
    const image = { inlineData: { mimeType: 'image/png', data: 'AAAA' } };
    const shown: string[][] = [];
    const send = async (name: string, parts: unknown[]): Promise<number> => {
      const model = fakeModel();
      model.script(say('ok'));
      const contents = [{ role: 'user', parts: [{ text: 'look' }] }, { role: 'model', parts: [{ functionCall: { id: 'f1', name: 'Bash', args: {} }, thoughtSignature: 'c2ln' }] }, { role: 'user', parts }];
      const { status } = await post(model, `/v1beta/models/${name}:generateContent`, { tools: [{ functionDeclarations: [{ name: 'Bash', parametersJsonSchema: OBJECT }] }], contents });
      shown.push(model.request(0).view.messages.at(-1)!.parts.map((part) => part.type));
      return status;
    };
    const answered = { id: 'f1', name: 'Bash', response: { output: 'ok' } };
    expect(await send('gemini-3.7-flash', [{ functionResponse: answered }, image])).toBe(400);
    expect(await send('gemini-3.7-flash', [{ functionResponse: { ...answered, parts: [image] } }])).toBe(200);
    expect(await send('gemini-2.5-pro', [{ functionResponse: answered }, image])).toBe(200);
    expect(shown).toEqual([['text', 'image'], ['text', 'image'], ['text', 'image']]);
  });
});

describe('requests checked by meaning', () => {
  const CLAUDE = { model: 'claude-opus-5-6', max_tokens: 10, tools: ANTHROPIC_TOOLS };
  const signed = { type: 'thinking', thinking: 'Plan it.', signature: 'signature-1' };
  const toolUse = { type: 'tool_use', id: 'call_1', name: 'Bash', input: {} };
  const answered = { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'ok' }] };

  async function claudeAnswer(change: Record<string, unknown>, messages?: unknown[]): Promise<string | undefined> {
    const model = fakeModel({ checkPromptCache: false });
    model.script(thinkSigned('Plan it.', 'signature-1', call('Bash', {}, { id: 'call_1', invalid: true })), say('done'));
    await post(model, '/v1/messages', { ...CLAUDE, system: 'Be brief.', messages: [USER] });
    const response = await post(model, '/v1/messages', { ...CLAUDE, system: 'Be brief.', messages: messages ?? [USER, { role: 'assistant', content: [signed, toolUse] }, answered], ...change });
    const { error } = (await response.json()) as { error?: { message: string } };
    expect(model.problems()).toHaveLength(error === undefined ? 0 : 1);
    return error?.message;
  }

  it('accepts the thinking of a Claude model with the same prefix, whatever its cache markers', async () => {
    expect(await claudeAnswer({})).toBeUndefined();
    expect(await claudeAnswer({ system: [{ type: 'text', text: 'Be brief.', cache_control: { type: 'ephemeral' } }] })).toBeUndefined();
  });

  it.each([
    ['the system prompt', { system: 'Be long.' }, undefined],
    ['the tools', { tools: [...ANTHROPIC_TOOLS, { name: 'Read', input_schema: OBJECT }] }, undefined],
    ['an earlier message', {}, [{ role: 'user', content: 'hello' }, { role: 'assistant', content: [signed, toolUse] }, answered]],
  ])('refuses thinking once %s changed, and only on models that check it', async (_case, change, messages) => {
    expect(await claudeAnswer(change, messages)).toMatch(/^messages\.1\.content\.0: Invalid `signature` in `thinking` block\. The block is bound to a different conversation/);
    const older = fakeModel({ checkPromptCache: false });
    older.script(thinkSigned('Plan it.', 'signature-1', call('Bash', {}, { id: 'call_1', invalid: true })), say('done'));
    await post(older, '/v1/messages', { ...CLAUDE, model: 'claude-opus-5-5', system: 'Be brief.', messages: [USER] });
    const response = await post(older, '/v1/messages', { ...CLAUDE, model: 'claude-opus-5-5', system: 'Be brief.', messages: messages ?? [USER, { role: 'assistant', content: [signed, toolUse] }, answered], ...change });
    expect(response.status).toBe(200);
  });

  it('refuses thinking that moved behind its tool call', async () => {
    expect(await claudeAnswer({}, [USER, { role: 'assistant', content: [toolUse, signed] }, answered])).toMatch(/cannot be modified/);
  });

  it('reports thinking left out while the tool loop goes on, and accepts it left out of an older turn', async () => {
    const model = fakeModel();
    model.script(thinkSigned('Plan it.', 'signature-1', call('Bash', {}, { id: 'call_1', invalid: true })), say('done'), say('again'));
    const bare = [USER, { role: 'assistant', content: [toolUse] }, answered];
    await post(model, '/v1/messages', { ...CLAUDE, messages: [USER] });
    expect((await post(model, '/v1/messages', { ...CLAUDE, messages: bare })).status).toBe(200);
    expect(model.problems()).toEqual([expect.stringMatching(/drops the thinking blocks the model returned/)]);
    await post(model, '/v1/messages', { ...CLAUDE, messages: [...bare, { role: 'assistant', content: 'done' }, { role: 'user', content: 'next' }] });
    expect(model.problems()).toHaveLength(1);
  });

  it.each([
    ['a repeated tool name', { tools: [...ANTHROPIC_TOOLS, ...ANTHROPIC_TOOLS] }, /declared twice/],
    ['an image over plain HTTP', { messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'url', url: 'http://example.com/a.png' } }] }] }, /it only fetches HTTPS URLs/],
    ['an image without data', { messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: '' } }] }] }, /image without data/],
    ['a message without content', { messages: [{ role: 'user', content: [] }] }, /has no content/],
  ])('refuses %s sent to Anthropic', (_case, change, problem) => {
    expect(acceptanceProblems('anthropic', { ...CLAUDE, messages: [USER], ...change })).toEqual([expect.stringMatching(problem)]);
  });

  it.each([
    ['claude-opus-5-6', { thinking: { type: 'enabled', budget_tokens: 1024 } }, 400],
    ['claude-opus-5-6', { thinking: { type: 'disabled' } }, 400],
    ['claude-haiku-4-5', { thinking: { type: 'adaptive' } }, 400],
    ['claude-haiku-4-5', { thinking: { type: 'enabled', budget_tokens: 1024 } }, 200],
    ['claude-sonnet-5', { messages: [USER, { role: 'assistant', content: 'Sure' }] }, 400],
    ['claude-haiku-4-5', { messages: [USER, { role: 'assistant', content: 'Sure' }] }, 200],
  ])('answers %s with the settings %j by status %i', async (model, change, status) => {
    const fake = fakeModel();
    fake.script(say('ok'));
    expect((await post(fake, '/v1/messages', { ...CLAUDE, model, messages: [USER], ...change })).status).toBe(status);
  });

  describe('Gemini', () => {
    const tools = [{ functionDeclarations: [{ name: 'Bash', parametersJsonSchema: OBJECT }] }];
    const ask = { role: 'user', parts: [{ text: 'look' }] };
    const calling = { role: 'model', parts: [{ functionCall: { id: 'f1', name: 'Bash', args: {} } }] };
    const placeholder = { role: 'model', parts: [{ ...calling.parts[0], thoughtSignature: 'skip_thought_signature_validator' }] };
    const response = { functionResponse: { id: 'f1', name: 'Bash', response: { output: 'ok' } } };
    const image = (mimeType: string) => ({ inlineData: { mimeType, data: 'AAAA' } });
    const signedChatCall = call('Bash', {}, { id: 'f1', extensions: { extra_content: { google: { thought_signature: 'c2ln' } } } });

    it.each([
      { extra_content: { google: { thought_signature: 'c2ln' } } },
      { provider_specific_fields: { thought_signature: 'c2ln' } },
    ])('requires the signature returned through OpenAI chat in %j when the same call resumes on Gemini', async (extensions) => {
      const model = fakeModel();
      const name = 'gemini-3-pro-preview';
      model.script(call('Bash', {}, { id: 'f1', extensions }), say('done'));
      const first = await post(model, '/v1/chat/completions', { model: name, tools: [chatTool('Bash', OBJECT)], messages: [{ role: 'user', content: 'look' }] });
      expect(await first.json()).toMatchObject({ choices: [{ message: { tool_calls: [{ id: 'f1', ...extensions }] } }] });

      const resume = (thoughtSignature?: string) => post(model, `/v1beta/models/${name}:generateContent`, {
        tools,
        contents: [ask, { role: 'model', parts: [{ ...calling.parts[0], thoughtSignature }] }, { role: 'user', parts: [response] }],
      });
      expect((await resume()).status).toBe(400);
      expect((await resume('b3RoZXI=')).status).toBe(400);
      expect((await resume('c2ln')).status).toBe(200);
      expect(model.problems()).toEqual([expect.stringContaining('without a thoughtSignature'), expect.stringContaining('with another thoughtSignature')]);
    });

    it('ignores OpenAI extensions that the native Gemini reply never sent', async () => {
      const model = fakeModel();
      const path = '/v1beta/models/gemini-3-pro-preview:generateContent';
      model.script(signedChatCall, say('done'));
      await post(model, path, { tools, contents: [ask] });
      expect((await post(model, path, { tools, contents: [ask, calling, { role: 'user', parts: [response] }] })).status).toBe(200);
      model.verify();
    });

    async function reuseChatCallId(later: ReturnType<typeof call>) {
      const model = fakeModel();
      const name = 'gemini-3-pro-preview';
      const path = `/v1beta/models/${name}:generateContent`;
      model.script(signedChatCall, say('done'), later, say('done again'));
      await post(model, '/v1/chat/completions', { model: name, tools: [chatTool('Bash', OBJECT)], messages: [{ role: 'user', content: 'look' }] });
      const result = { role: 'user', parts: [response] };
      const history = [ask, { role: 'model', parts: [{ ...calling.parts[0], thoughtSignature: 'c2ln' }] }, result];
      expect((await post(model, path, { tools, contents: history })).status).toBe(200);
      const next = [...history, { role: 'model', parts: [{ text: 'done' }] }, { role: 'user', parts: [{ text: 'again' }] }];
      const native = await post(model, path, { tools, contents: next });
      const { candidates } = await native.json() as { candidates: [{ content: typeof calling }] };
      const replay = (content: typeof calling) => post(model, path, { tools, contents: [...next, content, result] });
      return { model, returned: candidates[0].content, replay };
    }

    it('accepts an unsigned native reply that reuses a signed chat call ID', async () => {
      const { model, returned, replay } = await reuseChatCallId(signedChatCall);
      expect(returned).toEqual(calling);
      expect((await replay(returned)).status).toBe(200);
      model.verify();
    });

    it('still requires a signature when both replies with a reused call ID were signed', async () => {
      const later = call('Bash', {}, { id: 'f1', extras: { thought_signature_b64: 'bmV4dA==' } });
      const { model, returned, replay } = await reuseChatCallId(later);
      expect(returned.parts[0]).toMatchObject({ thoughtSignature: 'bmV4dA==' });
      expect((await replay(calling)).status).toBe(400);
      expect((await replay(returned)).status).toBe(200);
      expect(model.problems()).toEqual([expect.stringContaining('without a thoughtSignature')]);
    });

    it.each([
      ['a function call without a signature on Gemini 2.5', 'gemini-2.5-pro', [ask, calling, { role: 'user', parts: [response] }], 200, 0],
      ['a function call without a signature on Gemini 3', 'gemini-3-flash-preview', [ask, calling, { role: 'user', parts: [response] }], 400, 1],
      ['the documented placeholder signature', 'gemini-3-flash-preview', [ask, placeholder, { role: 'user', parts: [response] }], 200, 0],
      ['a request that starts with a function call', 'gemini-3-flash-preview', [placeholder, { role: 'user', parts: [response] }], 200, 0],
      ['a response under another function name', 'gemini-2.5-pro', [ask, calling, { role: 'user', parts: [{ functionResponse: { ...response.functionResponse, name: 'Read' } }] }], 200, 1],
      ['an image before its response', 'gemini-3-flash-preview', [ask, placeholder, { role: 'user', parts: [image('image/png'), response] }], 400, 1],
      ['an image behind a text after its response', 'gemini-3-flash-preview', [ask, placeholder, { role: 'user', parts: [response, { text: 'see' }, image('image/webp')] }], 400, 1],
      ['a GIF inside a response', 'gemini-3-flash-preview', [ask, placeholder, { role: 'user', parts: [{ functionResponse: { ...response.functionResponse, parts: [image('image/gif')] } }] }], 400, 1],
    ])('treats %s as the service does', async (_case, name, contents, status, problems) => {
      const model = fakeModel();
      model.script(say('ok'));
      expect((await post(model, `/v1beta/models/${name}:generateContent`, { tools, contents })).status).toBe(status);
      expect(model.problems().filter((problem) => !problem.includes(' messages['))).toHaveLength(problems);
    });

    it('refuses responses that come after another user turn', async () => {
      const model = fakeModel();
      const late = await post(model, '/v1beta/models/gemini-2.5-pro:generateContent', { tools, contents: [ask, calling, ask, { role: 'user', parts: [response] }] });
      expect(late.status).toBe(400);
      expect(((await late.json()) as { error: { message: string } }).error.message).toBe('Please ensure that function response turn comes immediately after a function call turn.');
    });
  });

  it('refuses a Kimi video on the web, and reports reasoning that came back changed', async () => {
    expect(acceptanceProblems('openai', { messages: [{ role: 'user', content: [{ type: 'video_url', video_url: { url: 'https://example.com/a.mp4' } }] }] }, { dialect: 'kimi', checkFileReferences: true })).toEqual([expect.stringMatching(/which Kimi rejects as unsupported/)]);
    const model = fakeModel();
    const headers = { 'x-msh-client-metadata': '{}' };
    const body = { model: 'kimi-k3', tools: [chatTool('Bash', OBJECT)] };
    model.script(think('Plan it.', call('Bash', {}, { id: 'call_1', invalid: true })), say('done'));
    await post(model, '/v1/chat/completions', { ...body, messages: [USER] }, headers);
    const assistant = { role: 'assistant', content: '', reasoning_content: 'Another plan.', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'Bash', arguments: '{}' } }] };
    expect((await post(model, '/v1/chat/completions', { ...body, messages: [USER, assistant, { role: 'tool', tool_call_id: 'call_1', content: 'ok' }] }, headers)).status).toBe(200);
    expect(model.problems()).toEqual([expect.stringMatching(/sends back the reasoning_content "Another plan\."/)]);
  });
});

describe('refusing requests', () => {
  const good = { model: 'testkit-model', messages: [USER], tools: [chatTool('Bash', OBJECT)] };
  const bad = { ...good, tools: [chatTool('docs.search', OBJECT)] };

  it('answers every request that carries the bad content with 400 and keeps the scripted step for the first good one', async () => {
    const model = fakeModel();
    model.script(say('answer'));
    expect((await post(model, '/v1/chat/completions', bad)).status).toBe(400);
    expect((await post(model, '/v1/chat/completions', bad)).status).toBe(400);
    const accepted = await post(model, '/v1/chat/completions', good);
    expect(accepted.status).toBe(200);
    expect(await accepted.text()).toContain('answer');
    expect(model.requests().map((request) => request.state)).toEqual(['failed', 'failed', 'finished']);
    expect(model.promptCache().map((entry) => entry.rejected)).toEqual([true, true, false]);
    expect(model.problems()).toHaveLength(2);
  });

  it.each([
    ['openai', '/v1/chat/completions', bad, { error: { type: 'invalid_request_error' } }],
    ['anthropic', '/v1/messages', { model: 'claude-test', messages: [USER], tools: [{ name: 'a b', input_schema: OBJECT }] }, { type: 'error', error: { type: 'invalid_request_error' } }],
    ['google', '/v1beta/models/gemini-test:generateContent', { contents: [{ role: 'user', parts: [{ text: 'hi' }] }], tools: [{ functionDeclarations: [{ name: 'a b' }] }] }, { error: { code: 400, status: 'INVALID_ARGUMENT' } }],
  ])('refuses in the error shape of the %s protocol', async (_protocol, path, body, shape) => {
    const model = fakeModel();
    const response = await post(model, path, body);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject(shape);
  });

  it('refuseWhile() refuses each matching request without a problem and without using a step', async () => {
    const model = fakeModel();
    model.refuseWhile('the service cannot decode the image', (request) => request.firstUserText.includes('bad'), { message: 'Could not process image' });
    model.script(say('answer'));
    const asked = (content: string) => ({ ...good, messages: [{ role: 'user', content }] });
    for (const _attempt of [1, 2]) {
      const refused = await post(model, '/v1/chat/completions', asked('bad'));
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({ error: { message: 'Could not process image' } });
    }
    expect((await post(model, '/v1/chat/completions', asked('fine'))).status).toBe(200);
    model.verify();
  });

  it('verify() fails when refuseWhile() never refused a request', () => {
    const model = fakeModel();
    model.refuseWhile('a bad image', () => true, { message: 'Could not process image' });
    expect(() => model.verify()).toThrow(/refuseWhile\("a bad image"\) never refused a request/);
  });
});
