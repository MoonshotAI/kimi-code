import { ScopeActivation } from '#/_base/di/instantiation';
import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';

import { IFileService } from './app/fileService';
import { FileServiceImpl } from './app/fileServiceImpl';
import { IGlobTool } from './tools/glob/glob';
import { GlobTool } from './tools/glob/globTool';
import { IGrepTool } from './tools/grep/grep';
import { GrepTool } from './tools/grep/grepTool';
import { IReadTool } from './tools/read/read';
import { ReadTool } from './tools/read/readTool';
import { IWriteTool } from './tools/write/write';
import { WriteTool } from './tools/write/writeTool';

export class FilesFeature extends Feature {
  static override readonly name = 'files';

  constructor() {
    super();
    this.contributeService(LifecycleScope.App, IFileService, FileServiceImpl, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeTool(IReadTool, ReadTool, { name: 'Read', domain: 'os/backends' });
    this.contributeTool(IWriteTool, WriteTool, {
      name: 'Write',
      domain: 'os/backends',
      requiredEnvironmentCapabilities: ['fs'],
    });
    this.contributeTool(IGlobTool, GlobTool, {
      name: 'Glob',
      domain: 'os/backends',
      requiredEnvironmentCapabilities: ['fs', 'process'],
    });
    this.contributeTool(IGrepTool, GrepTool, {
      name: 'Grep',
      domain: 'os/backends',
      requiredEnvironmentCapabilities: ['fs', 'process'],
    });
  }
}
