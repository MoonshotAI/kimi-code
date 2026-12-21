import type { ServicesAccessor } from '#/_base/di/instantiation';
import { timeoutOutcome } from '#/_base/utils/promise';
import { IConfigService } from '#/app/config/config';
import {
  DEFAULT_MCP_STARTUP_WAIT_MS,
  MCP_SECTION,
  type McpSection,
} from '#/features/mcp/app/mcpConfig/configSection';
import { ISessionMcpHandle } from '#/features/mcp/session/sessionMcpHandle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';

const openingByContext = new WeakMap<ISessionContext, Promise<void>>();

export function ensureSessionOpened(accessor: ServicesAccessor): Promise<void> {
  const ctx = accessor.get(ISessionContext);
  let opening = openingByContext.get(ctx);
  if (opening !== undefined) return opening;
  opening = waitForSessionMcp(accessor);
  openingByContext.set(ctx, opening);
  void opening.catch(() => {
    if (openingByContext.get(ctx) === opening) openingByContext.delete(ctx);
  });
  return opening;
}

async function waitForSessionMcp(accessor: ServicesAccessor): Promise<void> {
  const mcp = accessor.get(ISessionMcpHandle);
  const ready = mcp.ready;
  const waitMs =
    accessor.get(IConfigService).get<McpSection | undefined>(MCP_SECTION)?.startupWaitMs ??
    DEFAULT_MCP_STARTUP_WAIT_MS;
  if (waitMs <= 0) {
    void ready.catch(() => undefined);
    return;
  }
  const deadline = timeoutOutcome(waitMs, undefined);
  try {
    await Promise.race([ready, deadline]);
  } finally {
    deadline.clear();
  }
}
