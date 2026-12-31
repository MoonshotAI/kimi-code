export interface EngineHostInfo {
  readonly packaged: boolean;
  readonly version: string;
  readonly appPath: string;
  readonly resourcesPath: string;
  readonly userDataPath: string;
  readonly singleInstance: boolean;
}

export interface EngineLog {
  info(message: string): void;
  warn(message: string): void;
  error(message: string, error?: unknown): void;
}
