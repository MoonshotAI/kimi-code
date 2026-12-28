export function pngHeader(width: number, height: number): Uint8Array {
  const bytes = Buffer.alloc(24);
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(bytes);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

export interface KittyPlacement {
  readonly row: number;
  readonly column: number;
  readonly columns: number;
  readonly rows: number;
}

export function kittyPlacements(output: string): KittyPlacement[] {
  const placements: KittyPlacement[] = [];
  let cursor = { row: -1, column: -1 };
  for (const [, row, column, controls] of output.matchAll(/\u001B\[(\d+);(\d+)H|\u001B_G([^;\u001B]*)/g)) {
    if (controls === undefined) {
      cursor = { row: Number(row) - 1, column: Number(column) - 1 };
      continue;
    }
    const keys = new Map(controls.split(',').map((pair) => pair.split('=') as [string, string]));
    if (keys.get('a') !== 'T' && keys.get('a') !== 'p') continue;
    placements.push({ ...cursor, columns: Number(keys.get('c')), rows: Number(keys.get('r')) });
  }
  return placements;
}
