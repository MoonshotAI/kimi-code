// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { browserElementSemantics, SENSITIVE_AUTOCOMPLETE_TOKENS } from '../../../src/main/browser/browser-element-semantics';
import { collectBrowserText } from '../../../src/main/browser/browser-text-script';
import { inspectBrowserCondition } from '../../../src/main/browser/browser-wait-script';

type State = 'visible' | 'hidden' | 'enabled';
const semantics = browserElementSemantics(SENSITIVE_AUTOCOMPLETE_TOKENS);

function look(state: State, locator: { role: string; name?: string; exact?: boolean }) {
  return inspectBrowserCondition({ kind: 'element', state, locator } as never, semantics, collectBrowserText);
}
function states(name: string): Record<State, boolean> {
  const seen = (state: State) => look(state, { role: 'button', name }).matched;
  return { visible: seen('visible'), hidden: seen('hidden'), enabled: seen('enabled') };
}

beforeEach(() => {
  const box = function (this: Element): DOMRect { return this.hasAttribute('data-collapsed') ? new DOMRect(0, 0, 0, 0) : new DOMRect(0, 0, 80, 20); };
  vi.stubGlobal('DOMRect', class { constructor(readonly x: number, readonly y: number, readonly width: number, readonly height: number) {} });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(box);
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) { return [box.call(this)] as unknown as DOMRectList; });
});

it.each<[string, string, Record<State, boolean>]>([
  ['ready', '<button>Pay</button>', { visible: true, hidden: false, enabled: true }],
  ['greyed out', '<button disabled>Pay</button>', { visible: true, hidden: false, enabled: false }],
  ['marked as unavailable', '<button aria-disabled="true">Pay</button>', { visible: true, hidden: false, enabled: false }],
  ['not displayed', '<button style="display:none">Pay</button>', { visible: false, hidden: true, enabled: false }],
  ['invisible', '<button style="visibility:hidden">Pay</button>', { visible: false, hidden: true, enabled: false }],
  ['collapsed', '<button data-collapsed>Pay</button>', { visible: false, hidden: true, enabled: false }],
  ['missing', '<button>Payment methods</button><a href="#">Pay</a>', { visible: false, hidden: true, enabled: false }],
  ['one hidden and one shown', '<button hidden style="display:none">Pay</button><div role="button">Pay</div>', { visible: true, hidden: false, enabled: true }],
])('lets the agent wait for a button that is %s', (_name, html, expected) => {
  document.body.innerHTML = html;
  expect(states('Pay')).toEqual(expected);
});

it('finds a button by part of its name only when asked to, also inside a web component', () => {
  document.body.innerHTML = '<shop-cart></shop-cart><button>Help</button>';
  document.querySelector('shop-cart')!.attachShadow({ mode: 'open' }).innerHTML = '<button>Pay now</button><button data-collapsed>Pay later</button>';
  expect(look('visible', { role: 'button', name: 'Pay' }).matched).toBe(false);
  expect(look('visible', { role: 'button', name: 'Pay', exact: false })).toEqual({ matched: true, evidence: { kind: 'element', value: 'Pay now', count: 2, scanTruncated: false } });
  expect(look('visible', { role: 'button' }).evidence).toMatchObject({ value: 'Help', count: 3 });
});

it('finds a rich text field that has no role of its own', () => {
  document.body.innerHTML = '<div aria-label="Reply">Draft</div><div aria-label="Note">Read only</div>';
  Object.defineProperty(document.querySelector('[aria-label="Reply"]')!, 'isContentEditable', { value: true });
  expect(look('visible', { role: 'textbox', name: 'Reply' }).matched).toBe(true);
  expect(look('visible', { role: 'textbox', name: 'Note' }).matched).toBe(false);
});

it('does not claim that something is gone when the page is too large to look through', () => {
  document.body.innerHTML = `${'<i></i>'.repeat(10_050)}<button>Pay</button>`;
  expect(look('hidden', { role: 'button', name: 'Pay' })).toMatchObject({ matched: false, evidence: { count: 0, scanTruncated: true } });
  expect(look('visible', { role: 'button', name: 'Pay' }).matched).toBe(false);
});

it('tells the agent that nothing matching is shown, with no name to go by', () => {
  document.body.innerHTML = '<button data-collapsed>Pay</button><button>Help</button>';
  expect(look('hidden', { role: 'button', name: 'Pay' })).toEqual({ matched: true, evidence: { kind: 'element', value: '', count: 1, scanTruncated: false } });
  expect(look('visible', { role: 'button', name: 'Refund' })).toEqual({ matched: false, evidence: { kind: 'element', value: '', count: 0, scanTruncated: false } });
});
