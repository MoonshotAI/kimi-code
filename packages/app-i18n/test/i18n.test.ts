import { afterEach, describe, expect, it } from 'bun:test';
import { createRenderer } from 'vue';
import { createI18n } from 'vue-i18n';
import {
  createKimiI18n,
  detect,
  KimiI18nKey,
  LOCALE_STORAGE_KEY,
  useKimiI18n,
} from '../src';
import en from '../src/locales/en';
import zh from '../src/locales/zh';

function collectStrings(
  value: unknown,
  prefix: string,
  out: Array<[string, string]> = [],
): Array<[string, string]> {
  if (typeof value === 'string') {
    out.push([prefix, value]);
  } else if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      collectStrings(child, prefix ? `${prefix}.${key}` : key, out);
    }
  }
  return out;
}

function isLiteralPipeMessage(value: string): boolean {
  return value.includes('|') && !/\{(?:count|n|num|total)\}/.test(value);
}

function isCommandTextKey(key: string): boolean {
  return /(?:^|\.)(?:desc|argHint|usage)$/.test(key);
}

function unescapeLiteralPipes(value: string): string {
  return value.replaceAll("{'|'}", '|');
}

function createTestRenderer() {
  return createRenderer({
    patchProp() {},
    insert() {},
    remove() {},
    createElement() {
      return {};
    },
    createText() {
      return {};
    },
    createComment() {
      return {};
    },
    setText() {},
    setElementText() {},
    parentNode() {
      return null;
    },
    nextSibling() {
      return null;
    },
    querySelector() {
      return null;
    },
    setScopeId() {},
  });
}

interface CommandTree {
  readonly commands: unknown;
}

function literalPipeCommandStrings(tree: CommandTree): Array<[string, string]> {
  return collectStrings(tree.commands, 'commands').filter(([, value]) => isLiteralPipeMessage(value));
}

function commandTextStrings(tree: CommandTree): Array<[string, string]> {
  return collectStrings(tree.commands, 'commands').filter(([key]) => isCommandTextKey(key));
}

describe('createKimiI18n', () => {
  it('returns the Chinese message for locale "zh"', () => {
    const i18n = createKimiI18n({ locale: 'zh' });
    expect(i18n.global.t('filePreview.copyCode')).toBe('复制代码');
  });

  it('returns the English message for locale "en"', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    expect(i18n.global.t('filePreview.copyCode')).toBe('Copy code');
  });

  it('falls back to English for an unsupported locale', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    i18n.global.locale.value = 'fr';
    expect(i18n.global.t('filePreview.copyCode')).toBe('Copy code');
  });

  it('provides paste-image auto-mention settings copy in en and zh', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    expect(i18n.global.t('settings.composerSection')).toBe('Composer');
    expect(i18n.global.t('settings.pasteImageAutoMention')).toBe('Auto-mention pasted images');
    expect(i18n.global.t('settings.pasteImageAutoMentionHint')).toBe('Add an @ mention when you paste an image into the composer');
    i18n.global.locale.value = 'zh';
    expect(i18n.global.t('settings.composerSection')).toBe('输入框');
    expect(i18n.global.t('settings.pasteImageAutoMention')).toBe('粘贴图片时自动提及');
    expect(i18n.global.t('settings.pasteImageAutoMentionHint')).toBe('在输入框中粘贴图片时自动添加 @ 提及');
  });

  it('provides inline slash trigger settings copy in en and zh', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    expect(i18n.global.t('settings.inlineSlashTrigger')).toBe('Use / for skills in drafts');
    expect(i18n.global.t('settings.inlineSlashTriggerHint')).toBe(
      'Type / in a draft to open the skills list and insert a skill tag',
    );
    i18n.global.locale.value = 'zh';
    expect(i18n.global.t('settings.inlineSlashTrigger')).toBe('正文中使用 / 唤起技能');
    expect(i18n.global.t('settings.inlineSlashTriggerHint')).toBe('在正文中输入 / 打开技能列表，选中后插入技能标签');
  });

  it('renders effort switch confirmation titles in en and zh', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    expect(i18n.global.t('model.switchEffortConfirmTitle', { from: 'high', to: 'max' })).toBe(
      'Confirm effort switch from high to max?',
    );
    i18n.global.locale.value = 'zh';
    expect(i18n.global.t('model.switchEffortConfirmTitle', { from: 'high', to: 'max' })).toBe(
      '确认把思考强度由 high 切换到 max？',
    );
  });

  it('renders the /goal description in full (pipe chars are escaped literals, not plural separators)', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    expect(i18n.global.t('commands.goal.desc')).toBe(
      'Create/control a goal: /goal <objective>, /goal status|pause|resume|cancel|replace',
    );
  });

  it('renders every command string containing a literal pipe in full', () => {
    for (const [locale, tree] of [['en', en], ['zh', zh]] as const) {
      const i18n = createKimiI18n({ locale });
      const piped = literalPipeCommandStrings(tree);
      expect(piped.length).toBeGreaterThan(0);
      for (const [key, value] of piped) {
        expect(i18n.global.t(key)).toBe(unescapeLiteralPipes(value));
      }
    }
  });

  it('resolves every command description and argument hint key', () => {
    for (const [locale, tree] of [['en', en], ['zh', zh]] as const) {
      const i18n = createKimiI18n({ locale });
      for (const [key, value] of commandTextStrings(tree)) {
        expect(value.length).toBeGreaterThan(0);
        expect(i18n.global.t(key)).not.toBe(key);
      }
    }
  });

  it('renders cron field labels in en and zh', () => {
    const i18n = createKimiI18n({ locale: 'en' });
    expect(i18n.global.t('tools.cron.field.id')).toBe('ID');
    expect(i18n.global.t('tools.cron.field.cron')).toBe('Cron expression');
    i18n.global.locale.value = 'zh';
    expect(i18n.global.t('tools.cron.field.id')).toBe('标识符');
    expect(i18n.global.t('tools.cron.field.cron')).toBe('Cron 表达式');
  });
});

describe('detect', () => {
  const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  function setLocalStorage(getItem: () => string | null): void {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: { getItem },
    });
  }

  function setNavigatorLanguage(language: string): void {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { language },
    });
  }

  afterEach(() => {
    if (originalLocalStorage) {
      Object.defineProperty(globalThis, 'localStorage', originalLocalStorage);
    } else {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    }
    if (originalNavigator) {
      Object.defineProperty(globalThis, 'navigator', originalNavigator);
    }
  });

  it('uses the stored locale when it is supported', () => {
    setLocalStorage(() => 'zh');
    setNavigatorLanguage('en-US');
    expect(LOCALE_STORAGE_KEY).toBe('kimi-locale');
    expect(detect()).toBe('zh');
  });

  it('ignores an unsupported stored locale and follows the browser language', () => {
    setLocalStorage(() => 'fr');
    setNavigatorLanguage('zh-CN');
    expect(detect()).toBe('zh');
  });

  it('treats any Chinese region tag as Chinese', () => {
    setLocalStorage(() => null);
    setNavigatorLanguage('zh-Hant-TW');
    expect(detect()).toBe('zh');
  });

  it('does not treat an unrelated zh-prefixed tag as Chinese', () => {
    setLocalStorage(() => null);
    setNavigatorLanguage('zho');
    expect(detect()).toBe('en');
  });

  it('falls back to English when storage access throws', () => {
    setLocalStorage(() => {
      throw new Error('blocked');
    });
    setNavigatorLanguage('en-GB');
    expect(detect()).toBe('en');
  });
});

describe('useKimiI18n', () => {
  it('prefers the app-provided KimiI18nKey over the global vue-i18n', () => {
    const globalI18n = createI18n({
      legacy: false,
      locale: 'en',
      messages: { en: { filePreview: { copyCode: 'GLOBAL' } } },
    });
    const renderer = createTestRenderer();
    let resolved = '';
    const app = renderer.createApp({
      setup() {
        resolved = useKimiI18n().t('filePreview.copyCode');
        return () => null;
      },
    });
    app.use(globalI18n);
    app.provide(KimiI18nKey, { t: (key: string) => `INJECTED:${key}` });
    app.mount({});

    expect(resolved).toBe('INJECTED:filePreview.copyCode');
  });

  it('falls back to the app-level vue-i18n when no provider is installed', () => {
    const globalI18n = createI18n({
      legacy: false,
      locale: 'en',
      messages: { en: { filePreview: { copyCode: 'GLOBAL' } } },
    });
    const renderer = createTestRenderer();
    let resolved = '';
    const app = renderer.createApp({
      setup() {
        resolved = useKimiI18n().t('filePreview.copyCode');
        return () => null;
      },
    });
    app.use(globalI18n);
    app.mount({});

    expect(resolved).toBe('GLOBAL');
  });

  it('returns message keys outside a component context', () => {
    expect(useKimiI18n().t('filePreview.copyCode')).toBe('filePreview.copyCode');
  });
});
