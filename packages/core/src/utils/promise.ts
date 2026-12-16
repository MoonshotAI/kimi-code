export function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  if (typeof value !== 'object' && typeof value !== 'function') return false;
  if (value === null) return false;
  return typeof (value as { readonly then?: unknown }).then === 'function';
}
