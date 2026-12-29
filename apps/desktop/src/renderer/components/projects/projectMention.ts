import type { ProjectFileMentionTarget } from '../../client/contracts';

export interface ProjectMentionHost {
  insertPathMention: (path: string, kind: 'file' | 'folder') => boolean;
  addFiles: (files: File[]) => boolean;
}

export function insertProjectMention(
  target: ProjectFileMentionTarget,
  hosts: { useThread: boolean; thread?: ProjectMentionHost | null; main?: ProjectMentionHost | null },
): boolean {
  const host = hosts.useThread ? hosts.thread : hosts.main;
  if (!host) return false;
  if (target.file !== undefined) return host.addFiles([target.file]);
  if (target.path === undefined) return false;
  return host.insertPathMention(target.path, target.kind);
}
