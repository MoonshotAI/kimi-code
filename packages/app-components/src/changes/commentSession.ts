import type { InjectionKey } from 'vue';

export interface CommentSession {
  id: number;
  shownId: number;
  caret: { focused: boolean; start: number; end: number } | null;
}

export const CommentSessionKey: InjectionKey<CommentSession> = Symbol('changes-comment-session');
