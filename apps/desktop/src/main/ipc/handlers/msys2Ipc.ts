import { ipcMain } from 'electron';
import {
  createMsys2Deps,
  getMsys2Status,
  installMsys2,
  setUserShellPath,
  skipMsys2Prompt,
} from '../../system/msys2';
import { IPC } from '../ipc-channels';
import { isMainRendererSender } from '../sender';

export function registerMsys2Ipc(): void {
  ipcMain.handle(IPC.msys2Status, (event) => {
    if (!isMainRendererSender(event.sender)) return { shouldPrompt: false, installed: false };
    return getMsys2Status(createMsys2Deps());
  });
  ipcMain.handle(IPC.msys2Install, async (event) => {
    if (!isMainRendererSender(event.sender)) {
      return { ok: false, error: 'winget-not-found' } as const;
    }
    const deps = createMsys2Deps();
    const result = await installMsys2(deps);
    if (result.ok && result.bashPath !== undefined) {
      await setUserShellPath(deps, result.bashPath);
    }
    await skipMsys2Prompt(deps);
    return result;
  });
  ipcMain.handle(IPC.msys2Skip, async (event) => {
    if (!isMainRendererSender(event.sender)) return false;
    await skipMsys2Prompt(createMsys2Deps());
    return true;
  });
}
