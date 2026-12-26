import { iconSvg } from '../../shared/icons';
import type { MentionKind } from '../../model';

const ICON_FOLDER = iconSvg('folder', 'sm');
const ICON_FILE = iconSvg('file', 'sm');
const ICON_PLUGIN = iconSvg('plugin', 'sm');
const ICON_SKILL = iconSvg('skill', 'sm');
const ICON_SESSION = iconSvg('session', 'sm');
const ICON_THREAD = iconSvg('thread', 'sm');

export function fileMentionIconSvg(path: string, name?: string, isFolder?: boolean): string {
  if (isFolder || path.endsWith('/')) return ICON_FOLDER;
  return ICON_FILE;
}

export function mentionIconSvg(kind: MentionKind, path: string, name: string): string {
  if (kind === 'plugin') return ICON_PLUGIN;
  if (kind === 'skill') return ICON_SKILL;
  if (kind === 'session') return ICON_SESSION;
  if (kind === 'thread') return ICON_THREAD;
  return fileMentionIconSvg(path, name, kind === 'folder');
}
