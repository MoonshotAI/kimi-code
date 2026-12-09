import '#/index';
import { logSeed, resolveLoggingConfig } from '#/_base/log/logConfig';
import { bootstrap } from '#/app/bootstrap/bootstrap';
import { IMarketCardService, IMarketDataSource } from '#/app/marketCards/marketCardService';
import { stubClientIdentity } from '../bootstrap/stubs';

const [homeDir, workspaceId, cardId] = process.argv.slice(2);
if (!homeDir || !workspaceId || !cardId) throw new Error('Expected home, workspace and card identifiers');
const { app } = bootstrap({ homeDir, clientIdentity: stubClientIdentity }, [
  ...logSeed(resolveLoggingConfig({ homeDir, env: { KIMI_LOG_LEVEL: 'off' } })),
  [IMarketDataSource, {
    resolveSecurity: async () => { throw new Error('A refresh must use the existing binding'); },
    query: async () => {
      process.stdout.write('query started\n');
      return new Promise<never>(() => process.stdin.resume());
    },
  }],
]);
const accepted = await app.accessor.get(IMarketCardService).refresh(workspaceId, cardId, { idempotencyKey: 'owner' });
process.stdout.write(`accepted ${accepted.runId}\n`);
