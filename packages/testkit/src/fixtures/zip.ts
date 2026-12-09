import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { crc32 } from 'node:zlib';

import { slashPathOf } from '#/fixtures/normalize';

export type ZipEntries = Readonly<Record<string, string | Uint8Array>>;

const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const ZIP_VERSION = 20;
const UTF8_NAMES = 0x0800;
const STORED = 0;
const DOS_DATE_1980_01_01 = 0x21;

type ZipEntry = readonly [name: string, content: string | Uint8Array];

export function zipArchive(entries: ZipEntries): Uint8Array {
  return archiveOf(Object.entries(entries));
}

function archiveOf(entries: readonly ZipEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const nameBytes = encoder.encode(name);
    const data = typeof content === 'string' ? encoder.encode(content) : content;
    const checksum = crc32(data);

    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, LOCAL_HEADER, true);
    localView.setUint16(4, ZIP_VERSION, true);
    localView.setUint16(6, UTF8_NAMES, true);
    localView.setUint16(8, STORED, true);
    localView.setUint16(12, DOS_DATE_1980_01_01, true);
    localView.setUint32(14, checksum, true);
    localView.setUint32(18, data.length, true);
    localView.setUint32(22, data.length, true);
    localView.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);

    const central = new Uint8Array(46 + nameBytes.length);
    const centralView = new DataView(central.buffer);
    centralView.setUint32(0, CENTRAL_HEADER, true);
    centralView.setUint16(4, ZIP_VERSION, true);
    centralView.setUint16(6, ZIP_VERSION, true);
    centralView.setUint16(8, UTF8_NAMES, true);
    centralView.setUint16(10, STORED, true);
    centralView.setUint16(14, DOS_DATE_1980_01_01, true);
    centralView.setUint32(16, checksum, true);
    centralView.setUint32(20, data.length, true);
    centralView.setUint32(24, data.length, true);
    centralView.setUint16(28, nameBytes.length, true);
    centralView.setUint32(42, offset, true);
    central.set(nameBytes, 46);

    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }

  const centralSize = centrals.reduce((total, central) => total + central.length, 0);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, END_OF_CENTRAL_DIRECTORY, true);
  endView.setUint16(8, centrals.length, true);
  endView.setUint16(10, centrals.length, true);
  endView.setUint32(12, centralSize, true);
  endView.setUint32(16, offset, true);

  const archive = new Uint8Array(offset + centralSize + end.length);
  let cursor = 0;
  for (const part of [...locals, ...centrals, end]) {
    archive.set(part, cursor);
    cursor += part.length;
  }
  return archive;
}

export async function zipDirectory(root: string): Promise<Uint8Array> {
  const entries: ZipEntry[] = [];
  const items = await readdir(root, { recursive: true, withFileTypes: true });
  const named = items.map((item) => ({ item, name: slashPathOf(relative(root, join(item.parentPath, item.name))) }));
  for (const { item, name } of named.toSorted((a, b) => (a.name < b.name ? -1 : 1))) {
    if (item.isDirectory()) entries.push([`${name}/`, '']);
    else entries.push([name, await readFile(join(item.parentPath, item.name))]);
  }
  return archiveOf(entries);
}
