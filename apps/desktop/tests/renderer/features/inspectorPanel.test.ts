// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RestFailureInfo, RestRequestInfo, RestResponseInfo } from '../../../src/renderer/core/contracts';
import {
  clearTrace,
  setDebugModeEnabled,
  traceClientEvent,
  traceKeyEvent,
  tracePaused,
  traceRestAbort,
  traceRestFailure,
  traceRestRequest,
  traceRestResponse,
  traceWsIn,
  traceWsOut,
} from '../../../src/renderer/client/lib/trace';
import InspectorPane from '../../../src/renderer/features/panel/InspectorPane.vue';
import { cleanup, containing, render, screen, settle, textOf, typeInto, within } from './helpers/dom';

vi.mock('../../../src/renderer/features/lib/shikiHighlighter', () => ({
  highlightBlocks: ({
    blocks,
    onChunk,
    onDone,
  }: {
    blocks: readonly { key: string; lines: readonly string[] }[];
    onChunk: (key: string, startLine: number, tokens: readonly (readonly { content: string }[])[]) => void;
    onDone?: () => void;
  }) => {
    for (const block of blocks) onChunk(block.key, 0, block.lines.map((content) => [{ content }]));
    onDone?.();
    return { cancel: () => {} };
  },
}));

const STARTED = new Date(2026, 10, 18, 9, 30, 0);
const time = (ms: number) => {
  const at = new Date(STARTED.getTime() + ms);
  const pad = (value: number, width = 2) => String(value).padStart(width, '0');
  return `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}.${pad(at.getMilliseconds(), 3)}`;
};

let copied: ReturnType<typeof vi.fn<(text: string) => Promise<boolean>>>;

const rowButtons = () => screen.queryAllByRole('button').filter(item => /^\d\d:\d\d:\d\d\.\d{3} /.test(textOf(item)));
const rows = () => rowButtons().map(item => textOf(item).slice('09:30:00.000 '.length));
const button = (name: string) => screen.getByRole('button', { name });
const row = (fragment: string) => rowButtons().find(item => textOf(item).includes(fragment))!;
const pairs = () => Object.fromEntries([...document.querySelectorAll('dt')].map(name => [textOf(name), textOf(name.nextElementSibling)]));
const shows = (text: string) => screen.queryByText(containing(text)) !== null;
const shownJson = () => JSON.parse(document.querySelector('.insp-detail .hl-code')!.textContent) as Record<string, unknown>;

async function arrive(): Promise<void> {
  await vi.advanceTimersByTimeAsync(300);
  await settle();
}

async function click(target: HTMLElement): Promise<void> {
  target.click();
  await settle();
}

async function pick(shown: string, option: string): Promise<void> {
  const select = screen.getAllByRole('combobox').find(item => textOf(item) === shown)!;
  await click(select);
  await click(within(screen.getByRole('listbox')).getByRole('option', { name: option }));
}

const url = (path: string) => `${location.origin}/api/v1${path}`;

function request(id: string, info: Partial<RestRequestInfo> = {}): void {
  traceRestRequest({ method: 'GET', path: '/sessions/s1/messages', url: url('/sessions/s1/messages'), requestId: id, ...info });
}

function response(id: string, info: Partial<RestResponseInfo> = {}): void {
  traceRestResponse({ method: 'GET', path: '/sessions/s1/messages', requestId: id, status: 200, statusText: 'OK', code: 0, msg: '', durationMs: 40, ...info });
}

function failure(id: string, info: Partial<RestFailureInfo> = {}): void {
  traceRestFailure({ method: 'GET', path: '/sessions/s1/messages', requestId: id, phase: 'fetch', durationMs: 40, error: new TypeError('Failed to fetch'), ...info });
}

function recordMorning(): void {
  request('r1');
  response('r1');
  request('r2', { method: 'POST', path: '/sessions/s2/prompts', url: url('/sessions/s2/prompts') });
  response('r2', { method: 'POST', path: '/sessions/s2/prompts', code: 40901, msg: 'session is busy' });
  traceWsOut({ type: 'subscribe', payload: { session_id: 's1' } });
  traceWsIn({ type: 'ping', payload: {} });
  traceWsIn({ type: 'item.delta', session_id: 's1', agent_id: 'main', payload: { text: 'Hel' } });
  traceWsIn({ type: 'task.list', session_id: 's2', agent_id: 'helper', tasks: [{}, {}] });
  traceClientEvent('theme changed');
  traceKeyEvent('prompt:failed', { sessionId: 's1' });
}

const MORNING = {
  sent: 'REST → GET /sessions/s1/messages',
  answered: 'REST ← GET /sessions/s1/messages 200 code=0 40ms',
  prompted: 'REST → POST /sessions/s2/prompts',
  refused: 'REST ← POST /sessions/s2/prompts 200 code=40901 "session is busy" 40ms',
  subscribed: 'WS → subscribe',
  ping: 'WS ← ping',
  delta: 'WS ← item.delta (s1) main',
  tasks: 'WS ← task.list (helper 2 running) helper',
  theme: 'APP · theme changed',
  failed: 'APP prompt:failed',
};

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(STARTED);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  copied = vi.fn(async (_text: string) => true);
  vi.stubGlobal('kimiDesktop', { writeClipboardText: copied });
  setDebugModeEnabled(true);
  render(InspectorPane);
  await settle();
});

afterEach(() => {
  cleanup();
  tracePaused.value = false;
  setDebugModeEnabled(false);
  clearTrace();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the list of requests and events', () => {
  it('starts recording when it opens and leaves out pings and streamed text', async () => {
    expect(shows('No entries yet')).toBe(true);
    recordMorning();
    await arrive();
    expect(rows()).toEqual([MORNING.sent, MORNING.answered, MORNING.prompted, MORNING.refused, MORNING.subscribed, MORNING.tasks, MORNING.theme, MORNING.failed]);
    expect(shows('8 / 10')).toBe(true);
  });

  it.each<[name: string, act: () => Promise<void>, expected: string[]]>([
    ['one source', () => pick('All sources', 'WebSocket'), [MORNING.subscribed, MORNING.tasks]],
    ['app events', () => pick('All sources', 'App'), [MORNING.theme, MORNING.failed]],
    ['one conversation', () => pick('All sessions', 's2'), [MORNING.prompted, MORNING.refused, MORNING.tasks]],
    ['the conversation a message was sent for', () => pick('All sessions', 's1'), [MORNING.sent, MORNING.answered, MORNING.subscribed, MORNING.failed]],
    ['one agent', () => pick('All agents', 'helper'), [MORNING.tasks]],
    ['errors', () => click(button('Errors only')), [MORNING.refused, MORNING.failed]],
  ])('narrows the list to %s', async (_name, act, expected) => {
    recordMorning();
    await arrive();
    await act();
    expect(rows()).toEqual(expected);
  });

  it.each([
    [' PROMPTS ', [MORNING.prompted, MORNING.refused]],
    ['r1', [MORNING.sent, MORNING.answered]],
    ['helper', [MORNING.tasks]],
    ['nothing like this', []],
  ])('finds "%s" in paths, types and ids', async (text, expected) => {
    recordMorning();
    await arrive();
    typeInto(screen.getByRole('textbox', { name: 'Filter by type, path, or ID' }) as HTMLInputElement, text);
    await settle();
    expect(rows()).toEqual(expected);
    expect(shows('No entries match the filters')).toBe(expected.length === 0);
  });

  it('shows a hidden type again, then only that type, then hides it', async () => {
    recordMorning();
    await arrive();
    await click(button('ping'));
    expect(rows()).toContain(MORNING.ping);
    expect(rows()).toContain(MORNING.sent);
    await click(button('ping'));
    expect(rows()).toEqual([MORNING.ping]);
    await click(button('item.delta'));
    await click(button('item.delta'));
    expect(rows()).toEqual([MORNING.ping, MORNING.delta]);
    await click(button('ping'));
    expect(rows()).toEqual([MORNING.delta]);
  });

  it('records nothing while paused and empties the list on Clear', async () => {
    request('r1');
    await arrive();
    await click(button('Pause recording'));
    request('r2', { path: '/meta' });
    await arrive();
    expect(rows()).toEqual([MORNING.sent]);
    await click(button('Resume recording'));
    request('r3', { path: '/providers' });
    await arrive();
    expect(rows()).toEqual([MORNING.sent, 'REST → GET /providers']);

    await click(row('/providers'));
    expect(screen.queryByRole('button', { name: 'Close details' })).not.toBeNull();
    await click(button('Clear'));
    expect(rows()).toEqual([]);
    expect(shows('No entries yet')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Close details' })).toBeNull();
  });

  it('counts the seconds since the last server ping', async () => {
    expect(shows('Heartbeat')).toBe(false);
    traceWsIn({ type: 'ping', payload: {} });
    await vi.advanceTimersByTimeAsync(7000);
    expect(shows('Heartbeat 7s ago')).toBe(true);
    traceWsIn({ type: 'ping', payload: {} });
    await vi.advanceTimersByTimeAsync(3000);
    expect(shows('Heartbeat 3s ago')).toBe(true);
    await click(button('Pause recording'));
    expect(shows('Heartbeat')).toBe(false);
  });

  it('follows new entries until the list is scrolled up', async () => {
    request('r1');
    await arrive();
    const list = row('/messages').parentElement!;
    Object.defineProperties(list, { scrollHeight: { get: () => (rowButtons().length > 1 ? 900 : 450) }, clientHeight: { value: 300 } });
    request('r2');
    await arrive();
    expect(list.scrollTop).toBe(900);

    list.scrollTop = 100;
    list.dispatchEvent(new Event('scroll'));
    await settle();
    expect(button('Follow latest').getAttribute('aria-pressed')).toBe('false');
    request('r3');
    await arrive();
    expect(list.scrollTop).toBe(100);

    await click(button('Follow latest'));
    expect(list.scrollTop).toBe(900);
    list.scrollTop = 590;
    list.dispatchEvent(new Event('scroll'));
    await settle();
    expect(button('Follow latest').getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps only what a problem report needs once debugging is switched off', async () => {
    setDebugModeEnabled(false);
    recordMorning();
    await arrive();
    expect(rows()).toEqual([MORNING.failed]);
  });

  it('downloads only the entries that match the filters', async () => {
    const saved: string[][] = [];
    const files: { name: string; from: string | null }[] = [];
    vi.stubGlobal('Blob', function blob(parts: string[]) { saved.push(parts); });
    URL.createObjectURL = () => '#log';
    URL.revokeObjectURL = vi.fn();
    const take = (event: MouseEvent) => {
      if (event.target instanceof HTMLAnchorElement) files.push({ name: event.target.download, from: event.target.getAttribute('href') });
    };
    document.addEventListener('click', take);
    recordMorning();
    await arrive();
    await click(button('Errors only'));
    await click(button('Download filtered entries'));
    const labels = saved[0]![0]!.split('\n').map(line => (JSON.parse(line) as { label: string }).label);
    document.removeEventListener('click', take);
    expect(labels).toEqual(['← POST /sessions/s2/prompts 200 code=40901 "session is busy" 40ms', 'prompt:failed']);
    expect(files).toEqual([{ name: expect.stringMatching(/-log-2026-11-1[789]T[\d-]+Z\.jsonl$/), from: '#log' }]);
    expect(document.querySelectorAll('a')).toHaveLength(0);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(vi.mocked(URL.revokeObjectURL).mock.calls).toEqual([['#log']]);
  });
});

describe('the details of a request', () => {
  const tab = (name: string) => click(screen.getByRole('tab', { name }));
  const summary = () => textOf(screen.getByRole('tablist').parentElement);

  async function open(fragment = '→'): Promise<void> {
    await arrive();
    await click(row(fragment));
  }

  it('shows what was asked and answered', async () => {
    request('r1', {
      url: url('/sessions/s1/messages?limit=20&q=two%20words'),
      headers: { 'X-Request-Id': 'r1', accept: 'application/json' },
      body: { text: 'hi' },
    });
    response('r1', { headers: { 'content-type': 'application/json' }, data: { items: [1, 2] }, durationMs: 1250 });
    await open();

    expect(summary()).toContain('200 OK 1.3s');
    expect(pairs()).toEqual({
      'Request URL': url('/sessions/s1/messages?limit=20&q=two%20words'),
      'Request method': 'GET',
      'Status code': '200 OK',
      'Result code': '0',
      'Request ID': 'r1',
      'content-type': 'application/json',
      'accept': 'application/json',
      'X-Request-Id': 'r1',
    });
    expect([...document.querySelectorAll('dt')].map(name => textOf(name)).slice(-2)).toEqual(['accept', 'X-Request-Id']);
    expect(shows('Cross-origin')).toBe(false);

    await tab('Payload');
    expect(pairs()).toEqual({ limit: '20', q: 'two words' });
    expect(shownJson()).toEqual({ text: 'hi' });
    await tab('Response');
    expect(shownJson()).toMatchObject({ code: 0, data: { items: [1, 2] } });
  });

  it('keeps the chosen tab for the next request', async () => {
    request('r1');
    request('r2', { path: '/meta', url: url('/meta?full=1') });
    await open('/messages');
    await tab('Payload');
    expect(shows('This request has no payload')).toBe(true);
    await click(row('/meta'));
    expect(pairs()).toEqual({ full: '1' });
  });

  it('waits for an answer and then shows it without another click', async () => {
    request('r1');
    await open();
    await vi.advanceTimersByTimeAsync(2700);
    expect(summary()).toContain('Pending 3.0s elapsed');
    expect(shows('Response headers')).toBe(false);
    await tab('Response');
    expect(shows('Waiting for the server to respond')).toBe(true);

    response('r2', { path: '/meta' });
    await arrive();
    expect(shows('Waiting for the server to respond')).toBe(true);
    response('r1', { data: { ok: true } });
    await arrive();
    expect(summary()).toContain('200 OK');
    expect(shownJson()).toMatchObject({ data: { ok: true } });
  });

  it('says why the service refused a request that reached it', async () => {
    request('r1');
    response('r1', { code: 40901, msg: 'session is busy' });
    await open();
    expect(summary()).toContain('200 OK Code 40901');
    expect(pairs()['Result code']).toBe('40901 session is busy');
  });

  it('shows where an unreadable answer broke and what it said', async () => {
    request('r1');
    failure('r1', { phase: 'parse', status: 502, statusText: 'Bad Gateway', error: new SyntaxError('Unexpected token <'), bodyPreview: '<html>proxy down</html>' });
    await open();
    expect(summary()).toContain('502 Bad Gateway');
    expect(pairs()['Failed at']).toBe('parse');
    await tab('Response');
    expect(shows('SyntaxError: Unexpected token <')).toBe(true);
    expect(shows('<html>proxy down</html>')).toBe(true);
  });

  it('shows a request that never got an answer as failed', async () => {
    request('r1');
    failure('r1');
    await open();
    expect(pairs()).toMatchObject({ 'Status code': 'Failed', 'Failed at': 'fetch' });
    await tab('Response');
    expect(shows('TypeError: Failed to fetch')).toBe(true);
    expect(shows('Response preview')).toBe(false);
  });

  it('shows a cancelled request as cancelled, not failed', async () => {
    request('r1');
    traceRestAbort({ method: 'GET', path: '/sessions/s1/messages', requestId: 'r1', durationMs: 40 });
    await open();
    expect(pairs()['Status code']).toBe('Cancelled');
    await tab('Response');
    expect(shows('The request was cancelled before a response arrived')).toBe(true);
  });

  it('notes that headers of another origin are incomplete', async () => {
    request('r1', { url: 'https://kimi.example/api/v1/meta' });
    response('r1');
    await open();
    expect(shows('Cross-origin requests can only read some response headers')).toBe(true);
  });

  it('splits the time into waiting for a slot and the request itself', async () => {
    await vi.advanceTimersByTimeAsync(1000);
    request('r1', { queueMs: 500 });
    await vi.advanceTimersByTimeAsync(1500);
    response('r1', { durationMs: 1500 });
    await open();
    expect(summary()).toContain('2.0s (500ms queued)');
    await tab('Timing');
    expect(pairs()).toEqual({ 'Queued at': time(500), 'Sent at': time(1000), 'Ended at': time(2500) });
    expect(shows('Queued 500ms Request 1.5s Total 2.0s')).toBe(true);
    expect([...document.querySelectorAll<HTMLElement>('.http-segment')].map(({ style }) => [style.left, style.width])).toEqual([['0%', '25%'], ['25%', '75%']]);
  });

  it('leaves the queue out of the timing of a request that did not wait', async () => {
    request('r1');
    response('r1', { durationMs: 80 });
    await open();
    await tab('Timing');
    expect(summary()).toContain('200 OK 80ms');
    expect(summary()).not.toContain('queued');
    expect(pairs()).toEqual({ 'Sent at': time(0), 'Ended at': time(0) });
    expect(shows('Request 80ms Total 80ms')).toBe(true);
  });

  it('copies the selected entry and closes on a second click or with the close button', async () => {
    request('r1', { path: '/meta' });
    traceWsIn({ type: 'task.list', session_id: 's2', agent_id: 'helper', tasks: [{ id: 't1' }] });
    await open('/meta');
    await click(button('Copy JSON'));
    expect(JSON.parse(copied.mock.calls[0]![0])).toMatchObject({ requestId: 'r1', method: 'GET', path: '/meta' });
    expect(screen.queryByRole('button', { name: 'Copied' })).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1500);
    expect(screen.queryByRole('button', { name: 'Copied' })).toBeNull();

    await click(row('task.list'));
    expect(shownJson()).toMatchObject({ sessionId: 's2', agentId: 'helper', raw: { type: 'task.list', tasks: [{ id: 't1' }] } });
    copied.mockResolvedValue(false);
    await click(button('Copy JSON'));
    expect(JSON.parse(copied.mock.calls[1]![0])).toMatchObject({ sessionId: 's2' });
    expect(screen.queryByRole('button', { name: 'Copied' })).toBeNull();

    await click(row('task.list'));
    expect(screen.queryByRole('button', { name: 'Copy JSON' })).toBeNull();
    await click(row('/meta'));
    await click(button('Close details'));
    expect(screen.queryByRole('button', { name: 'Copy JSON' })).toBeNull();
    expect(rows()).toHaveLength(2);
  });

  it('shows an event of the app and offers to copy it right after another one was copied', async () => {
    request('r1');
    traceClientEvent('theme changed');
    await open();
    await click(button('Copy JSON'));
    expect(screen.queryByRole('button', { name: 'Copied' })).not.toBeNull();
    await click(row('theme changed'));
    expect(shownJson()).toMatchObject({ label: '· theme changed' });
    expect(screen.queryByRole('button', { name: 'Copied' })).toBeNull();
    await click(button('Copy JSON'));
    expect(JSON.parse(copied.mock.calls[1]![0])).toMatchObject({ label: '· theme changed' });
  });
});
