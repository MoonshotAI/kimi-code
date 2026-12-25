import { installNativeModuleHook } from '#/native/module-hook';

import { showEarlyInput } from './show';
import { getEarlyInput } from './slot';

installNativeModuleHook();

export const shown = showEarlyInput();

export async function drawWaitingKeys(): Promise<void> {
  await getEarlyInput()?.drawWaitingKeys();
}
