import { describe, expect, it } from 'vitest';

// @ts-expect-error -- plain .mjs boundary gate shared with root lint:checks
import { checkOutsideV1x, checkWireV1xLeaf, main as checkWireV1xBoundaryMain } from '../../../../scripts/checks/check-wire-v1x-boundary.mjs';

describe('check-wire-v1x-boundary', () => {
  it('passes on the repository working tree', () => {
    expect(checkWireV1xBoundaryMain()).toBe(0);
  });

  it('rejects retired 1.x Event2 identifiers and messageCodec deep imports outside wire/v1x', () => {
    const sources: Record<string, string> = {
      'packages/agent-core-v2/src/features/example.ts': [
        "import { TurnEnded } from '#/agent/loop/turnOps';",
        "import { contextFromHistoryEntry } from '#/wire/v1x/messageCodec';",
        'void TurnEnded;',
        'void contextFromHistoryEntry;',
      ].join('\n'),
    };
    const findings: string[] = checkOutsideV1x(Object.keys(sources), (file: string) => sources[file]!);
    expect(findings.some((line: string) => line.includes('retired 1.x Event2 identifier "TurnEnded"'))).toBe(true);
    expect(findings.some((line: string) => line.includes('forbidden 1.x wire deep import "#/wire/v1x/messageCodec"'))).toBe(true);
  });

  it('rejects unregistered runtime edges in the wire/v1x closure', () => {
    const sources: Record<string, string> = {
      'packages/agent-core-v2/src/wire/v1x/index.ts': "export { bad } from '#/agent/loop/loopService';",
      'packages/agent-core-v2/src/agent/loop/loopService.ts': "import { EVENT2_REGISTRY } from '#/app/event/event2';\nexport const bad = EVENT2_REGISTRY.size;",
      'packages/agent-core-v2/src/app/event/event2.ts': 'export const EVENT2_REGISTRY = new Map();',
    };
    const { findings } = checkWireV1xLeaf({
      files: Object.keys(sources),
      readText: (file: string) => sources[file]!,
      fileExists: (file: string) => file in sources,
    });
    expect(findings.some((line: string) => line.includes('is not a registered pure reducer leaf'))).toBe(true);
  });
});
