import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';
import { getClientApi } from '@moonshot-ai/app-client/client';
import { extensionOf, isImage, itemOfEntry, type FileItem } from './fileItems';

const HEAD_BYTES = 2048;
const MAX_ACTIVE = 4;
const MINIS = 4;

let active = 0;
const waiting: Array<() => void> = [];

async function inTurn(signal: AbortSignal, task: () => Promise<void>): Promise<void> {
  while (active >= MAX_ACTIVE) await new Promise<void>((resolve) => waiting.push(resolve));
  if (signal.aborted) {
    waiting.shift()?.();
    return;
  }
  active += 1;
  try {
    await task();
  } finally {
    active -= 1;
    waiting.shift()?.();
  }
}

export function contentUrl(projectId: string, item: FileItem, head?: number): string {
  return getClientApi().getProjectFileContentUrl(projectId, item.fileId, {
    ...(item.path === undefined ? {} : { path: item.path }),
    ...(head === undefined ? {} : { head }),
  });
}

async function readHead(projectId: string, item: FileItem, signal: AbortSignal): Promise<string> {
  if (item.content !== undefined) return item.content.slice(0, HEAD_BYTES);
  const response = await fetch(contentUrl(projectId, item, HEAD_BYTES), { signal });
  if (!response.ok) return '';
  const text = new TextDecoder().decode(new Uint8Array(await response.arrayBuffer()).slice(0, HEAD_BYTES));
  return text.includes('\0') ? '' : text;
}

async function readFolder(projectId: string, item: FileItem, signal: AbortSignal): Promise<FileItem[]> {
  const entries = await getClientApi().listProjectFileEntries(projectId, item.fileId, item.path, {
    background: true,
    signal,
  });
  return entries
    .filter((e) => !e.isDirectory && !e.name.startsWith('.'))
    .map((e) => itemOfEntry(item.fileId, undefined, e))
    .toSorted((a, b) => Number(isImage(b)) - Number(isImage(a)))
    .slice(0, MINIS);
}

export interface PreviewLine {
  readonly text: string;
  readonly heading: boolean;
}

export function previewLines(text: string, prose: boolean): PreviewLine[] {
  return text
    .split(/\r?\n/)
    .filter((line) => !prose || line.trim().length > 0)
    .slice(0, 8)
    .map((line) =>
      prose && /^#{1,6}\s/.test(line)
        ? { text: line.replace(/^#+\s+/, ''), heading: true }
        : { text: line, heading: false },
    );
}

export function titleOfPdf(name: string): string {
  const base = name.slice(0, name.length - extensionOf(name).length - 1).replaceAll(/[-_]+/g, ' ');
  return base.charAt(0).toUpperCase() + base.slice(1);
}

export function usePreview(
  el: Ref<HTMLElement | null>,
  projectId: () => string,
  item: () => FileItem,
  need: () => 'text' | 'folder' | undefined,
): { text: Ref<string>; children: Ref<FileItem[]>; done: Ref<boolean> } {
  const text = ref('');
  const children = ref<FileItem[]>([]);
  const done = ref(false);
  const visible = ref(false);
  let observer: IntersectionObserver | undefined;
  let request: AbortController | undefined;

  async function load(): Promise<void> {
    request?.abort();
    const wanted = need();
    if (!visible.value || wanted === undefined) return;
    const { signal } = (request = new AbortController());
    try {
      await inTurn(signal, async () => {
        if (wanted === 'text') {
          const value = await readHead(projectId(), item(), signal);
          if (!signal.aborted) text.value = value;
        } else {
          const value = await readFolder(projectId(), item(), signal);
          if (!signal.aborted) children.value = value;
        }
      });
    } catch {
      if (!signal.aborted) {
        text.value = '';
        children.value = [];
      }
    } finally {
      if (!signal.aborted) done.value = true;
    }
  }

  watch([visible, () => item().key, () => item().at, () => item().size, () => item().count, need], () => void load());

  onMounted(() => {
    if (typeof IntersectionObserver === 'undefined' || !el.value) {
      visible.value = true;
      return;
    }
    observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        visible.value = true;
        observer?.disconnect();
      },
      { rootMargin: '200px' },
    );
    observer.observe(el.value);
  });
  onBeforeUnmount(() => {
    observer?.disconnect();
    request?.abort();
  });

  return { text, children, done };
}
