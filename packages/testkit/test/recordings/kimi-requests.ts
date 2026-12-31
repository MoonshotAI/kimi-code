import { ONE_PIXEL_PNG_BASE64 } from '#/fixtures/media';

type Json = Record<string, unknown>;

export interface KimiRequest {
  readonly name: string;
  readonly body: Json;
}

const HI = { role: 'user', content: 'Say hi.' };
const READ = tool('Read', object({ path: { type: 'string' } }, { required: ['path'] }));
const SELECT = tool('select_tools', object({ names: { type: 'array', items: { type: 'string' } } }, { required: ['names'] }));

const PICTURES = {
  png: ONE_PIXEL_PNG_BASE64,
  damaged: `${ONE_PIXEL_PNG_BASE64.slice(0, 60)}${'A'.repeat(20)}${ONE_PIXEL_PNG_BASE64.slice(80)}`,
  tiff: 'SUkqAAgAAAAAAAAA',
  svg: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>').toString('base64'),
  text: Buffer.from('not an image').toString('base64'),
  jpeg: '/9j/4AAQSkZJRgABAQAASABIAAD/wAARCAAQABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9sAQwATExMTExMgExMgLSAgIC09LS0tLT1NPT09PT1NXU1NTU1NTV1dXV1dXV1dcHBwcHBwg4ODg4OTk5OTk5OTk5OT/9sAQwEXGBglIyVAIyNAmWhVaJmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZmZ/90ABAAB/9oADAMBAAIRAxEAPwDLooorlPeP/9k=',
  gif: 'R0lGODdhEAAQAJEAAAAAAMgeHv///wAAACH5BAQAAAAALAAAAAAQABAAAAIOjI+py+0Po5y02ouzPgUAOw==',
  webp: 'UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA',
  bmp: 'Qk06AAAAAAAAADYAAAAoAAAAAQAAAAEAAAABABgAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAHh7IAA==',
  heic: 'AAAAJGZ0eXBoZWljAAAAAG1pZjFNaVBybWlhZk1pSEJoZWljAAABhm1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAHBpY3QAAAAAAAAAAAAAAAAAAAAAJGRpbmYAAAAcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAAADnBpdG0AAAAAAAEAAAAjaWluZgAAAAAAAQAAABVpbmZlAgAAAAABAABodmMxAAAAAOZpcHJwAAAAxWlwY28AAAATY29scm5jbHgAAgACAAaAAAAADGNsbGkAywBAAAAAFGlzcGUAAAAAAAAAEAAAABAAAAAJaXJvdAAAAAAQcGl4aQAAAAADCAgIAAAAcWh2Y0MBA3AAAACwAAAAAAAe8AD8/fj4AAALA6AAAQAXQAEMAf//A3AAAAMAsAAAAwAAAwAecCShAAEAI0IBAQNwAAADALAAAAMAAAMAHqAUIEHAkwziHuRZVNwICBgCogABAAlEAcBhcshEU2QAAAAZaXBtYQAAAAAAAAABAAEGgQIDBYaEAAAAHmlsb2MAAAAARAAAAQABAAAAAQAAAboAAAA+AAAAAW1kYXQAAAAAAAAATgAAADooAa+i+kaBfP/9iT//8cfsvuY59V/+o58j2L8v98RPdMsmf6Ag+cI52SAQ12G/yrQIvYV+CtwhJsiu',
};

/** Only the service can tell that it cannot decode this one, so a test has to script the refusal with `refuseWhile`. */
export const DAMAGED_PICTURE = 'a PNG that cannot be decoded';

/**
 * Requests that are right or wrong in one place each. `kimi-verdicts-2026-12-31.json` holds what the real service answers to every one of them,
 * the same for k3.2-flash and k3.1-pro. A rule of the fake model about Kimi belongs here, in every place of the request where it may hold.
 */
export const KIMI_REQUESTS: readonly KimiRequest[] = [
  request('a question', { messages: [HI] }),
  request('an empty list of tools', { messages: [HI], tools: [] }),

  ...definition('a schema of an object', object({ value: { type: 'string' } })),
  ...definition('no parameters', undefined),
  ...definition('an empty schema', {}),
  ...definition('a schema without a type at the root', { properties: { value: { type: 'string' } } }),
  ...definition('a schema of an array', { type: 'array', items: { type: 'string' } }),
  ...definition('a property that is a boolean', object({ value: true })),
  ...definition('null for the parameters', null),
  ...definition('a list for the parameters', []),
  ...definition('a boolean for the parameters', true),
  ...definition('a nested property that is a boolean', object({ value: { anyOf: [{ type: 'object', properties: { evidence: true } }] } })),
  ...definition('a property without a type', object({ value: { description: 'Anything.' } })),
  ...definition('a list of types', object({ value: { type: ['string', 'null'] } })),
  ...definition('an enum of strings without a type', object({ value: { enum: ['auto', 'none'] } })),
  ...definition('an enum of booleans without a type', object({ value: { enum: [true] } })),
  ...definition('an enum of strings and null without a type', object({ value: { enum: ['auto', null] } })),
  ...definition('an enum of strings and numbers without a type', object({ value: { enum: ['auto', 0] } })),
  ...definition('a constant without a type', object({ value: { const: 'auto' } })),
  ...definition('items without a type', object({ value: { items: { type: 'string' } } })),
  ...definition('properties without a type', object({ value: { properties: { page: { type: 'string' } } } })),
  ...definition('an enum of strings and numbers with a type', object({ value: { type: 'string', enum: ['auto', 0] } })),
  ...definition('an enum of strings and null with a type', object({ value: { type: 'string', enum: ['auto', null] } })),
  ...definition('an enum of booleans with a type', object({ value: { type: 'boolean', enum: [true] } })),
  ...definition('an enum of null with a type', object({ value: { anyOf: [{ type: 'string', enum: ['auto'] }, { type: 'null', enum: [null] }] } })),
  ...definition('an enum of objects with a type', object({ value: { type: 'object', enum: [{ mode: 'fast' }] } })),
  ...definition('an enum that contradicts its type', object({ value: { type: 'object', enum: ['circle'] } })),
  ...definition('a required name that is no property', object({ value: { type: 'string' } }, { required: ['missing'] })),
  ...definition('a reference to nothing', object({ value: { $ref: '#/$defs/missing' } })),
  ...definition('a reference to a definition', object({ value: { $ref: '#/$defs/node' } }, { $defs: { node: { type: 'object', properties: { next: { $ref: '#/$defs/node' } } } } })),
  ...definition('a reference to the root', object({ value: { $ref: '#' } })),
  ...definition('a reference to a property', object({ value: { $ref: '#/properties/other' }, other: { type: 'string' } })),
  ...definition('a reference into definitions', object({ value: { $ref: '#/definitions/node' } }, { definitions: { node: { type: 'string' } } })),
  ...definition('a schema of 119 KB', sized(119_000)),
  ...definition('a schema of 121 KB', sized(121_000)),
  ...definition('a name that starts with an underscore', object(), '_compare'),
  ...definition('a name of 128 letters', object(), 'c'.repeat(128)),
  ...definition('a name of 129 letters', object(), 'c'.repeat(129)),
  ...definition('a name that starts with a digit', object(), '1compare'),
  ...definition('a name with a dot', object(), 'docs.search'),
  request('the same tool twice', { messages: [HI], tools: [READ, READ] }),
  request('the same tool in the list and in a message', loaded([{ role: 'system', tools: [tool('compare', object())] }], [tool('compare', object())])),
  request('the same tool in two messages', loaded([{ role: 'system', tools: [tool('compare', object())] }, { role: 'system', tools: [tool('compare', object())] }])),
  request('a tool loaded, unloaded and loaded again', loaded([{ role: 'system', tools: [tool('compare', object())] }, { role: 'system', unload_tools: ['compare'] }, { role: 'system', tools: [tool('compare', object())] }])),
  request('unloading a tool nobody loaded', loaded([{ role: 'system', unload_tools: ['ghost'] }])),
  request('text next to loaded tools', loaded([{ role: 'system', content: 'New tools.', tools: [tool('compare', object())] }])),
  request('empty text next to loaded tools', loaded([{ role: 'system', content: '', tools: [tool('compare', object())] }])),

  ...['user', 'system'].flatMap((role) => contents().map(([what, content]) => request(`a ${role} message with ${what}`, { messages: [HI, { role: 'assistant', content: 'Hi.' }, { role, content }, ...(role === 'user' ? [] : [HI])] }))),
  ...contents().map(([what, content]) => request(`a tool result with ${what}`, { tools: [READ], messages: [HI, called('Read:0'), { role: 'tool', tool_call_id: 'Read:0', content }] })),
  ...contents().map(([what, content]) => request(`an answer with ${what}`, { messages: [HI, { role: 'assistant', content }, HI] })),
  request('an answer of thinking only', { messages: [HI, { role: 'assistant', content: '', reasoning_content: 'Let me think.' }, HI] }),
  request('an empty text part next to a tool call', { tools: [READ], messages: [HI, { ...called('Read:0'), content: [{ type: 'text', text: '' }] }, result('Read:0')] }),

  request('a tool call and its result', { tools: [READ], messages: [HI, called('Read:0'), result('Read:0')] }),
  request('a tool call without its thinking', { tools: [READ], messages: [HI, { ...called('Read:0'), reasoning_content: undefined }, result('Read:0')] }),
  request('a tool call without a result', { tools: [READ], messages: [HI, called('Read:0'), HI] }),
  request('a result for a call nobody made', { tools: [READ], messages: [HI, result('Read:0')] }),
  request('two results for one call', { tools: [READ], messages: [HI, called('Read:0'), result('Read:0'), result('Read:0')] }),
  request('a second result for a call of an earlier turn', { tools: [READ], messages: [HI, called('Read:0'), result('Read:0'), { role: 'assistant', content: 'Hi.' }, HI, result('Read:0')] }),
  request('a call ID used again in the next turn', { tools: [READ], messages: [HI, called('Read:0'), result('Read:0'), called('Read:0'), result('Read:0')] }),
  request('a call of a tool nobody offered', { messages: [HI, called('Gone:0', 'Gone'), result('Gone:0')] }),
  request('a call without a tool name', { messages: [HI, called('call:0', ''), result('call:0')] }),

  request('a PNG', { messages: [image(`data:image/png;base64,${PICTURES.png}`)] }),
  request(DAMAGED_PICTURE, { messages: [image(`data:image/png;base64,${PICTURES.damaged}`)] }),
  request('a PNG called JPEG', { messages: [image(`data:image/jpeg;base64,${PICTURES.png}`)] }),
  request('a JPEG', { messages: [image(`data:image/jpeg;base64,${PICTURES.jpeg}`)] }),
  request('a GIF', { messages: [image(`data:image/gif;base64,${PICTURES.gif}`)] }),
  request('a WebP', { messages: [image(`data:image/webp;base64,${PICTURES.webp}`)] }),
  request('a BMP', { messages: [image(`data:image/bmp;base64,${PICTURES.bmp}`)] }),
  request('a HEIC', { messages: [image(`data:image/heic;base64,${PICTURES.heic}`)] }),
  request('an SVG', { messages: [image(`data:image/svg+xml;base64,${PICTURES.svg}`)] }),
  request('a TIFF', { messages: [image(`data:image/tiff;base64,${PICTURES.tiff}`)] }),
  request('a TIFF called PNG', { messages: [image(`data:image/png;base64,${PICTURES.tiff}`)] }),
  request('text called PNG', { messages: [image(`data:image/png;base64,${PICTURES.text}`)] }),
  request('an image without data', { messages: [image('data:image/png;base64,')] }),
  request('an image that is not base64', { messages: [image('data:image/png;base64,iVBO*w0K')] }),
  request('an image with line breaks in its base64', { messages: [image(`data:image/png;base64,${PICTURES.png.replaceAll(/.{60}/g, '$&\n')}`)] }),
  request('an image with spaces in its base64', { messages: [image(`data:image/png;base64,${PICTURES.png.replaceAll(/.{60}/g, '$& ')}`)] }),
  request('an image without the padding of its base64', { messages: [image(`data:image/bmp;base64,${PICTURES.bmp.replace(/=+$/, '')}`)] }),
  request('an image on the web', { messages: [image('https://example.com/a.png')] }),
  request('an image on the disk', { messages: [image('file:///tmp/a.png')] }),
  request('an image nobody uploaded', { messages: [image('ms://file_00000000000000000000000000')] }),
  request('a video on the web', { messages: [media('video_url', 'https://example.com/a.mp4')] }),
  request('a video without data', { messages: [media('video_url', 'data:video/mp4;base64,')] }),
  request('a video nobody uploaded', { messages: [media('video_url', 'ms://file_00000000000000000000000000')] }),
];

function request(name: string, body: Json): KimiRequest {
  return { name, body };
}

function definition(what: string, parameters: unknown, name = 'compare'): KimiRequest[] {
  return [
    request(`${what}, in the list of tools`, { messages: [HI], tools: [READ, tool(name, parameters)] }),
    request(`${what}, loaded in a message`, loaded([{ role: 'system', tools: [tool(name, parameters)] }])),
  ];
}

function loaded(messages: readonly Json[], tools: readonly Json[] = []): Json {
  const call = { ...called('select_tools:0', 'select_tools'), content: '' };
  return { tools: [SELECT, ...tools], messages: [HI, call, result('select_tools:0'), ...messages] };
}

function contents(): [what: string, content: unknown][] {
  return [
    ['no content', undefined],
    ['empty content', ''],
    ['blank content', ' '],
    ['an empty list of parts', []],
    ['an empty text part', [{ type: 'text', text: 'Hello' }, { type: 'text', text: '' }]],
    ['a blank text part', [{ type: 'text', text: 'Hello' }, { type: 'text', text: ' ' }]],
    ['a text part without text', [{ type: 'text', text: 'Hello' }, { type: 'text' }]],
    ['a text part whose text is null', [{ type: 'text', text: 'Hello' }, { type: 'text', text: null }]],
  ];
}

function tool(name: string, parameters: unknown): Json {
  return { type: 'function', function: { name, description: 'A tool.', ...(parameters === undefined ? {} : { parameters }) } };
}

function object(properties: Json = {}, more: Json = {}): Json {
  return { type: 'object', properties, ...more };
}

/** A run of dashes costs few tokens. */
function sized(bytes: number): Json {
  const empty = object({ value: { type: 'string', description: '' } });
  return object({ value: { type: 'string', description: '-'.repeat(bytes - JSON.stringify(empty).length) } });
}

function called(id: string, name = 'Read'): Json {
  return { role: 'assistant', content: '', reasoning_content: 'Let me look.', tool_calls: [{ id, type: 'function', function: { name, arguments: '{}' } }] };
}

function result(id: string): Json {
  return { role: 'tool', tool_call_id: id, content: 'Done.' };
}

function image(url: string): Json {
  return media('image_url', url);
}

function media(type: 'image_url' | 'video_url', url: string): Json {
  return { role: 'user', content: [{ type: 'text', text: 'What is this? One word.' }, { type, [type]: { url } }] };
}
