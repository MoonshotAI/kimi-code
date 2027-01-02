import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import { createKimiHarness, type KimiHarness, type Session } from '@moonshot-ai/kimi-code-sdk';
import type { Component } from '@moonshot-ai/pi-tui';
import { createTestHome, writeKimiConfig, type KimiConfig, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { fakeModelConfig, startFakeModel, type FakeModel, type Step } from '@moonshot-ai/testkit/model';
import { parse } from 'smol-toml';
import { assert, expect, onTestFinished, vi } from 'vitest';

import type { SlashCommandHost } from '#/tui/commands/dispatch';
import { readTuiConfigFile } from '#/tui/config';
import { KimiTUI, type KimiTUIStartupInput, type TUIState } from '#/tui/kimi-tui';
import { editorSlotComponent } from '#/tui/tui-state';
import { getTranscriptComponentEntry } from '#/tui/utils/transcript-component-metadata';

vi.setConfig({ testTimeout: 15_000 });

export const KEY = { enter: '\r', escape: '\u001B', up: '\u001B[A', down: '\u001B[B', ctrlC: '\u0003', ctrlS: '\u0013' } as const;

export function eventually<T>(check: () => T | Promise<T>): Promise<T> {
  return vi.waitFor(check, { interval: 5, timeout: 10_000 });
}

interface TuiInternals {
  readonly state: TUIState;
  session: Session | undefined;
  init(): Promise<boolean>;
  readonly sessionReplay: { hydrateFromReplay(session: Session): Promise<boolean> };
  readonly sessionEventHandler: { startSubscription(): void };
  handleUserInput(text: string): void;
  persistInputHistory(text: string): Promise<void>;
  refreshSkillCommands(session?: Session): Promise<void>;
  refreshPluginCommands(session?: Session): Promise<void>;
  waitForSessionAssembly(): Promise<void>;
  closeSession(reason: string): Promise<void>;
}

export interface CommandTerminal {
  readonly home: TestHome;
  readonly harness: KimiHarness;
  readonly host: SlashCommandHost;
  readonly state: TUIState;
  readonly session: Session | undefined;
  enter(text: string): void;
  press(key: string): void;
  answer(question: string, ...keys: string[]): Promise<void>;
  opens(question: string): Promise<void>;
  dialog(): string;
  screen(): string;
  shows(...texts: string[]): Promise<void>;
  ask(prompt: string, reply: string): Promise<void>;
  savedConfig(): Promise<Record<string, unknown>>;
  reopen(): Promise<CommandTerminal>;
}

async function startup(home: TestHome, session?: string): Promise<KimiTUIStartupInput> {
  return {
    cliOptions: {
      session,
      continue: false,
      yolo: false,
      auto: false,
      plan: false,
      model: undefined,
      outputFormat: undefined,
      prompt: undefined,
      skillsDirs: [],
      agent: undefined,
      agentFiles: [],
      environment: undefined,
    },
    tuiConfig: (await readTuiConfigFile(join(home.dataDir, 'tui.toml'))) ?? {
      theme: 'dark',
      disablePasteBurst: false,
      editorCommand: null,
      notifications: { enabled: false, condition: 'unfocused' },
      upgrade: { autoInstall: true },
      transcript: { toolCallDensity: 'ungrouped', thinking: 'ungrouped' },
      statusLine: { items: null, command: null },
    },
    version: '0.0.0-test',
    workDir: home.workspace,
  };
}

function plain(component: Component): string {
  return component
    .render(160)
    .map((line) => stripVTControlCharacters(line).trimEnd())
    .filter((line) => line !== '')
    .join('\n');
}

export async function writeFiles(root: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    const target = join(root, ...path.split('/'));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, text, 'utf8');
  }
}

export async function openConversation(
  steps: readonly Step[],
  files: Readonly<Record<string, string>> = {},
): Promise<{ terminal: CommandTerminal; model: FakeModel }> {
  const model = await startFakeModel({ checkPromptCache: false });
  onTestFinished(() => model.close());
  model.script(...steps);
  return { terminal: await openCommandTerminal(fakeModelConfig(model), files), model };
}

export async function openCommandTerminal(
  config: KimiConfig = {},
  files: Readonly<Record<string, string>> = {},
): Promise<CommandTerminal> {
  const home = await createTestHome('commands');
  await writeKimiConfig(home.dataDir, { promptPrediction: { enabled: false }, ...config });
  await writeFiles(home.dataDir, files);
  vi.stubEnv('KIMI_CODE_HOME', home.dataDir);
  onTestFinished(() => home.remove());
  return openTerminal(home);
}

async function openTerminal(home: TestHome, session?: string): Promise<CommandTerminal> {
  const harness = createKimiHarness({
    homeDir: home.dataDir,
    identity: { productName: 'kimi-code-cli', version: '0.0.0-test', platform: 'kimi_code_cli' },
  });
  const tui = new KimiTUI(harness, await startup(home, session)) as unknown as TuiInternals;
  const { state } = tui;
  vi.spyOn(state.ui, 'requestRender').mockImplementation(() => {});
  vi.spyOn(state.terminal, 'write').mockImplementation(() => {});
  tui.persistInputHistory = async () => {};
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await tui.waitForSessionAssembly();
    await tui.closeSession('test finished');
    await harness.close();
  };
  onTestFinished(close);
  if (await tui.init()) {
    await tui.sessionReplay.hydrateFromReplay(tui.session!);
    tui.sessionEventHandler.startSubscription();
  }
  await tui.refreshSkillCommands(tui.session);
  await tui.refreshPluginCommands(tui.session);

  const mounted = () => (state.editorReplacementMounted ? editorSlotComponent(state) : undefined);
  const dialog = () => {
    const panel = mounted();
    return panel === undefined ? '' : plain(panel);
  };
  let answered: ReturnType<typeof mounted>;
  const screen = () => plain(state.transcriptContainer);
  const shows = (...texts: string[]) =>
    eventually(() => {
      for (const text of texts) expect(screen()).toContain(text);
    });
  return {
    home,
    harness,
    host: tui as unknown as SlashCommandHost,
    state,
    get session() {
      return tui.session;
    },
    enter: (text) => {
      tui.handleUserInput(text);
    },
    press: (key) => {
      state.editor.handleInput?.(key);
    },
    answer: async (question, ...keys) => {
      await eventually(() => { expect(dialog()).toContain(question); });
      answered = mounted();
      for (const key of keys) mounted()?.handleInput?.(key);
    },
    opens: async (question) => {
      await eventually(() => {
        expect(mounted()).not.toBe(answered);
        expect(dialog()).toContain(question);
      });
    },
    dialog,
    screen,
    shows,
    ask: async (prompt, reply) => {
      const previous = new Set(state.transcriptEntries.map(entry => entry.id));
      tui.handleUserInput(prompt);
      const answer = await eventually(() => {
        expect(state.appState.streamingPhase).toBe('idle');
        const message = state.transcriptContainer.children.findLast(child => {
          const entry = getTranscriptComponentEntry(child);
          return entry?.kind === 'assistant' && entry.modelText && !previous.has(entry.id);
        });
        assert(message, 'waiting for a new assistant message');
        return plain(message);
      });
      expect(answer).toContain(reply);
      expect(screen()).toContain(reply);
    },
    savedConfig: async () => {
      const { prompt_prediction: _fixtureDefault, ...rest } = parse(await readFile(join(home.dataDir, 'config.toml'), 'utf8'));
      void _fixtureDefault;
      return rest;
    },
    reopen: async () => {
      const id = tui.session?.id;
      await close();
      return openTerminal(home, id);
    },
  };
}
