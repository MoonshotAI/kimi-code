import { describe, expect, it } from 'vitest';

import { parseDeviceWorkspaceId, qualifyDeviceWorkspaceId } from '#/device-workspaces/common/ids';

describe('device workspace ids', () => {
  it('gives the same directory on two devices two ids and leaves the local id alone', () => {
    const local = 'wd_app_0123456789ab';
    const onDev = qualifyDeviceWorkspaceId('dev', local);
    const onOther = qualifyDeviceWorkspaceId('other-box', local);

    expect(new Set([local, onDev, onOther]).size).toBe(3);
    expect(parseDeviceWorkspaceId(onDev)).toEqual({ workspaceId: local, deviceId: 'dev' });
    expect(parseDeviceWorkspaceId(onOther)).toEqual({ workspaceId: local, deviceId: 'other-box' });
    expect(parseDeviceWorkspaceId(local)).toEqual({ workspaceId: local });
  });

  it('keeps project ids, which are unique across devices, unchanged', () => {
    const project = 'wm_00000000-0000-4000-8000-000000000001';
    expect(qualifyDeviceWorkspaceId('dev', project)).toBe(project);
    expect(parseDeviceWorkspaceId(project)).toEqual({ workspaceId: project });
  });

  it('does not qualify an id twice', () => {
    const qualified = qualifyDeviceWorkspaceId('dev', 'wd_app_0123456789ab');
    expect(qualifyDeviceWorkspaceId('dev', qualified)).toBe(qualified);
    expect(qualifyDeviceWorkspaceId('other', qualified)).toBe(qualified);
  });
});
