import type { AppProjectThread, AppProjectThreadStatus } from '@moonshot-ai/app-core/api';
import { mayContainThreadLink, parseMentionLinks } from '@moonshot-ai/app-composer/model';
import { configStore } from '../stores/config';
import { projectsStore } from '../stores/projects';
import { sessionsStore } from '../stores/sessions';

export interface ThreadMentionCandidate {
  id: string;
  title: string;
  status: AppProjectThreadStatus;
  role?: string;
  model?: string;
}

export function threadMentionCandidates(
  threads: readonly AppProjectThread[],
  options?: { excludeThreadId?: string },
): ThreadMentionCandidate[] {
  const statusWeight: Record<AppProjectThreadStatus, number> = {
    waiting_on_you: 0,
    working: 1,
    queued: 2,
    failed: 3,
    interrupted: 4,
    stopped: 5,
    idle: 6,
    done: 7,
  };
  return threads
    .filter((thread) => thread.id !== options?.excludeThreadId)
    .toSorted((a, b) => {
      const diff = statusWeight[a.status] - statusWeight[b.status];
      return diff !== 0 ? diff : Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    })
    .map((thread) => ({
      id: thread.id,
      title: thread.title,
      status: thread.status,
      ...(thread.role !== undefined ? { role: thread.role } : {}),
      ...(thread.model !== undefined ? { model: thread.model } : {}),
    }));
}

export interface ThreadReference {
  threadId: string;
  title: string;
  status?: AppProjectThreadStatus;
  logPath?: string;
}

export function threadLogPath(
  home: string,
  workspaceId: string,
  sessionId: string,
  threadId: string,
): string {
  const root = home.replaceAll('\\', '/').replace(/\/+$/, '');
  return `${root}/sessions/${workspaceId}/${sessionId}/agents/${threadId}/wire.jsonl`;
}

function xmlAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function renderThreadReferences(references: readonly ThreadReference[]): string {
  const lines = references.map((ref) => {
    const attrs = [
      `id="${xmlAttr(ref.threadId)}"`,
      `title="${xmlAttr(ref.title)}"`,
      ...(ref.status !== undefined ? [`status="${xmlAttr(ref.status)}"`] : []),
      ...(ref.logPath !== undefined ? [`log="${xmlAttr(ref.logPath)}"`] : []),
    ];
    return `<thread ${attrs.join(' ')} />`;
  });
  return ['<referenced_threads>', ...lines, '</referenced_threads>'].join('\n');
}

function referencedThreads(text: string): Array<{ threadId: string; title: string }> {
  const seen = new Set<string>();
  const mentions: Array<{ threadId: string; title: string }> = [];
  for (const { attrs } of parseMentionLinks(text)) {
    if (attrs.kind !== 'thread' || seen.has(attrs.path)) continue;
    seen.add(attrs.path);
    mentions.push({ threadId: attrs.path, title: attrs.name });
  }
  return mentions;
}

export function withThreadReferences(text: string, sessionIdOverride?: string): string {
  if (!mayContainThreadLink(text)) return text;
  const mentions = referencedThreads(text);
  if (mentions.length === 0) return text;

  const sessionId = sessionIdOverride ?? sessionsStore().activeSessionId ?? undefined;
  const session =
    sessionId === undefined
      ? undefined
      : sessionsStore().sessions.find((item) => item.id === sessionId);
  const threads = sessionId === undefined ? [] : projectsStore().threadsFor(sessionId);
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const home = configStore().homeDir;

  const references: ThreadReference[] = mentions.map(({ threadId, title }) => {
    const thread = byId.get(threadId);
    const workspaceId = session?.hostId === undefined ? session?.workspaceId : undefined;
    const logPath =
      home !== '' && workspaceId !== undefined && sessionId !== undefined
        ? threadLogPath(home, workspaceId, sessionId, threadId)
        : undefined;
    return {
      threadId,
      title: thread?.title ?? title,
      ...(thread !== undefined ? { status: thread.status } : {}),
      ...(logPath !== undefined ? { logPath } : {}),
    };
  });

  if (references.length === 0) return text;
  return `${text}\n\n${renderThreadReferences(references)}`;
}
