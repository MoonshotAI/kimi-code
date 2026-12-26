import { describe, expect, it } from 'vitest';

import {
  elicitationResponseToQuestionAnswers,
  outcomeToQuestionAnswer,
  questionItemToPermissionOptions,
  questionRequestToElicitationParams,
} from '../src/question';

import type { CreateElicitationResponse, RequestPermissionResponse } from '@agentclientprotocol/sdk';
import type { QuestionItem } from '@moonshot-ai/agent-core-v2';

function selected(optionId: string): RequestPermissionResponse {
  return { outcome: { outcome: 'selected', optionId } };
}

const cancelled: RequestPermissionResponse = { outcome: { outcome: 'cancelled' } };

const sampleQuestion: QuestionItem = {
  question: 'Pick a color',
  options: [{ label: 'Red' }, { label: 'Green' }, { label: 'Blue' }],
};

describe('questionItemToPermissionOptions', () => {
  it('maps each option to an allow_once plus a trailing Skip reject', () => {
    const options = questionItemToPermissionOptions(sampleQuestion, 0);
    expect(options.map((o) => o.optionId)).toEqual([
      'q0_opt_0',
      'q0_opt_1',
      'q0_opt_2',
      'q0_skip',
    ]);
    expect(options[0]).toMatchObject({ name: 'Red', kind: 'allow_once' });
    expect(options.at(-1)).toMatchObject({ name: 'Skip', kind: 'reject_once' });
  });
});

describe('outcomeToQuestionAnswer', () => {
  it('returns the selected label keyed by the question text', () => {
    expect(outcomeToQuestionAnswer(sampleQuestion, selected('q0_opt_1'))).toEqual({
      'Pick a color': 'Green',
    });
  });

  it('returns null on cancel', () => {
    expect(outcomeToQuestionAnswer(sampleQuestion, cancelled)).toBeNull();
  });

  it('returns null on skip', () => {
    expect(outcomeToQuestionAnswer(sampleQuestion, selected('q0_skip'))).toBeNull();
  });

  it('returns null on an out-of-bounds or unknown optionId', () => {
    expect(outcomeToQuestionAnswer(sampleQuestion, selected('q0_opt_99'))).toBeNull();
    expect(outcomeToQuestionAnswer(sampleQuestion, selected('mystery'))).toBeNull();
  });
});

const multiQuestion: QuestionItem = {
  question: 'Pick features',
  header: 'Features',
  options: [
    { label: 'Auth', description: 'Login + signup' },
    { label: 'Email' },
    { label: 'Uploads' },
  ],
  multiSelect: true,
};

describe('questionRequestToElicitationParams', () => {
  it('maps a single-select question to a string oneOf property', () => {
    const params = questionRequestToElicitationParams([sampleQuestion], 'session_1', '3:tc_1');
    expect(params).toMatchObject({
      sessionId: 'session_1',
      toolCallId: '3:tc_1',
      mode: 'form',
      message: 'Pick a color',
    });
    const schema = params.requestedSchema;
    expect(schema.required).toBeUndefined();
    expect(schema.properties?.['q0_other']).toEqual({ type: 'string', title: 'Other', description: 'Type your own answer instead of choosing an option.' });
    expect(schema.properties?.['q0']).toMatchObject({
      type: 'string',
      title: 'Pick a color',
      oneOf: [
        { const: 'Red', title: 'Red' },
        { const: 'Green', title: 'Green' },
        { const: 'Blue', title: 'Blue' },
      ],
      default: 'Red',
    });
  });

  it('maps every question (multi-select as array anyOf), titled by header and followed by its own text field', () => {
    const params = questionRequestToElicitationParams(
      [sampleQuestion, multiQuestion],
      'session_1',
    );
    expect(params.message).toBe('Pick a color\nPick features');
    const schema = params.requestedSchema;
    expect(schema.required).toBeUndefined();
    expect(Object.keys(schema.properties ?? {})).toEqual(['q0', 'q0_other', 'q1', 'q1_other']);
    expect(schema.properties?.['q1']).not.toHaveProperty('minItems');
    expect(schema.properties?.['q1']).not.toHaveProperty('default');
    expect(schema.properties?.['q1_other']).toMatchObject({ type: 'string', description: 'Type your own answer to add to the options you chose.' });
    expect(schema.properties?.['q1']).toMatchObject({
      type: 'array',
      title: 'Features',
      items: {
        anyOf: [
          { const: 'Auth', title: 'Auth', description: 'Login + signup' },
          { const: 'Email', title: 'Email' },
          { const: 'Uploads', title: 'Uploads' },
        ],
      },
    });
  });
});

function elicitation(content: Record<string, unknown>): CreateElicitationResponse {
  return { action: 'accept', content } as CreateElicitationResponse;
}

describe('elicitationResponseToQuestionAnswers', () => {
  it('maps an accepted single-select answer keyed by the question text', () => {
    expect(elicitationResponseToQuestionAnswers([sampleQuestion], elicitation({ q0: 'Green' })))
      .toEqual({ 'Pick a color': 'Green' });
  });

  it('joins multi-select values in declared option order', () => {
    expect(
      elicitationResponseToQuestionAnswers([multiQuestion], elicitation({ q0: ['Uploads', 'Auth'] })),
    ).toEqual({ 'Pick features': 'Auth, Uploads' });
  });

  it('titles a question without a header by its text', () => {
    const params = questionRequestToElicitationParams([{ ...sampleQuestion, header: '' }], 'session_1');
    expect(params.requestedSchema.properties?.['q0']).toMatchObject({ title: 'Pick a color' });
  });

  it('names the text field the way the question does', () => {
    const params = questionRequestToElicitationParams([{ ...sampleQuestion, otherLabel: 'Another color', otherDescription: 'Any CSS color.' }], 'session_1');
    expect(params.requestedSchema.properties?.['q0_other']).toMatchObject({ title: 'Another color', description: 'Any CSS color.' });
  });

  it.each([
    ['a typed answer', sampleQuestion, { q0_other: '  Teal ' }, 'Teal'],
    ['a typed answer beside an empty choice', sampleQuestion, { q0: '', q0_other: 'Teal' }, 'Teal'],
    ['a chosen option with an empty text field', sampleQuestion, { q0: 'Green', q0_other: ' ' }, 'Green'],
    ['the typed answer over the option chosen before it', sampleQuestion, { q0: 'Green', q0_other: 'Teal' }, 'Teal'],
    ['chosen options and typed text', multiQuestion, { q0: ['Uploads', 'Auth'], q0_other: 'Search' }, 'Auth, Uploads, Search'],
    ['an option once when it is also typed', multiQuestion, { q0: ['Auth'], q0_other: 'Auth' }, 'Auth'],
    ['only typed text for several options', multiQuestion, { q0: [], q0_other: 'Search' }, 'Search'],
  ] as const)('keeps %s', (_name, question, content, answer) => {
    expect(elicitationResponseToQuestionAnswers([question], elicitation(content))).toEqual({ [question.question]: answer });
  });

  it('answers only the questions the user filled in, and none when the form is empty', () => {
    expect(elicitationResponseToQuestionAnswers([sampleQuestion, multiQuestion], elicitation({ q1_other: 'Search' }))).toEqual({ 'Pick features': 'Search' });
    expect(elicitationResponseToQuestionAnswers([sampleQuestion, multiQuestion], elicitation({ q0: '', q0_other: '', q1: [], q1_other: '' }))).toBeNull();
  });

  it('drops values outside the declared options', () => {
    expect(
      elicitationResponseToQuestionAnswers([sampleQuestion], elicitation({ q0: 'Purple' })),
    ).toBeNull();
    expect(
      elicitationResponseToQuestionAnswers([multiQuestion], elicitation({ q0: ['Auth', 'Hack'] })),
    ).toEqual({ 'Pick features': 'Auth' });
  });

  it('returns null on decline / cancel / content-less accept', () => {
    expect(
      elicitationResponseToQuestionAnswers([sampleQuestion], { action: 'decline' }),
    ).toBeNull();
    expect(elicitationResponseToQuestionAnswers([sampleQuestion], { action: 'cancel' })).toBeNull();
    expect(
      elicitationResponseToQuestionAnswers([sampleQuestion], { action: 'accept' }),
    ).toBeNull();
  });
});
