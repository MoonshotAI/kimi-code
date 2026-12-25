import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';
import { getClientApi } from '@moonshot-ai/app-client/client';
import { projectsStore } from '@moonshot-ai/app-client/stores';
import { createImageObjectUrl, releaseImageObjectUrl } from '@moonshot-ai/app-core/lib';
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

function readContent(projectId: string, item: FileItem, signal: AbortSignal, head?: number): Promise<Blob> {
  return projectsStore().downloadFile(projectId, item.fileId, {
    signal,
    ...(item.path === undefined ? {} : { path: item.path }),
    ...(head === undefined ? {} : { head }),
  });
}

async function readHead(projectId: string, item: FileItem, signal: AbortSignal): Promise<string> {
  if (item.content !== undefined) return item.content.slice(0, HEAD_BYTES);
  const blob = await readContent(projectId, item, signal, HEAD_BYTES);
  const text = await blob.slice(0, HEAD_BYTES).text();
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

function plainLine(line: string): string {
  return line
    .replace(/^\s*>\s?/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])[*_](?=\S)(.+?)(?<=\S)[*_](?![\w*])/g, '$1$2')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/`([^`]*)`/g, '$1');
}

export function previewLines(text: string, prose: boolean): PreviewLine[] {
  return text
    .split(/\r?\n/)
    .filter((line) => !prose || line.trim().length > 0)
    .slice(0, 8)
    .map((line) => {
      if (!prose) return { text: line, heading: false };
      return /^#{1,6}\s/.test(line)
        ? { text: plainLine(line.replace(/^#+\s+/, '')), heading: true }
        : { text: plainLine(line), heading: false };
    });
}

export function titleOfPdf(name: string): string {
  const base = name.slice(0, name.length - extensionOf(name).length - 1).replaceAll(/[-_]+/g, ' ');
  return base.charAt(0).toUpperCase() + base.slice(1);
}

export function usePreview(
  el: Ref<HTMLElement | null>,
  projectId: () => string,
  item: () => FileItem,
  need: () => 'text' | 'folder' | 'image' | undefined,
): { text: Ref<string>; image: Ref<string>; children: Ref<FileItem[]>; done: Ref<boolean> } {
  const text = ref('');
  const image = ref('');
  const children = ref<FileItem[]>([]);
  const done = ref(false);
  const visible = ref(false);
  let observer: IntersectionObserver | undefined;
  let request: AbortController | undefined;

  function setImage(blob?: Blob): void {
    if (image.value !== '') releaseImageObjectUrl(image.value);
    image.value = blob === undefined ? '' : createImageObjectUrl(blob);
  }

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
        } else if (wanted === 'image') {
          const blob = await readContent(projectId(), item(), signal);
          if (!signal.aborted) setImage(blob);
        } else {
          const value = await readFolder(projectId(), item(), signal);
          if (!signal.aborted) children.value = value;
        }
      });
    } catch {
      if (!signal.aborted) {
        text.value = '';
        setImage();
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
    setImage();
  });

  return { text, image, children, done };
}
