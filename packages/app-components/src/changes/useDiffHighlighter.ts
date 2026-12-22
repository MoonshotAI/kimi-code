import { computed, onUnmounted, shallowRef, toRaw, watch, type Ref } from 'vue';
import type { ThemedToken } from 'shiki';
import { useIsDark } from '@moonshot-ai/app-core/composables';
import { codeLanguageFromPath, logWarn } from '@moonshot-ai/app-core/lib';
import type { DiffViewLine } from '@moonshot-ai/app-core/client/types';

export type DiffSide = 'old' | 'new';
export type DiffTokensLookup = (side: DiffSide, lineNo: number | undefined) => readonly ThemedToken[] | null;

type TokenMap = ReadonlyMap<number, readonly ThemedToken[]>;

const highlighted = new WeakMap<readonly DiffViewLine[], { source: string; before: TokenMap; after: TokenMap }>();

export function useDiffHighlighter(path: Ref<string>, lines: Ref<readonly DiffViewLine[]>) {
  const isDark = useIsDark();
  const language = computed(() => codeLanguageFromPath(path.value));
  const oldMap = shallowRef<TokenMap | null>(null);
  const newMap = shallowRef<TokenMap | null>(null);

  let ticket = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const sourceKey = computed(() => {
    const oldParts: string[] = [];
    const newParts: string[] = [];
    for (const line of lines.value) {
      if (line.oldNo !== undefined) oldParts.push(`${line.oldNo}:${line.text}`);
      if (line.newNo !== undefined) newParts.push(`${line.newNo}:${line.text}`);
    }
    return `${language.value ?? ''}|${isDark.value}|${oldParts.join('\n')}|${newParts.join('\n')}`;
  });

  async function run(): Promise<void> {
    const mine = ++ticket;
    const lang = language.value;
    const source = sourceKey.value;
    const rows = toRaw(lines.value);
    if (!lang || lines.value.length === 0) {
      oldMap.value = null;
      newMap.value = null;
      return;
    }
    const oldNos: number[] = [];
    const oldTexts: string[] = [];
    const newNos: number[] = [];
    const newTexts: string[] = [];
    for (const line of lines.value) {
      if (line.oldNo !== undefined) {
        oldNos.push(line.oldNo);
        oldTexts.push(line.text);
      }
      if (line.newNo !== undefined) {
        newNos.push(line.newNo);
        newTexts.push(line.text);
      }
    }
    try {
      const { codeToTokens } = await import('shiki');
      const theme = isDark.value ? 'github-dark' : 'github-light';
      const [before, after] = await Promise.all([
        oldTexts.length > 0 ? codeToTokens(oldTexts.join('\n'), { lang, theme }) : Promise.resolve(null),
        newTexts.length > 0 ? codeToTokens(newTexts.join('\n'), { lang, theme }) : Promise.resolve(null),
      ]);
      if (mine !== ticket) return;
      const nextOld = new Map<number, readonly ThemedToken[]>();
      const nextNew = new Map<number, readonly ThemedToken[]>();
      before?.tokens.forEach((row, index) => {
        const no = oldNos[index];
        if (no !== undefined) nextOld.set(no, row);
      });
      after?.tokens.forEach((row, index) => {
        const no = newNos[index];
        if (no !== undefined) nextNew.set(no, row);
      });
      oldMap.value = nextOld;
      newMap.value = nextNew;
      highlighted.set(rows, { source, before: nextOld, after: nextNew });
    } catch (error) {
      if (mine !== ticket) return;
      oldMap.value = null;
      newMap.value = null;
      logWarn('changes diff highlight failed', { lang, path: path.value, error });
    }
  }

  function schedule(): void {
    ticket++;
    if (timer !== null) clearTimeout(timer);
    const known = highlighted.get(toRaw(lines.value));
    if (known?.source === sourceKey.value) {
      oldMap.value = known.before;
      newMap.value = known.after;
      return;
    }
    oldMap.value = null;
    newMap.value = null;
    timer = setTimeout(() => {
      timer = null;
      void run();
    }, 80);
  }

  watch(sourceKey, schedule, { immediate: true });
  onUnmounted(() => {
    ticket++;
    if (timer !== null) clearTimeout(timer);
  });

  const tokensFor: DiffTokensLookup = (side, lineNo) => {
    if (lineNo === undefined) return null;
    return (side === 'old' ? oldMap.value : newMap.value)?.get(lineNo) ?? null;
  };

  return { tokensFor };
}
