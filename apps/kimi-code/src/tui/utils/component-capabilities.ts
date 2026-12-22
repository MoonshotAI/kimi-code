export interface Expandable {
  setExpanded(expanded: boolean): void;
}

export interface HidesContent extends Expandable {
  hasHiddenContent(): boolean;
  isExpanded(): boolean;
}

export interface OmitsExpandHint {
  omitsExpandHint(): boolean;
}

export interface HasRowDetail {
  renderRowDetail(width: number): string[];
}

export interface HasStatusMarker {
  statusMarker(): string;
}

export interface Disposable {
  dispose(): void;
}

export interface HasLayoutWidth {
  setLayoutWidth(width: number): void;
}

export interface SyncsAfterLayout {
  syncAfterLayout(): void;
}

export interface HasDetailLayoutWidth {
  setDetailLayoutWidth(width: number): void;
}

export function isExpandable(obj: unknown): obj is Expandable {
  return (
    typeof obj === 'object' &&
    obj !== null &&
    'setExpanded' in obj &&
    typeof (obj as Expandable).setExpanded === 'function'
  );
}

export function hasHiddenContent(obj: unknown): boolean {
  return (
    isExpandable(obj) &&
    'hasHiddenContent' in obj &&
    typeof (obj as HidesContent).hasHiddenContent === 'function' &&
    (obj as HidesContent).hasHiddenContent()
  );
}

export function countedByExpandHint(obj: unknown): boolean {
  if (omitsExpandHint(obj)) return false;
  return hasHiddenContent(obj);
}

function omitsExpandHint(obj: unknown): boolean {
  return (
    typeof obj === 'object' &&
    obj !== null &&
    'omitsExpandHint' in obj &&
    typeof (obj as OmitsExpandHint).omitsExpandHint === 'function' &&
    (obj as OmitsExpandHint).omitsExpandHint()
  );
}

export function isExpandedComponent(obj: unknown): boolean {
  return (
    isExpandable(obj) &&
    'isExpanded' in obj &&
    typeof (obj as HidesContent).isExpanded === 'function' &&
    (obj as HidesContent).isExpanded()
  );
}

export function hasRowDetail(obj: unknown): obj is HasRowDetail {
  return (
    typeof obj === 'object' &&
    obj !== null &&
    'renderRowDetail' in obj &&
    typeof (obj as HasRowDetail).renderRowDetail === 'function'
  );
}

export function hasStatusMarker(obj: unknown): obj is HasStatusMarker {
  return (
    typeof obj === 'object' &&
    obj !== null &&
    'statusMarker' in obj &&
    typeof obj.statusMarker === 'function'
  );
}

export function hasDispose(value: unknown): value is Disposable {
  return (
    typeof value === 'object' &&
    value !== null &&
    'dispose' in value &&
    typeof (value as Disposable).dispose === 'function'
  );
}

export function hasLayoutWidth(value: unknown): value is HasLayoutWidth {
  return (
    typeof value === 'object' &&
    value !== null &&
    'setLayoutWidth' in value &&
    typeof (value as HasLayoutWidth).setLayoutWidth === 'function'
  );
}

export function syncsAfterLayout(value: unknown): value is SyncsAfterLayout {
  return (
    typeof value === 'object' &&
    value !== null &&
    'syncAfterLayout' in value &&
    typeof (value as SyncsAfterLayout).syncAfterLayout === 'function'
  );
}

export function hasDetailLayoutWidth(value: unknown): value is HasDetailLayoutWidth {
  return (
    typeof value === 'object' &&
    value !== null &&
    'setDetailLayoutWidth' in value &&
    typeof (value as HasDetailLayoutWidth).setDetailLayoutWidth === 'function'
  );
}
