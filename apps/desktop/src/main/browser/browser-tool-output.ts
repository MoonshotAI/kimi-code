import { encode } from '@toon-format/toon';
import type { BrowserElementsSnapshot, BrowserRunResult } from '../../shared/browser-automation';

const TEXT_PARTIAL_SCAN_NOTICE = 'This snapshot stopped at an internal text scan limit before reaching the end of the page. nextCursor is null because all collected text blocks have been returned; content past the scanned range is not in this snapshot. To read further content, get a container snapshotId and ref from page.elements.snapshot, then pass scope={kind:"element",snapshotId,ref} on smaller subtrees.';
const ELEMENTS_PARTIAL_SCAN_NOTICE = 'This element list stopped early at an internal scan limit. nextCursor is null only because all elements captured by this scan have been returned; additional elements past the scanned range were not listed. Narrow the results with filter (filter.text or filter.role) to capture the remaining matching elements.';
const EMPTY_ELEMENTS_PARTIAL_SCAN_NOTICE = 'This element list stopped early at an internal scan limit and captured no elements. nextCursor is null because the captured list is empty, not because the page has no matching elements. Elements beyond the scanned range or outside interactive element types may still exist. Try different or broader filter text (check exact spelling on the page), or read the area with page.text.snapshot.';

export function elementRows(snapshot: BrowserElementsSnapshot) {
  return snapshot.elements.map(element => ({
    ref: element.ref, role: element.role, name: element.name,
    text: element.text && element.text !== element.name ? element.text : null,
    value: element.value ?? null,
    state: [element.disabled ? 'disabled' : '', element.checked === undefined ? '' : element.checked ? 'checked' : 'unchecked',
      element.selected ? 'selected' : '', element.expanded === undefined ? '' : element.expanded ? 'expanded' : 'collapsed',
      element.inViewport ? '' : 'offscreen'].filter(Boolean).join(' ') || null,
  }));
}

function withoutUndefined(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutUndefined);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined).map(([key, entry]) => [key, withoutUndefined(entry)]));
}

function projectBrowserToolResult(result: BrowserRunResult): Record<string, unknown> {
  const { visual, crop, elements, ...rest } = result;
  const projected: Record<string, unknown> = { ...rest };
  if (visual !== undefined) {
    const { data: _data, ...metadata } = visual;
    projected['visual'] = metadata;
  }
  if (crop !== undefined) {
    const { data: _data, ...metadata } = crop;
    projected['crop'] = metadata;
  }
  if (elements !== undefined) projected['elements'] = { ...elements, elements: elementRows(elements) };
  if (result.text !== undefined && result.text.scanTruncated && result.text.nextCursor === null) {
    projected['partialScanNotice'] = TEXT_PARTIAL_SCAN_NOTICE;
  }
  if (result.elements !== undefined && result.elements.scanTruncated && (result.elements.nextCursor === null || result.elements.nextCursor === undefined)) {
    projected['partialScanNotice'] = result.elements.elements.length === 0 ? EMPTY_ELEMENTS_PARTIAL_SCAN_NOTICE : ELEMENTS_PARTIAL_SCAN_NOTICE;
  }
  return projected;
}

export function formatBrowserToolResult(result: BrowserRunResult): string {
  return encode(withoutUndefined(projectBrowserToolResult(result)));
}
