// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import { createKimiI18n } from '../../../src/renderer/i18n';

import DiffView from '../../../src/renderer/features/chat/DiffView.vue';
import diffViewSource from '../../../src/renderer/features/chat/DiffView.vue?raw';

let app: App | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
});

describe('DiffView workspace roots', () => {
  it('selects a different root from the panel header', async () => {
    const selectRoot = vi.fn();
    host = document.createElement('div');
    document.body.append(host);
    app = createApp(DiffView, {
      changes: [],
      gitInfo: { branch: 'main', ahead: 0, behind: 0 },
      roots: ['/a', '/b'],
      cwd: '/b',
      onSelectRoot: selectRoot,
    });
    app.use(createKimiI18n({ locale: 'zh' }));
    app.mount(host);
    await nextTick();

    expect(host.querySelector('.files-root-select-name')?.textContent).toBe('b');
    host.querySelector<HTMLButtonElement>('.files-root-select')!.click();
    await nextTick();
    const options = document.body.querySelectorAll<HTMLButtonElement>('.files-root-menu-name');
    expect([...options].map(option => option.textContent)).toEqual(['a', 'b']);
    options[0]!.click();
    expect(selectRoot).toHaveBeenCalledExactlyOnceWith('/a');
  });

  it('removes the root select wrapper padding on the component root', () => {
    const rootStyle = diffViewSource.match(/\.dv-root-select\s*\{([^}]*)\}/)?.[1];

    expect(rootStyle).toContain('padding: 0');
    expect(diffViewSource).not.toContain('.dv-root-select :deep(.files-root-select-wrap)');
  });
});

describe('DiffView mobile word wrap default', () => {
  const originalUA = window.navigator.userAgent;
  beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    Object.defineProperty(window.navigator, 'userAgent', { configurable: true, value: originalUA });
  });

  it('wraps diff lines by default on phones and allows turning wrap off', async () => {
    Object.defineProperty(window.navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    });
    host = document.createElement('div');
    document.body.append(host);
    app = createApp(DiffView, {
      changes: [{ path: 'src/a.ts', status: 'modified' }],
      gitInfo: { branch: 'main', ahead: 0, behind: 0 },
      selectedDiffPath: 'src/a.ts',
      fileDiff: [{ type: 'add', text: 'const value = "long string that wraps on mobile screens";', newNo: 1 }],
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await nextTick();

    expect(host.querySelector('.dv-lines-wrap .hl-code')?.classList.contains('wrap')).toBe(true);
    host.querySelector<HTMLButtonElement>('button[aria-label="Disable word wrap"]')!.click();
    await nextTick();
    expect(host.querySelector('.dv-lines-wrap .hl-code')?.classList.contains('wrap')).toBe(false);
  });
});
