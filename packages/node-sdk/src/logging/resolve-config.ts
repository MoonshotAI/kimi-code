import { resolveLoggingConfig } from '@moonshot-ai/agent-core-v2/_base/log/logConfig';

import { getRootLogger } from './logger';

export function configureDiagnosticLogs(homeDir: string): Promise<void> {
  return getRootLogger().configure(resolveLoggingConfig({ homeDir, env: process.env }));
}
