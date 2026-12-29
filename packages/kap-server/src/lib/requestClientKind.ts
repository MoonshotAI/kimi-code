import {
  IBootstrapService,
  parseClientKind,
  resolveKapClientKind,
  type ClientKind,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { REMOTE_CONTROL_ACCESS_HEADER } from '@moonshot-ai/remote-control';

import { HOST_BRIDGE_REMOTE_ADDRESS } from '../transport/jsonlRpcStream';

export const CALLER_CLIENT_KIND_HEADER = 'x-kimi-caller-client-kind';

export function callerClientKind(
  core: Scope,
  headers: Record<string, unknown>,
): ClientKind | undefined {
  return (
    parseClientKind(headers[CALLER_CLIENT_KIND_HEADER]) ??
    core.accessor.get(IBootstrapService).clientKind
  );
}

export function requestClientKind(
  core: Scope,
  req: { readonly headers: Record<string, unknown> },
): ClientKind | undefined {
  const channel = req.headers[REMOTE_CONTROL_ACCESS_HEADER];
  return resolveKapClientKind(
    callerClientKind(core, req.headers),
    typeof channel === 'string' ? channel : undefined,
  );
}

export function isLocalDesktopRequest(
  core: Scope,
  req: {
    readonly headers: Record<string, unknown>;
    readonly raw?: { readonly socket?: { readonly remoteAddress?: string | undefined } };
  },
): boolean {
  const kind = requestClientKind(core, req);
  return (
    (kind === 'desktop' || kind === 'desktop/rc') &&
    req.raw?.socket?.remoteAddress !== HOST_BRIDGE_REMOTE_ADDRESS
  );
}
