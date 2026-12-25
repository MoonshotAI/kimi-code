import { reactive } from 'vue';
import type { QuestionAnswer, QuestionResponse } from '@moonshot-ai/app-core/api';
import type { UIQuestion } from '@moonshot-ai/app-core/client/types';

export interface QuestionDraft {
  step: number;
  answers: Record<string, QuestionAnswer>;
}

const drafts = new Map<string, QuestionDraft>();

export function questionDraft(questionId: string): QuestionDraft {
  let draft = drafts.get(questionId);
  if (draft === undefined) {
    draft = reactive({ step: 0, answers: {} }) as QuestionDraft;
    drafts.set(questionId, draft);
  }
  return draft;
}

export function dropQuestionDraft(questionId: string): void {
  drafts.delete(questionId);
}

export function isAnswered(answer: QuestionAnswer | undefined): boolean {
  if (answer === undefined) return false;
  switch (answer.kind) {
    case 'single': return true;
    case 'multi': return answer.optionIds.length > 0;
    case 'other': return answer.text.trim() !== '';
    case 'multiWithOther': return answer.optionIds.length > 0 || answer.otherText.trim() !== '';
    case 'skipped': return false;
  }
}

export function openQuestions(question: UIQuestion, answers: Record<string, QuestionAnswer>): UIQuestion['questions'] {
  return question.questions.filter((item) => !isAnswered(answers[item.id]));
}

export function answerByMessage(
  question: UIQuestion,
  answers: Record<string, QuestionAnswer>,
  text: string,
  step = 0,
): QuestionResponse | undefined {
  const reply = text.trim();
  if (reply === '') return undefined;
  const open = openQuestions(question, answers);
  const targets = open.length > 0 ? open : [question.questions[Math.min(step, question.questions.length - 1)]!];
  if (targets.some((item) => item.allowOther === false)) return undefined;
  const first = targets[0]!;
  const next: Record<string, QuestionAnswer> = {};
  for (const item of question.questions) {
    const chosen = answers[item.id];
    if (item === first) next[item.id] = { kind: 'other', text: reply };
    else if (targets.includes(item)) next[item.id] = { kind: 'other', text: `Answered together with "${first.question}" in the same reply.` };
    else if (chosen !== undefined && isAnswered(chosen)) next[item.id] = chosen;
  }
  return { answers: next, method: 'enter' };
}

type Outcome = 'answered' | 'already-resolved' | 'failed';

export async function replyToQuestion(
  question: UIQuestion | undefined,
  payload: { text: string; attachments: readonly unknown[]; skills?: unknown },
  respond: (questionId: string, response: QuestionResponse) => Promise<Outcome>,
): Promise<'answered' | 'failed' | 'skipped'> {
  if (question === undefined || payload.attachments.length > 0 || payload.skills !== undefined) return 'skipped';
  const draft = drafts.get(question.questionId);
  const response = answerByMessage(question, draft?.answers ?? {}, payload.text, draft?.step);
  if (response === undefined) return 'skipped';
  const outcome = await respond(question.questionId, response);
  if (outcome === 'failed') return 'failed';
  dropQuestionDraft(question.questionId);
  return outcome === 'answered' ? 'answered' : 'skipped';
}
