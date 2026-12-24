import type { Component } from 'vue';
import type { ToolCall } from '@moonshot-ai/app-core/client/types';
import { normalizeToolName } from '@moonshot-ai/app-core/lib';
import AgentTool from './AgentTool.vue';
import AskUserTool from './AskUserTool.vue';
import BashTool from './BashTool.vue';
import EditTool from './EditTool.vue';
import McpAuthorizationTool from './McpAuthorizationTool.vue';
import GenericTool from './GenericTool.vue';
import BrowserTool from './BrowserTool.vue';
import { isBrowserTool } from './browserToolPresentation';
import CronTool from './CronTool.vue';
import GlobTool from './GlobTool.vue';
import GoalTool from './GoalTool.vue';
import GrepTool from './GrepTool.vue';
import NotifyUserTool from './NotifyUserTool.vue';
import PlanTool from './PlanTool.vue';
import ReadTool from './ReadTool.vue';
import SkillTool from './SkillTool.vue';
import SwarmTool from './SwarmTool.vue';
import TodoTool from './TodoTool.vue';
import WaitForTool from './WaitForTool.vue';
import BackgroundTaskTool from './BackgroundTaskTool.vue';
import WebFetchTool from './WebFetchTool.vue';
import SelectToolsTool from './SelectToolsTool.vue';
import ForwardMessageTool from './ForwardMessageTool.vue';
import SendMessageTool from './SendMessageTool.vue';
import TurnProgressTool from './TurnProgressTool.vue';
import WrapUpTool from './WrapUpTool.vue';
import ProjectThreadTool from './ProjectThreadTool.vue';
import ProjectFileTool from './ProjectFileTool.vue';
import RoleWriteTool from './RoleWriteTool.vue';
import { isProjectLineTool, projectOutputName } from '../projectTools';

type ToolRenderer = Component;

const PROJECT_LINE_TOOLS = {
  forwardmessage: ForwardMessageTool,
  sendmessage: SendMessageTool,
  wrapup: WrapUpTool,
  rolewrite: RoleWriteTool,
  roledelete: RoleWriteTool,
  threadcreate: ProjectThreadTool,
  threadstop: ProjectThreadTool,
  resolvethreadinteraction: ProjectThreadTool,
  write: ProjectFileTool,
} as Partial<Record<string, ToolRenderer>>;

const PROJECT_TOOLS = {
  turnprogress: TurnProgressTool,
  threadconfigure: ProjectThreadTool,
  threadlist: ProjectThreadTool,
  listmodels: ProjectThreadTool,
} as Partial<Record<string, ToolRenderer>>;

function projectToolRenderer(name: string, tool: ToolCall): ToolRenderer | undefined {
  if (name === 'turnprogress' || tool.status !== 'error') {
    const always = PROJECT_TOOLS[name];
    if (always !== undefined) return always;
  }
  if (!isProjectLineTool(tool) || (name === 'write' && projectOutputName(tool) === undefined)) return undefined;
  return PROJECT_LINE_TOOLS[name];
}

export function resolveToolRenderer(tool: ToolCall, options?: { notifyUserEnabled?: boolean }): ToolRenderer {
  if (tool.mcpAuth) return McpAuthorizationTool as ToolRenderer;
  if (isBrowserTool(tool)) return BrowserTool;
  const name = normalizeToolName(tool.name);
  const projectTool = projectToolRenderer(name, tool);
  if (projectTool !== undefined) return projectTool;
  switch (name) {
    case 'bash':
      return BashTool;
    case 'read':
      return ReadTool;
    case 'write':
    case 'edit':
    case 'multi_edit':
      return EditTool;
    case 'grep':
    case 'search':
      return GrepTool;
    case 'glob':
    case 'ls':
      return GlobTool;
    case 'web_fetch':
      return WebFetchTool;
    case 'todo':
      return TodoTool;
    case 'task':
      return AgentTool;
    case 'agentswarm':
      return SwarmTool;
    case 'askuserquestion':
      return AskUserTool;
    case 'exitplanmode':
      return PlanTool;
    case 'creategoal':
    case 'getgoal':
    case 'setgoalbudget':
    case 'updategoal':
      return GoalTool;
    case 'waitfor':
      return WaitForTool;
    case 'tasklist':
    case 'taskoutput':
    case 'taskstop':
      return BackgroundTaskTool;
    case 'croncreate':
    case 'cronlist':
    case 'crondelete':
      return CronTool;
    case 'notifyuser':
      return tool.status === 'error' || options?.notifyUserEnabled === false ? GenericTool : NotifyUserTool;
    case 'skill':
      return SkillTool;
    case 'select_tools':
      return SelectToolsTool;
    default:
      return GenericTool;
  }
}
