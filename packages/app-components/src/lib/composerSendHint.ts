import { isApplePlatform } from '@moonshot-ai/app-core/lib';
import { resolveComposerBinding } from '@moonshot-ai/app-client/contracts';

export function composerSendHintKeys(): string[] | null {
  if (typeof KeyboardEvent === 'undefined') return ['enter'];
  const binding = resolveComposerBinding('send', { expanded: false });
  if (binding === null) return null;
  if (binding.matches(new KeyboardEvent('keydown', { key: 'Enter' }))) return ['enter'];
  const apple = isApplePlatform();
  const modProbe = new KeyboardEvent('keydown', { key: 'Enter', metaKey: apple, ctrlKey: !apple });
  return binding.matches(modProbe) ? ['mod', 'enter'] : null;
}
