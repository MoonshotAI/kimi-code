import type { BundledLanguage } from 'shiki';
import {
  createHighlighterCore,
  guessEmbeddedLanguages,
  type HighlighterCore,
  type LanguageRegistration,
  type ThemeRegistrationAny,
} from 'shiki/core';
import { createOnigurumaEngine } from 'shiki/engine/oniguruma';
import type { HighlightBlockInput, ShikiTheme } from './shikiTokens';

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

const EMBEDDED_LOADERS: Readonly<Record<string, LangLoader>> = {
  perl: () => import('shiki/langs/perl.mjs'),
  vb: () => import('shiki/langs/vb.mjs'),
  xsl: () => import('shiki/langs/xsl.mjs'),
  clojure: () => import('shiki/langs/clojure.mjs'),
  coffee: () => import('shiki/langs/coffee.mjs'),
  'git-commit': () => import('shiki/langs/git-commit.mjs'),
  'git-rebase': () => import('shiki/langs/git-rebase.mjs'),
  groovy: () => import('shiki/langs/groovy.mjs'),
  pug: () => import('shiki/langs/pug.mjs'),
  jsonl: () => import('shiki/langs/jsonl.mjs'),
  'objective-c': () => import('shiki/langs/objective-c.mjs'),
  raku: () => import('shiki/langs/raku.mjs'),
  julia: () => import('shiki/langs/julia.mjs'),
  regexp: () => import('shiki/langs/regexp.mjs'),
  fsharp: () => import('shiki/langs/fsharp.mjs'),
  handlebars: () => import('shiki/langs/handlebars.mjs'),
  log: () => import('shiki/langs/log.mjs'),
  erlang: () => import('shiki/langs/erlang.mjs'),
  elixir: () => import('shiki/langs/elixir.mjs'),
  latex: () => import('shiki/langs/latex.mjs'),
  bibtex: () => import('shiki/langs/bibtex.mjs'),
  abap: () => import('shiki/langs/abap.mjs'),
  rst: () => import('shiki/langs/rst.mjs'),
  elm: () => import('shiki/langs/elm.mjs'),
  haskell: () => import('shiki/langs/haskell.mjs'),
  shellsession: () => import('shiki/langs/shellsession.mjs'),
  stylus: () => import('shiki/langs/stylus.mjs'),
};

const EMBEDDED_ALIASES: Readonly<Record<string, string>> = {
  typescript: 'ts',
  cts: 'ts',
  mts: 'ts',
  javascript: 'js',
  mjs: 'js',
  cjs: 'js',
  python: 'py',
  ruby: 'rb',
  rust: 'rs',
  kotlin: 'kt',
  csharp: 'cs',
  shell: 'sh',
  shellscript: 'sh',
  powershell: 'ps1',
  ps: 'ps1',
  batch: 'bat',
  docker: 'dockerfile',
  make: 'makefile',
  gql: 'graphql',
  properties: 'ini',
  cmd: 'vb',
  clj: 'clojure',
  coffeescript: 'coffee',
  jade: 'pug',
  objc: 'objective-c',
  perl6: 'raku',
  jl: 'julia',
  regex: 'regexp',
  fs: 'fsharp',
  hbs: 'handlebars',
  erl: 'erlang',
  hs: 'haskell',
  console: 'shellsession',
  styl: 'stylus',
};

function embeddedLoader(name: string): LangLoader | undefined {
  const lang = EMBEDDED_ALIASES[name] ?? name;
  return LANG_LOADERS[lang as BundledLanguage] ?? EMBEDDED_LOADERS[lang];
}

interface LoadedLang {
  readonly embedsOnDemand: boolean;
}

let corePromise: Promise<HighlighterCore> | null = null;
const loadedThemes = new Map<ShikiTheme, Promise<void>>();
const loadedLangs = new Map<LangLoader, Promise<LoadedLang>>();

function getCore(): Promise<HighlighterCore> {
  if (corePromise === null) {
    corePromise = createHighlighterCore({
      themes: [],
      langs: [],
      engine: createOnigurumaEngine(() => import('shiki/wasm')),
    }).catch((error: unknown) => {
      corePromise = null;
      throw error;
    });
  }
  return corePromise;
}

function loadLang(highlighter: HighlighterCore, loader: LangLoader): Promise<LoadedLang> {
  let ready = loadedLangs.get(loader);
  if (ready === undefined) {
    ready = loader()
      .then(async (mod) => {
        await highlighter.loadLanguage(...mod.default);
        return { embedsOnDemand: (mod.default.at(-1)?.embeddedLangsLazy?.length ?? 0) > 0 };
      })
      .catch((error: unknown) => {
        loadedLangs.delete(loader);
        throw error;
      });
    loadedLangs.set(loader, ready);
  }
  return ready;
}

async function loadEmbeddedLangs(
  highlighter: HighlighterCore,
  lang: BundledLanguage,
  blocks: readonly HighlightBlockInput[],
): Promise<void> {
  const loaders = new Set<LangLoader>();
  for (const block of blocks) {
    for (const name of guessEmbeddedLanguages(block.lines.join('\n'), lang)) {
      const loader = embeddedLoader(name);
      if (loader !== undefined) loaders.add(loader);
    }
  }
  await Promise.allSettled([...loaders].map((loader) => loadLang(highlighter, loader)));
}

export async function ensureCoreHighlighter(
  lang: BundledLanguage,
  theme: ShikiTheme,
  blocks: readonly HighlightBlockInput[],
): Promise<HighlighterCore | null> {
  const langLoader = LANG_LOADERS[lang];
  const themeLoader = THEME_LOADERS[theme];
  if (!langLoader || !themeLoader) return null;

  const highlighter = await getCore();

  let themeReady = loadedThemes.get(theme);
  if (themeReady === undefined) {
    themeReady = themeLoader()
      .then((mod) => highlighter.loadTheme(mod.default))
      .catch((error: unknown) => {
        loadedThemes.delete(theme);
        throw error;
      });
    loadedThemes.set(theme, themeReady);
  }

  const [, { embedsOnDemand }] = await Promise.all([themeReady, loadLang(highlighter, langLoader)]);
  if (embedsOnDemand) await loadEmbeddedLangs(highlighter, lang, blocks);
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
