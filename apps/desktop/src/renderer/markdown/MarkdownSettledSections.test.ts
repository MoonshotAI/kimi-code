// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, reactive, ref, type App } from 'vue';

import { TranscriptFollowingKey } from '../core/contracts';
import { createKimiI18n } from '../i18n';
import { MEASURED_SECTION } from './lib/offscreenSections';
import { SECTION_MIN_LINES } from './lib/settledSections';
import Markdown from './Markdown.vue';

vi.mock('markstream-vue', async importOriginal => ({
  ...(await importOriginal<typeof import('markstream-vue')>()),
  enableKatex: () => {},
  enableMermaid: () => {},
}));
vi.mock('./lib/markdownWorkers', () => ({ ensureMarkdownWorkers: () => {} }));

const section = (name: string) => `## ${name}\n\n${`- Item of ${name}\n`.repeat(SECTION_MIN_LINES)}\n`;
const apps: App[] = [];

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});

afterEach(() => {
  for (const app of apps.splice(0)) app.unmount();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

async function mount(props: { text: string; streaming: boolean }, following?: boolean) {
  const live = reactive(props);
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp({ render: () => h(Markdown, live) });
  app.use(createKimiI18n({ locale: 'en' }));
  const follow = ref(following === true);
  if (following !== undefined) app.provide(TranscriptFollowingKey, follow);
  apps.push(app);
  app.mount(host);
  await settle();
  const sections = () => [...host.querySelectorAll('.md > .markdown-renderer')];
  const blocks = () => sections().flatMap(root => [...root.children]).filter(el => el.classList.contains('node-slot')).map(el => el.textContent);
  return { live, follow, sections, blocks };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await nextTick();
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

it('keeps settled sections in place while the reply grows and after it ends', async () => {
  const { live, sections } = await mount({ text: `${section('One')}## Two\n\nStart`, streaming: true });
  const [first, second] = sections();
  expect(sections()).toHaveLength(2);
  live.text = `${section('One')}${section('Two')}## Three\n\nEnd`;
  await settle();
  expect(sections()).toHaveLength(3);
  expect(sections().slice(0, 2)).toEqual([first, second]);
  live.streaming = false;
  await settle();
  expect(sections()).toHaveLength(3);
  expect(sections()[0]).toBe(first);
});

it('shows the rest of a section at once when the next one starts', async () => {
  const { live, sections } = await mount({ text: '## One\n\nStart', streaming: true });
  live.text = `${section('One')}## Two\n\nStart`;
  await nextTick();
  await nextTick();
  expect(sections()).toHaveLength(2);
  expect(sections()[0]!.querySelectorAll('li')).toHaveLength(SECTION_MIN_LINES);
});

it('renders the same blocks as an unsplit reply', async () => {
  const text = `${section('One')}${section('Two')}## Three\n\nEnd`;
  const split = await mount({ text, streaming: true });
  split.live.streaming = false;
  await settle();
  const whole = await mount({ text, streaming: false });
  expect(split.sections()).toHaveLength(3);
  expect(whole.sections()).toHaveLength(1);
  expect(split.blocks()).toEqual(whole.blocks());
});

it('does not split a reply that starts with frontmatter', async () => {
  const { sections } = await mount({ text: `---\ntitle: A\n---\n${section('One')}## Two\n\nStart`, streaming: true });
  expect(sections()).toHaveLength(1);
});

it('lets settled sections skip offscreen work only while the view follows the reply', async () => {
  const text = `${section('One')}## Two\n\nStart`;
  const { live, follow, sections } = await mount({ text, streaming: true }, true);
  const marked = () => sections().map(el => el.hasAttribute(MEASURED_SECTION));
  await vi.waitFor(() => expect(marked()).toEqual([true, false]));
  follow.value = false;
  await nextTick();
  expect(marked()).toEqual([false, false]);
  follow.value = true;
  await vi.waitFor(() => expect(marked()).toEqual([true, false]));
  live.streaming = false;
  await settle();
  expect(marked()).toEqual([false, false]);
});

it('never skips offscreen work outside a followed transcript', async () => {
  const { sections } = await mount({ text: `${section('One')}## Two\n\nStart`, streaming: true });
  await settle();
  expect(sections().some(el => el.hasAttribute(MEASURED_SECTION))).toBe(false);
});
