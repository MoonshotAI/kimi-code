import { serve } from '@hono/node-server';

import { createApp } from './app';
import {
  hostForUrl,
  resolveHost,
  resolveKimiCodeHome,
  resolvePort,
  resolveVisAuthToken,
} from './config';
import type { WebAsset } from './lib/web-asset';

export interface StartVisServerOptions {
  readonly homeDir?: string;
  readonly port?: number;
  readonly host?: string;
  readonly authToken?: string;
  readonly webAsset?: WebAsset;
}

export interface StartedVisServer {
  readonly port: number;
  readonly host: string;
  readonly url: string;
  readonly close: () => Promise<void>;
}

export async function startVisServer(opts: StartVisServerOptions = {}): Promise<StartedVisServer> {
  const host = opts.host ?? resolveHost();
  const authToken = opts.authToken ?? resolveVisAuthToken(host);
  const homeDir = opts.homeDir ?? resolveKimiCodeHome();
  const app = await createApp({ authToken, homeDir, webAsset: opts.webAsset });
  const port = opts.port ?? resolvePort();

  return new Promise<StartedVisServer>((resolveStarted, rejectStarted) => {
    // Before the listening callback fires an `error` means the bind failed, so
    // it rejects the start promise. Afterwards the same event is a runtime
    // failure of a server that is already serving; calling `rejectStarted`
    // there would be a no-op and the error would vanish, so it is reported
    // instead.
    const onStartupError = (error: Error): void => {
      rejectStarted(error);
    };
    const server = serve({ fetch: app.fetch, hostname: host, port }, (info) => {
      server.removeListener('error', onStartupError);
      server.on('error', (error: Error) => {
        process.stderr.write(`[vis-server] server error: ${error.message}\n`);
      });
      resolveStarted({
        port: info.port,
        host,
        url: `http://${hostForUrl(host)}:${info.port}/`,
        close: () =>
          new Promise<void>((done, fail) => {
            server.close((err?: Error) => (err ? fail(err) : done()));
          }),
      });
    });
    server.once('error', onStartupError);
  });
}
