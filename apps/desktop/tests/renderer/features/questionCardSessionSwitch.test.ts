// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/markdown', async () => {
  const vue = await import('vue');
  return {
    Markdown: vue.defineComponent({
      name: 'Markdown',
      props: { text: { type: String, default: '' } },
      setup: (props) => () => vue.h('div', { class: 'md-stub' }, props.text),
    }),
  };
});

import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import { DaemonApiError, type KimiWebApi, type QuestionResponse } from '../../../src/renderer/core/api';
import type { UIQuestion } from '../../../src/renderer/core/client/types';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { useApprovalActions } from '../../../src/renderer/client/composables/useApprovalActions';
import {
  clearAllQuestionDrafts,
  getQuestionDraft,
  saveQuestionDraft,
} from '../../../src/renderer/client/lib';
import { approvalsStore } from '../../../src/renderer/client/stores/approvals';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { warningsStore } from '../../../src/renderer/client/stores/warnings';
import QuestionCard from '../../../src/renderer/features/chat/QuestionCard.vue';

let app: App | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
  host = null;
  clearAllQuestionDrafts();
  const approvals = approvalsStore();
  for (const sid of Object.keys(approvals.questionsBySession)) approvals.$resetSession(sid);
  approvals.pendingQuestionActions = {};
  sessionsStore().activeSessionId = undefined;
  warningsStore().setWarnings([]);
  resetClientApi();
});

function multiStepQuestion(questionId: string, sessionId = 's-1'): UIQuestion {
  return {
    questionId,
    sessionId,
    questions: [
      {
        id: 'q_db',
        question: '选择存储引擎？',
        options: [
          { id: 'opt_pg', label: 'PostgreSQL（推荐）' },
          { id: 'opt_sqlite', label: 'SQLite' },
        ],
        multiSelect: false,
      },
      {
        id: 'q_features',
        question: '需要启用哪些特性？',
        options: [
          { id: 'opt_wal', label: 'WAL 模式' },
          { id: 'opt_fts', label: '全文检索' },
        ],
        multiSelect: true,
        allowOther: true,
      },
      {
        id: 'q_deploy',
        question: '部署目标环境？',
        options: [
          { id: 'opt_local', label: '本地桌面' },
          { id: 'opt_cloud', label: '云端容器' },
        ],
        multiSelect: false,
      },
    ],
  };
}

describe('QuestionCard draft progress across session switches', () => {
  it('retains step 3 answers across unmount/remount when submission fails, and clears draft only after successful resolution', async () => {
    host = document.createElement('div');
    document.body.append(host);

    const respondQuestionApi = vi
      .fn<(sid: string, qid: string, resp: QuestionResponse) => Promise<void>>()
      .mockRejectedValueOnce(new Error('network unavailable'))
      .mockResolvedValueOnce();
    initClientApi({ respondQuestion: respondQuestionApi } as unknown as KimiWebApi);

    const question = multiStepQuestion('q-remount', 's-1');
    sessionsStore().activeSessionId = 's-1';
    approvalsStore().setSessionQuestions('s-1', [question]);
    const { respondQuestion } = useApprovalActions();

    const mountOnce = (): void => {
      app = createApp({
        render: () =>
          h(QuestionCard, {
            question: multiStepQuestion('q-remount', 's-1'),
            busyKind: approvalsStore().pendingQuestionActions['q-remount'],
            onAnswer: (qid: string, resp: QuestionResponse) => {
              void respondQuestion(qid, resp);
            },
          }),
      });
      app.use(createKimiI18n({ locale: 'zh' }));
      app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
      app.mount(host!);
    };

    mountOnce();
    await nextTick();

    expect(host.querySelector('.qh-chip')?.textContent).toBe('1');
    const q1Options = [...host.querySelectorAll<HTMLElement>('.qopt')];
    q1Options[1]!.click();
    await nextTick();
    host.querySelector<HTMLButtonElement>('.qmain')!.click();
    await nextTick();

    expect(host.querySelector('.qh-chip')?.textContent).toBe('2');
    const q2Options = [...host.querySelectorAll<HTMLElement>('.qopt')];
    q2Options[0]!.click();
    await nextTick();
    const otherField = host.querySelector<HTMLInputElement | HTMLTextAreaElement>('.other-input')!;
    otherField.focus();
    otherField.value = '支持离线增量同步';
    otherField.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();

    host.querySelector<HTMLButtonElement>('.qmain')!.click();
    await nextTick();
    expect(host.querySelector('.qh-chip')?.textContent).toBe('3');
    host.querySelectorAll<HTMLElement>('.qopt')[0]!.click();
    await nextTick();

    host.querySelector<HTMLButtonElement>('.qmain')!.click();
    await Promise.resolve();
    await nextTick();

    expect(respondQuestionApi).toHaveBeenCalledTimes(1);
    expect(approvalsStore().questionsBySession['s-1']).toHaveLength(1);
    expect(getQuestionDraft('q-remount')?.step).toBe(2);

    app!.unmount();
    app = null;

    mountOnce();
    await nextTick();

    expect(host.querySelector('.qh-chip')?.textContent).toBe('3');
    expect(host.querySelector('.qtitle')?.textContent).toBe('部署目标环境？');
    expect([...host.querySelectorAll('.qopt.selected .qopt-label')].map((el) => el.textContent ?? '')).toEqual([
      '本地桌面',
    ]);

    host.querySelector<HTMLButtonElement>('.qback')!.click();
    await nextTick();
    expect(host.querySelector('.qh-chip')?.textContent).toBe('2');
    expect(host.querySelector<HTMLInputElement | HTMLTextAreaElement>('.other-input')?.value).toBe('支持离线增量同步');
    expect(
      [...host.querySelectorAll('.qopt.selected .qopt-label')].map((el) => el.textContent ?? ''),
    ).toContain('WAL 模式');

    host.querySelector<HTMLButtonElement>('.qback')!.click();
    await nextTick();
    expect(host.querySelector('.qh-chip')?.textContent).toBe('1');
    expect([...host.querySelectorAll('.qopt.selected .qopt-label')].map((el) => el.textContent ?? '')).toEqual([
      'SQLite',
    ]);

    host.querySelector<HTMLButtonElement>('.qmain')!.click();
    await nextTick();
    host.querySelector<HTMLButtonElement>('.qmain')!.click();
    await nextTick();
    host.querySelector<HTMLButtonElement>('.qmain')!.click();
    await Promise.resolve();
    await nextTick();

    expect(respondQuestionApi).toHaveBeenCalledTimes(2);
    expect(respondQuestionApi).toHaveBeenLastCalledWith('s-1', 'q-remount', {
      method: 'click',
      answers: {
        q_db: { kind: 'single', optionId: 'opt_sqlite' },
        q_features: { kind: 'multiWithOther', optionIds: ['opt_wal'], otherText: '支持离线增量同步' },
        q_deploy: { kind: 'single', optionId: 'opt_local' },
      },
    });
    expect(approvalsStore().questionsBySession['s-1']).toEqual([]);
    expect(getQuestionDraft('q-remount')).toBeUndefined();
  });

  it('keeps independent progress across sessions, retains draft when dismiss fails, and clears it on success or already-resolved', async () => {
    host = document.createElement('div');
    document.body.append(host);

    const dismissQuestionApi = vi
      .fn<(sid: string, qid: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('server error'))
      .mockRejectedValueOnce(new DaemonApiError({ code: 40902, msg: 'already resolved', requestId: 'req-1' }));
    initClientApi({ dismissQuestion: dismissQuestionApi } as unknown as KimiWebApi);

    const questionA = multiStepQuestion('q-session-a', 's-a');
    const questionB = multiStepQuestion('q-session-b', 's-b');
    approvalsStore().setSessionQuestions('s-a', [questionA]);
    approvalsStore().setSessionQuestions('s-b', [questionB]);
    sessionsStore().activeSessionId = 's-a';
    const activeQuestion = ref<UIQuestion>(questionA);
    const { dismissQuestion } = useApprovalActions();

    app = createApp({
      render: () =>
        h(QuestionCard, {
          question: activeQuestion.value,
          busyKind: approvalsStore().pendingQuestionActions[activeQuestion.value.questionId],
          onDismiss: (qid: string) => {
            void dismissQuestion(qid);
          },
        }),
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
    app.mount(host);
    await nextTick();

    host.querySelectorAll<HTMLElement>('.qopt')[1]!.click();
    await nextTick();
    host.querySelector<HTMLButtonElement>('.qmain')!.click();
    await nextTick();
    expect(host.querySelector('.qh-chip')?.textContent).toBe('2');

    sessionsStore().activeSessionId = 's-b';
    activeQuestion.value = questionB;
    await nextTick();
    expect(host.querySelector('.qh-chip')?.textContent).toBe('1');
    expect([...host.querySelectorAll('.qopt.selected .qopt-label')].map((el) => el.textContent ?? '')).toEqual([
      'PostgreSQL（推荐）',
    ]);
    host.querySelector<HTMLButtonElement>('.qmin')!.click();
    await nextTick();
    expect(host.querySelector('.qcard')?.classList.contains('minimized')).toBe(true);

    host.querySelector<HTMLButtonElement>('.qclose')!.click();
    await Promise.resolve();
    await nextTick();
    expect(dismissQuestionApi).toHaveBeenCalledTimes(1);
    expect(approvalsStore().questionsBySession['s-b']).toHaveLength(1);
    expect(getQuestionDraft('q-session-b')?.minimized).toBe(true);

    sessionsStore().activeSessionId = 's-a';
    activeQuestion.value = questionA;
    await nextTick();
    expect(host.querySelector('.qcard')?.classList.contains('minimized')).toBe(false);
    expect(host.querySelector('.qh-chip')?.textContent).toBe('2');

    sessionsStore().activeSessionId = 's-b';
    activeQuestion.value = questionB;
    await nextTick();
    expect(host.querySelector('.qcard')?.classList.contains('minimized')).toBe(true);

    host.querySelector<HTMLButtonElement>('.qclose')!.click();
    await Promise.resolve();
    await nextTick();
    expect(dismissQuestionApi).toHaveBeenCalledTimes(2);
    expect(approvalsStore().questionsBySession['s-b']).toEqual([]);
    expect(getQuestionDraft('q-session-b')).toBeUndefined();
    expect(getQuestionDraft('q-session-a')?.step).toBe(1);

    approvalsStore().applyQuestionsDiff({});
    expect(getQuestionDraft('q-session-a')).toBeUndefined();
  });

  it('caps in-memory question drafts at 100 entries with LRU eviction', () => {
    for (let i = 0; i < 105; i++) {
      saveQuestionDraft(`q-cap-${i}`, {
        fingerprint: `fp-${i}`,
        step: i % 3,
        minimized: false,
        answers: {},
        otherTexts: {},
        seededQuestionIds: [],
      });
    }
    expect(getQuestionDraft('q-cap-0')).toBeUndefined();
    expect(getQuestionDraft('q-cap-4')).toBeUndefined();
    expect(getQuestionDraft('q-cap-5')?.step).toBe(5 % 3);
    expect(getQuestionDraft('q-cap-104')?.step).toBe(104 % 3);
  });
});
