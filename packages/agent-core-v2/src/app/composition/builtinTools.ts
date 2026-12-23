import type { AgentToolContribution } from '#/agent/toolRegistry/toolContribution';
import { IEditTool } from '#/agent/tools/edit/edit';
import { EditTool } from '#/agent/tools/edit/editTool';
import { IBashTool } from '#/agent/tools/os/bash/bash';
import { BashTool } from '#/agent/tools/os/bash/bashTool';
import { IGlobTool } from '#/agent/tools/os/glob/glob';
import { GlobTool } from '#/agent/tools/os/glob/globTool';
import { IGrepTool } from '#/agent/tools/os/grep/grep';
import { GrepTool } from '#/agent/tools/os/grep/grepTool';
import { IReadTool } from '#/agent/tools/os/read/read';
import { ReadTool } from '#/agent/tools/os/read/readTool';
import { IWriteTool } from '#/agent/tools/os/write/write';
import { WriteTool } from '#/agent/tools/os/write/writeTool';

export const builtinToolContributions: readonly AgentToolContribution[] = [
  {
    id: IBashTool,
    ctor: BashTool,
    options: { name: 'Bash', domain: 'os/backends', requiredEnvironmentCapabilities: ['process'] },
  },
  {
    id: IGlobTool,
    ctor: GlobTool,
    options: { name: 'Glob', domain: 'os/backends', requiredEnvironmentCapabilities: ['fs', 'process'] },
  },
  {
    id: IGrepTool,
    ctor: GrepTool,
    options: { name: 'Grep', domain: 'os/backends', requiredEnvironmentCapabilities: ['fs', 'process'] },
  },
  {
    id: IReadTool,
    ctor: ReadTool,
    options: { name: 'Read', domain: 'os/backends' },
  },
  {
    id: IWriteTool,
    ctor: WriteTool,
    options: { name: 'Write', domain: 'os/backends', requiredEnvironmentCapabilities: ['fs'] },
  },
  {
    id: IEditTool,
    ctor: EditTool,
    options: { name: 'Edit', domain: 'edit', requiredEnvironmentCapabilities: ['fs'] },
  },
];
