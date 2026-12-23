import type { Locator } from '@playwright/test';

interface Box {
  readonly width: number;
  readonly height: number;
}

interface PageNode {
  readonly nodeType: number;
  readonly data?: string;
  readonly childNodes: Iterable<PageNode>;
}

interface PageElement extends PageNode {
  readonly parentElement: PageElement | null;
  readonly shadowRoot?: PageNode | null;
  readonly ownerDocument: PageDocument;
  getRootNode(): { readonly host?: PageElement };
  checkVisibility(options: { opacityProperty: boolean; visibilityProperty: boolean }): boolean;
  getBoundingClientRect(): Box;
}

interface PageDocument {
  readonly defaultView: { getComputedStyle(element: PageElement): { readonly overflow: string } };
  createRange(): { selectNodeContents(node: PageNode): void; getClientRects(): Iterable<Box> };
}

export function visibleTexts(areas: Locator): Promise<string[]> {
  return areas.evaluateAll((elements: unknown[]) => {
    const TEXT = 3;
    const rendered = (element: PageElement): boolean => {
      if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
      for (let area: PageElement | undefined = element; area !== undefined; area = area.parentElement ?? area.getRootNode().host) {
        const { width, height } = area.getBoundingClientRect();
        if ((width === 0 || height === 0) && area.ownerDocument.defaultView.getComputedStyle(area).overflow !== 'visible') return false;
      }
      return true;
    };
    const hasSize = (text: PageNode, page: PageDocument): boolean => {
      const range = page.createRange();
      range.selectNodeContents(text);
      return [...range.getClientRects()].some(({ width, height }) => width > 0 && height > 0);
    };
    const read = (parent: PageElement, nodes: Iterable<PageNode>): string =>
      [...nodes]
        .map((node) => {
          if (node.nodeType !== TEXT) return readElement(node as PageElement);
          const data = node.data ?? '';
          return data.trim() === '' || (rendered(parent) && hasSize(node, parent.ownerDocument)) ? data : '';
        })
        .join('');
    const readElement = (element: PageElement): string =>
      read(element, element.childNodes) + (element.shadowRoot ? read(element, element.shadowRoot.childNodes) : '');
    return (elements as PageElement[]).map(readElement);
  });
}
