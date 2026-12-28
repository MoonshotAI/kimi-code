import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { evidenceText, failureEvidence } from '../support/failure-evidence';
import { RECORD_DATA, SELF_TEST, type ActionCall, type DriverEvidence, type RecordData } from '../support/record-data';
import { renderMarkdown, type RecordStep, type RunRecord } from '../support/run-record';
import RunRecords from '../support/run-records';
import { RendererSurface } from '../surfaces/renderer';

const file = 'self-test/expect-reply.spec.ts';
const title = 'expectReply negative: does not take an earlier reply';
const secret = 'private prompt';
const location = `${file}:25`;
const error = 'Timed out waiting for the second message';

function step(index: number, action: string, failure?: string): RecordStep {
  return { index, title: action, action, startMs: index * 5, endMs: index * 5 + 10, location, status: failure ? 'failed' : 'passed', error: failure };
}

function sample(): RunRecord {
  return {
    schema: 1, case: { file, title, id: title, line: 5, intent: null, source: null, notes: null, project: 'web', platform: 'linux', surface: 'web', variant: null },
    run: { commit: null, runId: null, runAttempt: null, event: 'local', pr: null, job: null, shard: null, rerun: false },
    attempt: { status: 'failed', durationMs: 99, retry: 0, repeat: 0, startedAt: '2026-12-15T00:00:00Z', worker: 0 },
    steps: [step(1, 'launch'), step(2, 'send'), step(3, 'queue'), step(4, 'queue', error)],
    failure: { step: 4, message: error, log: [], stack: null, expected: null, actual: null, frame: null },
    closing: { ran: false, problems: [] }, model: [], setup: null, disk: null, media: [], logs: [], metrics: [], problems: [],
  };
}

test('a queue failure before expectReply leaves reply attribution untested', () => {
  const record = sample();
  const evidence = failureEvidence(record)!;
  expect(evidence).toMatchObject({ phase: 'unseen', action: 'queue', step: 4, target: 'expectReply', calls: [] });
  expect(evidenceText(evidence)).toContain('未见目标 expectReply');
  expect(failureEvidence({ ...record, case: { ...record.case, file: 'scenarios/turn/queue.spec.ts' } })?.phase).toBe('action');
  expect(failureEvidence({ ...record, attempt: { ...record.attempt, status: 'passed' } })).toBeUndefined();
});

test('a legacy self-test is identified by its file and declaration even if its driver is no longer installed', () => {
  const record = sample();
  const old = { ...record.case, file: 'self-test/retired-action.spec.ts', title: 'retiredAction negative: rejects an invalid selection' };
  const steps = [...record.steps.slice(0, 3), step(4, 'retiredAction', error)];
  expect(failureEvidence({ ...record, case: old, steps })).toMatchObject({ phase: 'target', target: 'retiredAction' });
  expect(failureEvidence({ ...record, case: { ...old, file }, steps })?.target).toBeUndefined();
});

test('an assertion can precede the action it observes, including when the action succeeded', () => {
  const record = sample();
  for (const reason of [undefined, 'unexpected error']) {
    const steps = [...record.steps.slice(0, 3), step(4, 'expect', error), step(5, 'secondTerminal.expectReply', reason)];
    expect(failureEvidence({ ...record, steps })).toMatchObject({
      phase: 'related', related: 5, calls: [5], relatedStatus: reason ? 'failed' : 'passed',
    });
    expect(failureEvidence({ ...record, steps: [...steps, step(6, 'expectReply')] })?.phase).not.toBe('related');
    expect(failureEvidence({ ...record, steps: steps.slice(0, 4) })?.phase).toBe('unknown');
  }
});

test('two expected failures followed by a cleanup error do not implicate the last refusal', () => {
  const record = sample();
  const steps = [step(1, 'launch'), step(2, 'expectReply', 'expected rejection'), step(3, 'expect'), step(4, 'expectReply', 'another rejection'), step(5, 'closing')];
  expect(failureEvidence({ ...record, steps })).toMatchObject({ phase: 'unknown', calls: [2, 4] });
  const cleanup = { home: 'failed' as const, pending: [], samples: [] };
  expect(failureEvidence({ ...record, steps, closing: { ran: true, problems: [] }, desktopCleanup: cleanup })?.phase).toBe('cleanup');
  const late = { ...record, steps, closing: { ran: true, problems: [] }, cleanupError: 'home' as const };
  const markdown = renderMarkdown(late);
  expect(markdown).toContain('- 失败阶段：收尾之后的清理');
  expect(markdown).not.toContain('- 哪一步：4 expectReply');
  expect(late.failure?.step).toBe(4);
  expect(failureEvidence({ ...record, steps: [...record.steps, step(5, 'queue', error)] })?.phase).toBe('unknown');
  expect(failureEvidence({ ...record, problems: ['missing evidence'] })?.phase).toBe('unknown');
  expect(failureEvidence({ ...record, attempt: { ...record.attempt, status: 'timedOut' } })?.phase).toBe('unknown');
});

test('closing evidence preserves the check that failed and omits its contents', () => {
  const record = sample();
  const steps = [...record.steps.slice(0, 3), step(4, 'closing', error)];
  const closing = { ran: true, problems: [`Pasted image at main request 0: ${secret}`, `The fake Kimi services reported problems: ${secret}`] };
  const evidence = failureEvidence({ ...record, steps, closing })!;
  expect(evidence.phase).toBe('closing');
  expect(evidence.signals).toEqual(['粘贴图片核对', '服务替身对账']);
  expect(evidenceText(evidence)).not.toContain(secret);
});

test('a main request received during stop remains visible even if the request ends aborted', () => {
  const record = sample();
  const send = { ...step(3, 'send'), params: { args: [secret] } };
  const steps = [...record.steps.slice(0, 2), send, { ...step(4, 'stop', error), requests: [0] }];
  const request = { index: 0, lane: 'main', laneIndex: 0, state: 'aborted', receivedMs: 21, settledMs: 32, replyStartedMs: null, bytes: 12, messages: 1, tools: 0, lastUserText: secret, reply: null };
  const show = (lane: string, index: number) => evidenceText(failureEvidence({ ...record, steps, model: [{ ...request, lane, index }] })!);
  expect(show('main', 0)).toContain('主通道请求 #0，与上一步发送的文字相同，最终中止');
  expect(show('main', 0)).not.toContain(secret);
  expect(show('other', 0)).not.toContain('主通道请求');
  expect(show('main', 1)).not.toContain('主通道请求');
});

test('the driver records submitting a shortcut separately from seeing its effect', async ({ page }) => {
  const surface = new RendererSurface(page, '/project', async () => page, undefined, undefined);
  const blank = '<input role="combobox" aria-label="Message input">';
  await page.setContent(blank);
  const refused: DriverEvidence = {};
  await expect(surface.queue('Next', refused)).rejects.toThrow('needs a running turn');
  expect(refused).toEqual({});
  for (const queued of [false, true]) {
    await page.setContent(`${blank}<button id="interrupt">Interrupt</button>
      <script>
        document.querySelector('input').onkeydown = event => {
          if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
          document.querySelector('#interrupt').remove();
          if (${queued}) document.body.insertAdjacentHTML('beforeend',
            '<section><span>1 waiting to send</span><button>Next</button><button>Remove</button></section>');
        };
      </script>`);
    const evidence: DriverEvidence = {};
    if (queued) await surface.queue('Next', evidence);
    else await expect(surface.queue('Next', evidence)).rejects.toThrow('did not see');
    expect(evidence).toEqual(queued ? { input: 'queue-key', observed: 'queued' } : { input: 'queue-key' });
  }
});

test('a recorded target with no matching report step cannot be declared absent', () => {
  const record = sample();
  const declared = { ...record.case, selfTest: { verb: 'expectReply', kind: 'negative' } as const };
  const steps = [...record.steps.slice(0, 3), { ...step(4, 'queue', error), callId: '03' }];
  const call: ActionCall = { step: '03', action: 'queue', client: 0, phase: 'driver', outcome: 'threw', input: 'queue-key' };
  const given = { ...record, steps, case: declared };
  expect(failureEvidence(given)?.phase).toBe('unknown');
  expect(failureEvidence({ ...given, calls: [call, call] })?.phase).toBe('unknown');
  expect(failureEvidence({ ...given, calls: [call, { ...call, step: '04', action: 'secondTerminal.expectReply' }] })?.phase).toBe('unknown');
  const matched = failureEvidence({ ...given, calls: [{ ...call, step: '02', observed: 'queued' }, call] })!;
  expect(matched.phase).toBe('unseen');
  expect(evidenceText(matched)).toContain('已发送排队快捷键');
  expect(evidenceText(matched)).not.toContain('队列已显示');
});

test('later cleanup and an earlier check failure remain separate', () => {
  const record = sample();
  const checked = { ...record, cleanupError: 'services' as const, checks: ['model' as const], closing: { ran: true, problems: ['failed'] } };
  const failure = failureEvidence({ ...checked, steps: [...record.steps.slice(0, 3), step(4, 'closing', error)] })!;
  expect(failure.phase).toBe('closing');
  expect(failure.signals).toEqual(['模型对账', '服务关闭报错']);
  expect(failureEvidence({ ...checked, closing: { ran: true, problems: [] } })?.phase).toBe('cleanup');
});

test('the reporter shows the same safe diagnosis locally, in Markdown and in the job summary', () => {
  const directory = test.info().outputPath('evidence');
  const summary = join(directory, 'summary.md');
  const lines: string[] = [];
  const writer = new RunRecords({ directory, summary, diagnostic: line => lines.push(line) });
  writer.onBegin({ rootDir: directory, projects: [{ name: 'web', use: { surface: 'web' } }], shard: null });
  const data: RecordData = {
    steps: [], requests: [], recordings: [], setup: {}, disk: [], closing: { ran: false, problems: [] }, timeOrigin: 0, launches: 1,
    calls: [{ step: '03', action: 'queue', client: 0, phase: 'driver', outcome: 'threw', input: 'queue-key' }],
  };
  const record = sample();
  const startTime = new Date(record.attempt.startedAt);
  const original = error + secret;
  writer.onTestEnd(
    { title, titlePath: () => ['', 'web', file, title], annotations: [{ type: SELF_TEST, description: 'expectReply negative' }], location: { file, line: 5 }, repeatEachIndex: 0 },
    {
      ...record.attempt, startTime, duration: 99, workerIndex: 0, errors: [{ message: original }],
      attachments: [{ name: RECORD_DATA, body: Buffer.from(JSON.stringify(data)), contentType: 'application/json' }],
      steps: record.steps.map(s => ({
        title: s.title, category: 'test.step', params: { action: s.action, step: String(s.index - 1).padStart(2, '0') }, startTime, duration: 5,
        error: s.error ? { message: original } : undefined, steps: [], attachments: [],
      })),
    },
  );
  expect(writer.onEnd()).toBeUndefined();
  const folder = join(directory, 'records/web');
  const name = readdirSync(folder).find(f => f.endsWith('.json'))!;
  const result = JSON.parse(readFileSync(join(folder, name), 'utf8')) as RunRecord;
  expect(result.attempt.status).toBe('failed');
  expect(result.case.selfTest).toEqual({ verb: 'expectReply', kind: 'negative' });
  expect(result.calls).toEqual(data.calls);
  expect(result.steps[3]?.callId).toBe('03');
  expect(result.steps[3]?.params).toBeUndefined();
  expect(result.diagnosis?.targetSource).toBe('declaration');
  expect(result.failure?.message).toBe(original);
  const text = evidenceText(result.diagnosis!);
  expect(text).toContain('第 4 步 queue');
  expect(readFileSync(join(folder, name.replace('.json', '.md')), 'utf8')).toContain(text);
  for (const output of [lines.join(''), readFileSync(summary, 'utf8')]) {
    expect(output).toContain(text);
    expect(output).toContain(name);
    expect(output).not.toContain(secret);
  }
});

test('the source of a Web page failure is independent of an exit problem or its message', () => {
  const record = sample();
  const steps = [...record.steps.slice(0, 3), step(4, 'restart', error)];
  const restarting = { ...record, steps };
  const page = failureEvidence({ ...restarting, checks: ['web-page'] })!;
  expect(page.signals).toEqual(['Web 页面检查失败，服务退出码 0']);
  const closing = {
    ...record,
    steps: [...steps.slice(0, 3), step(4, 'closing', error)],
    closing: { ran: true, problems: ['The picture went wrong (flash)', secret] },
  };
  expect(failureEvidence(closing)?.signals).toEqual([]);
  const both = failureEvidence({ ...closing, checks: ['web-page', 'process'] })!;
  expect(both.phase).toBe('closing');
  expect(both.signals).toEqual(['Web 页面检查失败，服务退出码 0', '进程退出检查']);
  expect(evidenceText(both)).not.toContain(secret);
});
