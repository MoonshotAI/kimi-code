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
import type { UIQuestion } from '../../../src/renderer/core/client/types';
import { clearAllQuestionDrafts } from '../../../src/renderer/client/lib';
import QuestionCard from '../../../src/renderer/features/chat/QuestionCard.vue';

let app: App | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
  host = null;
  clearAllQuestionDrafts();
});

function question(options: { label: string; description?: string }[], multiSelect = false): UIQuestion {
  return {
    questionId: 'q-1',
    sessionId: 's-1',
    questions: [
      {
        id: 'q_0',
        question: 'Which database?',
        options: options.map((option, index) => ({ id: `opt_0_${index}`, ...option })),
        multiSelect,
      },
    ],
  };
}

function checkedLabels(card: HTMLElement): string[] {
  return [...card.querySelectorAll('.qopt.selected .qopt-label')].map((el) => el.textContent ?? '');
}

async function selectedLabels(input: UIQuestion): Promise<string[]> {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(QuestionCard, { question: input }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.mount(host);
  await nextTick();
  return checkedLabels(host);
}

describe('QuestionCard recommended options', () => {
  it('preselects only the option whose label ends with the recommended marker', async () => {
    const selected = await selectedLabels(
      question([
        { label: 'SQLite', description: 'Not recommended for concurrent writes' },
        { label: 'Postgres (Recommended)' },
        { label: 'I recommend asking the team' },
      ]),
    );

    expect(selected).toEqual(['Postgres (Recommended)']);
  });

  it('accepts the full-width Chinese marker and ignores 推荐 elsewhere in the text', async () => {
    const selected = await selectedLabels(
      question([
        { label: '不推荐的方案' },
        { label: '方案 B（推荐）' },
        { label: '方案 C', description: '推荐给小团队' },
      ]),
    );

    expect(selected).toEqual(['方案 B（推荐）']);
  });

  it('preselects every marked option in a multi-select question', async () => {
    const selected = await selectedLabels(
      question(
        [
          { label: 'Lint (Recommended)' },
          { label: 'Typecheck' },
          { label: 'Tests (recommended)' },
        ],
        true,
      ),
    );

    expect(selected).toEqual(['Lint (Recommended)', 'Tests (recommended)']);
  });

  it('preselects nothing when no option is marked', async () => {
    const selected = await selectedLabels(question([{ label: 'Yes' }, { label: 'No' }]));

    expect(selected).toEqual([]);
  });
});

describe('QuestionCard multi-select answers', () => {
  async function mountMulti() {
    const onAnswer = vi.fn();
    const input = question([{ label: 'Lint' }, { label: 'Typecheck' }, { label: 'Tests' }], true);
    input.questions[0]!.allowOther = true;
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({ render: () => h(QuestionCard, { question: input, onAnswer }) });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
    app.mount(host);
    await nextTick();
    const card = host;
    return {
      onAnswer,
      selected: () => checkedLabels(card),
      async toggle(label: string) {
        const row = [...card.querySelectorAll<HTMLElement>('.qopt')].find((el) => el.querySelector('.qopt-label')?.textContent === label);
        if (row === undefined) throw new Error(`No option ${label} on the card`);
        row.click();
        await nextTick();
      },
      async typeOther(text: string) {
        const box = card.querySelector<HTMLInputElement | HTMLTextAreaElement>('.other-input')!;
        box.focus();
        box.value = text;
        box.dispatchEvent(new Event('input', { bubbles: true }));
        await nextTick();
      },
      typed: () => card.querySelector<HTMLInputElement | HTMLTextAreaElement>('.other-input')!.value,
      submitted() {
        card.querySelector<HTMLButtonElement>('button.qmain')!.click();
        expect(onAnswer).toHaveBeenCalledOnce();
        return onAnswer.mock.calls[0]![1].answers['q_0'];
      },
    };
  }

  it('submits only the options left checked after moving with arrows and toggling with Space', async () => {
    const card = await mountMulti();
    async function press(key: string) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      await nextTick();
    }

    for (const key of [' ', 'ArrowDown', ' ', 'ArrowDown', ' ']) await press(key);
    expect.soft(card.selected()).toEqual(['Lint', 'Typecheck', 'Tests']);
    await press('ArrowUp');
    await press(' ');
    expect.soft(card.selected()).toEqual(['Lint', 'Tests']);
    expect(card.onAnswer).not.toHaveBeenCalled();
    await press('Enter');
    expect(card.onAnswer).toHaveBeenCalledExactlyOnceWith('q-1', expect.objectContaining({
      answers: { q_0: { kind: 'multi', optionIds: ['opt_0_0', 'opt_0_2'] } },
    }));
  });

  it('sends the typed answer together with options ticked after it', async () => {
    const card = await mountMulti();
    await card.typeOther('Also run the benchmarks');
    await card.toggle('Lint');
    await card.toggle('Tests');

    expect(card.typed()).toBe('Also run the benchmarks');
    expect(card.submitted()).toEqual({ kind: 'multiWithOther', optionIds: ['opt_0_0', 'opt_0_2'], otherText: 'Also run the benchmarks' });
  });

  it('sends the options ticked before the typed answer', async () => {
    const card = await mountMulti();
    await card.toggle('Lint');
    await card.toggle('Tests');
    await card.typeOther('Also run the benchmarks');

    expect(card.submitted()).toEqual({ kind: 'multiWithOther', optionIds: ['opt_0_0', 'opt_0_2'], otherText: 'Also run the benchmarks' });
  });

  it('sends the options still ticked after one of them is cleared again', async () => {
    const card = await mountMulti();
    await card.toggle('Lint');
    await card.toggle('Typecheck');
    await card.toggle('Tests');
    await card.toggle('Typecheck');

    expect(card.submitted()).toEqual({ kind: 'multi', optionIds: ['opt_0_0', 'opt_0_2'] });
  });

  it('keeps the typed answer when a ticked option is cleared again', async () => {
    const card = await mountMulti();
    await card.toggle('Lint');
    await card.typeOther('Also run the benchmarks');
    await card.toggle('Lint');

    expect(card.submitted()).toEqual({ kind: 'multiWithOther', optionIds: [], otherText: 'Also run the benchmarks' });
  });
});

describe('QuestionCard answers typed with an input method', () => {
  it('stays open while Enter only confirms the letters being composed, then sends the whole answer once', async () => {
    const onAnswer = vi.fn();
    const input = question([{ label: '黑色' }, { label: '白色' }]);
    input.questions[0]!.allowOther = true;
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({ render: () => h(QuestionCard, { question: input, onAnswer }) });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
    app.mount(host);
    await nextTick();
    const box = host.querySelector<HTMLInputElement>('.other-input')!;
    const write = async (text: string) => {
      box.value = text;
      box.dispatchEvent(new Event('input', { bubbles: true }));
      await nextTick();
    };
    const pressEnter = (isComposing: boolean) => box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing, bubbles: true, cancelable: true }));

    box.focus();
    await write('型号04');
    pressEnter(true);
    expect(onAnswer).not.toHaveBeenCalled();
    await write('型号04A，要黑色');
    pressEnter(false);
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('q-1', expect.objectContaining({ answers: { q_0: { kind: 'other', text: '型号04A，要黑色' } } }));
  });
});

describe('QuestionCard with several questions', () => {
  function pair(questionId: string, first: string, second: string): UIQuestion {
    return {
      questionId,
      sessionId: 's-1',
      questions: [
        { id: 'q_0', question: first, options: [{ id: 'opt_0_0', label: 'Staging' }, { id: 'opt_0_1', label: 'Production' }], multiSelect: false },
        { id: 'q_1', question: second, options: [{ id: 'opt_1_0', label: 'All at once' }, { id: 'opt_1_1', label: 'Canary first' }], multiSelect: false },
      ],
    };
  }

  async function mountPair() {
    const asked = ref(pair('q-1', 'Where should it go?', 'How should it roll out?'));
    const onAnswer = vi.fn();
    const onDismiss = vi.fn();
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({ render: () => h(QuestionCard, { question: asked.value, onAnswer, onDismiss }) });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
    app.mount(host);
    await nextTick();
    const card = host;
    return {
      asked,
      onAnswer,
      onDismiss,
      shown: () => ({
        title: card.querySelector('.qtitle')?.textContent,
        selected: [...card.querySelectorAll('.qopt.selected .qopt-label')].map((el) => el.textContent),
      }),
      async pick(label: string) {
        [...card.querySelectorAll<HTMLElement>('.qopt')].find((el) => el.querySelector('.qopt-label')?.textContent === label)!.click();
        await nextTick();
      },
      async press(kind: 'qback' | 'qmain' | 'qmin' | 'qclose' | 'qdismiss') {
        card.querySelector<HTMLButtonElement>(`button.${kind}`)!.click();
        await nextTick();
      },
    };
  }

  it('keeps what was picked when the user goes back a question, and submits both answers', async () => {
    const card = await mountPair();
    await card.pick('Production');
    await card.press('qmain');
    expect(card.shown()).toEqual({ title: 'How should it roll out?', selected: [] });
    await card.pick('Canary first');
    await card.press('qback');
    expect(card.shown()).toEqual({ title: 'Where should it go?', selected: ['Production'] });

    await card.press('qmain');
    expect(card.shown()).toEqual({ title: 'How should it roll out?', selected: ['Canary first'] });
    await card.press('qmain');
    expect(card.onAnswer.mock.calls.map(([id, response]) => [id, response.answers])).toEqual([
      ['q-1', { q_0: { kind: 'single', optionId: 'opt_0_1' }, q_1: { kind: 'single', optionId: 'opt_1_1' } }],
    ]);
  });

  it('can be put aside and brought back with what was picked, and is dismissed only with its own buttons', async () => {
    const card = await mountPair();
    await card.pick('Production');
    await card.press('qmin');
    expect(host!.querySelector('.qcard')!.classList.contains('minimized')).toBe(true);
    expect(card.shown().title).toBe('Where should it go?');
    host!.querySelector<HTMLElement>('.qh')!.click();
    await nextTick();
    expect(host!.querySelector('.qcard')!.classList.contains('minimized')).toBe(false);
    expect(card.shown().selected).toEqual(['Production']);
    expect(card.onDismiss).not.toHaveBeenCalled();
    await card.press('qclose');
    await card.press('qdismiss');
    expect(card.onDismiss.mock.calls.map(([id]) => id)).toEqual(['q-1', 'q-1']);
    expect(card.onAnswer).not.toHaveBeenCalled();
  });

  it('starts a new set of questions from its first one with nothing picked', async () => {
    const card = await mountPair();
    await card.pick('Production');
    await card.press('qmain');
    await card.pick('Canary first');

    card.asked.value = pair('q-2', 'Who should review it?', 'When should it ship?');
    await nextTick();
    expect(card.shown()).toEqual({ title: 'Who should review it?', selected: [] });
    await card.pick('Staging');
    await card.press('qmain');
    expect(card.shown()).toEqual({ title: 'When should it ship?', selected: [] });
  });
});
