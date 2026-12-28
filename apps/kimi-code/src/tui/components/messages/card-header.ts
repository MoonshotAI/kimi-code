import { Box, Span, TextBlock, type SpanStyle } from '@moonshot-ai/pi-tui/dom';

export interface CardText {
  readonly text: string;
  readonly style?: Pick<SpanStyle, 'bold' | 'color' | 'dim' | 'userSelect' | 'pointerEvents'>;
}

const NO_TEXT: CardText = { text: '' };

export interface CardHeaderParts {
  readonly marker: CardText;
  readonly title: readonly CardText[];
  readonly tail?: CardText;
}

export class CardHeader extends Box {
  private readonly markerBlock = headerBlock(0);
  private readonly titleBlock = headerBlock(1);
  private readonly tailBlock = headerBlock(0);

  constructor() {
    super();
    this.style.flexDirection = 'row';
    this.markerBlock.style.userSelect = 'none';
    this.markerBlock.style.pointerEvents = 'none';
    this.titleBlock.style.textOverflow = 'ellipsis';
    this.append(this.markerBlock, this.titleBlock, this.tailBlock);
  }

  setParts({ marker, title, tail }: CardHeaderParts): void {
    showCardTexts(this.markerBlock, [marker]);
    showCardTexts(this.titleBlock, title);
    showCardTexts(this.tailBlock, [tail ?? NO_TEXT]);
  }
}

export class CardBranchRow extends Box {
  private readonly branchBlock = new TextBlock();
  private readonly contentBlock = new TextBlock();

  constructor(branchWidth: number) {
    super();
    Object.assign(this.style, { paddingLeft: 2, flexDirection: 'row' });
    this.branchBlock.style.width = branchWidth;
    this.branchBlock.style.flexShrink = 0;
    this.branchBlock.style.userSelect = 'none';
    this.branchBlock.style.pointerEvents = 'none';
    Object.assign(this.contentBlock.style, { flexGrow: 1, flexBasis: 0 });
    this.append(this.branchBlock, this.contentBlock);
  }

  setBranch(branch: string): void {
    this.branchBlock.textContent = branch;
  }

  setContent(texts: readonly CardText[]): void {
    showCardTexts(this.contentBlock, texts);
  }
}

function headerBlock(flexShrink: number): TextBlock {
  const block = new TextBlock();
  Object.assign(block.style, { flexShrink, textWrap: 'nowrap' });
  return block;
}

export function showCardTexts(block: TextBlock, texts: readonly CardText[]): void {
  block.hidden = texts.every(({ text }) => text.length === 0);
  const spans = block.children;
  if (spans.length === texts.length) {
    texts.forEach((text, index) => styleSpan(spans[index]!, text));
    return;
  }
  block.replaceChildren(...texts.map((text) => styleSpan(new Span(), text)));
}

function styleSpan(span: Span, { text, style = {} }: CardText): Span {
  span.textContent = text;
  Object.assign(span.style, {
    bold: style.bold,
    color: style.color,
    dim: style.dim,
    userSelect: style.userSelect,
    pointerEvents: style.pointerEvents,
  });
  return span;
}
