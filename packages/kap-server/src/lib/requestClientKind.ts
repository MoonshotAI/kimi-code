import {
  IBootstrapService,
  resolveKapClientKind,
  type ClientKind,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { REMOTE_CONTROL_ACCESS_HEADER } from '@moonshot-ai/remote-control';

export function requestClientKind(
  core: Scope,
  req: { readonly headers: Record<string, unknown> },
): ClientKind | undefined {
  const channel = req.headers[REMOTE_CONTROL_ACCESS_HEADER];
  return resolveKapClientKind(
    core.accessor.get(IBootstrapService).clientKind,
    typeof channel === 'string' ? channel : undefined,
  );
}
