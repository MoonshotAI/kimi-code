import { createHash } from 'node:crypto';

/**
 * A digest over the accepted violations themselves, so the ledger pins *which*
 * comments were reviewed and not merely how many.
 */
export function digestOf(violations) {
  const texts = violations.map((violation) => violation.snippet.trim()).sort();
  return createHash('sha256').update(texts.join('\n')).digest('hex').slice(0, 12);
}

/**
 * `swapped` whenever the accepted set changed at all, not only when the count
 * stayed the same: a file that drops one reviewed comment and adds a different
 * one keeps its count under the ledger, and comparing the digest only on an
 * equal count let that through.
 */
export function ledgerVerdict(violations, allowed) {
  if (allowed === undefined) return 'untracked';
  if (violations.length > allowed.count) return 'rejected';
  if (allowed.digest !== undefined && digestOf(violations) !== allowed.digest) return 'swapped';
  return 'accepted';
}

export function staleEntries(baseline, matched) {
  const stale = [];
  for (const [rel, allowed] of baseline) {
    if (!matched.has(rel)) stale.push(`${rel}  ${allowed.count}`);
  }
  return stale;
}
