// @vitest-environment jsdom
import { createApp, h, type App } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hasDraggedFiles, useFileDrop, type UseFileDrop, type UseFileDropOptions } from '../../../src/renderer/ui/composables/useFileDrop';

let app: App | undefined;
let host: HTMLDivElement | undefined;

function dragEvent(type: string, dataTransfer?: Partial<DataTransfer>): DragEvent {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true });
  if (dataTransfer !== undefined) Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
  return event as DragEvent;
}

function mountDropZone(options: UseFileDropOptions): { zone: HTMLElement; inner: HTMLElement; drop: UseFileDrop } {
  let drop!: UseFileDrop;
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp({
    setup() {
      drop = useFileDrop(options);
      return () =>
        h(
          'div',
          {
            class: 'zone',
            onDragenter: drop.onDragEnter,
            onDragover: drop.onDragOver,
            onDragleave: drop.onDragLeave,
            onDrop: drop.onDrop,
          },
          [h('div', { class: 'inner' })],
        );
    },
  });
  app.mount(host);
  return { zone: host.querySelector<HTMLElement>('.zone')!, inner: host.querySelector<HTMLElement>('.inner')!, drop };
}

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
});

describe('hasDraggedFiles', () => {
  it('accepts drags whose types include Files and rejects everything else', () => {
    expect(hasDraggedFiles(dragEvent('dragenter', { types: ['Files'] } as unknown as DataTransfer))).toBe(true);
    expect(hasDraggedFiles(dragEvent('dragenter', { types: ['text/plain', 'Files'] } as unknown as DataTransfer))).toBe(true);
    expect(hasDraggedFiles(dragEvent('dragenter', { types: ['text/plain'] } as unknown as DataTransfer))).toBe(false);
    expect(hasDraggedFiles(dragEvent('dragenter'))).toBe(false);
  });
});

describe('useFileDrop', () => {
  it('tracks nested dragenter and dragleave pairs and ignores non-file drags', () => {
    const { zone, inner, drop } = mountDropZone({ onDrop: vi.fn() });

    const text = dragEvent('dragenter', { types: ['text/plain'] } as unknown as DataTransfer);
    zone.dispatchEvent(text);
    expect(text.defaultPrevented).toBe(false);
    expect(drop.isDragging.value).toBe(false);

    const outerEnter = dragEvent('dragenter', { types: ['Files'] } as unknown as DataTransfer);
    zone.dispatchEvent(outerEnter);
    expect(outerEnter.defaultPrevented).toBe(true);
    expect(drop.isDragging.value).toBe(true);

    inner.dispatchEvent(dragEvent('dragenter', { types: ['Files'] } as unknown as DataTransfer));
    zone.dispatchEvent(dragEvent('dragleave', { types: ['Files'] } as unknown as DataTransfer));
    expect(drop.isDragging.value).toBe(true);

    inner.dispatchEvent(dragEvent('dragleave', { types: ['Files'] } as unknown as DataTransfer));
    expect(drop.isDragging.value).toBe(false);
  });

  it('activates on dragover, applies dropEffect, and resets before invoking onDrop', () => {
    const seen: boolean[] = [];
    const onDrop = vi.fn(() => {
      seen.push(drop.isDragging.value);
    });
    const { zone, drop } = mountDropZone({ onDrop, dropEffect: 'copy' });
    const dataTransfer = { types: ['Files'], dropEffect: 'none' } as unknown as DataTransfer;

    const over = dragEvent('dragover', dataTransfer);
    zone.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    expect(dataTransfer.dropEffect).toBe('copy');
    expect(drop.isDragging.value).toBe(true);

    const dropped = dragEvent('drop', dataTransfer);
    zone.dispatchEvent(dropped);
    expect(drop.isDragging.value).toBe(false);
    expect(seen).toEqual([false]);
    expect(onDrop).toHaveBeenCalledWith(dropped);
  });

  it('respects enabled and accept predicates', () => {
    let enabled = false;
    const { zone, drop } = mountDropZone({
      onDrop: vi.fn(),
      enabled: () => enabled,
      accept: (event) => hasDraggedFiles(event) && event.dataTransfer?.types.includes('folder') === true,
    });

    zone.dispatchEvent(dragEvent('dragenter', { types: ['Files', 'folder'] } as unknown as DataTransfer));
    expect(drop.isDragging.value).toBe(false);

    enabled = true;
    const plainFiles = dragEvent('dragover', { types: ['Files'] } as unknown as DataTransfer);
    zone.dispatchEvent(plainFiles);
    expect(plainFiles.defaultPrevented).toBe(false);
    expect(drop.isDragging.value).toBe(false);

    zone.dispatchEvent(dragEvent('dragenter', { types: ['Files', 'folder'] } as unknown as DataTransfer));
    expect(drop.isDragging.value).toBe(true);
  });

  it('stops propagation only when stopPropagation is enabled', () => {
    const leaked: string[] = [];
    const listener = (event: Event): void => {
      leaked.push(event.type);
    };
    document.addEventListener('dragenter', listener);
    document.addEventListener('dragover', listener);
    try {
      const { zone } = mountDropZone({ onDrop: vi.fn() });
      zone.dispatchEvent(dragEvent('dragenter', { types: ['Files'] } as unknown as DataTransfer));
      zone.dispatchEvent(dragEvent('dragover', { types: ['Files'] } as unknown as DataTransfer));
      expect(leaked).toEqual(['dragenter', 'dragover']);

      leaked.length = 0;
      app?.unmount();
      host?.remove();
      const stopping = mountDropZone({ onDrop: vi.fn(), stopPropagation: true });
      stopping.zone.dispatchEvent(dragEvent('dragenter', { types: ['Files'] } as unknown as DataTransfer));
      stopping.zone.dispatchEvent(dragEvent('dragover', { types: ['Files'] } as unknown as DataTransfer));
      expect(leaked).toEqual([]);
    } finally {
      document.removeEventListener('dragenter', listener);
      document.removeEventListener('dragover', listener);
    }
  });

  it('resets when a drag ends or drops outside the target, and unregisters on unmount', () => {
    const { zone, drop } = mountDropZone({ onDrop: vi.fn() });

    zone.dispatchEvent(dragEvent('dragenter', { types: ['Files'] } as unknown as DataTransfer));
    zone.dispatchEvent(dragEvent('dragenter', { types: ['Files'] } as unknown as DataTransfer));
    expect(drop.isDragging.value).toBe(true);
    window.dispatchEvent(new Event('drop'));
    expect(drop.isDragging.value).toBe(false);

    zone.dispatchEvent(dragEvent('dragenter', { types: ['Files'] } as unknown as DataTransfer));
    expect(drop.isDragging.value).toBe(true);
    window.dispatchEvent(new Event('dragend'));
    expect(drop.isDragging.value).toBe(false);

    zone.dispatchEvent(dragEvent('dragenter', { types: ['Files'] } as unknown as DataTransfer));
    app?.unmount();
    app = undefined;
    window.dispatchEvent(new Event('dragend'));
    expect(drop.isDragging.value).toBe(true);
  });

  it('exposes reset for callers that dismiss the drop surface mid-drag', () => {
    const { zone, drop } = mountDropZone({ onDrop: vi.fn() });
    zone.dispatchEvent(dragEvent('dragenter', { types: ['Files'] } as unknown as DataTransfer));
    zone.dispatchEvent(dragEvent('dragenter', { types: ['Files'] } as unknown as DataTransfer));
    drop.reset();
    expect(drop.isDragging.value).toBe(false);
    zone.dispatchEvent(dragEvent('dragleave', { types: ['Files'] } as unknown as DataTransfer));
    expect(drop.isDragging.value).toBe(false);
  });
});
