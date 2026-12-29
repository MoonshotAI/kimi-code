import { expect, test } from 'vitest';

import { isReadOnlyBrowserRequest } from '../../../src/engine/browser/browser-tool-definition';
import { BROWSER_AUTOMATION_PROTOCOL } from '../../../src/shared/browser-automation';

const protocol = BROWSER_AUTOMATION_PROTOCOL;
const tabId = 'tab-1';

test.each([
  { operation: 'browser.get_device_profiles' },
  { operation: 'browser.get_state' },
  { operation: 'tab.get_state', tabId },
  { operation: 'page.text.snapshot', tabId, scope: '{"kind":"document"}' },
  { operation: 'page.elements.snapshot', tabId, cursor: 'next' },
  { operation: 'page.visual.snapshot', tabId },
])('recognizes a valid $operation read', (args) => {
  expect(isReadOnlyBrowserRequest({ protocol, ...args })).toBe(true);
});

test.each([
  { operation: 'browser.get_history' },
  { operation: 'browser.get_downloads' },
  { operation: 'tab.navigate', tabId, url: 'https://example.com/' },
  { operation: 'page.visual.click', tabId, snapshotId: 'visual-1', x: 20, y: 10 },
  { operation: 'page.visual.type_text', tabId, text: 'hello' },
  { operation: 'page.dialog.respond', tabId, dialogId: 'd-1', accept: true, files: ['/tmp/input'] },
  { operation: 'page.text.snapshot' },
  { operation: 'browser.get_state', url: 'https://example.com/' },
  { operation: 'page.visual.snapshot', tabId, protocol: 'unknown' },
  { operation: 'future.read' },
])('keeps review for %j', (args) => {
  expect(isReadOnlyBrowserRequest({ protocol, ...args })).toBe(false);
});
