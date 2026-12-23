// @vitest-environment jsdom
import { createApp, h, nextTick, reactive, type App } from 'vue';
import { afterEach, describe, expect, it } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import type { BootStage, ConnectIssue } from '../../../src/renderer/core/lib';

import GlobalLoading from '../../../src/renderer/features/GlobalLoading.vue';

interface LoadingProps {
  stage?: BootStage;
  retries?: number;
  issue?: ConnectIssue | null;
}

let app: App | null = null;

afterEach(() => {
  app?.unmount();
  app = null;
  document.body.innerHTML = '';
});

async function mountLoading(props: LoadingProps): Promise<HTMLElement> {
  const host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(GlobalLoading, props) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  await nextTick();
  const splash = document.querySelector<HTMLElement>('[role="status"][aria-label="Connecting…"]');
  if (splash === null) throw new Error('GlobalLoading rendered no "Connecting…" status');
  return splash;
}

function lineOf(splash: HTMLElement, selector: string): string | undefined {
  return splash.querySelector(selector)?.textContent ?? undefined;
}

describe('GlobalLoading', () => {
  it('counts the retries after the boot stage while the service cannot be reached, and says why', async () => {
    const splash = await mountLoading({
      stage: 'server',
      retries: 2,
      issue: { kind: 'network', message: 'fetch failed' },
    });

    expect(lineOf(splash, '.gload-stage')).toBe('Connecting to the Kimi Code service… (retry 2)');
    expect(lineOf(splash, '.gload-issue')).toBe('Cannot connect');
    expect(lineOf(splash, '.gload-issue-detail')).toBe('Check your network connection and make sure the Kimi Code service is still running.');
  });

  it('shows no retry count before the first retry', async () => {
    const splash = await mountLoading({ stage: 'server', retries: 0, issue: null });

    expect(lineOf(splash, '.gload-stage')).toBe('Connecting to the Kimi Code service…');
    expect(splash.textContent).not.toContain('retry');
    expect(splash.querySelector('.gload-issue')).toBeNull();
  });

  it('updates the count on every retry and keeps it on the stage the boot has reached', async () => {
    const props = reactive<LoadingProps>({ stage: 'server', retries: 1, issue: { kind: 'network', message: 'fetch failed' } });
    const splash = await mountLoading(props);
    expect(lineOf(splash, '.gload-stage')).toBe('Connecting to the Kimi Code service… (retry 1)');

    props.retries = 3;
    await nextTick();
    expect(lineOf(splash, '.gload-stage')).toBe('Connecting to the Kimi Code service… (retry 3)');

    props.stage = 'sessions';
    await nextTick();
    expect(lineOf(splash, '.gload-stage')).toBe('Loading sessions… (retry 3)');
  });
});
