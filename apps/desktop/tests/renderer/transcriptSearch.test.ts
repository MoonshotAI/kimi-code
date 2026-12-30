// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import TranscriptSearch from '../../src/renderer/components/chat/TranscriptSearch.vue';
import { createKimiI18n } from '../../src/renderer/i18n';

const reveal = vi.fn<(range: Range) => void>();
const unfolded = ref(false);
let host: HTMLElement;
let app: App;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal('ResizeObserver', undefined);
  Range.prototype.getClientRects = () => [new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList;
  unfolded.value = false;
  reveal.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  const pane = ref<HTMLElement | null>(null);
  app = createApp({
    render: () => [
      h('div', { ref: pane }, h('div', { class: 'chat' }, h('div', {
        class: { open: unfolded.value },
        onBeforematch: (event: Event) => {
          if (unfolded.value) return;
          event.preventDefault();
          unfolded.value = true;
        },
      }, 'All nine routes answer.'))),
      pane.value === null ? null : h(TranscriptSearch, { pane: pane.value, reveal }),
    ],
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  await nextTick();
});

afterEach(() => {
  app.unmount();
  host.remove();
  Reflect.deleteProperty(Range.prototype, 'getClientRects');
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('scrolls to a match in a folded message at the first search, also when unfolding it refreshes the matches', async () => {
  const input = host.querySelector('input')!;
  input.value = 'nine routes';
  input.dispatchEvent(new Event('input'));
  await vi.advanceTimersByTimeAsync(1000);

  expect(unfolded.value).toBe(true);
  expect(reveal).toHaveBeenCalledTimes(1);
  expect(reveal.mock.calls[0]?.[0].toString()).toBe('nine routes');
});
