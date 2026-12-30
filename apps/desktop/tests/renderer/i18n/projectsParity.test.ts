import { describe, expect, it } from 'vitest';
import enDetails from '../../../src/renderer/i18n/locales/en/projectDetails';
import enEmpty from '../../../src/renderer/i18n/locales/en/projectEmpty';
import enSettings from '../../../src/renderer/i18n/locales/en/projectSettings';
import enWorktrees from '../../../src/renderer/i18n/locales/en/projectWorktrees';
import enProjects from '../../../src/renderer/i18n/locales/en/projects';
import zhDetails from '../../../src/renderer/i18n/locales/zh/projectDetails';
import zhEmpty from '../../../src/renderer/i18n/locales/zh/projectEmpty';
import zhSettings from '../../../src/renderer/i18n/locales/zh/projectSettings';
import zhWorktrees from '../../../src/renderer/i18n/locales/zh/projectWorktrees';
import zhProjects from '../../../src/renderer/i18n/locales/zh/projects';

type Messages = { readonly [key: string]: string | Messages };

function flatten(messages: Messages, prefix = ''): Map<string, string> {
  const flat = new Map<string, string>();
  for (const [key, value] of Object.entries(messages)) {
    if (typeof value === 'string') flat.set(prefix + key, value);
    else for (const [inner, text] of flatten(value, `${prefix}${key}.`)) flat.set(inner, text);
  }
  return flat;
}

function placeholders(text: string): string[] {
  return [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!))].toSorted();
}

const NAMESPACES: [string, Messages, Messages][] = [
  ['projects', enProjects, zhProjects],
  ['projectDetails', enDetails, zhDetails],
  ['projectEmpty', enEmpty, zhEmpty],
  ['projectSettings', enSettings, zhSettings],
  ['projectWorktrees', enWorktrees, zhWorktrees],
];

describe('project texts', () => {
  it.each(NAMESPACES)('%s has the same keys in English and Chinese', (_name, en, zh) => {
    expect([...flatten(zh).keys()].toSorted()).toEqual([...flatten(en).keys()].toSorted());
  });

  it.each(NAMESPACES)('%s uses only placeholders the English text has, and leaves nothing empty', (_name, en, zh) => {
    const english = flatten(en);
    for (const [key, text] of flatten(zh)) {
      expect(text.trim(), key).not.toBe('');
      expect(placeholders(english.get(key) ?? ''), key).toEqual(expect.arrayContaining(placeholders(text)));
    }
  });

  it.each(NAMESPACES)('%s never calls the agent Kimi', (_name, en, zh) => {
    for (const [key, text] of [...flatten(en), ...flatten(zh)]) {
      expect(text.replaceAll('.kimi-code', ''), key).not.toMatch(/kimi/i);
    }
  });

  it('name the feature where it is named, in both languages', () => {
    for (const [title, create, settings, inside, texts] of [
      ['Tower Projects', 'New Tower Project', 'Tower Project settings', 'Project settings', [enProjects, enDetails, enSettings]],
      ['Tower 项目', '新建 Tower 项目', 'Tower 项目设置', '项目设置', [zhProjects, zhDetails, zhSettings]],
    ] as const) {
      expect(texts[0].page.title).toBe(title);
      expect([texts[0].sidebar.new, texts[1].newProject.title]).toEqual([create, create]);
      expect([texts[0].sidebar.settings, texts[2].title]).toEqual([settings, inside]);
    }
  });
});
