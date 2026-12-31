import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  createTestHome,
  kimiCliBuild,
  kimiCliCommand,
  mergeKimiConfig,
  repoPath,
  writeKimiConfig,
  type KimiConfig,
  type NodeCommand,
  type TestHome,
} from '@moonshot-ai/testkit/fixtures';
import { KapProcess } from '@moonshot-ai/testkit/kap';
import { createFakeModel, fakeModelConfig, kimiModelOptions, type FakeModel } from '@moonshot-ai/testkit/model';
import { startKimiServices, type KimiServices } from '@moonshot-ai/testkit/services';
import { afterAll, afterEach, beforeAll, beforeEach, onTestFailed, vi } from 'vitest';
import type { App } from 'vue';

import {
  accessibleName,
  getByRole,
  isHidden,
  queryAllByRole,
  queryByRole,
  roleOf,
  screen,
  settle,
  within,
} from '../../features/helpers/dom';
import { installBrowserGaps } from './browser';
import { label } from './labels';

export interface OpenAppOptions {
  readonly config?: KimiConfig;
  readonly askForWorkspaceTrust?: true;
  readonly before?: (
    kap: KapProcess,
    model: FakeModel,
    around: { readonly home: TestHome; readonly kimi: KimiServices },
  ) => Promise<void>;
  readonly ready?: () => void;
  readonly kimiAccount?:
    | boolean
    | { readonly models: readonly { id: string; display_name: string }[] };
}

export interface RunningApp {
  readonly kap: KapProcess;
  readonly model: FakeModel;
  readonly kimi: KimiServices;
  readonly home: TestHome;
  close(): Promise<void>;
}

/** The E2E scenarios run the Desktop app on the other common model, `k3.1-pro`. */
export const APP_MODEL = 'k3.2-flash';
const SERVER_START_ATTEMPTS = 2;
const APP_READY_TIMEOUT = 60_000;

const BASE_CONFIG: KimiConfig = {
  defaultPermissionMode: 'yolo',
  extra: { model_catalog: { refresh_on_start: false, refresh_interval_ms: 0 } },
};

function serverCommand(): NodeCommand {
  const build = kimiCliBuild();
  if (build === 'dist') return kimiCliCommand(build);
  const tsx = createRequire(repoPath('package.json')).resolve('tsx/package.json');
  return {
    entry: repoPath('apps', 'kimi-code', 'src', 'main.ts'),
    imports: [
      pathToFileURL(join(dirname(tsx), 'dist', 'loader.mjs')).href,
      pathToFileURL(repoPath('build', 'register-raw-text-loader.mjs')).href,
    ],
    env: {
      TSX_TSCONFIG_PATH: repoPath('apps', 'kimi-code', 'tsconfig.dev.json'),
      KIMI_CODE_DEV_SERVER: '1',
    },
  };
}

export function eventually<T>(check: () => T | Promise<T>, timeout = 10_000): Promise<T> {
  return vi.waitFor(check, { interval: 10, timeout });
}

const appErrors: string[] = [];
let watchingAppErrors = false;

function watchAppErrors(): void {
  if (watchingAppErrors) return;
  watchingAppErrors = true;
  const original = console.error.bind(console);
  console.error = (...parts: unknown[]) => {
    const [first] = parts;
    if (
      typeof first === 'string' &&
      /\b(?:vue error|window error|unhandled rejection)\b/.test(first)
    )
      appErrors.push(parts.map(String).join('\n'));
    original(...parts);
  };
  window.addEventListener('error', (event) =>
    appErrors.push(
      `Uncaught error: ${event.message}\n${event.error instanceof Error ? (event.error.stack ?? '') : ''}`,
    ),
  );
  window.addEventListener('unhandledrejection', (event) =>
    appErrors.push(`Unhandled rejection: ${String(event.reason)}`),
  );
}

export function takeAppErrors(): string[] {
  return appErrors.splice(0);
}

async function closeAll(closers: ReadonlyArray<() => void | Promise<void>>): Promise<void> {
  const failures: unknown[] = [];
  for (const close of closers) {
    try {
      await close();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(failures, `Closing the app left ${failures.length} problems`);
}

function timedOut(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.cause instanceof Error &&
    error.cause.name === 'WaitTimeoutError'
  );
}

async function startServer(home: TestHome, env: Record<string, string | undefined>): Promise<KapProcess> {
  const slow: unknown[] = [];
  for (let attempt = 1; attempt <= SERVER_START_ATTEMPTS; attempt += 1) {
    try {
      return await KapProcess.start({ home, command: serverCommand(), env });
    } catch (error) {
      if (!timedOut(error)) throw error;
      slow.push(error);
      process.stderr.write(
        `\nThe kimi web server was not ready in time on try ${attempt} of ${SERVER_START_ATTEMPTS}:\n${String(error)}\n`,
      );
    }
  }
  throw new AggregateError(
    slow,
    `The kimi web server was too slow to start in each of ${SERVER_START_ATTEMPTS} tries. This is a busy machine, not a failed assertion; what each try printed is above and in the causes.`,
  );
}

export async function openApp(options: OpenAppOptions = {}): Promise<RunningApp> {
  installBrowserGaps();
  watchAppErrors();
  const closers: Array<() => void | Promise<void>> = [];
  try {
    const warm = Promise.all([
      import('../../../../src/renderer/features'),
      import('../../../../src/renderer/client/composables'),
      import('../../../../src/renderer/client/stores'),
    ]);
    const account = options.kimiAccount === false ? undefined : options.kimiAccount;
    const model = createFakeModel();
    await model.listen();
    closers.unshift(() => model.close());
    const kimi = await startKimiServices(
      account === undefined
        ? {}
        : {
            accessToken: 'app-wiring-access-token',
            model,
            ...(account === true
              ? {}
              : {
                  managedModels: account.models.map((entry) => ({
                    ...entry,
                    limit: { context: 131072 },
                  })),
                }),
          },
    );
    closers.unshift(() => kimi.close());
    const home = await createTestHome('app-wiring');
    closers.unshift(() => home.remove());
    await writeKimiConfig(
      home.dataDir,
      [
        { promptPrediction: { enabled: false }, ...BASE_CONFIG },
        fakeModelConfig(model, kimiModelOptions(APP_MODEL)),
        options.config ?? {},
      ].reduce((merged, next) => mergeKimiConfig(merged, next)),
    );
    const kap = await startServer(home, {
      KIMI_CODE_BASE_URL: kimi.baseUrl,
      ...(options.askForWorkspaceTrust ? { KIMI_CODE_TRUST_WORKSPACE: undefined } : {}),
      ...(account === undefined ? {} : { KIMI_CODE_OAUTH_HOST: kimi.origin }),
    });
    closers.unshift(() => kap.close());
    await options.before?.(kap, model, { home, kimi });
    await warm;
    window.history.replaceState(
      null,
      '',
      `/?kimi_origin=${encodeURIComponent(kap.origin)}#token=${kap.token}`,
    );
    const root: HTMLDivElement & { __vue_app__?: App } = document.createElement('div');
    root.id = 'app';
    document.body.replaceChildren(root);
    const unmount = () => {
      try {
        root.__vue_app__?.unmount();
      } finally {
        root.remove();
      }
    };
    closers.unshift(unmount);
    await import('../../../../src/renderer/main');
    if (!root.__vue_app__) throw new Error('The renderer did not mount a Vue app on #app');
    await eventually(() => {
      getByRole(document.body, 'button', { name: label.newSession });
      if (queryByRole(document.body, 'status', { name: label.connecting }) !== null)
        throw new Error('The app is still connecting to the server');
    }, APP_READY_TIMEOUT);
    await settle();
    return {
      kap,
      model,
      kimi,
      home,
      close: () =>
        closeAll([
          unmount,
          () => kap.close(),
          () => kimi.close(),
          () => model.verify(),
          () => model.close(),
          () => home.remove(),
        ]),
    };
  } catch (error) {
    await closeAll(closers).catch(() => {});
    throw error;
  }
}

export { getByRole, queryByRole, screen, settle, within };

export function messageField(): HTMLElement {
  const [field, ...others] = queryAllByRole(document.body, 'combobox', {
    name: label.messageInput,
  }).filter((entry) => entry.closest('[role="complementary"]') === null);
  if (field === undefined || others.length > 0)
    throw new Error(
      `Expected one message field in the conversation, found ${others.length + (field === undefined ? 0 : 1)}`,
    );
  return field;
}

export async function typeMessage(text: string): Promise<void> {
  const write = (): void => {
    const field = messageField();
    field.focus();
    const line = field.querySelector('p') ?? field;
    line.textContent = `${(line.textContent ?? '').replace(text, '')}${text}`;
  };
  write();
  let written = Date.now();
  await eventually(async () => {
    const field = messageField();
    const send = getByRole(
      closestOrThrow(field, 'section', 'The conversation around the message field'),
      'button',
      { name: label.send },
    );
    if ((field.textContent ?? '').includes(text) && usable(send)) return;
    if (Date.now() - written > 500) {
      const line = field.querySelector('p') ?? field;
      line.textContent = (line.textContent ?? '').replace(text, '');
      await settle();
      process.stderr.write(
        `\nThe message field did not take ${JSON.stringify(text)} within 0.5 s (it shows ${JSON.stringify(field.textContent)}); typing it again\n`,
      );
      write();
      written = Date.now();
    }
    throw new Error(
      `The message field has not taken ${JSON.stringify(text)}: it shows ${JSON.stringify(field.textContent)} and Send cannot be pressed`,
    );
  });
  await settle();
}

export async function click(element: HTMLElement): Promise<void> {
  element.click();
  await settle();
}

function usable(element: HTMLElement): boolean {
  return !(
    (element as HTMLButtonElement).disabled ||
    element.getAttribute('aria-disabled') === 'true' ||
    element.getAttribute('aria-busy') === 'true'
  );
}

export async function press(find: () => HTMLElement | Promise<HTMLElement>): Promise<void> {
  await click(
    await eventually(async () => {
      const element = await find();
      if (!usable(element))
        throw new Error(`${describeElement(element)} is on the screen but cannot be pressed yet`);
      return element;
    }),
  );
}

function describeElement(element: HTMLElement): string {
  return `${roleOf(element) ?? element.tagName.toLowerCase()} ${JSON.stringify(accessibleName(element).slice(0, 120))}`;
}

export function describeScreen(): string {
  const lines: string[] = [];
  for (const element of document.body.querySelectorAll('*')) {
    const role = roleOf(element);
    if (role === null || isHidden(element)) continue;
    const typed =
      role === 'combobox' || role === 'textbox'
        ? ` holding ${JSON.stringify((element.textContent ?? '').slice(0, 120))}`
        : '';
    lines.push(`${role} ${JSON.stringify(accessibleName(element).slice(0, 120))}${typed}`);
  }
  return lines.join('\n');
}

export async function skipWelcome(): Promise<void> {
  await press(() => getByRole(document.body, 'button', { name: label.skip }));
  await eventually(() => {
    if (queryByRole(document.body, 'button', { name: label.skip }) !== null)
      throw new Error('The welcome wizard is still open');
  });
}

export async function sendMessage(text: string): Promise<void> {
  await eventually(() => {
    if (queryByRole(document.body, 'status', { name: label.checkingTrust }) !== null)
      throw new Error('The app is still checking whether the project is trusted');
  });
  await typeMessage(text);
  await press(() =>
    getByRole(
      closestOrThrow(messageField(), 'section', 'The conversation around the message field'),
      'button',
      { name: label.send },
    ),
  );
}

export function pasteFile(file: File, target: HTMLElement = messageField()): void {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  const transfer = {
    items: [{ kind: 'file', type: file.type, getAsFile: () => file, webkitGetAsEntry: () => null }],
    files: [file],
    types: ['Files'],
    getData: () => '',
  };
  Object.defineProperty(event, 'clipboardData', { value: transfer });
  target.dispatchEvent(event);
}

function closestOrThrow(element: Element, selector: string, what: string): HTMLElement {
  const found = element.closest<HTMLElement>(selector);
  if (found === null) throw new Error(`${what} is not on the screen`);
  return found;
}

export function conversation() {
  return within(() =>
    closestOrThrow(messageField(), 'section', 'The conversation around the message field'),
  );
}

export function sidebar() {
  return within(() =>
    closestOrThrow(
      getByRole(document.body, 'button', { name: label.newSession }),
      'aside',
      'The sidebar around the New Session button',
    ),
  );
}

export function useApp(options: OpenAppOptions = {}): () => RunningApp {
  let app: RunningApp | undefined;
  beforeAll(async () => {
    app = await openApp(options);
    await skipWelcome();
    if (options.ready !== undefined) await eventually(options.ready);
    const errors = takeAppErrors();
    if (errors.length > 0)
      throw new Error(
        `The app reported ${errors.length} error(s) of its own while it started:\n${errors.join('\n\n')}`,
      );
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(() => {
    onTestFailed(() => {
      app?.model.script().clear();
      process.stderr.write(`\nThe screen when the test failed:\n${describeScreen()}\n`);
    });
  });
  afterEach(() => {
    const errors = takeAppErrors();
    if (errors.length > 0)
      throw new Error(
        `The app reported ${errors.length} error(s) of its own during this test:\n${errors.join('\n\n')}`,
      );
  });
  return () => {
    if (app === undefined) throw new Error('The app did not open');
    return app;
  };
}

export async function signIn(app: RunningApp): Promise<void> {
  const before = app.kimi.signIns().length;
  await press(() => sidebar().getByRole('button', { name: label.notSignedIn }));
  await press(() => screen.getByRole('menuitem', { name: label.signIn }));
  await finishSignIn(app, before);
}

export async function finishSignIn(app: RunningApp, before: number): Promise<void> {
  const dialog = await eventually(() => screen.getByRole('dialog', { name: label.signInDialog }));
  await press(() => {
    const card = within(dialog).getByRole('button', {
      name: new RegExp(label.signInWithAccount('kimi.com')),
    }) as HTMLButtonElement;
    if (card.disabled) throw new Error('The sign-in choice is still disabled');
    return card;
  });
  const started = await eventually(() => {
    const all = app.kimi.signIns();
    if (all.length !== before + 1) throw new Error('The sign-in has not started yet');
    return all[before]!;
  });
  const approved = await fetch(started.verificationUrl);
  if (!approved.ok) throw new Error(`Approving the sign-in answered ${approved.status}`);
  await eventually(() => {
    if (screen.queryByRole('dialog', { name: label.signInDialog }) !== null)
      throw new Error('The sign-in dialog is still open');
    sidebar().getByRole('button', { name: new RegExp(app.kimi.nickname) });
  });
}

export async function signOut(app: RunningApp): Promise<void> {
  await press(() => sidebar().getByRole('button', { name: label.settings }));
  const settings = await eventually(() => screen.getByRole('dialog', { name: label.settings }));
  await press(() => within(settings).getByRole('tab', { name: label.account }));
  await eventually(() => {
    if (!(settings.textContent ?? '').includes(app.kimi.nickname))
      throw new Error('The account page does not show the account yet');
  });
  await press(() => within(settings).getByRole('button', { name: label.signOut }));
  await press(async () =>
    within(await eventually(() => screen.getByRole('dialog', { name: label.signOut }))).getByRole(
      'button',
      { name: label.confirm },
    ),
  );
  await eventually(() => sidebar().getByRole('button', { name: label.notSignedIn }));
  await press(() => within(settings).getByRole('button', { name: label.closeSettings }));
}
