import { createHash } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';

import { extract as extractTar } from 'tar';
import { type Entry, fromBuffer as yauzlFromBuffer } from 'yauzl';
import { basename, join } from 'pathe';

import { Error2 } from '#/_base/errors/errors';
import { OsFsErrors } from '#/os/interface/hostFsErrors';

export async function verifyBinaryArchiveChecksum(
  archivePath: string,
  archiveName: string,
  expectedSha256: string,
  toolName: string,
): Promise<void> {
  const actualSha256 = createHash('sha256')
    .update(await readFile(archivePath))
    .digest('hex');
  if (actualSha256 !== expectedSha256) {
    throw new Error2(
      OsFsErrors.codes.OS_FS_UNAVAILABLE,
      `${toolName} archive checksum mismatch for ${archiveName}: expected ${expectedSha256}, ` +
        `got ${actualSha256}. CDN content may have changed.`,
      { details: { archiveName, expectedSha256, actualSha256 } },
    );
  }
}

export async function extractBinaryFromTarGz(
  archivePath: string,
  relativeBinaryPath: string,
  extractDir: string,
  toolName: string,
): Promise<string> {
  const binName = basename(relativeBinaryPath);
  await mkdir(extractDir, { recursive: true });
  await extractTar({
    file: archivePath,
    cwd: extractDir,
    gzip: true,
    filter: (entryPath: string) => entryPath.endsWith(`/${binName}`),
  });
  const extracted = join(extractDir, relativeBinaryPath);
  if (!existsSync(extracted)) {
    throw new Error2(
      OsFsErrors.codes.OS_FS_UNAVAILABLE,
      `${toolName} archive did not contain expected binary at ${extracted}. ` +
        'CDN content may have changed.',
      { details: { path: extracted } },
    );
  }
  return extracted;
}

export async function extractBinaryFromZip(
  archivePath: string,
  binName: string,
  destination: string,
  toolName: string,
): Promise<void> {
  const buf = await readFile(archivePath);
  await new Promise<void>((resolve, reject) => {
    yauzlFromBuffer(buf, { lazyEntries: true }, (openErr, zipfile) => {
      if (openErr !== null || zipfile === undefined) {
        reject(
          new Error2(
            OsFsErrors.codes.OS_FS_UNAVAILABLE,
            `Failed to open ${toolName.toLowerCase()} archive: ${openErr?.message ?? 'unknown error'}`,
            { cause: openErr ?? undefined },
          ),
        );
        return;
      }
      let found = false;
      const onEntry = (entry: Entry): void => {
        if (entry.fileName.endsWith('/') || basename(entry.fileName) !== binName) {
          zipfile.readEntry();
          return;
        }
        found = true;
        zipfile.openReadStream(entry, (streamErr, stream) => {
          if (streamErr !== null) {
            reject(
              new Error2(
                OsFsErrors.codes.OS_FS_UNAVAILABLE,
                `Failed to read ${entry.fileName} from archive: ${streamErr.message}`,
                { cause: streamErr },
              ),
            );
            zipfile.close();
            return;
          }
          const out = createWriteStream(destination);
          void (async () => {
            try {
              await pipeline(stream, out);
              zipfile.close();
              resolve();
            } catch (error) {
              zipfile.close();
              reject(
                new Error2(
                  OsFsErrors.codes.OS_FS_UNAVAILABLE,
                  error instanceof Error ? error.message : String(error),
                  { cause: error },
                ),
              );
            }
          })();
        });
      };
      zipfile.on('entry', onEntry);
      zipfile.on('end', () => {
        if (!found) {
          reject(
            new Error2(
              OsFsErrors.codes.OS_FS_UNAVAILABLE,
              `${toolName} archive did not contain expected binary '${binName}'. ` +
                'CDN content may have changed.',
              { details: { binary: binName } },
            ),
          );
        }
      });
      zipfile.on('error', (err: Error) => {
        reject(err);
      });
      zipfile.readEntry();
    });
  });
}
