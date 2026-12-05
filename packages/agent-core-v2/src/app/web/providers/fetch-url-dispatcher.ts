import { Socket, type SocketConstructorOpts, type TcpNetConnectOpts } from 'node:net';

import { Agent, buildConnector, errors } from '#/_base/utils/undici-npm';

const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;

type ConnectOptions = Parameters<typeof buildConnector>[0];
type Connector = ReturnType<typeof buildConnector>;
type ConnectorCallback = Parameters<Connector>[1];

export function createFetchUrlDispatcher(options: ConnectOptions = {}): Agent {
  const connect = buildConnector(options);
  const timeout = options.timeout ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const socketInit = options as SocketConstructorOpts;
  return new Agent({
    connect: (target, callback) => {
      if (
        target.protocol !== 'https:' ||
        target.httpSocket !== undefined ||
        (target.socketPath !== undefined && target.socketPath !== null) ||
        (options.socketPath !== undefined && options.socketPath !== null)
      ) {
        connect(target, callback);
        return;
      }

      const port = Number(target.port) || 443;
      let settled = false;
      let tcpConnected = false;
      const finish: ConnectorCallback = (...args) => {
        if (settled) return;
        settled = true;
        callback(...args);
      };
      const socket = new Socket({
        ...(socketInit.allowHalfOpen !== undefined
          ? { allowHalfOpen: socketInit.allowHalfOpen }
          : {}),
        ...(socketInit.signal !== undefined ? { signal: socketInit.signal } : {}),
      });
      socket.on('error', (error) => {
        finish(error, null);
      });
      const onTimeout = () => {
        setImmediate(() => {
          if (settled || tcpConnected) return;
          const attempted = socket.autoSelectFamilyAttemptedAddresses;
          const targetDescription =
            attempted !== undefined && attempted.length > 0
              ? `attempted addresses: ${attempted.join(', ')}`
              : `attempted address: ${target.hostname}:${String(port)}`;
          socket.destroy(
            new errors.ConnectTimeoutError(
              `Connect Timeout Error (${targetDescription}, timeout: ${String(timeout)}ms)`,
            ),
          );
        });
      };
      if (timeout > 0) socket.setTimeout(timeout, onTimeout);
      socket.once('connect', () => {
        tcpConnected = true;
        socket.setTimeout(0);
        socket.removeListener('timeout', onTimeout);
        try {
          connect({ ...target, httpSocket: socket }, finish);
        } catch (error) {
          socket.destroy();
          finish(error instanceof Error ? error : new Error(String(error)), null);
        }
      });
      const socketOptions = {
        ...options,
        host: target.hostname,
        port,
        ...(target.localAddress ? { localAddress: target.localAddress } : {}),
      } as TcpNetConnectOpts;
      socket.connect(socketOptions);
    },
  });
}
