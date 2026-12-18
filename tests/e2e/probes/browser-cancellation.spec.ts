import { gate, TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import { createFakeModel, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { expect, test } from '@playwright/test';

import { browse, checkBrowserToolResults } from '../support/browser';

async function rejectControl(model: FakeModel): Promise<void> {
  const step = browse('browser.activate_tab');
  const part = step.parts.find(item => item.type === 'call');
  if (!part) throw new Error('Expected the browser call');
  const { name, args } = part.call;
  const id = model.callId(0, 0);
  model.script(step, say('You acknowledged the sync.'));
  const user = { role: 'user', content: 'Go on with the desk.' };
  const assistant = { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] };
  const tool = { role: 'tool', tool_call_id: id, content: 'ok: false\noperation: browser.activate_tab\nerror:\n  code: BROWSER_UNAVAILABLE' };
  for (const messages of [[user], [user, assistant, tool]]) {
    const body = JSON.stringify({ model: 'testkit-model', messages, tools: [{ type: 'function', function: { name, parameters: { type: 'object' } } }] });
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
      head: status => { expect(status).toBe(200); },
      write: () => undefined,
      end: () => undefined,
      disconnect: () => undefined,
      resetConnection: () => undefined,
    });
  }
}

test('a browser failure waits for the active action to unwind before cleanup, preserving the tool error', async () => {
  const model = createFakeModel();
  const entered = gate();
  const release = gate();
  const order: string[] = [];
  try {
    const run = checkBrowserToolResults(model, TIMEOUTS.server, async () => {
      entered.open();
      await release.wait();
      order.push('action finished');
      throw new Error('secondary error');
    }).finally(() => { order.push('cleanup'); });
    const rejected = expect(run).rejects.toThrow('browser.activate_tab → BROWSER_UNAVAILABLE');
    await entered.wait();
    await rejectControl(model);
    release.open();
    await rejected;
    expect(order).toEqual(['action finished', 'cleanup']);
    model.verify();
  } finally {
    release.open();
    await model.close();
  }
});

test('after a tool error the scenario cannot send another prompt, write a file or release a hold', async () => {
  const model = createFakeModel();
  const effects: string[] = [];
  const blocked: unknown[] = [];
  const context = {
    product: { send: async (message: string) => { effects.push(message); } },
    workspace: { write: async () => { effects.push('file'); } },
    site: { release: () => { effects.push('released'); } },
    model,
  };
  const entered = gate();
  const release = gate();
  try {
    const run = checkBrowserToolResults(model, TIMEOUTS.server, async scope => {
      const { product, workspace, site, model: user } = scope.context(context);
      const send = product.send;
      const hold = user.hold('later');
      entered.open();
      await release.wait();
      for (const action of [() => send('And now?'), () => workspace.write(), () => site.release(), () => hold.release(), () => { user.script(say('Still fine.')); }]) {
        try {
          await Promise.resolve().then(action);
        } catch (cause) {
          blocked.push(cause);
        }
      }
    });
    const rejected = expect(run).rejects.toThrow('browser.activate_tab → BROWSER_UNAVAILABLE');
    await entered.wait();
    await rejectControl(model);
    release.open();
    await rejected;
    expect(effects).toEqual([]);
    expect(blocked).toHaveLength(5);
    expect(new Set(blocked).size).toBe(1);
    expect(model.hold('later').isSettled).toBe(false);
    expect(model.requests()).toHaveLength(2);
    model.verify();
  } finally {
    release.open();
    await model.close();
  }
});

test('a browser error interrupts a hold that can no longer be reached, before teardown closes the model', async () => {
  const model = createFakeModel();
  const entered = gate();
  const order: string[] = [];
  try {
    const run = checkBrowserToolResults(model, TIMEOUTS.server, async scope => {
      const { model: user } = scope.context({ model });
      const pending = user.hold('unreachable').reached();
      entered.open();
      try {
        await pending;
      } finally {
        order.push('wait ended');
      }
    }).finally(() => { order.push('cleanup'); });
    const rejected = expect(run).rejects.toThrow('browser.activate_tab → BROWSER_UNAVAILABLE');
    await entered.wait();
    await rejectControl(model);
    await rejected;
    expect(order).toEqual(['wait ended', 'cleanup']);
    model.verify();
  } finally {
    await model.close();
  }
});

test('ordinary assertion failures still reach the caller intact', async () => {
  const model = createFakeModel();
  const failure = new Error('wrong dialog owner');
  try {
    await expect(checkBrowserToolResults(model, TIMEOUTS.server, async () => { throw failure; })).rejects.toBe(failure);
    model.verify();
  } finally {
    await model.close();
  }
});

test('cleanup waits for a sibling write even when a cancelled model wait already ended the body', async () => {
  const model = createFakeModel();
  const writing = gate();
  const finish = gate();
  const unwound = gate();
  const order: string[] = [];
  try {
    const run = checkBrowserToolResults(model, TIMEOUTS.server, async scope => {
      const context = scope.context({
        model,
        workspace: { write: async () => {
          writing.open();
          await finish.wait();
          order.push('write finished');
        } },
      });
      try {
        await Promise.all([context.workspace.write(), context.model.hold('later').reached()]);
      } finally {
        unwound.open();
      }
    }).finally(() => { order.push('cleanup'); });
    const rejected = expect(run).rejects.toThrow('browser.activate_tab → BROWSER_UNAVAILABLE');
    await writing.wait();
    await rejectControl(model);
    await unwound.wait();
    finish.open();
    await rejected;
    expect(order).toEqual(['write finished', 'cleanup']);
    model.verify();
  } finally {
    finish.open();
    await model.close();
  }
});

test('an unresponsive body cannot mask the browser error or resume sending after the cleanup deadline', async () => {
  const model = createFakeModel();
  const entered = gate();
  const release = gate();
  const finished = gate();
  const sent: string[] = [];
  try {
    const run = checkBrowserToolResults(model, TIMEOUTS.server, async scope => {
      const { send } = scope.context({ send: (text: string) => sent.push(text) });
      entered.open();
      try {
        await release.wait();
        send('too late');
      } finally {
        finished.open();
      }
    }, 0);
    const rejected = expect(run).rejects.toThrow(/BROWSER_UNAVAILABLE[\s\S]*did not finish before cleanup/);
    await entered.wait();
    await rejectControl(model);
    await rejected;
    release.open();
    await finished.wait();
    expect(sent).toEqual([]);
    model.verify();
  } finally {
    release.open();
    await model.close();
  }
});
