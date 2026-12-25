import { nextTick, ref, watch, type Ref } from 'vue';
import type { AppSkill } from '../../core/api';
import { buildSlashItems, filterCommandMatches, SLASH_COMMANDS, sortSkillsForMenu, stripSkillPrefix, type SlashCommand, type SlashMatchRanges } from '../../core/lib';
import type { TextFieldLike } from '../../editor/runtime';

export interface SlashMenuDeps {
  text: Ref<string>;
  editorRef: Ref<TextFieldLike | null>;
  skills: () => AppSkill[];
  currentDir?: () => string | undefined;
  emitCommand: (cmd: string) => void;
  beforeExecute?: (cmd: string) => boolean;
  historyPush: (entry: string) => void;
  clearDraft?: () => void;
  insertSkillMention?: (
    entry: { kind: 'skill'; name: string; path: string },
    range: { start: number; end: number },
  ) => void;
  replaceText?: (text: string, range: { start: number; end: number }) => void;
  resolveDesc?: (item: SlashCommand) => string;
  towerEnabled?: () => boolean;
  extraBuiltins?: () => readonly SlashCommand[] | undefined;
  builtins?: () => readonly SlashCommand[] | undefined;
  inlineSlashEnabled?: () => boolean;
}

export interface SlashMenuToken {
  query: string;
  trigger: '/' | '、';
  start: number;
  end: number;
  wordEnd: number;
  inline: boolean;
}

export function resolveSlashMenuToken(text: string, caret: number, runEnd = text.length): SlashMenuToken | null {
  const end = Math.max(0, Math.min(caret, text.length));
  let start = end;
  while (start > 0 && !/\s/.test(text[start - 1]!)) start--;
  if (start === end) return null;
  const trigger = text[start];
  if (trigger !== '/' && trigger !== '、') return null;
  const limit = Math.max(end, Math.min(runEnd, text.length));
  let wordEnd = end;
  while (wordEnd < limit && !/\s/.test(text[wordEnd]!)) wordEnd++;
  const inline = start > 0 || /\S/.test(text.slice(wordEnd));
  if (inline && trigger !== '/') return null;
  return { query: text.slice(start + 1, end), trigger, start, end, wordEnd, inline };
}

export function useSlashMenu(deps: SlashMenuDeps) {
  const { text, editorRef, skills, currentDir, emitCommand, historyPush, clearDraft, insertSkillMention, replaceText, resolveDesc, towerEnabled, extraBuiltins, builtins, inlineSlashEnabled } = deps;

  const open = ref(false);
  const items = ref<SlashCommand[]>([]);
  const ranges = ref<SlashMatchRanges[]>([]);
  const active = ref(0);
  const query = ref('');

  let dismissedStart: number | null = null;
  let completed: { item: SlashCommand; text: string; start: number } | null = null;
  let lastCaret: number | null = null;
  let explicitInlineStart: number | null = null;
  let explicitInlinePending = false;
  let lastText: string | null = null;
  let tokenStart: number | null = null;
  let typedWordEnd: number | null = null;

  watch(
    text,
    (val) => {
      if (dismissedStart !== null && val[dismissedStart] !== '/' && val[dismissedStart] !== '、') dismissedStart = null;
      if (completed !== null && val !== completed.text) completed = null;
    },
    { flush: 'sync' },
  );

  watch(
    () => skills(),
    () => {
      if (!open.value && (lastCaret === null || dismissedStart !== null)) return;
      if (getToken() !== null) update();
    },
  );

  watch(
    () => inlineSlashEnabled?.() !== false,
    (enabled) => {
      if (enabled) return;
      explicitInlinePending = false;
      explicitInlineStart = null;
      if (open.value) update();
    },
  );

  function currentCaret(): number {
    return editorRef.value?.selectionStart ?? text.value.length;
  }

  function getToken(): SlashMenuToken | null {
    const val = text.value;
    const runEnd = editorRef.value?.inlineTextRunEnd?.() ?? val.length;
    return resolveSlashMenuToken(val, currentCaret(), runEnd);
  }

  function syncCaret(): void {
    if (!open.value || currentCaret() === lastCaret) return;
    update();
  }

  function update(): void {
    lastCaret = currentCaret();
    const token = getToken();
    if (lastText === null) {
      typedWordEnd = token?.wordEnd ?? null;
    } else if (token === null || token.start !== tokenStart) {
      typedWordEnd = token?.end ?? null;
    } else if (text.value !== lastText && typedWordEnd !== null) {
      typedWordEnd = Math.max(token.end, typedWordEnd + text.value.length - lastText.length);
    }
    lastText = text.value;
    tokenStart = token?.start ?? null;
    const explicitPending = explicitInlinePending;
    explicitInlinePending = false;
    if (token === null) {
      explicitInlineStart = null;
      dismissedStart = null;
      completed = null;
      query.value = '';
      items.value = [];
      ranges.value = [];
      active.value = 0;
      open.value = false;
      return;
    }
    if (explicitPending && token.inline && token.trigger === '/') {
      explicitInlineStart = token.start;
    } else if (explicitInlineStart !== token.start) {
      explicitInlineStart = null;
    }
    if (token.inline && inlineSlashEnabled?.() === false && explicitInlineStart !== token.start) {
      dismissedStart = null;
      completed = null;
      query.value = '';
      items.value = [];
      ranges.value = [];
      active.value = 0;
      open.value = false;
      return;
    }
    if (token.start === dismissedStart) {
      open.value = false;
      return;
    }
    dismissedStart = null;
    query.value = token.query;
    const menuSkills = token.query === '' ? sortSkillsForMenu(skills(), (skill) => skill, currentDir?.()) : skills();
    const all = buildSlashItems(menuSkills, { towerEnabled: towerEnabled?.() === true, extraBuiltins: extraBuiltins?.(), builtins: builtins?.() });
    const candidates = token.inline ? all.filter((item) => item.isSkill === true) : all;
    const lowerQuery = token.query.toLowerCase();
    if (
      token.query.includes('/') &&
      !candidates.some((item) =>
        item.name.toLowerCase().startsWith(`/${lowerQuery}`) ||
        (item.isSkill === true && stripSkillPrefix(item.name).toLowerCase().startsWith(lowerQuery)),
      )
    ) {
      items.value = [];
      ranges.value = [];
      active.value = 0;
      open.value = false;
      return;
    }
    const offered = builtins?.();
    const hiddenBuiltin = offered !== undefined && !token.inline &&
      SLASH_COMMANDS.some((item) => item.name === `/${lowerQuery}` && !offered.some((kept) => kept.name === item.name));
    const matches = hiddenBuiltin ? [] : filterCommandMatches(`/${token.query}`, candidates, resolveDesc);
    items.value = matches.map((match) => match.item);
    ranges.value = matches.map((match) => match.ranges);
    const kept = completed !== null && completed.start === token.start ? completed.item : null;
    active.value = kept === null
      ? 0
      : Math.max(0, items.value.findIndex((item) => item.name === kept.name && item.skillPath === kept.skillPath));
    open.value = !token.inline && token.trigger === '/' ? true : matches.length > 0;
  }

  function close(): void {
    explicitInlinePending = false;
    explicitInlineStart = null;
    dismissedStart = null;
    lastCaret = null;
    lastText = null;
    tokenStart = null;
    typedWordEnd = null;
    open.value = false;
  }

  function dismiss(): void {
    explicitInlinePending = false;
    explicitInlineStart = null;
    dismissedStart = getToken()?.start ?? null;
    open.value = false;
  }

  function primeInline(): void {
    explicitInlinePending = true;
  }

  function replaceRange(value: string, range: { start: number; end: number }): void {
    if (replaceText) {
      replaceText(value, range);
      return;
    }
    text.value = text.value.slice(0, range.start) + value + text.value.slice(range.end);
    void nextTick(() => {
      const el = editorRef.value;
      if (!el) return;
      const pos = range.start + value.length;
      el.setSelectionRange(pos, pos);
      el.focus();
    });
  }

  function complete(item: SlashCommand): void {
    if (/\s/.test(item.name)) {
      select(item);
      return;
    }
    const token = getToken();
    if (token === null) return;
    const end = Math.min(token.wordEnd, typedWordEnd ?? token.wordEnd);
    const nextText = text.value.slice(0, token.start) + item.name + text.value.slice(end);
    completed = { item, text: nextText, start: token.start };
    if (text.value === nextText) return;
    if (replaceText) {
      replaceText(item.name, { start: token.start, end });
      return;
    }
    text.value = nextText;
    update();
    void nextTick(() => {
      const el = editorRef.value;
      if (!el) return;
      const pos = token.start + item.name.length;
      el.setSelectionRange(pos, pos);
      el.focus();
    });
  }

  function select(item: SlashCommand): void {
    open.value = false;
    const token = getToken();
    if (token === null || (token.inline && item.isSkill !== true)) return;
    const range = { start: token.start, end: token.inline ? token.end : token.wordEnd };
    if (item.isSkill === true && insertSkillMention) {
      insertSkillMention(
        { kind: 'skill', name: stripSkillPrefix(item.name), path: item.skillPath ?? '' },
        range,
      );
      return;
    }
    if (item.acceptsInput) {
      replaceRange(`${item.name} `, range);
      return;
    }
    if (deps.beforeExecute?.(item.name) === false) return;
    text.value = '';
    clearDraft?.();
    historyPush(item.name);
    emitCommand(item.name);
  }

  return { open, items, ranges, active, query, update, syncCaret, close, dismiss, primeInline, select, complete, getToken };
}
