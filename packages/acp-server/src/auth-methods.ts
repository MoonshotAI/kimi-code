import type { AuthMethod } from '@agentclientprotocol/sdk';

export interface TerminalAuthMethodOptions {
  env?: Readonly<Record<string, string>>;
  legacyCommand?: string;
}

interface TerminalAuthVariant {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly args: readonly string[];
  readonly legacyArgs: readonly string[];
}

const DEFAULT_TERMINAL_AUTH_VARIANT: TerminalAuthVariant = {
  id: 'login',
  name: 'Login with Kimi account',
  description: 'Open the device-code login flow in a terminal.',
  args: ['--login'],
  legacyArgs: ['login'],
};

const REGIONAL_TERMINAL_AUTH_VARIANTS: readonly TerminalAuthVariant[] = [
  {
    id: 'login-mainland-cn',
    name: 'Login with Kimi account (kimi.com / Mainland China)',
    description: 'Open the device-code login flow for kimi.com (Mainland China) in a terminal.',
    args: ['--login', '--region', 'mainland-cn'],
    legacyArgs: ['login', '--region', 'mainland-cn'],
  },
  {
    id: 'login-global',
    name: 'Login with Kimi account (kimi.ai / Global)',
    description: 'Open the device-code login flow for kimi.ai (Global) in a terminal.',
    args: ['--login', '--region', 'global'],
    legacyArgs: ['login', '--region', 'global'],
  },
];

function createTerminalAuthMethod(
  variant: TerminalAuthVariant,
  opts: TerminalAuthMethodOptions = {},
): AuthMethod {
  const env = opts.env ?? {};
  const method: AuthMethod = {
    id: variant.id,
    type: 'terminal',
    name: variant.name,
    description: variant.description,
    args: [...variant.args],
    env: { ...env },
  };
  if (opts.legacyCommand !== undefined && opts.legacyCommand.length > 0) {
    (method as AuthMethod & { _meta: { 'terminal-auth': unknown } })._meta = {
      'terminal-auth': {
        type: 'terminal',
        label: variant.name,
        command: opts.legacyCommand,
        args: [...variant.legacyArgs],
        env: { ...env },
      },
    };
  }
  return method;
}

export function buildTerminalAuthMethod(opts: TerminalAuthMethodOptions = {}): AuthMethod {
  return createTerminalAuthMethod(DEFAULT_TERMINAL_AUTH_VARIANT, opts);
}

export function buildTerminalAuthMethods(opts: TerminalAuthMethodOptions = {}): AuthMethod[] {
  return [
    createTerminalAuthMethod(DEFAULT_TERMINAL_AUTH_VARIANT, opts),
    ...REGIONAL_TERMINAL_AUTH_VARIANTS.map((variant) => createTerminalAuthMethod(variant, opts)),
  ];
}

const TERMINAL_AUTH_METHOD_IDS = new Set([
  DEFAULT_TERMINAL_AUTH_VARIANT.id,
  ...REGIONAL_TERMINAL_AUTH_VARIANTS.map((variant) => variant.id),
]);

export function isTerminalAuthMethodId(methodId: string): boolean {
  return TERMINAL_AUTH_METHOD_IDS.has(methodId);
}

export const TERMINAL_AUTH_METHOD: AuthMethod = buildTerminalAuthMethod();
export const TERMINAL_AUTH_METHODS: readonly AuthMethod[] = buildTerminalAuthMethods();
