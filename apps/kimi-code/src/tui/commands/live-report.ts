import type { Element } from '@moonshot-ai/pi-tui/dom';

import { t } from '#/tui/i18n';

import type { Fetched } from '../components/dialogs/report-content';
import type { ReportDialog } from '../components/dialogs/report-dialog';
import { formatErrorMessage } from '../utils/event-payload';

const POLL_INTERVAL_MS = 500;

export interface ResourceOptions<T> {
  readonly initial?: T | undefined;
  readonly pollWhile?: (value: T) => boolean;
}

export interface ReportAction {
  readonly label: string;
  readonly run: () => void;
}

export interface ReportPage<V> {
  readonly view: () => V;
  readonly content: (view: V) => readonly (readonly Element[])[];
  readonly action: () => ReportAction | undefined;
  readonly title?: (view: V) => string;
}

export class Resource<T> {
  #current: Fetched<T>;
  #busy = false;
  #run = 0;
  #stopped = false;
  #poll: ReturnType<typeof setTimeout> | undefined;
  readonly #fetch: () => Promise<T>;
  readonly #changed: () => void;
  readonly #pollWhile: ((value: T) => boolean) | undefined;

  constructor(fetch: () => Promise<T>, changed: () => void, options: ResourceOptions<T> = {}) {
    this.#fetch = fetch;
    this.#changed = changed;
    this.#pollWhile = options.pollWhile;
    this.#current = options.initial === undefined ? { state: 'loading' } : { state: 'ready', value: options.initial };
  }

  get current(): Fetched<T> {
    return this.#current;
  }

  get busy(): boolean {
    return this.#busy;
  }

  get value(): T | undefined {
    return this.#current.state === 'ready' ? this.#current.value : undefined;
  }

  reload(): void {
    if (this.#stopped) return;
    const run = this.#next();
    if (this.#current.state === 'failed') this.#current = { state: 'loading' };
    this.#busy = true;
    this.#changed();
    new Promise<T>((resolve) => {
      resolve(this.#fetch());
    }).then(
      (value) => {
        this.#settle(run, { state: 'ready', value });
      },
      (error: unknown) => {
        this.#settle(run, { state: 'failed', error: formatErrorMessage(error) });
      },
    );
  }

  replace(value: T): void {
    this.#settle(this.#next(), { state: 'ready', value });
  }

  stop(): void {
    this.#stopped = true;
    this.#next();
  }

  #next(): number {
    clearTimeout(this.#poll);
    this.#run += 1;
    return this.#run;
  }

  #settle(run: number, next: Fetched<T>): void {
    if (this.#stopped || run !== this.#run) return;
    this.#current = next;
    this.#busy = false;
    this.#changed();
    if (next.state === 'ready' && this.#pollWhile?.(next.value) === true) {
      this.#poll = setTimeout(() => {
        this.reload();
      }, POLL_INTERVAL_MS);
    }
  }
}

export interface Loadable {
  readonly current: { readonly state: Fetched<unknown>['state'] };
  reload(): void;
  stop(): void;
}

export class LiveReport {
  readonly #dialog: ReportDialog;
  readonly #resources: Loadable[] = [];
  #render: () => void = () => undefined;
  #action: ReportAction | undefined;

  constructor(dialog: ReportDialog) {
    this.#dialog = dialog;
    dialog.addEventListener('close', () => {
      for (const resource of this.#resources) resource.stop();
    });
    dialog.addEventListener('tabchange', () => {
      this.#render();
    });
    dialog.addEventListener('actioninvoke', () => {
      this.#action?.run();
    });
  }

  load<T>(fetch: () => Promise<T>, options?: ResourceOptions<T>): Resource<T> {
    const resource = new Resource(fetch, () => this.#render(), options);
    this.#resources.push(resource);
    return resource;
  }

  retryFailed(resources: readonly (Loadable | undefined)[] = this.#resources): ReportAction | undefined {
    const failed = resources.filter((resource): resource is Loadable => resource?.current.state === 'failed');
    if (failed.length === 0) return undefined;
    return {
      label: t({ en: 'retry', zh: '重试' }),
      run: () => {
        for (const resource of failed) resource.reload();
      },
    };
  }

  show<V>(page: ReportPage<V>): void {
    for (const resource of this.#resources) resource.reload();
    let shown: string | undefined;
    this.#render = () => {
      const view = page.view();
      const key = JSON.stringify(view);
      if (key !== shown) {
        if (page.title !== undefined) this.#dialog.title = page.title(view);
        this.#dialog.pages = page.content(view);
      }
      shown = key;
      this.#action = page.action();
      this.#dialog.actionLabel = this.#action?.label ?? '';
    };
    this.#render();
  }
}
