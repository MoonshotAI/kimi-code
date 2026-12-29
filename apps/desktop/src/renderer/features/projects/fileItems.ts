import type {
  AppProjectFile,
  AppProjectFileKind,
  AppProjectFileSearchHit,
  AppProjectFolderEntry,
  AppProjectOutcomeEntry,
  AppProjectOutput,
} from '../../core/api';
import { formatMessageTime } from '../../core/lib';

export interface FileMaker {
  readonly threadId: string;
  readonly title: string;
}

export interface FileItem {
  readonly key: string;
  readonly fileId: string;
  readonly path?: string;
  readonly kind: AppProjectFileKind;
  readonly name: string;
  readonly at: string;
  readonly size?: number;
  readonly count?: number;
  readonly missing?: boolean;
  readonly mimeType?: string;
  readonly content?: string;
  readonly target?: string;
  readonly parents?: readonly string[];
  readonly top?: boolean;
  readonly made?: boolean;
  readonly maker?: FileMaker;
  readonly note?: string;
  readonly outputsFolder?: boolean;
  readonly result?: AppProjectOutcomeEntry;
}

export const OUTCOME_FILE_ID_PREFIX = 'outcome:';

const COUNT_CAP = 10000;
const IMAGE_EXTENSIONS = /^(?:png|jpe?g|gif|webp|svg|avif|bmp|ico)$/;
const DATA_EXTENSIONS = /^(?:zip|json|csv|tsv|bib|gz|tar|tgz|7z|rar|dmg|sqlite|db|parquet|xlsx?)$/;
const BINARY_EXTENSIONS =
  /^(?:zip|gz|tar|tgz|7z|rar|dmg|sqlite|db|parquet|xlsx?|docx?|pptx?|key|numbers|pages|mp[34]|m4[av]|mov|wav|webm|ogg|flac|woff2?|ttf|otf|exe|dll|so|dylib|wasm|bin|psd|sketch|fig|heic|tiff?)$/;
const PROSE_EXTENSIONS = /^(?:md|mdx|markdown|txt)$/;

export function extensionOf(name: string): string {
  return /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
}

export function isImage(item: Pick<FileItem, 'kind' | 'name' | 'mimeType'>): boolean {
  if (item.kind !== 'file') return false;
  return IMAGE_EXTENSIONS.test(extensionOf(item.name)) || item.mimeType?.startsWith('image/') === true;
}

const VIDEO_EXTENSIONS = /^(?:mp4|m4v|webm|mov|ogv)$/;

export function mediaKind(item: Pick<FileItem, 'kind' | 'name' | 'mimeType' | 'missing'>): 'image' | 'video' | undefined {
  if (item.kind !== 'file' || item.missing) return undefined;
  if (isImage(item)) return 'image';
  if (item.mimeType?.startsWith('video/') === true || VIDEO_EXTENSIONS.test(extensionOf(item.name))) return 'video';
  return undefined;
}

export type PreviewKind = 'missing' | 'folder' | 'link' | 'image' | 'pdf' | 'prose' | 'code' | 'none';

export function previewKind(item: FileItem): PreviewKind {
  if (item.missing) return 'missing';
  if (item.kind === 'folder' || item.kind === 'link') return item.kind;
  if (item.kind === 'text') return 'prose';
  if (isImage(item)) return 'image';
  const extension = extensionOf(item.name);
  if (extension === 'pdf') return 'pdf';
  if (BINARY_EXTENSIONS.test(extension) || item.size === 0) return 'none';
  return PROSE_EXTENSIONS.test(extension) ? 'prose' : 'code';
}

export function fileIconName(item: FileItem): string {
  if (item.kind === 'folder') return 'folder-closed';
  if (item.kind === 'link') return 'link';
  if (isImage(item)) return 'image';
  return DATA_EXTENSIONS.test(extensionOf(item.name)) ? 'file' : 'file-text';
}

function textSize(content: string | undefined): number | undefined {
  return content === undefined ? undefined : new TextEncoder().encode(content).length;
}

export function itemOfFile(file: AppProjectFile): FileItem {
  return {
    key: file.id,
    fileId: file.id,
    kind: file.kind,
    name: file.name,
    at: file.createdAt,
    size: file.size ?? textSize(file.content),
    count: file.childCount,
    missing: file.missing,
    mimeType: file.mimeType,
    content: file.content,
    target: file.path,
    top: true,
  };
}

export function itemOfOutput(output: AppProjectOutput, outputsDir?: string, maker?: FileMaker): FileItem {
  const relative = output.path.replace(/^outputs[\\/]/, '');
  return {
    key: output.id,
    fileId: output.id,
    kind: 'file',
    name: output.name,
    at: output.updatedAt,
    size: output.size,
    mimeType: output.mimeType,
    target: outputsDir === undefined ? undefined : joinPath(outputsDir, relative),
    top: true,
    made: true,
    ...(maker === undefined ? {} : { maker }),
  };
}

export function itemOfEntry(fileId: string, root: AppProjectFile | undefined, entry: AppProjectFolderEntry): FileItem {
  return {
    key: `${fileId}:${entry.path}`,
    fileId,
    path: entry.path,
    kind: entry.isDirectory ? 'folder' : 'file',
    name: entry.name,
    at: entry.updatedAt,
    size: entry.size,
    count: entry.childCount,
    mimeType: entry.mimeType,
    target: root === undefined ? undefined : joinPath(root.path, entry.path),
  };
}

export function itemOfHit(hit: AppProjectFileSearchHit, root: AppProjectFile | undefined): FileItem {
  const path = hit.path ?? '';
  return {
    key: `${hit.fileId}:${path}`,
    fileId: hit.fileId,
    path,
    kind: hit.isDirectory ? 'folder' : 'file',
    name: hit.name,
    at: hit.updatedAt,
    size: hit.size,
    target: root === undefined ? undefined : joinPath(root.path, path),
    parents: [...(root === undefined ? [] : [root.name]), ...pathParts(path).slice(0, -1)],
  };
}

export function pathParts(path: string | undefined): string[] {
  return (path ?? '').split(/[\\/]/).filter((part) => part.length > 0);
}

export function joinPath(root: string, relative: string): string {
  const separator = root.includes('\\') && !root.includes('/') ? '\\' : '/';
  return [root.replace(/[\\/]+$/, ''), ...pathParts(relative)].join(separator);
}

export function foldersFirst(items: readonly FileItem[]): FileItem[] {
  return [...items.filter((i) => i.kind === 'folder'), ...items.filter((i) => i.kind !== 'folder')];
}

export function newestFirst<T extends { at: string }>(items: readonly T[]): T[] {
  return items.toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

export function filesAdded(files: readonly AppProjectFile[]): FileItem[] {
  return foldersFirst(newestFirst(files.map(itemOfFile)));
}

export function filesMade(
  outputs: readonly AppProjectOutput[],
  files: readonly AppProjectFile[],
  threads: readonly { readonly id: string; readonly title: string }[],
  outputsDir?: string,
): FileItem[] {
  const kept = new Set(files.map((file) => file.path));
  const titles = new Map(threads.map((thread) => [thread.id, thread.title]));
  const items = outputs.map((output) => {
    const title = output.threadId === undefined ? undefined : titles.get(output.threadId);
    return itemOfOutput(output, outputsDir, title === undefined ? undefined : { threadId: output.threadId!, title });
  });
  return newestFirst(items.filter((item) => item.target === undefined || !kept.has(item.target)));
}

function makerOf(threadId: string | undefined, titles: ReadonlyMap<string, string>): FileMaker | undefined {
  const title = threadId === undefined ? undefined : titles.get(threadId);
  return title === undefined ? undefined : { threadId: threadId!, title };
}

function itemOfOutcome(entry: AppProjectOutcomeEntry, maker?: FileMaker): FileItem {
  return {
    key: entry.id,
    fileId: entry.id,
    kind: entry.kind,
    name: entry.name,
    at: entry.replacedAt ?? entry.addedAt,
    size: entry.size,
    count: entry.childCount,
    mimeType: entry.mimeType,
    target: entry.path,
    top: true,
    made: true,
    result: entry,
    ...(entry.note === undefined ? {} : { note: entry.note }),
    ...(maker === undefined ? {} : { maker }),
  };
}

export function filesInOutcome(
  entries: readonly AppProjectOutcomeEntry[],
  threads: readonly { readonly id: string; readonly title: string }[],
): FileItem[] {
  const titles = new Map(threads.map((thread) => [thread.id, thread.title]));
  return newestFirst(entries.map((entry) => itemOfOutcome(entry, makerOf(entry.threadId, titles))));
}

export function otherOutputs(
  outputs: readonly AppProjectOutput[],
  files: readonly AppProjectFile[],
  threads: readonly { readonly id: string; readonly title: string }[],
  outputsDir?: string,
): FileItem[] {
  const kept = new Set(files.map((file) => file.path));
  const titles = new Map(threads.map((thread) => [thread.id, thread.title]));
  const folders = new Map<string, { children: Set<string>; size: number; at: string; threads: Set<string | undefined> }>();
  const loose: FileItem[] = [];
  for (const output of outputs) {
    const parts = pathParts(output.path.replace(/^outputs[\\/]/, ''));
    if (parts.length <= 1) {
      loose.push(itemOfOutput(output, outputsDir, makerOf(output.threadId, titles)));
      continue;
    }
    const folder = folders.get(parts[0]!) ?? { children: new Set(), size: 0, at: output.updatedAt, threads: new Set() };
    folder.children.add(parts[1]!);
    folder.size += output.size;
    if (Date.parse(output.updatedAt) > Date.parse(folder.at)) folder.at = output.updatedAt;
    folder.threads.add(output.threadId);
    folders.set(parts[0]!, folder);
  }
  const subfolders = [...folders].map(([name, folder]): FileItem => {
    const [threadId] = folder.threads;
    const maker = folder.threads.size === 1 ? makerOf(threadId, titles) : undefined;
    return {
      key: `output:${name}`,
      fileId: `output:${name}`,
      kind: 'folder',
      name,
      at: folder.at,
      count: folder.children.size,
      target: outputsDir === undefined ? undefined : joinPath(outputsDir, name),
      top: true,
      made: true,
      outputsFolder: true,
      ...(maker === undefined ? {} : { maker }),
    };
  });
  return newestFirst([...subfolders, ...loose].filter((item) => item.target === undefined || !kept.has(item.target)));
}

export function nameMatches(name: string, query: string): boolean {
  return name.toLowerCase().includes(query.trim().toLowerCase());
}

export function formatSize(bytes: number): string {
  if (bytes < 1024 ** 2) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const [value, unit] = bytes < 1024 ** 3 ? [bytes / 1024 ** 2, 'MB'] : [bytes / 1024 ** 3, 'GB'];
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${unit}`;
}

type Translate = (key: string, named: Record<string, unknown>, plural: number) => string;

export function metaOf(item: FileItem, t: Translate): string {
  if (item.missing) return t('projectDetails.files.notFound', {}, 1);
  if (item.kind === 'link') return t('projectDetails.files.link', {}, 1);
  if (item.kind === 'folder') {
    if (item.count === undefined) return t('projectDetails.files.folder', {}, 1);
    if (item.count >= COUNT_CAP) return t('projectDetails.files.manyCount', { count: COUNT_CAP }, COUNT_CAP);
    return t('projectDetails.files.count', { count: item.count }, item.count);
  }
  if (item.size !== undefined) return formatSize(item.size);
  return item.kind === 'text' ? t('projectDetails.files.text', {}, 1) : '';
}

function typeOf(item: FileItem, t: Translate): string {
  if (item.kind === 'folder') return t('projectDetails.files.folder', {}, 1);
  const extension = extensionOf(item.name);
  if (extension === '') return t('projectDetails.files.file', {}, 1);
  if (/^(?:md|mdx|markdown)$/.test(extension)) return 'Markdown';
  if (extension === 'txt') return t('projectDetails.files.text', {}, 1);
  return isImage(item) ? t('projectDetails.files.imageType', { type: extension.toUpperCase() }, 1) : extension.toUpperCase();
}

function timeOf(iso: string, t: Translate): string {
  const time = formatMessageTime(iso, t('conversation.yesterday', {}, 1));
  return /^\d\d:\d\d$/.test(time) ? `${t('projectDetails.files.today', {}, 1)} ${time}` : time;
}

export function aboutResult(item: FileItem, t: Translate): string | undefined {
  const { result } = item;
  if (result === undefined) return undefined;
  const text = (key: string, named: Record<string, unknown> = {}, plural = 1): string => t(`projectDetails.files.${key}`, named, plural);
  const facts = [
    typeOf(item, t),
    result.fileCount === undefined ? undefined : text('fileCount', { count: result.fileCount }, result.fileCount),
    result.size === undefined ? undefined : formatSize(result.size),
  ];
  const added = timeOf(result.addedAt, t);
  const replaced = result.replacedAt === undefined ? added : timeOf(result.replacedAt, t);
  return [
    item.name,
    item.note,
    facts.filter((fact) => fact !== undefined).join(text('comma')),
    item.maker && text('madeBy', { thread: item.maker.title }),
    text('addedAt', { time: added }),
    replaced !== added && text('replacedAt', { time: replaced }),
    result.copiedFrom && text('copiedFrom', { path: result.copiedFrom }),
    result.writtenAsText && text(result.threadId === undefined ? 'writtenByCoordinator' : 'writtenBySession'),
  ].filter(Boolean).join('\n');
}

export function formatDay(iso: string, locale: string, today: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  if (date.toDateString() === now.toDateString()) return today;
  return new Intl.DateTimeFormat(
    locale,
    date.getFullYear() === now.getFullYear()
      ? { month: 'short', day: 'numeric' }
      : { month: 'short', year: 'numeric' },
  ).format(date);
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
