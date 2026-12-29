// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, describe, expect, it } from 'vitest';
import { Spinner } from '../../../src/renderer/ui';

let app: App | undefined;
let host: HTMLDivElement | undefined;

function mount(props: Record<string, unknown> = {}): HTMLDivElement {
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp({ setup: () => () => h(Spinner, props) });
  app.mount(host);
  return host;
}

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
});

describe('Spinner', () => {
  it('renders the sweep ring by default', async () => {
    const el = mount({ size: 'sm' });
    await nextTick();
    expect(el.querySelector('.ui-spinner--sm.ui-spinner--ring .ui-spinner__ring')).not.toBeNull();
    expect(el.querySelector('svg')).toBeNull();
  });

  it('renders the track and arc circles for the arc variant', async () => {
    const el = mount({ size: 'sm', variant: 'arc' });
    await nextTick();
    expect(el.querySelector('.ui-spinner--sm.ui-spinner--arc svg circle.ui-spinner__track')).not.toBeNull();
    expect(el.querySelector('.ui-spinner--sm.ui-spinner--arc svg circle.ui-spinner__arc')).not.toBeNull();
    expect(el.querySelector('.ui-spinner__ring')).toBeNull();
  });
});
