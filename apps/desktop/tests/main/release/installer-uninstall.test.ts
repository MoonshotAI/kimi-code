import fs from 'node:fs';

import { describe, expect, it } from 'vitest';

const source = fs.readFileSync(new URL('../../../build/installer.nsh', import.meta.url), 'utf8');
const start = source.indexOf('!macro customUnInstall');
const macro = source.slice(start, source.indexOf('!macroend', start));

describe('NSIS uninstall macro', () => {
  it('still runs the lid-sleep restore helper', () => {
    expect(macro).toContain('--restore-lid-sleep-on-uninstall');
  });

  it('warns and keeps uninstalling when the restore fails', () => {
    expect(macro).toContain('MB_ICONEXCLAMATION');
    expect(macro).not.toContain('Abort');
    expect(macro).not.toContain('SetErrorLevel');
    expect(macro).toContain('!insertmacro uninstallKimiProtocol');
  });
});
