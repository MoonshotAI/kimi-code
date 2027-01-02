import { expect, test } from '@playwright/test';

import { CastRecorder, keepsRecordings, logTimeline, markerProblems, parseRecordMode, replayMarkers, REPLAY_TYPES, Timeline, TRUNCATED_MARKER, WireRecorder } from './replay';

function clock(...times: number[]): () => number {
  let at = 0;
  return () => {
    const next = times.shift();
    if (next !== undefined) at = next;
    return at;
  };
}

function lines(text: string): unknown[] {
  return text
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as unknown);
}

test('reads E2E_RECORD, keeps failed cases by default and rejects a value it does not know', () => {
  expect(parseRecordMode(undefined), '不设时只留失败的').toBe('failure');
  expect(parseRecordMode(''), '空值和不设一样').toBe('failure');
  expect(parseRecordMode('on'), 'on 全留').toBe('on');
  expect(parseRecordMode('off'), 'off 不录回放').toBe('off');
  expect(() => parseRecordMode('always'), '拼错的值直接报错，不悄悄当成默认').toThrow('E2E_RECORD is "always"; set it to one of failure, on, off');
  expect([keepsRecordings('failure', true), keepsRecordings('failure', false), keepsRecordings('on', true), keepsRecordings('off', false)], '失败总留，通过的只在 on 时留').toEqual([false, true, true, true]);
});

test('writes an asciicast v3 file with the gap before each event and a marker at each step', () => {
  const cast = new CastRecorder({ cols: 120, rows: 40, type: 'xterm-256color' }, { now: clock(1000, 1250, 1300, 1300, 2300, 2400, 2500) });
  cast.output('hello');
  cast.mark('用户发送「hi」');
  cast.input('hi\r');
  cast.output('world');
  cast.resize(60, 40);
  cast.exit(0);
  const [header, ...events] = lines(cast.render());
  expect(header, '文件头带终端的宽高和类型').toMatchObject({ version: 3, term: { cols: 120, rows: 40, type: 'xterm-256color' } });
  expect(events, '每个事件记的是距上一个事件的秒数，标记按时间插在中间').toEqual([
    [0.25, 'o', 'hello'],
    [0.05, 'm', '用户发送「hi」'],
    [0, 'i', 'hi\r'],
    [1, 'o', 'world'],
    [0.1, 'r', '60x40'],
    [0.1, 'x', '0'],
  ]);
  expect(replayMarkers(REPLAY_TYPES.cast, cast.render()), '读回来的标记就是写进去的步骤标题').toEqual(['用户发送「hi」']);
});

test('keeps the latest output and every marker when the recording passes its limit', () => {
  const cast = new CastRecorder({ cols: 120, rows: 40, type: 'xterm-256color' }, { limit: 10, now: clock(0, 1, 2, 3, 4) });
  cast.output('aaaaaa');
  cast.mark('第一步');
  cast.output('bbbbbb');
  cast.output('cccccc');
  const events = lines(cast.render()).slice(1);
  expect(events, '超出上限时丢掉最早的输出，标记全留并留在原来的时刻，开头注明截断了').toEqual([
    [0.002, 'm', TRUNCATED_MARKER],
    [0, 'm', '第一步'],
    [0.002, 'o', 'cccccc'],
  ]);
  expect(replayMarkers(REPLAY_TYPES.cast, cast.render()), '截断的说明不算步骤标记，核对时会被忽略').toEqual([TRUNCATED_MARKER, '第一步']);
  expect(markerProblems(['第一步'], [TRUNCATED_MARKER, '第一步']), '截断说明不影响核对').toEqual([]);
});

test('keeps the playing time of many short gaps instead of rounding each gap away', () => {
  const times = Array.from({ length: 2_501 }, (_, index) => index * 0.4);
  const cast = new CastRecorder({ cols: 120, rows: 40, type: 'xterm-256color' }, { now: clock(...times) });
  for (let index = 0; index < 2_500; index += 1) cast.output('.');
  const total = lines(cast.render())
    .slice(1)
    .reduce<number>((sum, event) => sum + ((event as [number])[0] ?? 0), 0);
  expect(Math.round(total * 1000), '2500 个间隔 0.4 毫秒的事件播完要 1 秒，不能每个都舍成 0').toBe(1000);
});

test('logs every ACP message with its time and direction, and lines that are not JSON as text', () => {
  const wire = new WireRecorder({ now: clock(100, 150, 200, 260) });
  wire.message('editor', '{"jsonrpc":"2.0","id":1,"method":"initialize"}');
  wire.mark('用户发送「hi」');
  wire.text('agent', 'not json');
  expect(lines(wire.render()), '每行一个事件：相对开始的秒数、谁发的、消息或文本，步骤标记也在里面').toEqual([
    { t: 0.05, from: 'editor', message: { jsonrpc: '2.0', id: 1, method: 'initialize' } },
    { t: 0.1, step: '用户发送「hi」' },
    { t: 0.16, from: 'agent', text: 'not json' },
  ]);
  expect(replayMarkers(REPLAY_TYPES.wire, wire.render()), '读回来的标记就是写进去的步骤标题').toEqual(['用户发送「hi」']);
  const long = new WireRecorder({ now: clock(0, 1) });
  const huge = `{"jsonrpc":"2.0","result":"${'x'.repeat(70_000)}"}`;
  long.message('agent', huge);
  const [line] = lines(long.render()) as [{ readonly truncated: number; readonly text: string }];
  expect([line.truncated, line.text], '超长的消息截到 64 KB，并记下原长').toEqual([huge.length, huge.slice(0, 64 * 1024)]);
  const wide = new WireRecorder({ now: clock(0, 1) });
  const chinese = `{"jsonrpc":"2.0","result":"${'中'.repeat(30_000)}"}`;
  wide.message('agent', chinese);
  const [cut] = lines(wide.render()) as [{ readonly truncated?: number; readonly text?: string }];
  expect([cut.truncated, Buffer.byteLength(cut.text ?? '') <= 64 * 1024], '上限按 UTF-8 字节算：3 万个汉字约 90 KB，也要截断并记下字节数').toEqual([Buffer.byteLength(chinese), true]);
});

test('reports a replay whose markers do not match the action steps', () => {
  expect(markerProblems(['a', 'b'], ['a', 'b']), '一一对上').toEqual([]);
  expect(markerProblems(['a', 'b'], ['a']), '少一个').toEqual(['the replay has 1 step marker(s) for 2 action step(s); they first differ at action 2: the step is "b", the marker is null']);
  expect(markerProblems(['a', 'b'], ['b', 'a']), '顺序不对').toEqual(['the replay has 2 step marker(s) for 2 action step(s); they first differ at action 1: the step is "a", the marker is "b"']);
});

test('keeps no more than the limit of events and folds the dropped ones away', () => {
  const timeline = new Timeline<string>(5, clock(...Array.from({ length: 10_000 }, (_, index) => index)));
  for (let index = 0; index < 9_000; index += 1) timeline.add(String(index % 10), 1);
  expect([timeline.dropped, timeline.entries().length], '只留最后 5 个事件，再加一条截断说明').toEqual([8_995, 6]);
  const marked = new Timeline<string>(2, clock(0, 1, 2, 3));
  marked.add('a', 1);
  marked.mark('step');
  marked.add('b', 1);
  marked.add('c', 1);
  const times = marked.entries().map((entry) => entry.at);
  expect(times, '截断说明不晚于留下的第一个条目，时间不倒退').toEqual(times.toSorted((left, right) => left - right));
});

test('puts log lines in the step whose time span holds them', () => {
  const start = Date.parse('2026-12-09T00:00:00.000Z');
  const text = ['2026-12-09T00:00:00.010Z INFO a', '2026-12-09T00:00:00.500Z INFO b', 'no time', '2026-12-09T00:00:02.000Z INFO c'].join('\r\n');
  const timeline = logTimeline(text, start, [
    { index: 1, startMs: 0, endMs: 100 },
    { index: 2, startMs: 400, endMs: 600 },
    { index: 3, startMs: 700, endMs: 900 },
  ]);
  expect([timeline.lines, timeline.timed, timeline.steps], 'CRLF 也能拆行；没时间的行跟着上一行；步骤里没有日志就不列').toEqual([
    4,
    3,
    [
      { step: 1, first: 1, last: 1 },
      { step: 2, first: 2, last: 3 },
    ],
  ]);
});
