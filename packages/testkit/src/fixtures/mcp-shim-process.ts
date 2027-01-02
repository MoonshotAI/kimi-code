import { readFileSync, writeFileSync } from 'node:fs';

import type { FakeMcpShimSpec } from '#/fixtures/mcp';

const argv = process.argv.slice(2);
const spec = JSON.parse(readFileSync(argv[0]!, 'utf8')) as FakeMcpShimSpec;
writeFileSync(spec.argvLog, JSON.stringify(argv), 'utf8');
process.argv[2] = JSON.stringify(spec.server);
await import('#/fixtures/mcp-server-process');
