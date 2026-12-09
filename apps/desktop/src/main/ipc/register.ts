import { registerBrowserIpc } from './handlers/browserIpc';
import { registerMsys2Ipc } from './handlers/msys2Ipc';
import { registerReleaseIpc } from './handlers/releaseIpc';
import { registerSystemTerminalIpc } from './handlers/systemTerminalIpc';
import { registerWindowShellIpc } from './handlers/windowShellIpc';

export function registerIpcHandlers(): void {
  registerWindowShellIpc();
  registerReleaseIpc();
  registerSystemTerminalIpc();
  registerMsys2Ipc();
  registerBrowserIpc();
}
