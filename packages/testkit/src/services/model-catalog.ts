import { createFetchTransport } from '#/model/fetch-transport';
import { serveHttp, type HttpEndpoint } from '#/model/http-transport';
import type { PlaybackSink } from '#/model/playback';
import type { IncomingRequest } from '#/model/transport';
import { isServiceFailure, respond, type ServiceFailure } from '#/services/kimi-services';
import { RequestLog } from '#/services/request-log';

const VIRTUAL_ORIGIN = 'http://model-catalog.testkit.invalid';

export type CatalogEndpoint = 'catalog' | 'unknown';

export interface CatalogRequest {
  readonly index: number;
  readonly endpoint: CatalogEndpoint;
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly authorization?: string;
}

export interface ModelCatalogOptions {
  readonly apiKey?: string;
}

export interface ModelCatalog {
  readonly fetch: typeof fetch;
  readonly origin: string;
  readonly url: string;
  listen(): Promise<string>;
  providers(reply: Readonly<Record<string, unknown>> | ServiceFailure): void;
  requests(endpoint?: CatalogEndpoint): readonly CatalogRequest[];
  problems(): readonly string[];
  verify(): void;
  close(): Promise<void>;
}

export function createModelCatalog(options: ModelCatalogOptions = {}): ModelCatalog {
  return new ModelCatalogImpl(options);
}

export async function startModelCatalog(options: ModelCatalogOptions = {}): Promise<ModelCatalog> {
  const catalog = createModelCatalog(options);
  await catalog.listen();
  return catalog;
}

interface ScriptedCatalog {
  readonly reply: Readonly<Record<string, unknown>> | ServiceFailure;
  requested: number;
}

class ModelCatalogImpl implements ModelCatalog {
  readonly fetch: typeof fetch;
  private endpoint: HttpEndpoint | undefined;
  private readonly log = new RequestLog<CatalogEndpoint, CatalogRequest>();
  private readonly scripted: ScriptedCatalog[] = [];

  constructor(private readonly options: ModelCatalogOptions) {
    this.fetch = createFetchTransport((incoming, sink) => this.handle(incoming, sink));
  }

  get origin(): string {
    return this.endpoint?.origin ?? VIRTUAL_ORIGIN;
  }

  get url(): string {
    return `${this.origin}/api.json`;
  }

  async listen(): Promise<string> {
    this.endpoint ??= await serveHttp((incoming, sink) => this.handle(incoming, sink));
    return this.url;
  }

  providers(reply: Readonly<Record<string, unknown>> | ServiceFailure): void {
    this.scripted.push({ reply, requested: 0 });
  }

  requests(endpoint?: CatalogEndpoint): readonly CatalogRequest[] {
    return this.log.requests(endpoint);
  }

  problems(): readonly string[] {
    return this.log.problems();
  }

  verify(): void {
    const unfinished = this.scripted.filter((catalog) => catalog.requested === 0).map(() => 'a scripted model catalog was never requested');
    this.log.verify('The fake model catalog', unfinished);
  }

  async close(): Promise<void> {
    await this.endpoint?.close();
  }

  private handle(incoming: IncomingRequest, sink: PlaybackSink): Promise<void> {
    const path = incoming.path.split('?')[0] ?? incoming.path;
    const endpoint: CatalogEndpoint = incoming.method === 'GET' ? 'catalog' : 'unknown';
    const authorization = incoming.headers['authorization'];
    const index = this.log.size;
    this.log.add({ index, endpoint, method: incoming.method, path: incoming.path, headers: incoming.headers, ...(authorization === undefined ? {} : { authorization }) });
    if (endpoint === 'unknown') {
      this.log.problem(`unexpected request ${incoming.method} ${incoming.path}`);
      respond(sink, 404, { error: { message: `the fake model catalog has no endpoint ${incoming.method} ${path}` } });
      return Promise.resolve();
    }
    if (this.options.apiKey !== undefined && authorization !== `Bearer ${this.options.apiKey}`) {
      this.log.problem(`request #${String(index)} to ${path} used the wrong API key`);
      respond(sink, 401, { error: { message: 'invalid API key' } });
      return Promise.resolve();
    }
    const scripted = this.scripted.at(-1);
    if (scripted === undefined) {
      this.log.problem(`request #${String(index)} asked for the model catalog, but no catalog was scripted`);
      respond(sink, 500, { error: { message: 'no scripted catalog' } });
      return Promise.resolve();
    }
    scripted.requested += 1;
    const reply = scripted.reply;
    if (isServiceFailure(reply)) respond(sink, reply.status, { error: { message: reply.message } });
    else respond(sink, 200, reply);
    return Promise.resolve();
  }
}

