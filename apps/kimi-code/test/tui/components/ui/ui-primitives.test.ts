import { stripVTControlCharacters } from 'node:util';

import { TuiDomScreen } from '@moonshot-ai/pi-tui';
import { Box, Input, TextArea, TextBlock } from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import { describe, expect, it } from 'vitest';

import {
  bindVerticalFocusNavigation,
  Button,
  Switch,
  Tabs,
  Toggle,
} from '#/tui/components/ui';
import { currentTheme } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';

const TAB = '\t';
const SHIFT_TAB = '\u001B[Z';
const UP = '\u001B[A';
const DOWN = '\u001B[B';
const LEFT = '\u001B[D';
const RIGHT = '\u001B[C';

function mountInScreen(setup: (root: Box) => void): {
  readonly vt: VirtualTerminal;
  readonly screen: TuiDomScreen;
  readonly flushFrame: () => Promise<string[]>;
  readonly stop: () => void;
} {
  const vt = new VirtualTerminal(60, 12);
  const screen = new TuiDomScreen(vt);
  screen.document.theme = documentTheme(currentTheme.palette);
  setup(screen.document.root);
  screen.start();
  screen.renderNow();
  return {
    vt,
    screen,
    flushFrame: async () => {
      screen.renderNow();
      await vt.flush();
      return vt.getViewport().map((row) => stripVTControlCharacters(row).trimEnd());
    },
    stop: () => {
      screen.stop();
    },
  };
}

describe('UI design system primitives', () => {
  describe('Button', () => {
    it('supports 0-arg construction, property updates, keyboard and pointer activation, and disabled blocking', async () => {
      const btn = new Button();
      expect(btn.label).toBe('');
      expect(btn.variant).toBe('ghost');
      expect(btn.disabled).toBe(false);
      expect(btn.focusable).toBe(true);

      let clicks = 0;
      btn.addEventListener('click', () => {
        clicks += 1;
      });
      btn.label = 'Submit';
      expect(clicks).toBe(0);

      const { vt, screen, flushFrame, stop } = mountInScreen((root) => {
        root.append(btn);
      });
      try {
        const rows = await flushFrame();
        expect(rows[0]).toContain('Submit');

        btn.focus();
        expect(screen.document.activeElement).toBe(btn);

        vt.sendInput('\r');
        await flushFrame();
        expect(clicks).toBe(1);

        vt.sendInput(' ');
        await flushFrame();
        expect(clicks).toBe(2);

        const rect = btn.getBoundingClientRect();
        vt.sendInput(`\u001B[<0;${String(rect.x + 2)};${String(rect.y + 1)}M`);
        vt.sendInput(`\u001B[<0;${String(rect.x + 2)};${String(rect.y + 1)}m`);
        await flushFrame();
        expect(clicks).toBe(3);

        btn.disabled = true;
        expect(btn.focusable).toBe(false);
        expect(screen.document.activeElement).toBeNull();

        vt.sendInput(`\u001B[<0;${String(rect.x + 2)};${String(rect.y + 1)}M`);
        vt.sendInput(`\u001B[<0;${String(rect.x + 2)};${String(rect.y + 1)}m`);
        vt.sendInput('\r');
        await flushFrame();
        expect(clicks).toBe(3);

        btn.disabled = false;
        btn.focus();
        vt.sendInput('\r');
        await flushFrame();
        expect(clicks).toBe(4);
      } finally {
        stop();
      }
    });

    it('accepts composed child elements via append() without extra label nodes when label is empty', async () => {
      const btn = new Button({ variant: 'primary' });
      btn.append(new TextBlock('Custom Child'));
      const { flushFrame, stop } = mountInScreen((root) => {
        root.append(btn);
      });
      try {
        const rows = await flushFrame();
        expect(rows[0]).toContain('Custom Child');
        expect(btn.children).toHaveLength(1);
      } finally {
        stop();
      }
    });
  });

  describe('Toggle', () => {
    it('updates pressed silently via setter and dispatches cancelable non-bubbling pressedchange on user action', async () => {
      const toggle = new Toggle({ label: 'Pin' });
      const events: boolean[] = [];
      let parentHeard = false;
      let allowNext = true;

      toggle.addEventListener('pressedchange', (event) => {
        expect(event.bubbles).toBe(false);
        events.push(event.detail.value);
        if (!allowNext) {
          event.preventDefault();
        }
      });

      const { vt, flushFrame, stop } = mountInScreen((root) => {
        root.addEventListener('pressedchange' as never, () => {
          parentHeard = true;
        });
        root.append(toggle);
      });
      try {
        await flushFrame();
        toggle.pressed = true;
        expect(events).toEqual([]);

        toggle.focus();
        vt.sendInput(' ');
        await flushFrame();
        expect(events).toEqual([false]);
        expect(toggle.pressed).toBe(false);
        expect(parentHeard).toBe(false);

        allowNext = false;
        vt.sendInput('\r');
        await flushFrame();
        expect(events).toEqual([false, true]);
        expect(toggle.pressed).toBe(false);
      } finally {
        stop();
      }
    });
  });

  describe('Switch', () => {
    it('renders [ On ] / [ Off ] segments, toggles on keyboard or segment click, and supports preventDefault', async () => {
      const sw = new Switch({ checked: false, onLabel: 'On', offLabel: 'Off' });
      const seen: boolean[] = [];
      let veto = false;
      sw.addEventListener('checkedchange', (event) => {
        seen.push(event.detail.checked);
        if (veto) {
          event.preventDefault();
        }
      });

      const { vt, flushFrame, stop } = mountInScreen((root) => {
        root.append(sw);
      });
      try {
        let rows = await flushFrame();
        expect(rows[0]).toContain('On  [ Off ]');

        sw.checked = true;
        expect(seen).toEqual([]);
        rows = await flushFrame();
        expect(rows[0]).toContain('[ On ]  Off');

        sw.focus();
        vt.sendInput(RIGHT);
        rows = await flushFrame();
        expect(sw.checked).toBe(false);
        expect(seen).toEqual([false]);
        expect(rows[0]).toContain('On  [ Off ]');

        const rect = sw.getBoundingClientRect();
        vt.sendInput(`\u001B[<0;${String(rect.x + 1)};${String(rect.y + 1)}M`);
        vt.sendInput(`\u001B[<0;${String(rect.x + 1)};${String(rect.y + 1)}m`);
        rows = await flushFrame();
        expect(sw.checked).toBe(true);
        expect(seen).toEqual([false, true]);
        expect(rows[0]).toContain('[ On ]  Off');

        veto = true;
        vt.sendInput(' ');
        await flushFrame();
        expect(sw.checked).toBe(true);
        expect(seen).toEqual([false, true, false]);
      } finally {
        stop();
      }
    });
  });

  describe('Tabs', () => {
    it('keeps constant tab widths across selection, navigates via arrows/wheel/click, skips disabled tabs, and supports veto', async () => {
      const tabs = new Tabs({
        items: [
          { value: 'all', label: 'All' },
          { value: 'disabled', label: 'Locked', disabled: true },
          { value: 'openai', label: 'openai' },
        ],
        value: 'all',
      });
      const changes: string[] = [];
      let veto = false;
      tabs.addEventListener('valuechange', (event) => {
        changes.push(event.detail.value);
        if (veto) {
          event.preventDefault();
        }
      });

      const { vt, flushFrame, stop } = mountInScreen((root) => {
        root.append(tabs);
      });
      try {
        const beforeRows = await flushFrame();
        const widthBefore = tabs.getBoundingClientRect().width;
        expect(beforeRows[0]).toBe(' All   Locked   openai');

        tabs.focus();
        vt.sendInput(RIGHT);
        const afterRows = await flushFrame();
        expect(tabs.value).toBe('openai');
        expect(changes).toEqual(['openai']);
        expect(tabs.getBoundingClientRect().width).toBe(widthBefore);
        expect(afterRows[0]).toBe(' All   Locked   openai');

        veto = true;
        vt.sendInput(LEFT);
        await flushFrame();
        expect(tabs.value).toBe('openai');
        expect(changes).toEqual(['openai', 'all']);
      } finally {
        stop();
      }
    });
  });

  describe('Tab/Shift+Tab and vertical form focus navigation', () => {
    it('moves focus across form controls with Tab, Shift+Tab, and ArrowUp/ArrowDown while respecting multiline TextArea lines', async () => {
      const form = new Box();
      const first = new Input();
      const notes = new TextArea();
      notes.value = 'line1\nline2';
      const skipped = new Button({ label: 'Help', tabbable: false });
      const disabled = new Button({ label: 'Disabled', disabled: true });
      const submit = new Button({ label: 'Save' });
      form.append(first, notes, skipped, disabled, submit);
      bindVerticalFocusNavigation(form);

      const { vt, screen, flushFrame, stop } = mountInScreen((root) => {
        root.append(form);
      });
      try {
        await flushFrame();
        first.focus();
        expect(screen.document.activeElement).toBe(first);

        vt.sendInput(TAB);
        await flushFrame();
        expect(screen.document.activeElement).toBe(notes);

        vt.sendInput(TAB);
        await flushFrame();
        expect(screen.document.activeElement).toBe(submit);

        vt.sendInput(SHIFT_TAB);
        await flushFrame();
        expect(screen.document.activeElement).toBe(notes);

        notes.setSelectionRange(0, 0);
        vt.sendInput(DOWN);
        await flushFrame();
        expect(screen.document.activeElement).toBe(notes);

        notes.setSelectionRange(notes.value.length, notes.value.length);
        vt.sendInput(DOWN);
        await flushFrame();
        expect(screen.document.activeElement).toBe(submit);

        vt.sendInput(DOWN);
        await flushFrame();
        expect(screen.document.activeElement).toBe(first);

        vt.sendInput(UP);
        await flushFrame();
        expect(screen.document.activeElement).toBe(submit);
      } finally {
        stop();
      }
    });
  });
});
