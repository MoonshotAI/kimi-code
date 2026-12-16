import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

export interface ShellEnvironment {
  readonly term?: string | undefined;
  readonly termProgram?: string | undefined;
  readonly termProgramVersion?: string | undefined;
  readonly multiplexer?: string | undefined;
  readonly shell?: string | undefined;
}

export interface ExportSessionPayload {
  readonly sessionId: string;
  readonly outputPath?: string | undefined;
  readonly includeGlobalLog?: boolean | undefined;
  readonly includeDesktopLog?: boolean;
  readonly version: string;
  readonly desktopVersion?: string;
  readonly installSource?: string | undefined;
  readonly shellEnv?: ShellEnvironment | undefined;
}

export interface ExportSessionPreview {
  readonly sessionId: string;
  readonly sessionDir: string;
  readonly files: readonly string[];
  readonly requestId?: string;
}

export interface ExportSessionManifest {
  readonly sessionId: string;
  readonly exportedAt: string;
  readonly kimiCodeVersion: string;
  readonly wireProtocolVersion: string;
  readonly os: string;
  readonly nodejsVersion: string;
  readonly sessionFirstActivity?: string | undefined;
  readonly sessionLastActivity?: string | undefined;
  readonly title?: string | undefined;
  readonly workspaceDir?: string | undefined;
  readonly sessionLogPath?: string | undefined;
  readonly globalLogPath?: string | undefined;
  readonly desktopLogPath?: string;
  readonly webLogPath?: string;
  readonly desktopVersion?: string;
  readonly installSource?: string | undefined;
  readonly shellEnv?: ShellEnvironment | undefined;
  readonly skippedFiles?: number;
}

export interface ExportSessionStats {
  readonly skippedFiles?: number;
  readonly lockRetries?: number;
}

export interface ExportSessionResult extends ExportSessionStats {
  readonly zipPath: string;
  readonly entries: readonly string[];
  readonly sessionDir: string;
  readonly manifest: ExportSessionManifest;
}

export interface ExportSessionOptions {
  readonly webLog?: string;
  readonly signal?: AbortSignal;
  readonly onStats?: (stats: ExportSessionStats) => void;
}

export interface ISessionExportService {
  readonly _serviceBrand: undefined;

  export(
    input: ExportSessionPayload,
    options?: ExportSessionOptions,
  ): Promise<ExportSessionResult>;
  preview?(sessionId: string): Promise<ExportSessionPreview | undefined>;
}

export const ISessionExportService: ServiceIdentifier<ISessionExportService> =
  createDecorator<ISessionExportService>('sessionExportService');
