// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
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
import QuestionCard from '../../../src/renderer/features/chat/QuestionCard.vue';

let app: App | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
  host = null;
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

async function selectedLabels(input: UIQuestion): Promise<string[]> {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(QuestionCard, { question: input }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.mount(host);
  await nextTick();
  return [...host.querySelectorAll('.qopt.selected .qopt-label')].map((el) => el.textContent ?? '');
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
