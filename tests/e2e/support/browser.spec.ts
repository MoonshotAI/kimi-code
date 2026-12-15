import { call, createFakeModel, say, type FakeModel, type ReplyStep } from '@moonshot-ai/testkit/model';
import { expect, test } from '@playwright/test';

import { browse, checkBrowserToolResults } from './browser';

async function withModel(run: (model: FakeModel) => Promise<void>): Promise<void> {
  const model = createFakeModel();
  try {
    await run(model);
    model.verify();
  } finally {
    await model.close();
  }
}

async function reportToolResult(model: FakeModel, step: ReplyStep, output: string): Promise<void> {
  const part = step.parts.find((item) => item.type === 'call');
  if (part === undefined) throw new Error('The scripted reply must call a tool.');
  const { name, args } = part.call;
  const id = model.callId(0, 0);
  model.script(step, say('Done.'));
  const user = { role: 'user', content: 'Click the button.' };
  const assistant = { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] };
  const tool = { role: 'tool', tool_call_id: id, content: output };
  for (const messages of [[user], [user, assistant, tool]]) {
    const body = JSON.stringify({
      model: 'testkit-model',
      messages,
      tools: [{ type: 'function', function: { name, parameters: { type: 'object' } } }],
    });
    await model.serve({
      method: 'POST',
      path: '/v1/chat/completions',
      headers: { 'content-type': 'application/json' },
      body,
      bytes: Buffer.from(body),
    }, {
      headSent: false,
      gone: false,
      goneSignal: new AbortController().signal,
      head: (status) => { expect(status).toBe(200); },
      write: () => undefined,
      end: () => undefined,
      disconnect: () => undefined,
      resetConnection: () => undefined,
    });
  }
}

const CLICK_FAILED = [
  'Wall time: 0.112 seconds',
  '<system>ERROR: Tool execution failed.</system>',
  'ok: false',
  'operation: page.element.click',
  'error:',
  '  code: PAGE_NOT_READY',
  '  message: Browser page changed before input could be sent.',
].join('\r\n');

test('reports an unexpected browser tool result with its operation and code', async () => {
  await withModel(async (model) => {
    const run = reportToolResult(model, browse('page.element.click'), CLICK_FAILED);
    await expect(checkBrowserToolResults(model, test.info().timeout, () => run)).rejects.toThrow('page.element.click → PAGE_NOT_READY');
    await run;
  });
});

test('reports a different code when a browser error is allowed', async () => {
  await withModel(async (model) => {
    const click = browse('page.element.click', {}, 'BROWSER_USER_TAKEOVER');
    const run = reportToolResult(model, click, CLICK_FAILED);
    await expect(checkBrowserToolResults(model, test.info().timeout, () => run)).rejects.toThrow('page.element.click → PAGE_NOT_READY');
    await run;
  });
});

test('continues the scenario when the tool returns the declared error', async () => {
  await withModel(async (model) => {
    const click = browse('page.element.click', {}, 'BROWSER_USER_TAKEOVER');
    await checkBrowserToolResults(model, test.info().timeout, () =>
      reportToolResult(model, click, CLICK_FAILED.replace('PAGE_NOT_READY', 'BROWSER_USER_TAKEOVER')));
  });
});

test('ignores output from a different tool that looks like a browser error', async () => {
  await withModel((model) =>
    checkBrowserToolResults(model, test.info().timeout, () => reportToolResult(model, call('read_file', {}), CLICK_FAILED)));
});
