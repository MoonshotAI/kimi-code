import { describe, expect, it } from 'bun:test';

import { parseReferenceMatrix } from '#/features/spec/specReferenceMatrix';

const VALID = JSON.stringify({
  version: 1,
  entities: ['Account'],
  lifecycles: ['create'],
  exceptions: ['empty'],
  cells: [{ entity: 'Account', lifecycle: 'create', exception: 'empty', taskIds: ['T1'], covered: true }],
});

describe('spec reference matrix', () => {
  it('parses a fenced matrix and its cells', () => {
    const result = parseReferenceMatrix(`## Reference matrix\n\`\`\`json\n${VALID}\n\`\`\``);
    expect(result.error).toBeUndefined();
    expect(result.matrix?.entities).toEqual(['Account']);
    expect(result.matrix?.cells[0]).toMatchObject({ taskIds: ['T1'], covered: true });
  });

  it('rejects malformed JSON, a bad version and missing cells', () => {
    expect(parseReferenceMatrix('not json').error).toBe('Reference matrix JSON is malformed');
    expect(parseReferenceMatrix('{"version":2,"entities":[],"lifecycles":[],"exceptions":[],"cells":[]}').error).toBe(
      'Reference matrix version must be 1',
    );
    expect(parseReferenceMatrix('{"version":1,"entities":[]}').error).toBe(
      'Reference matrix needs entities, lifecycles and exceptions arrays',
    );
  });
});
