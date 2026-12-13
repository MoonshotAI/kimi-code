import { isMcpToolName } from '#/tool/toolContract';

export {
  renderToolResultForModel,
  type RenderableToolResult,
} from '@moonshot-ai/core/llm/message';

const WALL_TIME_TOOL_NAMES: ReadonlySet<string> = new Set([
  'Agent',
  'AgentSwarm',
  'Bash',
  'FetchURL',
  'Glob',
  'Grep',
  'WebSearch',
]);

export function shouldRenderWallTime(toolName: string): boolean {
  return WALL_TIME_TOOL_NAMES.has(toolName) || isMcpToolName(toolName);
}
