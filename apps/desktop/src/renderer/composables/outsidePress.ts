import { openMenuCount } from '@moonshot-ai/app-ui';

export function dismissMenusByOutsidePress(): boolean {
  if (openMenuCount.value === 0) return false;
  document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
  return true;
}
