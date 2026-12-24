import { onScopeDispose } from 'vue';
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

  async function previewOutput(projectId: string, output: { id: string; name: string; path: string; mimeType?: string }): Promise<void> {
    const blob = await projectsStore().downloadFile(projectId, output.id);
    const mime = output.mimeType || blob.type || '';
    if (mime.startsWith('image/') || mime.startsWith('video/')) {
      const url = URL.createObjectURL(blob);
      urls.push(url);
      options.openMedia({ media: { kind: mime.startsWith('video/') ? 'video' : 'image', url, name: output.name } });
      return;
    }
    options.openFile({ path: output.path || output.name, content: await blob.text() });
  }

  return ({ fileId, path }) => {
    const id = options.shell.projectId.value;
    const project = options.shell.project.value;
    if (id === undefined || project === undefined) return;
    const file = project.files.find((item) => item.id === fileId);
    if (file === undefined) {
      const output = project.outputs.find((item) => item.id === fileId);
      if (output !== undefined) void previewOutput(id, output).catch(options.notifyError);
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
