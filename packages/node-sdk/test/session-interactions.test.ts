import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { askUserQuestion, batch, say, write } from '@moonshot-ai/testkit/model';
import { describe, expect, test as base } from 'vitest';

import type { ApprovalHandler, ApprovalRequest, Event, QuestionHandler, QuestionRequest } from '#/index';

import { harnessFixtures, runTurn, type HarnessFixtures } from './harness-fixtures';

const test = base.extend<HarnessFixtures>(harnessFixtures());

const failingHandler = () => {
  throw new Error('the host dialog crashed');
};

describe('approval requests of a running session', () => {
  test('reach the registered handler, and the approved call runs', async ({ harness, model, testHome }) => {
    model.script(write({ path: 'note.txt', content: 'approved' }), say('Saved.'));
    const session = await harness.createSession({ workDir: testHome.workspace, permission: 'manual' });
    const requests: ApprovalRequest[] = [];
    session.setApprovalHandler((request) => {
      requests.push(request);
      return { decision: 'approved' };
    });

    expect(await runTurn(session, 'save a note')).toMatchObject({ reason: 'completed' });

    expect(requests).toEqual([
      expect.objectContaining({ sessionId: session.id, agentId: 'main', turnId: 0, toolName: 'Write', toolCallId: model.callId(0, 0) }),
    ]);
    expect(await readFile(join(testHome.workspace, 'note.txt'), 'utf8')).toBe('approved');
  });

  test('stop after one approval for the whole session', async ({ harness, model, testHome }) => {
    model.script(write({ path: 'note.txt', content: 'first' }), write({ path: 'note.txt', content: 'second' }), say('Saved twice.'));
    const session = await harness.createSession({ workDir: testHome.workspace, permission: 'manual' });
    const asked: string[] = [];
    session.setApprovalHandler((request) => {
      asked.push(request.toolCallId);
      return { decision: 'approved', scope: 'session' };
    });

    await runTurn(session, 'save the note twice');

    expect(asked).toEqual([model.callId(0, 0)]);
    expect(await readFile(join(testHome.workspace, 'note.txt'), 'utf8')).toBe('second');
  });

  test.for<[string, ApprovalHandler | undefined, string, readonly Partial<Event>[]]>([
    ['rejected with feedback', () => ({ decision: 'rejected', feedback: 'Keep the folder empty.' }), 'Keep the folder empty.', []],
    ['cancelled when the host registered no handler', undefined, 'No approval handler registered.', []],
    [
      'cancelled, with an error event, when the handler throws',
      failingHandler,
      'Approval handler failed.',
      [{ type: 'error', code: 'session.approval_handler_error', message: 'the host dialog crashed' }],
    ],
  ])('leave the file unwritten when %s, and tell the model why', async ([, handler, told, errors], { harness, model, testHome }) => {
    model.script(write({ path: 'note.txt', content: 'unwanted' }), say('Understood.'));
    const session = await harness.createSession({ workDir: testHome.workspace, permission: 'manual' });
    session.setApprovalHandler(failingHandler);
    session.setApprovalHandler(handler);
    const reported: Event[] = [];
    session.onEvent((event) => {
      if (event.type === 'error') reported.push(event);
    });

    await runTurn(session, 'save a note');

    expect(existsSync(join(testHome.workspace, 'note.txt'))).toBe(false);
    expect(reported).toEqual(errors.map((error) => expect.objectContaining({ ...error, sessionId: session.id, agentId: 'main' })));
    expect(model.requests().at(-1)?.texts('tool').join('\n')).toContain(told);
  });
});

const QUESTION = 'Which database should I use?';
const questionCall = (question = QUESTION, multiSelect = false) =>
  askUserQuestion({
    questions: [{ question, header: 'Database', multi_select: multiSelect, options: [{ label: 'SQLite', description: 'One file' }, { label: 'Postgres', description: 'A server' }] }],
  });

describe('questions of a running session', () => {
  test('reach the registered handler, and the model reads the answer', async ({ harness, model, testHome }) => {
    model.script(batch(questionCall('First?'), questionCall('Second?', true)), say('Done.'));
    const session = await harness.createSession({ workDir: testHome.workspace });
    const requests: QuestionRequest[] = [];
    session.setQuestionHandler((request) => {
      requests.push(request);
      return { [request.questions[0]!.question]: request.questions[0]!.question === 'First?' ? 'SQLite' : 'Postgres' };
    });

    await runTurn(session, 'set up storage');

    expect(requests.map(({ agentId, turnId, toolCallId, questions }) => ({ agentId, turnId, toolCallId, questions }))).toEqual(
      ['First?', 'Second?'].map((question, index) => ({
        agentId: 'main',
        turnId: 0,
        toolCallId: model.callId(0, index),
        questions: [
          {
            question,
            header: 'Database',
            options: [{ label: 'SQLite', description: 'One file' }, { label: 'Postgres', description: 'A server' }],
            multiSelect: index === 1,
          },
        ],
      })),
    );
    expect(model.requests().at(-1)?.texts('tool')).toEqual([
      '{"answers":{"First?":"SQLite"}}',
      '{"answers":{"Second?":"Postgres"}}',
    ]);
  });

  test.for<[string, QuestionHandler | undefined, readonly Partial<Event>[]]>([
    ['the host registered no handler', undefined, []],
    ['the handler throws', failingHandler, [{ type: 'error', code: 'session.question_handler_error', message: 'the host dialog crashed' }]],
  ])('count as dismissed when %s, so the turn goes on', async ([, handler, errors], { harness, model, testHome }) => {
    model.script(questionCall(), say('I picked one.'));
    const session = await harness.createSession({ workDir: testHome.workspace });
    session.setQuestionHandler(failingHandler);
    session.setQuestionHandler(handler);
    const reported: Event[] = [];
    session.onEvent((event) => {
      if (event.type === 'error') reported.push(event);
    });

    expect(await runTurn(session, 'set up storage')).toMatchObject({ reason: 'completed' });

    expect(reported).toEqual(errors.map((error) => expect.objectContaining({ ...error, sessionId: session.id, agentId: 'main' })));
    expect(model.requests().at(-1)?.texts('tool').join('\n')).toContain('User dismissed the question without answering.');
  });
});
