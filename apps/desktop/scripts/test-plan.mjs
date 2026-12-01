export function planTestLegs({ bunFiles, bunArgs, vitestArgs }) {
  const legs = [];
  // With no Bun-side files left, `bun test` with no file filters would fall
  // back to discovering and running the whole package suite, so the Bun leg is
  // dropped instead of being spawned with an empty file list.
  if (bunFiles.length > 0) {
    legs.push({ name: 'bun', label: 'desktop: web/renderer -> Bun compatibility preload', args: bunArgs });
  }
  legs.push({ name: 'vitest', label: 'desktop: main/src -> Bun Vitest', args: vitestArgs });
  return legs;
}
