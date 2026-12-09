export function lagged(lagMs: number | undefined): (handle: () => void) => void {
  if (lagMs === undefined) return (handle) => handle();
  return (handle) => {
    setTimeout(handle, lagMs);
  };
}
