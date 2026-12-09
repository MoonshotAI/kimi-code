export function parseMarketCsv(bytes: Uint8Array): readonly (readonly string[])[] {
  let csv: string;
  try {
    csv = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    throw new Error('Invalid UTF-8 in market CSV', { cause: error });
  }
  if (csv.length === 0) return [];

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let state: 'unquoted' | 'quoted' | 'closed' = 'unquoted';

  for (let index = 0; index < csv.length; index++) {
    const char = csv[index];
    if (state === 'quoted') {
      if (char === '"') {
        state = 'closed';
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      if (state === 'closed') {
        field += char;
      } else if (field.length > 0) {
        throw new Error('Unexpected quote in unquoted market CSV field');
      }
      state = 'quoted';
      continue;
    }
    if (char === ',' || char === '\r' || char === '\n') {
      row.push(field);
      field = '';
      state = 'unquoted';
      if (char !== ',') {
        if (char === '\r') {
          if (csv[index + 1] !== '\n') throw new Error('Market CSV requires LF or CRLF between records');
          index++;
        }
        rows.push(row);
        row = [];
      }
      continue;
    }
    if (state === 'closed') throw new Error('Unexpected character after quoted market CSV field');
    field += char;
  }

  if (state === 'quoted') throw new Error('Unclosed quote in market CSV');
  if (row.length > 0 || !csv.endsWith('\n')) {
    row.push(field);
    rows.push(row);
  }
  const width = rows[0]?.length;
  if (rows.some((record) => record.length !== width)) {
    throw new Error('Market CSV records must have the same number of fields');
  }
  return rows;
}
