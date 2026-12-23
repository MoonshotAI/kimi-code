import { computed } from 'vue';
import type { AppTask } from '@moonshot-ai/app-core/api';
import { buildSwarmGroups, sessionTasksToAppTasks, swarmMembersByToolCall, type SwarmGroup, type SwarmMember } from '@moonshot-ai/app-core/client';
import type { TaskItem, TaskState } from '@moonshot-ai/app-core/client/types';
import { formatDuration as formatTaskDuration } from '@moonshot-ai/app-core/lib';
import { t, clientLocale } from '../client/deps';
import { useTaskClock } from '../client/useTaskClock';
import { sessionRuntimeStore } from '../stores/sessionRuntime';
import { sessionsStore } from '../stores/sessions';
import { tasksStore } from '../stores/tasks';
import { useMainConversation } from './useMainConversation';
import { useSideChat } from './useSideChat';

function createTaskViews() {
  const { activeMainConversation } = useMainConversation();
  const { sideChatTargetBySession, isClosedSideChatAgent } = useSideChat();

  const bashCommandIndex = computed<Map<string, string>>(() => {
    const conversation = activeMainConversation();
    const index = new Map<string, string>();
    if (conversation === null) return index;
    for (const turn of conversation.view.turns) {
      for (const item of turn.items) {
        if (item.type !== 'tool_call' || (item.name !== 'Bash' && item.name !== 'bash')) continue;
        const input = item.input as { command?: unknown } | undefined;
        if (typeof input?.command !== 'string') continue;
        if (item.task_id !== undefined) index.set(item.task_id, input.command);
      }
    }
    return index;
  });

  function findBashCommandForTask(task: AppTask): string | undefined {
    return bashCommandIndex.value.get(task.id);
  }

  const agentPromptIndex = computed<Map<string, string | string[]>>(() => {
    const conversation = activeMainConversation();
    const index = new Map<string, string | string[]>();
    if (conversation === null) return index;
    for (const turn of conversation.view.turns) {
      for (const item of turn.items) {
        if (item.type !== 'tool_call') continue;
        const input = item.input as { prompt?: unknown; items?: unknown } | undefined;
        const prompt = typeof input?.prompt === 'string' ? input.prompt : undefined;
        if (prompt && !index.has(item.item_id)) index.set(item.item_id, prompt);
        const items = input?.items;
        if (!prompt && Array.isArray(items) && !index.has(item.item_id)) {
          const texts = items.filter((entry): entry is string => typeof entry === 'string');
          if (texts.length > 0) index.set(item.item_id, texts);
        }
      }
    }
    return index;
  });

  function findSubagentPromptForTask(task: AppTask): string | undefined {
    if (!task.parentToolCallId) return undefined;
    const entry = agentPromptIndex.value.get(task.parentToolCallId);
    if (Array.isArray(entry)) {
      return task.swarmIndex !== undefined ? entry[task.swarmIndex] : undefined;
    }
    return entry;
  }

  function toUiTask(task: AppTask): TaskItem {
    let state: TaskState;
    if (task.status === 'running') {
      state = 'run';
    } else if (task.status === 'completed') {
      state = 'done';
    } else if (task.status === 'cancelled') {
      state = 'cancelled';
    } else {
      state = 'fail';
    }

    let timing = '';
    let durationMs: number | undefined;
    if (task.status === 'running' && task.startedAt) {
      durationMs = Date.now() - new Date(task.startedAt).getTime();
      const elapsed = Math.round(durationMs / 1000);
      const m = Math.floor(elapsed / 60);
      const s = elapsed % 60;
      timing = t('tasks.timingRunning', { time: `${m}:${String(s).padStart(2, '0')}` });
    } else if (task.completedAt && task.startedAt) {
      durationMs = new Date(task.completedAt).getTime() - new Date(task.startedAt).getTime();
      timing = t('tasks.timingDone', {
        time: formatTaskDuration(durationMs, clientLocale()),
      });
    } else {
      timing = task.status;
    }

    const output: string[] | undefined =
      task.outputLines && task.outputLines.length > 0 ? task.outputLines : undefined;

    const command = task.command ?? findBashCommandForTask(task);
    const meta =
      task.kind === 'bash' && command
        ? `$ ${command}`
        : task.kind === 'subagent'
          ? (findSubagentPromptForTask(task) ?? task.subagentType)
          : undefined;

    return {
      id: task.id,
      agentId: task.agentId,
      name: task.description,
      kind: task.kind,
      state,
      timing,
      durationMs,
      meta,
      output,
      runInBackground: task.runInBackground,
      parentToolCallId: task.parentToolCallId,
      swarmIndex: task.swarmIndex,
      completedAt: task.completedAt,
      createdAt: task.createdAt,
      model: task.model,
      thinkingEffort: task.thinkingEffort,
    };
  }

  const activeAppTasks = computed<AppTask[]>(() => {
    const sid = sessionsStore().activeSessionId;
    if (!sid) return [];
    const hiddenBtwAgentIds = new Set(
      (sideChatTargetBySession.value[sid] ?? []).map((target) => target.agentId),
    );
    const hidesBtwRow = (agentId: string | undefined): boolean =>
      agentId !== undefined &&
      (hiddenBtwAgentIds.has(agentId) || isClosedSideChatAgent(sid, agentId));
    return sessionTasksToAppTasks(tasksStore().tasksOf(sid, 'main'), sid).filter(
      (task) => !hidesBtwRow(task.agentId ?? task.id),
    );
  });

  const taskClock = useTaskClock(activeAppTasks);

  const tasks = computed<TaskItem[]>(() => {
    const _trackedTick = taskClock.tick.value;
    const items = activeAppTasks.value
      .filter((task) => !(task.kind === 'subagent' && (task.swarmIndex !== undefined || (task.runInBackground === true && task.agentId === undefined))))
      .map(toUiTask);
    const sid = sessionsStore().activeSessionId;
    if (sid) {
      const runtime = sessionRuntimeStore().runtimeFor(sid);
      let serials = runtime.subagentCardSerials;
      if (!serials) {
        serials = new Map();
        runtime.subagentCardSerials = serials;
      }
      const cards = items.filter((item) => item.kind === 'subagent' && item.runInBackground);
      const unnumbered = cards
        .filter((item) => !serials.has(item.agentId ?? item.id))
        .toSorted((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));
      let next = serials.size === 0 ? 0 : Math.max(...serials.values()) + 1;
      for (const item of unnumbered) serials.set(item.agentId ?? item.id, next++);
      for (const item of cards) item.swarmIndex = serials.get(item.agentId ?? item.id);
    }
    return items;
  });

  const swarms = computed<SwarmGroup[]>(() => buildSwarmGroups(activeAppTasks.value));
  const swarmMembersByToolCallId = computed<Map<string, SwarmMember[]>>(() =>
    swarmMembersByToolCall(activeAppTasks.value),
  );

  return {
    activeAppTasks,
    tasks,
    swarms,
    swarmMembersByToolCallId,
    findBashCommandForTask,
    taskClock,
  };
}

let sharedTaskViews: ReturnType<typeof createTaskViews> | undefined;

export function useTaskViews() {
  sharedTaskViews ??= createTaskViews();
  return sharedTaskViews;
}
