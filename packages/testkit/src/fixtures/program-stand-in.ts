import { chmod, copyFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { windowsExecutable } from '#/fixtures/windows-executable';

const FORWARDER = 'node-forwarder.exe';

export async function programStandIn(directory: string, name: string, source: string): Promise<string> {
  const script = join(directory, `${name}.mjs`);
  await writeFile(script, source);
  if (process.platform === 'win32') {
    const program = join(directory, `${name}.exe`);
    const forwarder = await windowsExecutable(join(import.meta.dirname, 'program-stand-in.cs'), FORWARDER);
    await copyFile(join(forwarder, FORWARDER), program);
    await writeFile(`${program}.target`, `${process.execPath}\n${script}\n`);
    return program;
  }
  const program = join(directory, name);
  const quoted = [process.execPath, script].map((part) => `'${part.replaceAll("'", String.raw`'\''`)}'`).join(' ');
  await writeFile(program, `#!/bin/sh\nexec ${quoted} "$@"\n`);
  await chmod(program, 0o700);
  return program;
}
