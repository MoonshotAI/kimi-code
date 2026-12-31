const EFFORTS = { type: 'only', effort: { valid: ['low', 'high', 'max'], default: 'high' } } as const;

export const ACCOUNT_FLASH = { id: 'k3.2-flash', display_name: 'K3.2 Flash', limit: { context: 1_048_576 }, reasoning: EFFORTS } as const;
export const ACCOUNT_PRO = { ...ACCOUNT_FLASH, id: 'k3.1-pro', display_name: 'K3.1 Pro' } as const;
