import type { ModelContextTool } from '../../core/conversation';

export interface PromptSection {
  readonly index: number;
  readonly title?: string;
  readonly text: string;
}

export function splitPromptSections(systemPrompt: string): PromptSection[] {
  const result: PromptSection[] = [];
  let title: string | undefined;
  let lines: string[] = [];
  let fenced = false;
  const push = (): void => {
    const text = lines.join('\n').trim();
    if (title !== undefined || text.length > 0) result.push({ index: result.length, title, text });
  };
  for (const line of systemPrompt.split('\n')) {
    if (line.trimStart().startsWith('```')) fenced = !fenced;
    if (!fenced && line.startsWith('# ')) {
      push();
      title = line.slice(2).trim();
      lines = [];
    } else {
      lines.push(line);
    }
  }
  push();
  return result;
}

export function promptSystemPreview(sections: readonly PromptSection[]): string {
  return sections.flatMap((section) => (section.title === undefined ? [] : [section.title])).slice(0, 5).join(' · ');
}

export function promptToolsPreview(tools: readonly ModelContextTool[]): string {
  const names = tools.slice(0, 6).map((tool) => tool.name);
  return tools.length > 6 ? `${names.join(', ')}, +${tools.length - 6}` : names.join(', ');
}
