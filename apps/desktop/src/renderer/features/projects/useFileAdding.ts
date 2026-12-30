import { ref, type Ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { projectUploadLimit, type AppProjectFile } from '../../core/api';
import { hasDesktopBridge, partitionDroppedItems, resolveFilePath } from '../../core/lib';
import { useConfirmDialog } from '../../client/composables';
import { warningsStore } from '../../client/stores';
import { formatSize } from './fileItems';
import { reportFailure } from './reportFailure';
import { projectActions } from '../../client/composables/projectActions';

export type AddKind = 'files' | 'folder' | 'link' | 'text' | 'upload';
export type AddForm = 'file' | 'folder' | 'link' | 'text' | 'locate';

export interface AddRequest {
  readonly form: AddForm;
  readonly file?: AppProjectFile;
}

export interface AddAnswer {
  readonly name: string;
  readonly value: string;
}

type PathKind = 'file' | 'folder';

interface OpenDialogBridge {
  showOpenDialog?: (options: Record<string, unknown>) => Promise<{ canceled: boolean; filePaths: string[] }>;
}

function openDialogBridge(): OpenDialogBridge['showOpenDialog'] {
  return hasDesktopBridge() ? (window as { kimiDesktop?: OpenDialogBridge }).kimiDesktop?.showOpenDialog : undefined;
}

function chooseUploads(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.hidden = true;
    const finish = (): void => {
      const files = [...(input.files ?? [])];
      input.remove();
      resolve(files);
    };
    input.addEventListener('change', finish, { once: true });
    input.addEventListener('cancel', finish, { once: true });
    document.body.append(input);
    input.click();
  });
}

export function webLink(raw: string): string | undefined {
  const trimmed = raw.trim();
  return /^https?:\/\/[^\s/]\S*$/i.test(trimmed) ? trimmed : undefined;
}

function filePathOfUri(uri: string): string | undefined {
  try {
    const url = new URL(uri);
    if (url.protocol !== 'file:') return undefined;
    return decodeURIComponent(url.pathname).replace(/^\/(?=[A-Za-z]:\/)/, '');
  } catch {
    return undefined;
  }
}

export function useFileAdding(projectId: () => string, pickFolder: () => (() => Promise<string | undefined>) | undefined = () => undefined): {
  request: Ref<AddRequest | undefined>;
  busy: Ref<boolean>;
  add: (kind: AddKind) => Promise<void>;
  keep: (path: string) => Promise<boolean>;
  locate: (file: AppProjectFile) => Promise<void>;
  answer: (value: AddAnswer) => Promise<boolean>;
  drop: (event: DragEvent) => Promise<void>;
  paste: (data: DataTransfer) => Promise<void>;
} {
  const { t } = useI18n();
  const { confirm } = useConfirmDialog();
  const request = ref<AddRequest>();
  const busy = ref(false);

  async function run(task: () => Promise<void>): Promise<boolean> {
    busy.value = true;
    try {
      await task();
      return true;
    } catch (error) {
      reportFailure(t, error);
      return false;
    } finally {
      busy.value = false;
    }
  }

  async function pick(kind: PathKind, options: { many?: boolean; defaultPath?: string } = {}): Promise<string[]> {
    const properties = [kind === 'file' ? 'openFile' : 'openDirectory', 'showHiddenFiles'];
    if (options.many) properties.push('multiSelections');
    const result = await openDialogBridge()!({
      title: t('projectDetails.files.add.label'),
      ...(options.defaultPath === undefined ? {} : { defaultPath: options.defaultPath }),
      properties,
    });
    return result.canceled ? [] : result.filePaths;
  }

  async function allowed(paths: readonly string[], kind: PathKind): Promise<string[]> {
    const id = projectId();
    const ready: string[] = [];
    const outside: string[] = [];
    for (const path of paths) {
      const found = await projectActions().checkFileAccess(id, path);
      if (found.status === 'not_found') {
        throw new Error(t('projectDetails.files.missingPath', { path: found.resolvedPath }));
      }
      if (found.status === 'os_permission_denied') {
        const choose = await confirm({
          title: t('projectDetails.files.blockedTitle'),
          message: t('projectDetails.files.blockedBody', { path: found.resolvedPath }),
          confirmLabel: t('projectDetails.files.blockedConfirm'),
          cancelLabel: t('projectDetails.files.add.cancel'),
          variant: 'primary',
        });
        if (!choose || openDialogBridge() === undefined) continue;
        for (const chosen of await pick(kind, { defaultPath: found.resolvedPath })) {
          await projectActions().grantFileAccess(id, chosen);
          ready.push(chosen);
        }
      } else if (found.status === 'outside_workspace') outside.push(found.resolvedPath);
      else ready.push(found.resolvedPath);
    }
    if (outside.length === 0) return ready;
    const ok = await confirm({
      title: t('projectDetails.files.accessTitle', outside.length),
      ...(outside.length === 1
        ? { message: t('projectDetails.files.accessBody', { path: outside[0] }) }
        : {
            blocks: [
              { type: 'text' as const, text: t('projectDetails.files.accessBodyMany') },
              { type: 'list' as const, items: outside },
            ],
          }),
      confirmLabel: t('projectDetails.files.accessConfirm'),
      cancelLabel: t('projectDetails.files.add.cancel'),
      variant: 'primary',
    });
    if (!ok) return ready;
    for (const path of outside) await projectActions().grantFileAccess(id, path);
    return [...ready, ...outside];
  }

  async function addPaths(paths: readonly string[], kind: PathKind): Promise<void> {
    for (const path of await allowed(paths, kind)) await projectActions().addFile(projectId(), { kind, path });
  }

  async function relocate(file: AppProjectFile, path: string): Promise<void> {
    const [target] = await allowed([path], file.kind === 'folder' ? 'folder' : 'file');
    if (target === undefined) return;
    await projectActions().relocateFile(projectId(), file.id, target);
  }

  async function add(kind: AddKind): Promise<void> {
    if (kind === 'link' || kind === 'text') {
      request.value = { form: kind };
      return;
    }
    if (kind === 'upload') {
      const files = await chooseUploads();
      if (files.length > 0) await run(() => addLoose(files));
      return;
    }
    const pathKind = kind === 'files' ? 'file' : 'folder';
    const choose = pickFolder();
    if (pathKind === 'folder' && choose !== undefined) {
      const path = await choose();
      if (path !== undefined) await run(() => addPaths([path], 'folder'));
      return;
    }
    if (openDialogBridge() === undefined) {
      request.value = { form: pathKind };
      return;
    }
    await run(async () => addPaths(await pick(pathKind, { many: true }), pathKind));
  }

  function keep(path: string): Promise<boolean> {
    return run(() => addPaths([path], 'file'));
  }

  async function locate(file: AppProjectFile): Promise<void> {
    const choose = pickFolder();
    if (file.kind === 'folder' && choose !== undefined) {
      const path = await choose();
      if (path !== undefined) await run(() => relocate(file, path));
      return;
    }
    if (openDialogBridge() === undefined) {
      request.value = { form: 'locate', file };
      return;
    }
    await run(async () => {
      const [path] = await pick(file.kind === 'folder' ? 'folder' : 'file');
      if (path !== undefined) await relocate(file, path);
    });
  }

  async function answer({ name, value }: AddAnswer): Promise<boolean> {
    const current = request.value;
    if (current === undefined) return false;
    const named = name.trim() === '' ? {} : { name: name.trim() };
    const ok = await run(async () => {
      if (current.form === 'locate') await relocate(current.file!, value.trim());
      else if (current.form === 'link') await projectActions().addFile(projectId(), { kind: 'link', url: value.trim(), ...named });
      else if (current.form === 'text') await projectActions().addFile(projectId(), { kind: 'text', content: value, ...named });
      else await addPaths([value.trim()], current.form);
    });
    if (ok) request.value = undefined;
    return ok;
  }

  async function upload(file: File): Promise<void> {
    try {
      await projectActions().uploadFile(projectId(), { file, name: file.name });
    } catch (error) {
      const limit = projectUploadLimit(error);
      if (limit === undefined) throw error;
      const title = t('projectDetails.files.tooLarge', { name: file.name, limit: formatSize(limit) });
      warningsStore().pushWarning({ severity: 'error', title });
    }
  }

  async function addLoose(files: readonly File[]): Promise<void> {
    const paths: string[] = [];
    for (const file of files) {
      const path = resolveFilePath(file);
      if (path) paths.push(path);
      else await upload(file);
    }
    if (paths.length > 0) await addPaths(paths, 'file');
  }

  async function addText(data: { uris: string; text: string }): Promise<void> {
    const uris = data.uris.split(/\r?\n/).filter((line) => line.trim() !== '' && !line.startsWith('#'));
    const paths = uris.flatMap((uri) => filePathOfUri(uri) ?? []);
    if (paths.length > 0) return addPaths(paths, 'file');
    const links = (uris.length > 0 ? uris : [data.text]).flatMap((uri) => webLink(uri) ?? []);
    if (links.length > 0) {
      for (const url of links) await projectActions().addFile(projectId(), { kind: 'link', url });
    } else if (data.text.trim() !== '') {
      await projectActions().addFile(projectId(), { kind: 'text', content: data.text.trim() });
    }
  }

  async function drop(event: DragEvent): Promise<void> {
    const { files, folderPaths } = partitionDroppedItems(event);
    const text = {
      uris: event.dataTransfer?.getData('text/uri-list') ?? '',
      text: event.dataTransfer?.getData('text/plain') ?? '',
    };
    await run(async () => {
      if (files.length === 0 && folderPaths.length === 0) return addText(text);
      if (folderPaths.length > 0) await addPaths(folderPaths, 'folder');
      await addLoose(files);
    });
  }

  async function paste(data: DataTransfer): Promise<void> {
    const files = [...data.files];
    const text = { uris: data.getData('text/uri-list'), text: data.getData('text/plain') };
    await run(() => (files.length > 0 ? addLoose(files) : addText(text)));
  }

  return { request, busy, add, keep, locate, answer, drop, paste };
}
