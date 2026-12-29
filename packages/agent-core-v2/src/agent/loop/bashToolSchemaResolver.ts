import type { ToolDescription } from '@moonshot-ai/core/llm/message';
import type { LlmResolver } from '@moonshot-ai/core/llm/policy/resolver';

import { BACKGROUND_ON_TIMEOUT, STOP_ON_TIMEOUT } from '#/agent/tools/os/bash/bash';

const BASH_TOOL_NAME = 'Bash';
const DISABLE_TIMEOUT_KEY = 'disable_timeout';

function stripBashDisableTimeout(tool: ToolDescription): ToolDescription {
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

// Restored sessions retain their tool definitions. Only adapt the two policy sentences on the wire.
function withTimeoutPolicy(tool: ToolDescription, autoBackground: boolean): ToolDescription {
  const from = autoBackground ? STOP_ON_TIMEOUT : BACKGROUND_ON_TIMEOUT;
  const to = autoBackground ? BACKGROUND_ON_TIMEOUT : STOP_ON_TIMEOUT;
  const description = tool.description.replace(from.guidance, to.guidance);
  const properties = tool.parameters['properties'];
  if (properties && typeof properties === 'object' && 'timeout' in properties) {
    const timeout = properties.timeout;
    if (timeout && typeof timeout === 'object' && 'description' in timeout &&
      typeof timeout.description === 'string' && timeout.description.includes(from.parameter)) {
      const updated = { ...timeout, description: timeout.description.replace(from.parameter, to.parameter) };
      return { ...tool, description, parameters: { ...tool.parameters, properties: { ...properties, timeout: updated } } };
    }
  }
  return description === tool.description ? tool : { ...tool, description };
}

export function createBashToolSchemaResolver(autoBackground: () => boolean = () => true): LlmResolver {
  return {
    id: 'bash-tool-schema',
    resolve: async (request) => {
      const tools = request.profile?.tools;
      if (tools === undefined) return request;

      let changed = false;
      const nextTools = tools.map((tool) => {
        if (tool.name !== BASH_TOOL_NAME) return tool;
        const next = withTimeoutPolicy(stripBashDisableTimeout(tool), autoBackground());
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
