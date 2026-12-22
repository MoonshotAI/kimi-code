import { afterEach, describe, expect, it } from 'vitest';
import { nextTick } from 'vue';

import type { AppConfig } from '../../../src/renderer/core/api';
import { usePermissionDefaults } from '../../../src/renderer/client/composables/usePermissionDefaults';
import { configStore } from '../../../src/renderer/client/stores/config';
import { permissionsStore } from '../../../src/renderer/client/stores/permissions';

let stop: (() => void) | undefined;

afterEach(() => {
  stop?.();
  stop = undefined;
  configStore().config = null;
  permissionsStore().$reset();
});

describe('usePermissionDefaults', () => {
  it('mirrors the configured default permission mode into the permissions store', async () => {
    configStore().config = { defaultPermissionMode: 'auto' } as AppConfig;
    const { observeDaemonPermissionDefault } = usePermissionDefaults();

    stop = observeDaemonPermissionDefault();
    expect(permissionsStore().daemonDefault).toBe('auto');

    configStore().config = { defaultPermissionMode: 'yolo' } as AppConfig;
    await nextTick();
    expect(permissionsStore().daemonDefault).toBe('yolo');
  });
});
