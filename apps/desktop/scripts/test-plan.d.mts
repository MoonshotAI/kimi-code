export interface DesktopTestLeg {
  name: 'bun' | 'vitest';
  label: string;
  args: string[];
}

export function planTestLegs(input: {
  bunFiles: string[];
  bunArgs: string[];
  vitestArgs: string[];
}): DesktopTestLeg[];
