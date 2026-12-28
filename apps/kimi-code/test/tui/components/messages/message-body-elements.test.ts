import { TuiDomScreen, VStack, type Component } from '@moonshot-ai/pi-tui';
import {
  AnsiComponentElement,
  Box,
  DOM_ELEMENT,
  ScrollView,
  themeColor,
  type DomComponent,
  type Element,
} from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { afterEach, describe, expect, it } from 'vitest';

import { Markdown } from '#/tui/components/markdown/markdown';
import { AssistantMessageComponent } from '#/tui/components/messages/assistant-message';
import { UserMessageComponent } from '#/tui/components/messages/user-message';
import { currentTheme, darkColors, lightColors } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';
import { createMarkdownTheme } from '#/tui/theme/pi-tui-theme';
import { setMarkdownAltScreenActive } from '#/tui/utils/markdown-options';

const defaultChalkLevel = chalk.level;
const WIDE_FLOWCHART =
  'flowchart LR\n  AlphaNode[Alpha Start]-->BetaNode[Beta Middle]-->GammaNode[Gamma Stage]-->DeltaNode[Delta Next]-->EpsilonNode[Epsilon End]\n';
const ABUTTING = 'Before text\n```mermaid\nflowchart LR\n  A-->B\n```\nAfter text';
const UNDRAWN = '```mermaid\ngantt\n  title Plan\n  Task :2026-01-01, 3d\n```';

type Shown = Component & DomComponent;

function strip(text: string): string {
  return text.replaceAll(/\u001B\[[0-9;?]*[a-zA-Z]|\u001B\][^\u0007]*\u0007/g, '');
}

function descendants(element: Element): Element[] {
  return [element, ...element.children.flatMap(descendants)];
}

async function mount(shown: Shown, columns: number, rows = 30) {
  const copied: string[] = [];
  const terminal = new VirtualTerminal(columns, rows);
  const screen = new TuiDomScreen(terminal, {
    colorMode: 'truecolor',
    copySelection: async (text) => {
      copied.push(text);
      return true;
    },
  });
  screen.document.theme = documentTheme(currentTheme.palette);
  screen.setLayoutRoot(new VStack([{ component: shown, basis: 'auto' }]));
  screen.start();
  const paint = async (): Promise<string[]> => {
    screen.renderNow();
    await terminal.flush();
    const lines = terminal.getViewport().map((row) => strip(row).trimEnd());
    let end = lines.length;
    while (end > 0 && lines[end - 1] === '') end--;
    return lines.slice(0, end);
  };
  await paint();
  const drag = async (from: readonly [number, number], to: readonly [number, number]): Promise<string | undefined> => {
    terminal.sendInput(`\u001B[<0;${String(from[0] + 1)};${String(from[1] + 1)}M`);
    terminal.sendInput(`\u001B[<32;${String(to[0] + 1)};${String(to[1] + 1)}M`);
    terminal.sendInput(`\u001B[<0;${String(to[0] + 1)};${String(to[1] + 1)}m`);
    await terminal.waitForRender();
    return copied.at(-1);
  };
  return { terminal, screen, paint, drag };
}

function linesOf(component: Component, width: number): string[] {
  const lines = component.render(width).map((line) => strip(line).trimEnd());
  let end = lines.length;
  while (end > 0 && lines[end - 1] === '') end--;
  return lines.slice(0, end);
}

function assistantWith(text: string): AssistantMessageComponent {
  const assistant = new AssistantMessageComponent();
  assistant.updateContent(text);
  return assistant;
}

function scrollViewOf(element: Element): ScrollView {
  const views = descendants(element).filter((child): child is ScrollView => child instanceof ScrollView);
  expect(views).toHaveLength(1);
  return views[0]!;
}

function cellColors(terminal: VirtualTerminal, rows: number): string[] {
  return Array.from({ length: rows }, (_, y) =>
    Array.from({ length: terminal.columns }, (_, x) => {
      const cell = terminal.getCell(x, y);
      return `${String(cell.fgMode)}:${String(cell.fg)}/${String(cell.bgMode)}:${String(cell.bg)}/${cell.bold ? 'b' : ''}${cell.dim ? 'd' : ''}`;
    }).join(' '),
  );
}

afterEach(() => {
  chalk.level = defaultChalkLevel;
  currentTheme.setPalette(darkColors);
  setMarkdownAltScreenActive(false);
});

describe('message bodies on TuiDomScreen', () => {
  it('build user messages, replies, Markdown and Mermaid from elements, with no lines of components inside', async () => {
    const shown: Shown[] = [
      new UserMessageComponent('please /skill:review this', undefined, undefined, ['review'], true),
      assistantWith(`Intro.\n\n\`\`\`mermaid\n${WIDE_FLOWCHART}\`\`\`\n\nOutro.`),
      assistantWith(ABUTTING),
      assistantWith(UNDRAWN),
      new Markdown(ABUTTING, 0, 0, createMarkdownTheme(), undefined, { copySource: true }),
    ];
    for (const component of shown) {
      const { screen } = await mount(component, 80);
      try {
        expect(component[DOM_ELEMENT]().isConnected).toBe(true);
        expect(descendants(component[DOM_ELEMENT]()).filter((element) => element instanceof AnsiComponentElement)).toEqual(
          [],
        );
      } finally {
        screen.stop();
      }
    }
  });

  it('keep the blank row between prose and a diagram that abuts it, and draw the rows the line renderer draws when the diagram fits', async () => {
    const markdown = new Markdown(ABUTTING, 0, 0, createMarkdownTheme(), undefined, {});
    const expected = linesOf(new Markdown(ABUTTING, 0, 0, createMarkdownTheme(), undefined, {}), 60);
    const { screen, paint, drag } = await mount(markdown, 60);
    try {
      const rows = await paint();
      expect(rows).toEqual(expected);
      expect(rows[1]).toBe('');
      expect(rows.at(-2)).toBe('');
      expect(markdown.children[1]).toBeInstanceOf(Box);
      expect(markdown.children[1]!.getBoundingClientRect().height).toBe(1);
      expect(await drag([0, 0], [9, rows.length - 1])).toBe(expected.join('\n'));
    } finally {
      screen.stop();
    }
  });

  it('scroll a diagram that does not fit sideways, and show it whole once the window is wide enough', async () => {
    const assistant = assistantWith(`\`\`\`mermaid\n${WIDE_FLOWCHART}\`\`\``);
    const { terminal, screen, paint } = await mount(assistant, 60);
    try {
      const narrow = (await paint()).join('\n');
      const view = scrollViewOf(assistant[DOM_ELEMENT]());
      expect(view.scrollWidth).toBeGreaterThan(view.clientWidth);
      expect(narrow).toContain('Alpha Start');
      expect(narrow).not.toContain('Epsilon End');
      expect(narrow).not.toContain('too wide');

      terminal.resize(120, 30);
      const wide = (await paint()).join('\n');
      expect(scrollViewOf(assistant[DOM_ELEMENT]())).toBe(view);
      expect(view.scrollWidth).toBeLessThanOrEqual(view.clientWidth);
      expect(wide).toContain('Epsilon End');
      setMarkdownAltScreenActive(true);
      expect(await paint()).toEqual(linesOf(assistantWith(`\`\`\`mermaid\n${WIDE_FLOWCHART}\`\`\``), 120));
    } finally {
      screen.stop();
    }
  });

  it('paint what a new reply paints once the theme changes', async () => {
    chalk.level = 3;
    const reply = `Intro paragraph with \`code\`.\n\n\`\`\`mermaid\n${WIDE_FLOWCHART}\`\`\`\n\nOutro.`;
    const assistant = assistantWith(reply);
    const { terminal, screen, paint } = await mount(assistant, 70);
    try {
      currentTheme.setPalette(lightColors);
      screen.document.theme = documentTheme(lightColors);
      assistant.invalidate();
      const rows = await paint();
      const fresh = await mount(assistantWith(reply), 70);
      try {
        expect(rows).toEqual(await fresh.paint());
        expect(cellColors(terminal, rows.length)).toEqual(cellColors(fresh.terminal, rows.length));
      } finally {
        fresh.screen.stop();
      }
    } finally {
      screen.stop();
    }
  });

  it('streams a reply into the elements it shows, keeping a selection in what is already there', async () => {
    const assistant = new AssistantMessageComponent();
    assistant.updateContent('First paragraph of the reply.', { transient: true });
    const { screen, paint, drag } = await mount(assistant, 60);
    try {
      expect(await paint()).toEqual(['', '● First paragraph of the reply.']);
      expect(await drag([2, 1], [6, 1])).toBe('First');

      assistant.updateContent('First paragraph of the reply.\n\nSecond paragraph.', { transient: true });
      expect((await paint()).slice(1)).toEqual(['● First paragraph of the reply.', '', '  Second paragraph.']);
      assistant.updateContent('First paragraph of the reply.\n\nSecond paragraph.');
      expect((await paint()).slice(1)).toEqual(['● First paragraph of the reply.', '', '  Second paragraph.']);
      expect(screen.hasActiveSelection()).toBe(true);
    } finally {
      screen.stop();
    }
  });

  it('dims a message waiting to steer and restores it in place, keeping a selection', async () => {
    chalk.level = 3;
    const user = new UserMessageComponent('steer the reply toward tests', undefined, undefined, undefined, true);
    const { terminal, screen, paint, drag } = await mount(user, 60);
    try {
      expect(await paint()).toEqual(['', '❯ steer the reply toward tests']);
      expect(terminal.getCell(2, 1).dim).toBe(true);
      expect(await drag([2, 1], [6, 1])).toBe('steer');

      user.setSteerPending(false);
      await paint();
      expect(terminal.getCell(0, 1).dim).toBe(false);
      expect(terminal.getCell(2, 1).dim).toBe(false);
      expect(terminal.getCell(2, 1).bold).toBe(true);
      expect(screen.hasActiveSelection()).toBe(true);
    } finally {
      screen.stop();
    }
  });

  it('show a message in the color its caller names, held as a theme color that a theme switch repaints', async () => {
    chalk.level = 3;
    const echo = (): UserMessageComponent =>
      new UserMessageComponent(currentTheme.fg('shellMode', '$ ls -la'), undefined, '', undefined, false, 'shellMode');
    const drawnAsLines = async (): Promise<string[]> => {
      const expected = new VirtualTerminal(40, 2);
      expected.write(
        echo()
          .render(40)
          .map((line, y) => `\u001B[${String(y + 1)};1H${line}`)
          .join(''),
      );
      await expected.flush();
      return cellColors(expected, 2);
    };
    const user = echo();
    const { terminal, screen, paint } = await mount(user, 40);
    try {
      expect(await paint()).toEqual(['', '$ ls -la']);
      expect(cellColors(terminal, 2)).toEqual(await drawnAsLines());
      const colors = descendants(user[DOM_ELEMENT]()).flatMap(({ style }) => [style.color, style.backgroundColor]);
      expect(colors).toContainEqual(themeColor('shellMode'));
      expect(colors.filter((color) => color !== undefined && color.kind !== 'theme')).toEqual([]);

      currentTheme.setPalette(lightColors);
      screen.document.theme = documentTheme(lightColors);
      user.invalidate();
      await paint();
      expect(cellColors(terminal, 2)).toEqual(await drawnAsLines());
    } finally {
      screen.stop();
    }
  });

  it('show a reply on a line host once it leaves the document, and in the document again when it returns', async () => {
    const reply = `Intro.\n\n\`\`\`mermaid\n${WIDE_FLOWCHART}\`\`\`\n\nOutro.`;
    const expected = linesOf(assistantWith(reply), 60);
    const assistant = assistantWith(reply);
    const { screen, paint } = await mount(assistant, 60);
    try {
      const shown = await paint();
      const parent = assistant.parentElement as Box;
      assistant.remove();
      expect(linesOf(assistant, 60)).toEqual(expected);
      parent.append(assistant);
      expect(await paint()).toEqual(shown);
    } finally {
      screen.stop();
    }
  });

  it('hide a reply with no text and show it once text arrives', async () => {
    const assistant = new AssistantMessageComponent();
    const { screen, paint } = await mount(assistant, 40);
    try {
      expect(assistant[DOM_ELEMENT]().hidden).toBe(true);
      expect(await paint()).toEqual([]);
      assistant.updateContent('hello');
      expect(await paint()).toEqual(['', '● hello']);
      assistant.setShowBullet(false);
      expect(await paint()).toEqual(['', '  hello']);
      assistant.updateContent('   ');
      expect(await paint()).toEqual([]);
    } finally {
      screen.stop();
    }
  });
});
