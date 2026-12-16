import { computed, ref, shallowRef } from 'vue';

export type ConfirmVariant = 'primary' | 'danger';

export type ConfirmCloseReason = 'confirm' | 'dismiss' | 'superseded';

export type ConfirmResult = {
  confirmed: boolean;
  reason: ConfirmCloseReason;
};

export type ConfirmMessageBlock =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'list'; readonly items: readonly string[]; readonly more?: string };

export function confirmMessageText(options: Pick<ConfirmOptions, 'message' | 'blocks'>): string | undefined {
  if (options.message !== undefined) return options.message;
  if (options.blocks === undefined) return undefined;
  let text = '';
  for (const block of options.blocks) {
    const part =
      block.type === 'text'
        ? block.text
        : [...block.items.map((item) => `• ${item}`), ...(block.more !== undefined ? [block.more] : [])].join('\n');
    if (part === '') continue;
    if (text !== '') text += block.type === 'list' ? '\n' : '\n\n';
    text += part;
  }
  return text;
}

export type ConfirmOptions = {
  title: string;
  message?: string;
  blocks?: readonly ConfirmMessageBlock[];
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: ConfirmVariant;
  initialFocus?: 'confirm' | 'cancel';
  hideCancel?: boolean;
  action?: () => unknown;
};

export type ConfirmCheckbox = {
  label: string;
  checked: boolean;
};

export type ConfirmCheckboxResult = {
  confirmed: boolean;
  checked: boolean;
};

type ConfirmRequest = ConfirmOptions & {
  seq: number;
  checkbox?: ConfirmCheckbox;
  resolve: (result: ConfirmResult) => void;
  reject: (err: unknown) => void;
};

const current = ref<ConfirmRequest | null>(null);
const busy = ref(false);
const confirmSurfaces = shallowRef<(() => boolean)[]>([]);
const isConfirmOpen = computed(() => current.value !== null || confirmSurfaces.value.some((isOpen) => isOpen()));

export function registerConfirmSurface(isOpen: () => boolean): void {
  confirmSurfaces.value = [...confirmSurfaces.value, isOpen];
}

function settle(ok: boolean, reason: ConfirmCloseReason = ok ? 'confirm' : 'dismiss'): void {
  const req = current.value;
  if (!req || busy.value) return;
  current.value = null;
  req.resolve({ confirmed: ok, reason });
}

async function runAction(): Promise<void> {
  const req = current.value;
  if (!req || busy.value) return;
  if (!req.action) {
    settle(true);
    return;
  }
  busy.value = true;
  try {
    await req.action();
    if (current.value === req) current.value = null;
    req.resolve({ confirmed: true, reason: 'confirm' });
  } catch (error) {
    if (current.value === req) current.value = null;
    req.reject(error);
  } finally {
    busy.value = false;
  }
}

let confirmSeq = 0;

function open(options: ConfirmOptions, checkbox?: ConfirmCheckbox): Promise<ConfirmResult> {
  if (busy.value) return Promise.resolve({ confirmed: false, reason: 'superseded' });
  if (current.value) settle(false, 'superseded');
  return new Promise<ConfirmResult>((resolve, reject) => {
    confirmSeq += 1;
    current.value = { ...options, checkbox, seq: confirmSeq, resolve, reject };
  });
}

async function confirm(options: ConfirmOptions): Promise<boolean> {
  return (await open(options)).confirmed;
}

function confirmWithReason(options: ConfirmOptions): Promise<ConfirmResult> {
  return open(options);
}

async function confirmWithCheckbox(
  options: ConfirmOptions & { checkbox: ConfirmCheckbox },
): Promise<ConfirmCheckboxResult> {
  const checkbox = { ...options.checkbox };
  const { confirmed } = await open(options, checkbox);
  return { confirmed, checked: checkbox.checked };
}

function setCheckboxChecked(checked: boolean): void {
  const req = current.value;
  if (!req?.checkbox || busy.value) return;
  req.checkbox.checked = checked;
}

export function useConfirmDialog(): {
  current: typeof current;
  busy: typeof busy;
  isConfirmOpen: typeof isConfirmOpen;
  confirm: typeof confirm;
  confirmWithReason: typeof confirmWithReason;
  confirmWithCheckbox: typeof confirmWithCheckbox;
  setCheckboxChecked: typeof setCheckboxChecked;
  settle: typeof settle;
  runAction: typeof runAction;
} {
  return { current, busy, isConfirmOpen, confirm, confirmWithReason, confirmWithCheckbox, setCheckboxChecked, settle, runAction };
}
