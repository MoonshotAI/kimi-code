// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ToolMedia } from '../../../src/renderer/core/client/types';

const workspaceLocation = vi.hoisted(() => ({ local: { value: true } }));
const mobileEnv = vi.hoisted(() => ({ value: false }));
const preview = vi.hoisted(() => ({
  open: vi.fn(),
  contextMenu: null as null | ((pos: { x: number; y: number }) => void),
  onZoomChange: undefined as undefined | ((percent: number) => void),
  zoomIn: vi.fn(),
  zoomOut: vi.fn(),
  resetZoom: vi.fn(),
}));

vi.mock('../../../src/renderer/client/lib', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  openImagePreview: (options: {
    images: unknown;
    index: unknown;
    onOpen?: () => void;
    onZoomChange?: (percent: number) => void;
    onImageContextMenu: (pos: { x: number; y: number }) => void;
  }) => {
    preview.open({ images: options.images, index: options.index });
    preview.contextMenu = options.onImageContextMenu;
    preview.onZoomChange = options.onZoomChange;
    options.onZoomChange?.(40);
    options.onOpen?.();
    return {
      close: () => {},
      currentIndex: () => 0,
      currentSrc: () => null,
      zoomIn: preview.zoomIn,
      zoomOut: preview.zoomOut,
      resetZoom: preview.resetZoom,
    };
  },
}));
vi.mock('../../../src/renderer/client/composables/useWorkspaceViews', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/client/composables/useWorkspaceViews')>();
  const { toRef } = await import('vue');
  return {
    ...actual,
    useWorkspaceViews: () => ({ ...actual.useWorkspaceViews(), isLocalWorkspace: toRef(() => workspaceLocation.local.value) }),
  };
});
vi.mock('../../../src/renderer/client/composables/useIsMobile', async () => {
  const { toRef } = await import('vue');
  return { useIsMobile: () => toRef(() => mobileEnv.value) };
});

import { createKimiI18n } from '../../../src/renderer/i18n';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import { OpenWithDefaultAppKey, RevealInFolderKey } from '../../../src/renderer/client/contracts';
import MediaLightbox from '../../../src/renderer/features/chat/MediaLightbox.vue';

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  setActivePinia(createPinia());
  workspaceLocation.local.value = true;
  mobileEnv.value = false;
  preview.open.mockClear();
  preview.contextMenu = null;
  preview.onZoomChange = undefined;
  preview.zoomIn.mockClear();
  preview.zoomOut.mockClear();
  preview.resetZoom.mockClear();
  initClientApi(createFakeKimiWebApi());
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  resetClientApi();
});

function open(
  props: { media: ToolMedia; images?: ToolMedia[] },
  hostActions = false,
  reveal: (path: string) => Promise<boolean> = async () => true,
  locale: 'en' | 'zh' = 'en',
): void {
  app = createApp({ render: () => h(MediaLightbox, props) });
  app.use(createKimiI18n({ locale }));
  if (hostActions) {
    app.provide(RevealInFolderKey, reveal);
    app.provide(OpenWithDefaultAppKey, async () => true);
  }
  app.mount(host);
}

function toolbarButton(label: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll<HTMLButtonElement>('.media-lightbox-toolbar button')].find(
    (button) => button.getAttribute('aria-label') === label,
  );
}

const shotA: ToolMedia = { kind: 'image', url: 'https://media.example/a.png', fileId: 'file-a', sessionId: 'session' };
const shotB: ToolMedia = { kind: 'image', url: 'https://media.example/b.png', fileId: 'file-b', sessionId: 'session' };

it('shows a picture that is not in the gallery on its own instead of the first gallery image', () => {
  const receipt: ToolMedia = { kind: 'image', url: 'data:image/jpeg;base64,AAAA', mimeType: 'image/jpeg' };
  open({ media: receipt, images: [shotA, shotB] });
  expect(preview.open).toHaveBeenCalledExactlyOnceWith({ images: [receipt], index: 0 });
});

it('keeps gallery navigation for a picture that belongs to the gallery', () => {
  open({ media: { ...shotB }, images: [shotA, shotB] });
  expect(preview.open).toHaveBeenCalledExactlyOnceWith({ images: [shotA, shotB], index: 1 });
});

it.each([
  { location: 'local', local: true, visible: true },
  { location: 'remote', local: false, visible: false },
])('offers host actions on a picture only in a $location project', async ({ local, visible }) => {
  workspaceLocation.local.value = local;
  open({ media: { ...shotA, path: '/srv/app/a.png' } }, true);
  preview.contextMenu!({ x: 40, y: 40 });
  await nextTick();
  const items = document.querySelector('.media-preview-menu')?.textContent ?? '';
  expect(items.includes('Reveal in folder')).toBe(visible);
  expect(items.includes('Open with default app')).toBe(visible);
});

it.each([
  {
    location: 'local',
    local: true,
    actions: ['Zoom out', 'Fit to window', 'Zoom in', 'Copy image', 'Save as…', 'Reveal in folder', 'Open with default app', 'Close (Esc)'],
  },
  {
    location: 'remote',
    local: false,
    actions: ['Zoom out', 'Fit to window', 'Zoom in', 'Copy image', 'Save as…', 'Close (Esc)'],
  },
])('shows the picture actions in a toolbar in a $location project', async ({ local, actions }) => {
  workspaceLocation.local.value = local;
  open({ media: { ...shotA, path: '/srv/app/a.png' } }, true);
  await nextTick();
  const labels = [...document.querySelectorAll('.media-lightbox-toolbar button')].map((button) => button.getAttribute('aria-label'));
  expect(labels).toEqual(actions);
});

it('reveals the picture file from the toolbar', async () => {
  const reveal = vi.fn(async (_path: string) => true);
  open({ media: { ...shotA, path: '/srv/app/a.png' } }, true, reveal);
  await nextTick();
  toolbarButton('Reveal in folder')!.click();
  await vi.waitFor(() => expect(reveal).toHaveBeenCalledExactlyOnceWith('/srv/app/a.png'));
});

it('hides reveal in folder on mobile and keeps it on desktop', async () => {
  const media = { ...shotA, path: '/srv/app/a.png' };
  mobileEnv.value = true;
  open({ media }, true);
  await nextTick();
  expect(toolbarButton('Reveal in folder')).toBeUndefined();
  expect(toolbarButton('Open with default app')).toBeDefined();
  preview.contextMenu!({ x: 40, y: 40 });
  await nextTick();
  expect(document.querySelector('.media-preview-menu')?.textContent ?? '').not.toContain('Reveal in folder');

  app?.unmount();
  app = null;
  mobileEnv.value = false;
  open({ media }, true);
  await nextTick();
  expect(toolbarButton('Reveal in folder')).toBeDefined();
});

it('keeps the context menu open on scroll and closes it on resize', async () => {
  open({ media: shotA });
  preview.contextMenu!({ x: 40, y: 40 });
  await nextTick();
  expect(document.querySelector('.media-preview-menu')).not.toBeNull();

  window.dispatchEvent(new Event('scroll'));
  await nextTick();
  expect(document.querySelector('.media-preview-menu')).not.toBeNull();

  window.dispatchEvent(new Event('resize'));
  await nextTick();
  expect(document.querySelector('.media-preview-menu')).toBeNull();
});

it('controls zoom and updates the percentage label from preview zoom updates', async () => {
  open({ media: shotA });
  await nextTick();
  const zoomIn = toolbarButton('Zoom in')!;
  const zoomOut = toolbarButton('Zoom out')!;
  const fit = toolbarButton('Fit to window')!;
  expect(fit.textContent?.trim()).toBe('40%');

  preview.onZoomChange?.(135);
  await nextTick();
  expect(fit.textContent?.trim()).toBe('135%');

  zoomIn.click();
  zoomOut.click();
  fit.click();
  expect(preview.zoomIn).toHaveBeenCalledOnce();
  expect(preview.zoomOut).toHaveBeenCalledOnce();
  expect(preview.resetZoom).toHaveBeenCalledOnce();
});

it('labels zoom controls in Chinese', async () => {
  open({ media: shotA }, false, async () => true, 'zh');
  await nextTick();
  expect(toolbarButton('缩小')).toBeDefined();
  expect(toolbarButton('适应窗口')?.textContent?.trim()).toBe('40%');
  expect(toolbarButton('放大')).toBeDefined();
});
