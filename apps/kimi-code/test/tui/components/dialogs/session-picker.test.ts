import { afterEach, describe, expect, it, mock } from 'bun:test';

import { visibleWidth } from '@moonshot-ai/pi-tui';

import { SessionPickerComponent } from '#/tui/components/dialogs/session-picker';
import { mouse, pastSettlingWindow } from '#test/helpers/mouse';

function stripAnsi(text: string): string {
  return text.replaceAll(/\[[0-?]*[ -/]*[@-~]/g, '');
}

function renderPlain(component: SessionPickerComponent, width = 120): string {
  return stripAnsi(component.render(width).join('\n'));
}

function lineAt(lines: readonly string[], index: number): string {
  return lines[index] ?? '';
}

const BACKSPACE = String.fromCodePoint(127);
const ESC = String.fromCodePoint(27);

describe('SessionPickerComponent', () => {
  afterEach(() => {
    mock.restore();
  });

  it('forwards Ctrl-C and Ctrl-D to optional host shortcuts', () => {
    const onCtrlC = mock();
    const onCtrlD = mock();
    const component = new SessionPickerComponent({
      sessions: [],
      loading: false,
      currentSessionId: '',
      onSelect: mock(),
      onCancel: mock(),
      onCtrlC,
      onCtrlD,
    });

    component.handleInput('\u0003');
    component.handleInput('\u0004');

    expect(onCtrlC).toHaveBeenCalledTimes(1);
    expect(onCtrlD).toHaveBeenCalledTimes(1);
  });

  it('renders millisecond updated_at timestamps as relative times', () => {
    const now = new Date('2026-05-11T12:00:00.000Z').getTime();

    const component = new SessionPickerComponent({
      now: () => now,
      sessions: [
        {
          id: 'ses_minutes',
          title: 'minutes old',
          work_dir: '/tmp/project',
          updated_at: now - 2 * 60 * 1000,
        },
        {
          id: 'ses_hours',
          title: 'hours old',
          work_dir: '/tmp/project',
          updated_at: now - 3 * 60 * 60 * 1000,
        },
      ],
      loading: false,
      currentSessionId: 'ses_other',
      onSelect: mock(),
      onCancel: mock(),
    });

    const output = renderPlain(component);

    expect(output).toContain('2m ago');
    expect(output).toContain('3h ago');
    expect(output).not.toContain('just now');
  });

  it('renders title, full session id, work_dir, and last_prompt for each session', () => {
    const now = new Date('2026-05-11T12:00:00.000Z').getTime();

    const component = new SessionPickerComponent({
      now: () => now,
      sessions: [
        {
          id: 'ses_01HXYABCDEFGHIJK',
          title: 'Refactor sessions list',
          last_prompt: 'please redesign the picker UI',
          work_dir: '/tmp/project',
          updated_at: now - 60 * 1000,
        },
      ],
      loading: false,
      currentSessionId: 'ses_other',
      onSelect: mock(),
      onCancel: mock(),
    });

    const output = renderPlain(component);

    expect(output).toContain('Refactor sessions list');
    // Session id is rendered in full, never abbreviated with an ellipsis.
    expect(output).toContain('ses_01HXYABCDEFGHIJK');
    expect(output).not.toMatch(/ses_01\S*…/);
    expect(output).toContain('/tmp/project');
    expect(output).toContain('please redesign the picker UI');
  });

  it('omits the last-prompt row when last_prompt is missing', () => {
    const now = new Date('2026-05-11T12:00:00.000Z').getTime();

    const component = new SessionPickerComponent({
      now: () => now,
      sessions: [
        {
          id: 'ses_no_prompt',
          title: 'no prompt yet',
          work_dir: '/tmp/project',
          updated_at: now - 60 * 1000,
        },
      ],
      loading: false,
      currentSessionId: 'ses_other',
      onSelect: mock(),
      onCancel: mock(),
    });

    const output = renderPlain(component);

    expect(output).not.toMatch(/^\s*›/m);
  });

  it('truncates overly long last_prompt content', () => {
    const now = new Date('2026-05-11T12:00:00.000Z').getTime();

    const longPrompt = 'a'.repeat(500);
    const component = new SessionPickerComponent({
      now: () => now,
      sessions: [
        {
          id: 'ses_long',
          title: 'long prompt',
          last_prompt: longPrompt,
          work_dir: '/tmp/project',
          updated_at: now - 60 * 1000,
        },
      ],
      loading: false,
      currentSessionId: 'ses_other',
      onSelect: mock(),
      onCancel: mock(),
    });

    const lines = component.render(60).map((line) => stripAnsi(line));
    const promptLine = lines.find((line) => line.trimStart().startsWith('›'));
    expect(promptLine).toBeDefined();
    expect(promptLine!.length).toBeLessThanOrEqual(60);
    expect(promptLine!.endsWith('…')).toBe(true);
    expect(promptLine).not.toContain(longPrompt);
  });

  it('marks the current session with a "← current" badge', () => {
    const now = new Date('2026-05-11T12:00:00.000Z').getTime();

    const component = new SessionPickerComponent({
      now: () => now,
      sessions: [
        {
          id: 'ses_current',
          title: 'this is current',
          work_dir: '/tmp/project',
          updated_at: now,
        },
        {
          id: 'ses_other',
          title: 'not current',
          work_dir: '/tmp/project',
          updated_at: now - 60 * 1000,
        },
      ],
      loading: false,
      currentSessionId: 'ses_current',
      onSelect: mock(),
      onCancel: mock(),
    });

    const lines = component.render(120).map((line) => stripAnsi(line));
    const currentLine = lines.find((line) => line.includes('this is current'));
    const otherLine = lines.find((line) => line.includes('not current'));
    expect(currentLine).toContain('← current');
    expect(otherLine).not.toContain('← current');
  });

  it('places the relative time on the same line as the title, not right-aligned', () => {
    const now = new Date('2026-05-11T12:00:00.000Z').getTime();

    const component = new SessionPickerComponent({
      now: () => now,
      sessions: [
        {
          id: 'ses_inline_time',
          title: 'Short title',
          work_dir: '/tmp/project',
          updated_at: now - 5 * 60 * 1000,
        },
      ],
      loading: false,
      currentSessionId: 'ses_other',
      onSelect: mock(),
      onCancel: mock(),
    });

    const lines = component.render(120).map((line) => stripAnsi(line));
    const headerLine = lines.find((line) => line.includes('Short title'));
    expect(headerLine).toBeDefined();
    // Title and time sit side-by-side with only the small inline separator.
    expect(headerLine).toMatch(/Short title\s{1,4}5m ago/);
    // No long run of trailing spaces, i.e. not right-aligned.
    expect(headerLine).not.toMatch(/Short title\s{8,}/);
  });

  it('prepends [imported] badge before the title for sessions migrated from kimi-cli', () => {
    const now = new Date('2026-05-11T12:00:00.000Z').getTime();

    const component = new SessionPickerComponent({
      now: () => now,
      sessions: [
        {
          id: 'ses_imported',
          title: 'Migrated session',
          work_dir: '/tmp/project',
          updated_at: now - 60 * 1000,
          metadata: { imported_from_kimi_cli: true },
        },
        {
          id: 'ses_native',
          title: 'Fresh session',
          work_dir: '/tmp/project',
          updated_at: now - 60 * 1000,
        },
      ],
      loading: false,
      currentSessionId: 'ses_other',
      onSelect: mock(),
      onCancel: mock(),
    });

    const lines = component.render(120).map((line) => stripAnsi(line));
    const importedLine = lines.find((line) => line.includes('Migrated session'));
    const nativeLine = lines.find((line) => line.includes('Fresh session'));
    expect(importedLine).toContain('[imported] Migrated session');
    expect(nativeLine).not.toContain('[imported]');
  });

  it('keeps every rendered line within the terminal width even for CJK content', () => {
    const now = new Date('2026-05-11T12:00:00.000Z').getTime();

    const component = new SessionPickerComponent({
      now: () => now,
      sessions: [
        {
          id: 'ses_cjk_long_session_id_value',
          title: '现在要重构一下 TUI 的 sessions 列表，要渲染几个字段，让 UI 更好看',
          last_prompt:
            '我们要渲染几个：sessionid title lastPrompt。工作目录，修改时间。需要重新设计下 UI。',
          work_dir: '/Users/someone/Desktop/中文目录/very-long-project-folder-name',
          updated_at: now - 5 * 60 * 1000,
        },
      ],
      loading: false,
      currentSessionId: 'ses_cjk_long_session_id_value',
      onSelect: mock(),
      onCancel: mock(),
    });

    for (const width of [40, 80, 120, 238]) {
      const lines = component.render(width);
      for (const line of lines) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });

  // Regression for #240: a long session id, the inline time + "(current)"
  // badge, and a long prompt all used to be appended past the terminal edge,
  // which crashed the renderer with "Rendered line exceeds terminal width" on
  // very narrow terminals.
  it('never renders a line wider than the terminal, even on tiny widths (#240)', () => {
    const now = new Date('2026-05-11T12:00:00.000Z').getTime();

    const id = 'ses_fbe574f3-572d-487f-9fa0-d09694f599d4';
    const component = new SessionPickerComponent({
      now: () => now,
      sessions: [
        {
          id,
          title: 'refactor the sessions list so the UI looks much nicer than before',
          last_prompt: 'please redesign the picker UI to be much nicer than before',
          work_dir: '/Users/getlong/Development/cesiumdb',
          updated_at: now - 5 * 60 * 1000,
          metadata: { imported_from_kimi_cli: true },
        },
      ],
      loading: false,
      currentSessionId: id,
      onSelect: mock(),
      onCancel: mock(),
    });

    for (let width = 10; width <= 60; width++) {
      const lines = component.render(width);
      for (const [idx, line] of lines.entries()) {
        expect(
          visibleWidth(line),
          `width=${String(width)} line#${String(idx)}`,
        ).toBeLessThanOrEqual(width);
      }
    }
  });

  it('calls onToggleScope with the selected session id when Ctrl+A is pressed', () => {
    const onToggleScope = mock();
    const component = new SessionPickerComponent({
      sessions: [
        {
          id: 'ses_a',
          title: 'Session A',
          work_dir: '/tmp/project-a',
          updated_at: 1,
        },
        {
          id: 'ses_b',
          title: 'Session B',
          work_dir: '/tmp/project-b',
          updated_at: 2,
        },
      ],
      loading: false,
      currentSessionId: '',
      scope: 'cwd',
      onSelect: mock(),
      onCancel: mock(),
      onToggleScope,
    });

    component.handleInput('\u001B[B');
    component.handleInput('\u0001');

    expect(onToggleScope).toHaveBeenCalledTimes(1);
    expect(onToggleScope).toHaveBeenCalledWith('ses_b');
  });

  it('calls onToggleScope with the current session id when Ctrl+A is pressed with no sessions', () => {
    const onToggleScope = mock();
    const component = new SessionPickerComponent({
      sessions: [],
      loading: false,
      currentSessionId: 'ses_current',
      scope: 'cwd',
      onSelect: mock(),
      onCancel: mock(),
      onToggleScope,
    });

    component.handleInput('\u0001');

    expect(onToggleScope).toHaveBeenCalledTimes(1);
    expect(onToggleScope).toHaveBeenCalledWith('ses_current');
  });

  it('renders the Ctrl+A all-sessions hint when the current cwd has no sessions', () => {
    const component = new SessionPickerComponent({
      sessions: [],
      loading: false,
      currentSessionId: 'ses_current',
      scope: 'cwd',
      onSelect: mock(),
      onCancel: mock(),
      onToggleScope: mock(),
    });

    const output = renderPlain(component);

    expect(output).toContain('No sessions found.');
    expect(output).toContain('Ctrl+A all');
  });

  it('renders all-sessions scope header and Ctrl+A current-cwd hint', () => {
    const component = new SessionPickerComponent({
      sessions: [
        {
          id: 'ses_all',
          title: 'All scope session',
          work_dir: '/tmp/project',
          updated_at: 1,
        },
      ],
      loading: false,
      currentSessionId: '',
      scope: 'all',
      onSelect: mock(),
      onCancel: mock(),
      onToggleScope: mock(),
    });

    const output = renderPlain(component);

    expect(output).toContain('All sessions');
    expect(output).toContain('↑↓ navigate · Ctrl+A current cwd · Enter select · Esc cancel');
  });

  it('selects the full session row on Enter', () => {
    const onSelect = mock();
    const session = {
      id: 'ses_row',
      title: 'Row session',
      work_dir: '/tmp/project-row',
      updated_at: 1,
    };
    const component = new SessionPickerComponent({
      sessions: [session],
      loading: false,
      currentSessionId: '',
      scope: 'cwd',
      onSelect,
      onCancel: mock(),
    });

    component.handleInput('\r');

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(session);
  });

  it('loads the next 50 sessions after moving past the loaded page', () => {
    const now = new Date('2026-05-11T12:00:00.000Z').getTime();
    const component = new SessionPickerComponent({
      now: () => now,
      sessions: Array.from({ length: 120 }, (_, index) => ({
        id: `ses_${String(index).padStart(4, '0')}`,
        title: `Session ${String(index).padStart(4, '0')}`,
        work_dir: '/tmp/project',
        updated_at: now - index * 1000,
      })),
      loading: false,
      currentSessionId: '',
      scope: 'all',
      pageSize: 50,
      maxVisibleSessions: 4,
      onSelect: mock(),
      onCancel: mock(),
    });

    for (let i = 0; i < 50; i++) {
      component.handleInput('\u001B[B');
    }

    const output = renderPlain(component);

    expect(output).toContain('Session 0050');
    expect(output).toContain('Showing 49-52 of 100 loaded / 120 sessions');
  });

  it('keeps initial selected session id and loads enough pages for it', () => {
    const component = new SessionPickerComponent({
      sessions: Array.from({ length: 80 }, (_, index) => ({
        id: `ses_${String(index).padStart(4, '0')}`,
        title: `Session ${String(index).padStart(4, '0')}`,
        work_dir: '/tmp/project',
        updated_at: index,
      })),
      loading: false,
      currentSessionId: '',
      scope: 'all',
      initialSelectedSessionId: 'ses_0070',
      pageSize: 50,
      maxVisibleSessions: 4,
      onSelect: mock(),
      onCancel: mock(),
    });

    const output = renderPlain(component);

    expect(output).toContain('Session 0070');
    expect(output).toContain('Showing 69-72 of 80 sessions');
  });

  it('shows type-to-search copy only when the query is empty', () => {
    const component = new SessionPickerComponent({
      sessions: [
        {
          id: 'ses_search_copy',
          title: 'Search copy session',
          work_dir: '/tmp/project',
          updated_at: 1,
        },
      ],
      loading: false,
      currentSessionId: '',
      onSelect: mock(),
      onCancel: mock(),
    });

    const output = renderPlain(component);

    expect(output).toContain('Sessions  (type to search)');
    expect(output).not.toContain('Search:');

    component.handleInput('x');
    const searchOutput = renderPlain(component);

    expect(searchOutput).toContain('Search: x');
    expect(searchOutput).not.toContain('Sessions  (type to search)');
  });

  it('fuzzy-filters by session name only when typing', () => {
    const component = new SessionPickerComponent({
      sessions: [
        {
          id: 'ses_alpha',
          title: 'Alpha session',
          last_prompt: 'needleprompt do not match',
          work_dir: '/tmp/needleprompt',
          updated_at: 1,
        },
        {
          id: 'ses_beta',
          title: 'Beta session',
          last_prompt: 'other prompt',
          work_dir: '/tmp/other',
          updated_at: 2,
        },
        {
          id: 'ses_fuzzy',
          title: 'N1e2e3d4l5e session',
          last_prompt: 'prompt only',
          work_dir: '/tmp/project',
          updated_at: 3,
        },
      ],
      loading: false,
      currentSessionId: '',
      onSelect: mock(),
      onCancel: mock(),
    });

    component.handleInput('n');
    component.handleInput('e');
    component.handleInput('e');
    component.handleInput('d');
    component.handleInput('l');
    component.handleInput('e');

    const output = renderPlain(component);

    expect(output).toContain('Search: needle');
    expect(output).toContain('N1e2e3d4l5e session');
    expect(output).not.toContain('Alpha session');
    expect(output).not.toContain('Beta session');
  });

  it('clears the query on Backspace and cancels on Esc only after the query is empty', () => {
    const onCancel = mock();
    const component = new SessionPickerComponent({
      sessions: [
        {
          id: 'ses_alpha',
          title: 'Alpha session',
          work_dir: '/tmp/project',
          updated_at: 1,
        },
        {
          id: 'ses_beta',
          title: 'Beta session',
          work_dir: '/tmp/project',
          updated_at: 2,
        },
      ],
      loading: false,
      currentSessionId: '',
      onSelect: mock(),
      onCancel,
    });

    component.handleInput('z');
    expect(renderPlain(component)).toContain('Search: z');

    component.handleInput(BACKSPACE);
    expect(renderPlain(component)).not.toContain('Search:');
    expect(onCancel).not.toHaveBeenCalled();

    component.handleInput('z');
    expect(renderPlain(component)).toContain('Search: z');

    component.handleInput(ESC);
    expect(renderPlain(component)).not.toContain('Search:');
    expect(onCancel).not.toHaveBeenCalled();

    component.handleInput(ESC);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('selects the filtered session row on Enter', () => {
    const onSelect = mock();
    const target = {
      id: 'ses_gamma',
      title: 'Gamma session',
      work_dir: '/tmp/project-gamma',
      updated_at: 3,
    };
    const component = new SessionPickerComponent({
      sessions: [
        {
          id: 'ses_alpha',
          title: 'Alpha session',
          work_dir: '/tmp/project-alpha',
          updated_at: 1,
        },
        {
          id: 'ses_beta',
          title: 'Beta session',
          work_dir: '/tmp/project-beta',
          updated_at: 2,
        },
        target,
      ],
      loading: false,
      currentSessionId: '',
      onSelect,
      onCancel: mock(),
    });

    component.handleInput('g');
    component.handleInput('a');
    component.handleInput('m');
    component.handleInput('\r');

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(target);
  });

  it('loads the next 50 matching sessions after moving past the filtered page', () => {
    const now = new Date('2026-05-11T12:00:00.000Z').getTime();
    const component = new SessionPickerComponent({
      now: () => now,
      sessions: [
        ...Array.from({ length: 80 }, (_, index) => ({
          id: `ses_needle_${String(index).padStart(4, '0')}`,
          title: `Needle ${String(index).padStart(4, '0')}`,
          work_dir: '/tmp/project',
          updated_at: now - index * 1000,
        })),
        ...Array.from({ length: 40 }, (_, index) => ({
          id: `ses_other_${String(index).padStart(4, '0')}`,
          title: `Other ${String(index).padStart(4, '0')}`,
          work_dir: '/tmp/project',
          updated_at: now - (80 + index) * 1000,
        })),
      ],
      loading: false,
      currentSessionId: '',
      pageSize: 50,
      maxVisibleSessions: 4,
      onSelect: mock(),
      onCancel: mock(),
    });

    component.handleInput('n');
    component.handleInput('e');
    component.handleInput('e');
    component.handleInput('d');
    component.handleInput('l');
    component.handleInput('e');
    for (let i = 0; i < 50; i++) {
      component.handleInput('\u001B[B');
    }

    const output = renderPlain(component);

    expect(output).toContain('Needle 0050');
    expect(output).toContain('Showing 49-52 of 80 loaded / 80 matches');
  });

  it('calls onToggleScope with the selected filtered session id when Ctrl+A is pressed', () => {
    const onToggleScope = mock();
    const component = new SessionPickerComponent({
      sessions: [
        {
          id: 'ses_alpha',
          title: 'Alpha session',
          work_dir: '/tmp/project-a',
          updated_at: 1,
        },
        {
          id: 'ses_beta',
          title: 'Beta session',
          work_dir: '/tmp/project-b',
          updated_at: 2,
        },
      ],
      loading: false,
      currentSessionId: '',
      scope: 'cwd',
      onSelect: mock(),
      onCancel: mock(),
      onToggleScope,
    });

    component.handleInput('b');
    component.handleInput('e');
    component.handleInput('t');
    component.handleInput('a');
    component.handleInput('\u0001');

    expect(onToggleScope).toHaveBeenCalledTimes(1);
    expect(onToggleScope).toHaveBeenCalledWith('ses_beta');
  });

  it('fires onLoadMore when the cursor reaches the last fetched row', () => {
    const onLoadMore = mock();
    const component = new SessionPickerComponent({
      sessions: [
        { id: 'ses_a', title: 'Alpha', work_dir: '/tmp/project', updated_at: 1 },
        { id: 'ses_b', title: 'Beta', work_dir: '/tmp/project', updated_at: 2 },
      ],
      loading: false,
      currentSessionId: '',
      hasMore: true,
      onSelect: mock(),
      onCancel: mock(),
      onLoadMore,
    });

    component.handleInput('\u001B[B');

    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it('does not fire onLoadMore while a page fetch is in flight', () => {
    const onLoadMore = mock();
    const component = new SessionPickerComponent({
      sessions: [
        { id: 'ses_a', title: 'Alpha', work_dir: '/tmp/project', updated_at: 1 },
        { id: 'ses_b', title: 'Beta', work_dir: '/tmp/project', updated_at: 2 },
      ],
      loading: false,
      currentSessionId: '',
      hasMore: true,
      loadingMore: true,
      onSelect: mock(),
      onCancel: mock(),
      onLoadMore,
    });

    component.handleInput('\u001B[B');

    expect(onLoadMore).not.toHaveBeenCalled();
  });

  it('appendSessions extends the list and keeps the active query', () => {
    const component = new SessionPickerComponent({
      sessions: [{ id: 'ses_alpha', title: 'Alpha session', work_dir: '/tmp/p', updated_at: 1 }],
      loading: false,
      currentSessionId: '',
      onSelect: mock(),
      onCancel: mock(),
    });

    component.handleInput('g');
    expect(renderPlain(component)).toContain('No matches');

    component.appendSessions([
      { id: 'ses_gamma', title: 'Gamma session', work_dir: '/tmp/p', updated_at: 2 },
    ]);

    const output = renderPlain(component);
    expect(output).toContain('Search: g');
    expect(output).toContain('Gamma session');
    expect(output).not.toContain('Alpha session');
  });

  it('appendSessions keeps the selected row', () => {
    const onSelect = mock();
    const beta = { id: 'ses_beta', title: 'Beta session', work_dir: '/tmp/p', updated_at: 2 };
    const component = new SessionPickerComponent({
      sessions: [
        { id: 'ses_alpha', title: 'Alpha session', work_dir: '/tmp/p', updated_at: 1 },
        beta,
      ],
      loading: false,
      currentSessionId: '',
      onSelect,
      onCancel: mock(),
    });

    component.handleInput('\u001B[B');
    component.appendSessions([
      { id: 'ses_gamma', title: 'Gamma session', work_dir: '/tmp/p', updated_at: 3 },
    ]);
    component.handleInput('\r');

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(beta);
  });

  it('fires onSearchDrain only when the query becomes active with unfetched pages', () => {
    const onSearchDrain = mock();
    const component = new SessionPickerComponent({
      sessions: [{ id: 'ses_alpha', title: 'Alpha session', work_dir: '/tmp/p', updated_at: 1 }],
      loading: false,
      currentSessionId: '',
      hasMore: true,
      onSelect: mock(),
      onCancel: mock(),
      onSearchDrain,
    });

    component.handleInput('a');
    component.handleInput('l');

    expect(onSearchDrain).toHaveBeenCalledTimes(1);
  });

  it('does not fire onSearchDrain when every page is already fetched', () => {
    const onSearchDrain = mock();
    const component = new SessionPickerComponent({
      sessions: [{ id: 'ses_alpha', title: 'Alpha session', work_dir: '/tmp/p', updated_at: 1 }],
      loading: false,
      currentSessionId: '',
      onSelect: mock(),
      onCancel: mock(),
      onSearchDrain,
    });

    component.handleInput('a');

    expect(onSearchDrain).not.toHaveBeenCalled();
  });

  it('announces unfetched pages and in-flight fetches in the footer', () => {
    const component = new SessionPickerComponent({
      sessions: [
        { id: 'ses_a', title: 'Alpha', work_dir: '/tmp/project', updated_at: 1 },
        { id: 'ses_b', title: 'Beta', work_dir: '/tmp/project', updated_at: 2 },
      ],
      loading: false,
      currentSessionId: '',
      hasMore: true,
      onSelect: mock(),
      onCancel: mock(),
    });

    expect(renderPlain(component)).toContain('· scroll for more');

    component.setPaging(true, true);
    expect(renderPlain(component)).toContain('· loading more…');

    component.setPaging(false, false);
    const settled = renderPlain(component);
    expect(settled).not.toContain('· scroll for more');
    expect(settled).not.toContain('· loading more…');
  });

  it('notes the background drain in the footer while searching with unfetched pages', () => {
    const component = new SessionPickerComponent({
      sessions: [{ id: 'ses_alpha', title: 'Alpha session', work_dir: '/tmp/p', updated_at: 1 }],
      loading: false,
      currentSessionId: '',
      hasMore: true,
      onSelect: mock(),
      onCancel: mock(),
    });

    component.handleInput('a');

    expect(renderPlain(component)).toContain('· searching all…');
  });

  describe('session deletion', () => {
    const CTRL_X = '\u0018';

    function deferred(): {
      promise: Promise<void>;
      resolve: () => void;
      reject: (error: unknown) => void;
    } {
      let resolve!: () => void;
      let reject!: (error: unknown) => void;
      const promise = new Promise<void>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    }

    async function flushMicrotasks(): Promise<void> {
      await new Promise<void>((r) => {
        setTimeout(r, 0);
      });
    }

    const alpha = { id: 'ses_alpha', title: 'Alpha session', work_dir: '/tmp/p', updated_at: 2 };
    const beta = { id: 'ses_beta', title: 'Beta session', work_dir: '/tmp/p', updated_at: 1 };

    it('arms an inline delete confirmation on Ctrl+X for the selected row', () => {
      const onDeleteRequest = mock(async () => {});
      const component = new SessionPickerComponent({
        sessions: [alpha, beta],
        loading: false,
        currentSessionId: '',
        onSelect: mock(),
        onCancel: mock(),
        onDeleteRequest,
      });

      component.handleInput(CTRL_X);

      expect(renderPlain(component)).toContain('Delete session "Alpha session"? [y/N]');
      expect(onDeleteRequest).not.toHaveBeenCalled();
    });

    it('does nothing on Ctrl+X without a delete handler or a selected row', () => {
      const noHandler = new SessionPickerComponent({
        sessions: [alpha],
        loading: false,
        currentSessionId: '',
        onSelect: mock(),
        onCancel: mock(),
      });
      noHandler.handleInput(CTRL_X);
      expect(renderPlain(noHandler)).not.toContain('Delete session');

      const noRows = new SessionPickerComponent({
        sessions: [],
        loading: false,
        currentSessionId: '',
        onSelect: mock(),
        onCancel: mock(),
        onDeleteRequest: mock(async () => {}),
      });
      noRows.handleInput(CTRL_X);
      expect(renderPlain(noRows)).not.toContain('Delete session');
    });

    it('confirms on y, shows a deleting state, and clears it after success', async () => {
      const { promise, resolve } = deferred();
      const onDeleteRequest = mock(() => promise);
      const component = new SessionPickerComponent({
        sessions: [alpha, beta],
        loading: false,
        currentSessionId: '',
        onSelect: mock(),
        onCancel: mock(),
        onDeleteRequest,
      });

      component.handleInput(CTRL_X);
      component.handleInput('y');

      expect(onDeleteRequest).toHaveBeenCalledTimes(1);
      expect(onDeleteRequest).toHaveBeenCalledWith(alpha);
      expect(renderPlain(component)).toContain('Deleting session "Alpha session"…');

      resolve();
      await flushMicrotasks();

      const output = renderPlain(component);
      expect(output).not.toContain('Deleting session');
      expect(output).not.toContain('Delete session');
    });

    it('cancels on n and on Esc without calling onDeleteRequest or onCancel', () => {
      const onDeleteRequest = mock(async () => {});
      const onCancel = mock();
      const component = new SessionPickerComponent({
        sessions: [alpha, beta],
        loading: false,
        currentSessionId: '',
        onSelect: mock(),
        onCancel,
        onDeleteRequest,
      });

      component.handleInput(CTRL_X);
      component.handleInput('n');
      expect(renderPlain(component)).not.toContain('Delete session');

      component.handleInput(CTRL_X);
      component.handleInput(ESC);
      expect(renderPlain(component)).not.toContain('Delete session');

      expect(onDeleteRequest).not.toHaveBeenCalled();
      expect(onCancel).not.toHaveBeenCalled();
    });

    it('ignores all other keys while the confirmation is armed', () => {
      const onDeleteRequest = mock(async () => {});
      const onSelect = mock();
      const component = new SessionPickerComponent({
        sessions: [alpha, beta],
        loading: false,
        currentSessionId: '',
        onSelect,
        onCancel: mock(),
        onDeleteRequest,
      });

      component.handleInput(CTRL_X);
      component.handleInput('\r');
      component.handleInput('\u001B[B');
      component.handleInput('x');
      component.handleInput(CTRL_X);

      expect(renderPlain(component)).toContain('Delete session "Alpha session"? [y/N]');
      expect(onDeleteRequest).not.toHaveBeenCalled();
      expect(onSelect).not.toHaveBeenCalled();
    });

    it('ignores keys while a delete is in flight', async () => {
      const { promise, resolve } = deferred();
      const onDeleteRequest = mock(() => promise);
      const component = new SessionPickerComponent({
        sessions: [alpha, beta],
        loading: false,
        currentSessionId: '',
        onSelect: mock(),
        onCancel: mock(),
        onDeleteRequest,
      });

      component.handleInput(CTRL_X);
      component.handleInput('y');
      component.handleInput('y');
      component.handleInput(CTRL_X);
      component.handleInput('\r');
      component.handleInput(ESC);

      expect(onDeleteRequest).toHaveBeenCalledTimes(1);

      resolve();
      await flushMicrotasks();
    });

    it('returns to the list when the delete fails', async () => {
      const { promise, reject } = deferred();
      const onDeleteRequest = mock(() => promise);
      const component = new SessionPickerComponent({
        sessions: [alpha, beta],
        loading: false,
        currentSessionId: '',
        onSelect: mock(),
        onCancel: mock(),
        onDeleteRequest,
      });

      component.handleInput(CTRL_X);
      component.handleInput('y');
      reject(new Error('boom'));
      await flushMicrotasks();

      const output = renderPlain(component);
      expect(output).not.toContain('Deleting session');
      expect(output).not.toContain('Delete session');
      expect(onDeleteRequest).toHaveBeenCalledTimes(1);
    });

    it('adds Ctrl+X delete to the hint when deletion is available', () => {
      const component = new SessionPickerComponent({
        sessions: [alpha],
        loading: false,
        currentSessionId: '',
        onSelect: mock(),
        onCancel: mock(),
        onDeleteRequest: mock(async () => {}),
      });

      expect(renderPlain(component)).toContain('Ctrl+X delete');
    });

    it('ignores input while a selection is in flight', async () => {
      const { promise, resolve } = deferred();
      const onSelect = mock(() => promise);
      const onDeleteRequest = mock(async () => {});
      const component = new SessionPickerComponent({
        sessions: [alpha, beta],
        loading: false,
        currentSessionId: '',
        onSelect,
        onCancel: mock(),
        onDeleteRequest,
      });

      component.handleInput('\r');
      expect(onSelect).toHaveBeenCalledTimes(1);

      component.handleInput(CTRL_X);
      expect(renderPlain(component)).not.toContain('Delete session');
      component.handleInput('y');
      component.handleInput('\r');
      expect(onSelect).toHaveBeenCalledTimes(1);
      expect(onDeleteRequest).not.toHaveBeenCalled();

      resolve();
      await flushMicrotasks();

      component.handleInput(CTRL_X);
      expect(renderPlain(component)).toContain('Delete session "Alpha session"? [y/N]');
    });

    it('unlocks input when the selection fails', async () => {
      const { promise, reject } = deferred();
      const onSelect = mock(() => promise);
      const component = new SessionPickerComponent({
        sessions: [alpha, beta],
        loading: false,
        currentSessionId: '',
        onSelect,
        onCancel: mock(),
        onDeleteRequest: mock(async () => {}),
      });

      component.handleInput('\r');
      expect(onSelect).toHaveBeenCalledTimes(1);

      reject(new Error('boom'));
      await flushMicrotasks();

      component.handleInput(CTRL_X);
      expect(renderPlain(component)).toContain('Delete session "Alpha session"? [y/N]');
    });

    it('keeps every line within the terminal width with a delete confirmation armed', () => {
      const component = new SessionPickerComponent({
        sessions: [alpha, beta],
        loading: false,
        currentSessionId: '',
        onSelect: mock(),
        onCancel: mock(),
        onDeleteRequest: mock(async () => {}),
      });
      component.handleInput(CTRL_X);

      for (const width of [10, 20, 24, 40]) {
        for (const line of component.render(width)) {
          expect(visibleWidth(line)).toBeLessThanOrEqual(width);
        }
      }
    });

    it('keeps the [y/N] confirmation keys visible when the title is truncated', () => {
      const longTitled = {
        id: 'ses_long',
        title: 'A very long session title that cannot fit a narrow terminal',
        work_dir: '/tmp/p',
        updated_at: 2,
      };
      const component = new SessionPickerComponent({
        sessions: [longTitled],
        loading: false,
        currentSessionId: '',
        onSelect: mock(),
        onCancel: mock(),
        onDeleteRequest: mock(async () => {}),
      });

      component.handleInput(CTRL_X);

      for (const width of [40, 24, 20, 12, 8]) {
        expect(renderPlain(component, width)).toContain('? [y/N]');
      }
    });
  });
});

describe('SessionPickerComponent — mouse', () => {
  it('picks the session whose card the pointer is over', () => {
    const onSelect = mock();
    const component = new SessionPickerComponent({
      sessions: [
        {
          id: 'ses_first',
          title: 'first session',
          work_dir: '/tmp/project',
          updated_at: Date.now(),
        },
        {
          id: 'ses_second',
          title: 'second session',
          work_dir: '/tmp/project',
          updated_at: Date.now(),
        },
      ],
      loading: false,
      currentSessionId: 'ses_first',
      onSelect,
      onCancel: mock(),
    });
    pastSettlingWindow();
    component.focused = true;
    const rows = component.render(120).map(stripAnsi);
    const row = rows.findIndex((line) => line.includes('second session'));
    expect(row).toBeGreaterThan(0);

    for (const type of ['press', 'release', 'click'] as const) {
      component.handleMouse(mouse(type, row));
    }
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'ses_second' }));
  });
});

describe('SessionPickerComponent — tabs', () => {
  const sessions = [
    {
      id: 'ses_a',
      title: 'Session A',
      work_dir: '/tmp/project-a',
      project_work_dir: '/repo',
      worktree: 'fix-login',
      missing: false,
      updated_at: 1,
    },
    {
      id: 'ses_b',
      title: 'Session B',
      work_dir: '/tmp/gone',
      project_work_dir: '/repo',
      missing: true,
      updated_at: 2,
    },
  ];

  it('renders the Cwd / Project / All strip and cycles it with Tab', () => {
    const onSelectScope = mock();
    const component = new SessionPickerComponent({
      sessions,
      loading: false,
      currentSessionId: '',
      scope: 'cwd',
      showTabs: true,
      onSelect: mock(),
      onCancel: mock(),
      onSelectScope,
    });

    const output = renderPlain(component);
    expect(output).toContain('Cwd');
    expect(output).toContain('Project');
    expect(output).toContain('All');

    component.handleInput('\t');
    expect(onSelectScope).toHaveBeenLastCalledWith('project', 'ses_a');
  });

  it('cycles back to Cwd with Shift+Tab from the last tab', () => {
    const onSelectScope = mock();
    const component = new SessionPickerComponent({
      sessions,
      loading: false,
      currentSessionId: '',
      scope: 'all',
      showTabs: true,
      onSelect: mock(),
      onCancel: mock(),
      onSelectScope,
    });

    component.handleInput('\u001B[Z');
    expect(onSelectScope).toHaveBeenLastCalledWith('project', 'ses_a');
  });

  it('renders the project scope title', () => {
    const component = new SessionPickerComponent({
      sessions,
      loading: false,
      currentSessionId: '',
      scope: 'project',
      showTabs: true,
      onSelect: mock(),
      onCancel: mock(),
      onSelectScope: mock(),
    });

    expect(renderPlain(component)).toContain('Project sessions');
  });

  it('tags sessions that live in a worktree or whose directory is missing', () => {
    const output = renderPlain(
      new SessionPickerComponent({
        sessions,
        loading: false,
        currentSessionId: '',
        onSelect: mock(),
        onCancel: mock(),
      }),
    );

    expect(output).toContain('worktree fix-login');
    expect(output).toContain('missing');
  });

  it('renders the Archived tab and cycles into it from the last scope', () => {
    const onSelectScope = mock();
    const component = new SessionPickerComponent({
      sessions,
      loading: false,
      currentSessionId: '',
      scope: 'all',
      showTabs: true,
      onSelect: mock(),
      onCancel: mock(),
      onSelectScope,
    });

    expect(renderPlain(component)).toContain('Archived');
    component.handleInput('\t');
    expect(onSelectScope).toHaveBeenLastCalledWith('archived', 'ses_a');
  });

  it('keeps the tab strip visible for archived sessions without git tabs', () => {
    const onSelectScope = mock();
    const component = new SessionPickerComponent({
      sessions,
      loading: false,
      currentSessionId: '',
      scope: 'cwd',
      showTabs: false,
      archivedEnabled: true,
      onSelect: mock(),
      onCancel: mock(),
      onSelectScope,
    });

    const output = renderPlain(component);
    expect(output).toContain('Cwd');
    expect(output).toContain('Archived');
    component.handleInput('\t');
    expect(onSelectScope).toHaveBeenLastCalledWith('project', 'ses_a');
  });

  it('switches to the archived scope when the Archived tab is clicked', () => {
    const onSelectScope = mock();
    const component = new SessionPickerComponent({
      sessions,
      loading: false,
      currentSessionId: '',
      scope: 'cwd',
      showTabs: true,
      onSelect: mock(),
      onCancel: mock(),
      onSelectScope,
    });
    pastSettlingWindow();
    component.focused = true;
    const lines = component.render(120).map(stripAnsi);
    const stripRow = lines.findIndex((line) => line.includes('Archived'));
    expect(stripRow).toBeGreaterThan(-1);
    const stripLine = lineAt(lines, stripRow);
    const x = visibleWidth(stripLine.slice(0, stripLine.indexOf('Archived'))) + 1;

    component.handleMouse(mouse('click', stripRow, undefined, x));

    expect(onSelectScope).toHaveBeenCalledWith('archived', 'ses_a');
  });

  it('tags archived rows in the list', () => {
    const component = new SessionPickerComponent({
      sessions: [{ ...sessions[0]!, archived: true }],
      loading: false,
      currentSessionId: '',
      scope: 'archived',
      onSelect: mock(),
      onCancel: mock(),
    });

    expect(renderPlain(component)).toContain('archived');
  });

  it('archives on Ctrl+E outside the archived scope and restores inside it', () => {
    const onArchiveRequest = mock(async () => {});
    const active = new SessionPickerComponent({
      sessions,
      loading: false,
      currentSessionId: '',
      scope: 'cwd',
      onSelect: mock(),
      onCancel: mock(),
      onArchiveRequest,
    });
    active.handleInput('\u0005');
    expect(onArchiveRequest).toHaveBeenCalledWith(sessions[0], true);

    const archived = new SessionPickerComponent({
      sessions,
      loading: false,
      currentSessionId: '',
      scope: 'archived',
      onSelect: mock(),
      onCancel: mock(),
      onArchiveRequest,
    });
    archived.handleInput('\u0005');
    expect(onArchiveRequest).toHaveBeenLastCalledWith(sessions[0], false);
  });

  it('leaves the a key as search input instead of archiving', () => {
    const onArchiveRequest = mock(async () => {});
    const component = new SessionPickerComponent({
      sessions,
      loading: false,
      currentSessionId: '',
      scope: 'cwd',
      onSelect: mock(),
      onCancel: mock(),
      onArchiveRequest,
    });

    component.handleInput('a');

    expect(renderPlain(component)).toContain('Search: a');
    expect(onArchiveRequest).not.toHaveBeenCalled();
  });

  it('switches scope when the Project tab is clicked', () => {
    const onSelectScope = mock();
    const component = new SessionPickerComponent({
      sessions,
      loading: false,
      currentSessionId: '',
      scope: 'cwd',
      showTabs: true,
      onSelect: mock(),
      onCancel: mock(),
      onSelectScope,
    });
    pastSettlingWindow();
    component.focused = true;
    const lines = component.render(120).map(stripAnsi);
    const stripRow = lines.findIndex((line) => line.includes('Project'));
    expect(stripRow).toBeGreaterThan(-1);

    component.handleMouse(mouse('click', stripRow, undefined, 8));

    expect(onSelectScope).toHaveBeenCalledWith('project', 'ses_a');
  });
});
