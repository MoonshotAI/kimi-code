import type { ToolDescription } from '@moonshot-ai/core/llm/message';
import type { LlmResolver } from '@moonshot-ai/core/llm/policy/resolver';

const BASH_TOOL_NAME = 'Bash';
const DISABLE_TIMEOUT_KEY = 'disable_timeout';

function stripBashDisableTimeout(tool: ToolDescription): ToolDescription {
  if (tool.name !== BASH_TOOL_NAME) return tool;
  const properties = tool.parameters['properties'];
  if (typeof properties !== 'object' || properties === null || !(DISABLE_TIMEOUT_KEY in properties)) {
    return tool;
  }

  const nextProperties = Object.fromEntries(
    Object.entries(properties).filter(([key]) => key !== DISABLE_TIMEOUT_KEY),
  );
  const rawRequired = tool.parameters['required'];
  const nextRequired = Array.isArray(rawRequired)
    ? rawRequired.filter((key): key is string => typeof key === 'string' && key !== DISABLE_TIMEOUT_KEY)
    : rawRequired;

  return {
    ...tool,
    parameters: {
      ...tool.parameters,
      properties: nextProperties,
      ...(nextRequired === undefined ? {} : { required: nextRequired }),
    },
  };
}

export function createBashToolSchemaResolver(): LlmResolver {
  return {
    id: 'bash-tool-schema',
    resolve: async (request) => {
      const tools = request.profile?.tools;
      if (tools === undefined) return request;

      let changed = false;
      const nextTools = tools.map((tool) => {
        const next = stripBashDisableTimeout(tool);
        if (next !== tool) changed = true;
        return next;
      });

      if (!changed) return request;
      return {
        ...request,
        profile: {
          ...request.profile,
          tools: nextTools,
        },
      };
    },
  };
}
