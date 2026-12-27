import type { BundledLanguage } from 'shiki';
import {
  createHighlighterCore,
  type HighlighterCore,
  type LanguageRegistration,
  type ThemeRegistrationAny,
} from 'shiki/core';
import { createOnigurumaEngine } from 'shiki/engine/oniguruma';
import type { ShikiTheme } from './shikiTokens';

type ThemeLoader = () => Promise<{ default: ThemeRegistrationAny }>;
type LangLoader = () => Promise<{ default: LanguageRegistration[] }>;

const THEME_LOADERS: Readonly<Record<ShikiTheme, ThemeLoader>> = {
  'github-dark': () => import('shiki/themes/github-dark.mjs'),
  'github-light': () => import('shiki/themes/github-light.mjs'),
};

const loadKotlin: LangLoader = () => import('shiki/langs/kotlin.mjs');
const loadShell: LangLoader = () => import('shiki/langs/shellscript.mjs');
const loadYaml: LangLoader = () => import('shiki/langs/yaml.mjs');
const loadMarkdown: LangLoader = () => import('shiki/langs/markdown.mjs');

/**
 * Lazy loaders covering only the languages mapped in `codeLanguageFromPath`.
 * Keeps both the main-thread fallback and Web Worker bundles free of unused
 * Shiki grammars and themes.
 */
const LANG_LOADERS: Readonly<Partial<Record<BundledLanguage, LangLoader>>> = {
  ts: () => import('shiki/langs/typescript.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  js: () => import('shiki/langs/javascript.mjs'),
  jsx: () => import('shiki/langs/jsx.mjs'),
  vue: () => import('shiki/langs/vue.mjs'),
  svelte: () => import('shiki/langs/svelte.mjs'),
  py: () => import('shiki/langs/python.mjs'),
  rb: () => import('shiki/langs/ruby.mjs'),
  go: () => import('shiki/langs/go.mjs'),
  rs: () => import('shiki/langs/rust.mjs'),
  java: () => import('shiki/langs/java.mjs'),
  kt: loadKotlin,
  kts: loadKotlin,
  scala: () => import('shiki/langs/scala.mjs'),
  swift: () => import('shiki/langs/swift.mjs'),
  c: () => import('shiki/langs/c.mjs'),
  cpp: () => import('shiki/langs/cpp.mjs'),
  cs: () => import('shiki/langs/csharp.mjs'),
  php: () => import('shiki/langs/php.mjs'),
  sh: loadShell,
  bash: loadShell,
  zsh: loadShell,
  fish: () => import('shiki/langs/fish.mjs'),
  ps1: () => import('shiki/langs/powershell.mjs'),
  bat: () => import('shiki/langs/bat.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
  graphql: () => import('shiki/langs/graphql.mjs'),
  prisma: () => import('shiki/langs/prisma.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  xml: () => import('shiki/langs/xml.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  scss: () => import('shiki/langs/scss.mjs'),
  sass: () => import('shiki/langs/sass.mjs'),
  less: () => import('shiki/langs/less.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  jsonc: () => import('shiki/langs/jsonc.mjs'),
  json5: () => import('shiki/langs/json5.mjs'),
  yaml: loadYaml,
  yml: loadYaml,
  toml: () => import('shiki/langs/toml.mjs'),
  ini: () => import('shiki/langs/ini.mjs'),
  md: loadMarkdown,
  markdown: loadMarkdown,
  mdx: () => import('shiki/langs/mdx.mjs'),
  lua: () => import('shiki/langs/lua.mjs'),
  r: () => import('shiki/langs/r.mjs'),
  dart: () => import('shiki/langs/dart.mjs'),
  zig: () => import('shiki/langs/zig.mjs'),
  makefile: () => import('shiki/langs/makefile.mjs'),
  cmake: () => import('shiki/langs/cmake.mjs'),
  diff: () => import('shiki/langs/diff.mjs'),
  proto: () => import('shiki/langs/proto.mjs'),
  dockerfile: () => import('shiki/langs/dockerfile.mjs'),
};

let corePromise: Promise<HighlighterCore> | null = null;
const loadedThemes = new Map<ShikiTheme, Promise<void>>();
const loadedLangs = new Map<LangLoader, Promise<void>>();

function getCore(): Promise<HighlighterCore> {
  if (corePromise === null) {
    corePromise = createHighlighterCore({
      themes: [],
      langs: [],
      engine: createOnigurumaEngine(() => import('shiki/wasm')),
    }).catch((error) => {
      corePromise = null;
      throw error;
    });
  }
  return corePromise;
}

export async function ensureCoreHighlighter(
  lang: BundledLanguage,
  theme: ShikiTheme,
): Promise<HighlighterCore | null> {
  const langLoader = LANG_LOADERS[lang];
  const themeLoader = THEME_LOADERS[theme];
  if (!langLoader || !themeLoader) return null;

  const highlighter = await getCore();

  let themeReady = loadedThemes.get(theme);
  if (themeReady === undefined) {
    themeReady = themeLoader()
      .then((mod) => highlighter.loadTheme(mod.default))
      .catch((error) => {
        loadedThemes.delete(theme);
        throw error;
      });
    loadedThemes.set(theme, themeReady);
  }

  let langReady = loadedLangs.get(langLoader);
  if (langReady === undefined) {
    langReady = langLoader()
      .then((mod) => highlighter.loadLanguage(...mod.default))
      .catch((error) => {
        loadedLangs.delete(langLoader);
        throw error;
      });
    loadedLangs.set(langLoader, langReady);
  }

  await Promise.all([themeReady, langReady]);
  return highlighter;
}

export function resetCoreHighlighter(): void {
  const prev = corePromise;
  corePromise = null;
  loadedThemes.clear();
  loadedLangs.clear();
  if (prev !== null) {
    void prev.then((instance) => instance.dispose()).catch(() => {});
  }
}
