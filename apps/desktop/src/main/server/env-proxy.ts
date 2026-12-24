import { log } from '../diagnostics/log';

let installed: Promise<void> | undefined;

export function installMainEnvProxy(): Promise<void> {
  installed ??= import('@moonshot-ai/agent-core-v2/_base/utils/proxy').then(
    ({ installGlobalProxyDispatcher }) => {
      if (installGlobalProxyDispatcher(process.env)) log.info('[kimi-desktop] main process requests use the proxy from the environment');
    },
    (error: unknown) => {
      log.error('[kimi-desktop] failed to set up the environment proxy for the main process', error);
    },
  );
  return installed;
}
