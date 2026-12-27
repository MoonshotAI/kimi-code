import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';

import { join } from 'pathe';

import { Error2 } from '#/_base/errors/errors';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { OsFsErrors } from '#/os/interface/hostFsErrors';

export async function markRemoteBinaryExecutable(
  probe: { exec(args: readonly string[]): Promise<{ readonly exitCode: number }> },
  binPath: string,
  osKind: string,
): Promise<void> {
  const chmodRun = await probe.exec(['chmod', '755', binPath]).catch(() => ({ exitCode: -1 }));
  if (chmodRun.exitCode === 0) return;
  if (osKind === 'openharmony') {
    const ohosChmodRun = await probe
      .exec(['/system/bin/chmod', '755', binPath])
      .catch(() => ({ exitCode: -1 }));
    if (ohosChmodRun.exitCode === 0) return;
  }
  throw new Error2(
    OsFsErrors.codes.OS_FS_UNAVAILABLE,
    `failed to mark ${binPath} executable on the target`,
  );
}

export async function stageAndInstallBinary(
  binDir: string,
  binName: string,
  writeStaged: (staged: string) => Promise<void>,
): Promise<string> {
  await mkdir(binDir, { recursive: true });
  const destination = join(binDir, binName);
  const installDir = await mkdtemp(join(binDir, `.${binName}-install-`));
  const staged = join(installDir, binName);
  try {
    await writeStaged(staged);
    await chmod(staged, 0o755);
    await rename(staged, destination);
  } finally {
    await rm(installDir, { recursive: true, force: true });
  }
  return destination;
}

export async function writeRemoteStagedBinary(
  fs: Pick<IHostFileSystem, 'mkdir' | 'writeBytes' | 'rename' | 'remove'>,
  binDir: string,
  binPath: string,
  bytes: Uint8Array,
): Promise<void> {
  await fs.mkdir(binDir, { recursive: true });
  const staged = `${binPath}.download-${randomUUID()}`;
  try {
    await fs.writeBytes(staged, bytes);
    if (typeof fs.rename === 'function') {
      await fs.rename(staged, binPath);
    } else {
      await fs.writeBytes(binPath, bytes);
      await fs.remove(staged).catch(() => {});
    }
  } finally {
    await fs.remove(staged).catch(() => {});
  }
}
