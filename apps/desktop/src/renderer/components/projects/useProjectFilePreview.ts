import { onScopeDispose } from 'vue';
import type { AppProjectOutput } from '@moonshot-ai/app-core/api';
import type { FilePreviewRequest } from '@moonshot-ai/app-core/client';
import { projectsStore } from '@moonshot-ai/app-client/stores';
import { isWindowsPath } from '@moonshot-ai/app-core/lib';
import type { OpenMediaRequest } from '../../types';
import type { ProjectShell } from './useProjectShell';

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
}): (request: { fileId: string; path?: string }) => void {
  const urls: string[] = [];
  onScopeDispose(() => { for (const url of urls) URL.revokeObjectURL(url); });

  async function previewMedia(projectId: string, output: AppProjectOutput, kind: 'image' | 'video'): Promise<void> {
    const url = URL.createObjectURL(await projectsStore().downloadFile(projectId, output.id));
    urls.push(url);
    options.openMedia({ media: { kind, url, name: output.name } });
  }

  function previewOutput(projectId: string, outputsDir: string, output: AppProjectOutput): void {
    const kind = /^(image|video)\//.exec(output.mimeType ?? '')?.[1] as 'image' | 'video' | undefined;
    if (kind !== undefined) void previewMedia(projectId, output, kind).catch(options.notifyError);
    else options.openFile({ path: projectEntryPath(outputsDir, output.id.replace(/^output:/, '')) });
  }

  return ({ fileId, path }) => {
    const id = options.shell.projectId.value;
    const project = options.shell.project.value;
    if (id === undefined || project === undefined) return;
    const file = project.files.find((item) => item.id === fileId);
    if (file === undefined) {
      const output = project.outputs.find((item) => item.id === fileId);
      if (output !== undefined) previewOutput(id, project.paths.outputsDir, output);
      return;
    }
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
