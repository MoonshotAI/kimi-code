import { afterEach, describe, expect, it, vi } from 'vitest';

import { WORKING_TIPS } from '#/tui/components/chrome/working-tips';
import { AgentSwarmProgressComponent } from '#/tui/components/messages/agent-swarm-progress';
import type { SessionEventHandler } from '#/tui/controllers/session-event-handler';
import { DEFAULT_LOCALE, setLocale } from '#/tui/i18n';
import { KimiTUI, type KimiTUIStartupInput, type TUIState } from '#/tui/kimi-tui';

interface ActivityDriver {
  state: TUIState;
  sessionEventHandler: SessionEventHandler;
  updateActivityPane(): void;
  applyLanguage: KimiTUI['applyLanguage'];
}

function strip(text: string): string {
  return text.replaceAll(/\u001B\[[0-9;]*m/g, '');
}

function makeStartupInput(): KimiTUIStartupInput {
  return {
    cliOptions: {
      session: undefined,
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
    tuiConfig: {
      theme: 'dark',
      disablePasteBurst: false,
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
      upgrade: { autoInstall: true },
      transcript: { toolCallDensity: 'compact', thinking: 'grouped' },
    },
    version: '0.0.0-test',
    workDir: '/tmp/proj-a',
  };
}

function makeDriverWithTerminalProgress(): {
  driver: ActivityDriver;
  state: TUIState;
  setProgress: ReturnType<typeof vi.fn<(active: boolean) => void>>;
} {
  const setProgress = vi.fn<(active: boolean) => void>();
  const driver = new KimiTUI(
    { onConfigSectionChanged: () => () => {}, onConfigDiagnosticsChanged: () => () => {} } as never,
    makeStartupInput(),
  ) as unknown as ActivityDriver;
  vi.spyOn(driver.state.ui, 'requestRender').mockImplementation(() => {});
  driver.state.terminal = { columns: 80, setProgress } as unknown as TUIState['terminal'];
  driver.state.terminalState.supportsProgress = true;
  return { driver, state: driver.state, setProgress };
}

function startSwarmProgress(driver: ActivityDriver, state: TUIState): AgentSwarmProgressComponent {
  const handler = driver.sessionEventHandler.subAgentEventHandler;
  state.appState = { ...state.appState, swarmMode: true };
  handler.handleAgentSwarmToolCallStarted('call_swarm', {
    description: 'Review changed files',
  });
  handler.handleLifecycleEvent({
    type: 'subagent.spawned',
    subagentId: 'agent-1',
    subagentName: 'coder',
    parentToolCallId: 'call_swarm',
    description: 'Review changed files #1 (coder)',
    swarmIndex: 1,
    runInBackground: false,
  } as Parameters<typeof handler.handleLifecycleEvent>[0]);
  handler.handleLifecycleEvent({
    type: 'subagent.started',
    subagentId: 'agent-1',
  } as Parameters<typeof handler.handleLifecycleEvent>[0]);

  const progress = state.transcriptContainer.children.find(
    (child): child is AgentSwarmProgressComponent => child instanceof AgentSwarmProgressComponent,
  );
  if (progress === undefined) throw new Error('expected AgentSwarm progress');
  return progress;
}

afterEach(() => {
  setLocale(DEFAULT_LOCALE);
});

describe('updateActivityPane terminal progress', () => {
  it('toggles terminal progress when the activity pane enters and leaves work mode', () => {
    vi.useFakeTimers();
    try {
      const { driver, state, setProgress } = makeDriverWithTerminalProgress();

      state.livePane = { ...state.livePane, mode: 'waiting' };
      driver.updateActivityPane();

      expect(setProgress).toHaveBeenCalledTimes(1);
      expect(setProgress).toHaveBeenLastCalledWith(true);
      expect(state.terminalState.progressActive).toBe(true);

      state.livePane = { ...state.livePane, mode: 'idle' };
      driver.updateActivityPane();

      expect(setProgress).toHaveBeenCalledTimes(2);
      expect(setProgress).toHaveBeenLastCalledWith(false);
      expect(state.terminalState.progressActive).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never emits terminal progress when the terminal does not support OSC 9;4', () => {
    vi.useFakeTimers();
    try {
      const { driver, state, setProgress } = makeDriverWithTerminalProgress();
      state.terminalState.supportsProgress = false;

      state.livePane = { ...state.livePane, mode: 'waiting' };
      driver.updateActivityPane();
      state.livePane = { ...state.livePane, mode: 'idle' };
      driver.updateActivityPane();

      expect(setProgress).not.toHaveBeenCalled();
      expect(state.terminalState.progressActive).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows compacting activity and terminal progress until compaction ends', () => {
    vi.useFakeTimers();
    try {
      const { driver, state, setProgress } = makeDriverWithTerminalProgress();
      state.appState.streamingPhase = 'thinking';

      driver.updateActivityPane();

      const workingOutput = state.activityContainer
        .render(200)
        .map((line) => line.trimEnd())
        .join('\n');
      expect(workingOutput).toContain('Working… · Tip: ');

      state.appState.isCompacting = true;
      state.appState.streamingPhase = 'waiting';
      driver.updateActivityPane();

      const output = state.activityContainer
        .render(200)
        .map((line) => line.trimEnd())
        .join('\n');
      expect(output).toBe(workingOutput.replace('Working…', 'Compacting…'));

      driver.updateActivityPane();

      const refreshedOutput = state.activityContainer
        .render(200)
        .map((line) => line.trimEnd())
        .join('\n');
      expect(refreshedOutput).toBe(output);
      expect(setProgress).toHaveBeenCalledTimes(1);
      expect(setProgress).toHaveBeenLastCalledWith(true);

      state.appState.isCompacting = false;
      state.appState.streamingPhase = 'idle';
      driver.updateActivityPane();

      const idleOutput = strip(state.activityContainer.render(80).join('\n'));
      expect(idleOutput).not.toContain('Compacting…');
      expect(setProgress).toHaveBeenCalledTimes(2);
      expect(setProgress).toHaveBeenLastCalledWith(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps question dialogs ahead of compacting activity', () => {
    vi.useFakeTimers();
    try {
      const { driver, state, setProgress } = makeDriverWithTerminalProgress();
      state.appState.isCompacting = true;
      state.appState.streamingPhase = 'waiting';
      state.livePane = {
        ...state.livePane,
        pendingQuestion: {
          data: { id: 'question-1', tool_call_id: 'call-1', questions: [] },
        },
      };

      driver.updateActivityPane();

      expect(state.activityContainer.render(80)).toEqual([]);
      expect(setProgress).toHaveBeenCalledTimes(1);
      expect(setProgress).toHaveBeenLastCalledWith(true);

      state.livePane = { ...state.livePane, pendingQuestion: null };
      driver.updateActivityPane();

      const output = strip(state.activityContainer.render(80).join('\n'));
      expect(output).toContain('⠋ Compacting…');

      state.appState.isCompacting = false;
      state.appState.streamingPhase = 'idle';
      driver.updateActivityPane();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps terminal progress active while showing the thinking spinner', () => {
    vi.useFakeTimers();
    try {
      const { driver, state, setProgress } = makeDriverWithTerminalProgress();
      state.livePane = { ...state.livePane, mode: 'idle' };
      state.appState.streamingPhase = 'thinking';

      driver.updateActivityPane();

      expect(setProgress).toHaveBeenCalledTimes(1);
      expect(setProgress).toHaveBeenLastCalledWith(true);
      expect(state.activitySpinner).not.toBeNull();
      expect(state.activityContainer.children).toHaveLength(1);

      state.appState.streamingPhase = 'idle';
      driver.updateActivityPane();

      expect(setProgress).toHaveBeenCalledTimes(2);
      expect(setProgress).toHaveBeenLastCalledWith(false);
      expect(state.activitySpinner).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('moves the moon spinner into the AgentSwarm progress row while active', () => {
    vi.useFakeTimers();
    try {
      const { driver, state, setProgress } = makeDriverWithTerminalProgress();
      const progress = startSwarmProgress(driver, state);
      state.livePane = { ...state.livePane, mode: 'tool' };

      driver.updateActivityPane();

      expect(setProgress).toHaveBeenCalledTimes(1);
      expect(setProgress).toHaveBeenLastCalledWith(true);
      expect(state.activitySpinner).not.toBeNull();
      expect(state.activityContainer.render(80)).toEqual([]);
      expect(strip(progress.render(80).join('\n'))).toContain('🌑 Working…');

      state.activitySpinner?.instance.stop();
      driver.sessionEventHandler.clearAgentSwarmProgress();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps ended AgentSwarm progress on a placeholder instead of the moon spinner', () => {
    vi.useFakeTimers();
    try {
      const { driver, state } = makeDriverWithTerminalProgress();
      const progress = startSwarmProgress(driver, state);
      driver.sessionEventHandler.subAgentEventHandler.handleAgentSwarmToolResult(
        'call_swarm',
        {
          tool_call_id: 'call_swarm',
          output: 'Done',
          is_error: false,
        },
        false,
      );
      state.livePane = { ...state.livePane, mode: 'tool' };

      driver.updateActivityPane();

      expect(state.activitySpinner).not.toBeNull();
      expect(state.activityContainer.children).toHaveLength(1);
      const output = strip(progress.render(80).join('\n'));
      expect(output).toContain('  Working…');
      expect(output).not.toContain('🌑 Working…');

      state.activitySpinner?.instance.stop();
      driver.sessionEventHandler.clearAgentSwarmProgress();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('applyLanguage', () => {
  it('shows the tip of a running turn in the new language', () => {
    vi.useFakeTimers();
    try {
      const { driver, state } = makeDriverWithTerminalProgress();
      const activity = (): string => strip(state.activityContainer.render(200).join('\n'));
      state.livePane = { ...state.livePane, mode: 'waiting' };
      driver.updateActivityPane();
      const tip = WORKING_TIPS.find(({ text }) => activity().includes(text.en));

      driver.applyLanguage('zh');

      expect(tip).toBeDefined();
      expect(activity()).toContain(tip!.text.zh);
      state.activitySpinner?.instance.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
