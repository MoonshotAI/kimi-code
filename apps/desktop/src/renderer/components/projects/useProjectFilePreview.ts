import { onScopeDispose } from 'vue';

const OUTPUT_FILE_ID_PREFIX = 'output:';
import type { AppProjectDetail, AppProjectFile, AppProjectOutput, AppProjectPin } from '../../core/api';
import type { FilePreviewRequest } from '../../core/client';
import { isWindowsPath } from '../../core/lib';
import { PIN_FILE_ID_PREFIX } from '../../features/projects/fileItems';
import type { OpenMediaRequest } from '../../types';
import type { ProjectShell } from './useProjectShell';
import { projectActions } from '../../client/composables/projectActions';

export function projectEntryPath(root: string, relative?: string): string {
  if (relative === undefined || relative === '') return root;
  const separator = isWindowsPath(root) ? '\\' : '/';
  return `${root.replace(/[\\/]+$/, '')}${separator}${separator === '\\' ? relative.replaceAll('/', '\\') : relative}`;
}

export function useProjectFilePreview(options: {
  shell: Pick<ProjectShell, 'projectId' | 'project'>;
  openFile: (request: FilePreviewRequest) => void;
  openMedia: (request: OpenMediaRequest) => void;
  notifyError: (error: unknown) => void;
  notifyMissing: () => void;
}): (request: { fileId: string; path?: string }) => void {
  const urls: string[] = [];
  onScopeDispose(() => { for (const url of urls) URL.revokeObjectURL(url); });

  async function previewMedia(projectId: string, output: AppProjectOutput, kind: 'image' | 'video'): Promise<void> {
    const url = URL.createObjectURL(await projectActions().downloadFile(projectId, output.id));
    urls.push(url);
    options.openMedia({ media: { kind, url, name: output.name } });
  }

  function previewOutput(projectId: string, outputsDir: string, output: AppProjectOutput): void {
    const kind = /^(image|video)\//.exec(output.mimeType ?? '')?.[1] as 'image' | 'video' | undefined;
    if (kind !== undefined) void previewMedia(projectId, output, kind).catch(options.notifyError);
    else options.openFile({ path: projectEntryPath(outputsDir, output.id.slice(OUTPUT_FILE_ID_PREFIX.length)) });
  }

  return ({ fileId, path }) => {
    const id = options.shell.projectId.value;
    const project = options.shell.project.value;
    if (id === undefined || project === undefined) return;
    const entry = projectEntryOf(project, fileId, path);
    if (entry === undefined || (entry.kind === 'pin' && entry.pin.missing === true)) {
      options.notifyMissing();
      return;
    }
    if (entry.kind === 'output') {
      previewOutput(id, project.paths.outputsDir, entry.output);
      return;
    }
    if (entry.kind === 'outputs-folder') {
      options.openFile({ path: projectEntryPath(project.paths.outputsDir, entry.relative) });
      return;
    }
    if (entry.kind === 'pin') {
      options.openFile({ path: projectEntryPath(entry.pin.path, path) });
      return;
    }
    const file = entry.file;
    if (file.kind === 'link') {
      const openExternal = (window as { kimiDesktop?: { openExternal?: (url: string) => Promise<void> } }).kimiDesktop?.openExternal;
      if (openExternal) void openExternal(file.path);
      else window.open(file.path, '_blank', 'noopener');
      return;
    }
    if (file.kind === 'text') {
      options.openFile({ path: file.name, content: file.content ?? '' });
      return;
    }
    options.openFile({ path: projectEntryPath(file.path, path) });
  };
}

type ProjectEntry =
  | { readonly kind: 'file'; readonly file: AppProjectFile }
  | { readonly kind: 'output'; readonly output: AppProjectOutput }
  | { readonly kind: 'outputs-folder'; readonly relative: string }
  | { readonly kind: 'pin'; readonly pin: AppProjectPin };

function projectEntryOf(project: AppProjectDetail, fileId: string, path: string | undefined): ProjectEntry | undefined {
  const file = project.files.find((item) => item.id === fileId);
  if (file !== undefined) return { kind: 'file', file };
  if (fileId.startsWith(OUTPUT_FILE_ID_PREFIX)) {
    const relative = [fileId.slice(OUTPUT_FILE_ID_PREFIX.length), path ?? ''].filter((part) => part !== '').join('/');
    const output = project.outputs.find((item) => item.id === `${OUTPUT_FILE_ID_PREFIX}${relative}`);
    if (output !== undefined) return { kind: 'output', output };
    return path === undefined || path === '' ? undefined : { kind: 'outputs-folder', relative };
  }
  const pin = fileId.startsWith(PIN_FILE_ID_PREFIX) ? project.pins.find((item) => item.id === fileId.slice(PIN_FILE_ID_PREFIX.length)) : undefined;
  return pin === undefined ? undefined : { kind: 'pin', pin };
}
