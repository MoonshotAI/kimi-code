import type { ModelRequest } from '@moonshot-ai/testkit/model';

interface WebSend {
  inputReadyMs?: number;
  enterMs?: number;
  echoMs?: number;
  create?: Exchange;
  profile?: Exchange;
  submit?: Exchange;
}

interface Exchange {
  readonly startMs: number;
  responseMs?: number;
  status?: number;
}

interface Progress {
  readonly delayed?: true;
  readonly returnedMs?: number;
  readonly web?: WebSend;
}

export type FirstSend = Progress & (
  | { readonly state: 'received'; readonly receivedMs: number; readonly replyStartedMs?: number }
  | { readonly state: 'not-dispatched' | 'no-request' | 'unmatched' }
);

function validTime(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0;
}

function exchangeOf(source?: Exchange): Exchange | undefined {
  if (!source || !validTime(source.startMs)) return undefined;
  const { startMs, responseMs, status } = source;
  if (validTime(responseMs) && responseMs >= startMs && validTime(status) && status >= 100 && status < 600) {
    return { startMs, responseMs, status };
  }
  return { startMs };
}

export function firstSendOf(value: FirstSend | null | undefined): FirstSend | null | undefined {
  if (value === undefined || value === null) return value;
  const { state, returnedMs, delayed, web } = value;
  if (returnedMs !== undefined && !validTime(returnedMs)) return undefined;
  const progress: Progress = {
    returnedMs, delayed: delayed === true ? true : undefined,
    web: web && typeof web === 'object' ? {
      inputReadyMs: validTime(web.inputReadyMs) ? web.inputReadyMs : undefined,
      enterMs: validTime(web.enterMs) ? web.enterMs : undefined,
      echoMs: validTime(web.echoMs) ? web.echoMs : undefined,
      create: exchangeOf(web.create), profile: exchangeOf(web.profile), submit: exchangeOf(web.submit),
    } : undefined,
  };
  if (state === 'not-dispatched' || state === 'no-request' || state === 'unmatched') return { ...progress, state };
  if (state !== 'received' || !validTime(value.receivedMs)) return undefined;
  const { receivedMs, replyStartedMs } = value;
  if (progress.web?.enterMs !== undefined && progress.web.enterMs > receivedMs) return undefined;
  return { ...progress, state, receivedMs, replyStartedMs: validTime(replyStartedMs) && replyStartedMs >= receivedMs ? replyStartedMs : undefined };
}

type Receipt = Pick<ModelRequest, 'index' | 'lane' | 'laneIndex' | 'receivedAt' | 'replyStartedAt' | 'userTextsSinceReply' | 'metadata'>;

interface Request {
  method(): string;
  url(): string;
  frame(): unknown;
}

interface Response {
  request(): Request;
  status(): number;
}

export interface SendEvents {
  request: Request;
  response: Response;
}

export const SESSION_PATH = '/api/v1/sessions';

interface PageEvents {
  mainFrame(): unknown;
  on(name: 'request', listener: (request: Request) => void): void;
  on(name: 'response', listener: (response: Response) => void): void;
  off(name: 'request', listener: (request: Request) => void): void;
  off(name: 'response', listener: (response: Response) => void): void;
}

function endpoint(page: PageEvents, request: Request) {
  const method = request.method();
  if (method !== 'POST' && method !== 'PUT') return;
  try {
    if (request.frame() !== page.mainFrame()) return;
  } catch {
    return;
  }
  const url = URL.parse(request.url());
  if (!url) return;
  const { origin, pathname } = url;
  if (method === 'POST' && pathname === SESSION_PATH) return { origin, kind: 'create' as const };
  if (!pathname.startsWith(SESSION_PATH + '/')) return;
  const parts = pathname.slice(SESSION_PATH.length + 1).split('/');
  const [session, action, prompt] = parts;
  if (!session) return;
  if (method === 'POST' && action === 'profile' && parts.length === 2) return { origin, session, kind: 'profile' as const };
  if (method === 'PUT' && action === 'prompts' && prompt && parts.length === 3) return { origin, session, prompt, kind: 'submit' as const };
}

function samePrompt(encoded?: string, id?: string): boolean {
  if (encoded === undefined || id === undefined) return true;
  try {
    return decodeURIComponent(encoded) === id;
  } catch {
    return false;
  }
}

export class FirstSendObserver {
  private readonly web: WebSend = {};
  private returnedMs?: number;
  private enter?: number;
  private boundary?: number;
  private stop?: () => void;
  private promptId?: string;
  private ambiguous = false;

  private readonly now: () => number;
  private readonly requireEnter: boolean;

  constructor(private readonly prompt: string, private readonly start: number, options: {
    readonly requireEnter?: boolean;
    readonly now?: () => number;
  } = {}) {
    this.now = options.now ?? (() => performance.now());
    this.requireEnter = options.requireEnter ?? false;
  }

  private elapsed(): number {
    return Math.round(this.now() - this.start);
  }

  readyToSend(): void {
    if (this.boundary === undefined) this.web.inputReadyMs = this.elapsed();
  }

  pressingEnter(page: PageEvents): void {
    if (this.boundary !== undefined || this.enter !== undefined) return;
    this.enter = this.now();
    this.web.enterMs = Math.round(this.enter - this.start);
    const pending = new Map<Request, Exchange>();
    let origin: string | undefined;
    let session: string | undefined;
    const sent = (request: Request) => {
      const route = endpoint(page, request);
      if (!route || this.boundary !== undefined) return;
      origin ??= route.origin;
      session ??= route.session;
      if (origin !== route.origin || (route.session && session !== route.session) || this.web[route.kind]) {
        this.ambiguous = true;
        return;
      }
      if (route.kind === 'submit') this.promptId = route.prompt;
      const exchange = { startMs: this.elapsed() };
      this.web[route.kind] = exchange;
      pending.set(request, exchange);
    };
    const responded = (response: Response) => {
      const exchange = pending.get(response.request());
      if (exchange && this.boundary === undefined) {
        exchange.responseMs = this.elapsed();
        exchange.status = response.status();
      }
    };
    page.on('request', sent);
    page.on('response', responded);
    this.stop = () => {
      page.off('request', sent);
      page.off('response', responded);
    };
  }

  sawMessage(): void {
    if (this.boundary === undefined) this.web.echoMs = this.elapsed();
  }

  returned(): void {
    if (this.boundary === undefined) this.returnedMs = this.elapsed();
  }

  close(): number {
    this.boundary ??= this.now();
    this.stop?.();
    this.stop = undefined;
    return this.boundary;
  }

  result(first: Receipt | undefined): FirstSend {
    const end = this.close();
    const inWindow = first && first.receivedAt >= (this.enter ?? this.start) && first.receivedAt < end;
    const id = inWindow && first.lane === 'main' ? first.metadata?.userInputId : undefined;
    const conflict = this.ambiguous || !samePrompt(this.promptId, id);
    const { enterMs, inputReadyMs, echoMs } = this.web;
    const progress: Progress = {
      returnedMs: this.returnedMs,
      web: inputReadyMs === undefined ? undefined : conflict ? { inputReadyMs, enterMs, echoMs } : this.web,
    };
    if (!first || first.receivedAt >= end) return { ...progress, state: 'no-request' };
    if (!inWindow || conflict || first.index !== 0 || first.lane !== 'main' || first.laneIndex !== 0 ||
        ((this.requireEnter || inputReadyMs !== undefined) && this.enter === undefined) ||
        first.userTextsSinceReply.length !== 1 || first.userTextsSinceReply[0] !== this.prompt) {
      return { ...progress, state: 'unmatched' };
    }
    const reply = first.replyStartedAt;
    return {
      ...progress, state: 'received',
      receivedMs: Math.round(first.receivedAt - this.start),
      replyStartedMs: reply !== undefined && reply >= first.receivedAt && reply < end ? Math.round(reply - this.start) : undefined,
    };
  }
}
