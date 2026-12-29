import {
  IBootstrapService,
  parseClientKind,
  resolveKapClientKind,
  type ClientKind,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { REMOTE_CONTROL_ACCESS_HEADER } from '@moonshot-ai/remote-control';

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
