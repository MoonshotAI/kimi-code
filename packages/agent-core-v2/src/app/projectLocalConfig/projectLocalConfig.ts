import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

export type DirectoryReadPolicy = 'strict' | 'skipUnavailable';

export interface ProjectAdditionalDirsLoadResult {
  readonly projectRoot: string;
  readonly configPath: string;
  readonly additionalDirs: readonly string[];
  readonly skippedDirs: readonly string[];
}

export interface ProjectPermissionRulesLoadResult {
  readonly projectRoot: string;
  readonly configPath: string;
  readonly rules: readonly unknown[];
}

export interface IProjectLocalConfigService {
  readonly _serviceBrand: undefined;

  readAdditionalDirs(workDir: string, policy?: DirectoryReadPolicy): Promise<ProjectAdditionalDirsLoadResult>;
  resolveAdditionalDirs(baseDir: string, additionalDirs: readonly string[]): Promise<string[]>;
  readPermissionRules(workDir: string): Promise<ProjectPermissionRulesLoadResult>;
  appendPermissionRules(
    workDir: string,
    rules: readonly unknown[],
  ): Promise<ProjectPermissionRulesLoadResult>;
}

export const IProjectLocalConfigService: ServiceIdentifier<IProjectLocalConfigService> =
  createDecorator<IProjectLocalConfigService>('projectLocalConfigService');
