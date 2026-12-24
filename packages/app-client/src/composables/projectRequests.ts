import { projectsStore } from '../stores/projects';
import { tasksStore } from '../stores/tasks';

export function isProjectChatRequest(agentId: string | undefined): boolean {
  return agentId === undefined || agentId === 'main';
}

export function projectRequestThread(sessionId: string, agentId: string): string | undefined {
  const threadIds = new Set(projectsStore().threadsFor(sessionId).map((thread) => thread.id));
  const agents = Object.entries(tasksStore().tasksBySession[sessionId] ?? {});
  const seen = new Set<string>();
  let current: string | undefined = agentId;
  while (current !== undefined && !seen.has(current)) {
    if (threadIds.has(current)) return current;
    seen.add(current);
    const child: string = current;
    current = agents.find(([, tasks]) => tasks.some((task) => task.agentId === child))?.[0];
  }
  return undefined;
}
