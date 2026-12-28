import { SyncDescriptor } from '#/_base/di/descriptors';
import { type ScopeSeed } from '#/_base/di/scope';
import { IHostEnvironment } from '#/os/interface/hostEnvironment';
import { IHostProcessService } from '#/os/interface/hostProcess';
import { HostEnvironmentService } from './hostEnvironmentService';
import { HostProcessService } from './hostProcessService';

export interface WindowsBashRuntimeEnv extends Readonly<Record<string, string>> {
  readonly KIMI_SHELL_PATH: string;
}

export function windowsBashRuntimeSeed(env: WindowsBashRuntimeEnv): ScopeSeed {
  const { KIMI_SHELL_PATH: shellPath, ...shellEnv } = env;
  const host = [IHostEnvironment, new SyncDescriptor(HostEnvironmentService, [shellPath])] as const;
  if (Object.keys(shellEnv).length === 0) return [host];
  const native = new HostProcessService();
  const processes: IHostProcessService = {
    _serviceBrand: undefined,
    spawn: (command, args, options) => native.spawn(command, args, command === shellPath
      ? { ...options, env: { ...shellEnv, ...options?.env } }
      : options),
  };
  return [
    host,
    [IHostProcessService, processes],
  ];
}
