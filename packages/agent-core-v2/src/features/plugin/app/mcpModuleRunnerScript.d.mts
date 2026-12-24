export interface PluginMcpRunnerIo {
  readonly stdin?: NodeJS.ReadableStream;
  readonly stdout?: NodeJS.WritableStream;
}

export function runPluginMcpModuleServer(
  modulePath: string,
  io?: PluginMcpRunnerIo,
): Promise<void>;

export default runPluginMcpModuleServer;
