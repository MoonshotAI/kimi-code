import { diagramKind, render, type DiagramKind, type MermaidArt, type Role } from 'lovely-mermaid';

import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme, type ColorToken } from '#/tui/theme';

export interface MermaidRoleStyle {
  readonly token: ColorToken;
  readonly bold?: boolean;
}

export const MERMAID_ROLE_STYLES: Readonly<Record<Exclude<Role, 'none'>, MermaidRoleStyle>> = {
  border: { token: 'border' },
  text: { token: 'text' },
  edge: { token: 'accent' },
  edgeLabel: { token: 'textMuted' },
  title: { token: 'accent', bold: true },
};

export type MermaidDrawResult =
  | { status: 'ok'; art: MermaidArt | null }
  | { status: 'error' };

export function drawMermaid(source: string): MermaidDrawResult {
  try {
    return { status: 'ok', art: render(source) };
  } catch {
    return { status: 'error' };
  }
}

export const COULD_NOT_DRAW_MESSAGE: LocalizedText = {
  en: 'could not draw this mermaid diagram',
  zh: '无法绘制这张 Mermaid 图',
};

export function undrawnDiagramReason(source: string): string {
  if (safeDiagramKind(source) !== null) return t(COULD_NOT_DRAW_MESSAGE);
  const identifier = firstDiagramIdentifier(source);
  return identifier === undefined
    ? t(COULD_NOT_DRAW_MESSAGE)
    : t({
        en: `${identifier} diagrams are not drawn in the terminal`,
        zh: `终端不支持绘制 ${identifier} 图`,
      });
}

function safeDiagramKind(source: string): DiagramKind | null {
  try {
    return diagramKind(source);
  } catch {
    return null;
  }
}

const DIAGRAM_IDENTIFIER = /[A-Za-z][A-Za-z0-9_-]*/;

function firstDiagramIdentifier(source: string): string | undefined {
  const lines = source.split('\n');
  let index = 0;
  const skippable = (): boolean => {
    const line = lines[index]?.trim() ?? '';
    return line === '' || line.startsWith('%%');
  };
  while (index < lines.length && skippable()) index++;
  if (lines[index]?.trim() === '---') {
    index++;
    while (index < lines.length && lines[index]?.trim() !== '---') index++;
    index++;
  }
  while (index < lines.length && skippable()) index++;
  return DIAGRAM_IDENTIFIER.exec(lines[index] ?? '')?.[0];
}

export function trimmedMermaidSpans(spans: MermaidArt['styled'][number]): MermaidArt['styled'][number] {
  const end = spans.findLastIndex((span) => span.role !== 'none') + 1;
  return spans.slice(0, end);
}

export function colorMermaidArt(art: MermaidArt): string[] {
  return art.styled.map((spans) =>
    trimmedMermaidSpans(spans)
      .map((span) => colorMermaidSpan(span.text, span.role))
      .join(''),
  );
}

function colorMermaidSpan(text: string, role: Role): string {
  if (role === 'none') return text;
  const style = MERMAID_ROLE_STYLES[role];
  return style.bold === true
    ? currentTheme.boldFg(style.token, text)
    : currentTheme.fg(style.token, text);
}
