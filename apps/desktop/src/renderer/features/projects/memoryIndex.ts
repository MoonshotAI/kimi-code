import type { AppProjectMemoryEntry } from '../../core/api';
import { draftOf, setDraft } from './settings/drafts';
import { projectActions } from '../../client/composables/projectActions';

export const MEMORY_INDEX = 'MEMORY.md';

export function isMemoryIndexName(file: string): boolean {
  return file.toLowerCase() === MEMORY_INDEX.toLowerCase();
}

export function memoryIndexOf(entries: readonly AppProjectMemoryEntry[]): AppProjectMemoryEntry {
  return entries.find((entry) => entry.isIndex) ?? { file: MEMORY_INDEX, isIndex: true, size: 0, updatedAt: '' };
}

export async function readNoteText(projectId: string, file: string, files: readonly string[]): Promise<string> {
  try {
    return (await projectActions().readMemory(projectId, file)).content;
  } catch (error) {
    if (file === MEMORY_INDEX && !files.includes(MEMORY_INDEX)) return '';
    throw error;
  }
}

export async function addToMemoryIndex(
  projectId: string,
  text: string,
  files: readonly string[],
): Promise<'saved' | 'unsaved'> {
  if (text.trim() === '') return 'unsaved';
  const key = `${projectId}:note:${MEMORY_INDEX}`;
  const current = await readNoteText(projectId, MEMORY_INDEX, files);
  const draft = draftOf(key);
  if (current.trim() === '' && draft === undefined) {
    await projectActions().writeMemory(projectId, MEMORY_INDEX, text);
    return 'saved';
  }
  const before = draft?.text ?? current;
  setDraft(key, before.trim() === '' ? text : `${before.trimEnd()}\n\n${text}`, draft?.base ?? current);
  return 'unsaved';
}
