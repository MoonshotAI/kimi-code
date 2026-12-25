import { installNativeModuleHook } from '#/native/module-hook';

import { showEarlyInput } from './show';

installNativeModuleHook();

export const shown = showEarlyInput();
