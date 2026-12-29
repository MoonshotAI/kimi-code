import { getMarkdown } from 'markstream-vue';
import { isMarkdownFence } from './codePreview';
import { rewriteImageSources, type ImageSource } from './imageSources';
import { configureMarkdownIt } from './inlineMath';

export type ImagePlacement = 'text' | 'code' | 'preview';

const MARKER_RE = /kimi-image-source-(\d+)-/g;
const MAYBE_CODE_RE = /`|~~~| {4}|\t/;

let parser: ReturnType<typeof getMarkdown> | undefined;

export function imagePlacements(text: string, sources: readonly ImageSource[]): ImagePlacement[] {
  const placements = sources.map((): ImagePlacement => 'text');
  if (sources.length === 0 || !MAYBE_CODE_RE.test(text)) return placements;
  const md = (parser ??= configureMarkdownIt(getMarkdown('markdown-image-placement')));
  const place = (content: string, placement: ImagePlacement): void => {
    for (const match of content.matchAll(MARKER_RE)) {
      const index = Number(match[1]);
      if (index < placements.length) placements[index] = placement;
    }
  };
  const visit = (content: string, nested: boolean): void => {
    for (const token of md.parse(content, {})) {
      if (token.type === 'fence' && !nested && isMarkdownFence(token.info)) {
        place(token.content, 'preview');
        visit(token.content, true);
      } else if (token.type === 'fence' || token.type === 'code_block') {
        place(token.content, 'code');
      }
      for (const child of token.children ?? []) {
        if (child.type === 'code_inline') place(child.content, 'code');
      }
    }
  };
  visit(rewriteImageSources(text, sources, (_, index) => `kimi-image-source-${index}-`), false);
  return placements;
}
