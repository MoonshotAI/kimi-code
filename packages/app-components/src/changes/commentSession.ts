import type { InjectionKey } from 'vue';
import type { ChangesCommentSession } from '@moonshot-ai/app-client/stores';

export const CommentSessionKey: InjectionKey<ChangesCommentSession> = Symbol('changes-comment-session');
