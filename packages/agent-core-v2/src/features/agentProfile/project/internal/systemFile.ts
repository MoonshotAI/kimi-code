import { join } from 'pathe';

import {
  DEFAULT_AGENT_PROFILE_NAME,
  normalizeAgentProfile,
  type AgentProfile,
} from '#/features/agentProfile/catalog/agentProfileCatalog';
import { renderPromptTemplateResult } from '#/features/agentProfile/catalog/profile-shared';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { HostFsError, OsFsErrors } from '#/os/interface/hostFsErrors';

import { isFilePath } from './paths';

export const SYSTEM_MD_FILENAME = 'SYSTEM.md';

export async function loadSystemMdProfile(
  fs: IHostFileSystem,
  brandHome: string,
  builtinDefault: AgentProfile,
  warn: (message: string) => void,
): Promise<AgentProfile | undefined> {
  const path = join(brandHome, SYSTEM_MD_FILENAME);
  let text: string;
  try {
    if (!(await isFilePath(fs, path))) return undefined;
    text = await fs.readText(path);
  } catch (error) {
    if (
      error instanceof HostFsError &&
      error.code === OsFsErrors.codes.OS_FS_UNAVAILABLE
    ) {
      throw error;
    }
    warn(`agent SYSTEM.md load failed: ${String(error)} [${path}]`);
    return undefined;
  }
  if (text.trim().length === 0) return undefined;
  return normalizeAgentProfile({
    name: DEFAULT_AGENT_PROFILE_NAME,
    description: builtinDefault.description,
    override: true,
    tools: builtinDefault.tools,
    disallowedTools: builtinDefault.disallowedTools,
    subagents: builtinDefault.subagents,
    renderSystemPrompt: (context) =>
      renderPromptTemplateResult(text, context, (ctx) => builtinDefault.renderSystemPrompt(ctx)),
  });
}
