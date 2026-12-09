// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import Msys2PromptDialog from '../../src/renderer/components/dialogs/Msys2PromptDialog.vue';
import { useMsys2Prompt } from '../../src/renderer/composables/useMsys2Prompt';

let app: App | undefined;
let host: HTMLDivElement | undefined;

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

function mount(render: () => ReturnType<typeof h>): void {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, () => defineComponent({ render: () => h('svg') }));
  app.mount(host);
}

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('Msys2PromptDialog', () => {
  it('offers install and skip, and emits the chosen action', async () => {
    const install = vi.fn<() => void>();
    const skip = vi.fn<() => void>();
    mount(() =>
      h(Msys2PromptDialog, {
        open: true,
        onInstall: install,
        onSkip: skip,
      }),
    );
    await flush();

    expect(document.body.textContent).toContain('Set up an MSYS2 shell?');
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('.ui-dialog button')];
    buttons.find((button) => button.textContent?.includes('Install MSYS2'))!.click();
    expect(install).toHaveBeenCalledTimes(1);

    buttons.find((button) => button.textContent?.trim() === 'Skip')!.click();
    expect(skip).toHaveBeenCalledTimes(1);
  });

  it('disables both actions while installing and shows the install error', async () => {
    mount(() =>
      h(Msys2PromptDialog, {
        open: true,
        busy: true,
        error: 'winget-not-found',
      }),
    );
    await flush();

    expect(document.body.textContent).toContain('winget was not found');
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('.ui-dialog button')];
    const install = buttons.find((button) => button.textContent?.includes('Installing'))!;
    const skip = buttons.find((button) => button.textContent?.trim() === 'Skip')!;
    expect(install.disabled).toBe(true);
    expect(skip.disabled).toBe(true);
  });
});

describe('useMsys2Prompt', () => {
  it('opens from the Windows status and records a skip', async () => {
    const skip = vi.fn<() => Promise<boolean>>(() => Promise.resolve(true));
    vi.stubGlobal('kimiDesktop', {
      getMsys2Status: () => Promise.resolve({ shouldPrompt: true, installed: false }),
      installMsys2: () => Promise.resolve({ ok: false }),
      skipMsys2Prompt: skip,
    });
    const Harness = defineComponent({
      setup() {
        const prompt = useMsys2Prompt();
        return () =>
          h('div', { class: 'harness', 'data-open': String(prompt.open.value) }, [
            h('button', { class: 'skip', onClick: () => void prompt.skip() }, 'skip'),
          ]);
      },
    });
    mount(() => h(Harness));
    await flush();

    expect(document.querySelector<HTMLElement>('.harness')?.dataset['open']).toBe('true');
    document.querySelector<HTMLButtonElement>('.skip')!.click();
    await flush();
    expect(skip).toHaveBeenCalledTimes(1);
    expect(document.querySelector<HTMLElement>('.harness')?.dataset['open']).toBe('false');
  });

  it('closes after a successful install', async () => {
    const install = vi.fn<() => Promise<{ ok: boolean; bashPath: string }>>(() =>
      Promise.resolve({
        ok: true,
        bashPath: 'C:\\msys64\\usr\\bin\\bash.exe',
      }),
    );
    vi.stubGlobal('kimiDesktop', {
      getMsys2Status: () => Promise.resolve({ shouldPrompt: true, installed: false }),
      installMsys2: install,
      skipMsys2Prompt: () => Promise.resolve(true),
    });
    const Harness = defineComponent({
      setup() {
        const prompt = useMsys2Prompt();
        return () =>
          h('div', { class: 'harness', 'data-open': String(prompt.open.value) }, [
            h('button', { class: 'install', onClick: () => void prompt.install() }, 'install'),
          ]);
      },
    });
    mount(() => h(Harness));
    await flush();

    document.querySelector<HTMLButtonElement>('.install')!.click();
    await flush();
    expect(install).toHaveBeenCalledTimes(1);
    expect(document.querySelector<HTMLElement>('.harness')?.dataset['open']).toBe('false');
  });
});
