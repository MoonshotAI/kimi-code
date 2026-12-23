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
import type { QuestionResponse } from '../../../src/renderer/core/api';
import type { UIQuestion } from '../../../src/renderer/core/client/types';
import QuestionCard from '../../../src/renderer/features/chat/QuestionCard.vue';
import {
  clearAllQuestionDrafts,
  getQuestionDraft,
  saveQuestionDraft,
} from '../../../src/renderer/features/chat/questionDraftState';

let app: App | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
  host = null;
  clearAllQuestionDrafts();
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
  it('preserves step position, single/multi answers, and custom Other text across unmount and remount', async () => {
    host = document.createElement('div');
    document.body.append(host);
    const onAnswer = vi.fn<(qid: string, resp: QuestionResponse) => void>();

    const mountOnce = (): void => {
      app = createApp({
        render: () => h(QuestionCard, { question: multiStepQuestion('q-remount'), onAnswer }),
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

    app!.unmount();
    app = null;

    mountOnce();
    await nextTick();

    expect(host.querySelector('.qh-chip')?.textContent).toBe('3');
    expect(host.querySelector('.qtitle')?.textContent).toBe('部署目标环境？');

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
    host.querySelectorAll<HTMLElement>('.qopt')[0]!.click();
    await nextTick();
    host.querySelector<HTMLButtonElement>('.qmain')!.click();
    await nextTick();

    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('q-remount', {
      method: 'click',
      answers: {
        q_db: { kind: 'single', optionId: 'opt_sqlite' },
        q_features: { kind: 'multiWithOther', optionIds: ['opt_wal'], otherText: '支持离线增量同步' },
        q_deploy: { kind: 'single', optionId: 'opt_local' },
      },
    });
    expect(getQuestionDraft('q-remount')).toBeUndefined();
  });

  it('keeps independent progress when switching props.question between two sessions and clears cache on dismiss', async () => {
    host = document.createElement('div');
    document.body.append(host);
    const activeQuestion = ref<UIQuestion>(multiStepQuestion('q-session-a', 's-a'));
    const onDismiss = vi.fn<(qid: string) => void>();

    app = createApp({
      render: () => h(QuestionCard, { question: activeQuestion.value, onDismiss }),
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

    activeQuestion.value = multiStepQuestion('q-session-b', 's-b');
    await nextTick();
    expect(host.querySelector('.qh-chip')?.textContent).toBe('1');
    expect([...host.querySelectorAll('.qopt.selected .qopt-label')].map((el) => el.textContent ?? '')).toEqual([
      'PostgreSQL（推荐）',
    ]);
    host.querySelector<HTMLButtonElement>('.qmin')!.click();
    await nextTick();
    expect(host.querySelector('.qcard')?.classList.contains('minimized')).toBe(true);

    activeQuestion.value = multiStepQuestion('q-session-a', 's-a');
    await nextTick();
    expect(host.querySelector('.qcard')?.classList.contains('minimized')).toBe(false);
    expect(host.querySelector('.qh-chip')?.textContent).toBe('2');

    activeQuestion.value = multiStepQuestion('q-session-b', 's-b');
    await nextTick();
    expect(host.querySelector('.qcard')?.classList.contains('minimized')).toBe(true);

    host.querySelector<HTMLButtonElement>('.qclose')!.click();
    await nextTick();
    expect(onDismiss).toHaveBeenCalledExactlyOnceWith('q-session-b');
    expect(getQuestionDraft('q-session-b')).toBeUndefined();
    expect(getQuestionDraft('q-session-a')?.step).toBe(1);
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
