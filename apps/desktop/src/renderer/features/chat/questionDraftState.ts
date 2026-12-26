import type { QuestionAnswer } from '../../core/api';
import type { UIQuestion } from '../../core/client/types';

export interface QuestionDraftSnapshot {
  fingerprint: string;
  step: number;
  minimized: boolean;
  answers: Record<string, QuestionAnswer>;
  otherTexts: Record<string, string>;
  seededQuestionIds: string[];
}

const MAX_QUESTION_DRAFTS = 100;
const drafts = new Map<string, QuestionDraftSnapshot>();

export function questionDraftFingerprint(question: UIQuestion): string {
  return question.questions
    .map(
      (item) =>
        `${item.id}:${item.multiSelect ? '1' : '0'}:${item.allowOther ? '1' : '0'}:${item.options
          .map((opt) => `${opt.id}=${opt.label}`)
          .join('\u0001')}`,
    )
    .join('\u0002');
}

function cloneAnswer(answer: QuestionAnswer): QuestionAnswer {
  switch (answer.kind) {
    case 'multi':
      return { kind: 'multi', optionIds: [...answer.optionIds] };
    case 'multiWithOther':
      return { kind: 'multiWithOther', optionIds: [...answer.optionIds], otherText: answer.otherText };
    case 'other':
      return { kind: 'other', text: answer.text };
    case 'skipped':
      return { kind: 'skipped' };
    case 'single':
      return { kind: 'single', optionId: answer.optionId };
  }
}

function cloneAnswers(answers: Record<string, QuestionAnswer>): Record<string, QuestionAnswer> {
  const next: Record<string, QuestionAnswer> = {};
  for (const [key, value] of Object.entries(answers)) {
    next[key] = cloneAnswer(value);
  }
  return next;
}

function cloneSnapshot(snapshot: QuestionDraftSnapshot): QuestionDraftSnapshot {
  return {
    fingerprint: snapshot.fingerprint,
    step: snapshot.step,
    minimized: snapshot.minimized,
    answers: cloneAnswers(snapshot.answers),
    otherTexts: { ...snapshot.otherTexts },
    seededQuestionIds: [...snapshot.seededQuestionIds],
  };
}

export function getQuestionDraft(questionId: string, fingerprint?: string): QuestionDraftSnapshot | undefined {
  const entry = drafts.get(questionId);
  if (!entry) return undefined;
  if (fingerprint !== undefined && entry.fingerprint !== fingerprint) {
    drafts.delete(questionId);
    return undefined;
  }
  drafts.delete(questionId);
  drafts.set(questionId, entry);
  return cloneSnapshot(entry);
}

export function saveQuestionDraft(questionId: string, snapshot: QuestionDraftSnapshot): void {
  if (!questionId) return;
  if (drafts.has(questionId)) {
    drafts.delete(questionId);
  } else if (drafts.size >= MAX_QUESTION_DRAFTS) {
    const oldest = drafts.keys().next().value;
    if (oldest !== undefined) drafts.delete(oldest);
  }
  drafts.set(questionId, cloneSnapshot(snapshot));
}

export function clearQuestionDraft(questionId: string): void {
  drafts.delete(questionId);
}

export function clearAllQuestionDrafts(): void {
  drafts.clear();
}
