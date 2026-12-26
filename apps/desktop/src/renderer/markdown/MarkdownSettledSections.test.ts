// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, reactive, type App } from 'vue';

import { createKimiI18n } from '../i18n';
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

async function mount(props: { text: string; streaming: boolean }) {
  const live = reactive(props);
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp({ render: () => h(Markdown, live) });
  app.use(createKimiI18n({ locale: 'en' }));
  apps.push(app);
  app.mount(host);
  await nextTick();
  const sections = () => [...host.querySelectorAll('.md > .markdown-renderer')];
  const blocks = () => sections().flatMap(root => [...root.children]).filter(el => el.classList.contains('node-slot')).map(el => el.textContent);
  const shows = (text: string) => vi.waitFor(() => { expect(host.textContent).toContain(text); });
  return { live, sections, blocks, shows };
}

it('keeps settled sections in place while the reply grows and after it ends', async () => {
  const { live, sections, shows } = await mount({ text: `${section('One')}## Two\n\nStart`, streaming: true });
  const [first, second] = sections();
  expect(sections()).toHaveLength(2);
  live.text = `${section('One')}${section('Two')}## Three\n\nEnd`;
  await nextTick();
  expect(sections()).toHaveLength(3);
  expect(sections().slice(0, 2)).toEqual([first, second]);
  live.streaming = false;
  await nextTick();
  await shows('End');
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

it('shows the last line of a settled section while the reply is still streaming', async () => {
  const { sections, shows } = await mount({ text: `${section('One')}42\n\n## Two\n\nStart`, streaming: true });
  await shows('Two');
  expect(sections()).toHaveLength(2);
  expect(sections()[0]!.textContent).toContain('42');
});

it('renders the same blocks as an unsplit reply', async () => {
  const text = `${section('One')}${section('Two')}## Three\n\nEnd`;
  const split = await mount({ text, streaming: true });
  split.live.streaming = false;
  const whole = await mount({ text, streaming: false });
  await whole.shows('End');
  expect(split.sections()).toHaveLength(3);
  expect(whole.sections()).toHaveLength(1);
  expect(whole.sections()[0]!.querySelectorAll('li')).toHaveLength(SECTION_MIN_LINES * 2);
  await vi.waitFor(() => { expect(split.blocks()).toEqual(whole.blocks()); });
});

it('does not split a reply that starts with frontmatter', async () => {
  const { sections, shows } = await mount({ text: `---\ntitle: A\n---\n${section('One')}## Two\n\nStart`, streaming: true });
  await shows('Item of One');
  expect(sections()).toHaveLength(1);
});
