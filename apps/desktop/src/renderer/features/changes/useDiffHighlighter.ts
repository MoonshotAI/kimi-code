import { computed, onUnmounted, ref, shallowRef, toRaw, watch, type Ref } from 'vue';
import { useIsDark } from '../../core/composables';
import { codeLanguageFromPath, logWarn } from '../../core/lib';
import type { DiffViewLine } from '../../core/client/types';
import {
  highlightBlocks,
  type HighlightBlockInput,
  type HighlightJobHandle,
  type HighlightToken,
  type ShikiTheme,
} from '../lib/shikiHighlighter';

export type DiffSide = 'old' | 'new';
export type DiffTokensLookup = (side: DiffSide, lineNo: number | undefined) => readonly HighlightToken[] | null;

type TokenMap = Map<number, readonly HighlightToken[]>;

interface CachedDiffTokens {
  readonly cacheTag: string;
  readonly before: ReadonlyMap<number, readonly HighlightToken[]>;
  readonly after: ReadonlyMap<number, readonly HighlightToken[]>;
}

const MAX_CACHED_DIFFS = 32;
const REHIGHLIGHT_DEBOUNCE_MS = 80;

const highlighted = new WeakMap<readonly DiffViewLine[], CachedDiffTokens>();
const cacheOrder: Array<readonly DiffViewLine[]> = [];

function rememberCached(rows: readonly DiffViewLine[], entry: CachedDiffTokens): void {
  const existingIdx = cacheOrder.indexOf(rows);
  if (existingIdx >= 0) cacheOrder.splice(existingIdx, 1);
  highlighted.set(rows, entry);
  cacheOrder.push(rows);
  while (cacheOrder.length > MAX_CACHED_DIFFS) {
    const evicted = cacheOrder.shift();
    if (evicted !== undefined) highlighted.delete(evicted);
  }
}

export function useDiffHighlighter(
  path: Ref<string>,
  lines: Ref<readonly DiffViewLine[]>,
  active: Ref<boolean> = ref(true),
) {
  const isDark = useIsDark();
  const language = computed(() => codeLanguageFromPath(path.value));
  const version = shallowRef(0);

  let oldMap: ReadonlyMap<number, readonly HighlightToken[]> | null = null;
  let newMap: ReadonlyMap<number, readonly HighlightToken[]> | null = null;
  let loadedRows: readonly DiffViewLine[] | null = null;
  let loadedTag = '';
  let loadedComplete = false;
  let lastStartedTag = '';
  let ticket = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let activeJob: HighlightJobHandle | null = null;

  function cancelPending(): void {
    ticket++;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (activeJob !== null) {
      activeJob.cancel();
      activeJob = null;
    }
  }

  function clearTokens(): void {
    const had = oldMap !== null || newMap !== null;
    oldMap = null;
    newMap = null;
    loadedRows = null;
    loadedTag = '';
    loadedComplete = false;
    if (had) version.value++;
  }

  function startHighlight(): void {
    const mine = ++ticket;
    const lang = language.value;
    const theme: ShikiTheme = isDark.value ? 'github-dark' : 'github-light';
    const rows = toRaw(lines.value);
    const tag = `${lang ?? ''}|${theme}`;

    if (!lang || rows.length === 0) {
      clearTokens();
      return;
    }

    const oldNos: number[] = [];
    const oldTexts: string[] = [];
    const newNos: number[] = [];
    const newTexts: string[] = [];
    for (const line of rows) {
      if (line.oldNo !== undefined) {
        oldNos.push(line.oldNo);
        oldTexts.push(line.text);
      }
      if (line.newNo !== undefined) {
        newNos.push(line.newNo);
        newTexts.push(line.text);
      }
    }

    const blocks: HighlightBlockInput[] = [];
    if (newTexts.length > 0) blocks.push({ key: 'new', lines: newTexts });
    if (oldTexts.length > 0) blocks.push({ key: 'old', lines: oldTexts });
    if (blocks.length === 0) {
      clearTokens();
      return;
    }

    const nextOld: TokenMap = new Map();
    const nextNew: TokenMap = new Map();
    oldMap = nextOld;
    newMap = nextNew;
    loadedRows = rows;
    loadedTag = tag;
    lastStartedTag = tag;
    loadedComplete = false;

    activeJob = highlightBlocks({
      lang,
      theme,
      blocks,
      priority: 1,
      mergeAdjacent: true,
      onChunk: (key, startLine, chunkTokens) => {
        if (mine !== ticket) return;
        const target = key === 'old' ? nextOld : nextNew;
        const nos = key === 'old' ? oldNos : newNos;
        for (let i = 0; i < chunkTokens.length; i++) {
          const no = nos[startLine + i];
          if (no !== undefined) target.set(no, chunkTokens[i]!);
        }
        version.value++;
      },
      onDone: () => {
        if (mine !== ticket) return;
        activeJob = null;
        loadedComplete = true;
        rememberCached(rows, { cacheTag: tag, before: nextOld, after: nextNew });
      },
      onError: (error) => {
        if (mine !== ticket) return;
        activeJob = null;
        clearTokens();
        logWarn('changes diff highlight failed', { lang, path: path.value, error });
      },
    });
  }

  function sync(): void {
    const lang = language.value;
    const theme: ShikiTheme = isDark.value ? 'github-dark' : 'github-light';
    const rows = toRaw(lines.value);
    const tag = `${lang ?? ''}|${theme}`;

    if (!lang || rows.length === 0) {
      cancelPending();
      clearTokens();
      return;
    }

    const known = highlighted.get(rows);
    if (known !== undefined && known.cacheTag === tag) {
      cancelPending();
      if (oldMap !== known.before || newMap !== known.after) {
        oldMap = known.before;
        newMap = known.after;
        loadedRows = rows;
        loadedTag = tag;
        loadedComplete = true;
        version.value++;
      }
      return;
    }

    if (!active.value) {
      cancelPending();
      if (loadedRows !== rows || loadedTag !== tag) clearTokens();
      return;
    }

    // Already running or finished for this exact rows + lang + theme
    if (loadedRows === rows && loadedTag === tag && (loadedComplete || activeJob !== null || timer !== null)) {
      return;
    }

    const shouldDebounce = lastStartedTag === tag && loadedRows !== rows;
    cancelPending();
    clearTokens();

    if (shouldDebounce) {
      loadedRows = rows;
      loadedTag = tag;
      timer = setTimeout(() => {
        timer = null;
        if (active.value) startHighlight();
      }, REHIGHLIGHT_DEBOUNCE_MS);
    } else {
      startHighlight();
    }
  }

  watch(
    [() => toRaw(lines.value), language, isDark, active] as const,
    sync,
    { immediate: true },
  );

  onUnmounted(() => {
    cancelPending();
  });

  const tokensFor: DiffTokensLookup = (side, lineNo) => {
    void version.value;
    if (lineNo === undefined) return null;
    return (side === 'old' ? oldMap : newMap)?.get(lineNo) ?? null;
  };

  return { tokensFor };
}
