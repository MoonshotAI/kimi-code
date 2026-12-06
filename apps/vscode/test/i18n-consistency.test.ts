import { describe, expect, it } from 'bun:test';

import hostEn from '../src/i18n/locales/en';
import hostZh from '../src/i18n/locales/zh';
import en from '../webview-ui/src/i18n/locales/en';
import zh from '../webview-ui/src/i18n/locales/zh';

type MessageValue = string | { [key: string]: MessageValue };

function collectLeafKeys(obj: MessageValue, prefix = ''): string[] {
  const keys: string[] = [];
  for (const key of Object.keys(obj)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    const value = (obj as Record<string, MessageValue>)[key];
    if (typeof value === 'object' && value !== null) {
      keys.push(...collectLeafKeys(value, fullKey));
    } else {
      keys.push(fullKey);
    }
  }
  return keys;
}

function expectSameKeyCount(source: MessageValue, target: MessageValue): void {
  expect(collectLeafKeys(source).length).toBe(collectLeafKeys(target).length);
}

function expectKeysPresent(source: MessageValue, target: MessageValue): void {
  const targetKeys = new Set(collectLeafKeys(target));
  expect(collectLeafKeys(source).filter((key) => !targetKeys.has(key))).toEqual([]);
}

describe('vscode webview i18n locale key consistency', () => {
  it('en and zh have the same number of leaf keys', () => {
    expectSameKeyCount(en as unknown as MessageValue, zh as unknown as MessageValue);
  });

  it('every en key exists in zh', () => {
    expectKeysPresent(en as unknown as MessageValue, zh as unknown as MessageValue);
  });

  it('every zh key exists in en', () => {
    expectKeysPresent(zh as unknown as MessageValue, en as unknown as MessageValue);
  });
});

describe('vscode extension host i18n locale key consistency', () => {
  it('en and zh have the same number of leaf keys', () => {
    expectSameKeyCount(hostEn as unknown as MessageValue, hostZh as unknown as MessageValue);
  });

  it('every en key exists in zh', () => {
    expectKeysPresent(hostEn as unknown as MessageValue, hostZh as unknown as MessageValue);
  });

  it('every zh key exists in en', () => {
    expectKeysPresent(hostZh as unknown as MessageValue, hostEn as unknown as MessageValue);
  });
});
