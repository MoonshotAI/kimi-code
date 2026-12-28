import type { ToolDescription } from '@moonshot-ai/core/llm/message';
import type { LlmResolver } from '@moonshot-ai/core/llm/policy/resolver';

const AGENT_TOOL_NAME = 'Agent';

const RESTRICTED_MODELS: ReadonlySet<string> = new Set(['k3.1-pro', 'k3.1-pro-highspeed']);

export const SUBAGENT_SP_RESTRICTION =
  'Do not launch subagents with Agent unless the user, AGENTS.md, or a skill asks for them, or the user turned on a multi-agent mode such as swarm or tower mode.';

export const SUBAGENT_TOOL_RESTRICTION =
  'Do not launch a subagent unless the user explicitly asks for one, including delegation, parallel agents, or a named agent type. Explicit instructions in AGENTS.md or a skill, and user-enabled multi-agent modes, also authorize launching. Large or multi-part tasks and requests for depth, thoroughness, research, or investigation do not; do that work yourself. Agent type descriptions in the latest system reminder guide selection only after authorization. Resuming already-authorized work needs no new request. Each subagent starts cold and re-derives context, costing time and tokens.';

const SP_ANCHOR = 'Make independent tool calls in parallel in one response.';
const TOOL_ANCHOR = 'Launch a subagent to handle a task in its own context.';

function withSystemRestriction(systemPrompt: string | undefined): string | undefined {
  const anchor = `${SP_ANCHOR}\n\n`;
  if (
    systemPrompt === undefined ||
    !systemPrompt.includes(anchor) ||
    systemPrompt.includes(SUBAGENT_SP_RESTRICTION)
  ) {
    return systemPrompt;
  }
  return systemPrompt.replace(anchor, () => `${anchor}${SUBAGENT_SP_RESTRICTION}\n\n`);
}

function withToolRestriction(
  tools: readonly ToolDescription[] | undefined,
  isBuiltin: ((name: string) => boolean) | undefined,
): readonly ToolDescription[] | undefined {
  if (tools === undefined) return tools;
  let changed = false;
  const nextTools = tools.map((tool) => {
    if (tool.name !== AGENT_TOOL_NAME) return tool;
    const anchor = `${TOOL_ANCHOR}\n\n`;
    if (tool.description.includes(SUBAGENT_TOOL_RESTRICTION)) return tool;
    const hasAnchor = tool.description.includes(anchor);
    if (!hasAnchor && !isBuiltin?.(tool.name)) return tool;
    changed = true;
    return {
      ...tool,
      description: hasAnchor
        ? tool.description.replace(anchor, () => `${anchor}${SUBAGENT_TOOL_RESTRICTION}\n\n`)
        : `${tool.description.trimEnd()}\n\n${SUBAGENT_TOOL_RESTRICTION}`,
    };
  });
  return changed ? nextTools : tools;
}

export function createSubagentRestrictionResolver(isBuiltin?: (name: string) => boolean): LlmResolver {
  return {
    id: 'subagent-restriction',
    resolve: async (request) => {
      if (!RESTRICTED_MODELS.has(request.model.spec.name) || request.profile === undefined) {
        return request;
      }
      const systemPrompt = withSystemRestriction(request.profile.systemPrompt);
      const tools = withToolRestriction(request.profile.tools, isBuiltin);
      if (systemPrompt === request.profile.systemPrompt && tools === request.profile.tools) {
        return request;
      }
      return {
        ...request,
        profile: {
          ...request.profile,
          ...(systemPrompt === undefined ? {} : { systemPrompt }),
          ...(tools === undefined ? {} : { tools }),
        },
      };
    },
  };
}
