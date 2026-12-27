import type { InjectionKey } from 'vue';
import type { ChangesCommentSession } from '../../client/stores';

export const CommentSessionKey: InjectionKey<ChangesCommentSession> = Symbol('changes-comment-session');
