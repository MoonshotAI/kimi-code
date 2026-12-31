export interface PluginSelectionActionPayload {
  actionId: string;
  text: string;
  markdown: string;
  surface: 'chat' | 'file' | 'diff' | 'terminal' | (string & {});
  source?: string;
  sessionId?: string;
  workspaceId?: string;
}

const FILE_EXT_LANG: Readonly<Record<string, string>> = { ts: 'ts', tsx: 'tsx', js: 'js', jsx: 'jsx', mjs: 'js', cjs: 'js', py: 'python', rs: 'rust', go: 'go', json: 'json', sh: 'bash', yml: 'yaml', yaml: 'yaml', vue: 'vue', css: 'css', html: 'html', sql: 'sql' };
const SKIP_SELECTOR = 'button,svg,style,script,[aria-hidden="true"],.code-block-header,.md-table-actions';
const RICH_SELECTOR = 'h1,h2,h3,h4,h5,h6,strong,b,em,i,code,pre,a,blockquote,ul,ol,li';

function detectLang(el: Element | null, filePath?: string): string {
  const codeEl = el?.matches('code[class*="language-"]') ? el : el?.querySelector('code[class*="language-"]');
  const cls = codeEl?.getAttribute('class') ?? el?.closest('code[class*="language-"]')?.getAttribute('class') ?? '';
  return /\blanguage-([A-Za-z0-9_+-]+)/.exec(cls)?.[1]?.toLowerCase() ?? FILE_EXT_LANG[filePath?.split('.').pop()?.toLowerCase() ?? ''] ?? '';
}

function wrapFence(code: string, lang: string): string {
  const body = code.replace(/^\n+|\n+$/g, ''), ticks = body.includes('```') ? '````' : '```';
  return `${ticks}${lang}\n${body}\n${ticks}`;
}

const wrapInlineCode = (raw: string): string => {
  const clean = raw.replace(/\r?\n/g, ' ');
  return clean.includes('`') ? `\`\` ${clean} \`\`` : `\`${clean}\``;
};

function wrapDelim(text: string, delim: string): string {
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
  return m?.[2] ? `${m[1]}${delim}${m[2]}${delim}${m[3]}` : text;
}

function serializeNodes(nodes: Iterable<Node>, filePath?: string): string {
  let out = '';
  for (const node of nodes) out += serializeNode(node, filePath);
  return out;
}

function serializeNode(node: Node, filePath?: string): string {
  if (node.nodeType === 3) return node.nodeValue ?? '';
  if (!(typeof Element !== 'undefined' && node instanceof Element) || node.matches(SKIP_SELECTOR)) return '';
  const tag = node.tagName.toLowerCase();
  if (tag === 'br') return '\n';
  if (tag === 'pre') {
    const clone = node.cloneNode(true) as Element;
    clone.querySelectorAll(SKIP_SELECTOR).forEach((el) => el.remove());
    return `\n\n${wrapFence(clone.textContent ?? '', detectLang(node, filePath))}\n\n`;
  }
  if (tag === 'code') return wrapInlineCode(node.textContent ?? '');
  if (tag === 'ul' || tag === 'ol') {
    const items = Array.from(node.children).filter((c) => c.tagName.toLowerCase() === 'li');
    return `\n\n${items.map((li, i) => `${tag === 'ol' ? `${i + 1}.` : '-'} ${serializeNodes(li.childNodes, filePath).trim()}`).join('\n')}\n\n`;
  }
  const inner = serializeNodes(node.childNodes, filePath);
  if (/^h[1-6]$/.test(tag)) return `\n\n${'#'.repeat(Number(tag[1]))} ${inner.trim()}\n\n`;
  if (tag === 'strong' || tag === 'b') return wrapDelim(inner, '**');
  if (tag === 'em' || tag === 'i') return wrapDelim(inner, '*');
  if (tag === 'a') {
    const href = node.getAttribute('href')?.trim() ?? '';
    return href && !/^(?:javascript|vbscript|data):/i.test(href) ? `[${inner.trim() || href}](${href})` : inner;
  }
  if (tag === 'blockquote') return `\n\n${inner.trim().split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n')}\n\n`;
  if (tag === 'li') return `\n- ${inner.trim()}`;
  return tag === 'p' || tag === 'div' ? `\n\n${inner.trim()}\n\n` : inner;
}

function applyAncestorFormatting(raw: string, start: Element | null): string {
  let out = raw;
  for (let cur = start; cur !== null && !cur.matches('body,.msg,.chat-pane,.file-preview'); cur = cur.parentElement) {
    const tag = cur.tagName.toLowerCase();
    if (tag === 'strong' || tag === 'b') out = wrapDelim(out, '**');
    else if (tag === 'em' || tag === 'i') out = wrapDelim(out, '*');
    else if (tag === 'a') {
      const href = cur.getAttribute('href')?.trim() ?? '';
      if (href && !/^(?:javascript|vbscript|data):/i.test(href)) out = `[${out.trim() || href}](${href})`;
    } else if (/^h[1-6]$/.test(tag)) {
      out = `${'#'.repeat(Number(tag[1]))} ${out.trim()}`;
      break;
    } else if (tag === 'blockquote') {
      out = out.trim().split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n');
      break;
    } else if (tag === 'p' || tag === 'li' || tag === 'ul' || tag === 'ol') break;
  }
  return out;
}

export function extractCurrentSelectionMarkdown(fallbackText: string, context?: { selection?: Selection | null; filePath?: string; surface?: string }): string {
  if (!fallbackText.trim() || context?.surface === 'terminal') return fallbackText;
  const sel = context?.selection === undefined ? (typeof window !== 'undefined' ? window.getSelection() : null) : context.selection;
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return fallbackText;
  const range = sel.getRangeAt(0), node = range.commonAncestorContainer;
  const ancestor = typeof Element !== 'undefined' && node instanceof Element ? node : node.parentElement;
  const preEl = ancestor?.closest('pre') ?? null;
  if (preEl !== null || (context?.surface === 'file' && context.filePath && !/\.mdx?$/i.test(context.filePath))) {
    return wrapFence(fallbackText, detectLang(preEl ?? ancestor ?? null, context?.filePath));
  }
  if (ancestor?.closest('code')) return wrapInlineCode(fallbackText);
  const frag = range.cloneContents();
  const base = frag.querySelector(RICH_SELECTOR)
    ? serializeNodes(frag.childNodes, context?.filePath).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim() || fallbackText
    : fallbackText;
  return applyAncestorFormatting(base, ancestor);
}
