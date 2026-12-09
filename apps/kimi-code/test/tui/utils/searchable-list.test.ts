import { describe, expect, it } from 'bun:test';

import { SearchableList, type SearchableListOptions } from '#/tui/utils/searchable-list';

const ESC = String.fromCodePoint(27);
const UP = `${ESC}[A`;
const DOWN = `${ESC}[B`;
const PAGE_UP = `${ESC}[5~`;
const PAGE_DOWN = `${ESC}[6~`;
const BACKSPACE = String.fromCodePoint(127);

const ITEMS = Array.from({ length: 10 }, (_, i) => `item${String(i).padStart(2, '0')}`);

function make(over: Partial<SearchableListOptions<string>> = {}): SearchableList<string> {
  return new SearchableList<string>({
    items: ITEMS,
    toSearchText: (s) => s,
    pageSize: 4,
    ...over,
  });
}

describe('SearchableList', () => {
  it('derives page math from the cursor and pages by pageSize', () => {
    const list = make({ initialIndex: 0 });
    let v = list.view();
    expect(v.page.pageCount).toBe(3);
    expect([v.page.start, v.page.end]).toEqual([0, 4]);
    expect(v.selectedIndex).toBe(0);

    list.pageDown();
    v = list.view();
    expect(v.selectedIndex).toBe(4);
    expect(v.page.page).toBe(1);

    list.pageUp();
    expect(list.view().page.page).toBe(0);
  });

  it('centers the visible slice on the cursor instead of aligning to pages', () => {
    const list = make({ initialIndex: 5 });
    const v = list.view();
    // Page-aligned would show [4, 8) with the cursor second; centered keeps
    // it mid-window while the page label still reports its chunk (page 1).
    expect([v.page.start, v.page.end]).toEqual([3, 7]);
    expect(v.page.page).toBe(1);
    expect(v.page.pageCount).toBe(3);
  });

  it('clamps the cursor at both ends', () => {
    const list = make({ initialIndex: 0 });
    list.moveUp();
    expect(list.view().selectedIndex).toBe(0);

    for (let i = 0; i < 20; i++) list.moveDown();
    expect(list.view().selectedIndex).toBe(9);

    list.pageDown();
    expect(list.view().selectedIndex).toBe(9);
  });

  it('selected() returns the item under the clamped cursor', () => {
    const list = make({ initialIndex: 2 });
    expect(list.selected()).toBe('item02');
    list.moveDown();
    expect(list.selected()).toBe('item03');
  });

  it('filters on the query, resets the cursor, and clearQuery restores the list', () => {
    const list = make({ initialIndex: 5, searchable: true });
    for (const ch of 'item09') list.handleKey(ch);

    let v = list.view();
    expect(v.query).toBe('item09');
    expect(v.items).toContain('item09');
    expect(v.items).not.toContain('item00');
    expect(v.selectedIndex).toBe(0);
    expect(list.selected()).toBe(v.items[0]);

    expect(list.clearQuery()).toBe(true);
    v = list.view();
    expect(v.query).toBe('');
    expect(v.items).toHaveLength(10);
    expect(list.clearQuery()).toBe(false);
  });

  it('trims the query on Backspace', () => {
    const list = make({ searchable: true });
    for (const ch of 'item0') list.handleKey(ch);
    expect(list.view().query).toBe('item0');
    list.handleKey(BACKSPACE);
    expect(list.view().query).toBe('item');
  });

  it('handleKey always consumes navigation but only edits the query when searchable', () => {
    const nav = make({ searchable: false });
    expect(nav.handleKey(UP)).toBe(true);
    expect(nav.handleKey(DOWN)).toBe(true);
    expect(nav.handleKey(PAGE_UP)).toBe(true);
    expect(nav.handleKey(PAGE_DOWN)).toBe(true);
    expect(nav.handleKey('a')).toBe(false);
    expect(nav.handleKey(BACKSPACE)).toBe(false);
    expect(nav.view().query).toBe('');

    const search = make({ searchable: true });
    expect(search.handleKey('a')).toBe(true);
    expect(search.handleKey(BACKSPACE)).toBe(true);
    expect(search.view().query).toBe('');
  });

  it('setItems replaces the items, keeps the query, and clamps the cursor', () => {
    const list = make({ searchable: true });
    for (const ch of 'zz') list.handleKey(ch);
    list.setItems([...ITEMS, 'item10']);
    expect(list.view().query).toBe('zz');
    expect(list.view().items).toHaveLength(0);

    expect(list.clearQuery()).toBe(true);
    for (let i = 0; i < 20; i++) list.moveDown();
    expect(list.view().selectedIndex).toBe(10);

    list.setItems(['item00']);
    const v = list.view();
    expect(v.items).toEqual(['item00']);
    expect(v.selectedIndex).toBe(0);
    expect(list.selected()).toBe('item00');
  });

  it('appends bracketed pastes, chunked pastes, and multi-character text when searchable', () => {
    const list = make({ searchable: true });
    const crlf = String.fromCodePoint(13, 10);
    const lf = String.fromCodePoint(10);
    expect(list.handleKey(`${ESC}[200~item${crlf}09${ESC}[201~`)).toBe(true);
    expect(list.view().query).toBe('item09');
    expect(list.selected()).toBe('item09');

    list.clearQuery();
    expect(list.handleKey(`${ESC}[200~it`)).toBe(true);
    expect(list.isPasting()).toBe(true);
    expect(list.handleKey(`em${lf}`)).toBe(true);
    expect(list.handleKey(`03${ESC}[201~`)).toBe(true);
    expect(list.isPasting()).toBe(false);
    expect(list.view().query).toBe('item03');

    list.clearQuery();
    expect(list.handleKey('item05')).toBe(true);
    expect(list.view().query).toBe('item05');
    expect(list.handleKey(`${ESC}[1;5D`)).toBe(false);
    expect(list.view().query).toBe('item05');
  });

  it('ignores bracketed pastes when not searchable', () => {
    const list = make({ searchable: false });
    expect(list.handleKey(`${ESC}[200~item09${ESC}[201~`)).toBe(false);
    expect(list.isPasting()).toBe(false);
    expect(list.view().query).toBe('');
  });
});
